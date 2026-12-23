/** Learn and quiz records, progress and the old account routes as they behaved before the rebuild. */
const { api, db, newDeck, newCard, learn, clear } = require('../../../../server/tests/support/flashcard-api');
const { defect, expectError } = require('../../../../server/tests/support/characterization');

const MISSING = 999999;

beforeEach(clear);

describe('learn and quiz records', () => {
  test('learn answers 201 with an id and stores what was sent', async () => {
    const deck = await newDeck();
    const card = await newCard(deck.id);
    for (const [knewIt, stored] of [[true, 1], [false, 0]]) {
      const res = await api.post('/api/sessions/learn').send({ deck_id: deck.id, card_id: card.id, knew_it: knewIt });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ id: expect.any(Number) });
      expect(db.prepare('SELECT * FROM learn_sessions WHERE id = ?').get(res.body.id))
        .toMatchObject({ user_id: null, deck_id: deck.id, card_id: card.id, knew_it: stored, created_at: expect.any(String) });
    }
  });

  test.each(['deck_id', 'card_id', 'knew_it'])('learn without %s is a 400', async (field) => {
    const deck = await newDeck();
    const card = await newCard(deck.id);
    const body = { deck_id: deck.id, card_id: card.id, knew_it: true };
    delete body[field];
    expectError(await api.post('/api/sessions/learn').send(body), 400);
  });

  test('quiz answers 201 with an id; a score of 0 counts and the mode is optional', async () => {
    const deck = await newDeck();
    for (const [body, stored] of [
      [{ score: 7, total: 10, mode: 'multiple' }, { score: 7, total: 10, mode: 'multiple' }],
      [{ score: 0, total: 3 }, { score: 0, total: 3, mode: null }],
    ]) {
      const res = await api.post('/api/sessions/quiz').send({ deck_id: deck.id, ...body });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ id: expect.any(Number) });
      expect(db.prepare('SELECT * FROM quiz_results WHERE id = ?').get(res.body.id))
        .toMatchObject({ user_id: null, deck_id: deck.id, ...stored });
    }
  });

  test.each(['deck_id', 'score', 'total'])('quiz without %s is a 400', async (field) => {
    const body = { deck_id: (await newDeck()).id, score: 1, total: 2 };
    delete body[field];
    expectError(await api.post('/api/sessions/quiz').send(body), 400);
  });
});

describe('deck progress', () => {
  test('attempts and correct answers per card, 0 for cards never studied', async () => {
    const [deck, other] = [await newDeck(), await newDeck()];
    const [a, b, untouched] = [await newCard(deck.id, { word: 'a' }), await newCard(deck.id, { word: 'b' }), await newCard(deck.id, { word: 'c' })];
    const elsewhere = await newCard(other.id);
    for (const knewIt of [true, false, true]) await learn(deck.id, a.id, knewIt);
    await learn(deck.id, b.id, false);
    await learn(other.id, elsewhere.id, true);

    const res = await api.get(`/api/decks/${deck.id}/progress`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(3);
    expect(res.body).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: a.id, word: 'a', translation: '狗', attempts: 3, correct: 2 }),
      expect.objectContaining({ id: b.id, word: 'b', attempts: 1, correct: 0 }),
      expect.objectContaining({ id: untouched.id, word: 'c', attempts: 0, correct: 0 }),
    ]));
  });

  test('spaced repetition grades do not count as attempts', async () => {
    const deck = await newDeck();
    const card = await newCard(deck.id);
    await api.post(`/api/cards/${card.id}/review`).send({ quality: 5 });
    expect((await api.get(`/api/decks/${deck.id}/progress`)).body).toMatchObject([{ id: card.id, attempts: 0, correct: 0 }]);
  });

  test('a deck without cards has an empty list', async () => {
    const res = await api.get(`/api/decks/${(await newDeck()).id}/progress`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});

describe('flashcard accounts', () => {
  const account = { username: 'ユーザー', password: 'correct horse' };

  test('register, then log in: both answer { id, username } and never the password', async () => {
    const registered = await api.post('/api/auth/register').send(account);
    expect(registered.status).toBe(201);
    expect(registered.body).toMatchObject({ id: expect.any(Number), username: account.username });

    const login = await api.post('/api/auth/login').send(account);
    expect(login.status).toBe(200);
    expect(login.body).toMatchObject({ id: registered.body.id, username: account.username });

    for (const res of [registered, login]) expect(res.body).not.toHaveProperty('password');
    expect(db.prepare('SELECT password FROM users').pluck().get()).toMatch(/^\$2[aby]\$10\$/);
  });

  test('a taken username is a 409', async () => {
    await api.post('/api/auth/register').send(account);
    expectError(await api.post('/api/auth/register').send({ ...account, password: 'other' }), 409);
  });

  test('wrong password and unknown user are the same 401', async () => {
    await api.post('/api/auth/register').send(account);
    const wrong = await api.post('/api/auth/login').send({ ...account, password: 'wrong' });
    const unknown = await api.post('/api/auth/login').send({ ...account, username: 'nobody' });
    expectError(wrong, 401);
    expectError(unknown, 401);
    expect(unknown.body).toEqual(wrong.body);
  });

  test.each(['register', 'login'])('%s without a username or password is a 400', async (route) => {
    for (const body of [{}, { username: 'a' }, { password: 'b' }, { username: '', password: 'b' }]) {
      expectError(await api.post(`/api/auth/${route}`).send(body), 400);
    }
  });
});

describe('known defects, expected to change', () => {
  // Should be a readable 4xx, not a 500 page with a stack trace; it happens when the card was deleted in another tab.
  defect('learning a card that no longer exists is a client error', async () => {
    const res = await api.post('/api/sessions/learn').send({ deck_id: (await newDeck()).id, card_id: MISSING, knew_it: true });
    expect([400, 404]).toContain(res.status);
    expectError(res, res.status);
  });

  // Same for a deck deleted while its quiz was open.
  defect('a quiz result for a deck that no longer exists is a client error', async () => {
    const res = await api.post('/api/sessions/quiz').send({ deck_id: MISSING, score: 1, total: 2 });
    expect([400, 404]).toContain(res.status);
    expectError(res, res.status);
  });

  // Should be a 400; today it is a 500 that shows bcrypt's internal message. (Logging in that way is worse: see server/tests.)
  defect('registering with a password that is not text is a 400', async () => {
    expectError(await api.post('/api/auth/register').send({ username: 'a', password: 123 }), 400);
  });
});
