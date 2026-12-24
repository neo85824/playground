/** Checks on what a client sends, before any of it is stored. */
const db = require('./db');

/** Text with something in it besides spaces. */
const isText = (value) => typeof value === 'string' && value.trim() !== '';
const absent = (value) => value === undefined || value === null;

/** Whether `id` (a number, or the same as text) names a row of this table. */
const exists = (table, id) => ['number', 'string'].includes(typeof id)
  && Boolean(db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id));

/** A reference that may be left empty: no value at all, or an existing row. */
const isOptionalRef = (table, id) => !id || exists(table, id);

/** A small count from a query string, `fallback` when it is left out, null when it is not one. */
function queryCount(value, fallback) {
  if (value === undefined) return fallback;
  return typeof value === 'string' && /^\d+$/.test(value) && Number(value) <= 1000 ? Number(value) : null;
}

/** A calendar date as it is stored. Years past 9999 are written with a sign and six digits. */
function isDate(value) {
  if (typeof value !== 'string' || !/^(\d{4}|[+-]\d{6})-\d\d-\d\d$/.test(value)) return false;
  const ms = Date.parse(value);
  return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(value); // 30 February does not read back
}

// Every schedule field may also be empty: undoing a review puts back exactly what was there.
const SCHEDULE = {
  ease_factor: [(v) => Number.isFinite(v) && v > 0, 'ease_factor must be a number above 0'],
  interval_days: [(v) => Number.isInteger(v) && v >= 0, 'interval_days must be a whole number, 0 or more'],
  repetitions: [(v) => Number.isInteger(v) && v >= 0, 'repetitions must be a whole number, 0 or more'],
  due_date: [isDate, 'due_date must be a date, such as 2027-01-31'],
  position: [Number.isInteger, 'position must be a whole number'],
};

/** A sentence about the first schedule field that cannot be stored, or null. */
function scheduleError(body) {
  for (const [name, [fits, message]] of Object.entries(SCHEDULE)) {
    if (!absent(body[name]) && !fits(body[name])) return message;
  }
  return null;
}

module.exports = { isText, absent, exists, isOptionalRef, queryCount, scheduleError };
