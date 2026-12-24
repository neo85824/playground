import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../js/theme.js', import.meta.url), 'utf8');

/** Runs theme.js as a page would, with this localStorage. */
function page(stored = {}, { broken = false } = {}) {
  const items = new Map(Object.entries(stored));
  const attributes = {};
  const listeners = {};
  const added = [];
  const fail = () => { throw new Error('storage is off'); };
  const window = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    dispatchEvent: () => true,
  };
  vm.runInNewContext(source, {
    window,
    CustomEvent: class { constructor(type) { this.type = type; } },
    localStorage: broken ? { getItem: fail, setItem: fail } : {
      getItem: (key) => items.get(key) ?? null,
      setItem: (key, value) => items.set(key, String(value)),
    },
    document: {
      documentElement: {
        setAttribute: (name, value) => { attributes[name] = value; },
        getAttribute: (name) => attributes[name] ?? null,
      },
      querySelector: () => null,
      createElement: () => ({}),
      head: { appendChild: (el) => added.push(el) },
    },
  });
  return { theme: () => attributes['data-theme'], api: window.playgroundTheme, items, listeners, added };
}

test('dark when nothing was chosen', () => {
  assert.equal(page().theme(), 'dark');
});

test('a "light" the old flashcard app wrote by itself is not a choice', () => {
  assert.equal(page({ theme: 'light' }).theme(), 'dark');
});

test('a "dark" from the old app stays dark', () => {
  assert.equal(page({ theme: 'dark' }).theme(), 'dark');
});

test('switching is remembered, in the format the old app reads', () => {
  const first = page();
  first.api.toggle();
  assert.equal(first.theme(), 'light');
  assert.equal(first.items.get('theme'), 'light');
  const next = page(Object.fromEntries(first.items));
  assert.equal(next.theme(), 'light');
  next.api.toggle();
  assert.equal(next.items.get('theme'), 'dark');
  assert.equal(page(Object.fromEntries(next.items)).theme(), 'dark');
});

test('nothing is written just by opening a page', () => {
  assert.equal(page().items.size, 0);
});

test('a change in another tab is followed', () => {
  const open = page();
  open.items.set('theme', 'light');
  open.items.set('theme-chosen', '1');
  open.listeners.storage({ key: 'theme' });
  assert.equal(open.theme(), 'light');
});

test('works without storage', () => {
  const locked = page({}, { broken: true });
  assert.equal(locked.theme(), 'dark');
  locked.api.toggle();
  assert.equal(locked.theme(), 'light');
});

test('adds the Chinese and Japanese fonts', () => {
  assert.deepEqual(page().added.map((el) => el.href), ['/shared/fonts-cjk.css']);
});
