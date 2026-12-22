const express = require('express');
const request = require('supertest');
const bcrypt = require('bcrypt');
const { createAuth, safeNext, COOKIE } = require('../auth');

const PASSWORD = 'correct horse battery';

function makeApp(env = {}, now) {
  const app = express();
  app.set('trust proxy', 1);
  const auth = createAuth({ env, now, readLoginPage: () => '<form><!--login-error--></form>' });
  app.use(auth.router);
  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
  app.get('/api/decks', (req, res) => res.json([{ id: 1, user_id: null }]));
  app.post('/api/notifications', (req, res) => res.status(201).json({ id: 1 }));
  app.get('/shared/ui.css', (req, res) => res.type('css').send('body{}'));
  app.get('*', (req, res) => res.type('html').send('<p>page</p>'));
  return app;
}

const signIn = (app, password = PASSWORD, next = '') => request(app).post(`/login${next}`).type('form').send({ password });
const cookieOf = (res) => (res.headers['set-cookie'] || []).find((c) => c.startsWith(COOKIE))?.split(';')[0];

describe('owner login off (OWNER_PASSWORD not set)', () => {
  test.each([{}, { OWNER_PASSWORD: '' }])('everything stays open: %j', async (env) => {
    const app = makeApp(env);
    expect((await request(app).get('/api/decks')).body).toEqual([{ id: 1, user_id: null }]);
    expect((await request(app).post('/api/notifications')).status).toBe(201);
    expect((await request(app).get('/flashcard/')).status).toBe(200);
    expect((await request(app).get('/api/session')).body).toEqual({ loginEnabled: false, signedIn: true });
    expect((await request(app).get('/login')).headers.location).toBe('/');
  });
});

