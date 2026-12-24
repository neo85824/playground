/**
 * Many cards are written as 私（わたし）: the word with its reading in brackets. Study screens show such a
 * reading small above the word. Display only: the stored text, search, editing, export and answer checking
 * all keep the whole text. Kept free of imports so `node --test` can load it.
 */
const TRAILING_BRACKET = /^(.*?)\s*[（(]([^（()）]*)[）)]\s*$/su;
const ALL_KANA = /^[\p{Script=Hiragana}\p{Script=Katakana}ー・、／/\s]+$/u;
const KANJI = /\p{Script=Han}/gu;
// Verb endings that are noted after a noun, as in 勉強（する）.
const ENDINGS = new Set(['する', 'します', 'した', 'して', 'している', 'される']);

const hiragana = (text) => text.normalize('NFKC').replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
const soundsOf = (text) => hiragana(text).replace(/[^ぁ-ゖー]/g, '');

/**
 * What the reading of `base` has to look like: the kana written in the word stand where they stand in it,
 * and each run of anything else (kanji, ヶ, numbers) is read with at least one kana.
 */
function pattern(base) {
  const word = base.normalize('NFKC').replace(/[^\p{L}\p{N}ー]/gu, '').replace(/[ヶヵ]/g, '々');
  const source = hiragana(word).replace(/[^ぁ-ゔー]+/g, '.+');
  return new RegExp(`^${source}$`, 'u');
}

function isReading(base, bracket) {
  const kanji = base.match(KANJI)?.length ?? 0;
  if (!kanji || !ALL_KANA.test(bracket)) return false; // only kanji needs a reading
  const reading = hiragana(bracket.trim());
  if (ENDINGS.has(reading) && !(kanji === 1 && reading === 'した')) return false; // 下（した） is a reading
  const word = pattern(base);
  // 静か（な） and 行く（いって） do not fit the word; 便利（な） is too short for two kanji.
  return reading.split(/[・、／/]/).every((one) => soundsOf(one).length >= kanji && word.test(soundsOf(one)));
}

/** { base, reading }: reading is null when the text does not end in the reading of its word. */
export function splitReading(text) {
  const value = String(text ?? '');
  const match = TRAILING_BRACKET.exec(value);
  if (!match || !isReading(match[1].trim(), match[2])) return { base: value, reading: null };
  return { base: match[1].trim(), reading: match[2].trim() };
}
