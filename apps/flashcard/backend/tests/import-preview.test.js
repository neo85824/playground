/** The preview and the import over HTTP: the same reading of the same input, nothing saved until asked. */
const fs = require('fs');
const path = require('path');
const { api, db, newDeck, newCard, cardsOf, clear } = require('../../../../server/tests/support/flashcard-api');
const { expectError } = require('../../../../server/tests/support/characterization');

const MISSING = 999999;
const BIG5 = Buffer.from([...'word,translation\n'].map((c) => c.charCodeAt(0)).concat(0xb9, 0x77, 0xba, 0xe2, 0x2c, 0x62, 0x0a)); // 預算,b
const preview = (deck, content, fields = {}) => api.post(`/api/decks/${deck.id}/import/preview`).field(fields).attach('file', Buffer.from(content), 'a.csv');
const send = (deck, content, fields = {}) => api.post(`/api/decks/${deck.id}/import`).field(fields).attach('file', Buffer.from(content), 'a.csv');
const pairs = async (deck) => (await cardsOf(deck.id)).map((c) => [c.word, c.translation]);
const uploads = () => fs.readdirSync(path.join(__dirname, '../uploads'));
/** Files that appeared since `before` and stayed. Other test files share the folder and theirs soon go. */
async function leftSince(before) {
  let left;
  for (const giveUp = Date.now() + 3000; ;) {
    left = uploads().filter((file) => !before.includes(file));
    if (!left.length || Date.now() > giveUp) return left;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

beforeEach(clear);

test('the preview says what would happen and changes nothing', async () => {
  const deck = await newDeck();
  await newCard(deck.id, { word: '犬', translation: '狗' });
  const res = await preview(deck, 'word,translation\n犬,狗\n猫,貓\n猫,貓\nonly,\n');
  expect(res.status).toBe(200);
  expect(res.body).toEqual({
    rows: [
      { line: 2, word: '犬', translation: '狗', status: 'duplicate' },
      { line: 3, word: '猫', translation: '貓', status: 'new' },
      { line: 4, word: '猫', translation: '貓', status: 'duplicate' },
    ],
    importable: 3,
    duplicates: 2,
    skipped: [{ line: 5, reason: 'no translation', text: 'only,' }],
    encoding: 'utf-8',
    delimiter: ',',
    header: { found: true, word: 'word', translation: 'translation' },
  });
  expect(await pairs(deck)).toEqual([['犬', '狗']]);
});

test('pasted text is previewed the same way', async () => {
  const res = await api.post(`/api/decks/${(await newDeck()).id}/import/preview`).send({ text: '駅\t車站\n空港\t機場' });
  expect(res.body).toMatchObject({ importable: 2, delimiter: '\t', header: { found: false }, rows: [{ word: '駅', translation: '車站' }, {}] });
});

test('a long paste is accepted', async () => {
  const text = 'a\tb\n'.repeat(60000);
  expect((await api.post(`/api/decks/${(await newDeck()).id}/import/preview`).send({ text })).body.importable).toBe(60000);
});

test('importing adds exactly the previewed rows, and can leave out the duplicates', async () => {
  const deck = await newDeck();
  await newCard(deck.id, { word: '犬', translation: '狗' });
  const file = 'word,translation\n犬,狗\n猫,貓\n猫,貓\nonly,\n';
  expect((await send(deck, file, { skip_duplicates: '1' })).body).toEqual({ imported: 1, skipped: 3 });
  expect(await pairs(deck)).toEqual([['犬', '狗'], ['猫', '貓']]);
  expect((await preview(deck, file)).body.duplicates).toBe(3);
  expect((await send(deck, file)).body).toEqual({ imported: 3, skipped: 1 });
});

test('a chosen encoding applies to preview and import alike', async () => {
  const deck = await newDeck();
  expect((await preview(deck, BIG5)).body).toMatchObject({ encoding: 'big5', rows: [{ word: '預算' }] });
  const western = (await preview(deck, BIG5, { encoding: 'windows-1252' })).body;
  expect(western).toMatchObject({ encoding: 'windows-1252', rows: [{ word: '¹wºâ' }] });
  await send(deck, BIG5, { encoding: 'windows-1252' });
  expect(await pairs(deck)).toEqual([['¹wºâ', 'b']]);
});

test.each([['preview'], ['import']])('%s: refusals are sentences and the upload is removed', async (which) => {
  const deck = await newDeck();
  const call = which === 'preview' ? preview : send;
  const before = uploads();
  expectError(await call({ id: MISSING }, 'a,b\n'), 404);
  expectError(await call(deck, 'a,b\n', { encoding: 'klingon' }), 400);
  expectError(await call(deck, 'PK\x03\x04\x14\x00\x00\x00'), 400);
  expectError(await call(deck, Buffer.alloc(6 * 1024 * 1024, 'a')), 413);
  expect(await pairs(deck)).toEqual([]);
  expect(await leftSince(before)).toEqual([]);
});

test('preview needs a file or text', async () => {
  const deck = await newDeck();
  expectError(await api.post(`/api/decks/${deck.id}/import/preview`).send({}), 400);
  expectError(await api.post(`/api/decks/${deck.id}/import/preview`).send({ text: 5 }), 400);
});

test('a failure while saving adds nothing', async () => {
  const deck = await newDeck();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  db.exec("CREATE TRIGGER refuse BEFORE INSERT ON cards WHEN NEW.word = 'boom' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  try {
    expectError(await send(deck, 'word,translation\na,b\nboom,c\n'), 500);
    expect(await pairs(deck)).toEqual([]);
  } finally {
    db.exec('DROP TRIGGER refuse');
    jest.restoreAllMocks();
  }
});
