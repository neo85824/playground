/**
 * Quick add: turns one typed line into a reminder draft. English, Traditional/Simplified Chinese and common
 * Japanese, mixed freely. No dependencies apart from ./time.js; all wall-clock reasoning is Taipei time.
 *
 *   parseQuickAdd('明天早上九點 call mom')
 *   -> { message: 'call mom', at: Date, repeatMinutes: null, matched: [...], assumed: null }
 *
 * How it works: the line is copied into a same-length normalised form (lower case, half-width, one spelling per
 * character) so positions in the copy are positions in the original. A left-to-right scan collects small "atoms"
 * (a clock time, a day, a part of the day, a delay, a repeat). Atoms separated only by connectors form a group.
 * The most time-like group wins, other groups may only fill in what it lacks ("tomorrow call mom at 9am").
 *
 * Rules for unclear input
 * - A bare hour from 1 to 11 ("at 8", "8點", "8點半") may be morning or evening. It becomes the next occurrence that
 *   lies between 07:00 and 22:59. So at noon "at 8" is 20:00 today; at 21:00 it is 08:00 tomorrow; "at 3" is always
 *   15:00; "at 11" is always 11:00. On another day the first one in that window counts: "tomorrow at 8" is 08:00.
 *   "at 08", "at 20" and "at 12" are not ambiguous.
 * - H:MM is a 24-hour time as written, except 1:00 to 4:59 typed without a leading zero, which means the afternoon.
 * - A clock time that has passed today means tomorrow, unless the line names a day. "today 9am" at noon is left alone.
 * - A day without a time means 08:00. A part of the day has a fixed time, see PARTS.
 * - "next friday" and 下週五 are the Friday of the next Monday-to-Sunday week. A plain "friday" is the coming one.
 * - "midnight" with a day is the midnight that ends that day.
 * - Weak hints ("sun", "1/2", "5號", 一點, "daily") only count next to something that is clearly a time.
 * - Whatever is not understood stays in the message. `at` is null exactly when nothing was matched; `assumed` can then
 *   still say why ("09:00 today has already passed").
 */
import { DAY, MINUTE, formatDay, formatTime, fromWall, parseStamp, toWall } from './time.js';

const WINDOW_START = 7 * 60;
const WINDOW_END = 23 * 60;
const DAY_MIN = 24 * 60;
const WEEK_MIN = 7 * DAY_MIN;
const DEFAULT_TIME = 8 * 60;
const MAX_REPEAT = 525600; // the backend's limit
const MAX_DELAY = 5 * 366 * DAY_MIN;

/** What a part of the day means when no hour is given. `dawn` has no sensible default. */
const PARTS = { morning: 8 * 60, noon: 12 * 60, afternoon: 14 * 60, dusk: 18 * 60, evening: 20 * 60, midnight: DAY_MIN, dawn: null };

// ---------------------------------------------------------------- normalising

const SAME = {};
for (const pair of '钟鐘 鍾鐘 后後 周週 两兩 両兩 个個 点點 时時 间間 礼禮 毎每 号號 来來 晩晚 这這 过過 开開 从從 〇零 约約 于於 ‘\' ’\' –- —- −- 〜~ ＠@'.split(' ')) SAME[pair[0]] = pair[1];

/** Same length as the input, so indexes stay valid. */
function normalise(text) {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    let c = text[i];
    const code = text.charCodeAt(i);
    if (code >= 0xff01 && code <= 0xff5e) c = String.fromCharCode(code - 0xfee0);
    if (SAME[c]) c = SAME[c];
    const low = c.toLowerCase();
    out += low.length === 1 ? low : c;
  }
  return out;
}

// ---------------------------------------------------------------- vocabulary

const S = '\\s{0,3}'; // optional space. Every repeat in this file is bounded, which keeps matching linear.
const SP = '\\s{1,3}';
const W = '(?![a-z0-9])';
const HAN = '(?:[一二兩三四五六七八九]?十[一二三四五六七八九]?|[一二兩三四五六七八九])';
const NUM = `(?:\\d{1,4}(?:\\.\\d{1,2})?|${HAN})`;
const WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, 'forty-five': 45, fifty: 50, sixty: 60, ninety: 90 };
const NUM_EN = `(?:\\d{1,4}(?:\\.\\d{1,2})?|forty-five|${Object.keys(WORDS).filter((w) => w !== 'forty-five').sort((a, b) => b.length - a.length).join('|')})`;
const WD = '(?:sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:s|nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?)';
const WD_INDEX = { su: 0, mo: 1, tu: 2, we: 3, th: 4, fr: 5, sa: 6 };
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const PART_EN = '(?:morning|afternoon|evening|night)';
const WEEK = '(?:週|星期|禮拜)';
const HAN_WD = '一二三四五六日天';
const YOBI = '日月火水木金土';

const DUR_EN = `(?:(?<hah>an${SP}hour${SP}and${SP}a${SP}half)|(?<hh>half(?:${SP}an?${SP}|[ -])hour)|(?<n>${NUM_EN})(?:${SP}and${SP}a${SP}(?<half>half))?${S}(?<u>minutes?|mins?|m|hours?|hrs?|h|days?|weeks?|wks?|months?)(?:${S}(?:and${SP})?(?<n2>\\d{1,2})${S}(?:minutes?|mins?|m))?)${W}`;
const DUR_ZH = `(?:半個?(?<hh>小時|鐘頭|時間)|(?<q>[一三])刻鐘|(?<n>${NUM})${S}(?:個(?<half>半)${S}(?:小時|鐘頭)|(?<mon>個月|[ヶケかカ]月)|個?${S}(?<u>小時|鐘頭|時間|分鐘|分|天|日|週間?|星期|禮拜)(?<half2>半)?(?:${S}(?<n2>\\d{1,2}|${HAN})${S}分鐘?)?))`;

const HAN_DIGIT = '零一二三四五六七八九';
function toNumber(text) {
  if (/^\d/.test(text)) return Number(text);
  if (text in WORDS) return WORDS[text];
  const t = text.replace('兩', '二');
  const ten = t.indexOf('十');
  if (ten < 0) return t.length === 1 ? HAN_DIGIT.indexOf(t) : HAN_DIGIT.indexOf(t[t.length - 1]);
  return (ten ? HAN_DIGIT.indexOf(t[0]) : 1) * 10 + (ten + 1 < t.length ? HAN_DIGIT.indexOf(t[ten + 1]) : 0);
}

