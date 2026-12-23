/**
 * The `test` object every spec imports: a private server per spec file, an API client for setting up and
 * checking data, and one page object per screen.
 *
 * Specs say what the user does; the page objects in this folder know how the screens look. After a
 * redesign only the page objects should need changes.
 */
const { test: base, expect } = require('@playwright/test');
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { Api } = require('./api');
const { Portal } = require('./portal');
const { Notifications } = require('./notifications');
const { Library } = require('./library');
const { Deck } = require('./deck');
const { CardStudy, LearnStudy, QuizStudy, ReviewStudy } = require('./study');

const ROOT = process.env.E2E_ROOT || path.join(__dirname, '../..');

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once('error', reject);
  probe.listen(0, () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

async function startServer({ empty }) {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playground-e2e-'));
  const args = [path.join(ROOT, 'e2e/support/serve.cjs'), '--port', String(port), '--dir', dir];
  if (empty) args.push('--empty');
  const { OWNER_PASSWORD, OWNER_API_TOKEN, ...env } = process.env; // the login is not under test here
  const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => child.once('exit', resolve));

  const url = `http://localhost:${port}`;
  const deadline = Date.now() + 15_000;
  for (;;) {
    const up = await fetch(`${url}/api/health`).then((res) => res.ok, () => false);
    if (up) break;
    if (child.exitCode !== null || Date.now() > deadline) {
      child.kill('SIGTERM');
      throw new Error(`The test server did not start on ${url}:\n${output}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  return {
    url,
    dir,
    async stop() {
      process.kill(child.pid, 'SIGTERM'); // serve.cjs passes it on to the server it started
      await exited;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const test = base.extend({
  /** `test.use({ emptyData: true })`: start with empty databases instead of the synthetic content. */
  emptyData: [false, { option: true }],

  /** Keeps one server alive for as long as the tests come from the same file. */
  servers: [async ({}, use) => {
    let current = null;
    const stop = async () => { const old = current; current = null; if (old) await old.server.stop(); };
    await use({
      async for(key, options) {
        if (current?.key !== key) { await stop(); current = { key, server: await startServer(options) }; }
        return current.server;
      },
    });
    await stop();
  }, { scope: 'worker' }],

  server: async ({ servers, emptyData }, use, testInfo) => {
    await use(await servers.for(`${testInfo.file}|${emptyData}`, { empty: emptyData }));
  },

  baseURL: async ({ server }, use) => use(server.url),

  api: async ({ request, server }, use) => use(new Api(request, server.dir)),

  /** True on the phone project. For the few things that exist on one screen size only. */
  onPhone: async ({ viewport }, use) => use(viewport.width < 640),

  portal: async ({ page }, use) => use(new Portal(page)),
  notifications: async ({ page }, use) => use(new Notifications(page)),
  library: async ({ page, onPhone }, use) => use(new Library(page, onPhone)),
  deck: async ({ page }, use) => use(new Deck(page)),
  cards: async ({ page }, use) => use(new CardStudy(page)),
  learn: async ({ page }, use) => use(new LearnStudy(page)),
  quiz: async ({ page }, use) => use(new QuizStudy(page)),
  review: async ({ page }, use) => use(new ReviewStudy(page)),
});

module.exports = { test, expect };
