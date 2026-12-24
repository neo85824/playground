require('dotenv').config();
const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '../../../database/notifications.db');

const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS notifications (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    title                TEXT,
    message              TEXT NOT NULL,
    scheduled_at         DATETIME NOT NULL,
    repeat_interval_min  INTEGER,
    priority             INTEGER DEFAULT 0,
    status               TEXT DEFAULT 'pending',
    last_sent_at         DATETIME,
    next_fire_at         DATETIME NOT NULL,
    created_at           DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// Delivery retries. retry_for names the occurrence (next_fire_at) the other three belong to, so that a time
// changed by a version that does not know these columns is not held back by old failures.
for (const column of ['attempts INTEGER DEFAULT 0', 'last_error TEXT', 'retry_at DATETIME', 'retry_for']) {
  try {
    db.exec(`ALTER TABLE notifications ADD COLUMN ${column}`);
  } catch (err) {
    if (!/duplicate column/.test(err.message)) throw err;
  }
}

module.exports = db;
