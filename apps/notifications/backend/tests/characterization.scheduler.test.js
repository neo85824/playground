/**
 * The scheduler as it behaved before the rebuild: node-cron is replaced by a recorder, and each test runs the
 * recorded job by hand. Rows are written with plain SQL in the format the old version stored.
 */
process.env.DB_PATH = ':memory:';
jest.mock('node-cron', () => ({ schedule: jest.fn(() => ({ start() {}, stop() {} })) }));

const { fakeDiscord } = require('../../../../server/tests/support/fake-discord');
const { defect, storedTime } = require('../../../../server/tests/support/characterization');

const discord = fakeDiscord();
const cron = require('node-cron');
const db = require('../db');
const scheduler = require('../scheduler');

const MINUTE = 60000;
const at = (minutes) => new Date(Date.now() + minutes * MINUTE).toISOString();
const add = (fields) => {
  const row = { title: null, message: 'm', next: at(-1), repeat: null, status: 'pending', ...fields };
  return db.prepare(`INSERT INTO notifications (title, message, scheduled_at, repeat_interval_min, status, next_fire_at)
    VALUES (@title, @message, @next, @repeat, @status, @next)`).run(row).lastInsertRowid;
};
const read = (id) => db.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
const sentTexts = () => discord.sent.map((call) => call.body.content);

