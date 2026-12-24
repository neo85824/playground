/** Adding many cards to a deck at once. */
const db = require('./db');

/** Two rows are the same card when both sides are, spaces around them aside. */
const cardKey = (word, translation) => JSON.stringify([String(word).trim(), String(translation).trim()]);

const keysInDeck = (deckId) => new Set(db.prepare('SELECT word, translation FROM cards WHERE deck_id = ?').all(deckId)
  .map((card) => cardKey(card.word, card.translation)));

/**
 * Adds rows ({ word, translation }) after the cards already in the deck: all of them, or none if one fails.
 * With skipDuplicates, a row that is already in the deck, or earlier in the list, is left out.
 */
const addCards = (deckId, rows, { skipDuplicates = false } = {}) => db.transaction(() => {
  const seen = skipDuplicates ? keysInDeck(deckId) : null;
  const insert = db.prepare('INSERT INTO cards (deck_id, word, translation, position) VALUES (?, ?, ?, ?)');
  let position = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 FROM cards WHERE deck_id = ?').pluck().get(deckId);
  const ids = [];
  let skipped = 0;
  for (const { word, translation } of rows) {
    if (seen) {
      const key = cardKey(word, translation);
      if (seen.has(key)) {
        skipped += 1;
        continue;
      }
      seen.add(key);
    }
    ids.push(insert.run(deckId, word, translation, position++).lastInsertRowid);
  }
  return { imported: ids.length, skipped, ids };
}).immediate();

module.exports = { addCards, cardKey, keysInDeck };
