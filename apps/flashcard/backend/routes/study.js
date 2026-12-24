/** What there is to study across all decks. */
const express = require('express');
const db = require('../db');
const { today, addDays } = require('../day');
const { withIntervals } = require('../sm2');
const { queryCount } = require('../checks');

const router = express.Router();
const DAYS_SHOWN = 14;

router.get('/summary', (req, res) => {
  const day = today();
  const totals = db.prepare(`
    SELECT COUNT(CASE WHEN due_date <= @day THEN 1 END) AS due,
           COUNT(CASE WHEN due_date IS NULL THEN 1 END) AS new,
           MIN(CASE WHEN due_date > @day THEN due_date END) AS next_due_date
    FROM cards
  `).get({ day });

  // Taipei is UTC+8 all year.
  const graded = new Map(db.prepare("SELECT date(reviewed_at, '+8 hours'), COUNT(*) FROM review_log GROUP BY 1").raw().all());
  let streak = 0;
  // Today counts once something is graded; until then the streak stands as it was last night.
  for (let at = graded.has(day) ? day : addDays(day, -1); graded.has(at); at = addDays(at, -1)) streak += 1;
  const days = Array.from({ length: DAYS_SHOWN }, (_, i) => addDays(day, i - DAYS_SHOWN + 1))
    .map((date) => ({ date, count: graded.get(date) || 0 }));

  res.json({ today: day, ...totals, reviewed_today: graded.get(day) || 0, streak_days: streak, days });
});

router.get('/queue', (req, res) => {
  const limit = queryCount(req.query.limit, 20);
  const newLimit = queryCount(req.query.new_limit, 10);
  if (limit === null || newLimit === null) return res.status(400).json({ error: 'limit and new_limit must be whole numbers from 0 to 1000' });

  const day = today();
  const select = 'SELECT c.*, d.name AS deck_name FROM cards c JOIN decks d ON d.id = c.deck_id';
  const reviews = db.prepare(`${select} WHERE c.due_date <= ? ORDER BY c.due_date, c.id LIMIT ?`).all(day, limit);
  const fresh = db.prepare(`${select} WHERE c.due_date IS NULL ORDER BY c.deck_id, c.position, c.id LIMIT ?`)
    .all(Math.min(newLimit, limit - reviews.length));
  const totals = db.prepare(`SELECT COUNT(CASE WHEN due_date <= ? THEN 1 END) AS due_total,
    COUNT(CASE WHEN due_date IS NULL THEN 1 END) AS new_total FROM cards`).get(day);

  res.json({ cards: [...reviews, ...fresh].map(withIntervals), ...totals });
});

module.exports = router;
