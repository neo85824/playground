/** The review day changes at midnight in Taipei, whatever timezone the server is in. */
const { api, db, newDeck, newCard, clear } = require('../../../../server/tests/support/flashcard-api');
const { freezeDate } = require('../../../../server/tests/support/characterization');
const { today, addDays } = require('../day');

const zone = process.env.TZ;
beforeEach(clear);
afterEach(() => {
  jest.useRealTimers();
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

const dueIds = async (deckId) => (await api.get(`/api/decks/${deckId}/due`)).body.map((card) => card.id);
const setDue = (card, due) => db.prepare('UPDATE cards SET due_date = ? WHERE id = ?').run(due, card.id);

describe.each(['UTC', 'America/Los_Angeles', 'Asia/Taipei', 'Pacific/Kiritimati'])('with the server in %s', (tz) => {
  beforeEach(() => { process.env.TZ = tz; });

  test.each([
    ['2027-03-10T23:59:59.999+08:00', '2027-03-10'],
    ['2027-03-11T00:00:00.000+08:00', '2027-03-11'],
    ['2027-03-11T07:59:59.999+08:00', '2027-03-11'],
    ['2027-03-11T08:00:00.000+08:00', '2027-03-11'],
    ['2026-12-31T16:00:00.000Z', '2027-01-01'],
  ])('at %s it is %s', async (moment, day) => {
    freezeDate(moment);
    expect(today()).toBe(day);
    const deck = await newDeck();
    const [due, tomorrow] = [await newCard(deck.id), await newCard(deck.id)];
    setDue(due, day);
    setDue(tomorrow, addDays(day, 1));
    expect(await dueIds(deck.id)).toEqual([due.id]);
    const other = await newCard(deck.id);
    expect((await api.post(`/api/cards/${other.id}/review`).send({ quality: 4 })).body.due_date).toBe(addDays(day, 1));
  });
});

test('adding days crosses months, years and leap days', () => {
  expect(addDays('2027-01-31', 1)).toBe('2027-02-01');
  expect(addDays('2027-12-31', 1)).toBe('2028-01-01');
  expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  expect(addDays('2027-03-01', 0)).toBe('2027-03-01');
  expect(addDays('2027-03-01', 36500)).toBe('2127-02-05');
});

// Dates stored under the old rule (the UTC day) are never later than under the new one, so nothing that was due
// disappears, and nothing is rewritten.
test('a card that was due by the UTC day is still due, and its date is left as it is', async () => {
  const deck = await newDeck();
  const card = await newCard(deck.id);
  for (const moment of ['2027-03-10T23:30:00Z', '2027-03-10T15:59:00Z', '2027-03-10T16:01:00Z', '2027-03-11T00:00:00Z']) {
    freezeDate(moment);
    setDue(card, new Date().toISOString().split('T')[0]); // due today by the old rule
    const stored = db.prepare('SELECT due_date FROM cards WHERE id = ?').pluck().get(card.id);
    expect(await dueIds(deck.id)).toEqual([card.id]);
    expect(db.prepare('SELECT due_date FROM cards WHERE id = ?').pluck().get(card.id)).toBe(stored);
  }
});
