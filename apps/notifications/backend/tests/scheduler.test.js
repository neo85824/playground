/**
 * Delivery: each reminder once and on time, whatever Discord, the user, a deploy or an outage does meanwhile.
 * node-cron is replaced, ticks are run by hand, and the clock is moved by shifting Date.now().
 */
process.env.DB_PATH = ':memory:';
jest.mock('node-cron', () => ({ schedule: jest.fn(() => ({ stop: jest.fn() })) }));

const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { fakeDiscord } = require('../../../../server/tests/support/fake-discord');
const { appWith } = require('../../../../server/tests/support/characterization');
const { OLD_NOTIFICATIONS } = require('../../../../e2e/support/seed.cjs');

const discord = fakeDiscord();
const request = require('supertest');
const cron = require('node-cron');
const db = require('../db');
const scheduler = require('../scheduler');
const api = request(appWith({ '/api/notifications': require('../routes/notifications') }));

const URL = '/api/notifications';
const MINUTE = 60000;
const realNow = Date.now;
let skew = 0;
const now = () => realNow() + skew;
/** Moves the scheduler's clock forward. */
const pass = (minutes) => { skew += minutes * MINUTE; };
const at = (minutes) => new Date(now() + minutes * MINUTE).toISOString();
const add = (fields = {}) => {
  const row = { title: null, message: 'm', next: at(-1), repeat: null, status: 'pending', ...fields };
  return db.prepare(`INSERT INTO notifications (title, message, scheduled_at, repeat_interval_min, status, next_fire_at)
    VALUES (@title, @message, @next, @repeat, @status, @next)`).run(row).lastInsertRowid;
};
const read = (id) => db.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
const texts = () => discord.sent.map((call) => call.body.content);
const arrive = async (count) => {
  while (discord.sent.length < count) await new Promise((resolve) => setTimeout(resolve, 2));
};
const tick = async () => {
  discord.sent.length = 0;
  await scheduler.tick();
  return texts();
};
const minutesUntil = (stamp) => (Date.parse(stamp) - now()) / MINUTE;

beforeAll(async () => {
  for (const method of ['log', 'warn', 'error']) jest.spyOn(console, method).mockImplementation(() => {});
  await discord.ready();
});
beforeEach(() => {
  skew = 0;
  jest.spyOn(Date, 'now').mockImplementation(now);
  discord.reset();
  db.exec('DELETE FROM notifications');
});
afterAll(() => discord.close());

describe('what changes while a tick is running', () => {
  /** Starts a tick whose first send ("first") waits, runs `change`, then lets the tick finish. */
  async function during(change) {
    discord.hold();
    const running = scheduler.tick();
    await arrive(1);
    await change();
    discord.release();
    await running;
    return texts().slice(1);
  }

  test('a row cancelled before its turn is not sent', async () => {
    add({ message: 'first', next: at(-2) });
    const id = add({ message: 'second' });
    expect(await during(() => api.delete(`${URL}/${id}`))).toEqual([]);
    expect(read(id)).toMatchObject({ status: 'cancelled', last_sent_at: null });
  });

  test('a row moved before its turn is not sent; one reworded goes out with the new text', async () => {
    add({ message: 'first', next: at(-3) });
    const moved = add({ message: 'moved', next: at(-2) });
    const reworded = add({ message: 'old words' });
    const tomorrow = at(1440);
    expect(await during(async () => {
      await api.patch(`${URL}/${moved}`).send({ scheduled_at: tomorrow });
      await api.patch(`${URL}/${reworded}`).send({ message: 'new words' });
    })).toEqual(['new words']);
    expect(read(moved)).toMatchObject({ status: 'pending', next_fire_at: tomorrow });
  });

  test.each([['one-off', null], ['repeating', 60]])('moving a %s one while it is being sent wins', async (_, repeat) => {
    const id = add({ message: 'first', repeat });
    const nextWeek = at(10080);
    await during(() => api.patch(`${URL}/${id}`).send({ scheduled_at: nextWeek }));
    expect(read(id)).toMatchObject({ status: 'pending', next_fire_at: nextWeek, last_sent_at: expect.any(String) });
  });

  test.each([['one-off', null], ['repeating', 60]])('cancelling a %s one while it is being sent keeps it cancelled', async (_, repeat) => {
    const id = add({ message: 'first', repeat });
    await during(() => api.delete(`${URL}/${id}`));
    expect(read(id)).toMatchObject({ status: 'cancelled', last_sent_at: expect.any(String) });
  });

  test('a one-off made repeating while it is being sent keeps repeating', async () => {
    const id = add({ message: 'first' });
    await during(() => api.patch(`${URL}/${id}`).send({ repeat_interval_min: 60 }));
    expect(read(id).status).toBe('pending');
    expect(minutesUntil(read(id).next_fire_at)).toBeGreaterThan(50);
  });

  test('"send now" on a row that is being sent reaches Discord under the same nonce, so only one copy appears', async () => {
    const id = add({ message: 'first', repeat: 60 });
    const due = read(id).next_fire_at;
    discord.hold();
    const running = scheduler.tick();
    await arrive(1);
    const fired = api.post(`${URL}/${id}/fire`).then((res) => res.status);
    await arrive(2);
    discord.release();
    await running;
    expect(await fired).toBe(200);
    const [a, b] = discord.sent.map((call) => call.body);
    expect(b).toEqual(a);
    expect(a.enforce_nonce).toBe(true);
    // Moved on by exactly one interval, not two.
    expect(Math.abs(Date.parse(read(id).next_fire_at) - (Date.parse(due) + 60 * MINUTE))).toBeLessThan(1000);
  });
});

