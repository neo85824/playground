/** How the list says when. */
import { dayDistance, formatTime, parseStamp, toWall } from '@shared/js/time.js';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Mon 28 Dec", with the year when it is another one. */
export function shortDay(value, now = new Date()) {
  const w = toWall(value);
  return `${WEEKDAYS[w.weekday]} ${w.day} ${MONTHS[w.month - 1]}${w.year === toWall(now).year ? '' : ` ${w.year}`}`;
}

/** { day, time, near }: near days (today, tomorrow) are named by the group they are listed under. */
export function whenParts(value, now = new Date()) {
  const date = parseStamp(value);
  if (!date) return { day: 'Unknown time', time: '', near: false };
  const away = dayDistance(date, now);
  const near = away === 0 || away === 1;
  return { day: near ? ['Today', 'Tomorrow'][away] : shortDay(date, now), time: formatTime(date), near };
}

/** "today, 09:30" or "Tue 22 Dec, 09:30" */
export function dayAndTime(value, now = new Date()) {
  const date = parseStamp(value);
  if (!date) return '—';
  const away = dayDistance(date, now);
  const day = { 0: 'today', 1: 'tomorrow', [-1]: 'yesterday' }[away] ?? shortDay(date, now);
  return `${day}, ${formatTime(date)}`;
}
