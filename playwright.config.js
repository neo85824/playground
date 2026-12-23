/**
 * Browser tests: what a user can do in the portal, the notifications app and the flashcard app.
 *
 *   npx playwright test                       both screen sizes
 *   npx playwright test --project=phone       one of them
 *   npx playwright test e2e/deck.e2e.js       one file
 *
 * The built frontends (apps/<name>/frontend/dist) are tested, so build them first. Every spec file gets
 * its own server on a free port with throwaway databases and a fake Discord (e2e/pages/fixtures.js).
 * E2E_ROOT=/path/to/another/checkout runs the same tests against that checkout's server.
 */
const os = require('os');
const path = require('path');
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.js', // not *.test.js, so jest leaves these files alone
  outputDir: path.join(os.tmpdir(), 'playground-e2e-results'),
  workers: 2,
  timeout: 20_000,
  expect: { timeout: 5_000 },
  reporter: [['list']],
  use: {
    timezoneId: 'Asia/Taipei',
    locale: 'en-US',
    actionTimeout: 5_000,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'phone', use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
  ],
});