/** Named groups of DUR_EN / DUR_ZH -> { minutes, months }. Null when it is not a usable length of time. */
function length(g) {
  if (g.hah) return { minutes: 90 };
  if (g.hh) return { minutes: 30 };
  if (g.q) return { minutes: toNumber(g.q) * 15 };
  const n = toNumber(g.n) + (g.half || g.half2 ? 0.5 : 0);
  const extra = g.n2 ? toNumber(g.n2) : 0;
  if (g.mon || /^mo/.test(g.u || '')) return Number.isInteger(n) && n > 0 && n <= 60 && !extra ? { months: n } : null;
  if (g.u === 'm' && n > 99) return null; // "in 400m" is a distance
  const unit = g.half || /^(h|小時|鐘頭|時間)/.test(g.u) ? 60 : /^(m|分)/.test(g.u) ? 1 : /^(d|天|日)/.test(g.u) ? DAY_MIN : WEEK_MIN;
  if (extra && unit !== 60) return null;
  const minutes = Math.round(n * unit) + extra;
  return minutes > 0 && minutes <= MAX_DELAY ? { minutes } : null;
}

const weekdayEn = (word) => WD_INDEX[word.slice(0, 2)];
const weekdayHan = (c) => (c === '天' ? 0 : (HAN_WD.indexOf(c) + 1) % 7);
const partEn = (word) => (word === 'night' ? 'evening' : word);
const monthDays = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function calendar(year, month, day, extra) {
  if (!(month >= 1 && month <= 12 && day >= 1 && day <= monthDays[month - 1])) return null;
  if (year === undefined) return { type: 'date', how: 'md', month, day, ...extra };
  const y = year < 1000 ? year + 1911 : year; // 115年 is the Taiwanese calendar
  if (y < 1970 || y > 2100 || toWall(fromWall({ year: y, month, day })).day !== day) return null;
  return { type: 'date', how: 'ymd', year: y, month, day, ...extra };
}

// ---------------------------------------------------------------- atoms

/*
 * weak: the atom counts only when
 *   'near' - a clear time stands next to it, or a connector such as "on" stands before it
 *   'end'  - same, or it closes the line
 *   'edge' - same, or it opens or closes the line
 */
const repeat = (minutes, extra) => (minutes >= 1 && minutes <= MAX_REPEAT && Number.isInteger(minutes) ? { type: 'repeat', minutes, ...extra } : null);
const unsupported = () => ({ type: 'block', repeat: true });
const LIST = `${S}(?:,|&|-|~|/|and${W}|or${W}|to${W}|through${W}|thru${W})${S}(?:and${SP})?`;
const LIST_ZH = '[、,和跟及與到至~-]';
const DAY_TAG = `(?:${S}\\((?:${WEEK}?[${HAN_WD}${YOBI}]|${WD})\\))?`; // the "(六)" in 12/26(六)

