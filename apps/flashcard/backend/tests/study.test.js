/** Due and new counts, the study summary and queue, and what each grade would give. */
const { api, db, newDeck, newCard, learn, clear } = require('../../../../server/tests/support/flashcard-api');
const { expectError, freezeDate } = require('../../../../server/tests/support/characterization');

const review = (card, quality) => api.post(`/api/cards/${card.id}/review`).send({ quality });
const setDue = (card, due) => db.prepare('UPDATE cards SET due_date = ? WHERE id = ?').run(due, card.id);
const words = (rows) => rows.map((row) => row.word);

/** A deck with cards due on the given days; null is a new card. */
async function deckWith(name, dues) {
  const deck = await newDeck({ name });
  const cards = [];
  for (const [word, due] of Object.entries(dues)) {
    const card = await newCard(deck.id, { word });
    if (due) setDue(card, due);
    cards.push(card);
  }
  return { ...deck, cards };
}

beforeEach(() => {
  clear();
  db.exec('DELETE FROM review_log');
  freezeDate('2027-03-11T10:00:00+08:00');
});
afterEach(() => jest.useRealTimers());

describe('decks', () => {
  test('the list and a single deck count due and new cards and say what comes next', async () => {
    const deck = await deckWith('a', { old: '2027-03-01', today: '2027-03-11', soon: '2027-03-12', later: '2027-04-01', n: null });
    const empty = await newDeck({ name: 'empty' });
    const counts = { card_count: 5, due_count: 2, new_count: 1, next_due_date: '2027-03-12', last_studied_at: null };
    const nothing = { card_count: 0, due_count: 0, new_count: 0, next_due_date: null, last_studied_at: null };
    expect((await api.get(`/api/decks/${deck.id}`)).body).toMatchObject(counts);
    expect((await api.get('/api/decks')).body).toMatchObject([{ id: deck.id, ...counts }, { id: empty.id, ...nothing }]);
  });

  test.each([
    ['a grade', async (deck) => review(deck.cards[0], 4), '2027-03-11T02:00:00Z'],
    ['an answer in Learn', async (deck) => { await learn(deck.id, deck.cards[0].id, true); db.prepare("UPDATE learn_sessions SET created_at = '2027-03-10 01:02:03'").run(); }, '2027-03-10T01:02:03Z'],
    ['a quiz', async (deck) => { await api.post('/api/sessions/quiz').send({ deck_id: deck.id, score: 1, total: 1 }); db.prepare("UPDATE quiz_results SET created_at = '2027-03-09 05:06:07'").run(); }, '2027-03-09T05:06:07Z'],
  ])('last_studied_at is the time of %s', async (_, study, at) => {
    const deck = await deckWith('a', { n: null });
    await study(deck);
    expect((await api.get(`/api/decks/${deck.id}`)).body.last_studied_at).toBe(at);
  });

  test('every card says in how many days each grade would bring it back', async () => {
    const deck = await deckWith('a', { n: null });
    const fresh = { 1: 1, 3: 1, 4: 1, 5: 3 };
    for (const url of [`/api/decks/${deck.id}`, `/api/decks/${deck.id}/due`, '/api/study/queue']) {
      const body = (await api.get(url)).body;
      expect((body.cards ?? body)[0].next_intervals).toEqual(fresh);
    }
    const graded = (await review(deck.cards[0], 4)).body;
    expect(graded.next_intervals).toEqual({ 1: 1, 3: 3, 4: 6, 5: 8 });
    // What was announced is what the grade then does.
    const second = (await review(deck.cards[0], 4)).body;
    expect(second.interval_days).toBe(graded.next_intervals[4]);
    const third = (await review(deck.cards[0], 5)).body;
    expect(third.interval_days).toBe(second.next_intervals[5]);
  });

  test('a grade that is taken back answers with the intervals of the card as it is again', async () => {
    const deck = await deckWith('a', { n: null });
    const before = deck.cards[0];
    const graded = (await review(before, 4)).body;
    const { body } = await api.put(`/api/cards/${before.id}`).send({
      ease_factor: before.ease_factor, interval_days: before.interval_days, repetitions: before.repetitions, due_date: before.due_date,
      undo_review: true, graded: 4,
    });
    expect(graded.next_intervals).not.toEqual(body.next_intervals);
    expect(body.next_intervals).toEqual({ 1: 1, 3: 1, 4: 1, 5: 3 });
  });

  test('due cards: reviews first, oldest first, then new ones in deck order; limit takes the first of them', async () => {
    const deck = await deckWith('a', { n2: null, today: '2027-03-11', old: '2027-03-01', n1: null, later: '2027-03-12' });
    db.prepare("UPDATE cards SET position = 9 WHERE word = 'n2'").run();
    expect(words((await api.get(`/api/decks/${deck.id}/due`)).body)).toEqual(['old', 'today', 'n1', 'n2']);
    expect(words((await api.get(`/api/decks/${deck.id}/due?limit=3`)).body)).toEqual(['old', 'today', 'n1']);
    expectError(await api.get(`/api/decks/${deck.id}/due?limit=-1`), 400);
  });
});

