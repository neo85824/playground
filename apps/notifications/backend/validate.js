/** Checks what a client sends for a reminder, before any of it is stored. */
const MESSAGE_MAX = 8000;
const TITLE_MAX = 256;
const REPEAT_MAX = 525600; // one year in minutes

const TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?(Z|[+-]\d{2}:?\d{2})?)?$/i;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z$/;

/** Milliseconds since 1970 for a date and time, or null. A time without a zone is UTC, never the server's own zone. */
function parseTime(value) {
  const m = typeof value === 'string' && TIME.exec(value.trim());
  if (!m) return null;
  const [, year, month, day, hour = '0', minute = '0', second = '0', zone = 'Z'] = m;
  const utc = Date.UTC(+year, month - 1, +day, +hour, +minute) + Math.floor(Number(second) * 1000);
  const back = new Date(utc);
  // Date.UTC rolls 30 February over into March: only a time that reads back unchanged exists.
  const exists = back.getUTCFullYear() === +year && back.getUTCMonth() === month - 1 && back.getUTCDate() === +day
    && back.getUTCHours() === +hour && back.getUTCMinutes() === +minute && Number(second) < 60;
  if (!exists) return null;
  if (zone.toUpperCase() === 'Z') return utc;
  const digits = zone.slice(1).replace(':', '');
  const offset = (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2))) * 60000;
  return zone[0] === '+' ? utc - offset : utc + offset;
}

/**
 * Whether a time sent by a client is the one already stored. The edit form works in whole minutes, so the
 * stored time without its seconds is the same time too.
 */
function sameTime(sent, stored) {
  const [a, b] = [parseTime(sent), parseTime(stored)];
  return a !== null && b !== null && (a === b || a === b - (b % 60000));
}

const absent = (value) => value === null || value === '' || value === undefined;
/** A whole number, also when it arrives as text. NaN for anything else. */
const whole = (value) => {
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  return Number.isInteger(value) ? value : NaN;
};

const FIELDS = {
  message(value) {
    if (absent(value)) return { error: 'message required' };
    if (typeof value !== 'string') return { error: 'message must be text' };
    if (!value.trim()) return { error: 'message cannot be blank' };
    if (value.length > MESSAGE_MAX) return { error: `message must be at most ${MESSAGE_MAX} characters` };
    return { value };
  },
  scheduled_at(value) {
    if (absent(value)) return { error: 'scheduled_at required' };
    const ms = parseTime(value);
    if (ms === null) return { error: 'scheduled_at must be a date and time, such as 2027-01-15T09:30:00Z' };
    // Stored as sent when it already is UTC; otherwise rewritten so the scheduler and every screen read it alike.
    return { value: ISO_UTC.test(value) ? value : new Date(ms).toISOString() };
  },
  title(value) {
    if (absent(value)) return { value: null };
    if (typeof value !== 'string') return { error: 'title must be text' };
    if (value.length > TITLE_MAX) return { error: `title must be at most ${TITLE_MAX} characters` };
    return { value };
  },
  repeat_interval_min(value) {
    if (absent(value) || value === 0 || value === '0') return { value: null };
    const minutes = whole(value);
    if (!(minutes >= 1 && minutes <= REPEAT_MAX)) return { error: `repeat must be a whole number of minutes from 1 to ${REPEAT_MAX}` };
    return { value: minutes };
  },
  priority(value) {
    if (value === null || value === undefined) return { value: 0 };
    const priority = whole(value);
    if (![0, 1, 2].includes(priority)) return { error: 'priority must be 0, 1 or 2' };
    return { value: priority };
  },
};

/**
 * { values } with every field as it should be stored, or { error } with a sentence for the user.
 * With partial (an edit), only the fields that were sent are checked and returned.
 */
function parseReminder(body, { partial = false } = {}) {
  const values = {};
  for (const [name, check] of Object.entries(FIELDS)) {
    if (partial && body?.[name] === undefined) continue;
    const { value, error } = check(body?.[name]);
    if (error) return { error };
    values[name] = value;
  }
  return { values };
}

module.exports = { parseReminder, parseTime, sameTime };
