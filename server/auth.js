/**
 * Owner login for the whole site: portal, both apps and every API.
 *
 * Off unless OWNER_PASSWORD is set. While it is off nothing changes: every page and API stays open,
 * exactly as before. When it is on, one password unlocks everything on that device for 180 days.
 *
 *   OWNER_PASSWORD   plain text, or a bcrypt hash (starts with $2). Changing it signs out all devices.
 *   OWNER_API_TOKEN  optional; lets scripts call the API with "Authorization: Bearer <token>".
 *
 * Sessions are signed cookies, so there is no session table and restarts don't sign anyone out.
 * This is separate from the flashcard app's own /api/auth accounts, which keep working as they did.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const bcrypt = require('bcrypt');

const COOKIE = 'playground_session';
const DAY = 24 * 60 * 60 * 1000;
const SESSION_MS = 180 * DAY;
const FREE_ATTEMPTS = 5;
const MAX_WAIT_MS = 60 * 1000;
const LOGIN_PAGE = path.join(__dirname, '../apps/playground/public/login.html');

/** Reachable while signed out: health check, and what the login page itself needs. */
const PUBLIC = [/^\/api\/health$/, /^\/api\/session$/, /^\/shared\//, /^\/icons\//, /^\/favicon\.(svg|ico)$/, /^\/manifest\.webmanifest$/];

const sha = (value) => crypto.createHash('sha256').update(String(value)).digest();
const sameSecret = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

/** Only same-site paths may be used as a return address, never //host or /\host. */
function safeNext(value) {
  const next = typeof value === 'string' ? value : '';
  if (!/^\/(?![/\\])/.test(next) || /[\x00-\x1f\\]/.test(next) || /^\/(login|logout)\b/.test(next)) return '/';
  return next;
}

function createAuth({ env = process.env, now = Date.now, readLoginPage = () => fs.readFileSync(LOGIN_PAGE, 'utf8') } = {}) {
  const password = env.OWNER_PASSWORD || '';
  const apiToken = env.OWNER_API_TOKEN || '';
  const enabled = password.length > 0;
  const hashed = /^\$2[aby]\$\d\d\$/.test(password);
  const key = enabled ? crypto.scryptSync(password, 'playground-session-v1', 32) : null;
  const attempts = new Map(); // ip -> { fails, until }

  const sign = (body) => crypto.createHmac('sha256', key).update(body).digest('base64url');

  function issue(req, res) {
    const body = `${now() + SESSION_MS}.${crypto.randomBytes(9).toString('base64url')}`;
    res.cookie(COOKIE, `${body}.${sign(body)}`, {
      httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/', maxAge: SESSION_MS,
    });
  }

  /** Expiry time of a valid session cookie, or 0. */
  function sessionExpiry(req) {
    const token = readCookie(req, COOKIE);
    if (!token) return 0;
    const cut = token.lastIndexOf('.');
    if (cut < 1) return 0;
    const body = token.slice(0, cut);
    if (!sameSecret(token.slice(cut + 1), sign(body))) return 0;
    const expires = Number(body.split('.')[0]);
    return expires > now() ? expires : 0;
  }

  function hasApiToken(req) {
    const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
    return Boolean(apiToken && match && sameSecret(match[1].trim(), apiToken));
  }

  const isSignedIn = (req) => !enabled || sessionExpiry(req) > 0 || hasApiToken(req);

  async function passwordMatches(input) {
    if (typeof input !== 'string' || !input) return false;
    return hashed ? bcrypt.compare(input, password) : sameSecret(input, password);
  }

  function waitFor(ip) {
    const entry = attempts.get(ip);
    return entry ? Math.max(0, entry.until - now()) : 0;
  }

  function recordFailure(ip) {
    if (attempts.size > 5000) attempts.clear();
    const fails = (attempts.get(ip)?.fails || 0) + 1;
    const over = fails - FREE_ATTEMPTS;
    attempts.set(ip, { fails, until: over >= 0 ? now() + Math.min(MAX_WAIT_MS, 5000 * 2 ** over) : 0 });
  }

  function loginPage(res, status, message) {
    const html = readLoginPage()
      .replace('<!--login-error-->', message ? `<p class="login-error" id="login-error" role="alert">${message}</p>` : '');
    res.status(status).set('Cache-Control', 'no-store').type('html').send(html);
  }

  const router = express.Router();

  router.get('/api/session', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ loginEnabled: enabled, signedIn: isSignedIn(req) });
  });

  router.get('/login', (req, res) => {
    if (isSignedIn(req)) return res.redirect(303, safeNext(req.query.next));
    loginPage(res, 200, '');
  });

  router.post('/login', express.urlencoded({ extended: false, limit: '4kb' }), async (req, res, next) => {
    try {
      if (!enabled) return res.redirect(303, '/');
      const wait = waitFor(req.ip);
      if (wait > 0) {
        const seconds = Math.ceil(wait / 1000);
        res.set('Retry-After', String(seconds));
        return loginPage(res, 429, `Too many tries. Wait ${seconds} seconds, then try again.`);
      }
      if (!(await passwordMatches(req.body?.password))) {
        recordFailure(req.ip);
        return loginPage(res, 401, 'That password is not right. Try again.');
      }
      attempts.delete(req.ip);
      issue(req, res);
      res.redirect(303, safeNext(req.query.next));
    } catch (err) { next(err); }
  });

  router.post('/logout', (req, res) => {
    res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/' });
    res.redirect(303, enabled ? '/login' : '/');
  });

  router.use((req, res, next) => {
    if (!enabled || PUBLIC.some((rule) => rule.test(req.path))) return next();
    const expires = sessionExpiry(req);
    if (expires) {
      if (expires - now() < SESSION_MS / 2) issue(req, res); // regular use keeps the device signed in
      return next();
    }
    if (hasApiToken(req)) return next();
    if (!req.path.startsWith('/api/') && (req.method === 'GET' || req.method === 'HEAD') && req.accepts('html')) {
      return res.redirect(302, `/login?next=${encodeURIComponent(safeNext(req.originalUrl))}`);
    }
    res.status(401).json({ error: 'Sign in required', login: '/login' });
  });

  return { enabled, router, isSignedIn, weak: enabled && !hashed && password.length < 10 };
}

module.exports = { createAuth, safeNext, COOKIE };