/** [pattern, builder, options]. The first pattern that matches at a position wins. */
const RULES = [
  // Text that only looks like a time. Skipped whole.
  ['[a-z][a-z0-9+.-]{1,9}://\\S{0,2000}', () => ({ type: 'block' })],
  ['[a-z0-9._%+-]{1,64}@[a-z0-9-]{1,63}\\.[a-z]{2,10}', () => ({ type: 'block' })],

  // Repeats a fixed number of minutes cannot express.
  [`(?:every|each)${SP}(?:week-?(?:day|end)|work(?:ing)?${S}day|business${SP}day|month|quarter|year)s?${W}`, unsupported],
  [`every${SP}(?:other${SP}|${NUM_EN}${S})(?:month|year)s?${W}`, unsupported],
  [`(?:every|each)${SP}(?:first|last|third|fourth|1st|3rd|4th)${SP}${WD}${W}`, unsupported],
  [`(?:on${SP})?(?:weekdays|weekends)${W}|(?:monthly|quarterly|yearly|annually)${W}`, unsupported],
  [`(?:(?:every|each|on)${SP})?${WD}s?(?:${LIST}${WD}s?${W}){1,6}`, unsupported],
  [`(?:every|each)${SP}${PART_EN}(?:${LIST}${PART_EN}${W}){1,3}`, unsupported],
  [`每隔?(?:${NUM})?個?(?:月|年|季|工作日|平日|上班日|週末)`, unsupported],
  [`每?個?${WEEK}[${HAN_WD}](?:${LIST_ZH}${WEEK}[${HAN_WD}]|${LIST_ZH}?[${HAN_WD}](?![十點時刻樓個號月:0-9${HAN_WD}])|[${HAN_WD}](?=[${HAN_WD}]{1,4}(?![十點時刻:]))){1,6}[${HAN_WD}]{0,4}`, unsupported],
  ['明後天', () => ({ type: 'block' })],

  // Repeats.
  [`(?:repeat(?:s|ing)?${SP})?(?:every|each)${SP}(?<other>(?:other|second|2nd)${SP})?(?:(?<wd>${WD})s?|(?<unit>day|week|hour|minute|min|noon|${PART_EN}))${W}(?:${SP}(?<part>${PART_EN})${W})?`, ({ groups: g }) => {
    const times = g.other ? 2 : 1;
    const part = g.part ? partEn(g.part) : undefined;
    if (g.wd) return repeat(WEEK_MIN * times, { weekday: weekdayEn(g.wd), part });
    if (g.unit === 'week') return repeat(WEEK_MIN * times);
    if (g.unit === 'hour') return repeat(60 * times);
    if (/^min/.test(g.unit)) return repeat(times);
    return repeat(DAY_MIN * times, { part: g.unit === 'day' ? part : partEn(g.unit) });
  }],
  [`(?:repeat(?:s|ing)?${SP})?every${SP}${DUR_EN}`, ({ groups }) => repeat(length(groups)?.minutes)],
  [`(?:hourly|daily|weekly|everyday)${W}`, (m) => repeat({ h: 60, d: DAY_MIN, w: WEEK_MIN, e: DAY_MIN }[m[0][0]], { weak: 'end' })],
  [`(?<on>on${SP})?(?<wd>sun|mon|tues|wednes|thurs|fri|satur)days${W}`, ({ groups: g }) => repeat(WEEK_MIN, { weekday: weekdayEn(g.wd), weak: g.on ? undefined : 'near' })],
  [`每逢?個?(?:${WEEK}${S}([${HAN_WD}])(?!次)|週の?([${YOBI}])曜日?)`, (m) => repeat(WEEK_MIN, { weekday: m[1] ? weekdayHan(m[1]) : YOBI.indexOf(m[2]) })],
  [`每隔?${S}(${NUM})${S}個?${WEEK}([${HAN_WD}])(?!次)`, (m) => repeat(WEEK_MIN * toNumber(m[1]), { weekday: weekdayHan(m[2]) })],
  ['每隔一[天日]|隔日一次', () => repeat(2 * DAY_MIN)],
  [`每隔一個?${WEEK}|隔週(?![${HAN_WD}])`, () => repeat(2 * WEEK_MIN)],
  [`每隔?${S}${DUR_ZH}(?:一次)?`, ({ groups }) => repeat(length(groups)?.minutes)],
  ['每一?個?(?:早上?|朝|晚上?|夜)', (m) => repeat(DAY_MIN, { part: /[早朝]/.test(m[0]) ? 'morning' : 'evening' })],
  ['每一?[天日]|天天(?!向上)', () => repeat(DAY_MIN)],
  [`每一?個?${WEEK}`, () => repeat(WEEK_MIN)],
  ['每一?個?(?:小時|鐘頭)|每時(?![每候段])', () => repeat(60)],
  ['每一?分鐘', () => repeat(1)],
  [`${DUR_ZH}(?:ごと|おき)に?`, ({ groups }) => repeat(length(groups)?.minutes), { number: true }],

  // Delays.
  [`in${SP}(?:about${SP}|another${SP})?${DUR_EN}(?:'?${SP}time${W})?`, ({ groups }) => delay(groups)],
  [`${DUR_EN}${SP}(?:later|from${SP}now)${W}`, ({ groups }) => delay(groups)],
  [`half${SP}an${SP}hour${W}`, (m, s) => (LASTING.test(s.slice(Math.max(0, m.index - 24), m.index)) ? null : { ...delay({ hh: true }), weak: 'end' })],
  [`(?:再過${S})?${DUR_ZH}(?:之後|以後|後(?!天(?!氣)))|再過${S}${DUR_ZH.replace(/\?<(\w+)>/g, '?<$1_>')}`, ({ groups }) => {
    const g = {};
    for (const [key, value] of Object.entries(groups)) if (value !== undefined) g[key.replace('_', '')] = value;
    return delay(g);
  }, { number: true }],

  // Days.
  [`\\d{4}-\\d{2}-\\d{2}t\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d{1,9})?)?(?:z|[+-]\\d{2}:\\d{2})`, (m) => {
    const instant = parseStamp(m[0].toUpperCase());
    return instant && { type: 'delay', instant };
  }],
  [`(\\d{4})([-/.])(\\d{1,2})\\2(\\d{1,2})(?!\\d)${DAY_TAG}(?:t(?=\\d{2}:\\d{2}))?`, (m) => calendar(+m[1], +m[3], +m[4])],
  [`(\\d{1,2})/(\\d{1,2})(?:/(\\d{4}))?(?![\\d/])(${DAY_TAG})`, (m) => {
    let [month, day] = [+m[1], +m[2]];
    const swapped = month > 12;
    if (swapped) [month, day] = [day, month];
    if (m[3]) return calendar(+m[3], month, day);
    // "1/2 cup", "9/10", "24/7": fractions, scores and ratios need company before they count as a date.
    const doubtful = swapped || (month < 10 && day < 10) || day === 10;
    return calendar(undefined, month, day, { weak: m[4] ? undefined : doubtful ? 'near' : 'edge' });
  }],
  [`(?:the${SP})?(\\d{1,2})(st|nd|rd|th)?${S}(?:of${SP})?(${MONTH})${W}\\.?(?:,?${SP}(20\\d{2})(?![\\d:]))?`, (m) => monthName(m[3], m[1], m[4], m[2])],
  [`(${MONTH})${W}\\.?${SP}(\\d{1,2})(st|nd|rd|th)?${W}(?!:\\d)(?:,?${SP}(20\\d{2})(?![\\d:]))?`, (m) => monthName(m[1], m[2], m[4], m[3])],
  [`on${SP}the${SP}(\\d{1,2})(?:st|nd|rd|th)${W}(?=${S}(?:$|[,.;!?]|at${W}|\\d))`, (m) => dayOfMonth(+m[1], 0)],
  [`(?:(\\d{3,4})年${S}|(明|今)年${S}の?)?(\\d{1,2}|${HAN})${S}月${S}(\\d{1,2}|二?十[一二三四五六七八九]?|三十一?|[一二三四五六七八九])(?!\\d)(?:${S}[日號]|(?![個${HAN_WD}十]))${DAY_TAG}`, (m) => {
    const date = calendar(m[1] ? +m[1] : undefined, toNumber(m[3]), toNumber(m[4]));
    return date && m[2] ? { ...date, inYear: m[2] === '明' ? 1 : 0 } : date;
  }],
  [`(?:(下下|下|這|本|今|來)個?月の?${S})?(\\d{1,2}|${HAN})${S}[日號]${DAY_TAG}`, (m) => dayOfMonth(toNumber(m[2]), { 下下: 2, 下: 1, 來: 1 }[m[1]] ?? 0, m[1] ? undefined : 'near')],
  [`(?:the${SP})?day${SP}after${SP}tomorrow${W}(?:${SP}(${PART_EN})${W})?`, (m) => offset(2, m[1] && partEn(m[1]))],
  [`(today|tomorrow|tmrw?|tonight)${W}(?:${SP}(${PART_EN})${W})?`, (m) => offset(m[1] === 'today' || m[1] === 'tonight' ? 0 : 1, m[1] === 'tonight' ? 'evening' : m[2] && partEn(m[2]))],
  [`this${SP}(${PART_EN})${W}`, (m) => offset(0, partEn(m[1]))],
  [`next${SP}week${W}(?:${SP}(?:on${SP})?(${WD})${W})?`, (m) => (m[1] ? { type: 'date', how: 'week', weeks: 1, weekday: weekdayEn(m[1]) } : { type: 'date', how: 'week', weeks: 1, weekday: 1, vague: true })],
  [`(${WD})${W}${SP}next${SP}week${W}`, (m) => ({ type: 'date', how: 'week', weeks: 1, weekday: weekdayEn(m[1]) })],
  [`(?:(next|this|coming)${SP})?(${WD})${W}(?:${SP}(${PART_EN})${W})?`, (m) => {
    const weekday = weekdayEn(m[2]);
    const weak = m[1] || m[3] || m[2].length > 5 ? undefined : /^(sun|sat|wed)$/.test(m[2]) ? 'near' : 'edge';
    const part = m[3] && partEn(m[3]);
    return m[1] === 'next' ? { type: 'date', how: 'week', weeks: 1, weekday, part } : { type: 'date', how: 'weekday', weekday, part, weak };
  }],
  ['大後天', () => offset(3)],
  ['後天|明後日', () => offset(2)],
  ['(今|明)(?:早(?!餐)|晨)', (m) => offset(m[1] === '今' ? 0 : 1, 'morning')],
  ['(今|明)(?:晚(?!餐)|夜)上?', (m) => offset(m[1] === '今' ? 0 : 1, 'evening')],
  ['(今|明)[天日](?!香|之星)', (m) => offset(m[1] === '今' ? 0 : 1)],
  [`(?:(再來|下下|下|來|這|本|今)個?)?(?:${WEEK}${S}([${HAN_WD}])(?!次)|(?:週の?)?([${YOBI}])曜日?)`, (m, s) => {
    if (!m[1] && /[上0-9一二兩三四五六七八九十每]個?$/.test(s.slice(Math.max(0, m.index - 2), m.index))) return null; // 上週五, 一週一次
    const weekday = m[2] ? weekdayHan(m[2]) : YOBI.indexOf(m[3]);
    const weeks = { 再來: 2, 下下: 2, 下: 1, 來: 1, 這: 0, 本: 0, 今: 0 }[m[1]];
    return weeks === undefined ? { type: 'date', how: 'weekday', weekday } : { type: 'date', how: 'week', weeks, weekday };
  }],
  [`(下下|下|來)個?${WEEK}(?![${HAN_WD}末])`, (m) => ({ type: 'date', how: 'week', weeks: m[1] === '下下' ? 2 : 1, weekday: 1, vague: true })],

  // Parts of the day.
  [`in${SP}the${SP}(?:early${SP})?(morning|afternoon|evening)${W}`, (m) => ({ type: 'part', part: m[1] })],
  [`at${SP}night${W}`, () => ({ type: 'part', part: 'evening', weak: 'near' })],
  ['凌晨', () => ({ type: 'part', part: 'dawn', weak: 'near' })],
  ['(?:早上|早晨|清晨|一早|上午|午前)(?!好)', () => ({ type: 'part', part: 'morning', weak: 'edge' })],
  ['中午|正午', () => ({ type: 'part', part: 'noon', weak: 'edge' })],
  ['(?:下午|午後)(?![茶好])', () => ({ type: 'part', part: 'afternoon', weak: 'edge' })],
  ['傍晚|夕方', () => ({ type: 'part', part: 'dusk', weak: 'edge' })],
  ['(?:晚上|晚間|夜晚)(?!好)', () => ({ type: 'part', part: 'evening', weak: 'edge' })],
  ['午夜|半夜|深夜', (m) => ({ type: 'part', part: 'midnight', weak: m[0] === '午夜' ? 'edge' : 'near' })],
  [`([早晚朝昼夜])の?(?=${S}(?:\\d{1,2}|${HAN})[:點時])`, (m) => ({ type: 'part', part: { 早: 'morning', 朝: 'morning', 昼: 'noon' }[m[1]] ?? 'evening' })],
].map(([source, build, options]) => ({ pattern: new RegExp(source, 'y'), build, ...options }));

