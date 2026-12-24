/**
 * The assembled server: with the owner login on, every route it has needs the session; without it, nothing
 * does. And index.js applies a queued restore before anything opens the database.
 */
process.env.DB_PATH = ':memory:';
process.env.FLASHCARD_DB_PATH = ':memory:';

const Database = require('better-sqlite3');
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const request = require('supertest');
const backup = require('../backup');
const { createApp } = require('../app');
const { seed } = require('../../e2e/support/seed.cjs');

const root = path.join(__dirname, '../..');
const PASSWORD = 'correct horse battery';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playground-app-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const appWith = (env) => createApp({ env: { BACKUP_DIR: path.join(dir, 'backups'), ...env } }).app;

/** Every [method, path] registered on the app or on a router it uses, with 1 for each parameter. */
function routesOf(stack, base = '') {
  return stack.flatMap((layer) => {
    if (layer.route) {
      return Object.keys(layer.route.methods).filter((m) => m !== '_all')
        .map((method) => [method, (base + layer.route.path).replace(/:\w+/g, '1').replace(/\*$/, 'x').replace(/(.)\/$/, '$1').replace(/^x$/, '/x')]);
    }
    if (!layer.handle.stack) return [];
    const mount = layer.regexp.source.replace('\\/?(?=\\/|$)', '').replace(/^\^/, '').replace(/\\\//g, '/');
    return routesOf(layer.handle.stack, base + (mount.startsWith('/') ? mount : ''));
  });
}

const OPEN = new Set(['get /api/health', 'get /api/session', 'get /login', 'post /login', 'post /logout', 'get /shared/x']);
const FILES = ['/', '/index.html', '/notifications', '/notifications/', '/notifications/assets/a.js', '/flashcard', '/flashcard/', '/flashcard/decks/1',
  '/flashcard/favicon.svg', '/login.html', '/anything', '/api/nope', '/api/backups/x.db'];

const app = appWith({ OWNER_PASSWORD: PASSWORD });
const routes = [...routesOf(app._router.stack), ...FILES.map((url) => ['get', url])];

test('the routes are found', () => {
  const found = routes.map(([method, url]) => `${method} ${url}`);
  expect(found).toEqual(expect.arrayContaining([
    'get /api/notifications', 'post /api/notifications/1/fire', 'delete /api/decks/1', 'post /api/cards/1/review',
    'get /api/study/queue', 'post /api/auth/login', 'get /api/backups/1', 'post /api/sessions/quiz',
  ]));
  expect(found.length).toBeGreaterThan(40);
});

test('signed out, everything but health, session and signing in is refused', async () => {
  const open = [];
  for (const [method, url] of routes) {
    const res = await request(app)[method](url).set('Accept', method === 'get' && !url.startsWith('/api') ? 'text/html' : 'application/json');
    const refused = (res.status === 401 && res.body.login === '/login') || (res.status === 302 && res.headers.location.startsWith('/login?next='));
    if (!refused && !OPEN.has(`${method} ${url}`)) open.push(`${method} ${url} -> ${res.status}`);
    expect(res.headers['access-control-allow-origin']).toBeUndefined(); // no other site may read the answers
  }
  expect(open).toEqual([]);
});

test('signed in, nothing is refused', async () => {
  const agent = request.agent(app);
  expect((await agent.post('/login').type('form').send({ password: PASSWORD })).status).toBe(303);
  for (const [method, url] of routes) {
    if (url === '/logout' || url === '/login') continue;
    const res = await agent[method](url);
    expect([method, url, res.body.login]).toEqual([method, url, undefined]);
    expect(res.status).toBeLessThan(500);
    expect(res.headers.location || '').not.toContain('/login');
  }
});

test('without a password nothing asks for one, and other origins may read the API as before', async () => {
  const open = appWith({});
  for (const [method, url] of routes) {
    const res = await request(open)[method](url);
    expect([method, url, res.body.login]).toEqual([method, url, undefined]);
  }
  expect((await request(open).get('/api/decks')).headers['access-control-allow-origin']).toBe('*');
  expect((await request(open).get('/api/backups')).status).toBe(403);
});

test('the login page is a form that posts back, with room for a message', async () => {
  const signedOut = await request(app).get('/login?next=%2Fflashcard%2F');
  expect(signedOut.text).toMatch(/<form method="post">[\s\S]*name="password" type="password"/);
  const wrong = await request(app).post('/login').type('form').send({ password: 'no' });
  expect(wrong.status).toBe(401);
  expect(wrong.text).toContain('That password is not right.');
});

test('index.js swaps in a queued restore before it opens the database', async () => {
  const data = fs.mkdtempSync(path.join(dir, 'restore-'));
  const env = { ...process.env, ...seed(data), BACKUP_DIR: path.join(data, 'backups'), OWNER_PASSWORD: '' };
  const [saved] = (await backup.backupAll({ env })).filter((d) => d.app === 'flashcards');
  const live = new Database(env.FLASHCARD_DB_PATH);
  live.exec("DELETE FROM decks WHERE id > (SELECT MIN(id) FROM decks)");
  live.close();
  backup.stageRestore('flashcards', saved.file, env);

  const port = await new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, () => { const { port: free } = probe.address(); probe.close(() => resolve(free)); });
  });
  const child = spawn(process.execPath, ['-r', path.join(root, 'e2e/support/no-network.cjs'), path.join(root, 'server/index.js')],
    { cwd: data, env: { ...env, PORT: String(port) } });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  try {
    const server = request(`http://127.0.0.1:${port}`);
    let decks;
    for (const giveUp = Date.now() + 8000; !decks;) {
      // Before the server listens, supertest answers with an empty body instead of failing.
      decks = await server.get('/api/decks').then((res) => (res.status === 200 ? res.body : null), () => null);
      if (!decks) await new Promise((resolve) => setTimeout(resolve, 50));
      if (child.exitCode !== null || Date.now() > giveUp) throw new Error('server did not start');
    }
    expect(decks).toHaveLength(saved.counts.decks);
  } finally {
    child.kill('SIGTERM');
    await exited;
  }
}, 15000);
