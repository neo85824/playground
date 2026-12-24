const express = require('express');
const db = require('../db');
const { send } = require('../discord');
const { parseReminder, sameTime } = require('../validate');

const router = express.Router();

router.get('/', (req, res) => {
  const rows = db.prepare(`
    SELECT * FROM notifications ORDER BY
      CASE status WHEN 'pending' THEN 0 WHEN 'sent' THEN 1 ELSE 2 END,
      next_fire_at ASC
  `).all();
  res.json(rows);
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
        priority = @priority, next_fire_at = @next_fire_at, status = @status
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

router.post('/:id/fire', async (req, res) => {
  const n = db.prepare('SELECT * FROM notifications WHERE id = ?').get(req.params.id);
  if (!n) return res.status(404).json({ error: 'not found' });

  try {
    await send(n.title, n.message);
    db.prepare(`UPDATE notifications SET last_sent_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?`).run(n.id);
    res.json({ fired: true });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

module.exports = router;
