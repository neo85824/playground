/** Folders and decks as they behaved before the rebuild. Ground rules: server/tests/support/characterization.js */
const { api, db, newFolder, newDeck, newCard, cardsOf, learn, clear } = require('../../../../server/tests/support/flashcard-api');
const { expectError, storedTime } = require('../../../../server/tests/support/characterization');

const MISSING = 999999;
const ids = (rows) => rows.map((row) => row.id);
const createdAt = (table, id, when) => db.prepare(`UPDATE ${table} SET created_at = ? WHERE id = ?`).run(when, id);

beforeEach(clear);

describe('folders', () => {
  test('create answers 201 with the row', async () => {
    const res = await api.post('/api/folders').send({ name: '日本語' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: expect.any(Number), user_id: null, name: '日本語', created_at: expect.any(String) });
    expect(Math.abs(storedTime(res.body.created_at) - Date.now())).toBeLessThan(60000);
  });

  test.each([[{}], [{ name: '' }], [{ name: null }]])('create without a name (%j) is a 400', async (body) => {
    expectError(await api.post('/api/folders').send(body), 400);
    expect((await api.get('/api/folders')).body).toEqual([]);
  });

  test('list is newest first and counts the decks in each folder', async () => {
    const [old, newest, middle] = [await newFolder('old'), await newFolder('newest'), await newFolder('middle')];
    createdAt('folders', old.id, '2026-01-01 00:00:00');
    createdAt('folders', middle.id, '2026-02-01 00:00:00');
    createdAt('folders', newest.id, '2026-03-01 00:00:00');
    await newDeck({ folder_id: old.id });
    await newDeck({ folder_id: old.id });
    await newDeck({ folder_id: middle.id });
    await newDeck();

    const res = await api.get('/api/folders');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject([
      { id: newest.id, name: 'newest', deck_count: 0 },
      { id: middle.id, name: 'middle', deck_count: 1 },
      { id: old.id, name: 'old', deck_count: 2 },
    ]);
  });

  test('rename answers with the updated row', async () => {
    const folder = await newFolder('before');
    const res = await api.put(`/api/folders/${folder.id}`).send({ name: 'after' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ...folder, name: 'after' });
    expect((await api.get('/api/folders')).body).toMatchObject([{ id: folder.id, name: 'after' }]);
  });

  test('rename: 400 without a name, 404 for an unknown folder', async () => {
    const folder = await newFolder('kept');
    expectError(await api.put(`/api/folders/${folder.id}`).send({}), 400);
    expectError(await api.put(`/api/folders/${folder.id}`).send({ name: '' }), 400);
    expectError(await api.put(`/api/folders/${MISSING}`).send({ name: 'x' }), 404);
    expect((await api.get('/api/folders')).body).toMatchObject([{ name: 'kept' }]);
  });

  test('delete keeps the decks and their cards, and moves them to the top level', async () => {
    const [folder, other] = [await newFolder('going'), await newFolder('staying')];
    const [a, b, elsewhere] = [
      await newDeck({ name: 'a', folder_id: folder.id }), await newDeck({ name: 'b', folder_id: folder.id }),
      await newDeck({ name: 'c', folder_id: other.id }),
    ];
    await newCard(a.id);

    const res = await api.delete(`/api/folders/${folder.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ deleted: String(folder.id) });

    expect((await api.get(`/api/decks/${a.id}`)).body).toMatchObject({ folder_id: null, cards: [{ word: '犬' }] });
    expect((await api.get(`/api/decks/${b.id}`)).body).toMatchObject({ folder_id: null });
    expect((await api.get(`/api/decks/${elsewhere.id}`)).body).toMatchObject({ folder_id: other.id });
    expect(ids((await api.get('/api/folders')).body)).toEqual([other.id]);
  });

  test('delete: 404 for an unknown folder, and the second time', async () => {
    const folder = await newFolder();
    expectError(await api.delete(`/api/folders/${MISSING}`), 404);
    expect((await api.delete(`/api/folders/${folder.id}`)).status).toBe(200);
    expectError(await api.delete(`/api/folders/${folder.id}`), 404);
  });
});

describe('decks: create and read', () => {
  test('create with only a name: 201, everything else null', async () => {
    const res = await api.post('/api/decks').send({ name: '駅の日本語' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      id: expect.any(Number), name: '駅の日本語', description: null, folder_id: null, user_id: null, created_at: expect.any(String),
    });
  });

  test('create in a folder, with a description', async () => {
    const folder = await newFolder();
    const res = await api.post('/api/decks').send({ name: 'Work', description: '商用中文', folder_id: folder.id });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'Work', description: '商用中文', folder_id: folder.id });
  });

  test('empty description and folder are stored as null', async () => {
    const res = await api.post('/api/decks').send({ name: 'x', description: '', folder_id: '' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ description: null, folder_id: null });
  });

  test.each([[{}], [{ name: '' }], [{ name: null, description: 'only this' }]])('create without a name (%j) is a 400', async (body) => {
    expectError(await api.post('/api/decks').send(body), 400);
    expect((await api.get('/api/decks')).body).toEqual([]);
  });

  test('one deck comes with its cards, ordered by position and then by age', async () => {
    const deck = await newDeck({ name: 'Ordered', description: 'd' });
    const third = await newCard(deck.id, { word: 'third', position: 7 });
    const first = await newCard(deck.id, { word: 'first', position: 1 });
    const second = await newCard(deck.id, { word: 'second', position: 1 });

    const res = await api.get(`/api/decks/${deck.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: deck.id, name: 'Ordered', description: 'd', folder_id: null, created_at: deck.created_at });
    expect(ids(res.body.cards)).toEqual([first.id, second.id, third.id]);
    expect(res.body.cards[0]).toMatchObject({
      id: first.id, deck_id: deck.id, word: 'first', translation: '狗', position: 1,
      ease_factor: 2.5, interval_days: 0, repetitions: 0, due_date: null, created_at: expect.any(String),
    });
  });

  test('a deck without cards has an empty list', async () => {
    const deck = await newDeck();
    expect((await api.get(`/api/decks/${deck.id}`)).body.cards).toEqual([]);
  });

  test('unknown deck is a 404', async () => {
    expectError(await api.get(`/api/decks/${MISSING}`), 404);
    expectError(await api.get('/api/decks/abc'), 404);
  });
});

