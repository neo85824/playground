/** CSV export and import as they behaved before the rebuild. */
const { api, newDeck, newCard, cardsOf, clear } = require('../../../../server/tests/support/flashcard-api');
const { defect, expectError } = require('../../../../server/tests/support/characterization');

const MISSING = 999999;
const BOM = '\uFEFF';
const exportOf = (deckId) => api.get(`/api/decks/${deckId}/export`).buffer(true)
  .parse((res, done) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => done(null, Buffer.concat(parts))); });
const importCsv = (deckId, content, filename = 'cards.csv') =>
  api.post(`/api/decks/${deckId}/import`).attach('file', Buffer.from(content), { filename, contentType: 'text/csv' });
const pairs = (cards) => cards.map((card) => [card.word, card.translation]);

/** Everything that tends to break CSV: separators, quotes at every edge, line breaks, CJK, emoji. */
const AWKWARD = [
  ['a, b', '一、二'], ['say "hi"', '"quoted"'], ['"', '""'], ['x",y', '",'], ['line 1\nline 2', 'l1\r\nl2'],
  ['改札口', '驗票口'], ['𠮷野家 🍜', "it's; fine\ttab"], ['back\\slash', '=1+1'], ['word,translation', 'null'],
];

async function deckWith(name, cards) {
  const deck = await newDeck({ name });
  for (const [word, translation] of cards) await newCard(deck.id, { word, translation });
  return deck;
}

beforeEach(clear);

describe('export', () => {
  test('exact bytes and headers for a deck with quotes, commas, line breaks and a CJK name', async () => {
    const deck = await deckWith('駅の "日本語", 1', [
      ['改札口', '驗票口'], ['say "hi"', 'a, b'], ['line 1\nline 2', "it's"],
    ]);
    const res = await exportOf(deck.id);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="__ ___, 1.csv"; filename*=UTF-8\'\'%E9%A7%85%E3%81%AE%20%22%E6%97%A5%E6%9C%AC%E8%AA%9E%22%2C%201.csv');
    expect(res.body.toString('utf8')).toBe(
      'word,translation\n"改札口","驗票口"\n"say ""hi""","a, b"\n"line 1\nline 2","it\'s"');
  });

  test('plain name; cards in position order; reviews are not exported', async () => {
    const deck = await newDeck({ name: 'English phrases' });
    const second = await newCard(deck.id, { word: 'second', translation: '2', position: 5 });
    await newCard(deck.id, { word: 'first', translation: '1', position: 1 });
    await api.post(`/api/cards/${second.id}/review`).send({ quality: 4 });
    const res = await exportOf(deck.id);
    expect(res.headers['content-disposition']).toBe('attachment; filename="English phrases.csv"; filename*=UTF-8\'\'English%20phrases.csv');
    expect(res.body.toString('utf8')).toBe('word,translation\n"first","1"\n"second","2"');
  });

  test('an empty deck exports only the header', async () => {
    const res = await exportOf((await newDeck()).id);
    expect(res.status).toBe(200);
    expect(res.body.toString('utf8')).toBe('word,translation');
  });

  test('unknown deck is a 404', async () => {
    expectError(await api.get(`/api/decks/${MISSING}/export`), 404);
  });
});

