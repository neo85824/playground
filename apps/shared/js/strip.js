/**
 * The strip of the next hours: a mark for every time something will be sent. A tall accent mark for the next
 * one, shorter marks for the others and for later turns of the repeating ones, a dashed line for now.
 *
 * Times close together would print over each other, so labels follow one rule (placeLabels): the next one
 * first, then the others from left to right, each only where there is free room. The times left unlabelled
 * are still in the list below and in the strip's spoken description.
 */
import { HOUR, MINUTE, formatTime, parseStamp, toWall } from './time.js';

export const SPAN_HOURS = 16;
const MAX_TURNS = 8;

/** Positions are fractions of the width, 0 to 1. */
export function stripModel(reminders, now = new Date()) {
  const start = Math.floor(now.getTime() / HOUR) * HOUR;
  const end = start + SPAN_HOURS * HOUR;
  const x = (time) => (time - start) / (end - start);

  const firsts = [];
  const turns = [];
  for (const reminder of reminders) {
    const at = parseStamp(reminder.next_fire_at)?.getTime();
    if (!at || at < start || at >= end) continue;
    firsts.push(at);
    const every = reminder.repeat_interval_min * MINUTE;
    // Turns closer than half an hour would be a solid block.
    if (every >= 30 * MINUTE) {
      for (let k = 1; k <= MAX_TURNS && at + k * every < end; k++) turns.push(at + k * every);
    }
  }
  firsts.sort((a, b) => a - b);

  return {
    nowX: x(now.getTime()),
    bars: [
      ...turns.map((at) => ({ x: x(at), kind: 'turn' })),
      ...firsts.map((at, i) => ({ x: x(at), kind: i === 0 ? 'next' : 'one' })),
    ],
    labels: firsts.map((at, i) => ({ x: x(at), text: formatTime(new Date(at)), next: i === 0 })),
    axis: Array.from({ length: SPAN_HOURS + 1 }, (_, i) => {
      const hour = toWall(new Date(start + i * HOUR)).hour;
      return { x: i / SPAN_HOURS, hour, major: hour % 3 === 0 };
    }),
  };
}

/** The labels that fit in `width` pixels without touching, each with its left edge in pixels. */
export function placeLabels(labels, width, slot) {
  const placed = [];
  const order = [...labels].sort((a, b) => (b.next === true) - (a.next === true) || a.x - b.x);
  for (const label of order) {
    const left = Math.max(0, Math.min(width - slot, label.x * width));
    if (placed.every((other) => Math.abs(other.left - left) >= slot)) placed.push({ ...label, left });
  }
  return placed.sort((a, b) => a.left - b.left);
}

const SVG = 'http://www.w3.org/2000/svg';
const LABEL_SLOT = 38;
const AXIS_SLOT = 24;
const BAR = { next: { y: 0, fill: 'var(--accent)' }, one: { y: 10, fill: 'var(--tick)' }, turn: { y: 19, fill: 'var(--tick)' } };

/** Draws into `element` and keeps it right when the width changes. Returns { update, destroy }. */
export function mountStrip(element) {
  const doc = element.ownerDocument;
  let model = null;

  const make = (parent, tag, attributes = {}, ns = null) => {
    const node = ns ? doc.createElementNS(ns, tag) : doc.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    parent.appendChild(node);
    return node;
  };
  const percent = (x) => `${(x * 100).toFixed(2)}%`;

  function row(className, labels, slot) {
    const div = make(element, 'div', { class: `${className} num`, 'aria-hidden': 'true' });
    for (const label of placeLabels(labels, element.clientWidth || 320, slot)) {
      const span = make(div, 'span', label.next ? { class: 'next' } : {});
      span.style.left = `${label.left}px`;
      span.textContent = label.text;
    }
  }

  function draw() {
    element.textContent = '';
    if (!model) return;
    const times = model.labels.map((label) => label.text);
    element.setAttribute('role', 'img');
    element.setAttribute('aria-label', times.length
      ? `The next ${SPAN_HOURS} hours: ${times.join(', ')}`
      : `Nothing in the next ${SPAN_HOURS} hours`);

    row('tags', model.labels, LABEL_SLOT);

    const svg = make(element, 'svg', { 'aria-hidden': 'true', focusable: 'false' }, SVG);
    const line = (x1, y1, x2, y2, stroke, extra = {}) => make(svg, 'line', { x1, y1, x2, y2, stroke, ...extra }, SVG);
    line('0', 28, '100%', 28, 'var(--line2)');
    for (const tick of model.axis) line(percent(tick.x), 28, percent(tick.x), tick.major ? 34 : 31, 'var(--line2)');
    for (const bar of model.bars) {
      const { y, fill } = BAR[bar.kind];
      make(svg, 'rect', { x: percent(bar.x), y, width: 4, height: 28 - y, fill }, SVG).style.transform = 'translateX(-2px)';
    }
    line(percent(model.nowX), 0, percent(model.nowX), 34, 'var(--fg)', { 'stroke-dasharray': '2 3' });

    row('axis', model.axis.filter((tick) => tick.major)
      .map((tick) => ({ x: tick.x, text: String(tick.hour).padStart(2, '0') })), AXIS_SLOT);
  }

  const view = doc.defaultView;
  const observer = view?.ResizeObserver ? new view.ResizeObserver(() => draw()) : null;
  observer?.observe(element);

  return {
    update(reminders, now = new Date()) { model = stripModel(reminders, now); draw(); },
    destroy() { observer?.disconnect(); element.textContent = ''; },
  };
}
