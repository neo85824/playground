/** What the flashcard API refuses, beyond the cases that used to be written down as defects. */
const { api, db, newFolder, newDeck, newCard, cardsOf, clear } = require('../../../../server/tests/support/flashcard-api');
const { expectError } = require('../../../../server/tests/support/characterization');

const MISSING = 999999;
const stored = (id) => db.prepare('SELECT * FROM cards WHERE id = ?').get(id);

beforeEach(clear);

test.each([
  { word: 1, translation: 'b' }, { word: ['a'], translation: 'b' }, { word: 'a', translation: {} },
  { word: 'a', translation: 'b', position: 'first' }, { word: 'a', translation: 'b', position: 1.5 },
])('a card %j is refused', async (body) => {
  const deck = await newDeck();
  expectError(await api.post(`/api/decks/${deck.id}/cards`).send(body), 400);
  expect(await cardsOf(deck.id)).toEqual([]);
});

test('a card without a given position goes to the end, also when the position is sent as null', async () => {
  const deck = await newDeck();
  await newCard(deck.id);
  expect((await newCard(deck.id, { position: null })).position).toBe(1);
});

test.each([
  { ease_factor: true }, { ease_factor: -1 }, { ease_factor: '2.5' }, { interval_days: 1.5 }, { interval_days: -1 },
  { repetitions: 'two' }, { due_date: '2027-02-30' }, { due_date: '2027-03-01T00:00:00Z' }, { due_date: 20270301 },
  { position: {} }, { word: 7 }, { translation: ['x'] },
])('an edit with %j is refused and changes nothing', async (body) => {
  const card = await newCard((await newDeck()).id);
  const before = stored(card.id);
  expectError(await api.put(`/api/cards/${card.id}`).send({ ...body }), 400);
  expect(stored(card.id)).toEqual(before);
});

// Undo sends a card's old schedule back exactly as it was, whatever an old version had stored there.
test('an old schedule with empty fields can be put back', async () => {
  const card = await newCard((await newDeck()).id);
  const old = { ease_factor: null, interval_days: null, repetitions: null, due_date: null };
  expect((await api.put(`/api/cards/${card.id}`).send(old)).body).toMatchObject(old);
});

test('a date far in the future, as very many good grades produce, can be put back', async () => {
  const card = await newCard((await newDeck()).id);
  expect((await api.put(`/api/cards/${card.id}`).send({ due_date: '+010234-05-06' })).status).toBe(200);
});

test.each([-1, 6, '4', 3.5, true, {}])('quality %j is refused', async (quality) => {
  const card = await newCard((await newDeck()).id);
  const before = stored(card.id);
  expectError(await api.post(`/api/cards/${card.id}/review`).send({ quality }), 400);
  expect(stored(card.id)).toEqual(before);
});

test('folder ids may still arrive as text, as the new-deck form sends them', async () => {
  const folder = await newFolder();
  const res = await api.post('/api/decks').send({ name: 'x', folder_id: String(folder.id) });
  expect(res.body.folder_id).toBe(folder.id);
  expect((await api.put(`/api/decks/${res.body.id}`).send({ folder_id: '' })).body.folder_id).toBeNull();
});

test.each([
  ['post', '/api/decks', { name: 'x', folder_id: {} }], ['post', '/api/decks', { name: 'x', description: 5 }],
  ['post', '/api/decks', { name: 'x', user_id: MISSING }], ['post', '/api/folders', { name: 'x', user_id: MISSING }],
])('%s %s %j is refused', async (method, url, body) => {
  expectError(await api[method](url).send(body), 400);
  expect((await api.get('/api/decks')).body).toEqual([]);
});

test.each([{ name: '  ' }, { name: 3 }, { description: {} }])('a deck edit with %j is refused', async (body) => {
  const deck = await newDeck({ name: 'kept' });
  expectError(await api.put(`/api/decks/${deck.id}`).send(body), 400);
  expect((await api.get(`/api/decks/${deck.id}`)).body).toMatchObject({ name: 'kept', description: null });
});

test('a folder cannot be renamed to spaces', async () => {
  const folder = await newFolder('kept');
  expectError(await api.put(`/api/folders/${folder.id}`).send({ name: '   ' }), 400);
});

test.each([
  ['/api/sessions/learn', { deck_id: MISSING, card_id: 1, knew_it: true }],
  ['/api/sessions/learn', { deck_id: {}, card_id: [], knew_it: true }],
  ['/api/sessions/quiz', { deck_id: [1], score: 1, total: 1 }],
])('%s with %j is a client error', async (url, body) => {
  const res = await api.post(url).send(body);
  expect([400, 404]).toContain(res.status);
  expectError(res, res.status);
});

test('decks in one folder made within the same second are in the order they were made too', async () => {
  const folder = await newFolder();
  const [a, b] = [await newDeck({ folder_id: folder.id }), await newDeck({ folder_id: folder.id })];
  db.prepare("UPDATE decks SET created_at = '2026-01-01 00:00:00'").run();
  expect((await api.get(`/api/decks?folder_id=${folder.id}`)).body.map((d) => d.id)).toEqual([a.id, b.id]);
});

test('asking for two folders at once is a 400', async () => {
  expectError(await api.get('/api/decks?folder_id=1&folder_id=2'), 400);
});
