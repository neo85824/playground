/**
 * History, status, restore and the ?status= filter, as the API contract describes them. The history is a
 * record on the side: nothing here may change what is sent, or how often.
 */
process.env.DB_PATH = ':memory:';
jest.mock('node-cron', () => ({ schedule: jest.fn(() => ({ stop: jest.fn() })) }));

const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { fakeDiscord } = require('../../../../server/tests/support/fake-discord');
const { appWith, expectError } = require('../../../../server/tests/support/characterization');
const { OLD_NOTIFICATIONS } = require('../../../../e2e/support/seed.cjs');

const discord = fakeDiscord();
const request = require('supertest');
const db = require('../db');
const scheduler = require('../scheduler');
const history = require('../history');
const api = request(appWith({ '/api/notifications': require('../routes/notifications') }));

const URL = '/api/notifications';
const MINUTE = 60000;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
const realNow = Date.now;
let skew = 0;
const now = () => realNow() + skew;
const pass = (minutes) => { skew += minutes * MINUTE; };
const at = (minutes) => new Date(now() + minutes * MINUTE).toISOString();
const add = (fields = {}) => {
  const row = { title: null, message: 'm', next: at(-1), repeat: null, status: 'pending', priority: 0, ...fields };
  return db.prepare(`INSERT INTO notifications (title, message, scheduled_at, repeat_interval_min, status, priority, next_fire_at)
    VALUES (@title, @message, @next, @repeat, @status, @priority, @next)`).run(row).lastInsertRowid;
};
const read = (id) => db.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
const texts = () => discord.sent.map((call) => call.body.content);
const items = async (query = '') => (await api.get(`${URL}/history${query}`).expect(200)).body.items;

