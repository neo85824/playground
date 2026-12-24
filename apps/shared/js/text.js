/** How card and reminder texts are shown. Display only: what is stored is never changed. */

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HAN = /\p{Script=Han}/u;

/**
 * The `lang` of a piece of user text, so that the right font draws it: 'ja', 'zh-Hant' or undefined.
 * `japanese`: the surrounding text is Japanese (a deck with kana), so kanji alone is Japanese too.
 */
export function langOf(text, japanese = false) {
  const value = String(text ?? '');
  if (KANA.test(value)) return 'ja';
  if (HAN.test(value)) return japanese ? 'ja' : 'zh-Hant';
  return undefined;
}

/** True when any of the texts has kana, as the words of a Japanese deck do. */
export const hasKana = (texts) => texts.some((text) => KANA.test(String(text ?? '')));