/** "run for half an hour", "nap half an hour": a length, not a moment. */
const LASTING = /(?:^|[^a-z])(?:for|about|of|take|takes|last|lasts|spend|within|another|every|than|under|over|the|walk|run|jog|swim|read|study|practi[cs]e|exercise|workout|stretch|meditate|nap|rest|sleep|wait|play|write|cook|boil|bake|simmer|soak|clean|bike|ride|hike|yoga|cardio|training)\s{1,3}$/;

function delay(groups) {
  const span = length(groups);
  return span && { type: 'delay', ...span };
}
const offset = (days, part) => ({ type: 'date', how: 'offset', days, part: part || undefined });
const dayOfMonth = (day, months, weak) => (day >= 1 && day <= 31 ? { type: 'date', how: 'dom', day, months, weak } : null);
function monthName(name, day, year, ordinal) {
  // "may" and "march" are also verbs: "step 2 may fail".
  const weak = /^(may|mar|march)$/.test(name) && !year && !ordinal ? 'end' : undefined;
  return calendar(year ? +year : undefined, MONTHS.indexOf(name.slice(0, 3)) + 1, +day, { weak });
}

// ---------------------------------------------------------------- clock times

/*
 * how: 'exact' - nothing to interpret; 'written' - 24-hour H:MM, which a part of the day may still shift (下午 3:30);
 *      'bare' - an hour that could be morning or evening.
 */
const HOUR_ZH = `(\\d{1,2}|${HAN}|零)`;
const MINUTE_ZH = `(?:(半)(?!價|小時|個)|([一三])刻|${S}(\\d{1,2}|[二三四五]?十[一二三四五六七八九]?|零?[一二三四五六七八九])分(?!鐘)|(\\d{2}|[二三四五]十[一二三四五六七八九]?|十[一二三四五六七八九]?|零[一二三四五六七八九])(?![\\d個人位次頁本份元塊天週月年歲杯瓶隻張件分嵐顆包盒片題公]))?`;
const CLOCKS = [
  [`([ap])m(?:${S}(\\d{1,2}):(\\d{2})|(\\d{1,2}))(?![\\d:])(?!\\.\\d)`, (m) => meridiem(m[2] ?? m[4], m[3], m[1])],
  [`(\\d{1,2})[:.](\\d{2})(?::\\d{2})?${S}([ap])(?:m|\\.m\\.?)${W}`, (m) => meridiem(m[1], m[2], m[3])],
  [`(\\d{1,2}):(\\d{2})(?::\\d{2}(?:\\.\\d{1,6})?)?(?!\\d)`, (m, s) => (REFERENCE.test(s.slice(Math.max(0, m.index - 12), m.index))
    ? null : hourMinute(+m[1], +m[2], m[1].length === 2 && +m[1] < 10 ? 'exact' : 'written'))],
  [`(\\d{1,2})${S}([ap])(?:m|\\.m\\.?)${W}`, (m) => meridiem(m[1], 0, m[2])],
  [`(?:12${S})?(noon|midday|midnight)${W}`, (m) => ({ minutes: m[1] === 'midnight' ? DAY_MIN : 720, how: 'exact' })],
  [`(?:at${SP}|@${S})?(\\d{1,2})${S}o'?${S}clock${W}`, (m) => bareHour(m[1], 0)],
  [`${HOUR_ZH}${S}(?:點(?!點)|時(?![間候代差速段期])|:(?=半))鐘?${MINUTE_ZH}整?`, (m, s) => {
    const han = !/^\d/.test(m[1]);
    const minute = m[2] ? 30 : m[3] ? toNumber(m[3]) * 15 : toNumber(m[4] ?? m[5] ?? '零');
    const clock = bareHour(m[1], minute);
    if (!clock || /^(?:建議|意見|原因|理由|問題|重點|心得|結論|優惠|折扣|現金|紅利|積分|點數|水|以上)/.test(s.slice(m.index + m[0].length, m.index + m[0].length + 4))) return null;
    // 一點 is usually "a bit", 三點 can be "three points".
    const whole = m[2] || m[3] || m[4] || m[5] || /鐘|整/.test(m[0]);
    if (!whole && /[第有共這那幾加扣減差得注意]$/.test(s.slice(Math.max(0, m.index - 1), m.index))) return null;
    return whole ? clock : { ...clock, weak: han ? (/^一/.test(m[1]) && m[1].length === 1 ? 'near' : 'edge') : undefined };
  }],
].map(([source, build]) => ({ pattern: new RegExp(source, 'y'), build }));

/** "chapter 3:16", "ratio 4:30": numbers with a colon that point to a place, not a time. */
const REFERENCE = /(?:^|[^a-z])(?:chapter|verse|section|page|ratio|scale|score)\s{1,3}$/;

const AT_HOUR = new RegExp(`(?:at${SP}|@${S})(\\d{1,2})(?![\\d%°])`, 'y');
/** "look at 8 photos", "at 8 percent", "at 12 Main Street" */
const AT_BEFORE = /(?:^|[^a-z])(?:look|looks|looked|looking|laugh|stare|staring|peek|glance|shout|yell|aim|good|bad|great)\s{1,3}$/;
const AT_AFTER = /^\s{0,3}(?:%|percent|degrees?|celsius|usd|ntd?|dollars?|bucks|euros?|yen|km|kg|mph|kph|fps|people|persons|places?|locations?|stores?|shops?|sites?|points?|times|x|eleven|st|street|floors?|minutes?|mins?|hours?|days?|weeks?|months?|years?|[a-z]{2,20}\s(?:st|street|rd|road|ave|avenue|lane|blvd))(?![a-z])/;

