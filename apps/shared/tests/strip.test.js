import test from 'node:test';
import assert from 'node:assert/strict';
import { placeLabels, stripModel, SPAN_HOURS } from '../js/strip.js';

const NOW = new Date('2026-12-24T10:20:00Z'); // 18:20 in Taipei
const at = (hhmm, day = '24') => new Date(`2026-12-${day}T${hhmm}:00+08:00`).toISOString();

test('a mark for each reminder, the next one apart, and later turns of repeating ones', () => {
  const model = stripModel([
    { next_fire_at: at('21:30') },
    { next_fire_at: at('19:00'), repeat_interval_min: 120 },
    { next_fire_at: at('08:00', '25') },
    { next_fire_at: at('20:00', '26') },
  ], NOW);
  assert.deepEqual(model.labels.map((l) => [l.text, l.next]), [['19:00', true], ['21:30', false], ['08:00', false]]);
  assert.equal(model.bars.filter((b) => b.kind === 'next').length, 1);
  assert.equal(model.bars.filter((b) => b.kind === 'one').length, 2);
  assert.equal(model.bars.filter((b) => b.kind === 'turn').length, 7);
  for (const bar of model.bars) assert.ok(bar.x >= 0 && bar.x < 1);
  assert.equal(model.nowX, 20 / 60 / SPAN_HOURS);
  assert.deepEqual(model.axis.filter((t) => t.major).map((t) => t.hour), [18, 21, 0, 3, 6, 9]);
});

test('turns every few minutes are not drawn one by one', () => {
  assert.equal(stripModel([{ next_fire_at: at('19:00'), repeat_interval_min: 1 }], NOW).bars.length, 1);
});

test('nothing pending gives an empty strip with its axis', () => {
  const model = stripModel([], NOW);
  assert.deepEqual(model.bars, []);
  assert.deepEqual(model.labels, []);
  assert.equal(model.axis.length, SPAN_HOURS + 1);
});

test('labels of times close together never touch; the next one always keeps its own', () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let round = 0; round < 500; round++) {
    const width = 200 + Math.floor(random() * 600);
    const labels = Array.from({ length: 1 + Math.floor(random() * 30) }, () => ({ x: random() < 0.5 ? random() / 8 : random() }));
    labels[0].next = true;
    const placed = placeLabels(labels, width, 38);
    assert.ok(placed.some((l) => l.next));
    for (const [i, label] of placed.entries()) {
      assert.ok(label.left >= 0 && label.left <= width - 38);
      if (i) assert.ok(label.left - placed[i - 1].left >= 38, `${label.left} after ${placed[i - 1].left}`);
    }
  }
});
