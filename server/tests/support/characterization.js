/**
 * Shared pieces of the characterization tests (characterization*.test.js in server/tests and in both
 * backends). Those tests describe what the server did before the December 2026 rebuild. Rules they follow:
 *  - extra keys in a response are fine, missing or retyped ones are not (toMatchObject everywhere);
 *  - the wording of an error is not fixed, only its status and that the body is { error: <text> };
 *  - behaviour that is plainly a bug is written down as `defect(...)`: skipped, and stating what SHOULD
 *    happen. `KNOWN_DEFECTS=1 npx jest characterization` runs them; move one out of its
 *    "known defects" block once it passes.
 */
const express = require('express');
const errorHandler = require('../../error-handler');
const jsonBodies = require('../../body');

const defect = process.env.KNOWN_DEFECTS ? test : test.skip;

/** Mounts routers the way server/index.js does. */
function appWith(routes) {
  const app = express();
  app.use(jsonBodies);
  for (const [url, router] of Object.entries(routes)) app.use(url, router);
  app.use(errorHandler);
  return app;
}

function expectError(res, status) {
  expect({ status: res.status, body: res.body }).toEqual({
    status,
    body: expect.objectContaining({ error: expect.stringMatching(/\S/) }),
  });
}

/** Times are stored either as ISO 8601 or as SQLite's "YYYY-MM-DD HH:MM:SS", which is UTC without saying so. */
function storedTime(value) {
  const ms = Date.parse(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value) ? `${value.replace(' ', 'T')}Z` : value);
  if (Number.isNaN(ms)) throw new Error(`not a time: ${JSON.stringify(value)}`);
  return ms;
}

/** Only the clock's date is faked; timers and I/O stay real so HTTP requests still work. */
function freezeDate(now) {
  jest.useFakeTimers({
    now: new Date(now),
    doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate',
      'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
  });
}

module.exports = { defect, appWith, expectError, storedTime, freezeDate };