/** "2pm-3pm", "9-10am", "8點到10點": the start is what matters. */
const RANGE = new RegExp(`${S}(?:-|~|to${SP}|until${SP}|till${SP}|到|至|から)${S}`, 'y');
const RANGE_EN = new RegExp(`(\\d{1,2})(?::(\\d{2}))?${S}(?:-|~|to${SP})${S}(\\d{1,2})(?::(\\d{2}))?${S}([ap])(?:m|\\.m\\.?)${W}`, 'y');
const RANGE_ZH = new RegExp(`${HOUR_ZH}${S}[-~到至]${S}(?=${HOUR_ZH}${S}[點時](?![間候代差點]))`, 'y');

function hourMinute(hour, minute, how) {
  if (minute > 59 || hour > 24 || (hour === 24 && minute)) return null;
  return { minutes: hour * 60 + minute, how: hour > 12 || hour === 0 ? 'exact' : how };
}
function meridiem(hour, minute, half) {
  const h = +hour;
  if (h < 1 || h > 12 || +(minute ?? 0) > 59) return null;
  return { minutes: ((h % 12) + (half === 'p' ? 12 : 0)) * 60 + +(minute ?? 0), how: 'exact' };
}
function bareHour(text, minute) {
  const hour = toNumber(text);
  return hourMinute(hour, minute, /^0\d/.test(text) ? 'exact' : 'bare');
}

function firstMatch(rules, s, i, ending) {
  for (const { pattern, build } of rules) {
    pattern.lastIndex = i;
    const m = pattern.exec(s);
    const value = m && build(m, s);
    if (value && (!ending || endsCleanly(s, i + m[0].length))) return { ...value, start: i, end: i + m[0].length };
  }
  return null;
}

function clockAt(s, i) {
  RANGE_EN.lastIndex = i;
  let m = RANGE_EN.exec(s);
  if (m && endsCleanly(s, i + m[0].length)) {
    const to = meridiem(m[3], m[4], m[5]);
    const same = meridiem(m[1], m[2], m[5]);
    if (to && same) {
      const from = same.minutes < to.minutes ? same : meridiem(m[1], m[2], m[5] === 'p' ? 'a' : 'p');
      return { type: 'clock', ...from, start: i, end: i + m[0].length, range: true };
    }
  }
  RANGE_ZH.lastIndex = i;
  m = RANGE_ZH.exec(s);
  if (m) {
    const from = bareHour(m[1], 0);
    const to = firstMatch(CLOCKS, s, i + m[0].length, true);
    if (from && to) return { type: 'clock', ...from, start: i, end: to.end, range: true };
  }
  const clock = firstMatch(CLOCKS, s, i, false);
  if (clock) {
    RANGE.lastIndex = clock.end;
    m = RANGE.exec(s);
    const to = m && firstMatch(CLOCKS, s, clock.end + m[0].length, true);
    if (to) return { type: 'clock', ...clock, weak: undefined, end: to.end, range: true };
    return endsCleanly(s, clock.end) ? { type: 'clock', ...clock } : null;
  }
  AT_HOUR.lastIndex = i;
  m = AT_HOUR.exec(s);
  if (!m || +m[1] < 1 || +m[1] > 23) return null;
  const end = i + m[0].length;
  if (!endsCleanly(s, end) || AT_BEFORE.test(s.slice(Math.max(0, i - 12), i)) || AT_AFTER.test(s.slice(end, end + 40))) return null;
  return { type: 'clock', ...bareHour(m[1], 0), start: i, end };
}

// ---------------------------------------------------------------- scanning

const LATIN = /[a-z0-9_\u00c0-\u024f\u0370-\u052f]/;
const DIGITS = /[0-9零一二兩三四五六七八九十]/;

