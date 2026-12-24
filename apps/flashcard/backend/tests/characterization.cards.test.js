/** Cards, spaced repetition and undo as they behaved before the rebuild. */
const { api, db, newDeck, newCard, cardsOf, learn, clear } = require('../../../../server/tests/support/flashcard-api');
const { expectError, freezeDate } = require('../../../../server/tests/support/characterization');

const MISSING = 999999;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/**
 * Acceptable dates for "`days` from now": in UTC (how it worked) or in Taipei (how it should work), which differ
 * from 00:00 to 08:00 in Taipei. Pass the time the test began, in case midnight passes while it runs.
 */
const inDays = (days, since = Date.now()) => [since, Date.now()].flatMap((now) => [now, now + 8 * HOUR])
  .map((ms) => new Date(ms + days * DAY).toISOString().slice(0, 10));
const review = (card, quality) => api.post(`/api/cards/${card.id}/review`).send({ quality });
const words = (rows) => rows.map((row) => row.word);

beforeEach(clear);
afterEach(() => jest.useRealTimers());

describe('adding cards', () => {
  test('answers 201 with the whole row and new-card defaults', async () => {
    const deck = await newDeck();
    const res = await api.post(`/api/decks/${deck.id}/cards`).send({ word: '改札口', translation: '驗票口' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      id: expect.any(Number), deck_id: deck.id, word: '改札口', translation: '驗票口', position: 0,
      ease_factor: 2.5, interval_days: 0, repetitions: 0, due_date: null, created_at: expect.any(String),
    });
  });

  test('positions count up from 0, per deck', async () => {
    const [deck, other] = [await newDeck(), await newDeck()];
    const positions = [];
    for (let i = 0; i < 3; i++) positions.push((await newCard(deck.id)).position);
    expect(positions).toEqual([0, 1, 2]);
    expect((await newCard(other.id)).position).toBe(0);
  });

  test('an explicit position is used as is (0 too), and counting goes on after the highest one', async () => {
    const deck = await newDeck();
    expect((await newCard(deck.id, { word: 'ten', position: 10 })).position).toBe(10);
    expect((await newCard(deck.id, { word: 'zero', position: 0 })).position).toBe(0);
    expect((await newCard(deck.id, { word: 'next' })).position).toBe(11);
    expect(words(await cardsOf(deck.id))).toEqual(['zero', 'ten', 'next']);
  });

  test('a freed position at the end is used again', async () => {
    const deck = await newDeck();
    await newCard(deck.id);
    const last = await newCard(deck.id);
    await api.delete(`/api/cards/${last.id}`);
    expect((await newCard(deck.id)).position).toBe(1);
  });

  test('text is kept exactly, including quotes, line breaks and emoji', async () => {
    const deck = await newDeck();
    const text = { word: 'a "quoted", word\nsecond line', translation: '𠮷野家 🍜 <b>&amp;</b>' };
    await newCard(deck.id, text);
    expect(await cardsOf(deck.id)).toMatchObject([text]);
  });

  test.each([[{}], [{ word: 'a' }], [{ translation: 'b' }], [{ word: '', translation: 'b' }], [{ word: 'a', translation: '' }]])(
    'missing word or translation (%j) is a 400', async (body) => {
      const deck = await newDeck();
      expectError(await api.post(`/api/decks/${deck.id}/cards`).send(body), 400);
      expect(await cardsOf(deck.id)).toEqual([]);
    });
});

describe('listing cards', () => {
  test('by position, ties by age, only this deck', async () => {
    const [deck, other] = [await newDeck(), await newDeck()];
    await newCard(deck.id, { word: 'c', position: 5 });
    await newCard(deck.id, { word: 'a', position: 2 });
    await newCard(deck.id, { word: 'b', position: 2 });
    await newCard(other.id, { word: 'other' });
    const res = await api.get(`/api/decks/${deck.id}/cards`);
    expect(res.status).toBe(200);
    expect(words(res.body)).toEqual(['a', 'b', 'c']);
  });
});

