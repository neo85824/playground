import test from 'node:test';
import assert from 'node:assert/strict';
import { langOf, hasKana } from '../js/text.js';

test('user text is marked with the language whose font should draw it', () => {
  assert.equal(langOf('乗り換え'), 'ja');
  assert.equal(langOf('コンビニ'), 'ja');
  assert.equal(langOf('打電話給房東'), 'zh-Hant');
  assert.equal(langOf('改札口'), 'zh-Hant');
  assert.equal(langOf('改札口', true), 'ja');
  assert.equal(langOf('Stretch'), undefined);
  assert.equal(langOf(null), undefined);
});

test('a deck with kana is a Japanese one', () => {
  assert.equal(hasKana(['改札口', '乗り換え']), true);
  assert.equal(hasKana(['預算', 'budget']), false);
});