describe('rhythm', () => {
  test('daily at 20:13 that only goes out at 01:50 stays at 20:13', async () => {
    jest.spyOn(Date, 'now').mockImplementation(() => Date.parse('2027-01-11T01:50:00+08:00'));
    const id = add({ repeat: 1440, next: '2027-01-10T12:13:00.000Z' }); // 20:13 in Taipei
    await tick();
    expect(read(id).next_fire_at).toBe('2027-01-11T12:13:00Z');
  });

  test('after a long outage: each one-off once, oldest first; each repeating one once, then on its old rhythm', async () => {
    add({ message: 'yesterday', next: at(-1440) });
    add({ message: 'last week', next: at(-10080) });
    const anchor = at(-3 * 1440 - 7);
    const id = add({ message: 'hourly', repeat: 60, next: anchor });
    expect(await tick()).toEqual(['last week', 'hourly', 'yesterday']);
    const offset = (Date.parse(read(id).next_fire_at) - Date.parse(anchor)) % (60 * MINUTE);
    expect(Math.min(offset, 60 * MINUTE - offset)).toBeLessThan(1000);
    expect(minutesUntil(read(id).next_fire_at)).toBeGreaterThan(0);
    expect(minutesUntil(read(id).next_fire_at)).toBeLessThanOrEqual(60);
    expect(await tick()).toEqual([]);
  });

  test.each([['abc'], [0.5], [-5], [525601]])('a stored repeat of %j sends once and ends as sent', async (repeat) => {
    const id = add({ repeat });
    expect(await tick()).toEqual(['m']);
    expect(read(id).status).toBe('sent');
  });

  test('a row whose time cannot be read is left alone and does not block the others', async () => {
    const bad = add({ message: 'bad', next: 'not a date' });
    add({ message: 'good' });
    expect(await tick()).toEqual(['good']);
    expect(read(bad)).toMatchObject({ status: 'pending', attempts: 0 });
  });
});

