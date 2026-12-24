import { parseStamp, TIME_ZONE } from '@shared/js/time.js';

/** "Jan 15, 09:30", always in Taipei time, the zone reminders are planned in. */
export function formatDate(str) {
  const date = parseStamp(str);
  if (!date) return '—';
  return date.toLocaleString('en-US', {
    timeZone: TIME_ZONE, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
}
