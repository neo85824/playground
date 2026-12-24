/**
 * The notifications API as it behaved before the rebuild. Discord is a fake on the loopback interface.
 * Ground rules: server/tests/support/characterization.js
 */
process.env.DB_PATH = ':memory:';
const { fakeDiscord } = require('../../../../server/tests/support/fake-discord');
const { defect, appWith, expectError, storedTime } = require('../../../../server/tests/support/characterization');

const discord = fakeDiscord();
const request = require('supertest');
const db = require('../db');
const api = request(appWith({ '/api/notifications': require('../routes/notifications') }));

const URL = '/api/notifications';
const MISSING = 999999;
const inMinutes = (min) => new Date(Date.now() + min * 60000).toISOString();
const create = async (fields = {}) => {
  const res = await api.post(URL).send({ message: 'm', scheduled_at: inMinutes(60), ...fields });
  if (res.status !== 201) throw new Error(`setup failed: ${res.status} ${res.text}`);
  return res.body;
};
const read = async (id) => (await api.get(URL)).body.find((n) => n.id === id);
const set = (id, column, value) => db.prepare(`UPDATE notifications SET ${column} = ? WHERE id = ?`).run(value, id);

beforeAll(() => discord.ready());
beforeEach(() => { discord.reset(); db.exec('DELETE FROM notifications'); });
afterAll(() => discord.close());

describe('create', () => {
  test('message and time are enough: 201 with the whole row', async () => {
    const at = inMinutes(60);
    const res = await api.post(URL).send({ message: '吃藥', scheduled_at: at });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      id: expect.any(Number), title: null, message: '吃藥', scheduled_at: at, next_fire_at: at,
      repeat_interval_min: null, priority: 0, status: 'pending', last_sent_at: null, created_at: expect.any(String),
    });
    expect(Math.abs(storedTime(res.body.created_at) - Date.now())).toBeLessThan(60000);
    expect(discord.sent).toEqual([]);
  });

  test('all fields, as the app sends them', async () => {
    const body = { title: 'Laundry', message: 'line 1\nline 2 "quoted" 🧺', scheduled_at: inMinutes(5), repeat_interval_min: 1440, priority: 2 };
    const res = await api.post(URL).send(body);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ ...body, next_fire_at: body.scheduled_at, status: 'pending' });
  });

  test('"no title" and "no repeat" can be null, empty or 0', async () => {
    for (const none of [null, '', undefined]) {
      expect(await create({ title: none, repeat_interval_min: none })).toMatchObject({ title: null, repeat_interval_min: null });
    }
    expect(await create({ repeat_interval_min: 0, priority: null })).toMatchObject({ repeat_interval_min: null, priority: 0 });
  });

  test('a time that has just passed is accepted (filling in the form can take longer than a minute)', async () => {
    const at = inMinutes(-2);
    expect(await create({ scheduled_at: at })).toMatchObject({ scheduled_at: at, next_fire_at: at, status: 'pending' });
  });

  test.each([[{}], [{ message: 'm' }], [{ message: '', scheduled_at: '2030-01-01T00:00:00Z' }], [{ message: 'm', scheduled_at: '' }]])(
    'missing message or time (%j) is a 400', async (body) => {
      expectError(await api.post(URL).send(body), 400);
      expect((await api.get(URL)).body).toEqual([]);
    });
});

describe('list', () => {
  test('pending, then sent, then cancelled; soonest first inside each group', async () => {
    const make = async (message, minutes, status) => {
      const n = await create({ message, scheduled_at: inMinutes(minutes) });
      if (status) set(n.id, 'status', status);
    };
    await make('cancelled late', 50, 'cancelled');
    await make('sent late', -10, 'sent');
    await make('pending late', 90);
    await make('cancelled soon', 5, 'cancelled');
    await make('pending soon', 1);
    await make('sent early', -99, 'sent');
    await make('pending middle', 30);

    const res = await api.get(URL);
    expect(res.status).toBe(200);
    expect(res.body.map((n) => n.message)).toEqual([
      'pending soon', 'pending middle', 'pending late', 'sent early', 'sent late', 'cancelled soon', 'cancelled late',
    ]);
    expect(res.body[0]).toMatchObject({
      id: expect.any(Number), title: null, message: 'pending soon', scheduled_at: expect.any(String), next_fire_at: expect.any(String),
      repeat_interval_min: null, priority: 0, status: 'pending', last_sent_at: null, created_at: expect.any(String),
    });
  });
});