describe('summary', () => {
  const summary = async () => (await api.get('/api/study/summary')).body;

  test('with nothing studied', async () => {
    const res = await summary();
    expect(res).toMatchObject({ today: '2027-03-11', due: 0, new: 0, reviewed_today: 0, streak_days: 0, next_due_date: null });
    expect(res.days).toHaveLength(14);
    expect(res.days[0]).toEqual({ date: '2027-02-26', count: 0 });
    expect(res.days[13]).toEqual({ date: '2027-03-11', count: 0 });
  });

  test('counts all decks, and grades by their day in Taipei', async () => {
    await deckWith('a', { old: '2027-03-01', n: null });
    const b = await deckWith('b', { today: '2027-03-11', later: '2027-03-20', n: null, m: null });
    const at = (card, when) => db.prepare('INSERT INTO review_log (card_id, deck_id, quality, reviewed_at, "before") VALUES (?,?,4,?,?)')
      .run(card.id, b.id, new Date(when).toISOString(), '{}');
    at(b.cards[0], '2027-03-08T23:59:00+08:00');
    at(b.cards[0], '2027-03-09T00:00:00+08:00');
    at(b.cards[1], '2027-03-10T07:00:00+08:00'); // still 9 March in UTC
    at(b.cards[1], '2027-03-11T08:00:00+08:00');
    at(b.cards[2], '2027-03-11T09:00:00+08:00');
    const res = await summary();
    expect(res).toMatchObject({ due: 2, new: 3, reviewed_today: 2, streak_days: 4, next_due_date: '2027-03-20' });
    expect(res.days.slice(-4)).toEqual([
      { date: '2027-03-08', count: 1 }, { date: '2027-03-09', count: 1 }, { date: '2027-03-10', count: 1 }, { date: '2027-03-11', count: 2 },
    ]);
  });

  test('a streak is not broken until a whole day has passed without a grade', async () => {
    const deck = await deckWith('a', { n: null });
    freezeDate('2027-03-09T12:00:00+08:00');
    await review(deck.cards[0], 4);
    freezeDate('2027-03-10T12:00:00+08:00');
    await review(deck.cards[0], 4);
    freezeDate('2027-03-11T23:59:00+08:00');
    expect(await summary()).toMatchObject({ reviewed_today: 0, streak_days: 2 });
    freezeDate('2027-03-12T00:01:00+08:00');
    expect((await summary()).streak_days).toBe(0);
  });

  test('a grade taken back no longer counts', async () => {
    const deck = await deckWith('a', { n: null });
    await review(deck.cards[0], 4);
    await api.put(`/api/cards/${deck.cards[0].id}`).send({ due_date: null, undo_review: true });
    expect(await summary()).toMatchObject({ reviewed_today: 0, streak_days: 0 });
  });
});

describe('queue', () => {
  const queue = async (query = '') => (await api.get(`/api/study/queue${query}`)).body;

  test('reviews of all decks first, oldest first, then new cards', async () => {
    await deckWith('first', { n1: null, today: '2027-03-11', later: '2027-03-12' });
    await deckWith('second', { old: '2027-03-01', n2: null });
    const res = await queue();
    expect(res).toMatchObject({ due_total: 2, new_total: 2 });
    expect(res.cards.map((c) => [c.word, c.deck_name])).toEqual([['old', 'second'], ['today', 'first'], ['n1', 'first'], ['n2', 'second']]);
  });

  test('limit caps everything, new_limit the new cards', async () => {
    await deckWith('a', { r1: '2027-03-01', r2: '2027-03-02', n1: null, n2: null, n3: null });
    expect(words((await queue('?new_limit=1')).cards)).toEqual(['r1', 'r2', 'n1']);
    expect(words((await queue('?limit=3')).cards)).toEqual(['r1', 'r2', 'n1']);
    expect(words((await queue('?limit=1')).cards)).toEqual(['r1']);
    expect(words((await queue('?new_limit=0')).cards)).toEqual(['r1', 'r2']);
    expect((await queue('?limit=0')).cards).toEqual([]);
  });

  test.each(['?limit=x', '?limit=1.5', '?new_limit=-2', '?limit=100000'])('%s is a 400', async (query) => {
    expectError(await api.get(`/api/study/queue${query}`), 400);
  });
});