describe('failures', () => {
  test('waits 1, 2, 5, 10, 20, 30, 60, 60, 60 minutes, then tries a one-off once an hour and says why', async () => {
    const id = add();
    discord.answer(500);
    for (const [i, delay] of [1, 2, 5, 10, 20, 30, 60, 60, 60].entries()) {
      expect(await tick()).toEqual(['m']);
      const row = read(id);
      expect(row).toMatchObject({ status: 'pending', attempts: i + 1, last_error: 'Discord had a problem (error 500)' });
      // Counted from the start of the minute, so that "1 minute" means the next tick.
      expect(minutesUntil(row.retry_at)).toBeGreaterThan(delay - 1);
      expect(minutesUntil(row.retry_at)).toBeLessThanOrEqual(delay);
      expect(await tick()).toEqual([]);
      pass(delay);
    }
    for (const attempts of [10, 11, 12]) {
      expect(await tick()).toEqual(['m']);
      const row = read(id);
      expect(row).toMatchObject({ status: 'pending', attempts, last_error: 'Discord had a problem (error 500)', last_sent_at: null });
      expect(minutesUntil(row.retry_at)).toBeGreaterThan(59);
      expect(minutesUntil(row.retry_at)).toBeLessThanOrEqual(60);
      expect(await tick()).toEqual([]);
      pass(60);
    }
  });

  test('after an outage of 12 hours the one-off arrives once, within the hour', async () => {
    const id = add();
    discord.answer(500);
    for (let minute = 0; minute < 12 * 60; minute++) { await scheduler.tick(); pass(1); }
    expect(read(id)).toMatchObject({ status: 'pending', last_error: 'Discord had a problem (error 500)' });
    discord.reset();
    let waited = 0;
    for (; waited <= 61 && read(id).status === 'pending'; waited++) { await scheduler.tick(); pass(1); }
    expect(waited).toBeLessThanOrEqual(60);
    for (let minute = 0; minute < 180; minute++) { await scheduler.tick(); pass(1); }
    expect(texts()).toEqual(['m']);
    expect(read(id)).toMatchObject({ status: 'sent', attempts: 0, last_error: null, retry_at: null });
  });

  test('a text Discord itself rejects is left alone after the tenth try', async () => {
    const id = add();
    discord.answer(400);
    for (let i = 0; i < 10; i++) { expect(await tick()).toEqual(['m']); pass(60); }
    expect(read(id)).toMatchObject({ status: 'pending', attempts: 10, retry_at: null, last_error: 'Discord rejected the message' });
    discord.reset();
    pass(10000);
    expect(await tick()).toEqual([]);
  });

  test('a rejection during the hourly tries ends them', async () => {
    const id = add();
    discord.answer(500);
    for (let i = 0; i < 10; i++) { await tick(); pass(60); }
    discord.answer(400);
    expect(await tick()).toEqual(['m']);
    expect(read(id)).toMatchObject({ status: 'pending', attempts: 11, retry_at: null, last_error: 'Discord rejected the message' });
    discord.reset();
    pass(10000);
    expect(await tick()).toEqual([]);
  });

  test('a long "slow down" also holds back an hourly try', async () => {
    const id = add();
    discord.answer(500);
    for (let i = 0; i < 10; i++) { await tick(); pass(60); }
    discord.answer(429, { retry_after: 7200 });
    await tick();
    expect(minutesUntil(read(id).retry_at)).toBeGreaterThan(119);
  });

  test('a one-off in its hourly tries does not hold up the rows behind it', async () => {
    const stuck = add({ message: 'stuck', next: at(-2000) });
    discord.answer(500);
    for (let i = 0; i < 10; i++) { await tick(); pass(60); }
    add({ message: 'fresh' });
    discord.answer((call) => (call.body.content === 'stuck' ? 500 : 200));
    expect(await tick()).toEqual(['fresh', 'stuck']);
    expect(read(stuck).attempts).toBe(11);
  });

  // The version before this one stopped at ten tries and wrote no next one.
  test.each([
    ['for an outage', 'Discord had a problem (error 500)', ['old']],
    ['for its text', 'Discord rejected the message', []],
  ])('a one-off that the version before gave up %s', async (_, reason, sent) => {
    const id = add({ message: 'old', next: at(-3000) });
    db.prepare('UPDATE notifications SET attempts = 10, last_error = ?, retry_at = NULL, retry_for = next_fire_at WHERE id = ?').run(reason, id);
    expect(await tick()).toEqual(sent);
    expect(read(id).status).toBe(sent.length ? 'sent' : 'pending');
  });

  test('a repeating one that used up its tries moves to its next time and keeps the reason', async () => {
    const id = add({ repeat: 1440 });
    const due = read(id).next_fire_at;
    discord.answer(403);
    for (let i = 0; i < 10; i++) { await tick(); pass(60); }
    expect(read(id)).toMatchObject({ status: 'pending', attempts: 0, retry_at: null, last_error: 'The bot is not allowed to post in that channel' });
    expect(Math.abs(Date.parse(read(id).next_fire_at) - (Date.parse(due) + 1440 * MINUTE))).toBeLessThan(1000);
    discord.reset();
    pass(1440);
    expect(await tick()).toEqual(['m']);
    expect(read(id).last_error).toBeNull();
  });

  test.each([
    [400, 'Discord rejected the message'],
    [401, 'Discord refused the bot token'],
    [404, 'Discord could not find the channel'],
    [502, 'Discord had a problem (error 502)'],
    ['reset', 'Could not reach Discord'],
  ])('a failure (%s) is written down as a sentence', async (status, sentence) => {
    const id = add();
    discord.answer(status);
    await tick();
    expect(read(id)).toMatchObject({ attempts: 1, last_error: sentence });
  });

  test('no answer at all ends after ten seconds, and the others still go out', async () => {
    const stuck = add({ message: 'stuck', next: at(-2) });
    const next = add({ message: 'next' });
    let calls = 0;
    discord.answer(() => { calls += 1; return calls === 1 ? 'hang' : 200; });
    await scheduler.tick();
    expect(read(stuck)).toMatchObject({ status: 'pending', attempts: 1, last_error: 'Discord did not answer in time' });
    expect(read(next).status).toBe('sent');
  }, 20000);

  test('one refused message does not stop the others', async () => {
    const bad = add({ message: 'bad', next: at(-2) });
    const good = add({ message: 'good' });
    discord.answer((call) => (call.body.content === 'bad' ? 400 : 200));
    expect(await tick()).toEqual(['bad', 'good']);
    expect([read(bad).status, read(good).status]).toEqual(['pending', 'sent']);
  });

  test('a short "slow down" from Discord is waited out within the same tick', async () => {
    const id = add();
    let calls = 0;
    discord.answer(() => { calls += 1; return calls === 1 ? 429 : 200; });
    expect(await tick()).toEqual(['m', 'm']);
    expect(read(id)).toMatchObject({ status: 'sent', attempts: 0, last_error: null });
  });

  test('a long "slow down" is obeyed, and the rows behind it are not charged a failure', async () => {
    const first = add({ message: 'a', next: at(-2) });
    const second = add({ message: 'b' });
    discord.answer(429, { retry_after: 600 });
    expect(await tick()).toEqual(['a']);
    expect(minutesUntil(read(first).retry_at)).toBeGreaterThan(9.9);
    expect(read(second)).toMatchObject({ attempts: 0, retry_at: null });
    discord.reset();
    expect(await tick()).toEqual(['b']);
  });

  test('a tried row waits behind fresh ones', async () => {
    add({ message: 'old failure', next: at(-100) });
    discord.answer(500);
    await tick();
    discord.reset();
    pass(1);
    add({ message: 'fresh' });
    expect(await tick()).toEqual(['fresh', 'old failure']);
  });
});

