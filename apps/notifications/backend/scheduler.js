/**
 * Sends due reminders. One row, one occurrence (its next_fire_at), one nonce: whatever goes wrong, the same
 * occurrence is retried under the same nonce, and the schedule only moves once it is known to have arrived.
 */
const cron = require('node-cron');
const db = require('./db');
const discord = require('./discord');
const history = require('./history');

const MINUTE = 60000;
const RETRY_MINUTES = [1, 2, 5, 10, 20, 30, 60, 60, 60]; // after the 1st to 9th failure
const MAX_ATTEMPTS = 10;
const LATER_MINUTES = 60; // a one-off that has used up those tries
const REJECTED = discord.describe({ response: { status: 400 } }); // the text itself: trying again cannot help
const REPEAT_MAX = 525600;

// retrying: the retry columns belong to this occurrence, and not to a time that has since been changed.
const ROW = `SELECT *, CAST(strftime('%s', next_fire_at) AS INTEGER) AS due_epoch,
    retry_for IS next_fire_at AS retrying,
    status = 'pending' AND datetime(next_fire_at) <= datetime(@now) AS due
  FROM notifications WHERE id = @id`;
// With no retry_at there is no next try once the tries are used up, unless the version before this one wrote the
// row: it stopped there whatever the reason was.
const DUE = `status = 'pending' AND datetime(next_fire_at) <= datetime(@now)
  AND (retry_for IS NOT next_fire_at
       OR datetime(retry_at) <= datetime(@now)
       OR (retry_at IS NULL AND (COALESCE(attempts, 0) < ${MAX_ATTEMPTS} OR last_error IS NOT '${REJECTED}')))`;
const CLEAR = 'attempts = 0, last_error = NULL, retry_at = NULL, retry_for = NULL';

let task;
let running = null; // the tick in progress
let stopping = false;
let lastTickAt = null;
const unsaved = new Set(); // delivered, but the database could not be told
const arrived = new Map(); // how many parts of a long message have arrived

const stamp = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const find = (id) => db.prepare(ROW).get({ id, now: stamp(Date.now()) });
const nonceOf = (row) => `${row.id}-${row.due_epoch}`;
/** The row, if it is still waiting for the occurrence that was read earlier. */
const sameOccurrence = (row) => {
  const current = find(row.id);
  return current?.status === 'pending' && current.next_fire_at === row.next_fire_at ? current : null;
};

/** The repeat interval in milliseconds, or null for a one-off. A value nobody could have meant counts as none. */
function repeatStep({ id, repeat_interval_min: repeat }) {
  if (!repeat) return null;
  if (Number.isInteger(repeat) && repeat >= 1 && repeat <= REPEAT_MAX) return repeat * MINUTE;
  console.warn(`[Scheduler] id=${id} has an unusable repeat interval (${repeat}): treated as one-off`);
  return null;
}

/** The first time after now that is a whole number of intervals from this occurrence: 08:00 stays 08:00. */
function following(row, step) {
  const base = row.due_epoch * 1000;
  return stamp(base + (Math.max(0, Math.floor((Date.now() - base) / step)) + 1) * step);
}

/** Records that this occurrence arrived. An edit or cancel made meanwhile stays. */
const delivered = db.transaction((row) => {
  db.prepare('UPDATE notifications SET last_sent_at = ? WHERE id = ?').run(stamp(Date.now()), row.id);
  const current = sameOccurrence(row);
  if (!current) return;
  const step = repeatStep(current);
  if (step) db.prepare(`UPDATE notifications SET next_fire_at = ?, ${CLEAR} WHERE id = ?`).run(following(current, step), row.id);
  else db.prepare(`UPDATE notifications SET status = 'sent', ${CLEAR} WHERE id = ?`).run(row.id);
});

/** Records a failed try and when the next one is due. */
const failed = db.transaction((row, err) => {
  const current = sameOccurrence(row);
  if (!current) return;
  const attempts = (current.retrying ? current.attempts || 0 : 0) + 1;
  const reason = discord.describe(err);
  const step = repeatStep(current);
  if (attempts >= MAX_ATTEMPTS && step) {
    // This occurrence is given up; the next one gets its own tries.
    db.prepare(`UPDATE notifications SET next_fire_at = ?, ${CLEAR} WHERE id = ?`).run(following(current, step), row.id);
    db.prepare('UPDATE notifications SET last_error = ? WHERE id = ?').run(reason, row.id);
    return;
  }
  // A one-off keeps trying until it arrives, so that an outage only delays it.
  let retry = null;
  if (attempts < MAX_ATTEMPTS || reason !== REJECTED) {
    // Counted from the start of the minute, so that "1 minute" is the next tick and not the one after.
    retry = Math.floor(Date.now() / MINUTE) * MINUTE + (RETRY_MINUTES[attempts - 1] ?? LATER_MINUTES) * MINUTE;
    if (err.response?.status === 429) retry = Math.max(retry, Date.now() + discord.retryAfter(err));
  }
  db.prepare('UPDATE notifications SET attempts = ?, last_error = ?, retry_at = ?, retry_for = next_fire_at WHERE id = ?')
    .run(attempts, reason, retry === null ? null : stamp(retry), row.id);
});

async function deliver(row) {
  const nonce = nonceOf(row);
  const key = `${nonce}\n${row.title}\n${row.message}`;
  try {
    await discord.send(row.title, row.message, { nonce, skip: arrived.get(key) || 0 });
    arrived.delete(key);
  } catch (err) {
    arrived.set(key, err.partsSent);
    throw err;
  }
}

