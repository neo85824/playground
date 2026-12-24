/**
 * A grade or an undo from a page that is out of date (another tab, an old saved session, a lost reply)
 * must not overwrite what happened since.
 */
const { api, db, newDeck, newCard, cardsOf, clear } = require('../../../../server/tests/support/flashcard-api');
const { expectError, freezeDate } = require('../../../../server/tests/support/characterization');

const log = () => db.prepare('SELECT * FROM review_log ORDER BY id').all();
const schedule = ({ ease_factor, interval_days, repetitions, due_date }) => ({ ease_factor, interval_days, repetitions, due_date });
const newCardIn = async () => newCard((await newDeck()).id);
const current = async (card) => (await cardsOf(card.deck_id)).find((c) => c.id === card.id);
const review = (card, quality, from) => api.post(`/api/cards/${card.id}/review`).send({ quality, from: from && schedule(from) });
const undo = (card, before, graded) => api.put(`/api/cards/${card.id}`).send({ ...schedule(before), undo_review: true, graded });

beforeEach(() => { clear(); db.exec('DELETE FROM review_log'); });
afterEach(() => jest.useRealTimers());

describe('grading with the schedule the page saw', () => {
  test('grades as usual when that is still the schedule', async () => {
    const card = await newCardIn();
    const res = await review(card, 4, card);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ repetitions: 1, interval_days: 1 });
  });

  test('the same answer sent again, after a lost reply, grades once', async () => {
    const card = await newCardIn();
    const first = (await review(card, 4, card)).body;
    const again = await review(card, 4, card);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ ...schedule(first), nextReview: first.due_date });
    expect(log()).toHaveLength(1);
    expect(schedule(await current(card))).toEqual(schedule(first));
  });

  test.each([4, 1])('a card graded elsewhere since is left as it is, also for grade %i', async (quality) => {
    const card = await newCardIn();
    const other = (await review(card, 5, card)).body;
    const res = await review(card, quality, card);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'changed', card: { id: card.id, ...schedule(other) } });
    expect(log()).toHaveLength(1);
    expect(schedule(await current(card))).toEqual(schedule(other));
  });

  test('a schedule that cannot be one is refused', async () => {
    const card = await newCardIn();
    for (const from of [5, 'x', null, { repetitions: -1 }]) {
      expectError(await api.post(`/api/cards/${card.id}/review`).send({ quality: 4, from }), 400);
    }
    expect(log()).toEqual([]);
  });

  test('without it, every request grades, as before', async () => {
    const card = await newCardIn();
    await review(card, 4);
    await review(card, 4);
    expect(log()).toHaveLength(2);
  });
});

describe('taking a grade back', () => {
  test('works for the latest grade, and for the one before after that', async () => {
    const card = await newCardIn();
    const first = (await review(card, 1)).body;
    await review(card, 4);
    expect((await undo(card, first, 4)).status).toBe(200);
    expect((await undo(card, card, 1)).status).toBe(200);
    expect(schedule(await current(card))).toEqual(schedule(card));
    expect(log()).toEqual([]);
  });

  test('sent again after a lost reply, it takes back nothing more', async () => {
    const card = await newCardIn();
    const first = (await review(card, 1)).body;
    await review(card, 4);
    await undo(card, first, 4);
    expect((await undo(card, first, 4)).status).toBe(200);
    expect(log()).toHaveLength(1);
    expect(schedule(await current(card))).toEqual(schedule(first));
  });

  test('is refused when the card has been graded again since', async () => {
    const card = await newCardIn();
    await review(card, 4);
    const later = (await review(card, 5)).body;
    const res = await undo(card, card, 4);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('changed');
    expect(schedule(await current(card))).toEqual(schedule(later));
    expect(log()).toHaveLength(2);
  });

  test('is refused when a later grade ended in the same numbers', async () => {
    freezeDate('2027-03-01T10:00:00+08:00');
    const card = await newCard((await newDeck()).id);
    await api.put(`/api/cards/${card.id}`).send({ ease_factor: 1.3, interval_days: 1, repetitions: 0, due_date: '2027-03-01' });
    const floor = await current(card);
    await review(card, 1);
    freezeDate('2027-03-02T10:00:00+08:00');
    const later = (await review(card, 1)).body;
    expect((await undo(card, floor, 1)).status).toBe(409);
    expect(schedule(await current(card))).toEqual(schedule(later));
  });

  // Grades given before there were records: the numbers have to be what that grade makes of the old ones.
  test.each([[1, 200], [3, 409]])('without a record, grade %i against a card graded Again: %i', async (graded, status) => {
    const card = await newCardIn();
    await api.put(`/api/cards/${card.id}`).send({ ease_factor: 1.96, interval_days: 1, repetitions: 0, due_date: '2027-03-02' });
    expect((await undo(card, card, graded)).status).toBe(status);
  });

  test('needs the whole schedule and a grade from 0 to 5', async () => {
    const card = await newCardIn();
    await review(card, 4);
    for (const body of [{ graded: 4 }, { ...schedule(card), graded: 9 }, { ...schedule(card), graded: '4' }]) {
      expectError(await api.put(`/api/cards/${card.id}`).send({ ...body, undo_review: true }), 400);
    }
    expect(log()).toHaveLength(1);
  });
});

describe('a grade given before Hard and Easy had their own intervals', () => {
  // Then every passing grade gave what Good gives. This is a card at 15 days that was graded so.
  const START = { ease_factor: 2.5, interval_days: 15, repetitions: 3, due_date: '2027-03-01' };
  const EASE_AFTER = { 3: 2.36, 5: 2.6 };

  async function gradedThen(quality, { recorded = true } = {}) {
    const card = await newCardIn();
    const after = { ease_factor: EASE_AFTER[quality], interval_days: 38, repetitions: 4, due_date: '2027-04-18' };
    await api.put(`/api/cards/${card.id}`).send(after);
    if (recorded) {
      db.prepare('INSERT INTO review_log (card_id, deck_id, quality, reviewed_at, "before") VALUES (?, ?, ?, ?, ?)')
        .run(card.id, card.deck_id, quality, '2027-03-11T01:00:00.000Z', JSON.stringify(START));
    }
    return { card, after };
  }

  test.each([[3, true], [5, true], [3, false], [5, false]])('can be taken back (grade %i, recorded: %s)', async (quality, recorded) => {
    const { card } = await gradedThen(quality, { recorded });
    const res = await undo(card, START, quality);
    expect(res.status).toBe(200);
    expect(schedule(await current(card))).toEqual(START);
    expect(log()).toEqual([]);
  });

  test.each([3, 5])('sent again after a lost reply, grade %i is not given twice', async (quality) => {
    const { card, after } = await gradedThen(quality);
    const res = await review(card, quality, START);
    expect(res.status).toBe(200);
    expect(schedule(await current(card))).toEqual(after);
    expect(log()).toHaveLength(1);
  });

  test('is still refused once the card has been graded again', async () => {
    const { card } = await gradedThen(5);
    const later = (await review(card, 4)).body;
    const res = await undo(card, START, 5);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('changed');
    expect(schedule(await current(card))).toEqual(schedule(later));
  });
});