beforeAll(() => discord.ready());
beforeEach(() => {
  for (const method of ['log', 'warn', 'error']) jest.spyOn(console, method).mockImplementation(() => {});
  skew = 0;
  jest.spyOn(Date, 'now').mockImplementation(now);
  discord.reset();
  db.exec('DELETE FROM notifications; DELETE FROM send_log');
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => discord.close());

describe('the list', () => {
  test('a row carries attempts, last_error and retry_at', async () => {
    add();
    discord.answer(500);
    await scheduler.tick();
    const [row] = (await api.get(URL).expect(200)).body;
    expect(row).toMatchObject({ attempts: 1, last_error: 'Discord had a problem (error 500)', retry_at: expect.stringMatching(ISO) });
  });

  test('?status= keeps only those rows, in the usual order', async () => {
    add({ message: 'later', next: at(60) });
    add({ message: 'sooner', next: at(30) });
    add({ message: 'done', status: 'sent' });
    add({ message: 'dropped', status: 'cancelled' });
    const messages = async (query) => (await api.get(`${URL}${query}`).expect(200)).body.map((row) => row.message);
    expect(await messages('?status=pending')).toEqual(['sooner', 'later']);
    expect(await messages('?status=sent')).toEqual(['done']);
    expect(await messages('?status=cancelled')).toEqual(['dropped']);
    expect(await messages('')).toEqual(['sooner', 'later', 'done', 'dropped']);
  });

  test.each(['?status=gone', '?status=pending&status=sent'])('%s is a 400', async (query) => {
    expectError(await api.get(`${URL}${query}`), 400);
  });
});

describe('restore', () => {
  const restore = (id, body) => api.post(`${URL}/${id}/restore`).send(body);

  test('makes a cancelled reminder pending again and returns the row', async () => {
    const next = at(60);
    const id = add({ next, status: 'cancelled' });
    db.prepare("UPDATE notifications SET attempts = 3, last_error = 'x', retry_at = ?, retry_for = next_fire_at WHERE id = ?").run(at(-1), id);
    const res = await restore(id).expect(200);
    expect(res.body).toMatchObject({ id, status: 'pending', next_fire_at: next, attempts: 0, last_error: null, retry_at: null });
    expect(read(id).status).toBe('pending');
  });

  test('a repeating one whose time has passed takes its next turn on its own rhythm, without sending now', async () => {
    const anchor = at(-3 * 1440 - 30);
    const id = add({ next: anchor, repeat: 1440, status: 'cancelled' });
    const res = await restore(id).expect(200);
    expect(res.body.status).toBe('pending');
    expect(Math.abs(Date.parse(res.body.next_fire_at) - (Date.parse(anchor) + 4 * 1440 * MINUTE))).toBeLessThan(1000);
    await scheduler.tick();
    expect(texts()).toEqual([]);
  });

  test.each(['cancelled', 'sent'])('a %s one-off whose time has passed is a 409 until a time is given', async (status) => {
    const id = add({ status });
    const refused = await restore(id);
    expectError(refused, 409);
    expect(refused.body.code).toBe('time_passed');
    expect(read(id).status).toBe(status);

    const later = at(120);
    const res = await restore(id, { scheduled_at: later }).expect(200);
    expect(res.body).toMatchObject({ status: 'pending', scheduled_at: later, next_fire_at: later });
  });

  test('a time that is not a time is a 400', async () => {
    const id = add({ status: 'cancelled' });
    expectError(await restore(id, { scheduled_at: 'soon' }), 400);
    expect(read(id).status).toBe('cancelled');
  });

  test('a reminder that is pending already stays as it is', async () => {
    const id = add({ next: at(60) });
    const before = read(id);
    expect((await restore(id, { scheduled_at: at(999) }).expect(200)).body).toMatchObject({ next_fire_at: before.next_fire_at });
    expect(read(id)).toEqual(before);
  });

  test('an unknown id is a 404', async () => {
    expectError(await restore(987654), 404);
  });
});

describe('"send now" errors', () => {
  test.each([
    [400, 'discord_rejected', 'Discord rejected the message'],
    [401, 'discord_bad_token', 'Discord refused the bot token'],
    [403, 'discord_forbidden', 'The bot is not allowed to post in that channel'],
    [404, 'discord_no_channel', 'Discord could not find the channel'],
    [503, 'discord_unavailable', 'Discord had a problem (error 503)'],
    ['reset', 'discord_unreachable', 'Could not reach Discord'],
  ])('%s is a 502 with a sentence and the code %s', async (answer, code, error) => {
    const id = add({ next: at(60) });
    discord.answer(answer);
    const res = await api.post(`${URL}/${id}/fire`);
    expect({ status: res.status, body: res.body }).toEqual({ status: 502, body: { error, code } });
  });

  test('a problem of our own is not blamed on Discord', async () => {
    const id = add();
    const real = Database.prototype.prepare;
    jest.spyOn(db, 'prepare').mockImplementation((sql) => {
      if (/due_epoch/.test(sql)) throw new Error('database disk image is malformed');
      return real.call(db, sql);
    });
    const res = await api.post(`${URL}/${id}/fire`);
    expect(res.status).toBe(500);
    expect(discord.sent).toHaveLength(0);
  });

  test('Discord\'s reason still arrives when saving it fails', async () => {
    const id = add();
    db.prepare("UPDATE notifications SET last_error = 'before' WHERE id = ?").run(id);
    const real = Database.prototype.prepare;
    jest.spyOn(db, 'prepare').mockImplementation((sql) => {
      if (/UPDATE notifications/.test(sql)) throw new Error('database or disk is full');
      return real.call(db, sql);
    });
    discord.answer(401);
    const res = await api.post(`${URL}/${id}/fire`);
    expect({ status: res.status, code: res.body.code }).toEqual({ status: 502, code: 'discord_bad_token' });
  });
});

describe('history', () => {
  test('records what the scheduler sent: what, when, and for which time', async () => {
    const id = add({ title: 'T', message: 'water', priority: 2 });
    const due = read(id).next_fire_at;
    await scheduler.tick();
    const [item, ...rest] = await items();
    expect(rest).toEqual([]);
    expect(item).toEqual({
      id: expect.any(Number), notification_id: id, title: 'T', message: 'water', priority: 2,
      sent_at: expect.stringMatching(ISO), scheduled_for: expect.stringMatching(ISO), kind: 'scheduled', ok: true, error: null,
    });
    expect(Math.abs(Date.parse(item.scheduled_for) - Date.parse(due))).toBeLessThan(1000);
  });

  test('records every failed try with its reason', async () => {
    add();
    discord.answer(500);
    await scheduler.tick();
    pass(1);
    discord.answer(200);
    await scheduler.tick();
    expect((await items()).map(({ ok, error }) => ({ ok, error }))).toEqual([
      { ok: true, error: null },
      { ok: false, error: 'Discord had a problem (error 500)' },
    ]);
  });

  test('records "send now", worked or not; before the time it names no occurrence', async () => {
    const id = add({ next: at(60) });
    await api.post(`${URL}/${id}/fire`).expect(200);
    pass(1);
    discord.answer(403);
    await api.post(`${URL}/${id}/fire`).expect(502);
    expect(await items()).toMatchObject([
      { kind: 'manual', ok: false, error: 'The bot is not allowed to post in that channel', scheduled_for: null },
      { kind: 'manual', ok: true, error: null, scheduled_for: null },
    ]);
  });

  test('keeps the text that was actually sent, whatever happens to the reminder later', async () => {
    const id = add({ message: 'as sent' });
    await scheduler.tick();
    await api.patch(`${URL}/${id}`).send({ message: 'edited later' }).expect(200);
    await api.delete(`${URL}/${id}`).expect(200);
    expect(await items()).toMatchObject([{ message: 'as sent' }]);
  });

  test('is newest first and pages with limit and before, without gaps or repeats', async () => {
    for (let i = 1; i <= 5; i++) { add({ message: `n${i}`, next: at(-10 + i) }); }
    await scheduler.tick(); // five entries, most of them within one second
    const seen = [];
    let cursor = '';
    for (let page = 0; page < 3; page++) {
      const res = await api.get(`${URL}/history?limit=2${cursor}`).expect(200);
      seen.push(...res.body.items.map((item) => item.message));
      expect(res.body.next === null).toBe(page === 2);
      cursor = `&before=${encodeURIComponent(res.body.next)}`;
    }
    expect(seen).toEqual(['n5', 'n4', 'n3', 'n2', 'n1']);
  });

  test('gives 50 at a time unless told otherwise', async () => {
    for (let i = 0; i < 51; i++) history.add({ id: 1, message: 'm' }, { kind: 'manual' });
    const res = await api.get(`${URL}/history`).expect(200);
    expect(res.body.items).toHaveLength(50);
    expect(res.body.next).toEqual(expect.any(String));
  });

  test.each(['?limit=0', '?limit=201', '?limit=ten', '?before=yesterday', '?limit=1&limit=2'])('%s is a 400', async (query) => {
    expectError(await api.get(`${URL}/history${query}`), 400);
  });

  test('keeps the newest 2000 entries and no more', async () => {
    expect(history.KEEP).toBe(2000);
    db.transaction(() => {
      for (let i = 1; i <= history.KEEP + 25; i++) history.add({ id: 1, message: `n${i}` }, { kind: 'scheduled' });
    })();
    expect(db.prepare('SELECT COUNT(*) AS n FROM send_log').get().n).toBe(history.KEEP);
    expect(db.prepare('SELECT message FROM send_log ORDER BY id LIMIT 1').get().message).toBe('n26');
    expect((await items('?limit=1'))[0].message).toBe(`n${history.KEEP + 25}`);
  });

  /** The history cannot be written, as with a full disk or a damaged table. */
  function breakLog() {
    const real = Database.prototype.prepare;
    jest.spyOn(db, 'prepare').mockImplementation((sql) => {
      if (/INTO send_log/.test(sql)) throw new Error('database or disk is full');
      return real.call(db, sql);
    });
  }

  test('a history that cannot be written sends nothing twice and holds nothing up', async () => {
    const once = add({ message: 'once', next: at(-2) });
    const hourly = add({ message: 'hourly', repeat: 60 });
    breakLog();
    await scheduler.tick();
    pass(1);
    await scheduler.tick();
    expect(texts()).toEqual(['once', 'hourly']);
    expect(read(once).status).toBe('sent');
    expect(Date.parse(read(hourly).next_fire_at)).toBeGreaterThan(now());
  });

  test('a history that cannot be written does not turn a successful "send now" into an error', async () => {
    const id = add({ next: at(60) });
    breakLog();
    expect((await api.post(`${URL}/${id}/fire`)).body).toEqual({ fired: true });
    expect(discord.sent).toHaveLength(1);
  });

  test('a history that cannot be written still leaves a failure to be retried', async () => {
    const id = add();
    breakLog();
    discord.answer(500);
    await scheduler.tick();
    expect(read(id)).toMatchObject({ attempts: 1, last_error: 'Discord had a problem (error 500)' });
  });

  test('a send whose saving fails is in the history once', async () => {
    add();
    const real = Database.prototype.prepare;
    const prepare = jest.spyOn(db, 'prepare').mockImplementation((sql) => {
      if (/SET last_sent_at/.test(sql)) throw new Error('database or disk is full');
      return real.call(db, sql);
    });
    await scheduler.tick();
    prepare.mockRestore();
    await scheduler.tick();
    expect(texts()).toEqual(['m']);
    expect(await items()).toHaveLength(1);
  });

  test('takes over, once, the reminders an older version had already sent', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'playground-history-')), 'notifications.db');
    const old = new Database(file);
    old.exec(OLD_NOTIFICATIONS);
    const insert = old.prepare(`INSERT INTO notifications (title, message, scheduled_at, next_fire_at, status, last_sent_at)
      VALUES (?, ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', ?, ?)`);
    insert.run('T', 'second', 'sent', '2026-12-02 09:00:00');
    insert.run(null, 'first', 'sent', '2026-12-01T09:00:00.500Z');
    insert.run(null, 'never sent', 'sent', null);
    insert.run(null, 'waiting', 'pending', '2026-12-01T09:00:00Z');
    old.close();
    for (let open = 0; open < 2; open++) {
      let copy;
      jest.isolateModules(() => {
        const before = process.env.DB_PATH;
        process.env.DB_PATH = file;
        copy = { db: require('../db'), history: require('../history') };
        process.env.DB_PATH = before;
      });
      expect(copy.history.list({}).items).toMatchObject([
        { notification_id: 1, title: 'T', message: 'second', sent_at: '2026-12-02T09:00:00Z', scheduled_for: null, kind: 'scheduled', ok: true },
        { notification_id: 2, message: 'first', sent_at: '2026-12-01T09:00:00Z', ok: true },
      ]);
      copy.db.close();
    }
  });
});

