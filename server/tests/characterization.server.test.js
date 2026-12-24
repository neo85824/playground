/**
 * The real server/index.js, started the way the browser tests start it (e2e/support/serve.cjs: old-format
 * databases with synthetic data, fake Discord, no network): which page answers which address, and that both
 * APIs are mounted and survive a restart.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const request = require('supertest');
const { defect, expectError } = require('./support/characterization');

const root = path.join(__dirname, '../..');
const dist = (app) => path.join(root, 'apps', app, 'frontend/dist');
const indexHtml = (app) => fs.readFileSync(path.join(dist(app), 'index.html'), 'utf8');

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer().once('error', reject);
  probe.listen(0, () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

let dir, server, api;

async function start(...flags) {
  const port = await freePort();
  const env = { ...process.env, TMPDIR: dir };
  for (const name of ['OWNER_PASSWORD', 'OWNER_API_TOKEN', 'DB_PATH', 'FLASHCARD_DB_PATH', 'NODE_ENV']) delete env[name];
  let output = '';
  const child = spawn(process.execPath, [path.join(root, 'e2e/support/serve.cjs'), '--port', String(port), '--dir', dir, ...flags], { cwd: root, env });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  server = { stop: async () => { child.kill('SIGTERM'); await exited; } };
  api = request(`http://127.0.0.1:${port}`);
  for (const giveUp = Date.now() + 8000; ;) {
    try { if ((await api.get('/api/health')).status === 200) return; } catch { /* not up yet */ }
    if (child.exitCode !== null || Date.now() > giveUp) throw new Error(`server did not start:\n${output}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playground-characterization-'));
  await start();
}, 10000);
afterAll(async () => {
  await server?.stop();
  fs.rmSync(dir, { recursive: true, force: true });
}, 10000);

const expectPage = (res, html) => {
  expect(res.status).toBe(200);
  expect(res.headers['content-type']).toMatch(/^text\/html/);
  if (html !== undefined) expect(res.text).toBe(html);
};

describe('portal', () => {
  test('/ is a page that links to both apps', async () => {
    const res = await api.get('/');
    expectPage(res);
    expect(res.text).toMatch(/href="\/notifications\/?"/);
    expect(res.text).toMatch(/href="\/flashcard\/?"/);
  });

  test.each(['/nope', '/nope/at/all', '/decks/1', '/index.html'])('%s falls back to the portal', async (url) => {
    expectPage(await api.get(url), (await api.get('/')).text);
  });
});

for (const [app, base, deepLinks] of [
  ['notifications', '/notifications', ['/anything', '/deep/link?x=1']],
  ['flashcard', '/flashcard', ['/decks/1', '/decks/1/quiz', '/decks/1/learn', '/no/such/page?x=1']],
]) {
  const built = fs.existsSync(path.join(dist(app), 'index.html'));
  const title = built ? `${app} app` : `${app} app: SKIPPED, not built (run "npm ci && npm run build" in apps/${app}/frontend)`;
  if (!built) console.warn(title);

  (built ? describe : describe.skip)(title, () => {
    test(`${base} redirects to ${base}/`, async () => {
      const res = await api.get(base).redirects(0);
      expect(res.status).toBe(301);
      expect(res.headers.location).toBe(`${base}/`);
    });

    test(`${base}/ and every address below it give the app`, async () => {
      for (const url of ['/', '/index.html', ...deepLinks]) expectPage(await api.get(base + url), indexHtml(app));
    });

    test('the scripts, styles and icons its page asks for exist', async () => {
      const urls = [...indexHtml(app).matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]).filter((url) => url.startsWith(`${base}/`));
      expect(urls.some((url) => url.endsWith('.js'))).toBe(true);
      expect(urls.some((url) => url.endsWith('.css'))).toBe(true);
      const types = { '.js': /javascript/, '.css': /^text\/css/, '.svg': /^image\/svg/ };
      for (const url of urls) {
        const res = await api.get(url);
        expect([url, res.status]).toEqual([url, 200]);
        expect(res.headers['content-type']).toMatch(types[path.extname(url)] || /./);
      }
    });
  });
}

describe('APIs on an old-format database', () => {
  test('health', async () => {
    const res = await api.get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok' });
  });

  test('existing notifications, folders, decks and cards are served', async () => {
    const notifications = (await api.get('/api/notifications')).body;
    expect(notifications).toHaveLength(7);
    expect(notifications.map((n) => n.status)).toEqual(['pending', 'pending', 'pending', 'pending', 'pending', 'sent', 'cancelled']);
    expect(notifications[0]).toMatchObject({ title: 'Laundry', message: 'Move it to the dryer', priority: 0, repeat_interval_min: null });

    expect((await api.get('/api/folders')).body.map((f) => [f.name, f.deck_count]).sort()).toEqual([['Work', 1], ['日本語', 2]]);
    const deck = (await api.get('/api/decks')).body.find((d) => d.name === '駅の日本語');
    expect(deck).toMatchObject({ card_count: 12, description: 'Signs and announcements' });
    const { cards } = (await api.get(`/api/decks/${deck.id}`)).body;
    expect(cards).toHaveLength(12);
    expect(cards[0]).toMatchObject({ word: '改札口', translation: '驗票口', ease_factor: 2.36, interval_days: 6, repetitions: 2, due_date: expect.any(String) });
  });

  test('"send now" reaches Discord', async () => {
    const [first] = (await api.get('/api/notifications')).body;
    expect((await api.post(`/api/notifications/${first.id}/fire`)).body).toMatchObject({ fired: true });
    const calls = fs.readFileSync(path.join(dir, 'discord.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(calls).toMatchObject([{ method: 'POST', body: { content: '**Laundry**\nMove it to the dryer' } }]);
  });

  // Databases made before July 2026 refused to delete anything that had been studied; start-up repairs that.
  test('studied cards and decks can be deleted, and everything is still there after a restart', async () => {
    const [deck, other] = (await api.get('/api/decks')).body.filter((d) => d.card_count > 1);
    const [card, second] = (await api.get(`/api/decks/${deck.id}`)).body.cards;
    for (const { id } of [card, second]) {
      expect((await api.post('/api/sessions/learn').send({ deck_id: deck.id, card_id: id, knew_it: true })).status).toBe(201);
    }
    expect((await api.post('/api/sessions/quiz').send({ deck_id: deck.id, score: 1, total: 2, mode: 'written' })).status).toBe(201);
    expect((await api.delete(`/api/cards/${card.id}`)).status).toBe(200);
    const graded = (await api.post(`/api/cards/${second.id}/review`).send({ quality: 4 })).body;

    const everything = async () => [
      (await api.get('/api/notifications')).body, (await api.get('/api/folders')).body, (await api.get('/api/decks')).body,
      (await api.get(`/api/decks/${deck.id}`)).body, (await api.get(`/api/decks/${deck.id}/progress`)).body,
    ];
    const before = await everything();
    expect(before[3].cards.find((c) => c.id === second.id)).toMatchObject({ due_date: graded.nextReview });

    await server.stop();
    await start('--keep');
    expect(await everything()).toEqual(before);

    expect((await api.delete(`/api/decks/${deck.id}`)).status).toBe(200);
    expect((await api.get(`/api/decks/${other.id}`)).body.cards).toHaveLength(other.card_count);
  }, 10000);
});

// A deploy stops the old server with SIGTERM; in the container it is process 1, where that does nothing unhandled.
test.each(['SIGTERM', 'SIGINT'])('%s makes the server finish and exit by itself', async (signal) => {
  const port = await freePort();
  const env = { ...process.env, PORT: String(port), DB_PATH: path.join(dir, 'signal-n.db'), FLASHCARD_DB_PATH: path.join(dir, 'signal-f.db') };
  const child = spawn(process.execPath, ['-r', path.join(root, 'e2e/support/no-network.cjs'), path.join(root, 'server/index.js')], { cwd: root, env });
  const exited = new Promise((resolve) => child.once('exit', (code, by) => resolve({ code, by })));
  const health = request(`http://127.0.0.1:${port}`);
  for (const giveUp = Date.now() + 8000; ;) {
    try { if ((await health.get('/api/health')).status === 200) break; } catch { /* not up yet */ }
    if (child.exitCode !== null || Date.now() > giveUp) throw new Error('server did not start');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  child.kill(signal);
  expect(await exited).toEqual({ code: 0, by: null });
}, 10000);