describe('import', () => {
  test('adds the rows in file order, after the cards already there, as new cards', async () => {
    const deck = await deckWith('Deck', [['old', '舊']]);
    const res = await importCsv(deck.id, 'word,translation\n一,one\n二,two\n');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 2, skipped: 0 });
    expect(await cardsOf(deck.id)).toMatchObject([
      { word: 'old', position: 0 },
      { word: '一', translation: 'one', position: 1, ease_factor: 2.5, interval_days: 0, repetitions: 0, due_date: null },
      { word: '二', translation: 'two', position: 2 },
    ]);
  });

  test.each([
    ['capitalised headers', 'Word,Translation\na,b\n', [['a', 'b']]],
    ['columns in the other order', 'translation,word\nb,a\n', [['a', 'b']]],
    ['extra columns', 'id,word,note,translation\n1,a,skip me,b\n', [['a', 'b']]],
    ['quoted fields', 'word,translation\n"a, b","say ""hi"""\n"two\nlines",x\n', [['a, b', 'say "hi"'], ['two\nlines', 'x']]],
    ['Windows line ends', 'word,translation\r\na,b\r\nc,d\r\n', [['a', 'b'], ['c', 'd']]],
    ['no line end after the last row', 'word,translation\na,b', [['a', 'b']]],
    ['spaces around the text, which are removed', 'word,translation\n  a  , b \n', [['a', 'b']]],
    ['blank lines and half-filled rows, which are left out', 'word,translation\n\na,b\nonly,\n,none\n  ,x\nc,d\n', [['a', 'b'], ['c', 'd']]],
    ['duplicates, which are all kept', 'word,translation\na,b\na,b\n', [['a', 'b'], ['a', 'b']]],
  ])('%s', async (_, csv, expected) => {
    const deck = await newDeck();
    const res = await importCsv(deck.id, csv);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: expected.length, skipped: expect.any(Number) });
    expect(pairs(await cardsOf(deck.id))).toEqual(expected);
  });

  test.each([['an empty file', ''], ['only a header', 'word,translation\n'], ['other columns', 'front,back\na,b\n']])(
    '%s imports nothing and is not an error', async (_, csv) => {
      const deck = await newDeck();
      const res = await importCsv(deck.id, csv);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ imported: 0, skipped: expect.any(Number) });
      expect(await cardsOf(deck.id)).toEqual([]);
    });

  test('400 without a file, 404 for an unknown deck', async () => {
    const deck = await newDeck();
    expectError(await api.post(`/api/decks/${deck.id}/import`), 400);
    expectError(await importCsv(MISSING, 'word,translation\na,b\n'), 404);
  });
});

describe('round trip', () => {
  test('import, export, import again: same cards, same file', async () => {
    const original = await deckWith('Original', AWKWARD);
    const file = (await exportOf(original.id)).body;

    const copy = await newDeck({ name: 'Copy' });
    expect((await importCsv(copy.id, file)).body).toMatchObject({ imported: AWKWARD.length });
    expect(pairs(await cardsOf(copy.id))).toEqual(AWKWARD);
    expect((await exportOf(copy.id)).body.equals(file)).toBe(true);
  });

  test('a file larger than one read buffer', async () => {
    const rows = Array.from({ length: 1500 }, (_, i) => [`単語 ${i}, "第${i}"`, `翻譯\n${'長'.repeat(20)} ${i}`]);
    const csv = ['word,translation', ...rows.map((row) => row.map((v) => `"${v.replace(/"/g, '""')}"`).join(','))].join('\n');
    expect(Buffer.byteLength(csv)).toBeGreaterThan(128 * 1024);
    const deck = await newDeck();
    expect((await importCsv(deck.id, csv)).body).toMatchObject({ imported: 1500 });
    expect(pairs(await cardsOf(deck.id))).toEqual(rows);
    expect((await exportOf(deck.id)).body.toString('utf8')).toBe(csv);
  });
});

describe('known defects, expected to change', () => {
  // Excel's "CSV UTF-8" starts with a byte order mark; it should be ignored. Today such a file imports 0 cards.
  defect('a byte order mark does not hide the first column', async () => {
    const deck = await newDeck();
    expect((await importCsv(deck.id, `${BOM}word,translation\r\n改札口,驗票口\r\n`)).body).toMatchObject({ imported: 1 });
    expect(pairs(await cardsOf(deck.id))).toEqual([['改札口', '驗票口']]);
  });

  // Rows left out should be counted; today the answer always says skipped: 0, even when rows were dropped.
  defect('rows without a word or translation are counted as skipped', async () => {
    const deck = await newDeck();
    expect((await importCsv(deck.id, 'word,translation\na,b\nonly,\n,none\n')).body).toMatchObject({ imported: 1, skipped: 2 });
  });

  // Headers should match regardless of case and surrounding spaces; today these files import 0 cards.
  defect.each([['WORD,TRANSLATION'], [' word , translation ']])('header %j is understood', async (header) => {
    const deck = await newDeck();
    expect((await importCsv(deck.id, `${header}\na,b\n`)).body).toMatchObject({ imported: 1 });
  });

  // Should be a 400 with { error }, not a 500 page with a stack trace.
  defect('an upload under another field name is a 400', async () => {
    const deck = await newDeck();
    expectError(await api.post(`/api/decks/${deck.id}/import`).attach('wrong', Buffer.from('word,translation\na,b\n'), 'cards.csv'), 400);
  });
});