describe('editing and "send now" after failures', () => {
  async function givenUp(fields) {
    const id = add(fields);
    discord.answer(500);
    for (let i = 0; i < 10; i++) { await tick(); pass(60); }
    expect(read(id).attempts).toBe(10);
    discord.reset();
    return id;
  }

  test('an edit starts over', async () => {
    const id = await givenUp();
    const res = await api.patch(`${URL}/${id}`).send({ message: 'again' });
    expect(res.body).toMatchObject({ attempts: 0, last_error: null, retry_at: null });
    expect(await tick()).toEqual(['again']);
  });

  test('"send now" that works counts as the delivery: no second copy a minute later', async () => {
    const id = await givenUp();
    expect((await api.post(`${URL}/${id}/fire`)).status).toBe(200);
    expect(read(id)).toMatchObject({ status: 'sent', attempts: 0, last_error: null, retry_at: null });
    expect(await tick()).toEqual([]);
  });

  test('"send now" that fails starts the automatic tries again', async () => {
    const id = await givenUp();
    discord.answer(403);
    expect((await api.post(`${URL}/${id}/fire`)).status).toBe(502);
    expect(read(id)).toMatchObject({ attempts: 0, last_error: 'The bot is not allowed to post in that channel', retry_at: null });
    discord.reset();
    expect(await tick()).toEqual(['m']);
  });

  test('"send now" before the time is extra: the reminder still comes', async () => {
    const id = add({ next: at(30) });
    await api.post(`${URL}/${id}/fire`);
    expect(discord.sent[0].body.nonce).toBeUndefined();
    pass(31);
    expect(await tick()).toEqual(['m']);
  });

  // The version before this one does not know the retry columns. After a roll back and forth, what it wrote must still go out.
  test('a time changed by the older version is not held back by earlier failures', async () => {
    const id = await givenUp();
    db.prepare("UPDATE notifications SET next_fire_at = ?, status = 'pending' WHERE id = ?").run(at(5), id);
    pass(6);
    expect(await tick()).toEqual(['m']);
    expect(read(id)).toMatchObject({ status: 'sent', attempts: 0, last_error: null });
  });
});

