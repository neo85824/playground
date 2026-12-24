const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const { today } = require('../day');
const { isText, absent, exists, isOptionalRef, queryCount } = require('../checks');
const { withIntervals } = require('../sm2');
const { ENCODINGS, parseCards, previewFor, addCards } = require('../importCards');
const { deleteDeck, restoreDeck } = require('../restore');

const router = express.Router();

const upload = multer({
  dest: path.join(__dirname, '../uploads/'),
  limits: { fileSize: 5 * 1024 * 1024 },
});

/** Decks with their counts: all of them, or those that match `where`. */
function decksWithCounts(where, params = {}) {
  return db.prepare(`
    SELECT d.*, COUNT(c.id) AS card_count,
      COUNT(CASE WHEN c.due_date <= @today THEN 1 END) AS due_count,
      COUNT(CASE WHEN c.id IS NOT NULL AND c.due_date IS NULL THEN 1 END) AS new_count,
      MIN(CASE WHEN c.due_date > @today THEN c.due_date END) AS next_due_date,
      (SELECT strftime('%Y-%m-%dT%H:%M:%SZ', MAX(at)) FROM (
        SELECT MAX(datetime(reviewed_at)) AS at FROM review_log WHERE deck_id = d.id
        UNION ALL SELECT MAX(datetime(created_at)) FROM learn_sessions WHERE deck_id = d.id
        UNION ALL SELECT MAX(datetime(created_at)) FROM quiz_results WHERE deck_id = d.id
      )) AS last_studied_at
    FROM decks d
    LEFT JOIN cards c ON c.deck_id = d.id
    ${where}
    GROUP BY d.id ORDER BY d.created_at DESC, d.id DESC
  `).all({ ...params, today: today() });
}

const cardsOf = (deckId) => db.prepare('SELECT * FROM cards WHERE deck_id = ? ORDER BY position, id').all(deckId);

router.get('/', (req, res) => {
  const { folder_id } = req.query;
  if (folder_id === undefined) return res.json(decksWithCounts(''));
  if (typeof folder_id !== 'string') return res.status(400).json({ error: 'folder_id must be one folder' });
  if (folder_id === 'null') return res.json(decksWithCounts('WHERE d.folder_id IS NULL'));
  res.json(decksWithCounts('WHERE d.folder_id = @folder', { folder: folder_id }));
});

/** One deck with its counts and cards, or undefined. */
function fullDeck(id) {
  const [deck] = decksWithCounts('WHERE d.id = @id', { id });
  return deck && { ...deck, cards: cardsOf(deck.id).map(withIntervals) };
}

router.get('/:id', (req, res) => {
  const deck = fullDeck(req.params.id);
  if (!deck) return res.status(404).json({ error: 'deck not found' });
  res.json(deck);
});

router.post('/restore', (req, res) => {
  const { created, error } = restoreDeck.immediate(req.body.deck);
  if (error) return res.status(400).json({ error });
  res.status(created ? 201 : 200).json(fullDeck(req.body.deck.id));
});

/** A sentence about a deck's description or folder that cannot be stored, or null. */
function deckError({ description, folder_id }) {
  if (!absent(description) && typeof description !== 'string') return 'description must be text';
  if (!isOptionalRef('folders', folder_id)) return 'That folder no longer exists.';
  return null;
}

router.post('/', (req, res) => {
  const { name, description, folder_id, user_id } = req.body;
  if (!isText(name)) return res.status(400).json({ error: 'name required' });
  const error = deckError(req.body) || (isOptionalRef('users', user_id) ? null : 'No such user.');
  if (error) return res.status(400).json({ error });
  const result = db.prepare(
    'INSERT INTO decks (name, description, folder_id, user_id) VALUES (?, ?, ?, ?)'
  ).run(name, description || null, folder_id || null, user_id || null);
  res.status(201).json(db.prepare('SELECT * FROM decks WHERE id = ?').get(result.lastInsertRowid));
});

router.put('/:id', (req, res) => {
  const { name, description, folder_id } = req.body;
  const deck = db.prepare('SELECT * FROM decks WHERE id = ?').get(req.params.id);
  if (!deck) return res.status(404).json({ error: 'deck not found' });
  if (!absent(name) && !isText(name)) return res.status(400).json({ error: 'name cannot be empty' });
  const error = deckError(req.body);
  if (error) return res.status(400).json({ error });
  db.prepare('UPDATE decks SET name = ?, description = ?, folder_id = ? WHERE id = ?').run(
    name ?? deck.name,
    description !== undefined ? description : deck.description,
    folder_id !== undefined ? (folder_id || null) : deck.folder_id,
    req.params.id
  );
  res.json(db.prepare('SELECT * FROM decks WHERE id = ?').get(req.params.id));
});

router.delete('/:id', (req, res) => {
  const deck = deleteDeck.immediate(req.params.id);
  if (!deck) return res.status(404).json({ error: 'deck not found' });
  res.json({ deleted: req.params.id, deck });
});

router.get('/:id/cards', (req, res) => {
  const cards = db.prepare('SELECT * FROM cards WHERE deck_id = ? ORDER BY position, id').all(req.params.id);
  res.json(cards);
});

