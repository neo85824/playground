import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { out, NOTE } = createRequire(import.meta.url)('../tools/build-fonts.cjs');
const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const root = JSON.parse(readFileSync(here('../../../package.json'), 'utf8'));

/** The package that the server offers as /shared/fonts/<name>, as server/app.js finds it. */
const packageOf = (name) => Object.keys(root.dependencies).find((dep) => dep.startsWith('@fontsource') && dep.split('/')[1] === name);

test('the committed stylesheets are what the installed packages give (npm run fonts)', () => {
  for (const [file, rules] of Object.entries(out)) {
    assert.equal(readFileSync(here(`../${file}`), 'utf8'), `${NOTE}${rules.join('\n')}\n`, file);
  }
});

test('every font file named is installed, from a package the server offers and Docker installs', () => {
  const urls = Object.values(out).flat().map((rule) => /url\(\/shared\/fonts\/([^/]+)\/([^)]+)\)/.exec(rule));
  assert.ok(urls.length > 200);
  for (const [, name, file] of urls) {
    const dep = packageOf(name);
    assert.ok(dep, `no dependency for ${name}`);
    assert.ok(existsSync(here(`../../../node_modules/${dep}/files/${file}`)), file);
  }
});

test('Chinese and Japanese come in parts that load only when a character needs them', () => {
  for (const rule of out['fonts-cjk.css']) assert.match(rule, /unicode-range:U\+/);
});
