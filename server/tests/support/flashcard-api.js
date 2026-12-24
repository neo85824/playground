/** The flashcard API on an in-memory database, plus shortcuts for setting up decks and cards over HTTP. */
process.env.FLASHCARD_DB_PATH = ':memory:';

const request = require('supertest');
const { appWith } = require('./characterization');

const backend = '../../../apps/flashcard/backend';
const db = require(`${backend}/db`);
const app = appWith({
  '/api/auth': require(`${backend}/routes/auth`),
  '/api/folders': require(`${backend}/routes/folders`),
  '/api/decks': require(`${backend}/routes/decks`),
  '/api/cards': require(`${backend}/routes/cards`),
  '/api/sessions': require(`${backend}/routes/sessions`),
  '/api/study': require(`${backend}/routes/study`),
});
const api = request(app);

async function created(req) {
  const res = await req;
  if (res.status !== 201) throw new Error(`setup failed: ${res.status} ${res.text}`);
  return res.body;
}

module.exports = {
  api,
  db,
  newFolder: (name = 'Folder') => created(api.post('/api/folders').send({ name })),
  newDeck: (fields = {}) => created(api.post('/api/decks').send({ name: 'Deck', ...fields })),
  newCard: (deckId, fields = {}) => created(api.post(`/api/decks/${deckId}/cards`).send({ word: '犬', translation: '狗', ...fields })),
  cardsOf: async (deckId) => (await api.get(`/api/decks/${deckId}/cards`)).body,
  learn: (deckId, cardId, knewIt) => created(api.post('/api/sessions/learn').send({ deck_id: deckId, card_id: cardId, knew_it: knewIt })),
  /** Drops everything, so each test can assert on whole lists. */
  clear: () => db.exec('DELETE FROM learn_sessions; DELETE FROM quiz_results; DELETE FROM cards; DELETE FROM decks; DELETE FROM folders; DELETE FROM users'),
};
