const express = require('express');
const db = require('../db');
const { today, addDays } = require('../day');
const { isText, absent, scheduleError } = require('../checks');
const { gradeCard, withIntervals } = require('../sm2');
const { deleteCards, restoreCards } = require('../restore');

const router = express.Router();

router.post('/bulk-delete', (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || !ids.every(Number.isSafeInteger)) return res.status(400).json({ error: 'ids must be a list of card ids' });
  const cards = deleteCards.immediate(ids);
  res.json({ deleted: cards.length, cards });
});

router.post('/restore', (req, res) => {
  const { restored, error } = restoreCards.immediate(req.body.cards);
  if (error) return res.status(400).json({ error });
  res.json({ restored });
});

const SCHEDULE_FIELDS = ['ease_factor', 'interval_days', 'repetitions', 'due_date'];
const sameSchedule = (a, b) => SCHEDULE_FIELDS.every((field) => (a[field] ?? null) === (b[field] ?? null));
const isGrade = (value) => Number.isInteger(value) && value >= 0 && value <= 5;

/**
 * Whether the card is where grading `from` leaves it. The due date aside: it depends on the day.
 * A grade given before Hard and Easy had their own intervals left the card at Good's interval, and can
 * still be taken back.
 */
function isResultOf(card, from, quality) {
  const result = gradeCard(from, quality);
  const intervals = [result.intervalDays];
  if (quality >= 3) intervals.push(gradeCard(from, 4).intervalDays);
  return card.repetitions === result.repetitions && card.ease_factor === result.easeFactor
    && intervals.includes(card.interval_days);
}

/** The latest record of this card, if any, and whether it is of this grade given to this schedule. */
const latestRecord = (id) => db.prepare('SELECT quality, "before" FROM review_log WHERE card_id = ? ORDER BY id DESC LIMIT 1').get(id);
const records = (log, from, quality) => log.quality === quality && sameSchedule(JSON.parse(log.before), from);

const CHANGED = { error: 'this card has been reviewed since', code: 'changed' };

router.put('/:id', (req, res) => {
  const { word, translation, position, ease_factor, interval_days, repetitions, due_date, graded } = req.body;
  const card = db.prepare('SELECT * FROM cards WHERE id = ?').get(req.params.id);
  if (!card) return res.status(404).json({ error: 'card not found' });
  if ([word, translation].some((text) => !absent(text) && !isText(text))) {
    return res.status(400).json({ error: 'word and translation cannot be empty' });
  }
  const error = scheduleError(req.body);
  if (error) return res.status(400).json({ error });
  if (graded !== undefined && !(isGrade(graded) && SCHEDULE_FIELDS.every((field) => req.body[field] !== undefined))) {
    return res.status(400).json({ error: 'graded must be 0–5 and come with the whole schedule to go back to' });
  }
  const outcome = save.immediate(req.params.id, req.body, () => db.prepare(`UPDATE cards SET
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
  if (outcome === 'changed') return res.status(409).json(CHANGED);
  res.json(withIntervals(db.prepare('SELECT * FROM cards WHERE id = ?').get(req.params.id)));
});

/**
 * An edit and, when it takes back a grade, the removal of that grade's record: both or neither.
 * With `graded`, the body holds the schedule from before that grade, and the grade is only taken back while
 * the card is still where that grade put it.
 */
const save = db.transaction((id, body, update) => {
  const undoReview = body.undo_review === true;
  if (undoReview && body.graded !== undefined) {
    const card = db.prepare('SELECT * FROM cards WHERE id = ?').get(id);
    if (sameSchedule(card, body)) return 'already'; // taken back before, and the reply was lost
    const log = latestRecord(card.id);
    if (!isResultOf(card, body, body.graded) || (log && !records(log, body, body.graded))) return 'changed';
  }
  update();
  if (undoReview) {
    db.prepare('DELETE FROM review_log WHERE id = (SELECT MAX(id) FROM review_log WHERE card_id = ?)').run(id);
  }
  return 'saved';
});

router.delete('/:id', (req, res) => {
  const result = db.prepare('DELETE FROM cards WHERE id = ?').run(req.params.id);
  if (result.changes === 0) return res.status(404).json({ error: 'card not found' });
  res.json({ deleted: req.params.id });
});

// SM-2 review: quality 0–5 (0-2 = fail, 3-5 = pass). `from`, the schedule the page saw, is optional.
router.post('/:id/review', (req, res) => {
  const { quality, from } = req.body;
  if (!isGrade(quality)) {
    return res.status(400).json({ error: 'quality must be 0–5' });
  }
  if (from !== undefined && (typeof from !== 'object' || from === null || scheduleError(from))) {
    return res.status(400).json({ error: 'from must be the schedule of the card' });
  }
  const { card, changed } = grade.immediate(req.params.id, quality, from);
  if (!card) return res.status(404).json({ error: 'card not found' });
  if (changed) return res.status(409).json({ ...CHANGED, card: withIntervals(card) });
  res.json({ ...withIntervals(card), nextReview: card.due_date });
});

/**
 * Schedules the card and records the grade. Returns { card } as it now is, without a card for an unknown id.
 * If the card is no longer at `from`, nothing is written: the same request again gets the card as that left
 * it, anything else is { changed: true }.
 */
const grade = db.transaction((id, quality, from) => {
  const card = db.prepare('SELECT * FROM cards WHERE id = ?').get(id);
  if (!card) return {};
  if (from && !sameSchedule(card, from)) {
    const log = latestRecord(card.id);
    return { card, changed: !(log && records(log, from, quality) && isResultOf(card, from, quality)) };
  }

  const { repetitions, easeFactor, intervalDays } = gradeCard(card, quality);

  const dueDate = addDays(today(), intervalDays);

  db.prepare(
    'UPDATE cards SET repetitions = ?, ease_factor = ?, interval_days = ?, due_date = ? WHERE id = ?'
  ).run(repetitions, easeFactor, intervalDays, dueDate, card.id);

  const before = JSON.stringify({
    ease_factor: card.ease_factor, interval_days: card.interval_days, repetitions: card.repetitions, due_date: card.due_date,
  });
  db.prepare('INSERT INTO review_log (card_id, deck_id, quality, reviewed_at, "before") VALUES (?, ?, ?, ?, ?)')
    .run(card.id, card.deck_id, quality, new Date().toISOString(), before);

  return { card: db.prepare('SELECT * FROM cards WHERE id = ?').get(card.id) };
});

module.exports = router;
