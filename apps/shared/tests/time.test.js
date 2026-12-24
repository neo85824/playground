import test from 'node:test';
import assert from 'node:assert/strict';
import * as t from '../js/time.js';

const now = new Date('2026-12-23T02:00:00Z'); // Wednesday 10:00 in Taipei

test('reads both stored timestamp formats as UTC', () => {
  assert.equal(t.parseStamp('2026-12-22 03:10:00').toISOString(), '2026-12-22T03:10:00.000Z');
  assert.equal(t.parseStamp('2026-12-22T03:10:00Z').toISOString(), '2026-12-22T03:10:00.000Z');
  assert.equal(t.parseStamp('2026-12-22T03:10').toISOString(), '2026-12-22T03:10:00.000Z');
  assert.equal(t.parseStamp('2026-12-22T11:10:00+08:00').toISOString(), '2026-12-22T03:10:00.000Z');
  for (const bad of [null, '', 'soon', '2026-99-99 10:00:00']) assert.equal(t.parseStamp(bad), null);
});

test('input values round-trip in Taipei time, including the hour after midnight', () => {
  const justAfterMidnight = new Date('2026-12-22T16:05:00Z');
  assert.equal(t.toInputValue(justAfterMidnight), '2026-12-23T00:05');
  assert.equal(t.fromInputValue('2026-12-23T00:05').getTime(), justAfterMidnight.getTime());
  for (const bad of ['', null, '2026-12-23', '2026-02-31T10:00']) assert.equal(t.fromInputValue(bad), null);
});

test('days are Taipei days', () => {
  assert.equal(t.formatDay('2026-12-23T15:59:00Z', now), 'Today');     // 23:59
  assert.equal(t.formatDay('2026-12-23T16:00:00Z', now), 'Tomorrow');  // 00:00
  assert.equal(t.formatDay('2026-12-22T15:59:00Z', now), 'Yesterday');
  assert.equal(t.formatDay('2026-12-25T16:00:00Z', now), 'Saturday 26 Dec');
  assert.equal(t.formatDay('2026-12-10T04:00:00Z', now), 'Thu 10 Dec');
  assert.equal(t.formatDay('2027-01-05T04:00:00Z', now), '5 Jan 2027');
  assert.equal(t.formatDayTime('2026-12-23T16:05:00Z', now), 'Tomorrow, 00:05');
});

test('relative times', () => {
  const at = (ms) => t.relative(new Date(now.getTime() + ms), now);
  assert.equal(at(10 * t.MINUTE), 'in 10 min');
  assert.equal(at(20 * 1000), 'in under a minute');
  assert.equal(at(200 * t.MINUTE), 'in 3 h 20 min');
  assert.equal(at(3 * t.HOUR), 'in 3 h');
  assert.equal(at(49 * t.HOUR), 'in 2 days');
  assert.equal(at(-5 * t.MINUTE), '5 min ago');
  assert.equal(at(-10 * 1000), 'just now');
});

test('repeat rules in words', () => {
  const at = '2026-12-28T00:30:00Z'; // Monday 08:30
  const cases = { 0: 'Once', 1: 'Every minute', 15: 'Every 15 min', 60: 'Every hour', 90: 'Every 1 h 30 min', 120: 'Every 2 hours',
    601: 'Every 601 min', 1440: 'Every day at 08:30', 4320: 'Every 3 days at 08:30', 10080: 'Every Monday at 08:30', 20160: 'Every 2 weeks on Monday at 08:30' };
  for (const [minutes, text] of Object.entries(cases)) assert.equal(t.describeRepeat(Number(minutes), at), text);
  assert.equal(t.describeRepeat(1440), 'Every day');
  assert.equal(t.describeRepeat(null, at), 'Once');
});

test('quick times are in the future, ordered, and fit the hour', () => {
  for (let h = 0; h < 24 * 7; h++) {
    const n = new Date(now.getTime() + h * t.HOUR + 37 * 1000);
    const list = t.quickTimes(n);
    list.forEach((q) => assert.ok(q.at > n, `${q.id} at hour ${h}`));
    assert.equal(new Set(list.map((q) => q.label)).size, list.length);
  }
  const byId = Object.fromEntries(t.quickTimes(now).map((q) => [q.id, t.formatDayTime(q.at, now)]));
  assert.equal(byId['10m'], 'Today, 10:10');
  assert.equal(byId.tonight, 'Today, 20:00');
  assert.equal(byId.tomorrow, 'Tomorrow, 08:00');
  assert.equal(byId.monday, 'Monday 28 Dec, 08:00');
});

test('describeRepeat: odd lengths over a day are not rounded to a day, and unusable values repeat nothing', () => {
  assert.equal(t.describeRepeat(1450), 'Every 1450 min');
  assert.equal(t.describeRepeat(2000), 'Every 2000 min');
  // The scheduler sends these once, so they are not a repeat.
  for (const minutes of [0.5, -5, 'abc', 525601]) assert.equal(t.describeRepeat(minutes), 'Once', String(minutes));
});