/** delivered(), remembering the occurrence until it is saved: a full disk must not mean a copy every minute. */
function record(row) {
  const nonce = nonceOf(row);
  unsaved.add(nonce);
  delivered.immediate(row);
  unsaved.delete(nonce);
}

async function sendDue() {
  // Rows that never failed go first, so that one Discord keeps refusing does not hold up the rest.
  const queue = db.prepare(`SELECT id, next_fire_at FROM notifications WHERE ${DUE}
    ORDER BY COALESCE(attempts, 0), datetime(next_fire_at), id`).all({ now: stamp(Date.now()) });

  for (const { id, next_fire_at: next } of queue) {
    if (stopping) return;
    try {
      // The list may be minutes old by now: skip what was cancelled or moved meanwhile, and send the current text.
      const row = db.prepare(`${ROW} AND next_fire_at = @next AND ${DUE}`).get({ id, next, now: stamp(Date.now()) });
      if (!row) continue;
      if (unsaved.has(nonceOf(row))) {
        record(row);
        continue;
      }
      const entry = { kind: 'scheduled', scheduledFor: row.due_epoch };
      try {
        await deliver(row);
      } catch (err) {
        console.error(`[Scheduler] Failed to send id=${id}:`, err.message);
        try {
          failed.immediate(row, err);
        } finally {
          history.add(row, { ...entry, error: discord.describe(err) });
        }
        // The whole channel is limited: the rows behind would only collect failures that are not theirs.
        if (err.response?.status === 429) return;
        continue;
      }
      console.log(`[Scheduler] Sent: "${row.message}" (id=${id})`);
      // The schedule first: it is what keeps this from being sent again.
      try {
        record(row);
      } finally {
        history.add(row, entry);
      }
    } catch (err) {
      console.error(`[Scheduler] Could not handle id=${id}:`, err.message);
    }
  }
}

/** One run of the job. A run that starts while the previous one is still sending does nothing. */
function tick() {
  if (running || stopping) return Promise.resolve();
  lastTickAt = stamp(Date.now());
  running = sendDue()
    .catch((err) => console.error('[Scheduler] Tick failed:', err.message))
    .finally(() => { running = null; });
  return running;
}

/**
 * "Send now". If the reminder is already due, this is its delivery: same nonce as the scheduler uses, and the
 * schedule moves on, so it does not arrive a second time. Before that it is an extra copy and changes nothing.
 */
async function sendNow(id) {
  const row = find(id);
  if (!row) return false;
  const entry = { kind: 'manual', scheduledFor: row.due ? row.due_epoch : null };
  try {
    await discord.send(row.title, row.message, { nonce: row.due ? nonceOf(row) : undefined });
  } catch (err) {
    err.fromDiscord = true;
    // Trying by hand also starts the automatic tries again.
    try {
      if (row.last_error) {
        db.prepare(`UPDATE notifications SET ${CLEAR} WHERE id = ? AND next_fire_at = ?`).run(id, row.next_fire_at);
        db.prepare('UPDATE notifications SET last_error = ? WHERE id = ? AND next_fire_at = ?')
          .run(discord.describe(err), id, row.next_fire_at);
      }
    } catch (dbErr) {
      console.error(`[Scheduler] Could not save the failed try of id=${id}:`, dbErr.message);
    }
    history.add(row, { ...entry, error: discord.describe(err) });
    throw err;
  }
  // It has arrived: a problem saving that is not a failure to send.
  try {
    if (row.due) record(row);
    else db.prepare(`UPDATE notifications SET last_sent_at = ?, ${CLEAR} WHERE id = ?`).run(stamp(Date.now()), id);
  } catch (err) {
    console.error(`[Scheduler] Sent id=${id} but could not save that:`, err.message);
  }
  history.add(row, entry);
  return true;
}

/**
 * Makes a cancelled or sent reminder pending again, at scheduledAt if given. Returns the row, null for an
 * unknown id, or false when its time has passed and only the user can say when instead. A repeating one takes
 * its next turn. A reminder that is pending already is returned as it is.
 */
const restore = db.transaction((id, scheduledAt) => {
  const row = find(id);
  if (!row) return null;
  if (row.status !== 'pending') {
    let next = scheduledAt || row.next_fire_at;
    if (!scheduledAt && !(row.due_epoch * 1000 > Date.now())) {
      const step = repeatStep(row);
      if (!step || row.due_epoch === null) return false;
      next = following(row, step);
    }
    db.prepare(`UPDATE notifications SET status = 'pending', scheduled_at = COALESCE(?, scheduled_at),
      next_fire_at = ?, ${CLEAR} WHERE id = ?`).run(scheduledAt || null, next, id);
  }
  return db.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
});

const state = () => ({ running: Boolean(task) && !stopping, last_tick_at: lastTickAt });

function start() {
  stopping = false;
  // Without recoverMissedExecutions, node-cron skips a whole minute whenever its timer runs late.
  task = cron.schedule('* * * * *', tick, { recoverMissedExecutions: true });
  console.log('[Scheduler] Started (runs every minute)');
}

/** No new sends from now on. Resolves when the one in progress has been saved. */
function stop() {
  stopping = true;
  task?.stop();
  return running || Promise.resolve();
}

module.exports = { start, stop, tick, sendNow, restore, state };
