/**
 * Builds a pair of OLD-FORMAT databases (the schema that shipped before December 2026) filled with
 * synthetic content. Used by the browser tests, the demo command and the migration tests, so all of
 * them exercise the same upgrade path the live databases will take.
 */
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const day = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 10); // Asia/Taipei date

const OLD_NOTIFICATIONS = `CREATE TABLE notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, message TEXT NOT NULL, scheduled_at DATETIME NOT NULL,
  repeat_interval_min INTEGER, priority INTEGER DEFAULT 0, status TEXT DEFAULT 'pending',
  last_sent_at DATETIME, next_fire_at DATETIME NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);`;

const OLD_FLASHCARDS = `
CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE folders (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER REFERENCES users(id), name TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE decks (id INTEGER PRIMARY KEY AUTOINCREMENT, folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL, user_id INTEGER REFERENCES users(id), name TEXT NOT NULL, description TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE cards (id INTEGER PRIMARY KEY AUTOINCREMENT, deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE, word TEXT NOT NULL, translation TEXT NOT NULL, position INTEGER DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, ease_factor REAL DEFAULT 2.5, interval_days INTEGER DEFAULT 0, repetitions INTEGER DEFAULT 0, due_date TEXT);
CREATE TABLE learn_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER REFERENCES users(id), deck_id INTEGER REFERENCES decks(id), card_id INTEGER REFERENCES cards(id), knew_it BOOLEAN NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE quiz_results (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER REFERENCES users(id), deck_id INTEGER REFERENCES decks(id), score INTEGER, total INTEGER, mode TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);`;

const JA_STATION = [
  ['改札口', '驗票口'], ['乗り換え', '轉乘'], ['各駅停車', '每站停車'], ['始発', '首班車'], ['終電', '末班車'],
  ['ホーム', '月台'], ['切符売り場', '售票處'], ['次は、上野です。', '下一站是上野。'], ['精算機', '補票機'], ['待合室', '候車室'],
  ['忘れ物', '遺失物'], ['お出口は右側です', '出口在右側'],
];
const JA_STORE = [
  ['袋はいりますか？', '需要袋子嗎？'], ['温めますか？', '要加熱嗎？'], ['お箸を一膳ください', '請給我一雙筷子'],
  ['レシート', '收據'], ['割引', '折扣'], ['売り切れ', '賣完了'], ['消費税', '消費稅'], ['お釣り', '找零'],
];
const ZH_EN = [
  ['預算', 'budget'], ['發票', 'invoice'], ['截止日期', 'deadline'], ['會議紀錄', 'meeting minutes'], ['附件', 'attachment'], ['核准', 'approval'],
];
const EN_LONG = [
  ['serendipity', 'finding something good without looking for it'],
  ['to be on the same page', 'to agree about how things are or what should happen next'],
  ['ephemeral', 'lasting a very short time'],
];

function seed(dir, { empty = false } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const nPath = path.join(dir, 'notifications.db');
  const fPath = path.join(dir, 'flashcards.db');
  for (const p of [nPath, fPath]) for (const s of ['', '-wal', '-shm']) fs.rmSync(p + s, { force: true });
  const now = Date.now();

  const n = new Database(nPath);
  n.exec(OLD_NOTIFICATIONS);
  if (!empty) {
    const add = n.prepare(`INSERT INTO notifications (title, message, scheduled_at, repeat_interval_min, priority, status, last_sent_at, next_fire_at)
      VALUES (@title, @message, @scheduled_at, @repeat, @priority, @status, @last, @next)`);
    const row = (o) => add.run({ title: null, repeat: null, priority: 0, status: 'pending', last: null, scheduled_at: o.next, ...o });
    row({ title: 'Laundry', message: 'Move it to the dryer', next: iso(now + 25 * 60000) });
    row({ message: '吃藥', repeat: 1440, next: iso(now + 5 * 3600000), last: iso(now - 19 * 3600000) });
    row({ title: 'Passport renewal', message: 'Bring two photos, the old passport and the form. Counter 4 opens at 08:30.', priority: 2, next: iso(now + 3 * DAY) });
    row({ title: 'Stand up', message: 'Stretch for two minutes', repeat: 120, priority: 1, next: iso(now + 70 * 60000), last: '2026-12-22 03:10:00' });
    row({ message: '日本語の復習', repeat: 1440, next: iso(now + 11 * 3600000) });
    row({ title: 'Parcel', message: 'Pick up before the store closes', status: 'sent', next: iso(now - 26 * 3600000), last: iso(now - 26 * 3600000) });
    row({ message: 'Call the dentist', status: 'cancelled', next: iso(now - 50 * 3600000) });
  }
  n.close();

  const f = new Database(fPath);
  f.exec(OLD_FLASHCARDS);
  if (!empty) {
    f.exec("INSERT INTO folders (name) VALUES ('日本語'), ('Work')");
    const deck = f.prepare('INSERT INTO decks (name, description, folder_id) VALUES (?, ?, ?)');
    const card = f.prepare('INSERT INTO cards (deck_id, word, translation, position, ease_factor, interval_days, repetitions, due_date) VALUES (?,?,?,?,?,?,?,?)');
    const fill = (deckId, rows, sched) => rows.forEach(([w, t], i) => {
      const s = sched(i);
      card.run(deckId, w, t, i, s ? s.ef : 2.5, s ? s.iv : 0, s ? s.reps : 0, s ? s.due : null);
    });
    fill(deck.run('駅の日本語', 'Signs and announcements', 1).lastInsertRowid, JA_STATION, (i) =>
      i < 5 ? { ef: 2.36, iv: 6, reps: 2, due: day(now - i * DAY) } : i < 8 ? { ef: 2.6, iv: 15, reps: 3, due: day(now + (i - 3) * DAY) } : null);
    fill(deck.run('コンビニ会話', null, 1).lastInsertRowid, JA_STORE, () => null);
    fill(deck.run('商用中文', 'Office words, Chinese to English', 2).lastInsertRowid, ZH_EN, (i) =>
      ({ ef: 2.5, iv: 6, reps: 2, due: day(now + (i + 1) * DAY) }));
    fill(deck.run('English phrases', null, null).lastInsertRowid, EN_LONG, () => null);
    deck.run('Empty deck', null, null);
  }
  f.close();
  return { DB_PATH: nPath, FLASHCARD_DB_PATH: fPath };
}

module.exports = { seed, OLD_NOTIFICATIONS, OLD_FLASHCARDS };

if (require.main === module) {
  const [dir, flag] = process.argv.slice(2);
  console.log(seed(dir, { empty: flag === '--empty' }));
}
