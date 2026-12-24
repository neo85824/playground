const express = require('express');
const db = require('../db');
const { today, addDays } = require('../day');
const { isText, absent, scheduleError } = require('../checks');

const router = express.Router();

function sm2(quality, repetitions, easeFactor, intervalDays) {
  let reps = repetitions;
  let ef = easeFactor;
  let interval = intervalDays;

  if (quality >= 3) {
    if (reps === 0) interval = 1;
    else if (reps === 1) interval = 6;
    else interval = Math.round(interval * ef);
    reps++;
  } else {
    reps = 0;
    interval = 1;
  }

  ef = ef + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02));
  ef = Math.max(1.3, Math.round(ef * 1000) / 1000);

  return { repetitions: reps, easeFactor: ef, intervalDays: interval };
}

router.put('/:id', (req, res) => {
  const { word, translation, position, ease_factor, interval_days, repetitions, due_date } = req.body;
  const card = db.prepare('SELECT * FROM cards WHERE id = ?').get(req.params.id);
  if (!card) return res.status(404).json({ error: 'card not found' });
  if ([word, translation].some((text) => !absent(text) && !isText(text))) {
    return res.status(400).json({ error: 'word and translation cannot be empty' });
  }
  const error = scheduleError(req.body);
  if (error) return res.status(400).json({ error });
  save.immediate(req.params.id, req.body.undo_review === true, () => db.prepare(`UPDATE cards SET
      word = ?, translation = ?, position = ?,
      ease_factor = ?, interval_days = ?, repetitions = ?, due_date = ?
    WHERE id = ?`).run(
    word ?? card.word,
    translation ?? card.translation,
    position !== undefined ? position : card.position,
    ease_factor !== undefined ? ease_factor : card.ease_factor,
    interval_days !== undefined ? interval_days : card.interval_days,
    repetitions !== undefined ? repetitions : card.repetitions,
    due_date !== undefined ? due_date : card.due_date,
    req.params.id
  ));
  res.json(db.prepare('SELECT * FROM cards WHERE id = ?').get(req.params.id));
});

/** An edit and, when it takes back a grade, the removal of that grade's record: both or neither. */
const save = db.transaction((id, undoReview, update) => {
  update();
  if (undoReview) {
    db.prepare('DELETE FROM review_log WHERE id = (SELECT MAX(id) FROM review_log WHERE card_id = ?)').run(id);
  }
});

router.delete('/:id', (req, res) => {
  const result = db.prepare('DELETE FROM cards WHERE id = ?').run(req.params.id);
  if (result.changes === 0) return res.status(404).json({ error: 'card not found' });
  res.json({ deleted: req.params.id });
});

// SM-2 review: quality 0–5 (0-2 = fail, 3-5 = pass)
router.post('/:id/review', (req, res) => {
  const { quality } = req.body;
  if (!Number.isInteger(quality) || quality < 0 || quality > 5) {
    return res.status(400).json({ error: 'quality must be 0–5' });
  }
  const card = grade.immediate(req.params.id, quality);
  if (!card) return res.status(404).json({ error: 'card not found' });
  res.json({ ...card, nextReview: card.due_date });
});

/** Schedules the card and records the grade. Returns the card as it now is, or null for an unknown id. */
const grade = db.transaction((id, quality) => {
  const card = db.prepare('SELECT * FROM cards WHERE id = ?').get(id);
  if (!card) return null;

  const { repetitions, easeFactor, intervalDays } = sm2(
    quality,
    card.repetitions ?? 0,
    card.ease_factor ?? 2.5,
    card.interval_days ?? 0
  );

  const dueDate = addDays(today(), intervalDays);

  db.prepare(
    'UPDATE cards SET repetitions = ?, ease_factor = ?, interval_days = ?, due_date = ? WHERE id = ?'
  ).run(repetitions, easeFactor, intervalDays, dueDate, card.id);

  const before = JSON.stringify({
    ease_factor: card.ease_factor, interval_days: card.interval_days, repetitions: card.repetitions, due_date: card.due_date,
  });
  db.prepare('INSERT INTO review_log (card_id, deck_id, quality, reviewed_at, "before") VALUES (?, ?, ?, ?, ?)')
    .run(card.id, card.deck_id, quality, new Date().toISOString(), before);

  return db.prepare('SELECT * FROM cards WHERE id = ?').get(card.id);
});

module.exports = router;
