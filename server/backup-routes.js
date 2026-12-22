/**
 * Backups over HTTP: make one now, list them, download one to keep somewhere else.
 *
 * Only while the owner login is on. A backup holds everything at once, account password hashes included,
 * so it must never be downloadable from a site that is open to anyone with the link.
 */
const express = require('express');
const path = require('path');
const backup = require('./backup');

module.exports = function backupRoutes({ env = process.env, auth }) {
  const router = express.Router();

  router.use((req, res, next) => {
    if (auth.enabled) return next();
    res.status(403).json({ error: 'Turn on the owner login to use backups here.', code: 'login_disabled' });
  });

  router.get('/', (req, res) => {
    res.json({ backups: backup.listBackups(env).map((b) => ({ file: b.file, app: b.app, bytes: b.bytes, created_at: b.created_at, before_restore: b.beforeRestore })) });
  });

  router.post('/', async (req, res, next) => {
    try {
      const done = await backup.backupAll({ env });
      res.status(201).json({ saved: done.map((d) => ({ file: path.basename(d.file), app: d.app, bytes: d.bytes, counts: d.counts })) });
    } catch (err) { next(err); }
  });

  router.get('/:file', (req, res) => {
    const known = backup.listBackups(env).find((b) => b.file === req.params.file); // exact names only: no path tricks
    if (!known) return res.status(404).json({ error: 'No such backup.' });
    res.download(path.join(backup.backupDir(env), known.file), known.file, { headers: { 'Cache-Control': 'no-store' } });
  });

  return router;
};
