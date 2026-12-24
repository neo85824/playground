const express = require('express');
const db = require('../db');
const scheduler = require('../scheduler');
const discord = require('../discord');
const history = require('../history');
const { parseReminder, sameTime } = require('../validate');

const router = express.Router();

const STATUSES = ['pending', 'sent', 'cancelled'];

router.get('/', (req, res) => {
  const status = req.query.status || null;
  if (status !== null && !STATUSES.includes(status)) {
    return res.status(400).json({ error: 'status must be pending, sent or cancelled' });
  }
  const rows = db.prepare(`
    SELECT * FROM notifications WHERE @status IS NULL OR status = @status ORDER BY
      CASE status WHEN 'pending' THEN 0 WHEN 'sent' THEN 1 ELSE 2 END,
      next_fire_at ASC
  `).all({ status });
  res.json(rows);
});

router.get('/history', (req, res) => {
  const page = history.list(req.query);
  if (page.error) return res.status(400).json({ error: page.error });
  res.json(page);
});

router.get('/status', (req, res) => {
  res.json({
    now: new Date(Date.now()).toISOString(),
    timezone: 'Asia/Taipei',
    scheduler: scheduler.state(),
    discord: { configured: discord.configured(), ...history.latest() },
  });
});

router.post('/', (req, res) => {
  const { values, error } = parseReminder(req.body);
  if (error) return res.status(400).json({ error });

  const result = db.prepare(`
    INSERT INTO notifications (title, message, scheduled_at, repeat_interval_min, priority, next_fire_at)
    VALUES (@title, @message, @scheduled_at, @repeat_interval_min, @priority, @scheduled_at)
  `).run(values);

  res.status(201).json(db.prepare('SELECT * FROM notifications WHERE id = ?').get(result.lastInsertRowid));
});

router.patch('/:id', (req, res) => {
  const n = db.prepare('SELECT * FROM notifications WHERE id = ?').get(req.params.id);
  if (!n) return res.status(404).json({ error: 'not found' });

  const { values, error } = parseReminder(req.body, { partial: true });
  if (error) return res.status(400).json({ error });

  // The edit form sends the time back even when only the text changed. Only a different time may move the
  // next send (of a repeating one) or bring a sent one back to life.
  const moved = values.scheduled_at !== undefined && !sameTime(values.scheduled_at, n.scheduled_at);
  if (!moved) delete values.scheduled_at;
  const row = { ...n, ...values };
  if (moved) row.next_fire_at = row.scheduled_at;
  if (moved || n.status !== 'sent') row.status = 'pending';

  db.prepare(`
    UPDATE notifications
    SET title = @title, message = @message, scheduled_at = @scheduled_at, repeat_interval_min = @repeat_interval_min,
        priority = @priority, next_fire_at = @next_fire_at, status = @status,
        attempts = 0, last_error = NULL, retry_at = NULL, retry_for = NULL
    WHERE id = @id
  `).run(row);

  res.json(db.prepare('SELECT * FROM notifications WHERE id = ?').get(req.params.id));
});

router.delete('/:id', (req, res) => {
  const result = db.prepare(`
    UPDATE notifications SET status = 'cancelled' WHERE id = ?
  `).run(req.params.id);
  if (result.changes === 0) return res.status(404).json({ error: 'not found' });
  res.json({ cancelled: req.params.id });
});

router.post('/:id/restore', (req, res) => {
  let scheduledAt = req.body?.scheduled_at || undefined;
  if (scheduledAt !== undefined) {
    const { values, error } = parseReminder({ scheduled_at: scheduledAt }, { partial: true });
    if (error) return res.status(400).json({ error });
    scheduledAt = values.scheduled_at;
  }
  const row = scheduler.restore.immediate(req.params.id, scheduledAt);
  if (row === null) return res.status(404).json({ error: 'not found' });
  if (row === false) return res.status(409).json({ error: 'Its time has passed. Choose a new time.', code: 'time_passed' });
  res.json(row);
});

router.post('/:id/fire', async (req, res, next) => {
  try {
    if (!(await scheduler.sendNow(req.params.id))) return res.status(404).json({ error: 'not found' });
    res.json({ fired: true });
  } catch (err) {
    if (!err.fromDiscord) return next(err); // our own problem, not Discord's
    res.status(502).json({ error: discord.describe(err), code: discord.code(err) });
  }
});

module.exports = router;
