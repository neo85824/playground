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

describe('the disk is never filled', () => {
  const day = (n) => new Date(Date.UTC(2026, 0, n));
  const files = () => fs.readdirSync(env.BACKUP_DIR).sort();
  const total = () => files().reduce((sum, f) => sum + fs.statSync(path.join(env.BACKUP_DIR, f)).size, 0);

  test('seven copies of each database are kept', async () => {
    for (let n = 1; n <= 10; n++) await backup.backupAll({ env, date: day(n) });
    const kept = backup.listBackups(env);
    for (const app of ['notifications', 'flashcards']) {
      expect(kept.filter((b) => b.app === app).map((b) => b.file.slice(-13, -11))).toEqual(['10', '09', '08', '07', '06', '05', '04']);
    }
  });

  test('all copies together stay under the size limit, oldest first, and the newest of each stays', async () => {
    const [first, second] = await backup.backupAll({ env, date: day(1) });
    const maxBytes = 3 * Math.max(first.bytes, second.bytes) + first.bytes;
    for (let n = 2; n <= 6; n++) await backup.backupAll({ env, date: day(n), maxBytes });
    expect(total()).toBeLessThanOrEqual(maxBytes);
    expect(files()).toEqual(expect.arrayContaining(['flashcards-20260106T000000Z.db', 'notifications-20260106T000000Z.db']));
    expect(files()).not.toContain('flashcards-20260101T000000Z.db');
  });

  test('a database too large for the limit is not copied, and the older copies stay', async () => {
    await backup.backupAll({ env, date: day(1) });
    const before = files();
    await expect(backup.backupOne('flashcards', { env, date: day(2), maxBytes: 1000 })).rejects.toThrow(/too large/);
    expect(files()).toEqual(before);
  });

  test('a copy that fails leaves no half file, and the other database is still saved', async () => {
    await backup.backupAll({ env, date: day(1) });
    fs.writeFileSync(env.DB_PATH, 'no longer a database');
    for (const ext of ['-wal', '-shm']) fs.rmSync(env.DB_PATH + ext, { force: true });
    const stale = path.join(env.BACKUP_DIR, 'flashcards-20251231T000000Z.db.partial');
    fs.writeFileSync(stale, 'left by a stopped process');
    fs.utimesSync(stale, new Date('2025-12-31'), new Date('2025-12-31'));
    await expect(backup.backupAll({ env, date: day(2) })).rejects.toThrow(/notifications/);
    expect(files().filter((f) => f.includes('partial'))).toEqual([]);
    expect(files()).toContain('flashcards-20260102T000000Z.db');
  });

  test('the daily run saves what is due, database by database', async () => {
    await backup.backupOne('flashcards', { env });
    jest.spyOn(Date, 'now').mockReturnValue(new Date().getTime() + 1000);
    const lines = [];
    await backup.runDue({ env, log: (line) => lines.push(line) });
    expect(backup.listBackups(env).map((b) => b.app).sort()).toEqual(['flashcards', 'notifications']);
    await backup.runDue({ env, log: (line) => lines.push(line) });
    expect(backup.listBackups(env)).toHaveLength(2);
    jest.restoreAllMocks();
  });
});

describe('a restore never replaces good data with less than a database', () => {
  const emptied = (name, sql) => {
    const file = path.join(dir, `${name}.db`);
    fs.copyFileSync(env.FLASHCARD_DB_PATH, file);
    const db = new Database(file);
    db.pragma('journal_mode = DELETE');
    db.exec(sql);
    db.close();
    return file;
  };

  test.each([
    ['a file of no bytes', () => Buffer.alloc(0)],
    ['a database cut short', () => fs.readFileSync(env.FLASHCARD_DB_PATH).subarray(0, 5000)],
  ])('%s is rejected at start', (_, content) => {
    fs.writeFileSync(`${env.FLASHCARD_DB_PATH}.restore`, content());
    expect(backup.applyStagedRestores(env, quiet)).toEqual([]);
    expect(count(env.FLASHCARD_DB_PATH, 'decks')).toBe(5);
    expect(fs.existsSync(`${env.FLASHCARD_DB_PATH}.restore.rejected`)).toBe(true);
  });

  test.each([['all rows', 'DELETE FROM decks; DELETE FROM cards'], ['all cards', 'DELETE FROM cards']])(
    'a database without %s is rejected while the live one has them', (_, sql) => {
      expect(() => backup.stageRestore('flashcards', emptied('empty', sql), env)).toThrow(/empty/);
      fs.copyFileSync(emptied('staged', sql), `${env.FLASHCARD_DB_PATH}.restore`);
      expect(backup.applyStagedRestores(env, quiet)).toEqual([]);
      expect(count(env.FLASHCARD_DB_PATH, 'decks')).toBe(5);
    },
  );

  test('a damaged live database can be restored over, and is kept as it was', async () => {
    const [, saved] = await backup.backupAll({ env });
    fs.writeFileSync(env.FLASHCARD_DB_PATH, 'damaged');
    for (const ext of ['-wal', '-shm']) fs.rmSync(env.FLASHCARD_DB_PATH + ext, { force: true });
    backup.stageRestore('flashcards', saved.file, env);
    expect(backup.applyStagedRestores(env, quiet)).toEqual(['flashcards']);
    expect(count(env.FLASHCARD_DB_PATH, 'decks')).toBe(5);
    const kept = backup.listBackups(env).find((b) => b.beforeRestore);
    expect(fs.readFileSync(path.join(env.BACKUP_DIR, kept.file), 'utf8')).toBe('damaged');
  });

  test('a copy of an old-format database is restored and every row is there', async () => {
    const old = path.join(dir, 'old.db'); // as seeded: the tables of before the rebuild
    fs.copyFileSync(env.FLASHCARD_DB_PATH, old);
    const rows = (file) => { const db = new Database(file, { readonly: true }); try { return [db.prepare('SELECT * FROM decks').all(), db.prepare('SELECT * FROM cards').all()]; } finally { db.close(); } };
    const expected = rows(old);
    const live = new Database(env.FLASHCARD_DB_PATH);
    live.exec("UPDATE cards SET word = 'changed'");
    live.close();
    backup.stageRestore('flashcards', old, env);
    backup.applyStagedRestores(env, quiet);
    expect(rows(env.FLASHCARD_DB_PATH)).toEqual(expected);
  });
});
