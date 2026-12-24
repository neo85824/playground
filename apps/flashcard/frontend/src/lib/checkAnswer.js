/** Whether a typed quiz answer is right. Kept free of imports so `node --test` can load it. */

function levenshtein(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
  return dp[a.length][b.length];
}

/** Full-width and half-width forms become one, and case stops mattering. */
const normal = (s) => String(s).normalize('NFKC').toLowerCase().trim();
/** ...and so do spaces, punctuation and symbols. */
const clean = (s) => normal(s).replace(/[\s\p{P}\p{S}]+/gu, '');

// A separator between two meanings: not inside brackets, and not inside a number (1,000 or 1/2).
const OUTSIDE_BRACKETS = '(?![^()]*\\))';
const ALWAYS = new RegExp(`(?:;|(?<!\\d)/|/(?!\\d))${OUTSIDE_BRACKETS}`);
const COMMA = new RegExp(`(?:、|(?<!\\d),|,(?!\\d))${OUTSIDE_BRACKETS}`);

/** Everything that counts as the answer: the whole text, each alternative, and each without its bracketed note. */
function answers(target) {
  const whole = normal(target);
  // In a sentence a comma is punctuation, not a list of meanings.
  const sentence = /[。.?!]$/.test(whole);
  const parts = whole.split(ALWAYS).flatMap((part) => (sentence ? [part] : part.split(COMMA)));
  return [whole, ...parts].flatMap((part) => [part, part.replace(/\([^()]*\)/g, '')]);
}

/** Typos allowed: one in Latin words of 5 or more letters, two from 10. Chinese and Japanese have to be exact. */
function closeEnough(input, answer) {
  if (input === answer) return true;
  const latin = /^[a-z0-9]+$/;
  if (!latin.test(input) || !latin.test(answer)) return false;
  const digits = (s) => s.replace(/\D/g, '');
  if (digits(input) !== digits(answer)) return false; // a typo never changes a number
  const letters = answer.length - digits(answer).length;
  const allowed = letters >= 10 ? 2 : letters >= 5 ? 1 : 0;
  return allowed > 0 && levenshtein(input, answer) <= allowed;
}

/** Right if it equals the translation or one of its alternatives. */
export function checkAnswer(input, target) {
  // A card may consist of symbols only; typing exactly that is right.
  if (normal(input) !== '' && normal(input) === normal(target)) return true;
  const typed = clean(input);
  if (!typed) return false;
  return answers(target).some((answer) => closeEnough(typed, clean(answer)));
}
