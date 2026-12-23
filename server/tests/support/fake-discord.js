/**
 * Stands in for discord.com inside a jest process. It works at the network level (https, http and fetch),
 * so the tests don't care which HTTP client the backend uses, and nothing can reach the internet: a request
 * to any other outside host throws.
 *
 *   const discord = fakeDiscord();        // before the backend sends anything
 *   discord.sent                          // [{ method, path, authorization, body }] in order of arrival
 *   discord.answer(500)                   // status for the following requests; 'reset' drops the connection
 *   discord.hold() / discord.release()    // keep requests waiting, then answer them all
 *   discord.reset(); await discord.close()
 */
const http = require('http');
const https = require('https');

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function fakeDiscord() {
  process.env.DISCORD_BOT_TOKEN = 'fake-token';
  process.env.DISCORD_CHANNEL_ID = 'fake-channel';
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']) {
    delete process.env[name];
    delete process.env[name.toLowerCase()];
  }

  const sent = [];
  let mode = 200;
  let held = null;
  const reply = () => (mode === 200 ? { id: '1' } : { message: `fake Discord error ${mode}`, retry_after: 0.01 });

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      sent.push({
        method: req.method, path: req.url, authorization: req.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'),
      });
      if (held) await held.promise;
      if (mode === 'reset') return req.socket.destroy();
      res.writeHead(mode, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply()));
    });
  });
  const listening = new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const real = { https: https.request, http: http.request, fetch: globalThis.fetch };
  const guard = (original, mod) => function request(...args) {
    const url = typeof args[0] === 'string' || args[0] instanceof URL ? new URL(args[0]) : null;
    const options = args.find((a) => a && typeof a === 'object' && !(a instanceof URL)) || {};
    const host = url ? url.hostname : options.hostname || String(options.host || 'localhost').split(':')[0];
    if (LOOPBACK.has(host)) return original.apply(mod, args);
    if (host !== 'discord.com') throw new Error(`Blocked request to ${host} (test)`);
    return real.http.call(http, {
      method: options.method, headers: options.headers, timeout: options.timeout, agent: false,
      path: url ? url.pathname + url.search : options.path, hostname: '127.0.0.1', port: server.address().port,
    }, args.find((a) => typeof a === 'function'));
  };
  https.request = guard(real.https, https);
  http.request = guard(real.http, http);
  globalThis.fetch = (input, init) => {
    const url = new URL(input);
    if (LOOPBACK.has(url.hostname)) return real.fetch(input, init);
    if (url.hostname !== 'discord.com') return Promise.reject(new Error(`Blocked fetch to ${url.hostname} (test)`));
    return real.fetch(`http://127.0.0.1:${server.address().port}${url.pathname}${url.search}`, init);
  };

  const release = () => { held?.resolve(); held = null; };
  return {
    sent,
    ready: () => listening,
    answer: (next) => { mode = next; },
    hold: () => { held = {}; held.promise = new Promise((resolve) => { held.resolve = resolve; }); },
    release,
    reset() { release(); mode = 200; sent.length = 0; },
    async close() {
      release();
      https.request = real.https; http.request = real.http; globalThis.fetch = real.fetch;
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

module.exports = { fakeDiscord };