describe('decks: list', () => {
  test('empty at first', async () => {
    const res = await api.get('/api/decks');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  test('newest first, with card counts', async () => {
    const [old, newest, middle] = [await newDeck({ name: 'old' }), await newDeck({ name: 'newest' }), await newDeck({ name: 'middle' })];
    createdAt('decks', old.id, '2026-01-01 00:00:00');
    createdAt('decks', middle.id, '2026-02-01 00:00:00');
    createdAt('decks', newest.id, '2026-03-01 00:00:00');
    await newCard(old.id);
    await newCard(old.id);
    await newCard(newest.id);

    expect((await api.get('/api/decks')).body).toMatchObject([
      { id: newest.id, name: 'newest', card_count: 1, folder_id: null, description: null, created_at: '2026-03-01 00:00:00' },
      { id: middle.id, card_count: 0 },
      { id: old.id, card_count: 2 },
    ]);
  });

  test('folder_id filters by folder, folder_id=null gives the decks outside any folder', async () => {
    const [folder, empty] = [await newFolder(), await newFolder()];
    const inside = await newDeck({ folder_id: folder.id });
    const loose = await newDeck();
    await newCard(loose.id);

    expect(ids((await api.get('/api/decks')).body).sort()).toEqual([inside.id, loose.id].sort());
    expect(ids((await api.get(`/api/decks?folder_id=${folder.id}`)).body)).toEqual([inside.id]);
    expect((await api.get('/api/decks?folder_id=null')).body).toMatchObject([{ id: loose.id, card_count: 1 }]);
    expect((await api.get(`/api/decks?folder_id=${empty.id}`)).body).toEqual([]);
    expect((await api.get(`/api/decks?folder_id=${MISSING}`)).body).toEqual([]);
  });
});

describe('decks: update', () => {
  test('only the fields sent change', async () => {
    const folder = await newFolder();
    const deck = await newDeck({ name: 'n', description: 'd', folder_id: folder.id });
    const put = async (body) => (await api.put(`/api/decks/${deck.id}`).send(body)).body;

    expect(await put({ name: 'n2' })).toMatchObject({ id: deck.id, name: 'n2', description: 'd', folder_id: folder.id, created_at: deck.created_at });
    expect(await put({ description: 'd2' })).toMatchObject({ name: 'n2', description: 'd2', folder_id: folder.id });
    expect(await put({ folder_id: null })).toMatchObject({ name: 'n2', description: 'd2', folder_id: null });
    expect(await put({ folder_id: folder.id })).toMatchObject({ name: 'n2', description: 'd2', folder_id: folder.id });
    expect(await put({ description: null })).toMatchObject({ name: 'n2', description: null, folder_id: folder.id });
    expect(await put({})).toMatchObject({ name: 'n2', description: null, folder_id: folder.id });
    expect(await put({ name: null })).toMatchObject({ name: 'n2' });
    expect(await put({ folder_id: '' })).toMatchObject({ folder_id: null });
  });

  test('unknown deck is a 404', async () => {
    expectError(await api.put(`/api/decks/${MISSING}`).send({ name: 'x' }), 404);
  });
});

describe('decks: delete', () => {
  test('takes its cards along and nothing else', async () => {
    const folder = await newFolder();
    const [deck, other] = [await newDeck({ folder_id: folder.id }), await newDeck({ folder_id: folder.id })];
    const card = await newCard(deck.id);
    const kept = await newCard(other.id);

    const res = await api.delete(`/api/decks/${deck.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ deleted: String(deck.id) });

    expectError(await api.get(`/api/decks/${deck.id}`), 404);
    expectError(await api.put(`/api/cards/${card.id}`).send({ word: 'gone' }), 404);
    expect(await cardsOf(other.id)).toMatchObject([{ id: kept.id }]);
    expect((await api.get('/api/folders')).body).toMatchObject([{ id: folder.id, deck_count: 1 }]);
  });

  test('works for a deck that has been studied and quizzed, and keeps that history', async () => {
    const deck = await newDeck();
    const card = await newCard(deck.id);
    await learn(deck.id, card.id, true);
    await api.post('/api/sessions/quiz').send({ deck_id: deck.id, score: 1, total: 1 });

    expect((await api.delete(`/api/decks/${deck.id}`)).status).toBe(200);
    expect(db.prepare('SELECT deck_id, card_id, knew_it FROM learn_sessions').all()).toMatchObject([{ deck_id: null, card_id: null, knew_it: 1 }]);
    expect(db.prepare('SELECT deck_id, score, total FROM quiz_results').all()).toMatchObject([{ deck_id: null, score: 1, total: 1 }]);
  });

  test('unknown deck is a 404', async () => {
    expectError(await api.delete(`/api/decks/${MISSING}`), 404);
  });
});

describe('used to be defects', () => {
  // Should refuse a folder that doesn't exist with a readable 4xx, not a 500 page with a stack trace.
  test('creating a deck in an unknown folder is a client error', async () => {
    const res = await api.post('/api/decks').send({ name: 'x', folder_id: MISSING });
    expect([400, 404]).toContain(res.status);
    expectError(res, res.status);
  });

  // Same when moving a deck, which happens when the folder was deleted in another tab.
  test('moving a deck to an unknown folder is a client error', async () => {
    const deck = await newDeck();
    const res = await api.put(`/api/decks/${deck.id}`).send({ folder_id: MISSING });
    expect([400, 404]).toContain(res.status);
    expectError(res, res.status);
  });

  // Creating without a name is refused, so blanking the name afterwards should be too.
  test('a deck cannot be renamed to nothing', async () => {
    const deck = await newDeck({ name: 'kept' });
    expectError(await api.put(`/api/decks/${deck.id}`).send({ name: '' }), 400);
    expect((await api.get(`/api/decks/${deck.id}`)).body.name).toBe('kept');
  });

  // Should treat a name made of spaces as missing.
  test('names made only of spaces are refused', async () => {
    expectError(await api.post('/api/decks').send({ name: '   ' }), 400);
    expectError(await api.post('/api/folders').send({ name: '   ' }), 400);
  });

  // Should be a 400, not a 500 page with a stack trace.
  test('a name that is not text is refused', async () => {
    expectError(await api.post('/api/decks').send({ name: { a: 1 } }), 400);
    expectError(await api.post('/api/folders').send({ name: ['a'] }), 400);
  });

  // created_at has one-second resolution. Ties keep the order the app always had: the starter decks are one.
  test('decks created within the same second are listed in the order they were made', async () => {
    const [first, second] = [await newDeck(), await newDeck()];
    createdAt('decks', first.id, '2026-01-01 00:00:00');
    createdAt('decks', second.id, '2026-01-01 00:00:00');
    expect(ids((await api.get('/api/decks')).body)).toEqual([first.id, second.id]);
  });
});