/** A time inside a word, number, tag or price is not a time: "Mon-taek", "v9:00", "$8pm", "1.30". */
function startsCleanly(s, i, number) {
  if (i === 0) return true;
  const prev = s[i - 1];
  const before = i > 1 ? s[i - 2] : '';
  if (number || DIGITS.test(s[i])) {
    if (/[0-9零一二兩三四五六七八九十百千萬第#$€£¥+/=_]/.test(prev)) return false;
    if (/[.,:]/.test(prev)) return !/[0-9]/.test(before);
  }
  if (!LATIN.test(s[i]) && s[i] !== '@') return true;
  if (LATIN.test(prev)) return false;
  if (/[-~]/.test(prev)) return !LATIN.test(before);
  return !/['./@#&+$_\\]/.test(prev) || (prev === '.' && !before) || (prev === '@' && DIGITS.test(s[i]) && !LATIN.test(before));
}
function endsCleanly(s, end) {
  if (end >= s.length || !LATIN.test(s[end - 1])) return true;
  return !(LATIN.test(s[end]) || /[%°]/.test(s[end]) || (/[-.:/&@']/.test(s[end]) && end + 1 < s.length && LATIN.test(s[end + 1])));
}

const MAYBE = /[a-z0-9@零一二兩三四五六七八九十每天隔再半明今大後下來這本週星禮日月火水木金土凌早清上午中正傍夕晚夜深朝昼]/;

function scan(s) {
  const atoms = [];
  let lastEnd = -1; // right after an atom the next one may start without a boundary: 每週一9點
  let i = 0;
  while (i < s.length) {
    let atom = null;
    if (MAYBE.test(s[i])) {
      for (const { pattern, build, number } of RULES) {
        if (i !== lastEnd && !startsCleanly(s, i, number)) break;
        pattern.lastIndex = i;
        const m = pattern.exec(s);
        const value = m && m[0] && build(m, s);
        if (value && (value.type === 'block' || endsCleanly(s, i + m[0].length))) {
          atom = { ...value, start: i, end: i + m[0].length };
          break;
        }
      }
      if (!atom && (i === lastEnd || startsCleanly(s, i))) atom = clockAt(s, i);
    }
    if (atom) {
      atoms.push(atom);
      lastEnd = atom.type === 'block' ? -1 : atom.end;
      i = atom.end;
    } else i += 1;
  }
  return atoms;
}

// ---------------------------------------------------------------- grouping and choosing

const REMIND = '(?:(?:please\\s{1,3})?remind\\s{1,3}me(?:\\s{1,3}to(?![a-z]))?|(?:請|記得|幫我)?提醒我)';
const GAP = new RegExp(`^(?:[\\s,、.()]|(?:at|on|in|from|by|starting|beginning|around)(?![a-z])|@|的|の|在|於|從|起|開始|に|は|から|${REMIND}){0,10}$`);
const DATE_RANGE = /^\s{0,3}(?:-|~|to|until|till|through|thru|到|至)\s{0,3}$/;
/** Words that make the time part of the message: "move it to 3pm", "until friday", 延到明天. */
const NOT_MINE = /(?:^|[^a-z])(?:before|until|till|til|to|since|between|than|last|past|previous)\s{1,3}(?:the\s{1,3})?$|(?:[到至比]|上個?)$/;
/** Same, when only a day follows: "pack for friday", "Black Friday". */
const NOT_MINE_DAY = /(?:^|[^a-z])(?:for|about|of|the|black|good|cyber)\s{1,3}$/;
const LESS_LIKELY = /(?:^|[^a-z])(?:for|about|the)\s{1,3}$/;
const DEADLINE = /^\s{0,3}(?:以前|之前|前(?![往進台去面後])|內)/;
const OPENING = new RegExp(`(?:^|[\\n,。;:!?])\\s{0,3}(?:${REMIND})?\\s{0,3}(?:at\\s{1,3}|on\\s{1,3}|@|在)?$`);
const CLOSING = new RegExp(`^\\s{0,3}(?:$|[\\n,.。;!?)]|please|${REMIND})`);
const LEAD = {
  any: /(?:^|[^a-z0-9])((?:starting\s{1,3}(?:from|on|at)|starting|beginning|from|by|around|after)\s{1,3})$|([從約])$/,
  clock: /(?:^|[^a-z0-9])(at\s{1,3}|@\s{0,3})$|([在於])$/,
  date: /(?:^|[^a-z0-9])(on\s{1,3}(?:the\s{1,3})?)$|([在於])$/,
};
const TRAIL = /^(?:左右|頃|ごろ|から)?(?:に|は|の|的)?/;
const TRAIL_CLOCK = /^(?:\s{0,3}(?:sharp|taipei\s{1,3}time)(?![a-z])|以後|之後|後(?!天)|(?:開始|起)(?=\s{0,3}$)|左右|頃|ごろ|から)?(?:に|は|の|的)?/;

const isClock = (atom) => atom.type === 'clock' || atom.type === 'delay';

function group(s, atoms) {
  const groups = [];
  let open = null;
  for (const atom of atoms) {
    if (atom.type === 'block') { open = null; continue; }
    const last = open && open.atoms[open.atoms.length - 1];
    if (last && atom.start - last.end <= 30 && GAP.test(s.slice(last.end, atom.start))) open.atoms.push(atom);
    else groups.push(open = { atoms: [atom] });
  }
  // "26 dec to 28 dec": a span of days is part of the message.
  for (let g = 1; g < groups.length; g += 1) {
    const [a, b] = [groups[g - 1], groups[g]];
    const gapStart = a.atoms[a.atoms.length - 1].end;
    const days = (x) => x.atoms.some((atom) => atom.type === 'date');
    if (b.atoms[0].start - gapStart <= 12 && days(a) && days(b) && DATE_RANGE.test(s.slice(gapStart, b.atoms[0].start))) { a.drop = true; b.drop = true; }
  }
  return groups.filter((g) => !g.drop).map((g) => judge(s, g.atoms)).filter(Boolean);
}

/** Drops atoms that are too weak in their place and scores what is left. */
function judge(s, all) {
  let atoms = all;
  const start = atoms[0].start;
  const before = s.slice(Math.max(0, start - 40), start);
  if (NOT_MINE.test(before)) return null;
  const end = atoms[atoms.length - 1].end;
  if (DEADLINE.test(s.slice(end, end + 8))) {
    // 明天5點前: keep the day, leave the deadline in the text.
    if (atoms.length < 2 || !isClock(atoms[atoms.length - 1])) return null;
    atoms = atoms.slice(0, -1);
    while (atoms.length && atoms[atoms.length - 1].type === 'part') atoms = atoms.slice(0, -1);
    if (!atoms.length) return null;
  }
  const lead = leadLength(before, atoms[0]);
  const opens = OPENING.test(before) && (start <= 40 || !/^\s*$/.test(before));
  const closes = CLOSING.test(s.slice(end, end + 24));
  const strong = atoms.filter((atom) => !atom.weak);
  const clear = atoms.some(isClock) && atoms.length > 1;
  atoms = atoms.filter((atom, index) => !atom.weak || strong.length > 0 || clear || (index === 0 && lead > 0)
    || (atom.weak !== 'near' && closes) || (atom.weak === 'edge' && opens));
  if (!atoms.length) return null;

  const first = atoms[0];
  const last = atoms[atoms.length - 1];
  const dayOnly = !atoms.some((atom) => isClock(atom) || atom.type === 'part' || atom.part);
  const owned = /^\s{0,3}[的の]/.test(s.slice(last.end, last.end + 4));
  if (dayOnly && atoms.every((atom) => atom.type === 'date') && (NOT_MINE_DAY.test(before) || owned)) return null;
  const less = owned || LESS_LIKELY.test(before);
  const score = (atoms.some(isClock) ? 4 : 0) + (atoms.some((a) => a.type === 'date') ? 2 : 0) + (atoms.some((a) => a.type === 'repeat') ? 2 : 0)
    + (lead > 0 || /^(?:at|in|@)/.test(s.slice(first.start, first.start + 2)) ? 1 : 0) + (opens || closes ? 1 : 0) - (less ? 3 : 0);
  return { atoms, lead: first === all[0] ? lead : 0, score, less, start: first.start };
}

function leadLength(before, atom) {
  let total = 0;
  const kind = atom.type === 'date' ? (atom.how === 'offset' ? null : LEAD.date) : atom.type === 'clock' || atom.type === 'part' ? LEAD.clock : null;
  for (const pattern of [kind, LEAD.any]) {
    const m = pattern && pattern.exec(before.slice(0, before.length - total));
    if (m) total += (m[1] ?? m[2]).length;
  }
  return total;
}

/** Can this atom join what has been chosen so far? */
function fits(slots, atom) {
  if (slots[atom.type]) return false;
  if (atom.type === 'delay') return !slots.date && !((slots.clock || slots.part) && !isDays(atom));
  if (atom.type === 'part') return !(slots.date?.part || slots.repeat?.part) && !(slots.delay && !isDays(slots.delay));
  if (atom.type === 'clock') return !slots.delay || isDays(slots.delay);
  if (atom.type === 'date') return !slots.delay && !(atom.part && (slots.part || slots.repeat?.part)) && !(slots.repeat?.weekday !== undefined && atom.how === 'weekday');
  return !(atom.weekday !== undefined && slots.date?.how === 'weekday');
}
const isDays = (d) => Boolean(d.months || (d.minutes && d.minutes % DAY_MIN === 0));

function choose(s, groups) {
  if (!groups.length) return null;
  const ranked = [...groups].sort((a, b) => b.score - a.score || a.start - b.start);
  const slots = {};
  const used = [];
  ranked.forEach((g, rank) => {
    if (rank > 0) {
      if (g.less || (slots.date && slots.repeat && (slots.clock || slots.delay))) return;
      const trial = { ...slots };
      if (!g.atoms.every((atom) => fits(trial, atom) && (trial[atom.type] = atom))) return;
      if (g.atoms.some((a) => a.type === 'part') && slots.clock && slots.clock.how !== 'bare') return;
    }
    let previous = null;
    for (const atom of g.atoms) {
      const sameDay = atom.type === 'date' && slots.date && /^(?:weekday|week)$/.test(atom.how) !== /^(?:weekday|week)$/.test(slots.date.how);
      if (fits(slots, atom)) slots[atom.type] = atom;
      else if (sameDay) { if (/week/.test(slots.date.how)) slots.date = atom; } // "12/26 週六", "fri 26 dec"
      else { previous = null; continue; }
      const start = previous ? connectorStart(s, previous.end, atom.start) : atom.start - (atom === g.atoms[0] ? g.lead : 0);
      const span = { start, end: atom.end, cutFrom: previous ? previous.end : start, kind: atom.type === 'repeat' ? 'repeat' : 'time' };
      used.push(span);
      previous = span;
    }
    if (previous) {
      const rest = s.slice(previous.end, previous.end + 20);
      previous.end += (g.atoms.some((a) => a.type === 'clock') ? TRAIL_CLOCK : TRAIL).exec(rest)[0].length;
    }
  });
  used.sort((a, b) => a.start - b.start);
  return { slots, used };
}

/** Where the connector words in a gap begin: "tomorrow, at 9" -> the "at". */
function connectorStart(s, from, to) {
  let start = from;
  while (start < to && /[\s,、.()]/.test(s[start])) start += 1;
  return start;
}

// ---------------------------------------------------------------- resolving to an instant

const hhmm = (minutes) => `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** Clock and part of the day -> the possible minutes after midnight, best first. 1440 and more is after the day's end. */
function clockOptions(clock, part) {
  if (!clock) return { list: [part ? PARTS[part] ?? DEFAULT_TIME : DEFAULT_TIME], given: false };
  const { minutes, how } = clock;
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const at = (h) => ({ list: [h * 60 + minute], given: true });
  const night = part === 'evening' || part === 'midnight';
  if (how === 'exact' || hour > 12) return at(night && hour < 5 ? hour + 24 : hour);
  if (part) {
    if (part === 'morning') return at(hour);
    if (part === 'dawn') return at(hour % 12);
    if (part === 'noon') return at(hour < 5 ? hour + 12 : hour);
    if (night) return at(hour === 12 ? 24 : hour < (part === 'midnight' ? 7 : 5) ? hour + 24 : hour + 12);
    return at(hour === 12 ? 12 : hour + 12);
  }
  if (hour === 12) return at(12);
  if (how === 'written') return hour < 5 ? { ...at(hour + 12), guessed: true } : at(hour);
  const list = [minutes, minutes + 720].filter((m) => m >= WINDOW_START && m < WINDOW_END);
  return { list, given: true, guessed: true };
}

function resolve({ date, clock, part, delay: wait, repeat: every }, now, quote) {
  const notes = [];
  const today = toWall(now);
  const on = (day, minutes) => fromWall({ year: day.year, month: day.month, day: day.day, minute: minutes });
  const shift = (days) => ({ year: today.year, month: today.month, day: today.day + days });
  const partName = part?.part ?? date?.part ?? every?.part;
  const options = clockOptions(clock, partName);
  const ahead = (day) => options.list.map((minutes) => on(day, minutes)).find((at) => at > now) ?? null;
  const upToMinute = (ms) => new Date(Math.ceil(ms / MINUTE) * MINUTE);
  const passed = (day) => ({ failed: `${formatTime(on(day, options.list[0]))} ${dayWord(on(day, 0), now)} has already passed` });

  let at = null;
  if (wait) {
    if (wait.instant) at = wait.instant > now ? wait.instant : null;
    else if (wait.months || (isDays(wait) && (clock || partName))) {
      let day = shift(wait.months ? 0 : wait.minutes / DAY_MIN);
      if (wait.months) {
        const lastDay = toWall(fromWall({ year: today.year, month: today.month + wait.months + 1, day: 0 })).day;
        day = { year: today.year, month: today.month + wait.months, day: Math.min(today.day, lastDay) };
      }
      at = clock || partName ? ahead(day) : on(day, today.hour * 60 + today.minute);
    } else at = upToMinute(now.getTime() + wait.minutes * MINUTE);
    if (at && isDays(wait) && !clock && !partName) notes.push(`No time given, so ${formatTime(at)}, the same time as now`);
    if (!at) return { failed: 'That time has already passed' };
  } else if (date) {
    const found = onDate(date);
    if (!found || found.failed) return found;
    at = found;
    if (every?.weekday !== undefined) {
      const away = (every.weekday - toWall(at).weekday + 7) % 7;
      at = new Date(at.getTime() + away * DAY);
    }
  } else if (every?.weekday !== undefined) at = onDate({ how: 'weekday', weekday: every.weekday });
  else if (every && every.minutes < DAY_MIN && !clock && !partName) at = upToMinute(now.getTime() + every.minutes * MINUTE);
  else {
    // Only a time of day. After-midnight times (今晚 is a date, 半夜3點 is not) may belong to the night before.
    const late = options.list[0] >= DAY_MIN;
    at = (late && ahead(shift(-1))) || ahead(shift(0)) || ahead(shift(1));
    if (options.given && !options.guessed && !late && at > on(shift(1), 0)) notes.push(`${formatTime(at)} has already passed today, so ${every ? 'it starts ' : ''}tomorrow`);
  }
  if (!at) return null;

  if (!options.given && !(wait && !partName) && !(every && every.minutes < DAY_MIN && !date && !partName)) {
    const start = every ? `it starts ${dayWord(at, now)} at ` : '';
    notes.unshift(`No time given, so ${start}${formatTime(at)}`);
  }
  if (options.guessed) notes.unshift(`Read "${quote(clock)}" as ${formatTime(at)}`);
  if (clock?.range) notes.push(`Uses the start of "${quote(clock)}"`);
  if (date?.vague) notes.push(`"${quote(date)}" means ${formatDay(at, now)}`);
  if (date && options.list[0] >= DAY_MIN) notes.push(`That is ${formatTime(at)} on ${formatDay(at, new Date(0))}`);
  if (date?.how === 'offset' && date.days === 1 && today.hour < 4) notes.push(`It is past midnight, so tomorrow is ${formatDay(at, new Date(at.getTime() - 9 * DAY))}`);
  return { at, notes };

  function onDate(d) {
    if (d.how === 'offset') {
      const day = shift(d.days);
      // Past midnight, "tonight at 1" is the 1 o'clock that is about to come.
      if (d.days === 0 && options.list[0] >= DAY_MIN && ahead(shift(-1))) return ahead(shift(-1));
      return ahead(day) ?? (options.given || (partName && partName !== 'evening') ? passed(day) : laterToday(day) ?? passed(day));
    }
    if (d.how === 'weekday') {
      const away = (d.weekday - today.weekday + 7) % 7;
      const first = ahead(shift(away));
      if (first) return first;
      if (options.given) notes.push(`${hhmm(options.list[options.list.length - 1])} has already passed today, so next week`);
      return ahead(shift(away + 7));
    }
    if (d.how === 'week') {
      const monday = -((today.weekday + 6) % 7);
      const day = shift(monday + 7 * d.weeks + ((d.weekday + 6) % 7));
      return ahead(day) ?? (options.given || on(day, DAY_MIN) <= now ? passed(day) : laterToday(day) ?? passed(day));
    }
    if (d.how === 'dom') {
      for (let step = d.months; step < d.months + 13; step += 1) {
        const day = { year: today.year, month: today.month + step, day: d.day };
        const found = toWall(on(day, 0)).day === d.day && ahead(day);
        if (found) return found;
        if (d.months) return null;
      }
      return null;
    }
    if (d.how === 'ymd') return ahead(d) ?? passed(d);
    const isToday = d.month === today.month && d.day === today.day;
    for (let step = d.inYear ?? 0; step < 9; step += 1) {
      const day = { year: today.year + step, month: d.month, day: d.day };
      if (toWall(on(day, 0)).day !== d.day) continue; // 29 Feb waits for a leap year
      const found = ahead(day) ?? (isToday && !step && !options.given ? laterToday(day) : null);
      if (found) {
        if (step && d.inYear === undefined && d.month !== 2) notes.push(`${formatDay(on({ ...day, year: 2000 }, 0), new Date(0)).replace(/ 2000$/, '')} has passed this year, so ${day.year}`);
        return found;
      }
      if (isToday || d.inYear !== undefined) return passed(day);
    }
    return null;
  }

  /** "today" without a time, once 08:00 is gone: 20:00, then 22:00, then give up. */
  function laterToday(day) {
    return [20, 22].map((hour) => on(day, hour * 60)).find((moment) => moment > now) ?? null;
  }
}

const dayWord = (value, now) => formatDay(value, now).replace(/^(Today|Tomorrow|Yesterday)$/, (word) => word.toLowerCase());

// ---------------------------------------------------------------- the message

const CLOSERS = { '(': ')', '（': '）', '[': ']', '【': '】', '「': '」', '"': '"' };
const REMIND_START = /^(?:(?:please\s{1,3})?remind\s{1,3}me(?![a-z])(?:\s{1,3}(?:to|that|about|of)(?![a-z]))?|(?:請|请|記得|记得|幫我|帮我)?提醒我)[\s,，:：]{0,5}/i;
const REMIND_END = /[\s,，、]{0,5}(?:(?:please\s{1,3})?remind\s{1,3}me(?:\s{1,3}please)?|(?:請|请|記得|记得|幫我|帮我)?提醒我)$/i;

/** Joins the text on both sides of a removed phrase. */
function join(left, right, asIs) {
  const spaced = /\s$/.test(left) || /^\s/.test(right);
  let a = left.trimEnd();
  let b = right.trimStart();
  if (asIs) return left + right;
  if (a && b && CLOSERS[a[a.length - 1]] === b[0]) { a = a.slice(0, -1).trimEnd(); b = b.slice(1).trimStart(); }
  b = b.replace(REMIND_START, '');
  if (!a) return b.replace(/^[\s,，、;；:：。.!！\-–—]{1,5}/, '').replace(/^(?:to|and|then)\s{1,3}/i, '');
  if (!b) return a.replace(/[\s,，、;；:：\-–—@]{1,5}$/, '');
  if (/^[,，、;；.。!！?？:：)）]/.test(b)) return (/[,，、;；:：]$/.test(a) ? a.slice(0, -1) : a) + b;
  if (/\n\s{0,5}$/.test(left.slice(-6)) || /^\s{0,5}\n/.test(right.slice(0, 6))) return `${a}\n${b}`;
  return a + (spaced || (/[a-z0-9]$/i.test(a) && /^[a-z0-9]/i.test(b)) ? ' ' : '') + b;
}

function tidy(text, cuts) {
  let out = null;
  let from = 0;
  for (const cut of cuts) {
    const piece = text.slice(from, cut.start);
    out = out === null ? piece : join(out, piece);
    from = cut.end;
  }
  const rest = text.slice(from);
  out = (out === null ? rest : join(out, rest)).trim();
  out = out.replace(REMIND_START, '');
  const tail = out.slice(-40);
  out = out.slice(0, out.length - tail.length) + tail.replace(REMIND_END, '');
  if (cuts.length) {
    const end = out.slice(-12);
    out = out.slice(0, out.length - end.length) + end.replace(/(?:(?:^|\s{1,3})(?:at|by|from|every|and|@)|[每在從从])$/i, '').replace(/[\s,，、]{1,5}$/, '');
    if (/^(?:at|on|in|by|to|from|every|and|for|the|@|每|在|的|[\s,，、.。;；:：\-–—]{1,5})$/i.test(out)) return '';
  }
  return out.trim();
}

/** Turns spans into cuts, taking the connectors between neighbouring spans along. */
function toCuts(used) {
  const cuts = [];
  for (const span of used) {
    const last = cuts[cuts.length - 1];
    if (last && span.cutFrom <= last.end) last.end = Math.max(last.end, span.end);
    else cuts.push({ start: span.start, end: span.end });
  }
  return cuts;
}

// ---------------------------------------------------------------- entry point

/**
 * @param {string} text one typed line
 * @param {Date} [now]
 * @returns {{message: string, at: Date|null, repeatMinutes: number|null,
 *   matched: {start: number, end: number, kind: 'time'|'repeat', text: string}[], assumed: string|null}}
 */
export function parseQuickAdd(text, now = new Date()) {
  const line = String(text ?? '');
  const moment = parseStamp(now) ?? new Date();
  const plain = (assumed = null) => ({ message: tidy(line, []), at: null, repeatMinutes: null, matched: [], assumed });

  const s = normalise(line);
  const atoms = scan(s);
  const picked = choose(s, group(s, atoms));
  if (!picked) return plain();

  const quote = (atom) => line.slice(atom.start, atom.end);
  const result = resolve(picked.slots, moment, quote);
  if (!result?.at || Number.isNaN(result.at.getTime()) || result.at <= moment) return plain(result?.failed ?? null);

  const { notes } = result;
  const every = picked.slots.repeat;
  const blocked = !every && atoms.find((atom) => atom.type === 'block' && atom.repeat);
  if (blocked) notes.push(`"${quote(blocked).trim()}" cannot repeat, so this is sent once`);
  return {
    message: tidy(line, toCuts(picked.used)),
    at: result.at,
    repeatMinutes: every ? every.minutes : null,
    matched: picked.used.map(({ start, end, kind }) => ({ start, end, kind, text: line.slice(start, end) })),
    assumed: notes.length ? notes.join('. ') : null,
  };
}
