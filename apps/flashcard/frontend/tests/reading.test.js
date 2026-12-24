import test from 'node:test';
import assert from 'node:assert/strict';
import { splitReading } from '../src/lib/reading.js';

const split = (text) => splitReading(text);

test('a reading in brackets after a word is taken out of it', () => {
  for (const [text, base, reading] of [
    ['私（わたし）', '私', 'わたし'],
    ['私(わたし)', '私', 'わたし'],
    ['私 (わたし) ', '私', 'わたし'],
    ['乗り換え（のりかえ）', '乗り換え', 'のりかえ'],
    ['勉強する（べんきょうする）', '勉強する', 'べんきょうする'],
    ['お願いします（おねがいします）', 'お願いします', 'おねがいします'],
    ['消しゴム（けしごむ）', '消しゴム', 'けしごむ'],
    ['煙草（タバコ）', '煙草', 'タバコ'],
    ['時々（ときどき）', '時々', 'ときどき'],
    ['一ヶ月（いっかげつ）', '一ヶ月', 'いっかげつ'],
    ['日本（にほん・にっぽん）', '日本', 'にほん・にっぽん'],
    ['下（した）', '下', 'した'],
    ['手（て）', '手', 'て'],
    ['次は、上野です。（つぎはうえのです）', '次は、上野です。', 'つぎはうえのです'],
    ['お茶の水（おちゃのみず）', 'お茶の水', 'おちゃのみず'],
    ['珈琲（コーヒー）', '珈琲', 'コーヒー'],
    ['3日（みっか）', '3日', 'みっか'],
  ]) assert.deepEqual(split(text), { base, reading }, text);
});

test('a bracket that is something else stays in the word', () => {
  for (const text of [
    '便利（な）', '静か（な）', '好き(な)', '有名（な）', '普通（の）',
    '勉強（する）', '結婚（します）', '電話（した）',
    '行く（いって）', '読む（よみます）', '食べる（たべた）',
    '駅（ホーム側）', '水（H2O）', '開く（自動詞）', '私（wǒ）', '會議（開會）', '名詞（3）', '気（　）', '気（）',
    'きれい（な）', 'バス（ばす）', 'station（えき）',
    '（わたし）', '私（わたし）です', '私（わたし', '私わたし）', '改札口', '', 'to study (verb)', '水（お湯）（おゆ）',
  ]) assert.deepEqual(split(text), { base: text, reading: null }, text);
});

test('nothing but a string is needed', () => {
  assert.deepEqual(split(null), { base: '', reading: null });
  assert.deepEqual(split(undefined), { base: '', reading: null });
});
