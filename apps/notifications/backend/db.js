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

// What was sent, for the history screen (see history.js). Creating it also takes over the reminders an older
// version had already sent: once only, so that entries removed as too old stay removed.
db.transaction(() => {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'send_log'").get()) return;
  db.exec(`
    CREATE TABLE send_log (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      notification_id INTEGER,
      title           TEXT,
      message         TEXT NOT NULL,
      priority        INTEGER,
      sent_at         DATETIME NOT NULL,
      scheduled_for   DATETIME,
      kind            TEXT NOT NULL,       -- scheduled|manual
      ok              INTEGER NOT NULL,
      error           TEXT
    );
    INSERT INTO send_log (notification_id, title, message, priority, sent_at, kind, ok)
    SELECT id, title, message, priority, strftime('%Y-%m-%dT%H:%M:%SZ', last_sent_at), 'scheduled', 1
    FROM notifications
    WHERE status = 'sent' AND strftime('%Y-%m-%dT%H:%M:%SZ', last_sent_at) IS NOT NULL
    ORDER BY datetime(last_sent_at), id;
  `);
}).immediate();

module.exports = db;
