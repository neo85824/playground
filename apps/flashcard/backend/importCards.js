/**
 * Adding many cards to a deck at once: reading a file or pasted text into rows, and saving them.
 * The preview and the import use the same parser, so what was shown is what gets added.
 */
const csv = require('csv-parser');
const db = require('./db');

const ENCODINGS = ['utf-8', 'big5', 'shift_jis', 'utf-16le', 'utf-16be', 'gb18030', 'euc-jp', 'windows-1252'];
const DELIMITERS = ['\t', ',', ';']; // in the order they win a tie
const NAMES = {
  word: ['word', 'term', 'front', '單字', '日文', '単語'],
  translation: ['translation', 'meaning', 'definition', 'back', '中文', '翻譯', '意味'],
  reading: ['reading', '讀音', 'かな'],
};

// Text ----------------------------------------------------------------------------------------------

// Windows-1252 differs from Latin-1 in these 32 places. Not every Node version's decoder knows that.
const CP1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

function decodeAs(bytes, encoding, fatal = false) {
  if (encoding !== 'windows-1252') return new TextDecoder(encoding, { fatal }).decode(bytes);
  return bytes.toString('latin1').replace(/[\x80-\x9f]/g, (c) => CP1252[c.charCodeAt(0) - 0x80]);
}

/** The text, or null when the bytes are not valid in this encoding. */
function strictly(bytes, encoding) {
  try {
    return decodeAs(bytes, encoding, true);
  } catch {
    return null;
  }
}

const count = (text, pattern) => (text.match(pattern) || []).length;
const kana = (text) => count(text, /[\u3041-\u30fa]/g);
// Signs of the wrong guess: Japanese read as Big5 gives private-use characters, which no one types, and
// Chinese read as Shift_JIS gives half-width katakana.
const privateUse = (text) => count(text, /[\ue000-\uf8ff]/g);
const halfWidth = (text) => count(text, /[\uff61-\uff9f]/g);

// Accented Latin letters read as Chinese or Japanese swallow the letter beside them, so nearly all the
// resulting characters touch a Latin letter. Real Chinese and Japanese lists are not like that.
const looksWestern = (text) => count(text, /(?<=[a-z])[^\x00-\x7f]|[^\x00-\x7f](?=[a-z])/gi) > 0.7 * count(text, /[^\x00-\x7f]/g);

function detectEncoding(bytes) {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) return 'utf-8';
  if (bytes.subarray(0, 2).equals(Buffer.from([0xff, 0xfe]))) return 'utf-16le';
  if (bytes.subarray(0, 2).equals(Buffer.from([0xfe, 0xff]))) return 'utf-16be';
  if (strictly(bytes, 'utf-8') !== null) return 'utf-8';
  // UTF-8 with a few damaged bytes is still UTF-8: read as anything else, all of it would be garbled.
  const loose = decodeAs(bytes, 'utf-8');
  const damaged = count(loose, /\ufffd/g);
  if (count(loose, /[^\x00-\x7f\ufffd]/g) > 4 * damaged) return 'utf-8';

  const [big5, shiftJis] = [strictly(bytes, 'big5'), strictly(bytes, 'shift_jis')];
  if (big5 === null && shiftJis === null) return 'windows-1252';
  const japanese = big5 === null || (shiftJis !== null
    && (kana(shiftJis) > kana(big5) || (privateUse(big5) > privateUse(shiftJis) && !halfWidth(shiftJis))));
  if (looksWestern(japanese ? shiftJis : big5)) return 'windows-1252';
  return japanese ? 'shift_jis' : 'big5';
}

class NotText extends Error {
  constructor() {
    super('This is not a text file. If it is a spreadsheet, save it as CSV first.');
    this.status = 400;
  }
}

/** { text, encoding } from the bytes of a file, or from text that was pasted. */
function readText(input, encoding) {
  if (typeof input === 'string') return { text: input.replace(/^\ufeff/, ''), encoding: 'utf-8' };
  const used = encoding || detectEncoding(input);
  const text = decodeAs(input, used);
  if (text.includes('\u0000') || input.subarray(0, 4).toString('latin1') === 'PK\x03\x04') throw new NotText();
  return { text, encoding: used };
}

// Rows and cells ------------------------------------------------------------------------------------

