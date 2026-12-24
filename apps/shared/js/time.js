/**
 * Time handling shared by the portal and the notifications app. No dependencies, works in browsers and Node.
 *
 * Every reminder is planned in Taipei time, whatever the device's own timezone is. Taiwan has no daylight
 * saving, so wall-clock conversion is a fixed offset; that also avoids the `hour12: false` trap where
 * Chromium formats the hour after midnight as "24:05", which a datetime input rejects.
 */
export const TIME_ZONE = 'Asia/Taipei';
export const ZONE_LABEL = 'Taipei';
const OFFSET_MS = 8 * 60 * 60 * 1000;
export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');

/** Reads stored timestamps: ISO strings, and SQLite's "YYYY-MM-DD HH:MM:SS", which is UTC. Returns Date or null. */
export function parseStamp(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (!value) return null;
  const text = String(value).trim();
  const naive = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/.exec(text);
  const date = new Date(naive ? `${naive[1]}T${naive[2]}Z` : text);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Taipei wall-clock parts of an instant. month is 1-12, weekday 0-6 (Sunday first). */
export function toWall(value) {
  const t = new Date(parseStamp(value).getTime() + OFFSET_MS);
  return {
    year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate(),
    hour: t.getUTCHours(), minute: t.getUTCMinutes(), weekday: t.getUTCDay(),
  };
}

/** Instant for a Taipei wall-clock time. Out-of-range parts roll over (day 32 is the 1st of next month). */
export function fromWall({ year, month, day, hour = 0, minute = 0 }) {
  return new Date(Date.UTC(year, month - 1, day, hour, minute) - OFFSET_MS);
}

/** Taipei midnight that starts the day containing `value`, moved by `addDays`. */
export function startOfDay(value, addDays = 0) {
  const w = toWall(value);
  return fromWall({ year: w.year, month: w.month, day: w.day + addDays });
}

/** Whole Taipei calendar days from `now` to `value`: 0 today, 1 tomorrow, -1 yesterday. */
export function dayDistance(value, now = new Date()) {
  return Math.round((startOfDay(value) - startOfDay(now)) / DAY);
}

/** Value for <input type="datetime-local">, in Taipei time. */
export function toInputValue(value) {
  const date = parseStamp(value);
  if (!date) return '';
  const w = toWall(date);
  return `${w.year}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}`;
}

/** Reads a datetime-local value as Taipei time. Returns Date, or null when it is empty or impossible. */
export function fromInputValue(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(text || '');
  if (!m) return null;
  const [, year, month, day, hour, minute] = m.map(Number);
  const date = fromWall({ year, month, day, hour, minute });
  const back = toWall(date);
  return back.day === day && back.month === month && back.hour === hour ? date : null;
}

/** "08:05" */
export function formatTime(value) {
  const date = parseStamp(value);
  if (!date) return '';
  const w = toWall(date);
  return `${pad(w.hour)}:${pad(w.minute)}`;
}

/** "Thu 18:20", for the clock at the top of every page. */
export function formatClock(value) {
  const w = toWall(value);
  return `${WEEKDAYS[w.weekday].slice(0, 3)} ${pad(w.hour)}:${pad(w.minute)}`;
}

/** "Today", "Tomorrow", "Yesterday", "Friday 26 Dec", "2 Jan 2028" */
export function formatDay(value, now = new Date()) {
  const date = parseStamp(value);
  if (!date) return '';
  const away = dayDistance(date, now);
  if (away === 0) return 'Today';
  if (away === 1) return 'Tomorrow';
  if (away === -1) return 'Yesterday';
  const w = toWall(date);
  const text = `${w.day} ${MONTHS[w.month - 1]}`;
  if (away > 1 && away < 7) return `${WEEKDAYS[w.weekday]} ${text}`;
  return w.year === toWall(now).year ? `${WEEKDAYS[w.weekday].slice(0, 3)} ${text}` : `${text} ${w.year}`;
}

export const formatDayTime = (value, now = new Date()) => (parseStamp(value) ? `${formatDay(value, now)}, ${formatTime(value)}` : '');

/** "in 12 min", "in 3 h 20 min", "in 2 days", "now", "5 min ago". Minutes round so a fresh "in 10 min" reads 10, not 9. */
export function relative(value, now = new Date()) {
  const date = parseStamp(value);
  if (!date) return '';
  const diff = date - now;
  const span = duration(Math.abs(diff));
  if (span === null) return diff >= 0 ? 'in under a minute' : 'just now';
  return diff >= 0 ? `in ${span}` : `${span} ago`;
}

function duration(ms) {
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 1) return null;
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m && h < 10 ? `${h} h ${m} min` : `${h} h`;
  }
  const days = Math.round(minutes / 1440);
  return days === 1 ? '1 day' : `${days} days`;
}

