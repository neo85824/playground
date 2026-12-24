/** Adding and deleting many cards at once, and putting deleted cards and decks back. */
const { api, db, newFolder, newDeck, newCard, cardsOf, learn, clear } = require('../../../../server/tests/support/flashcard-api');
const { expectError } = require('../../../../server/tests/support/characterization');

const MISSING = 999999;
const TABLES = ['folders', 'decks', 'cards', 'learn_sessions', 'quiz_results', 'review_log'];
const everything = () => Object.fromEntries(TABLES.map((t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY id`).all()]));
const exportOf = async (id) => (await api.get(`/api/decks/${id}/export`)).text;

/** A deck in a folder with a studied card, a new card and a card that was deleted earlier: every kind of history. */
async function studiedDeck() {
  const folder = await newFolder();
  const deck = await newDeck({ name: '駅', description: 'signs', folder_id: folder.id });
  const a = await newCard(deck.id, { word: 'a, "quoted"\nline', position: 3 });
  const b = await newCard(deck.id, { word: 'b' });
  const gone = await newCard(deck.id, { word: 'gone' });
  await learn(deck.id, a.id, true);
  await learn(deck.id, b.id, false);
  await learn(deck.id, gone.id, true);
  await api.delete(`/api/cards/${gone.id}`);
  await api.post('/api/sessions/quiz').send({ deck_id: deck.id, score: 1, total: 2, mode: 'typed' });
  await api.post(`/api/cards/${a.id}/review`).send({ quality: 4 });
  return { folder, deck, a, b };
}

beforeEach(() => { clear(); db.exec('DELETE FROM review_log'); });

describe('adding many', () => {
  const bulk = (deckId, body) => api.post(`/api/decks/${deckId}/cards/bulk`).send(body);

  test('adds them after the cards already there and says which ids they got', async () => {
    const deck = await newDeck();
    await newCard(deck.id, { word: 'first' });
    const res = await bulk(deck.id, { cards: [{ word: 'x', translation: '1' }, { word: 'y', translation: '2' }] });
    expect(res.status).toBe(201);
    const cards = await cardsOf(deck.id);
    expect(res.body).toEqual({ imported: 2, skipped: 0, ids: [cards[1].id, cards[2].id] });
    expect(cards).toMatchObject([{ word: 'first', position: 0 }, { word: 'x', position: 1 }, { word: 'y', position: 2, due_date: null }]);
  });

  test('duplicates are kept unless they are to be skipped: of a card there, or of an earlier row', async () => {
    const deck = await newDeck();
    await newCard(deck.id, { word: 'x', translation: '1' });
    const cards = [{ word: 'x', translation: '1' }, { word: ' x ', translation: '1' }, { word: 'x', translation: '2' }, { word: 'z', translation: '3' }, { word: 'z', translation: '3' }];
    expect((await bulk(deck.id, { cards, skip_duplicates: true })).body).toMatchObject({ imported: 2, skipped: 3 });
    expect((await cardsOf(deck.id)).map((c) => c.word + c.translation)).toEqual(['x1', 'x2', 'z3']);
    expect((await bulk(deck.id, { cards })).body).toMatchObject({ imported: 5, skipped: 0 });
  });

  test('one bad row adds nothing', async () => {
    const deck = await newDeck();
    for (const bad of [{ word: 'b' }, { word: ' ', translation: 'x' }, null, 'text']) {
      expectError(await bulk(deck.id, { cards: [{ word: 'a', translation: '1' }, bad] }), 400);
    }
    expectError(await bulk(deck.id, {}), 400);
    expectError(await bulk(deck.id, { cards: Array.from({ length: 5001 }, () => ({ word: 'a', translation: 'b' })) }), 400);
    expect(await cardsOf(deck.id)).toEqual([]);
    expectError(await bulk(MISSING, { cards: [] }), 404);
  });

  test('takes 5000 cards at once', async () => {
    const deck = await newDeck();
    const cards = Array.from({ length: 5000 }, (_, i) => ({ word: `単語 ${i}`, translation: `翻譯 ${i} ${'長'.repeat(30)}` }));
    expect((await bulk(deck.id, { cards })).body.imported).toBe(5000);
  });
});

describe('deleting cards and putting them back', () => {
  test('every field, the learn history and the progress return', async () => {
    const { deck, a, b } = await studiedDeck();
    const before = everything();
    const progress = (await api.get(`/api/decks/${deck.id}/progress`)).body;

    const res = await api.post('/api/cards/bulk-delete').send({ ids: [a.id, b.id, MISSING] });
    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(2);
    expect(res.body.cards).toMatchObject([{ id: a.id, word: a.word, repetitions: 1, position: 3 }, { id: b.id, word: 'b' }]);
    expect(await cardsOf(deck.id)).toEqual([]);

    const back = await api.post('/api/cards/restore').send({ cards: res.body.cards });
    expect(back.body).toEqual({ restored: 2 });
    expect(everything()).toEqual(before);
    expect((await api.get(`/api/decks/${deck.id}/progress`)).body).toEqual(progress);
  });

  test('restoring again adds nothing and leaves a card that was edited since', async () => {
    const card = await newCard((await newDeck()).id);
    const { cards } = (await api.post('/api/cards/bulk-delete').send({ ids: [card.id] })).body;
    await api.post('/api/cards/restore').send({ cards });
    await api.put(`/api/cards/${card.id}`).send({ word: 'edited' });
    expect((await api.post('/api/cards/restore').send({ cards })).body).toEqual({ restored: 0 });
    expect(await cardsOf(card.deck_id)).toMatchObject([{ id: card.id, word: 'edited' }]);
  });

  test('a card that an old version let be blank goes back as it was', async () => {
    const card = await newCard((await newDeck()).id);
    db.prepare("UPDATE cards SET translation = '', ease_factor = NULL, position = NULL WHERE id = ?").run(card.id);
    const before = everything();
    const { cards } = (await api.post('/api/cards/bulk-delete').send({ ids: [card.id] })).body;
    expect((await api.post('/api/cards/restore').send({ cards })).body).toEqual({ restored: 1 });
    expect(everything()).toEqual(before);
  });

  test('one card that cannot go back means none does', async () => {
    const deck = await newDeck();
    const [a, b] = [await newCard(deck.id), await newCard(deck.id)];
    const { cards } = (await api.post('/api/cards/bulk-delete').send({ ids: [a.id, b.id] })).body;
    for (const bad of [{ ...cards[1], deck_id: MISSING }, { ...cards[1], id: 'x' }, { ...cards[1], word: null }, { ...cards[1], ease_factor: {} }, null]) {
      expectError(await api.post('/api/cards/restore').send({ cards: [cards[0], bad] }), 400);
    }
    expectError(await api.post('/api/cards/restore').send({}), 400);
    expect(await cardsOf(deck.id)).toEqual([]);
  });

  test('bulk-delete needs a list of ids', async () => {
    const card = await newCard((await newDeck()).id);
    for (const body of [{}, { ids: card.id }, { ids: [card.id, 'x'] }, { ids: [{}] }]) {
      expectError(await api.post('/api/cards/bulk-delete').send(body), 400);
    }
    expect(await cardsOf(card.deck_id)).toHaveLength(1);
  });
});

describe('deleting a deck and putting it back', () => {
  test('the delete answer carries all of it, and restoring gives the same rows and the same export', async () => {
    const { deck } = await studiedDeck();
    const before = everything();
    const file = await exportOf(deck.id);

    const res = await api.delete(`/api/decks/${deck.id}`);
    expect(res.body).toMatchObject({ deleted: String(deck.id), deck: { id: deck.id, name: '駅', cards: [{}, {}] } });

    const back = await api.post('/api/decks/restore').send({ deck: res.body.deck });
    expect(back.status).toBe(201);
    expect(back.body).toMatchObject({ id: deck.id, name: '駅', card_count: 2, cards: [{}, {}] });
    expect(everything()).toEqual(before);
    expect(await exportOf(deck.id)).toBe(file);
  });

  test('restoring a deck that is there already changes nothing', async () => {
    const { deck } = await studiedDeck();
    const { body } = await api.delete(`/api/decks/${deck.id}`);
    await api.post('/api/decks/restore').send({ deck: body.deck });
    await api.put(`/api/decks/${deck.id}`).send({ name: 'renamed' });
    const before = everything();
    const again = await api.post('/api/decks/restore').send({ deck: body.deck });
    expect(again.status).toBe(200);
    expect(again.body.name).toBe('renamed');
    expect(everything()).toEqual(before);
  });

  test('if its folder is gone, the deck comes back outside any folder', async () => {
    const { deck, folder } = await studiedDeck();
    const { body } = await api.delete(`/api/decks/${deck.id}`);
    await api.delete(`/api/folders/${folder.id}`);
    expect((await api.post('/api/decks/restore').send({ deck: body.deck })).body).toMatchObject({ id: deck.id, folder_id: null });
  });

  test('one card that cannot go back means no deck either', async () => {
    const { deck } = await studiedDeck();
    const { body } = await api.delete(`/api/decks/${deck.id}`);
    const { cards } = body.deck;
    for (const broken of [{ ...body.deck, cards: [cards[0], { ...cards[1], word: 1 }] }, { ...body.deck, id: -1 }, { ...body.deck, name: null }, { ...body.deck, cards: 'x' }]) {
      expectError(await api.post('/api/decks/restore').send({ deck: broken }), 400);
    }
    expectError(await api.post('/api/decks/restore').send({}), 400);
    expect((await api.get('/api/decks')).body).toEqual([]);
  });

  test('a big deck can be put back', async () => {
    const deck = await newDeck();
    const insert = db.prepare('INSERT INTO cards (deck_id, word, translation, position) VALUES (?, ?, ?, ?)');
    db.transaction(() => { for (let i = 0; i < 20000; i++) insert.run(deck.id, `単語 ${i}`, '長'.repeat(120), i); })();
    const { body } = await api.delete(`/api/decks/${deck.id}`);
    expect(JSON.stringify(body).length).toBeGreaterThan(6 * 1024 * 1024);
    expect((await api.post('/api/decks/restore').send({ deck: body.deck })).status).toBe(201);
    expect(await cardsOf(deck.id)).toHaveLength(20000);
  });
});