describe('editing a card', () => {
  test('only the fields sent change', async () => {
    const deck = await newDeck();
    const card = await newCard(deck.id, { word: 'w', translation: 't' });
    const put = async (body) => {
      const res = await api.put(`/api/cards/${card.id}`).send(body);
      expect(res.status).toBe(200);
      return res.body;
    };
    expect(await put({ word: 'w2' })).toMatchObject({ ...card, word: 'w2' });
    expect(await put({ translation: 't2' })).toMatchObject({ ...card, word: 'w2', translation: 't2' });
    expect(await put({ position: 9 })).toMatchObject({ ...card, word: 'w2', translation: 't2', position: 9 });
    expect(await put({ position: 0 })).toMatchObject({ position: 0 });
    expect(await put({})).toMatchObject({ ...card, word: 'w2', translation: 't2', position: 0 });
    expect(await put({ word: null, translation: null })).toMatchObject({ word: 'w2', translation: 't2' });
    expect(await cardsOf(deck.id)).toMatchObject([{ word: 'w2', translation: 't2', position: 0 }]);
  });

  test('changing the text leaves the review schedule alone', async () => {
    const card = await newCard((await newDeck()).id);
    const reviewed = (await review(card, 4)).body;
    const res = await api.put(`/api/cards/${card.id}`).send({ word: 'fixed typo' });
    expect(res.body).toMatchObject({
      word: 'fixed typo', ease_factor: reviewed.ease_factor, interval_days: 1, repetitions: 1, due_date: reviewed.due_date,
    });
  });

  test('each schedule field can be set on its own', async () => {
    const card = await newCard((await newDeck()).id);
    const put = async (body) => (await api.put(`/api/cards/${card.id}`).send(body)).body;
    expect(await put({ ease_factor: 1.96 })).toMatchObject({ ease_factor: 1.96, interval_days: 0, repetitions: 0, due_date: null });
    expect(await put({ interval_days: 12 })).toMatchObject({ ease_factor: 1.96, interval_days: 12, repetitions: 0, due_date: null });
    expect(await put({ repetitions: 3 })).toMatchObject({ ease_factor: 1.96, interval_days: 12, repetitions: 3, due_date: null });
    expect(await put({ due_date: '2027-01-31' })).toMatchObject({ ease_factor: 1.96, interval_days: 12, repetitions: 3, due_date: '2027-01-31' });
    expect(await put({ due_date: null, repetitions: 0 })).toMatchObject({ ease_factor: 1.96, interval_days: 12, repetitions: 0, due_date: null });
  });

  test('unknown card is a 404', async () => {
    expectError(await api.put(`/api/cards/${MISSING}`).send({ word: 'x' }), 404);
  });
});

