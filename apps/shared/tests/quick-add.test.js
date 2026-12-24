import test from 'node:test';
import assert from 'node:assert/strict';
import { parseQuickAdd } from '../js/quick-add.js';
import { toInputValue } from '../js/time.js';

const NOW = new Date('2026-12-24T18:20:00+08:00'); // a Thursday evening in Taipei

/** [what is typed, Taipei time it means, what is left to say, repeat in minutes] */
const UNDERSTOOD = [
  ['drink water tomorrow 9am', '2026-12-25 09:00', 'drink water'],
  ['call mom at 9pm', '2026-12-24 21:00', 'call mom'],
  ['pay rent at 8', '2026-12-24 20:00', 'pay rent'],
  ['take out the trash in 10 minutes', '2026-12-24 18:30', 'take out the trash'],
  ['check the oven in 1 hour', '2026-12-24 19:20', 'check the oven'],
  ['in 90 min turn off the heater', '2026-12-24 19:50', 'turn off the heater'],
  ['check laundry half an hour later', '2026-12-24 18:50', 'check laundry'],
  ['return the book in 3 days', '2026-12-27 18:20', 'return the book'],
  ['stretch every 2 hours', '2026-12-24 20:20', 'stretch', 120],
  ['vitamins every day at 8am', '2026-12-25 08:00', 'vitamins', 1440],
  ['team meeting every monday 10am', '2026-12-28 10:00', 'team meeting', 10080],
  ['backup every week', '2026-12-25 08:00', 'backup', 10080],
  ['dentist next friday 3pm', '2027-01-01 15:00', 'dentist'],
  ['submit report friday 5pm', '2026-12-25 17:00', 'submit report'],
  ['water plants tonight', '2026-12-24 20:00', 'water plants'],
  ['buy milk tomorrow', '2026-12-25 08:00', 'buy milk'],
  ['standup 09:30', '2026-12-25 09:30', 'standup'],
  ['movie 21:00', '2026-12-24 21:00', 'movie'],
  ['remind me to call John tomorrow at 14:00', '2026-12-25 14:00', 'call John'],
  ['lunch with Amy 12/30 12:00', '2026-12-30 12:00', 'lunch with Amy'],
  ['birthday card Jan 5', '2027-01-05 08:00', 'birthday card'],
  ['renew passport 2027-03-01 10:00', '2027-03-01 10:00', 'renew passport'],
  ['send invoice at noon', '2026-12-25 12:00', 'send invoice'],
  ['meeting 3-4pm tomorrow', '2026-12-25 15:00', 'meeting'],
  ['明天早上九點喝水', '2026-12-25 09:00', '喝水'],
  ['晚上8點倒垃圾', '2026-12-24 20:00', '倒垃圾'],
  ['十分鐘後關火', '2026-12-24 18:30', '關火'],
  ['半小時後收衣服', '2026-12-24 18:50', '收衣服'],
  ['兩個小時後吃藥', '2026-12-24 20:20', '吃藥'],
  ['每天早上八點吃維他命', '2026-12-25 08:00', '吃維他命', 1440],
  ['每週一早上十點開會', '2026-12-28 10:00', '開會', 10080],
  ['每隔2小時起來走走', '2026-12-24 20:20', '起來走走', 120],
  ['下週五下午三點看牙醫', '2027-01-01 15:00', '看牙醫'],
  ['週六中午聚餐', '2026-12-26 12:00', '聚餐'],
  ['1月5日繳房租', '2027-01-05 08:00', '繳房租'],
  ['下個月5號交房租', '2027-01-05 08:00', '交房租'],
  ['後天9點交報告', '2026-12-26 09:00', '交報告'],
  ['提醒我明天下午兩點半打電話給房東', '2026-12-25 14:30', '打電話給房東'],
  ['今晚記得寄包裹', '2026-12-24 20:00', '記得寄包裹'],
  ['12/31 23:50 倒數', '2026-12-31 23:50', '倒數'],
  ['明天下午3点开会', '2026-12-25 15:00', '开会'],
  ['明天9am standup', '2026-12-25 09:00', 'standup'],
  ['明日の朝7時に起きる', '2026-12-25 07:00', '起きる'],
  ['毎朝7時にストレッチ', '2026-12-25 07:00', 'ストレッチ', 1440],
  ['7:30 gym', '2026-12-25 07:30', 'gym'],
  ['tmr 10:00 standup', '2026-12-25 10:00', 'standup'],
  ['wash the car next week', '2026-12-28 08:00', 'wash the car'],
  ['every 30 minutes drink water', '2026-12-24 18:50', 'drink water', 30],
  ['feed the cat 6pm every day', '2026-12-25 18:00', 'feed the cat', 1440],
  ['walk the dog every day 7pm', '2026-12-24 19:00', 'walk the dog', 1440],
  ['call the bank in two hours', '2026-12-24 20:20', 'call the bank'],
  ['1/1 00:00 happy new year', '2027-01-01 00:00', 'happy new year'],
  ['pay the card on the 5th', '2027-01-05 08:00', 'pay the card'],
  ['明天晚上七點半和朋友吃飯', '2026-12-25 19:30', '和朋友吃飯'],
  ['晚上十二點關燈', '2026-12-25 00:00', '關燈'],
  ['中午12點吃飯', '2026-12-25 12:00', '吃飯'],
  ['每天晚上9點刷牙', '2026-12-24 21:00', '刷牙', 1440],
  ['明天下午3點到5點開會', '2026-12-25 15:00', '開會'],
  ['下午3點開會', '2026-12-25 15:00', '開會'],
  ['星期天早上掃地', '2026-12-27 08:00', '掃地'],
  ['半夜3點看球賽', '2026-12-25 03:00', '看球賽'],
  ['清晨5點跑步', '2026-12-25 05:00', '跑步'],
  ['明天下午開會', '2026-12-25 14:00', '開會'],
  ['預約 12月28日 下午4:30', '2026-12-28 16:30', '預約'],
  ['每小時站起來', '2026-12-24 19:20', '站起來', 60],
];

