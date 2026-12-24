/**
 * Deleting cards and decks in a way that can be taken back. What a delete answers with is everything that
 * is needed to put the rows back as they were: same ids, same schedule, and the learn and quiz records
 * that pointed at them (the database empties those links when their card or deck goes).
 */
const db = require('./db');
const { exists } = require('./checks');

const columnsOf = (table) => db.pragma(`table_info(${table})`).map((column) => column.name);
const CARD_COLUMNS = columnsOf('cards');
const DECK_COLUMNS = columnsOf('decks');

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isId = (value) => Number.isSafeInteger(value) && value > 0;
const isIds = (value) => value === undefined || (Array.isArray(value) && value.every(isId));
// What a column can hold. Restoring puts back what was there, including what would be refused today.
const isStored = (value) => value === undefined || value === null || typeof value === 'string' || Number.isFinite(value);

const isCard = (card) => isObject(card) && isId(card.id) && typeof card.word === 'string' && typeof card.translation === 'string'
  && CARD_COLUMNS.every((column) => isStored(card[column])) && isIds(card.learn_ids);

/** Inserts the columns that are given; the others get their defaults. */
function insert(table, columns, row) {
  const given = columns.filter((column) => row[column] !== undefined);
  db.prepare(`INSERT INTO ${table} (${given}) VALUES (${given.map((column) => `@${column}`)})`).run(row);
}

/** Points records that lost their link back at `id`. One that has a link is left alone. */
function relink(table, column, ids = [], id) {
  const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ? AND ${column} IS NULL`);
  for (const record of ids) update.run(id, record);
}

function learnIdsByCard(where, value) {
  const rows = db.prepare(`SELECT id, card_id FROM learn_sessions WHERE ${where}`).all(value);
  const byCard = new Map();
  for (const { id, card_id: card } of rows) byCard.set(card, [...(byCard.get(card) || []), id]);
  return byCard;
}

const withLearnIds = (cards, byCard) => cards.map((card) => ({ ...card, learn_ids: byCard.get(card.id) || [] }));

/** Deletes the cards with these ids, those that exist, and returns them. */
const deleteCards = db.transaction((ids) => {
  const find = db.prepare('SELECT * FROM cards WHERE id = ?');
  const cards = [...new Set(ids)].map((id) => find.get(id)).filter(Boolean);
  const learnIds = learnIdsByCard('card_id IN (SELECT value FROM json_each(?))', JSON.stringify(cards.map((c) => c.id)));
  const remove = db.prepare('DELETE FROM cards WHERE id = ?');
  for (const card of cards) remove.run(card.id);
  return withLearnIds(cards, learnIds);
});

/** Inserts each card that is not there, and returns how many that was. */
function putBack(cards) {
  const present = db.prepare('SELECT 1 FROM cards WHERE id = ?');
  let restored = 0;
  for (const card of cards) {
    if (present.get(card.id)) continue;
    insert('cards', CARD_COLUMNS, card);
    relink('learn_sessions', 'card_id', card.learn_ids, card.id);
    restored += 1;
  }
  return restored;
}

/** Puts deleted cards back. { restored } or, with nothing changed, { error }. */
const restoreCards = db.transaction((cards) => {
  if (!Array.isArray(cards) || !cards.every(isCard)) return { error: 'cards must be the cards a delete answered with' };
  if (!cards.every((card) => exists('decks', card.deck_id))) return { error: 'Their deck no longer exists.' };
  return { restored: putBack(cards) };
});

/** Deletes a deck with its cards and returns all of it, or null for an unknown id. */
const deleteDeck = db.transaction((id) => {
  const deck = db.prepare('SELECT * FROM decks WHERE id = ?').get(id);
  if (!deck) return null;
  const cards = db.prepare('SELECT * FROM cards WHERE deck_id = ? ORDER BY position, id').all(deck.id);
  const idsIn = (table) => db.prepare(`SELECT id FROM ${table} WHERE deck_id = ?`).pluck().all(deck.id);
  const full = {
    ...deck,
    cards: withLearnIds(cards, learnIdsByCard('card_id IN (SELECT id FROM cards WHERE deck_id = ?)', deck.id)),
    history: { learn_ids: idsIn('learn_sessions'), quiz_ids: idsIn('quiz_results') },
  };
  db.prepare('DELETE FROM decks WHERE id = ?').run(deck.id);
  return full;
});

const isDeck = (deck) => isObject(deck) && isId(deck.id) && typeof deck.name === 'string'
  && DECK_COLUMNS.every((column) => isStored(deck[column]))
  && Array.isArray(deck.cards) && deck.cards.every((card) => isObject(card) && isCard({ ...card, deck_id: deck.id }))
  && (deck.history === undefined || (isObject(deck.history) && isIds(deck.history.learn_ids) && isIds(deck.history.quiz_ids)));

/**
 * Puts a deleted deck back with its cards. { created } says whether it was missing; a deck that is there
 * is not touched. { error } when this is not a deck, with nothing changed.
 */
const restoreDeck = db.transaction((deck) => {
  if (!isDeck(deck)) return { error: 'deck must be the deck a delete answered with' };
  if (exists('decks', deck.id)) return { created: false };
  insert('decks', DECK_COLUMNS, {
    ...deck,
    folder_id: exists('folders', deck.folder_id) ? deck.folder_id : null, // deleted meanwhile
    user_id: exists('users', deck.user_id) ? deck.user_id : null,
  });
  putBack(deck.cards.map((card) => ({ ...card, deck_id: deck.id })));
  relink('learn_sessions', 'deck_id', deck.history?.learn_ids, deck.id);
  relink('quiz_results', 'deck_id', deck.history?.quiz_ids, deck.id);
  return { created: true };
});

module.exports = { deleteCards, restoreCards, deleteDeck, restoreDeck };
