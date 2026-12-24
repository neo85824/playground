/**
 * The whole server, as a process, on databases in the format from before December 2026: nothing in them is
 * lost, and each reminder arrives once through a slow answer, a restart, a crash and an outage.
 */
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const { seed } = require('../../e2e/support/seed.cjs');

jest.setTimeout(30000);

const ROOT = path.join(__dirname, '../..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const freePort = () => new Promise((resolve) => {
  const probe = net.createServer().listen(0, () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

let dir;
let env;
let child;
let base;
let output;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-'));
  env = { ...process.env, ...seed(dir), BACKUP_DIR: path.join(dir, 'backups'), FAST_CRON_MS: '100', NODE_OPTIONS: '' };
  delete env.OWNER_PASSWORD;
  delete env.OWNER_API_TOKEN;
  env.MOCK_DISCORD_LOG = path.join(dir, 'discord.jsonl');
  env.MOCK_DISCORD_MODE_FILE = path.join(dir, 'mode');
  output = '';
});
afterEach(async () => {
  await stop('SIGKILL');
  fs.rmSync(dir, { recursive: true, force: true });
});

const discord = (mode) => fs.writeFileSync(env.MOCK_DISCORD_MODE_FILE, mode);

async function start() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [
    '-r', path.join(ROOT, 'e2e/support/no-network.cjs'), '-r', path.join(__dirname, 'support/fast-cron.js'), path.join(ROOT, 'server/index.js'),
  ], { cwd: dir, env: { ...env, PORT: String(port) } });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { output += data; });
  await until(() => fetch(`${base}/api/health`).then((res) => res.ok, () => false), 'the server to start');
}

async function stop(signal = 'SIGTERM') {
  if (!child || child.exitCode !== null || child.signalCode) return child?.exitCode;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill(signal);
  return exited;
}

async function until(check, what) {
  for (const giveUp = Date.now() + 10000; Date.now() < giveUp; await sleep(50)) {
    if (await check()) return;
  }
  throw new Error(`Waited too long for ${what}. Server said:\n${output}`);
}

/** Every request the fake Discord has had for this text. */
function requests(text) {
  if (!fs.existsSync(env.MOCK_DISCORD_LOG)) return [];
  return fs.readFileSync(env.MOCK_DISCORD_LOG, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    .filter(({ body }) => body.content.includes(text));
}
/** The ones Discord accepted. */
const arrived = (text) => requests(text).filter(({ mode }) => mode === 'ok' || mode.startsWith('slow'));

async function remind(message, fields = {}) {
  const res = await fetch(`${base}/api/notifications`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message, scheduled_at: new Date(Date.now() - 1000).toISOString(), ...fields }),
  });
  expect(res.status).toBe(201);
}

function query(sql, ...values) {
  const db = new Database(env.DB_PATH);
  try {
    const statement = db.prepare(sql);
    return statement.reader ? statement.all(...values) : statement.run(...values);
  } finally {
    db.close();
  }
}
const row = (message) => query('SELECT * FROM notifications WHERE message = ?', message)[0];

/** Every table with its columns and rows, as they are now. */
function contents(file) {
  const db = new Database(file, { readonly: true });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  const all = tables.map(({ name }) => ({
    name,
    columns: db.pragma(`table_info(${name})`).map((column) => column.name),
    rows: db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all(),
  }));
  db.close();
  return all;
}

test('old-format databases are upgraded without losing or changing anything, also the second time', async () => {
  const files = [env.DB_PATH, env.FLASHCARD_DB_PATH];
  const before = files.map(contents);
  expect(before.flat().reduce((sum, table) => sum + table.rows.length, 0)).toBeGreaterThan(30);
  for (let run = 0; run < 2; run += 1) {
    await start();
    await sleep(300);
    expect(await stop()).toBe(0);
  }
  files.forEach((file, i) => {
    const after = contents(file);
    for (const table of before[i]) {
      const now = after.find(({ name }) => name === table.name);
      expect(now.columns).toEqual(expect.arrayContaining(table.columns));
      expect(now.rows.map((r) => Object.fromEntries(table.columns.map((column) => [column, r[column]])))).toEqual(table.rows);
    }
  });
});

test('a slow answer: one copy, however many times the job comes round meanwhile', async () => {
  discord('slow 1000');
  await start();
  await remind('slow once');
  await remind('slow daily', { repeat_interval_min: 1440 });
  await until(() => row('slow once').status === 'sent' && row('slow daily').last_sent_at, 'both to be saved');
  await sleep(500);
  expect(arrived('slow once')).toHaveLength(1);
  expect(arrived('slow daily')).toHaveLength(1);
});

test('a restart during a send waits for it, and the next start does not send it again', async () => {
  discord('slow 1500');
  await start();
  await remind('during a deploy');
  await until(() => requests('during a deploy').length === 1, 'the send to begin');
  expect(await stop()).toBe(0);
  expect(row('during a deploy').status).toBe('sent');
  await start();
  await sleep(500);
  expect(arrived('during a deploy')).toHaveLength(1);
});

test('after a crash during a send the second try carries the same nonce, so Discord drops it', async () => {
  discord('slow 5000');
  await start();
  await remind('during a crash');
  await until(() => requests('during a crash').length === 1, 'the send to begin');
  await stop('SIGKILL');
  discord('ok');
  await start();
  await until(() => row('during a crash').status === 'sent', 'the second try');
  const [first, second] = requests('during a crash').map(({ body }) => body);
  expect(second.nonce).toBe(first.nonce);
  expect(second.enforce_nonce).toBe(true);
});

test.each(['500', 'reset', '429'])('an outage (%s), with a restart in it: each reminder arrives once when it is over', async (failure) => {
  discord(failure);
  await start();
  await remind('through the outage');
  await remind('daily through the outage', { repeat_interval_min: 1440 });
  // With a rate limit the job stops at the first refusal, so only one of them has had a try.
  await until(() => requests('through the outage').length > 0, 'a failed try');
  await sleep(300);
  expect(await stop()).toBe(0);
  await start();
  discord('ok');
  // Time passes: the next tries are due.
  await until(() => {
    query("UPDATE notifications SET retry_at = datetime('now', '-1 second') WHERE retry_at IS NOT NULL");
    return row('through the outage').status === 'sent' && row('daily through the outage').last_sent_at;
  }, 'both to arrive');
  await sleep(500);
  expect(arrived('through the outage').filter(({ body }) => !body.content.includes('daily'))).toHaveLength(1);
  expect(arrived('daily through the outage')).toHaveLength(1);
  expect(Date.parse(row('daily through the outage').next_fire_at)).toBeGreaterThan(Date.now() + 23 * 3600000);
});
