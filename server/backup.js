/**
 * Database backup and restore.
 *
 *  - Backups use SQLite's online backup API, so they are consistent while the server is running (a plain
 *    file copy is not, because recent writes live in the -wal file).
 *  - Every backup is opened and integrity-checked before it counts; a bad one is deleted.
 *  - Restoring is staged: the checked file is put next to the live database as "<name>.restore" and is
 *    swapped in at the next start, before anything opens the database. The replaced database is kept in
 *    the backups folder first, so a restore can itself be undone.
 */
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DEFAULT_KEEP = 14;
const REQUIRED_TABLES = { notifications: ['notifications'], flashcards: ['decks', 'cards'] };

function databases(env = process.env) {
  const local = path.join(__dirname, '../database');
  return {
    notifications: path.resolve(env.DB_PATH || path.join(local, 'notifications.db')),
    flashcards: path.resolve(env.FLASHCARD_DB_PATH || path.join(local, 'flashcards.db')),
  };
}

function backupDir(env = process.env) {
  return path.resolve(env.BACKUP_DIR || path.join(path.dirname(databases(env).flashcards), 'backups'));
}

const stamp = (date) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'); // 20261223T010203Z

/** Throws with a readable reason unless the file is a healthy database for this app. */
function check(file, name) {
  let db;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
    const result = db.pragma('integrity_check', { simple: true });
    if (result !== 'ok') throw new Error(`integrity check failed: ${result}`);
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all());
    const missing = REQUIRED_TABLES[name].filter((t) => !tables.has(t));
    if (missing.length) throw new Error(`not a ${name} database (missing table: ${missing.join(', ')})`);
    return Object.fromEntries(REQUIRED_TABLES[name].map((t) => [t, db.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get()]));
  } catch (err) {
    throw new Error(`${path.basename(file)}: ${err.message}`);
  } finally {
    db?.close();
  }
}

function listBackups(env = process.env) {
  const dir = backupDir(env);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .map((file) => /^(notifications|flashcards)-(\d{8}T\d{6}Z)(-before-restore)?\.db$/.exec(file) && file)
    .filter(Boolean)
    .map((file) => {
      const stat = fs.statSync(path.join(dir, file));
      return { file, app: file.split('-')[0], bytes: stat.size, created_at: stat.mtime.toISOString(), beforeRestore: file.includes('-before-restore') };
    })
    .sort((a, b) => b.file.split('-')[1].localeCompare(a.file.split('-')[1]));
}

function prune(name, env, keep) {
  const mine = listBackups(env).filter((b) => b.app === name);
  for (const group of [mine.filter((b) => !b.beforeRestore), mine.filter((b) => b.beforeRestore)]) {
    for (const old of group.slice(keep)) fs.rmSync(path.join(backupDir(env), old.file), { force: true });
  }
}

async function backupOne(name, { env = process.env, date = new Date(), keep = DEFAULT_KEEP, suffix = '' } = {}) {
  const source = databases(env)[name];
  if (!source) throw new Error(`unknown database "${name}" (use notifications or flashcards)`);
  if (!fs.existsSync(source)) return null;
  const dir = backupDir(env);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${name}-${stamp(date)}${suffix}.db`);
  const partial = `${target}.partial`;
  const db = new Database(source, { readonly: true });
  try {
    await db.backup(partial);
  } finally {
    db.close();
  }
  try {
    // A backup inherits WAL mode; switch it off so the copy is one self-contained file.
    const copy = new Database(partial);
    copy.pragma('journal_mode = DELETE');
    copy.close();
    const counts = check(partial, name);
    fs.renameSync(partial, target);
    prune(name, env, keep);
    return { app: name, file: target, bytes: fs.statSync(target).size, counts };
  } finally {
    for (const ext of ['', '-wal', '-shm', '-journal']) fs.rmSync(partial + ext, { force: true });
  }
}

async function backupAll(options = {}) {
  const done = [];
  for (const name of Object.keys(REQUIRED_TABLES)) {
    const result = await backupOne(name, options);
    if (result) done.push(result);
  }
  return done;
}

/** Checks a backup and queues it; it replaces the live database at the next start. */
function stageRestore(name, file, env = process.env) {
  const live = databases(env)[name];
  if (!live) throw new Error(`unknown database "${name}" (use notifications or flashcards)`);
  const counts = check(file, name);
  const staged = `${live}.restore`;
  fs.copyFileSync(file, `${staged}.partial`);
  check(`${staged}.partial`, name);
  fs.renameSync(`${staged}.partial`, staged);
  return { app: name, staged, live, counts };
}

/** Called once at start-up, before any module opens a database. */
function applyStagedRestores(env = process.env, log = console.log) {
  const applied = [];
  for (const [name, live] of Object.entries(databases(env))) {
    const staged = `${live}.restore`;
    if (!fs.existsSync(staged)) continue;
    try {
      check(staged, name);
      if (fs.existsSync(live)) {
        // Fold recent writes into the main file, then keep it: this makes the restore reversible.
        const current = new Database(live);
        current.pragma('wal_checkpoint(TRUNCATE)');
        current.pragma('journal_mode = DELETE');
        current.close();
        fs.mkdirSync(backupDir(env), { recursive: true });
        fs.copyFileSync(live, path.join(backupDir(env), `${name}-${stamp(new Date())}-before-restore.db`));
        prune(name, env, DEFAULT_KEEP);
      }
      for (const ext of ['-wal', '-shm']) fs.rmSync(live + ext, { force: true });
      fs.renameSync(staged, live);
      applied.push(name);
      log(`[Backup] Restored ${name} from a staged backup; the previous database was kept in ${backupDir(env)}`);
    } catch (err) {
      fs.renameSync(staged, `${staged}.rejected`);
      log(`[Backup] Did not restore ${name}: ${err.message}. The live database is unchanged.`);
    }
  }
  return applied;
}

/** One backup shortly after start (if none is from the last 20 hours), then one a day. */
function startSchedule({ env = process.env, log = console.log, everyMs = 60 * 60 * 1000, firstDelayMs = 60 * 1000 } = {}) {
  const run = async () => {
    const newest = listBackups(env).find((b) => !b.beforeRestore);
    if (newest && Date.now() - Date.parse(newest.created_at) < 20 * 3600 * 1000) return;
    try {
      const done = await backupAll({ env });
      log(`[Backup] Saved ${done.map((d) => path.basename(d.file)).join(', ')}`);
    } catch (err) {
      log(`[Backup] Failed: ${err.message}`);
    }
  };
  const first = setTimeout(run, firstDelayMs);
  const timer = setInterval(run, everyMs);
  first.unref();
  timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}

module.exports = {
  databases, backupDir, check, listBackups, backupOne, backupAll, stageRestore, applyStagedRestores, startSchedule,
};