/** Where the quoted cell that opens at `open` closes, or -1 if this quote is just a character of the text. */
function closingQuote(text, open, delimiter) {
  for (let at = text.indexOf('"', open + 1); at !== -1; at = text.indexOf('"', at + 2)) {
    if (text[at + 1] === '"') continue; // a doubled quote stands for one
    let next = at + 1;
    while (text[next] === ' ') next += 1;
    return [undefined, delimiter, '\r', '\n'].includes(text[next]) ? at : -1;
  }
  return -1;
}

/** [{ line, cells }] with quotes as in CSV. A quote that opens nothing is kept, and swallows nothing. */
function splitRows(text, delimiter) {
  const rows = [];
  const plain = new RegExp(`[^${delimiter}\r\n]*`, 'y');
  let at = 0;
  let line = 1;
  while (at < text.length) {
    const row = { line, cells: [] };
    for (;;) {
      let quote = at;
      while (text[quote] === ' ') quote += 1;
      const end = text[quote] === '"' ? closingQuote(text, quote, delimiter) : -1;
      let cell = '';
      if (end !== -1) {
        cell = text.slice(quote + 1, end).replace(/""/g, '"');
        line += count(cell, /\r\n|\r|\n/g);
        at = end + 1;
      }
      plain.lastIndex = at;
      const [rest] = plain.exec(text);
      row.cells.push(cell + rest);
      at += rest.length;
      if (text[at] !== delimiter) break;
      at += 1;
    }
    at += text.startsWith('\r\n', at) ? 2 : 1;
    line += 1;
    rows.push(row);
  }
  return rows;
}

/**
 * Comma-separated rows read by csv-parser, which did all importing before there was a preview. Files with a
 * word,translation header are still read by it, so that they give the same cards as they always did.
 */
function commaRows(text) {
  const bytes = Buffer.from(text);
  return new Promise((resolve, reject) => {
    const names = [];
    const rows = [];
    let seen = 0; // bytes whose lines have been counted
    let line = 1;
    const newline = /\r(?!\n)/.test(text.slice(0, text.search(/\n|$/) + 1)) ? 0x0d : 0x0a;
    const parser = csv({
      outputByteOffset: true,
      mapHeaders: ({ header, index }) => { names[index] = header; return String(index); },
    });
    parser.on('data', ({ row, byteOffset }) => {
      for (; seen < byteOffset; seen += 1) if (bytes[seen] === newline) line += 1;
      const cells = [];
      for (const [key, value] of Object.entries(row)) cells[Number(key.replace('_', ''))] = value;
      rows.push({ line, cells });
    });
    parser.on('error', reject);
    parser.on('end', () => resolve({ names: Array.from(names, (name) => name ?? ''), rows }));
    parser.end(Buffer.from(bytes)); // a copy: the parser rewrites what it reads
  });
}

const isBlank = (cells) => cells.every((cell) => !cell.trim());
const known = (name) => name.trim().toLowerCase();

/** The header names, if this row is a header: one that names a word column and a translation column. */
function headerIn(cells) {
  const names = cells.map(known);
  return [NAMES.word, NAMES.translation].every((list) => names.some((name) => list.includes(name))) ? cells : null;
}

/** A header's separator if the first row is one, else the separator most of the first 20 rows agree on. */
function chooseDelimiter(text) {
  const head = text.slice(0, 65536);
  const tables = DELIMITERS.map((delimiter) => (
    { delimiter, rows: splitRows(head, delimiter).filter((row) => !isBlank(row.cells)).slice(0, 20) }
  ));
  const headed = tables.find(({ rows }) => rows.length && headerIn(rows[0].cells));
  if (headed) return headed.delimiter;

  let best = { delimiter: ',', agreeing: 0, pairs: false };
  for (const { delimiter, rows } of tables) {
    const sizes = new Map(); // number of cells -> rows that have it
    for (const { cells } of rows) if (cells.length > 1) sizes.set(cells.length, (sizes.get(cells.length) || 0) + 1);
    for (const [size, agreeing] of sizes) {
      if (agreeing > best.agreeing || (agreeing === best.agreeing && size === 2 && !best.pairs)) {
        best = { delimiter, agreeing, pairs: size === 2 };
      }
    }
  }
  return best.delimiter;
}