/** Repeat rule in words. Whole days also say at what time: "Every day at 08:00", "Every Monday at 09:30". */
export function describeRepeat(minutes, at) {
  const every = Number(minutes);
  // The scheduler sends anything else once.
  if (!Number.isInteger(every) || every < 1 || every > 525600) return 'Once';
  const date = parseStamp(at);
  const clock = date ? ` at ${formatTime(date)}` : '';
  if (every % 10080 === 0) {
    const weeks = every / 10080;
    const name = date ? WEEKDAYS[toWall(date).weekday] : 'week';
    return weeks === 1 ? `Every ${name}${clock}` : `Every ${weeks} weeks${date ? ` on ${name}` : ''}${clock}`;
  }
  if (every % 1440 === 0) return every === 1440 ? `Every day${clock}` : `Every ${every / 1440} days${clock}`;
  if (every % 60 === 0) return every === 60 ? 'Every hour' : `Every ${every / 60} hours`;
  if (every < 60) return every === 1 ? 'Every minute' : `Every ${every} min`;
  if (every > 1440) return `Every ${every} min`; // duration() would round this to whole days
  return `Every ${duration(every * MINUTE) ?? `${every} min`}`.replace(/^(Every \d+ h)$/, `Every ${every} min`);
}

/** One-tap times for a new reminder. Only offers what still makes sense at this hour. */
export function quickTimes(now = new Date()) {
  const w = toWall(now);
  const at = (addDays, hour, minute = 0) => fromWall({ year: w.year, month: w.month, day: w.day + addDays, hour, minute });
  const soon = (minutes) => new Date(Math.ceil((now.getTime() + minutes * MINUTE) / MINUTE) * MINUTE);
  const list = [
    { id: '10m', label: 'In 10 min', at: soon(10) },
    { id: '30m', label: 'In 30 min', at: soon(30) },
    { id: '1h', label: 'In 1 hour', at: soon(60) },
    { id: '3h', label: 'In 3 hours', at: soon(180) },
  ];
  if (w.hour < 19) list.push({ id: 'tonight', label: 'Tonight', at: at(0, 20) });
  // Just after midnight, "tomorrow morning" usually means the morning that is about to come.
  if (w.hour < 5) list.push({ id: 'morning', label: 'This morning', at: at(0, 8) });
  list.push({ id: 'tomorrow', label: 'Tomorrow', at: at(1, 8) });
  const toMonday = ((8 - w.weekday) % 7) || 7;
  if (toMonday > 1) list.push({ id: 'monday', label: 'Monday', at: at(toMonday, 8) });
  return list;
}

/** True when the device clock is not on Taipei time, so the UI should say which zone it shows. */
export function deviceIsElsewhere(now = new Date()) {
  return -now.getTimezoneOffset() * MINUTE !== OFFSET_MS;
}

/** The same instant on the device's own clock: "Tue 17:00". Used only when deviceIsElsewhere(). */
export function formatOnDevice(value) {
  const date = parseStamp(value);
  if (!date) return '';
  return `${WEEKDAYS[date.getDay()].slice(0, 3)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
