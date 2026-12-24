import test from 'node:test';
import assert from 'node:assert/strict';
import { splitPending, countdown, studyCount, dayHeights } from '../js/next.js';
import { formatClock } from '../js/time.js';

const NOW = new Date('2026-12-24T10:20:00Z');
const later = (minutes) => new Date(NOW.getTime() + minutes * 60000).toISOString();

test('failed reminders are set apart and both lists follow the send time', () => {
  const { failed, upcoming } = splitPending([
    { id: 1, next_fire_at: later(60) },
    { id: 2, next_fire_at: later(-60), last_error: 'no' },
    { id: 3, next_fire_at: later(10) },
  ]);
  assert.deepEqual(failed.map((r) => r.id), [2]);
  assert.deepEqual(upcoming.map((r) => r.id), [3, 1]);
});

test('time left, in the largest units that say enough', () => {
  assert.deepEqual(countdown(later(-5), NOW), [['now', '']]);
  assert.deepEqual(countdown(later(40), NOW), [[40, 'min']]);
  assert.deepEqual(countdown(later(120), NOW), [[2, 'h']]);
  assert.deepEqual(countdown(later(1439), NOW), [[23, 'h'], [59, 'min']]);
  assert.deepEqual(countdown(later(1440), NOW), [[1, 'day']]);
  assert.deepEqual(countdown(later(4000), NOW), [[3, 'days']]);
});

test('"Study now" counts what the queue will give', () => {
  assert.equal(studyCount({ due: 14, new: 6 }), 20);
  assert.equal(studyCount({ due: 100, new: 6 }), 20);
  assert.equal(studyCount({ due: 2, new: 100 }), 12);
  assert.equal(studyCount({ due: 0, new: 0 }), 0);
});

test('day bars: a day without study is a sliver, the busiest is full', () => {
  assert.deepEqual(dayHeights([{ count: 0 }, { count: 5 }, { count: 10 }, { count: 1 }]), [1, 50, 100, 10]);
  assert.deepEqual(dayHeights([{ count: 0 }]), [1]);
});

test('the clock is Taipei time', () => {
  assert.equal(formatClock(NOW), 'Thu 18:20');
});