describe('status', () => {
  const status = async () => (await api.get(`${URL}/status`).expect(200)).body;

  test('gives the time, the zone and whether the scheduler runs and ticked', async () => {
    let fresh;
    jest.isolateModules(() => { fresh = require('../scheduler'); });
    expect(fresh.state()).toEqual({ running: false, last_tick_at: null });
    expect(await status()).toMatchObject({
      now: expect.stringMatching(ISO), timezone: 'Asia/Taipei',
      scheduler: { running: false },
      discord: { configured: true, last_ok_at: null, last_error: null, last_error_at: null },
    });
    scheduler.start();
    await scheduler.tick();
    expect((await status()).scheduler).toEqual({ running: true, last_tick_at: expect.stringMatching(ISO) });
    await scheduler.stop();
    expect((await status()).scheduler.running).toBe(false);
  });

  test('gives the last success and the last failure', async () => {
    const id = add({ next: at(60) });
    await api.post(`${URL}/${id}/fire`).expect(200);
    pass(1);
    discord.answer(401);
    await api.post(`${URL}/${id}/fire`).expect(502);
    const { discord: seen } = await status();
    expect(seen).toMatchObject({ last_error: 'Discord refused the bot token', last_ok_at: expect.stringMatching(ISO) });
    expect(Date.parse(seen.last_error_at)).toBeGreaterThan(Date.parse(seen.last_ok_at));
  });

  test.each(['DISCORD_BOT_TOKEN', 'DISCORD_CHANNEL_ID'])('says Discord is not configured without %s', async (name) => {
    const value = process.env[name];
    delete process.env[name];
    try {
      expect((await status()).discord.configured).toBe(false);
    } finally {
      process.env[name] = value;
    }
  });
});