describe('edit', () => {
  test('only the fields sent change', async () => {
    const n = await create({ title: 't', message: 'm', repeat_interval_min: 30, priority: 1 });
    const patch = async (body) => {
      const res = await api.patch(`${URL}/${n.id}`).send(body);
      expect(res.status).toBe(200);
      return res.body;
    };
    expect(await patch({ message: 'm2' })).toMatchObject({ ...n, message: 'm2' });
    expect(await patch({ title: 't2' })).toMatchObject({ ...n, message: 'm2', title: 't2' });
    expect(await patch({ priority: 0 })).toMatchObject({ title: 't2', priority: 0, repeat_interval_min: 30 });
    expect(await patch({ repeat_interval_min: 60 })).toMatchObject({ repeat_interval_min: 60, next_fire_at: n.next_fire_at });
    expect(await patch({ title: null, repeat_interval_min: 0 })).toMatchObject({ title: null, repeat_interval_min: null, message: 'm2' });
    expect(await patch({})).toMatchObject({ ...n, title: null, message: 'm2', priority: 0, repeat_interval_min: null });
    expect(discord.sent).toEqual([]);
  });

  test('a new time moves the next send; other edits leave the next send of a repeating one alone', async () => {
    const n = await create({ scheduled_at: inMinutes(-600), repeat_interval_min: 60 });
    const next = inMinutes(25);
    set(n.id, 'next_fire_at', next);
    expect((await api.patch(`${URL}/${n.id}`).send({ message: 'x', repeat_interval_min: 120 })).body)
      .toMatchObject({ scheduled_at: n.scheduled_at, next_fire_at: next });

    const at = inMinutes(200);
    expect((await api.patch(`${URL}/${n.id}`).send({ scheduled_at: at })).body).toMatchObject({ scheduled_at: at, next_fire_at: at });
  });

  test.each(['sent', 'cancelled'])('giving a %s one a new time makes it pending again', async (status) => {
    const n = await create();
    set(n.id, 'status', status);
    const at = inMinutes(30);
    const res = await api.patch(`${URL}/${n.id}`).send({ scheduled_at: at });
    expect(res.body).toMatchObject({ id: n.id, status: 'pending', next_fire_at: at });
  });

  test('unknown id is a 404', async () => {
    expectError(await api.patch(`${URL}/${MISSING}`).send({ message: 'x' }), 404);
  });
});

