/**
 * What was sent, and each try that failed. A record on the side: writing it never gets in the way of a send,
 * so nothing here throws into the caller.
 */
const db = require('./db');

const KEEP = 2000; // entries. With the longest messages that is about 50 MB of the 1 GB disk, normally under 1 MB.
const PAGE = 50;
const PAGE_MAX = 200;

const stamp = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * Notes one try to send `row`. error is the reason as a sentence, or null when it arrived; scheduledFor is the
 * occurrence (epoch seconds) it was for, if it was for one.
 */
function add(row, { kind, scheduledFor = null, error = null }) {
  try {
    db.transaction(() => {
      const { lastInsertRowid } = db.prepare(`INSERT INTO send_log
          (notification_id, title, message, priority, sent_at, scheduled_for, kind, ok, error)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(row.id, row.title, row.message, row.priority, stamp(Date.now()),
          scheduledFor === null ? null : stamp(scheduledFor * 1000), kind, error ? 0 : 1, error);
      // Ids only ever grow and nothing else deletes, so this leaves the newest ones.
      db.prepare('DELETE FROM send_log WHERE id <= ?').run(lastInsertRowid - KEEP);
    })();
  } catch (err) {
    console.error(`[History] Could not record id=${row.id}:`, err.message);
  }
}

/** A whole number from 1 to PAGE_MAX; NaN for anything else. */
const pageSize = (value) => {
  if (value === undefined) return PAGE;
  const n = typeof value === 'string' && /^\d{1,3}$/.test(value) ? Number(value) : NaN;
  return n >= 1 && n <= PAGE_MAX ? n : NaN;
};

/** Newest first: { items, next } or { error }. `before` is the `next` of the page before. */
function list({ limit, before }) {
  const size = pageSize(limit);
  if (!size) return { error: `limit must be a whole number from 1 to ${PAGE_MAX}` };
  let from = {};
  if (before !== undefined) {
    const m = typeof before === 'string' && /^(\d{1,13})-(\d{1,15})$/.exec(before);
    if (!m) return { error: 'before must be the "next" value of an earlier page' };
    from = { at: stamp(Number(m[1])), id: Number(m[2]) };
  }
  const rows = db.prepare(`SELECT * FROM send_log ${from.at ? 'WHERE (sent_at, id) < (@at, @id)' : ''}
    ORDER BY sent_at DESC, id DESC LIMIT @more`).all({ ...from, more: size + 1 });
  const items = rows.slice(0, size).map((row) => ({ ...row, ok: Boolean(row.ok) }));
  const last = items[items.length - 1];
  return { items, next: rows.length > size ? `${Date.parse(last.sent_at)}-${last.id}` : null };
}

/** When a send last worked and last failed. */
function latest() {
  const newest = (ok) => db.prepare('SELECT sent_at, error FROM send_log WHERE ok = ? ORDER BY sent_at DESC, id DESC LIMIT 1').get(ok);
  const failure = newest(0);
  return { last_ok_at: newest(1)?.sent_at ?? null, last_error: failure?.error ?? null, last_error_at: failure?.sent_at ?? null };
}

module.exports = { add, list, latest, KEEP };
