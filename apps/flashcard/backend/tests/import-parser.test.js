/** Reading a file or pasted text into rows: encodings, separators, headers. */
process.env.FLASHCARD_DB_PATH = ':memory:';
const csv = require('csv-parser');
const { parseCards } = require('../importCards');

/** Bytes of `text` in an encoding Node can only read: the reverse of its decoder, one and two bytes. */
const tables = {};
function encode(text, encoding) {
  if (encoding === 'utf-8') return Buffer.from(text);
  if (encoding === 'utf-16le') return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  if (encoding === 'utf-16be') return Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]);
  if (!tables[encoding]) {
    const decoder = new TextDecoder(encoding, { fatal: true });
    const table = new Map();
    const add = (...bytes) => {
      try {
        const char = decoder.decode(Uint8Array.from(bytes));
        if ([...char].length === 1 && !table.has(char)) table.set(char, bytes);
      } catch { /* not a character */ }
    };
    for (let a = 0; a < 0x100; a++) add(a);
    for (let a = 0x81; a < 0xff; a++) for (let b = 0x40; b < 0xff; b++) add(a, b);
    tables[encoding] = table;
  }
  return Buffer.from([...text].flatMap((char) => {
    if (!tables[encoding].has(char)) throw new Error(`${char} is not in ${encoding}`);
    return tables[encoding].get(char);
  }));
}

const pairs = (result) => result.rows.map((row) => [row.word, row.translation]);
const JA = [['改札口', 'かいさつぐち'], ['乗り換え', 'のりかえ'], ['切符', 'きっぷ'], ['次は、上野です。', 'ていしゃします']];
const ZH = [['預算', 'budget'], ['發票', 'invoice'], ['截止日期', 'deadline'], ['會議紀錄', 'meeting minutes']];
const fileOf = (rows, separator = ',', newline = '\n') => ['word,translation'.replace(',', separator), ...rows.map((r) => r.join(separator))].join(newline) + newline;

describe('encodings', () => {
  test.each([
    ['utf-8', JA], ['utf-8', ZH], ['shift_jis', JA], ['big5', ZH], ['utf-16le', JA], ['utf-16be', ZH],
  ])('a %s file is recognised', async (encoding, rows) => {
    const result = await parseCards(encode(fileOf(rows), encoding));
    expect(result.encoding).toBe(encoding);
    expect(pairs(result)).toEqual(rows);
  });

  test('UTF-8 with a byte order mark, as Excel saves it', async () => {
    const result = await parseCards(Buffer.from(`\uFEFF${fileOf(JA)}`));
    expect(result).toMatchObject({ encoding: 'utf-8', header: { found: true, word: 'word', translation: 'translation' } });
    expect(pairs(result)).toEqual(JA);
  });

  test('a UTF-8 file with a damaged byte stays UTF-8', async () => {
    const bytes = Buffer.concat([Buffer.from(fileOf(JA)), Buffer.from([0x61, 0x2c, 0x62, 0xff, 0x0a])]);
    const result = await parseCards(bytes);
    expect(result.encoding).toBe('utf-8');
    expect(pairs(result)).toEqual([...JA, ['a', 'b\uFFFD']]);
  });

  test.each([
    ['accents inside words', 'word,translation\ncafé crème,the “best” €5\nadiós,bye\nÜber,over\n'],
    ['one accent', 'word,translation\nadiós,goodbye\n'],
  ])('a Western file from Excel (%s) is not taken for Chinese or Japanese', async (_, text) => {
    const bytes = Buffer.from([...text].map((c) => ({ '“': 0x93, '”': 0x94, '€': 0x80 }[c] ?? c.charCodeAt(0))));
    const result = await parseCards(bytes);
    expect(result.encoding).toBe('windows-1252');
    expect(pairs(result)[0][0]).toBe(text.split('\n')[1].split(',')[0]);
    expect(result.rows.map((r) => `${r.word},${r.translation}`)).toEqual(text.trim().split('\n').slice(1));
  });

  test('Japanese without any kana is not taken for Chinese', async () => {
    const kanji = [['改札', '出口'], ['時刻表', '料金'], ['指定席', '乗車券']];
    const result = await parseCards(encode(fileOf(kanji), 'shift_jis'));
    expect(result.encoding).toBe('shift_jis');
    expect(pairs(result)).toEqual(kanji);
  });

  test('another encoding can be chosen, when the guess was wrong', async () => {
    const kanjiOnly = [['改札', '出口'], ['時刻', '料金']];
    const bytes = encode(fileOf(kanjiOnly), 'shift_jis');
    expect(pairs(await parseCards(bytes, { encoding: 'shift_jis' }))).toEqual(kanjiOnly);
    const wrong = await parseCards(bytes, { encoding: 'big5' });
    expect(wrong.encoding).toBe('big5');
    expect(pairs(wrong)).not.toEqual(kanjiOnly);
  });

  test.each([
    ['an Excel workbook', Buffer.from('PK\x03\x04\x14\x00\x06\x00\x08\x00', 'latin1')],
    ['a picture', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d])],
  ])('%s is refused, not read as cards', async (_, bytes) => {
    await expect(parseCards(bytes)).rejects.toThrow(/not a text file/);
  });
});