router.post('/:id/cards', (req, res) => {
  const { word, translation, position } = req.body;
  if (!isText(word) || !isText(translation)) return res.status(400).json({ error: 'word and translation required' });
  if (!absent(position) && !Number.isInteger(position)) return res.status(400).json({ error: 'position must be a whole number' });
  if (!exists('decks', req.params.id)) return res.status(404).json({ error: 'deck not found' });
  let pos = position;
  if (absent(pos)) {
    pos = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM cards WHERE deck_id = ?')
      .get(req.params.id).next;
  }
  const result = db.prepare(
    'INSERT INTO cards (deck_id, word, translation, position) VALUES (?, ?, ?, ?)'
  ).run(req.params.id, word, translation, pos);
  res.status(201).json(db.prepare('SELECT * FROM cards WHERE id = ?').get(result.lastInsertRowid));
});

const BULK_MAX = 5000;

router.post('/:id/cards/bulk', (req, res) => {
  const { cards, skip_duplicates: skipDuplicates } = req.body;
  if (!Array.isArray(cards) || cards.length > BULK_MAX) {
    return res.status(400).json({ error: `cards must be a list of at most ${BULK_MAX}` });
  }
  const bad = cards.findIndex((card) => !isText(card?.word) || !isText(card?.translation));
  if (bad !== -1) return res.status(400).json({ error: `Card ${bad + 1} needs a word and a translation.` });
  if (!exists('decks', req.params.id)) return res.status(404).json({ error: 'deck not found' });
  res.status(201).json(addCards(Number(req.params.id), cards, { skipDuplicates: skipDuplicates === true }));
});

/**
 * Reads the uploaded file (or `text`) with the parser and hands the result to `use`. The upload is removed
 * whatever happens. Express 4 does not catch what an async handler throws, so everything is caught here.
 */
async function withParsed(req, res, text, use) {
  const deckId = req.params.id;
  const findDeck = () => db.prepare('SELECT id FROM decks WHERE id = ?').get(deckId);
  try {
    const encoding = req.body?.encoding || undefined;
    if (encoding && !ENCODINGS.includes(encoding)) return res.status(400).json({ error: `encoding must be one of ${ENCODINGS.join(', ')}` });
    if (!findDeck()) return res.status(404).json({ error: 'deck not found' });
    let input = text;
    if (req.file) {
      const chunks = [];
      for await (const chunk of fs.createReadStream(req.file.path)) chunks.push(chunk);
      input = Buffer.concat(chunks);
    }
    const parsed = await parseCards(input, { encoding });
    // The deck may have been deleted while the file was being read.
    if (!findDeck()) return res.status(404).json({ error: 'deck not found' });
    res.json(use(Number(deckId), parsed));
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    console.error(`[Flashcard] import into deck ${deckId} failed:`, err);
    res.status(500).json({ error: 'import failed' });
  } finally {
    if (req.file) fs.rm(req.file.path, { force: true }, () => {});
  }
}

// What an import would do. Takes a file, or { text } as pasted.
router.post('/:id/import/preview', upload.single('file'), (req, res) => {
  const { text } = req.body || {};
  if (!req.file && typeof text !== 'string') return res.status(400).json({ error: 'file or text required' });
  withParsed(req, res, text, previewFor);
});

router.post('/:id/import', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'file required' });
  withParsed(req, res, undefined, (deckId, { rows, skipped }) => {
    const added = addCards(deckId, rows, { skipDuplicates: req.body.skip_duplicates === '1' });
    return { imported: added.imported, skipped: skipped.length + added.skipped };
  });
});

// Cards due for spaced repetition today: reviews, longest overdue first, then the ones never reviewed.
router.get('/:id/due', (req, res) => {
  const limit = queryCount(req.query.limit, -1); // SQLite: no limit
  if (limit === null) return res.status(400).json({ error: 'limit must be a whole number from 0 to 1000' });
  const cards = db.prepare(`
    SELECT * FROM cards
    WHERE deck_id = ? AND (due_date IS NULL OR due_date <= ?)
    ORDER BY due_date IS NULL, due_date, CASE WHEN due_date IS NULL THEN position END, id
    LIMIT ?
  `).all(req.params.id, today(), limit);
  res.json(cards.map(withIntervals));
});

// Export deck as CSV
router.get('/:id/export', (req, res) => {
  const deck = db.prepare('SELECT name FROM decks WHERE id = ?').get(req.params.id);
  if (!deck) return res.status(404).json({ error: 'deck not found' });
  const cards = db.prepare(
    'SELECT word, translation FROM cards WHERE deck_id = ? ORDER BY position, id'
  ).all(req.params.id);
  const csv = [
    'word,translation',
    ...cards.map(c => `"${c.word.replace(/"/g, '""')}","${c.translation.replace(/"/g, '""')}"`)
  ].join('\n');
  const safeName = deck.name.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '');
  const encodedName = encodeURIComponent(deck.name);
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${safeName}.csv"; filename*=UTF-8''${encodedName}.csv`
  );
  res.send(csv);
});

router.get('/:id/progress', (req, res) => {
  const progress = db.prepare(`
    SELECT c.id, c.word, c.translation,
      COUNT(ls.id) as attempts,
      SUM(CASE WHEN ls.knew_it THEN 1 ELSE 0 END) as correct
    FROM cards c
    LEFT JOIN learn_sessions ls ON ls.card_id = c.id
    WHERE c.deck_id = ?
    GROUP BY c.id
  `).all(req.params.id);
  res.json(progress);
});

module.exports = router;
