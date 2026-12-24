/**
 * How much JSON each address takes. Putting a deleted deck back sends all of it, and adding cards in bulk
 * sends thousands; everything else keeps Express's small default. A body is read once, by the first that
 * matches.
 */
const express = require('express');

module.exports = [
  express.Router()
    .use(['/api/decks/restore', '/api/cards/restore'], express.json({ limit: '32mb' }))
    .use(['/api/decks', '/api/cards'], express.json({ limit: '6mb' })),
  express.json(),
];
