const Database = require('better-sqlite3');
const fs = require('fs');
const os = require('os');
const path = require('path');
const backup = require('../backup');
const { seed } = require('../../e2e/support/seed.cjs');

let dir; let env; const quiet = () => {};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playground-backup-'));
  env = { ...seed(dir), BACKUP_DIR: path.join(dir, 'backups') };
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const count = (file, table) => { const db = new Database(file, { readonly: true }); try { return db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get(); } finally { db.close(); } };

test('a backup of a database in use includes writes that are still in the WAL', async () => {
  const live = new Database(env.FLASHCARD_DB_PATH);
  live.pragma('journal_mode = WAL');
  live.pragma('wal_autocheckpoint = 0');
  live.prepare("INSERT INTO decks (name) VALUES ('written just now')").run();
  const [, cards] = await backup.backupAll({ env });
  expect(cards.counts.decks).toBe(6);
  expect(fs.readdirSync(env.BACKUP_DIR).filter((f) => !f.endsWith('.db'))).toEqual([]);
  live.close();
});

test('restore: staged now, applied at next start, and the replaced database is kept', async () => {
  const [, saved] = await backup.backupAll({ env });
  const live = new Database(env.FLASHCARD_DB_PATH);
  live.pragma('journal_mode = WAL');
  live.exec("DELETE FROM decks; INSERT INTO decks (name) VALUES ('after the backup')");
  live.close();

  backup.stageRestore('flashcards', saved.file, env);
  expect(count(env.FLASHCARD_DB_PATH, 'decks')).toBe(1); // nothing changes until the restart

  expect(backup.applyStagedRestores(env, quiet)).toEqual(['flashcards']);
  expect(count(env.FLASHCARD_DB_PATH, 'decks')).toBe(5);
  const kept = backup.listBackups(env).find((b) => b.beforeRestore);
  expect(count(path.join(env.BACKUP_DIR, kept.file), 'decks')).toBe(1);
  expect(backup.applyStagedRestores(env, quiet)).toEqual([]);
});

test('refuses files that are damaged or belong to the other app', () => {
  const junk = path.join(dir, 'junk.db');
  fs.writeFileSync(junk, 'this is not a database, not even close to one');
  expect(() => backup.stageRestore('flashcards', junk, env)).toThrow(/junk\.db/);
  expect(() => backup.stageRestore('flashcards', env.DB_PATH, env)).toThrow(/not a flashcards database/);
  expect(() => backup.stageRestore('nope', env.DB_PATH, env)).toThrow(/unknown database/);
  expect(fs.existsSync(`${env.FLASHCARD_DB_PATH}.restore`)).toBe(false);
});

test('a staged file that went bad is rejected and the live database is left alone', () => {
  fs.writeFileSync(`${env.FLASHCARD_DB_PATH}.restore`, 'garbage');
  expect(backup.applyStagedRestores(env, quiet)).toEqual([]);
  expect(count(env.FLASHCARD_DB_PATH, 'decks')).toBe(5);
});

test('keeps the newest backups only', async () => {
  for (let i = 1; i <= 5; i++) await backup.backupOne('notifications', { env, keep: 3, date: new Date(Date.UTC(2026, 0, i)) });
  expect(backup.listBackups(env).map((b) => b.file)).toEqual([
    'notifications-20260105T000000Z.db', 'notifications-20260104T000000Z.db', 'notifications-20260103T000000Z.db',
  ]);
});

test('missing databases are skipped, not created', async () => {
  fs.rmSync(env.DB_PATH);
  const done = await backup.backupAll({ env });
  expect(done.map((d) => d.app)).toEqual(['flashcards']);
  expect(fs.existsSync(env.DB_PATH)).toBe(false);
});
