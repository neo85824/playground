import { TIME_ZONE, parseStamp } from '@shared/js/time.js';

/** "Jan 15, 09:30 PM", in Taipei time. */
export function formatDate(value) {
  const d = parseStamp(value);
  if (!d) return '-';
  return d.toLocaleString('en-US', {
    timeZone: TIME_ZONE,
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}