describe('owner login on', () => {
  test('blocks APIs and pages, but not the health check or shared files', async () => {
    const app = makeApp({ OWNER_PASSWORD: PASSWORD });
    for (const call of [request(app).get('/api/decks'), request(app).post('/api/notifications')]) {
      const res = await call;
      expect(res.status).toBe(401);
      expect(res.body.login).toBe('/login');
    }
    const page = await request(app).get('/flashcard/decks/3/sr?x=1').set('Accept', 'text/html');
    expect(page.status).toBe(302);
    expect(page.headers.location).toBe(`/login?next=${encodeURIComponent('/flashcard/decks/3/sr?x=1')}`);
    expect((await request(app).get('/api/health')).status).toBe(200);
    expect((await request(app).get('/shared/ui.css')).status).toBe(200);
    expect((await request(app).get('/api/session')).body).toEqual({ loginEnabled: true, signedIn: false });
  });

  test('path tricks do not get past the guard', async () => {
    const app = makeApp({ OWNER_PASSWORD: PASSWORD });
    for (const p of ['/api//decks', '/API/decks', '/api/decks/', '/api/health/../decks', '/shared/../api/decks', '/%61pi/decks', '/api/healthx']) {
      const res = await request(app).get(p).set('Accept', 'application/json');
      expect([p, res.status]).toEqual([p, 401]);
    }
  });

  test('the right password signs in and returns to the page asked for; existing null-owner decks are visible', async () => {
    const app = makeApp({ OWNER_PASSWORD: PASSWORD });
    const res = await signIn(app, PASSWORD, '?next=%2Fflashcard%2F');
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/flashcard/');
    const raw = res.headers['set-cookie'][0];
    expect(raw).toMatch(/HttpOnly/);
    expect(raw).toMatch(/SameSite=Lax/);
    const decks = await request(app).get('/api/decks').set('Cookie', cookieOf(res));
    expect(decks.body).toEqual([{ id: 1, user_id: null }]);
  });

  test('the cookie is Secure behind an HTTPS proxy', async () => {
    const app = makeApp({ OWNER_PASSWORD: PASSWORD });
    const res = await request(app).post('/login').set('X-Forwarded-Proto', 'https').type('form').send({ password: PASSWORD });
    expect(res.headers['set-cookie'][0]).toMatch(/Secure/);
  });

  test('a bcrypt hash works in place of the plain password', async () => {
    const app = makeApp({ OWNER_PASSWORD: bcrypt.hashSync(PASSWORD, 4) });
    expect((await signIn(app)).status).toBe(303);
    expect((await signIn(app, 'nope')).status).toBe(401);
  });

  test('wrong, empty and missing passwords are refused without a cookie', async () => {
    const app = makeApp({ OWNER_PASSWORD: PASSWORD });
    for (const body of [{ password: 'nope' }, { password: '' }, {}, { password: ['a', 'b'] }]) {
      const res = await request(app).post('/login').type('form').send(body);
      expect(res.status).toBe(401);
      expect(cookieOf(res)).toBeUndefined();
      expect(res.text).toContain('not right');
    }
  });

  test('tampered, expired and foreign cookies are refused', async () => {
    let clock = Date.now();
    const app = makeApp({ OWNER_PASSWORD: PASSWORD }, () => clock);
    const cookie = cookieOf(await signIn(app));
    const [, value] = cookie.split('=');
    const [exp, nonce, mac] = value.split('.');
    for (const bad of [`${Number(exp) + 1}.${nonce}.${mac}`, `${exp}.${nonce}.${mac.slice(0, -2)}AA`, 'x', '..', `${exp}.${nonce}`]) {
      expect((await request(app).get('/api/decks').set('Cookie', `${COOKIE}=${bad}`)).status).toBe(401);
    }
    const other = makeApp({ OWNER_PASSWORD: 'changed password' });
    expect((await request(other).get('/api/decks').set('Cookie', cookie)).status).toBe(401);
    clock += 181 * 86400000;
    expect((await request(app).get('/api/decks').set('Cookie', cookie)).status).toBe(401);
  });

  test('regular use renews the session after half its life', async () => {
    let clock = Date.now();
    const app = makeApp({ OWNER_PASSWORD: PASSWORD }, () => clock);
    const cookie = cookieOf(await signIn(app));
    expect(cookieOf(await request(app).get('/api/decks').set('Cookie', cookie))).toBeUndefined();
    clock += 100 * 86400000;
    expect(cookieOf(await request(app).get('/api/decks').set('Cookie', cookie))).toBeDefined();
  });

  test('repeated failures have to wait, then the right password works', async () => {
    let clock = Date.now();
    const app = makeApp({ OWNER_PASSWORD: PASSWORD }, () => clock);
    for (let i = 0; i < 5; i++) expect((await signIn(app, 'nope')).status).toBe(401);
    const blocked = await signIn(app);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    clock += 61 * 1000;
    expect((await signIn(app)).status).toBe(303);
  });

  test('scripts can use OWNER_API_TOKEN; without one, bearer tokens are ignored', async () => {
    const app = makeApp({ OWNER_PASSWORD: PASSWORD, OWNER_API_TOKEN: 'token-123' });
    expect((await request(app).get('/api/decks').set('Authorization', 'Bearer token-123')).status).toBe(200);
    expect((await request(app).get('/api/decks').set('Authorization', 'Bearer nope')).status).toBe(401);
    const without = makeApp({ OWNER_PASSWORD: PASSWORD });
    expect((await request(without).get('/api/decks').set('Authorization', 'Bearer ')).status).toBe(401);
  });

  test('sign out clears the cookie', async () => {
    const res = await request(makeApp({ OWNER_PASSWORD: PASSWORD })).post('/logout');
    expect(res.headers.location).toBe('/login');
    expect(res.headers['set-cookie'][0]).toMatch(/Expires=Thu, 01 Jan 1970/);
  });
});

describe('safeNext', () => {
  test.each([
    ['/flashcard/decks/1', '/flashcard/decks/1'], ['//evil.example', '/'], ['/\\evil.example', '/'], ['https://evil.example', '/'],
    ['javascript:alert(1)', '/'], ['/login?next=/x', '/'], ['/logout', '/'], [undefined, '/'], [['/a', '/b'], '/'], ['/a\r\nSet-Cookie: x', '/'],
  ])('%j -> %s', (input, expected) => expect(safeNext(input)).toBe(expected));
});
