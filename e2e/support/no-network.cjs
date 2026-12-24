/**
 * Preload (node -r) that makes it impossible for a test server to reach the internet.
 *
 *  - Calls to discord.com go to a fake on the loopback interface. It appends each call to
 *    MOCK_DISCORD_LOG (JSON lines) and answers according to MOCK_DISCORD_MODE_FILE (one word:
 *    ok, 400, 401, 403, 429, 500, timeout, reset, or "slow <ms>" for an ok after that long). Default: ok.
 *  - Any other non-loopback host throws.
 *  - The real bot token can never be used: it is overwritten before dotenv runs.
 */
const fs = require('fs');
const http = require('http');
const https = require('https');

process.env.DISCORD_BOT_TOKEN = 'test-token-not-real';
process.env.DISCORD_CHANNEL_ID = 'test-channel';

const LOG = process.env.MOCK_DISCORD_LOG;
const MODE_FILE = process.env.MOCK_DISCORD_MODE_FILE;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function mode() {
  try { return fs.readFileSync(MODE_FILE, 'utf8').trim() || 'ok'; } catch { return 'ok'; }
}

let nextId = 1;
const ANSWERS = {
  ok: () => [200, { id: String(nextId++) }],
  400: () => [400, { message: 'Invalid Form Body', code: 50035 }],
  401: () => [401, { message: '401: Unauthorized', code: 0 }],
  403: () => [403, { message: 'Missing Access', code: 50001 }],
  429: () => [429, { message: 'You are being rate limited.', retry_after: 0.2, global: false }],
  500: () => [500, { message: 'Internal Server Error' }],
};

const fake = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const m = mode();
    const text = Buffer.concat(chunks).toString('utf8');
    let body; try { body = JSON.parse(text); } catch { body = text; }
    if (LOG) fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), mode: m, method: req.method, path: req.url, body }) + '\n');
    if (m === 'timeout') return;                 // never answers
    if (m === 'reset') { req.socket.destroy(); return; }
    const [kind, wait] = m.split(' ');
    const [status, payload] = (ANSWERS[kind] || ANSWERS.ok)();
    const answer = () => {
      res.writeHead(status, { 'content-type': 'application/json', ...(status === 429 ? { 'retry-after': '0.2' } : {}) });
      res.end(JSON.stringify(payload));
    };
    if (kind === 'slow') setTimeout(answer, Number(wait)); else answer();
  });
});
fake.listen(0, '127.0.0.1');
fake.unref();
const fakePort = () => fake.address().port;

function hostOf(args) {
  const [a, b] = args;
  if (typeof a === 'string') return new URL(a).hostname;
  if (a instanceof URL) return a.hostname;
  const o = a || b || {};
  return o.hostname || (o.host || 'localhost').split(':')[0];
}

const realHttpRequest = http.request;
for (const mod of [https, http]) {
  const real = mod.request;
  mod.request = function guarded(...args) {
    const host = hostOf(args);
    if (LOOPBACK.has(host)) return real.apply(mod, args);
    if (host === 'discord.com') {
      const url = typeof args[0] === 'string' || args[0] instanceof URL ? new URL(args[0]) : null;
      const options = args.find((x) => x && typeof x === 'object' && !(x instanceof URL)) || {};
      const cb = args.find((x) => typeof x === 'function');
      return realHttpRequest.call(http, {
        method: options.method, headers: options.headers, timeout: options.timeout,
        path: options.path || (url && url.pathname + url.search),
        hostname: '127.0.0.1', port: fakePort(), agent: false,
      }, cb);
    }
    throw new Error(`Blocked outbound request to ${host} (test server)`);
  };
  mod.get = function guardedGet(...args) { const r = mod.request(...args); r.end(); return r; };
}
globalThis.fetch = async (url) => { throw new Error(`Blocked fetch to ${url} (test server)`); };
