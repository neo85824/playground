/** The record of each grade, which the summary, the streak and Undo are built on. */
const { api, db, newDeck, newCard, clear } = require('../../../../server/tests/support/flashcard-api');
const { freezeDate } = require('../../../../server/tests/support/characterization');

const log = () => db.prepare('SELECT * FROM review_log ORDER BY id').all();
const review = (card, quality) => api.post(`/api/cards/${card.id}/review`).send({ quality });
const schedule = ({ ease_factor, interval_days, repetitions, due_date }) => ({ ease_factor, interval_days, repetitions, due_date });
const newCardIn = async () => newCard((await newDeck()).id);

beforeEach(() => { clear(); db.exec('DELETE FROM review_log'); });
afterEach(() => jest.useRealTimers());

test('each grade is recorded with the schedule the card had before it', async () => {
  const card = await newCardIn();
  freezeDate('2027-03-11T09:30:00+08:00');
  const first = (await review(card, 4)).body;
  await review(card, 1);
  expect(log()).toMatchObject([
    { card_id: card.id, deck_id: card.deck_id, quality: 4, reviewed_at: '2027-03-11T01:30:00.000Z' },
    { card_id: card.id, deck_id: card.deck_id, quality: 1 },
  ]);
  expect(log().map((row) => JSON.parse(row.before))).toEqual([schedule(card), schedule(first)]);
});

test('a refused grade is not recorded', async () => {
  const card = await newCardIn();
  await review(card, 9);
  await review({ id: 999999 }, 4);
  expect(log()).toEqual([]);
});

test('undo_review puts the schedule back and takes away the last record of that card only', async () => {
  const [card, other] = [await newCardIn(), await newCardIn()];
  const first = (await review(card, 4)).body;
  await review(card, 5);
  await review(other, 3);
  const res = await api.put(`/api/cards/${card.id}`).send({ ...schedule(first), undo_review: true });
  expect(res.body).toMatchObject(schedule(first));
  expect(log().map((row) => [row.card_id, row.quality])).toEqual([[card.id, 4], [other.id, 3]]);
});

test('an edit without undo_review, or a refused one, leaves the records alone', async () => {
  const card = await newCardIn();
  await review(card, 4);
  await api.put(`/api/cards/${card.id}`).send(schedule(card));
  await api.put(`/api/cards/${card.id}`).send({ word: 'x', undo_review: 'yes' });
  await api.put(`/api/cards/${card.id}`).send({ due_date: 'never', undo_review: true });
  expect(log()).toHaveLength(1);
});

test('the records stay when the card or the whole deck is deleted', async () => {
  const [card, other] = [await newCardIn(), await newCardIn()];
  await review(card, 4);
  await review(other, 4);
  await api.delete(`/api/cards/${card.id}`);
  await api.delete(`/api/decks/${other.deck_id}`);
  expect(log().map((row) => row.card_id)).toEqual([card.id, other.id]);
});

test('a database from before the rebuild opens with every row unchanged', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const Database = require('better-sqlite3');
  const { seed } = require('../../../../e2e/support/seed.cjs');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-log-'));
  const { FLASHCARD_DB_PATH: file } = seed(dir);
  const old = new Database(file);
  old.exec(`INSERT INTO users (username, password) VALUES ('u', 'hash');
    INSERT INTO learn_sessions (user_id, deck_id, card_id, knew_it, created_at) VALUES (1, 1, 1, 1, '2026-01-02 03:04:05'), (NULL, 1, 2, 0, '2026-01-02 03:05:00');
    INSERT INTO quiz_results (deck_id, score, total, mode) VALUES (1, 7, 10, 'typed');`);
  const tables = ['users', 'folders', 'decks', 'cards', 'learn_sessions', 'quiz_results'];
  const everything = (database) => Object.fromEntries(tables.map((t) => [t, database.prepare(`SELECT * FROM ${t} ORDER BY id`).all()]));
  const before = everything(old);
  old.close();

  const previous = process.env.FLASHCARD_DB_PATH;
  process.env.FLASHCARD_DB_PATH = file;
  try {
    jest.isolateModules(() => {
      for (let i = 0; i < 2; i++) {
        jest.resetModules();
        const opened = require('../db');
        expect(everything(opened)).toEqual(before);
        expect(opened.prepare('SELECT COUNT(*) FROM review_log').pluck().get()).toBe(0);
        opened.close();
      }
    });
  } finally {
    process.env.FLASHCARD_DB_PATH = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