describe('long messages', () => {
  const lines = (n) => Array.from({ length: n }, (_, i) => `${i} ${'字'.repeat(90)}`).join('\n');

  test('go out in parts of at most 2000 characters, cut at line breaks, each with its own nonce', async () => {
    const id = add({ title: 'T', message: lines(60) });
    await tick();
    const bodies = discord.sent.map((call) => call.body);
    expect(bodies.length).toBeGreaterThan(2);
    for (const body of bodies) expect(body.content.length).toBeLessThanOrEqual(2000);
    expect(bodies.map((b) => b.content).join('\n')).toBe(`**T**\n${lines(60)}`);
    expect(bodies.map((b) => b.nonce)).toEqual(bodies.map((_, i) => expect.stringMatching(new RegExp(`^${id}-\\d+-${i + 1}$`))));
    for (const body of bodies) expect(body.nonce.length).toBeLessThanOrEqual(25);
    expect(read(id).status).toBe('sent');
  });

  test('a line longer than that is cut without breaking a character in two', async () => {
    add({ message: `a${'🧺'.repeat(1500)}` });
    const parts = await tick();
    expect(parts.join('')).toBe(`a${'🧺'.repeat(1500)}`);
    for (const part of parts) expect(part.isWellFormed?.() ?? !/[\uD800-\uDBFF]$/.test(part)).toBe(true);
  });

  test('when only the first part arrives, the next try sends the rest and not the first again', async () => {
    const id = add({ message: lines(40) });
    let calls = 0;
    discord.answer(() => { calls += 1; return calls === 1 ? 200 : 500; });
    const [first, second] = await tick();
    expect(read(id)).toMatchObject({ status: 'pending', attempts: 1 });
    discord.reset();
    pass(30); // long after Discord stops recognising a repeat by its nonce
    const retried = await tick();
    expect(retried[0]).toBe(second);
    expect(retried).not.toContain(first);
    expect(read(id).status).toBe('sent');
  });
});

