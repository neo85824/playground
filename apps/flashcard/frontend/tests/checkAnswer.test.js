// Run with `npm run test:shared` (node --test); jest ignores this folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAnswer } from '../src/lib/checkAnswer.js';

const right = [
  [' 發票 ', '發票'], ['Apple', 'apple'], ['aple', 'apple'], ['去', '去、前往'], ['前往', '去、前往'], ['ＡＢＣ', 'abc'],
  ['去、前往', '去、前往'], ['去，前往', '去、前往'],
  ['看', '看；讀'], ['讀', '看; 讀'], ['cab', 'taxi / cab'], ['taxi', 'taxi／cab'], ['big', 'large, big'],
  ['蘋果', '蘋果（水果）'], ['蘋果水果', '蘋果（水果）'], ['run', 'run (a company)'], ['去', '去（地方、場所）'],
  ['narita AIRPORT ', 'Narita airport'], ['chaning trains', 'changing trains'], ['frist train of the day', 'first train of the day'],
  ['dont', "don't"], ['ｱｲｽ', 'アイス'], ['下一站是上野', '下一站是上野。'], ['次は上野です', '次は、上野です。'],
  ['1000 yen', '1,000 yen'], ['→', '→'],
];

const wrong = [
  ['蘋果', '發票'], ['', '發票'], ['', 'ab'], ['   ', 'a'], ['。', '發票'], ['', '（笑）'], ['いく', 'くる'], ['cat', 'car'], ['a', 'i'],
  ['發', '發票'], ['くるま', 'くるみ'],
  // Part of a sentence is not the sentence, even where it has a comma.
  ['上野です', '次は、上野です。'], ['次は', '次は、上野です。'], ['Hello', 'Hello, world!'],
  // A comma or slash inside a number does not separate two answers.
  ['1', '1,000'], ['1', '1/2'],
  // Something in brackets is not an answer on its own.
  ['場所', '去（地方、場所）'], ['水果', '蘋果（水果）'],
  ['appl', 'maple'], ['applepie', 'apple'], ['chang trans', 'changing trains'],
  // A typo may not change a number.
  ['room 1001', 'room 1002'], ['12345', '12346'],
];

for (const [input, target] of right) {
  test(`right: ${JSON.stringify(input)} for ${JSON.stringify(target)}`, () => assert.equal(checkAnswer(input, target), true));
}
for (const [input, target] of wrong) {
  test(`wrong: ${JSON.stringify(input)} for ${JSON.stringify(target)}`, () => assert.equal(checkAnswer(input, target), false));
}