describe('bad requests', () => {
  test('a malformed JSON body is a JSON 400', async () => {
    expectError(await api.post('/api/decks').type('json').send('{bad'), 400);
  });

  // Whatever goes wrong, an answer should never contain file paths of the server.
  test('errors do not show a stack trace', async () => {
    const res = await api.post('/api/decks/999999/cards').send({ word: 'a', translation: 'b' });
    expect(res.text).not.toMatch(/node_modules|\.js:\d+/);
  });

  test('an import file over 5 MB is a JSON 413', async () => {
    const big = Buffer.from(`word,translation\n${'a,b\n'.repeat(1.5 * 1024 * 1024)}`);
    const [deck] = (await api.get('/api/decks')).body;
    expectError(await api.post(`/api/decks/${deck.id}/import`).attach('file', big, 'big.csv'), 413);
    expect((await api.get('/api/health')).status).toBe(200);
  });

  // The error used to go uncaught, and the whole server exited, scheduler included.
  test('a login that is not text does not stop the server', async () => {
    await api.post('/api/auth/register').send({ username: 'a', password: 'b' });
    for (const body of [{ username: 'a', password: 123 }, { username: { a: 1 }, password: 'b' }]) {
      expect([400, 401]).toContain((await api.post('/api/auth/login').send(body)).status);
    }
    expect((await api.get('/api/health')).status).toBe(200);
  });
});

describe('known defects, expected to change', () => {
  // Should be a 404 with { error }; today it is the portal page with status 200, which hides typos and old clients.
  defect('an unknown API address is a JSON 404', async () => {
    expectError(await api.get('/api/nope'), 404);
    expectError(await api.post('/api/nope'), 404);
  });

  // Should be a 404. Today a page left open across a deploy gets HTML where it asked for a script, and stays blank.
  defect.each(['/flashcard', '/notifications'])('a missing file under %s/assets/ is a 404', async (base) => {
    expect((await api.get(`${base}/assets/gone-12345678.js`)).status).toBe(404);
  });
});
