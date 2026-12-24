/** What the pages load from /shared: the stylesheets, the scripts and the self-hosted fonts. */
process.env.DB_PATH = ':memory:';
process.env.FLASHCARD_DB_PATH = ':memory:';

const request = require('supertest');
const { createApp } = require('../app');

const { app } = createApp({ env: {} });

test.each(['/shared/ui.css', '/shared/fonts.css', '/shared/fonts-cjk.css', '/shared/js/theme.js'])('serves %s', async (url) => {
  expect((await request(app).get(url)).status).toBe(200);
});

test.each([
  '/shared/fonts/barlow/barlow-latin-400-normal.woff2',
  '/shared/fonts/barlow-condensed/barlow-condensed-latin-600-normal.woff2',
  '/shared/fonts/noto-sans-jp/noto-sans-jp-0-wght-normal.woff2',
  '/shared/fonts/noto-sans-tc/noto-sans-tc-4-wght-normal.woff2',
])('serves the font %s, to be kept for good', async (url) => {
  const res = await request(app).get(url);
  expect(res.status).toBe(200);
  expect(res.headers['cache-control']).toContain('immutable');
});

test('the login does not stand in front of the files the login page needs', async () => {
  const locked = createApp({ env: { OWNER_PASSWORD: 'a long enough password' } }).app;
  for (const url of ['/shared/ui.css', '/shared/fonts.css', '/shared/js/theme.js', '/shared/fonts/barlow/barlow-latin-400-normal.woff2']) {
    expect((await request(locked).get(url)).status).toBe(200);
  }
});
