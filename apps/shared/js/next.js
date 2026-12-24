/** What comes next, for the large readout on the portal and the reminders screen. */
import { MINUTE, parseStamp } from './time.js';

const fireTime = (reminder) => parseStamp(reminder.next_fire_at)?.getTime() ?? Infinity;

/**
 * Pending reminders in the order they will be sent, apart from those whose last send failed: those come
 * first on screen, with the reason.
 */
export function splitPending(reminders) {
  const sorted = [...reminders].sort((a, b) => fireTime(a) - fireTime(b) || a.id - b.id);
  return { failed: sorted.filter((r) => r.last_error), upcoming: sorted.filter((r) => !r.last_error) };
}

/** The time left as [number, unit] pairs: [[40, 'min']], [[3, 'h'], [20, 'min']], [[2, 'days']], [['now', '']]. */
export function countdown(at, now = new Date()) {
  const minutes = Math.round((parseStamp(at) - now) / MINUTE);
  if (minutes < 1) return [['now', '']];
  if (minutes < 60) return [[minutes, 'min']];
  if (minutes < 24 * 60) {
    const hours = Math.floor(minutes / 60);
    return minutes % 60 ? [[hours, 'h'], [minutes % 60, 'min']] : [[hours, 'h']];
  }
  const days = Math.round(minutes / 1440);
  return [[days, days === 1 ? 'day' : 'days']];
}

export const PRIORITY_WORDS = { 1: 'High', 2: 'Emergency' };

/** How many cards "Study now" will bring: the queue takes up to 20, reviews first, with at most 10 new ones. */
export function studyCount({ due = 0, new: fresh = 0 }, limit = 20, newLimit = 10) {
  const reviews = Math.min(due, limit);
  return reviews + Math.min(fresh, newLimit, limit - reviews);
}

/** Heights in percent for the fourteen-day bars, oldest first. */
export function dayHeights(days) {
  const most = Math.max(1, ...days.map((day) => day.count));
  return days.map((day) => (day.count ? Math.max(8, Math.round((day.count / most) * 100)) : 1));
}