describe('stops, restarts and two processes', () => {
  test('when the database cannot be written after sending, it is not sent again, only saved', async () => {
    const id = add();
    const transaction = jest.spyOn(db, 'prepare');
    const realPrepare = Database.prototype.prepare;
    transaction.mockImplementation((sql) => {
      if (/SET last_sent_at/.test(sql)) throw new Error('database or disk is full');
      return realPrepare.call(db, sql);
    });
    expect(await tick()).toEqual(['m']);
    expect(await tick()).toEqual([]);
    expect(read(id).status).toBe('pending');
    transaction.mockRestore();
    expect(await tick()).toEqual([]);
    expect(read(id).status).toBe('sent');
  });

  test('"send now" that arrived but could not be saved still counts as sent, and is not repeated', async () => {
    const id = add();
    const realPrepare = Database.prototype.prepare;
    const prepare = jest.spyOn(db, 'prepare').mockImplementation((sql) => {
      if (/SET last_sent_at/.test(sql)) throw new Error('database or disk is full');
      return realPrepare.call(db, sql);
    });
    expect((await api.post(`${URL}/${id}/fire`)).status).toBe(200);
    expect(await tick()).toEqual([]);
    prepare.mockRestore();
    expect(await tick()).toEqual([]);
    expect(read(id).status).toBe('sent');
  });

  /** A second copy of the scheduler and its database connection, as a restarted or a second process would have. */
  function freshProcess(file) {
    let copy;
    jest.isolateModules(() => {
      const before = process.env.DB_PATH;
      process.env.DB_PATH = file;
      copy = { db: require('../db'), scheduler: require('../scheduler') };
      process.env.DB_PATH = before;
    });
    return copy;
  }

  function oldFile(next) {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'playground-sched-')), 'notifications.db');
    const old = new Database(file);
    old.exec(OLD_NOTIFICATIONS);
    old.prepare("INSERT INTO notifications (message, scheduled_at, next_fire_at) VALUES ('old', ?, ?)").run(next, next);
    old.close();
    return file;
  }

  test('an old-format database opens, gets the columns and keeps its rows', async () => {
    const copy = freshProcess(oldFile('2026-12-01 08:00:00'));
    expect(copy.db.prepare('SELECT * FROM notifications').get())
      .toMatchObject({ message: 'old', next_fire_at: '2026-12-01 08:00:00', attempts: 0, last_error: null, retry_at: null });
    discord.sent.length = 0;
    await copy.scheduler.tick();
    expect(texts()).toEqual(['old']);
    expect(copy.db.prepare('SELECT status FROM notifications').get().status).toBe('sent');
    copy.db.close();
  });

  test('stopped between sending and saving, the restart sends it under the same nonce', async () => {
    const file = oldFile(at(-1));
    const before = freshProcess(file);
    discord.hold();
    before.scheduler.tick().catch(() => {});
    await arrive(1);
    before.db.close(); // the process is gone: nothing gets saved
    discord.release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const after = freshProcess(file);
    await after.scheduler.tick();
    expect(discord.sent.map((call) => call.body.nonce)).toEqual([discord.sent[0].body.nonce, discord.sent[0].body.nonce]);
    expect(discord.sent[0].body.enforce_nonce).toBe(true);
    after.db.close();
  });

  test('two processes sending at the same moment use one nonce, and the schedule moves once', async () => {
    const file = oldFile(at(-1));
    const [one, two] = [freshProcess(file), freshProcess(file)];
    one.db.prepare('UPDATE notifications SET repeat_interval_min = 60').run();
    const due = one.db.prepare('SELECT next_fire_at FROM notifications').get().next_fire_at;
    discord.hold();
    const both = [one.scheduler.tick(), two.scheduler.tick()];
    await arrive(2);
    discord.release();
    await Promise.all(both);
    expect(discord.sent[1].body).toEqual(discord.sent[0].body);
    const next = one.db.prepare('SELECT next_fire_at FROM notifications').get().next_fire_at;
    expect(Math.abs(Date.parse(next) - (Date.parse(due) + 60 * MINUTE))).toBeLessThan(1000);
    one.db.close();
    two.db.close();
  });

  test('stop() waits for the send in flight, starts no other, and saves it', async () => {
    const { scheduler: own, db: ownDb } = freshProcess(oldFile(at(-2)));
    ownDb.prepare("INSERT INTO notifications (message, scheduled_at, next_fire_at) VALUES ('second', ?, ?)").run(at(-1), at(-1));
    discord.hold();
    own.tick();
    await arrive(1);
    let stopped = false;
    const stopping = own.stop().then(() => { stopped = true; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stopped).toBe(false);
    discord.release();
    await stopping;
    expect(texts()).toEqual(['old']);
    expect(ownDb.prepare('SELECT status FROM notifications ORDER BY id').all()).toEqual([{ status: 'sent' }, { status: 'pending' }]);
    ownDb.close();
  });
});

// node-cron looks only at the current second unless told otherwise: a timer running late skips whole minutes.
test('no minute is skipped when the timer runs late', () => {
  scheduler.start();
  const [pattern, , options] = cron.schedule.mock.calls.at(-1);
  expect(pattern).toBe('* * * * *');
  const Scheduler = jest.requireActual('node-cron/src/scheduler');
  let next;
  jest.useFakeTimers({ now: Date.UTC(2027, 0, 1, 0, 0, 0, 300) });
  jest.spyOn(global, 'setTimeout').mockImplementation((fn) => { next = fn; return 1; });
  const seen = new Set();
  const real = new Scheduler(pattern, undefined, options?.recoverMissedExecutions);
  real.on('scheduled-time-matched', (date) => seen.add(Math.floor(date.getTime() / MINUTE)));
  real.start();
  // Every "one second" timer fires a tenth of a second late.
  for (let i = 0; i < 3600; i++) {
    jest.advanceTimersByTime(1100);
    next();
  }
  jest.useRealTimers();
  expect(seen.size).toBeGreaterThanOrEqual(65); // 3600 × 1.1 s = 66 minutes
});