/** { delimiter, names | null, rows }: the header apart from the rows. */
async function readTable(text) {
  const comma = await commaRows(text);
  const names = comma.names.map(known);
  if (names.includes('word') && names.includes('translation')) {
    return { delimiter: ',', names: comma.names, rows: comma.rows, asBefore: true };
  }
  const delimiter = chooseDelimiter(text);
  const rows = splitRows(text, delimiter);
  const first = rows.findIndex((row) => !isBlank(row.cells));
  const header = first === -1 ? null : headerIn(rows[first].cells);
  return { delimiter, names: header, rows: header ? rows.slice(first + 1) : rows };
}

/**
 * Reads a file (bytes) or pasted text. Returns the rows that can become cards, those that can't and why,
 * and how it was read. `encoding` overrides the guess for a file.
 */
async function parseCards(input, { encoding } = {}) {
  const read = readText(input, encoding);
  const { delimiter, names, rows, asBefore } = await readTable(read.text);

  // The columns to read a field from, best first. A file that was importable before is read from the same
  // columns as before: word or Word, never one of the other names a header may use.
  const columns = (field) => {
    if (!names) return null;
    const named = (aliases) => aliases.flatMap((alias) => names.filter((name) => known(name) === alias));
    if (!asBefore) return named(NAMES[field]);
    const exact = [field, field[0].toUpperCase() + field.slice(1)].filter((name) => names.includes(name));
    return exact.length ? exact : named([field]);
  };
  const [word, translation] = [columns('word'), columns('translation')];
  // A reading is put beside the word, except where the file was importable without that.
  const reading = asBefore ? null : columns('reading');

  const result = { rows: [], skipped: [] };
  for (const { line, cells } of rows) {
    if (isBlank(cells)) continue;
    // Like the previous importer: a later column of the same name wins, unless the row ends before it.
    const byName = new Map((names || []).slice(0, cells.length).map((name, i) => [name, cells[i]]));
    const value = (which, fallback) => String((names ? which.map((name) => byName.get(name)).find(Boolean) : cells[fallback]) || '').trim();
    let front = value(word, 0);
    const back = value(translation, 1);
    if (!front || !back) {
      result.skipped.push({ line, reason: front ? 'no translation' : 'no word', text: cells.join(delimiter) });
      continue;
    }
    const sound = reading?.length ? value(reading) : '';
    if (sound && sound !== front) front = `${front}（${sound}）`;
    result.rows.push({ line, word: front, translation: back });
  }

  const header = { found: Boolean(names), word: names ? word[0].trim() : null, translation: names ? translation[0].trim() : null };
  return { ...result, encoding: read.encoding, delimiter, header };
}

// Saving --------------------------------------------------------------------------------------------

/** Two rows are the same card when both sides are, spaces around them aside. */
const cardKey = (word, translation) => JSON.stringify([String(word).trim(), String(translation).trim()]);

const keysInDeck = (deckId) => new Set(db.prepare('SELECT word, translation FROM cards WHERE deck_id = ?').all(deckId)
  .map((card) => cardKey(card.word, card.translation)));

/** What parseCards() found, with each row marked as new or as a repeat of a card in the deck or in the file. */
function previewFor(deckId, parsed) {
  const seen = keysInDeck(deckId);
  const rows = parsed.rows.map((row) => {
    const key = cardKey(row.word, row.translation);
    const status = seen.has(key) ? 'duplicate' : 'new';
    seen.add(key);
    return { ...row, status };
  });
  return { ...parsed, rows, importable: rows.length, duplicates: rows.filter((row) => row.status === 'duplicate').length };
}

/**
 * Adds rows ({ word, translation }) after the cards already in the deck: all of them, or none if one fails.
 * With skipDuplicates, a row that is already in the deck, or earlier in the list, is left out.
 */
const addCards = (deckId, rows, { skipDuplicates = false } = {}) => db.transaction(() => {
  const seen = skipDuplicates ? keysInDeck(deckId) : null;
  const insert = db.prepare('INSERT INTO cards (deck_id, word, translation, position) VALUES (?, ?, ?, ?)');
  let position = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 FROM cards WHERE deck_id = ?').pluck().get(deckId);
  const ids = [];
  let skipped = 0;
  for (const { word, translation } of rows) {
    if (seen) {
      const key = cardKey(word, translation);
      if (seen.has(key)) {
        skipped += 1;
        continue;
      }
      seen.add(key);
    }
    ids.push(insert.run(deckId, word, translation, position++).lastInsertRowid);
  }
  return { imported: ids.length, skipped, ids };
}).immediate();

module.exports = { ENCODINGS, parseCards, previewFor, addCards };