/** Lines with numbers or time-like words that do not say when: nothing may be guessed. */
const NOT_UNDERSTOOD = [
  'hello', 'buy 3 apples', 'pay 500 dollars', 'read chapter 9', 'room 1204 booking', 'release v2.0 notes',
  'the score was 9/10', 'the shop is open 24/7', 'look at 8 photos', 'meet Bo at 12 Main Street',
  'read https://example.com/2027/01/05', 'write to team@9am.example.com', 'run for half an hour',
  'step 2 may fail', 'in 400m turn left', 'pack for friday',
  '買三個蘋果', '第3章很難', '一點心意', '房號1204', '給老師三點建議', '上週五的會議紀錄', '一週一次的家教', '延到明天',
  '我有兩個問題', '把第2版寄出去', 'call 0912345678', 'upgrade to version 1.2.3', 'temperature was 38.5', '預算三點五億',
  'order $8 lunch', 'chapter 3:16 notes', 'see you sometime', 'ask about the March report',
];

const shown = (at) => at && toInputValue(at).replace('T', ' ');

test('at least forty lines are tried', () => {
  assert.ok(UNDERSTOOD.length + NOT_UNDERSTOOD.length >= 40);
});

for (const [line, when, message, repeat = null] of UNDERSTOOD) {
  test(`understands: ${line}`, () => {
    const got = parseQuickAdd(line, NOW);
    assert.deepEqual([shown(got.at), got.message, got.repeatMinutes], [when, message, repeat]);
    for (const part of got.matched) assert.equal(part.text, line.slice(part.start, part.end));
  });
}

for (const line of NOT_UNDERSTOOD) {
  test(`leaves alone: ${line}`, () => {
    const got = parseQuickAdd(line, NOW);
    assert.deepEqual([got.at, got.message, got.repeatMinutes, got.matched], [null, line, null, []]);
  });
}

test('an empty line gives nothing', () => {
  assert.deepEqual(parseQuickAdd('  ', NOW), { message: '', at: null, repeatMinutes: null, matched: [], assumed: null });
});

test('says what it assumed: a bare hour, a missing time, a time that has gone by', () => {
  assert.match(parseQuickAdd('pay rent at 8', NOW).assumed, /20:00/);
  assert.match(parseQuickAdd('buy milk tomorrow', NOW).assumed, /08:00/);
  assert.match(parseQuickAdd('standup 09:30', NOW).assumed, /tomorrow/);
  assert.equal(parseQuickAdd('drink water tomorrow 9am', NOW).assumed, null);
});

test('a time named as today that has passed is not moved to another day', () => {
  const got = parseQuickAdd('today 9am standup', NOW);
  assert.equal(got.at, null);
  assert.match(got.assumed, /passed/);
});

test('a repeat that cannot be kept is said, and the words stay in the message', () => {
  const got = parseQuickAdd('gym on weekdays 7am', NOW);
  assert.deepEqual([shown(got.at), got.message, got.repeatMinutes], ['2026-12-25 07:00', 'gym on weekdays', null]);
  assert.match(got.assumed, /cannot repeat/);
});

test('the clock of the device plays no part', () => {
  const zone = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  try {
    assert.equal(shown(parseQuickAdd('明天早上九點喝水', NOW).at), '2026-12-25 09:00');
  } finally {
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  }
});

test('a very long line is read quickly', () => {
  const started = Date.now();
  parseQuickAdd(`${'every 1 2 3 明天 at '.repeat(500)}`, NOW);
  assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms`);
});