describe('cancel', () => {
  test('answers with the id as text and keeps the row, marked cancelled', async () => {
    const n = await create({ title: 't' });
    const res = await api.delete(`${URL}/${n.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ cancelled: String(n.id) });
    expect(await read(n.id)).toMatchObject({ ...n, status: 'cancelled' });
  });

  test('twice is fine, unknown id is a 404', async () => {
    const n = await create();
    await api.delete(`${URL}/${n.id}`);
    expect((await api.delete(`${URL}/${n.id}`)).status).toBe(200);
    expectError(await api.delete(`${URL}/${MISSING}`), 404);
  });
});

describe('send now', () => {
  test('posts to the configured channel as the bot', async () => {
    const n = await create();
    const res = await api.post(`${URL}/${n.id}/fire`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ fired: true });
    expect(discord.sent).toMatchObject([{
      method: 'POST', path: '/api/v10/channels/fake-channel/messages', authorization: 'Bot fake-token', body: { content: 'm' },
    }]);
  });

  test.each([
    ['with a title: bold first line', { title: 'Laundry', message: 'Move it\nto the dryer' }, '**Laundry**\nMove it\nto the dryer'],
    ['without a title: just the message', { message: '日本語の復習 "now" & later' }, '日本語の復習 "now" & later'],
  ])('text %s', async (_, fields, content) => {
    const n = await create(fields);
    await api.post(`${URL}/${n.id}/fire`);
    expect(discord.sent.map((call) => call.body.content)).toEqual([content]);
  });

  test('records the time, and changes neither the schedule nor the status', async () => {
    const once = await create();
    const repeating = await create({ repeat_interval_min: 15 });
    for (const n of [once, repeating]) {
      await api.post(`${URL}/${n.id}/fire`);
      const after = await read(n.id);
      expect(after).toMatchObject({ ...n, last_sent_at: expect.any(String) });
      expect(Math.abs(storedTime(after.last_sent_at) - Date.now())).toBeLessThan(5000);
    }
  });

  test('works for a sent or cancelled one, which stays that way', async () => {
    for (const status of ['sent', 'cancelled']) {
      const n = await create();
      set(n.id, 'status', status);
      expect((await api.post(`${URL}/${n.id}/fire`)).status).toBe(200);
      expect(await read(n.id)).toMatchObject({ status });
    }
    expect(discord.sent).toHaveLength(2);
  });

  test('when Discord refuses: 502 with a reason, and nothing is recorded', async () => {
    const n = await create();
    discord.answer(403);
    expectError(await api.post(`${URL}/${n.id}/fire`), 502);
    expect(await read(n.id)).toMatchObject({ status: 'pending', last_sent_at: null, next_fire_at: n.next_fire_at });
  });

  test('unknown id is a 404 and sends nothing', async () => {
    expectError(await api.post(`${URL}/${MISSING}/fire`), 404);
    expect(discord.sent).toEqual([]);
  });
});

describe('input that is refused or left alone', () => {
  // Used to be stored, shown with "-" as its time, and never sent.
  test('a time that is not a date is refused', async () => {
    expectError(await api.post(URL).send({ message: 'm', scheduled_at: 'not a date' }), 400);
    const n = await create();
    expectError(await api.patch(`${URL}/${n.id}`).send({ scheduled_at: 'not a date' }), 400);
    expect(await read(n.id)).toMatchObject({ next_fire_at: n.next_fire_at });
  });

  // "" used to unschedule it silently and null was a 500.
  test.each([[''], [null]])('the time cannot be cleared with %j', async (scheduled_at) => {
    const n = await create();
    expectError(await api.patch(`${URL}/${n.id}`).send({ scheduled_at }), 400);
    expect(await read(n.id)).toMatchObject({ next_fire_at: n.next_fire_at });
  });

  // Discord refuses empty messages, so one of these used to be tried every minute, for ever.
  test('a message cannot be blank, when creating or editing', async () => {
    expectError(await api.post(URL).send({ message: '  \n ', scheduled_at: inMinutes(5) }), 400);
    const n = await create();
    expectError(await api.patch(`${URL}/${n.id}`).send({ message: '' }), 400);
  });

  test('a message that is not text is refused', async () => {
    expectError(await api.post(URL).send({ message: { a: 1 }, scheduled_at: inMinutes(5) }), 400);
  });

  // Used to be stored, and sent every minute once due.
  test.each([[-5], ['abc'], [0.5]])('a repeat interval of %j is refused', async (repeat_interval_min) => {
    expectError(await api.post(URL).send({ message: 'm', scheduled_at: inMinutes(5), repeat_interval_min }), 400);
  });

  // The app has no label for anything but 0, 1 and 2.
  test.each([['high'], [7], [-1]])('priority %j is refused', async (priority) => {
    expectError(await api.post(URL).send({ message: 'm', scheduled_at: inMinutes(5), priority }), 400);
  });

  // The app's edit form always sends the original time back. That should not move the next send of a repeating
  // one; fixing a typo used to set it to the first time, long past, and it went out within a minute.
  test('saving a repeating one with its time unchanged keeps the next send', async () => {
    const n = await create({ scheduled_at: inMinutes(-600), repeat_interval_min: 60 });
    const next = inMinutes(25);
    set(n.id, 'next_fire_at', next);
    const res = await api.patch(`${URL}/${n.id}`).send({
      title: null, message: 'typo fixed', scheduled_at: n.scheduled_at, repeat_interval_min: 60, priority: 0,
    });
    expect(res.body).toMatchObject({ message: 'typo fixed', next_fire_at: next });
  });

  // "send now" used to write "YYYY-MM-DD HH:MM:SS".
  test('"send now" stores the time in the same format as the scheduler', async () => {
    const n = await create();
    await api.post(`${URL}/${n.id}/fire`);
    expect((await read(n.id)).last_sent_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/);
  });

  test('editing the text of a sent one does not send it again', async () => {
    const n = await create({ scheduled_at: inMinutes(-5) });
    set(n.id, 'status', 'sent');
    expect((await api.patch(`${URL}/${n.id}`).send({ message: 'typo fixed' })).body)
      .toMatchObject({ status: 'sent', message: 'typo fixed', next_fire_at: n.next_fire_at });
    // The edit form sends every field back, the unchanged time included.
    expect((await api.patch(`${URL}/${n.id}`).send({ title: null, message: 'again', scheduled_at: n.scheduled_at, repeat_interval_min: null, priority: 0 })).body)
      .toMatchObject({ status: 'sent', message: 'again', scheduled_at: n.scheduled_at, next_fire_at: n.next_fire_at });
  });

  // The edit form works in whole minutes, so it sends a stored time back without its seconds.
  test('a time sent back without its seconds counts as unchanged', async () => {
    const n = await create({ scheduled_at: '2030-05-01T10:20:42.500Z', repeat_interval_min: 60 });
    set(n.id, 'next_fire_at', '2030-05-02T03:20:42Z');
    expect((await api.patch(`${URL}/${n.id}`).send({ scheduled_at: '2030-05-01T10:20:00.000Z' })).body)
      .toMatchObject({ scheduled_at: n.scheduled_at, next_fire_at: '2030-05-02T03:20:42Z' });
    expect((await api.patch(`${URL}/${n.id}`).send({ scheduled_at: '2030-05-01T10:21:00.000Z' })).body)
      .toMatchObject({ scheduled_at: '2030-05-01T10:21:00.000Z', next_fire_at: '2030-05-01T10:21:00.000Z' });
  });

  test('a stored time in the old SQLite format is recognised as unchanged', async () => {
    const n = await create({ repeat_interval_min: 60 });
    set(n.id, 'scheduled_at', '2030-05-01 10:20:00');
    set(n.id, 'next_fire_at', '2030-05-03 10:20:00');
    expect((await api.patch(`${URL}/${n.id}`).send({ scheduled_at: '2030-05-01T10:20:00.000Z' })).body)
      .toMatchObject({ next_fire_at: '2030-05-03 10:20:00' });
  });

  // Times without a zone have always meant UTC to the scheduler, whatever the server's own zone is.
  test.each([
    ['2030-01-15T09:30:00Z', '2030-01-15T09:30:00Z'],
    ['2030-01-15T09:30Z', '2030-01-15T09:30Z'],
    ['2030-01-15T09:30:00.123456Z', '2030-01-15T09:30:00.123456Z'],
    ['2030-01-15T17:30:00+08:00', '2030-01-15T09:30:00.000Z'],
    ['2030-01-15T17:30+0800', '2030-01-15T09:30:00.000Z'],
    ['2030-01-15T09:30', '2030-01-15T09:30:00.000Z'],
    ['2030-01-15 09:30:00', '2030-01-15T09:30:00.000Z'],
    ['2030-01-15', '2030-01-15T00:00:00.000Z'],
    ['2028-02-29T00:00:00Z', '2028-02-29T00:00:00Z'],
  ])('the time %s is stored as %s', async (sent, stored) => {
    expect(await create({ scheduled_at: sent })).toMatchObject({ scheduled_at: stored, next_fire_at: stored });
  });

  test.each([['2030-02-30T10:00:00Z'], ['2030-13-01T10:00:00Z'], ['2030-01-15T25:00:00Z'], ['Jan 15 2030 10:00'], ['1'], [1893456000000], ['now']])(
    'the time %j is refused', async (scheduled_at) => {
      expectError(await api.post(URL).send({ message: 'm', scheduled_at }), 400);
    });

  test('the longest text and title, and the longest repeat, are accepted; one more is not', async () => {
    const most = { message: '長'.repeat(8000), title: 't'.repeat(256), repeat_interval_min: 525600 };
    expect(await create(most)).toMatchObject(most);
    for (const over of [{ message: '長'.repeat(8001) }, { title: 't'.repeat(257) }, { repeat_interval_min: 525601 }, { title: 5 }]) {
      expectError(await api.post(URL).send({ message: 'm', scheduled_at: inMinutes(5), ...over }), 400);
    }
  });

  test('numbers sent as text still work, as they always did', async () => {
    expect(await create({ repeat_interval_min: '30', priority: '2' })).toMatchObject({ repeat_interval_min: 30, priority: 2 });
  });

  test('a refused edit changes nothing', async () => {
    const n = await create({ title: 't', repeat_interval_min: 60, priority: 1 });
    for (const bad of [{ message: null }, { repeat_interval_min: -1 }, { priority: 3 }, { title: 'new', message: ' ' }]) {
      expectError(await api.patch(`${URL}/${n.id}`).send(bad), 400);
    }
    expect(await read(n.id)).toEqual(n);
  });
});

describe('known defects, expected to change', () => {
  // Discord's limit is 2000 characters. Should be refused up front or sent in parts, never sent whole and rejected.
  defect('text over the Discord limit is never sent in one piece', async () => {
    const res = await api.post(URL).send({ title: 'long', message: '長'.repeat(2500), scheduled_at: inMinutes(5) });
    if (res.status === 400) return expectError(res, 400);
    await api.post(`${URL}/${res.body.id}/fire`);
    expect(discord.sent.length).toBeGreaterThan(1);
    for (const call of discord.sent) expect(call.body.content.length).toBeLessThanOrEqual(2000);
  });
});
