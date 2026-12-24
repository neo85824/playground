require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const errorHandler = require('./error-handler');
const jsonBodies = require('./body');

require('../apps/notifications/backend/db');
require('../apps/flashcard/backend/db');
const scheduler = require('../apps/notifications/backend/scheduler');
const notificationRoutes = require('../apps/notifications/backend/routes/notifications');
const flashcardAuthRoutes = require('../apps/flashcard/backend/routes/auth');
const flashcardFolderRoutes = require('../apps/flashcard/backend/routes/folders');
const flashcardDeckRoutes = require('../apps/flashcard/backend/routes/decks');
const flashcardCardRoutes = require('../apps/flashcard/backend/routes/cards');
const flashcardSessionRoutes = require('../apps/flashcard/backend/routes/sessions');
const flashcardStudyRoutes = require('../apps/flashcard/backend/routes/study');

const app = express();
const PORT = process.env.PORT || 3002;

app.use(cors());
app.use(jsonBodies);

app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
app.use('/api/notifications', notificationRoutes);
app.use('/api/auth', flashcardAuthRoutes);
app.use('/api/folders', flashcardFolderRoutes);
app.use('/api/decks', flashcardDeckRoutes);
app.use('/api/cards', flashcardCardRoutes);
app.use('/api/sessions', flashcardSessionRoutes);
app.use('/api/study', flashcardStudyRoutes);

const notificationsDist = path.join(__dirname, '../apps/notifications/frontend/dist');
app.use('/notifications', express.static(notificationsDist));
app.get('/notifications/*', (req, res) => {
  res.sendFile(path.join(notificationsDist, 'index.html'));
});

const flashcardDist = path.join(__dirname, '../apps/flashcard/frontend/dist');
app.use('/flashcard', express.static(flashcardDist));
app.get('/flashcard/*', (req, res) => {
  res.sendFile(path.join(flashcardDist, 'index.html'));
});

const portalDir = path.join(__dirname, '../apps/playground/public');
app.use(express.static(portalDir));
app.get('*', (req, res) => {
  res.sendFile(path.join(portalDir, 'index.html'));
});

app.use(errorHandler);

const server = app.listen(PORT, () => {
  console.log(`Playground running on http://localhost:${PORT}`);
  scheduler.start();
});

// A deploy stops the old process: finish the send in progress and save it first. In the container node is
// process 1, which ignores these signals unless it handles them.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, async () => {
    console.log(`[Server] ${signal}: stopping`);
    const closed = new Promise((resolve) => server.close(resolve));
    await Promise.race([Promise.all([closed, scheduler.stop()]), new Promise((resolve) => setTimeout(resolve, 12000))]);
    process.exit(0);
  });
}