let job;
async function until(condition, what) {
  const giveUp = Date.now() + 2000;
  while (!condition()) {
    if (Date.now() > giveUp) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
/** One tick of the minute. A due "last" row is added so we know when every row before it has been handled. */
async function tick() {
  const last = add({ message: 'last' });
  await job();
  await until(() => read(last).last_sent_at, 'the tick to finish');
  db.prepare('DELETE FROM notifications WHERE id = ?').run(last);
  const texts = sentTexts().filter((text) => text !== 'last');
  discord.sent.length = 0;
  return texts;
}

beforeAll(async () => {
  for (const method of ['log', 'warn', 'error']) jest.spyOn(console, method).mockImplementation(() => {});
  await discord.ready();
  scheduler.start();
  if (!cron.schedule.mock.calls.length) throw new Error('scheduler.start() no longer uses node-cron: point `job` at its replacement');
  job = cron.schedule.mock.calls[0][1];
});
beforeEach(() => { discord.reset(); db.exec('DELETE FROM notifications'); });
afterAll(() => discord.close());

test('runs every minute', () => {
  expect(cron.schedule.mock.calls[0][0]).toBe('* * * * *');
});

test('a due one-shot goes out once and becomes sent', async () => {
  const id = add({ title: 'Laundry', message: 'Move it to the dryer', next: at(-1) });
  const before = read(id);
  expect(await tick()).toEqual(['**Laundry**\nMove it to the dryer']);
  expect(read(id)).toMatchObject({ status: 'sent', scheduled_at: before.scheduled_at });
  expect(Math.abs(storedTime(read(id).last_sent_at) - Date.now())).toBeLessThan(5000);
  expect(await tick()).toEqual([]);
});

test.each([
  ['ISO with milliseconds', () => at(-1)],
  ['ISO without milliseconds', () => at(-1).replace(/\.\d+Z$/, 'Z')],
  ['SQLite format', () => at(-1).slice(0, 19).replace('T', ' ')],
  ['with a UTC offset', () => new Date(Date.now() - MINUTE + 8 * 60 * MINUTE).toISOString().replace('Z', '+08:00')],
  ['long overdue, e.g. the server was off', () => at(-3 * 24 * 60)],
])('due times stored as %s are recognised', async (_, next) => {
  add({ next: next() });
  expect(await tick()).toEqual(['m']);
});

test('future, cancelled and already sent ones stay where they are', async () => {
  const rows = [add({ next: at(2) }), add({ status: 'cancelled' }), add({ status: 'sent' }), add({ next: at(2), repeat: 15 })];
  const before = rows.map(read);
  expect(await tick()).toEqual([]);
  expect(rows.map(read)).toEqual(before);
});

test('a repeating one stays pending and moves to a later time, at most one interval away', async () => {
  const id = add({ message: '吃藥', repeat: 15, next: at(-1) });
  const before = read(id);
  expect(await tick()).toEqual(['吃藥']);
  const after = read(id);
  expect(after).toMatchObject({ status: 'pending', repeat_interval_min: 15, scheduled_at: before.scheduled_at });
  expect(Math.abs(storedTime(after.last_sent_at) - Date.now())).toBeLessThan(5000);
  expect(storedTime(after.next_fire_at)).toBeGreaterThan(Date.now());
  expect(storedTime(after.next_fire_at)).toBeLessThanOrEqual(Date.now() + 15 * MINUTE);
  expect(await tick()).toEqual([]);
});

test('a repeating one that missed many turns goes out once, not once per missed turn', async () => {
  const id = add({ repeat: 15, next: at(-24 * 60) });
  expect(await tick()).toEqual(['m']);
  expect(storedTime(read(id).next_fire_at)).toBeGreaterThan(Date.now());
  expect(await tick()).toEqual([]);
});

test('everything due goes out in the same tick', async () => {
  add({ message: 'a' });
  add({ message: 'b', repeat: 60 });
  add({ message: 'c' });
  expect((await tick()).sort()).toEqual(['a', 'b', 'c']);
});

test.each([[500], ['reset']])('when Discord fails (%s) both kinds stay due and go out on a later tick', async (failure) => {
  const [once, repeating] = [add({ message: 'once' }), add({ message: 'repeating', repeat: 30 })];
  const before = [read(once), read(repeating)];
  discord.answer(failure);
  await job();
  await until(() => sentTexts().includes('once') && sentTexts().includes('repeating'), 'both attempts');
  expect([read(once), read(repeating)]).toMatchObject(before.map(({ status, last_sent_at, next_fire_at }) => ({ status, last_sent_at, next_fire_at })));

  discord.reset();
  expect((await tick()).sort()).toEqual(['once', 'repeating']);
  expect(read(once).status).toBe('sent');
  expect(read(repeating).status).toBe('pending');
});

describe('known defects, expected to change', () => {
  // A slow answer from Discord should not lead to a second copy. Today every tick that passes meanwhile sends it again.
  defect('a tick that starts while the previous one is still sending does not send twice', async () => {
    add({});
    discord.hold();
    const first = job();
    await until(() => discord.sent.length === 1, 'the first attempt');
    const second = job();
    await new Promise((resolve) => setTimeout(resolve, 50));
    discord.release();
    await Promise.all([first, second]);
    expect(sentTexts()).toEqual(['m']);
  });

  // "Daily at 08:00" should stay at 08:00. Today the next time is counted from when it was sent, so a late or slow
  // send moves every later one.
  defect('a repeating one that goes out late keeps its original rhythm', async () => {
    const next = at(-10);
    const id = add({ repeat: 1440, next });
    await tick();
    expect(Math.abs(storedTime(read(id).next_fire_at) - (Date.parse(next) + 1440 * MINUTE))).toBeLessThan(1000);
  });

  // Should fail when it is created (see the API tests), and must not be sent every minute if such a row exists.
  defect('a bad repeat interval does not send the same thing every minute', async () => {
    add({ repeat: -5 });
    expect(await tick()).toEqual(['m']);
    expect(await tick()).toEqual([]);
  });

  // One message Discord will never accept should be given up on (and shown as failed), not tried every minute for ever.
  defect('a message Discord rejects as invalid is not tried for ever', async () => {
    add({});
    discord.answer(400);
    for (let i = 0; i < 20; i++) await job();
    const attempts = discord.sent.length;
    await job();
    expect(discord.sent.length).toBe(attempts);
  });
});
