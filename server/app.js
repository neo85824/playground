/**
 * Builds the Express app: security headers, owner login, the two apps' APIs, and the three front ends.
 * Kept apart from index.js (which listens and starts the scheduler) so tests can use the app directly.
 */
const cors = require('cors');
const express = require('express');
const fs = require('fs');
const path = require('path');

const { createAuth } = require('./auth');
const errorHandler = require('./error-handler');
const jsonBodies = require('./body');

const root = path.join(__dirname, '..');
const portalDir = path.join(root, 'apps/playground/public');
const sharedDir = path.join(root, 'apps/shared');

/** Self-hosted fonts come straight from the installed @fontsource packages. */
function fontPackages() {
  const { dependencies = {} } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  return Object.keys(dependencies)
    .filter((name) => name.startsWith('@fontsource'))
    .map((name) => ({ name: name.split('/')[1], dir: path.join(root, 'node_modules', name, 'files') }));
}

const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': [
    "default-src 'self'", "img-src 'self' data: blob:", "style-src 'self' 'unsafe-inline'", "script-src 'self'",
    "font-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'self'",
  ].join('; '),
};

/** Hashed build files never change; everything else is revalidated so a new deploy shows up at once. */
function cacheRules(res, file) {
  if (/[\\/]assets[\\/].+-[\w-]{8,}\.\w+$/.test(file)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  else res.setHeader('Cache-Control', 'no-cache');
}

function singlePageApp(app, base, dist) {
  app.use(base, express.static(dist, { setHeaders: cacheRules }));
  // A missing build file must be a 404, not the HTML page: old tabs would otherwise try to run HTML as a script.
  app.get(`${base}/assets/*`, (req, res) => res.status(404).type('text').send('Not found'));
  app.get(`${base}/*`, (req, res, next) => {
    res.sendFile(path.join(dist, 'index.html'), { headers: { 'Cache-Control': 'no-cache' } }, (err) => err && next(err));
  });
}

function createApp({ env = process.env } = {}) {
  const app = express();
  const auth = createAuth({ env });
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Render terminates HTTPS in front of this process

  app.use((req, res, next) => { res.set(HEADERS); next(); });
  // Without the owner login the API stays open to other origins, as it always was. With it, no other site may read it.
  if (!auth.enabled) app.use(cors());
  app.use(auth.router);

  app.use(jsonBodies);

  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
  app.use('/api/notifications', require('../apps/notifications/backend/routes/notifications'));
  app.use('/api/auth', require('../apps/flashcard/backend/routes/auth'));
  app.use('/api/folders', require('../apps/flashcard/backend/routes/folders'));
  app.use('/api/decks', require('../apps/flashcard/backend/routes/decks'));
  app.use('/api/cards', require('../apps/flashcard/backend/routes/cards'));
  app.use('/api/sessions', require('../apps/flashcard/backend/routes/sessions'));
  app.use('/api/study', require('../apps/flashcard/backend/routes/study'));
  app.use('/api/backups', require('./backup-routes')({ env, auth }));
  // Without this an unknown API address got the portal page, with status 200.
  app.use('/api', (req, res) => res.status(404).json({ error: 'There is no such address.' }));

  for (const font of fontPackages()) {
    app.use(`/shared/fonts/${font.name}`, express.static(font.dir, { maxAge: '365d', immutable: true }));
  }
  app.use('/shared', express.static(sharedDir, { setHeaders: cacheRules, index: false }));
  app.get('/shared/*', (req, res) => res.status(404).type('text').send('Not found'));

  singlePageApp(app, '/notifications', path.join(root, 'apps/notifications/frontend/dist'));
  singlePageApp(app, '/flashcard', path.join(root, 'apps/flashcard/frontend/dist'));
  app.use(express.static(portalDir, { setHeaders: cacheRules }));
  app.get('*', (req, res) => res.sendFile(path.join(portalDir, 'index.html'), { headers: { 'Cache-Control': 'no-cache' } }));

  app.use(errorHandler);

  return { app, auth };
}

module.exports = { createApp };