describe('separators and headers', () => {
  test.each([['comma', ','], ['tab', '\t'], ['semicolon', ';']])('%s, with or without a header', async (_, separator) => {
    for (const text of [fileOf(ZH, separator), fileOf(ZH, separator).split('\n').slice(1).join('\n')]) {
      const result = await parseCards(Buffer.from(text));
      expect(result.delimiter).toBe(separator);
      expect(pairs(result)).toEqual(ZH);
    }
  });

  test('commas inside translations do not make the comma the separator of a tab file', async () => {
    const result = await parseCards('犬\t狗, 犬隻, 小狗\n猫\t貓\n鳥\t鳥, 禽, 雀\n');
    expect(result.delimiter).toBe('\t');
    expect(pairs(result)).toEqual([['犬', '狗, 犬隻, 小狗'], ['猫', '貓'], ['鳥', '鳥, 禽, 雀']]);
  });

  test.each([
    ['word', 'translation'], ['Term', 'MEANING'], [' front ', ' Back'], ['單字', '中文'], ['日文', '翻譯'], ['単語', '意味'], ['word', 'definition'],
  ])('header %j, %j, in either order', async (word, translation) => {
    expect(pairs(await parseCards(`${word},${translation}\na,b\n`))).toEqual([['a', 'b']]);
    expect(pairs(await parseCards(`no.\t${translation}\t${word}\n1\tb\ta\n`))).toEqual([['a', 'b']]);
  });

  test('without a header the first two columns are used, and the first line is a card', async () => {
    const result = await parseCards('犬,狗,extra\n猫,貓\n');
    expect(result.header).toEqual({ found: false, word: null, translation: null });
    expect(pairs(result)).toEqual([['犬', '狗'], ['猫', '貓']]);
  });

  test.each(['reading', '讀音', 'かな'])('a %s column is added to the word', async (name) => {
    const result = await parseCards(`単語\t${name}\t意味\n改札口\tかいさつぐち\t驗票口\nかな\tかな\t假名\nホーム\t\t月台\n`);
    expect(pairs(result)).toEqual([['改札口（かいさつぐち）', '驗票口'], ['かな', '假名'], ['ホーム', '月台']]);
  });

  test('a reading column changes nothing in a file that could already be imported', async () => {
    expect(pairs(await parseCards('word,reading,translation\n改札口,かいさつぐち,驗票口\n'))).toEqual([['改札口', '驗票口']]);
  });

  test('rows that are left out are listed with their line, and blank lines are not rows', async () => {
    const result = await parseCards('word,translation\n"two\nlines",x\n\nonly,\n,none\n , \nc,d\n');
    expect(pairs(result)).toEqual([['two\nlines', 'x'], ['c', 'd']]);
    expect(result.rows.map((r) => r.line)).toEqual([2, 8]);
    expect(result.skipped).toEqual([
      { line: 5, reason: 'no translation', text: 'only,' },
      { line: 6, reason: 'no word', text: ',none' },
    ]);
  });

  test.each([['\n'], ['\r\n'], ['\r']])('line ends %j', async (newline) => {
    for (const text of [fileOf(ZH, ',', newline), fileOf(ZH, '\t', newline), ZH.map((r) => r.join(';')).join(newline)]) {
      expect(pairs(await parseCards(Buffer.from(text)))).toEqual(ZH);
    }
  });

  test('quotes as in CSV: around a field, doubled inside it, and literal elsewhere', async () => {
    const result = await parseCards('"a\tb"\t"say ""hi"""\n12" ruler\t尺\n"unfinished\tx\nlast\tone\n "spaced"\ty\n');
    expect(pairs(result)).toEqual([['a\tb', 'say "hi"'], ['12" ruler', '尺'], ['"unfinished', 'x'], ['last', 'one'], ['spaced', 'y']]);
  });

  test('nothing to read is no rows, not an error', async () => {
    for (const input of ['', '\n\n', 'word,translation\n', Buffer.alloc(0)]) {
      expect(await parseCards(input)).toMatchObject({ rows: [], skipped: [] });
    }
    expect(await parseCards('just a list\nof words\n')).toMatchObject({ rows: [], skipped: [{ reason: 'no translation' }, { reason: 'no translation' }] });
  });
});

// The files that could be imported before must give the same cards: those are UTF-8 with a comma-separated
// header naming word and translation. `before` is that importer's logic, unchanged.
describe('files the previous importer read', () => {
  const before = (bytes) => new Promise((resolve) => {
    const rows = [];
    const parser = csv()
      .on('data', (row) => {
        const word = (row.word || row.Word || '').trim();
        const translation = (row.translation || row.Translation || '').trim();
        if (word && translation) rows.push([word, translation]);
      })
      .on('end', () => resolve(rows));
    parser.end(bytes);
  });

  function seeded(seed) {
    let state = seed;
    return () => {
      state = (state + 0x6D2B79F5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const PIECES = ['a', 'B', ' ', ',', ',', ',', '"', '"', '""', '\n', '\n', '\r\n', '\t', ';', '犬', '狗', 'é', '（', '.', '\\', ''];
  const HEADERS = ['word,translation', 'Word,Translation', 'translation,word', '"word","translation"', 'id,word,note,translation',
    'word,translation,reading', 'term,word,meaning,translation', 'word,translation,word'];

  test('3000 random ones give the same cards', async () => {
    const random = seeded(20261224);
    const pick = (list) => list[Math.floor(random() * list.length)];
    let cards = 0;
    for (let n = 0; n < 3000; n++) {
      const newline = pick(['\n', '\n', '\r\n', '\r']);
      let body = Array.from({ length: Math.floor(random() * 60) }, () => pick(PIECES)).join('');
      if (newline === '\r') body = body.replace(/\r?\n/g, '\r');
      const bytes = Buffer.from(pick(HEADERS) + newline + body);
      const expected = await before(Buffer.from(bytes)); // the parser rewrites what it reads
      cards += expected.length;
      expect([bytes.toString(), pairs(await parseCards(bytes))]).toEqual([bytes.toString(), expected]);
    }
    expect(cards).toBeGreaterThan(800); // the files are not trivially empty
  });
});