describe('deleting a card', () => {
  test('answers with the id as text; the others keep their positions', async () => {
    const deck = await newDeck();
    const [a, b, c] = [await newCard(deck.id, { word: 'a' }), await newCard(deck.id, { word: 'b' }), await newCard(deck.id, { word: 'c' })];
    const res = await api.delete(`/api/cards/${b.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ deleted: String(b.id) });
    expect(await cardsOf(deck.id)).toMatchObject([{ id: a.id, position: 0 }, { id: c.id, position: 2 }]);
  });

  test('works for a card that has been studied, and keeps that history', async () => {
    const deck = await newDeck();
    const card = await newCard(deck.id);
    await learn(deck.id, card.id, true);
    await learn(deck.id, card.id, false);
    expect((await api.delete(`/api/cards/${card.id}`)).status).toBe(200);
    expect(await cardsOf(deck.id)).toEqual([]);
    expect(db.prepare('SELECT deck_id, card_id, knew_it FROM learn_sessions ORDER BY id').all())
      .toMatchObject([{ deck_id: deck.id, card_id: null, knew_it: 1 }, { deck_id: deck.id, card_id: null, knew_it: 0 }]);
  });

  test('unknown card is a 404', async () => {
    expectError(await api.delete(`/api/cards/${MISSING}`), 404);
  });
});

describe('spaced repetition', () => {
  // The app's buttons send 1 (Again), 3 (Hard), 4 (Good) and 5 (Easy).
  test.each([
    [0, { repetitions: 0, interval_days: 1, ease_factor: 1.7 }],
    [1, { repetitions: 0, interval_days: 1, ease_factor: 1.96 }],
    [2, { repetitions: 0, interval_days: 1, ease_factor: 2.18 }],
    [3, { repetitions: 1, interval_days: 1, ease_factor: 2.36 }],
    [4, { repetitions: 1, interval_days: 1, ease_factor: 2.5 }],
    [5, { repetitions: 1, interval_days: 3, ease_factor: 2.6 }],
  ])('first review with quality %i', async (quality, expected) => {
    const card = await newCard((await newDeck()).id);
    const since = Date.now();
    const res = await review(card, quality);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: card.id, deck_id: card.deck_id, word: card.word, translation: card.translation, position: 0, ...expected });
    expect(res.body.nextReview).toMatch(/^\d{4}-\d\d-\d\d$/);
    expect(res.body.due_date).toBe(res.body.nextReview);
    expect(inDays(expected.interval_days, since)).toContain(res.body.nextReview);
    expect(await cardsOf(card.deck_id)).toMatchObject([{ ...expected, due_date: res.body.nextReview }]);
  });

  test.each([
    ['fail: 0 to 2 start over at one day', [0, 1, 2], { repetitions: 0, interval_days: 1 }],
  ])('%s', async (_, qualities, expected) => {
    const deck = await newDeck();
    for (const quality of qualities) {
      const card = await newCard(deck.id);
      await api.put(`/api/cards/${card.id}`).send({ ease_factor: 2.5, interval_days: 15, repetitions: 3, due_date: '2026-01-01' });
      expect((await review(card, quality)).body).toMatchObject(expected);
    }
  });

  // Good goes on by interval x ease; Hard comes back sooner and Easy later.
  test.each([[3, 18], [4, 38], [5, 49]])('a known card graded %i comes back in %i days', async (quality, days) => {
    const card = await newCard((await newDeck()).id);
    await api.put(`/api/cards/${card.id}`).send({ ease_factor: 2.5, interval_days: 15, repetitions: 3, due_date: '2026-01-01' });
    expect((await review(card, quality)).body).toMatchObject({ repetitions: 4, interval_days: days });
  });

  test('intervals grow 1, 6, then by the ease factor, and the due date follows', async () => {
    const card = await newCard((await newDeck()).id);
    const since = Date.now();
    const seen = [];
    for (let i = 0; i < 4; i++) {
      const { interval_days, repetitions, ease_factor, nextReview } = (await review(card, 4)).body;
      expect(inDays(interval_days, since)).toContain(nextReview);
      seen.push([interval_days, repetitions, ease_factor]);
    }
    expect(seen).toEqual([[1, 1, 2.5], [6, 2, 2.5], [15, 3, 2.5], [38, 4, 2.5]]);
  });

  test('ease never drops below 1.3', async () => {
    const card = await newCard((await newDeck()).id);
    for (let i = 0; i < 4; i++) await review(card, 0);
    expect(await cardsOf(card.deck_id)).toMatchObject([{ ease_factor: 1.3, interval_days: 1, repetitions: 0 }]);
  });

  test.each([[{}], [{ quality: -1 }], [{ quality: 6 }]])('quality outside 0-5 (%j) is a 400 and changes nothing', async (body) => {
    const card = await newCard((await newDeck()).id);
    expectError(await api.post(`/api/cards/${card.id}/review`).send(body), 400);
    expect(await cardsOf(card.deck_id)).toMatchObject([{ ease_factor: 2.5, interval_days: 0, repetitions: 0, due_date: null }]);
  });

  test('unknown card is a 404', async () => {
    expectError(await api.post(`/api/cards/${MISSING}/review`).send({ quality: 4 }), 404);
  });

  test('due: the longest overdue first, then never reviewed; nothing from the future', async () => {
    const deck = await newDeck();
    const [today] = inDays(0);
    const dueDates = { today, future: inDays(2)[0], overdue: '2001-01-01', newA: null, tieA: '2020-05-05', tieB: '2020-05-05', newB: null };
    for (const [word, due_date] of Object.entries(dueDates)) {
      const card = await newCard(deck.id, { word });
      if (due_date) await api.put(`/api/cards/${card.id}`).send({ due_date });
    }
    await newCard((await newDeck()).id, { word: 'other deck' });

    const res = await api.get(`/api/decks/${deck.id}/due`);
    expect(res.status).toBe(200);
    expect(words(res.body)).toEqual(['overdue', 'tieA', 'tieB', 'today', 'newA', 'newB']);
    expect(res.body[4]).toMatchObject({
      id: expect.any(Number), deck_id: deck.id, word: 'newA', translation: '狗', position: 3,
      ease_factor: 2.5, interval_days: 0, repetitions: 0, due_date: null,
    });
  });

  test('a graded card is no longer due today, whatever the grade', async () => {
    const deck = await newDeck();
    const [again, easy] = [await newCard(deck.id), await newCard(deck.id)];
    expect((await api.get(`/api/decks/${deck.id}/due`)).body).toHaveLength(2);
    await review(again, 1);
    await review(easy, 5);
    expect((await api.get(`/api/decks/${deck.id}/due`)).body).toEqual([]);
  });
});

describe('undoing a review (the app puts the old schedule back with PUT)', () => {
  const schedule = ({ ease_factor, interval_days, repetitions, due_date }) => ({ ease_factor, interval_days, repetitions, due_date });

  test.each([1, 3, 4, 5])('after quality %i on a new card: as if it was never graded', async (quality) => {
    const deck = await newDeck();
    const card = await newCard(deck.id);
    await review(card, quality);
    const res = await api.put(`/api/cards/${card.id}`).send(schedule(card));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject(card);
    expect((await api.get(`/api/decks/${deck.id}/due`)).body).toMatchObject([{ id: card.id, due_date: null }]);
  });

  test('step by step back through several grades', async () => {
    const card = await newCard((await newDeck()).id);
    const states = [card];
    for (const quality of [4, 5, 3, 1]) states.push((await review(card, quality)).body);
    while (states.length > 1) {
      states.pop();
      const target = states[states.length - 1];
      expect((await api.put(`/api/cards/${card.id}`).send(schedule(target))).body).toMatchObject(schedule(target));
    }
    // Grading again after the undo gives the same result as the first time.
    expect((await review(card, 4)).body).toMatchObject({ interval_days: 1, repetitions: 1, ease_factor: 2.5 });
  });
});

describe('days in Taipei', () => {
  // Days should change at midnight in Taipei. They used to change at 08:00, because dates were taken in UTC.
  test('before 08:00 in Taipei, cards due that day are already due', async () => {
    const deck = await newDeck();
    const card = await newCard(deck.id);
    await api.put(`/api/cards/${card.id}`).send({ due_date: '2027-03-11' });
    freezeDate('2027-03-11T07:30:00+08:00');
    expect((await api.get(`/api/decks/${deck.id}/due`)).body).toMatchObject([{ id: card.id }]);
  });

  // "Tomorrow" as seen from Taipei; it used to be the same day, so the card came back within half an hour.
  test('before 08:00 in Taipei, a one-day interval ends the next day', async () => {
    const card = await newCard((await newDeck()).id);
    freezeDate('2027-03-11T07:30:00+08:00');
    expect((await review(card, 4)).body.nextReview).toBe('2027-03-12');
  });
});

describe('used to be defects', () => {
  // Should be a 404 with { error }, not a 500 page with a stack trace.
  test('adding a card to an unknown deck is a 404', async () => {
    expectError(await api.post(`/api/decks/${MISSING}/cards`).send({ word: 'a', translation: 'b' }), 404);
  });

  // Should be refused like it is when adding a card; the app's edit form can send this.
  test('a card cannot be edited to have no word or translation', async () => {
    const card = await newCard((await newDeck()).id);
    expectError(await api.put(`/api/cards/${card.id}`).send({ word: '' }), 400);
    expectError(await api.put(`/api/cards/${card.id}`).send({ translation: '  ' }), 400);
    expect(await cardsOf(card.deck_id)).toMatchObject([{ word: card.word, translation: card.translation }]);
  });

  // Should treat spaces as missing text.
  test('a card made only of spaces is refused', async () => {
    const deck = await newDeck();
    expectError(await api.post(`/api/decks/${deck.id}/cards`).send({ word: '  ', translation: 'b' }), 400);
  });

  // Should be a 400; today "abc" is stored as a fail and wipes the ease factor, and null counts as 0.
  test.each([['abc'], [null], [2.5], [[]]])('quality %j is refused', async (quality) => {
    const card = await newCard((await newDeck()).id);
    expectError(await review(card, quality), 400);
    expect(await cardsOf(card.deck_id)).toMatchObject([{ ease_factor: 2.5, interval_days: 0, repetitions: 0, due_date: null }]);
  });

  // Should be a 400; a text ease factor breaks every later review of the card.
  test('schedule fields that are not numbers or dates are refused', async () => {
    const card = await newCard((await newDeck()).id);
    expectError(await api.put(`/api/cards/${card.id}`).send({ ease_factor: 'abc' }), 400);
    expectError(await api.put(`/api/cards/${card.id}`).send({ due_date: 'someday' }), 400);
  });

});
