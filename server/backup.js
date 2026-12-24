/**
 * Database backup and restore.
 *
 *  - Backups use SQLite's online backup API, so they are consistent while the server is running (a plain
 *    file copy is not, because recent writes live in the -wal file).
 *  - Every backup is opened and integrity-checked before it counts; a bad one is deleted.
 *  - The disk also holds the live databases, so copies are limited in number and in total size, and none is
 *    made of a database too large for that or when the disk is nearly full.
 *  - Restoring is staged: the checked file is put next to the live database as "<name>.restore" and is
 *    swapped in at the next start, before anything opens the database. The replaced database is kept in
 *    the backups folder first, so a restore can itself be undone. A file that is damaged, or has an empty
 *    table where the live database has rows, is not swapped in.
 */
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DEFAULT_KEEP = 7; // daily copies of each database
const KEEP_BEFORE_RESTORE = 3;
const MAX_BYTES = 200 * 1024 * 1024; // all copies together
const FREE_MARGIN = 100 * 1024 * 1024; // left free on the disk after a copy
const STALE_MS = 10 * 60 * 1000; // a half-made copy this old belongs to a process that stopped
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

function remove(file) {
  for (const ext of ['', '-wal', '-shm', '-journal']) fs.rmSync(file + ext, { force: true });
}

/** Keeps the newest `keep` copies of this database, then removes the oldest of all until they fit maxBytes. */
function prune(name, env, keep = DEFAULT_KEEP, maxBytes = MAX_BYTES) {
  const at = (backup) => path.join(backupDir(env), backup.file);
  const mine = listBackups(env).filter((b) => b.app === name);
  for (const old of mine.filter((b) => !b.beforeRestore).slice(keep)) remove(at(old));
  for (const old of mine.filter((b) => b.beforeRestore).slice(KEEP_BEFORE_RESTORE)) remove(at(old));

  const all = listBackups(env); // newest first
  const newest = (beforeRestore) => Object.keys(REQUIRED_TABLES)
    .map((app) => all.find((b) => b.app === app && b.beforeRestore === beforeRestore));
  const [latest, undo] = [newest(false), newest(true)];
  // The newest daily copy of each database always stays; the newest copy from before a restore goes last.
  const removable = [...all].reverse().filter((b) => !latest.includes(b));
  removable.sort((a, b) => undo.includes(a) - undo.includes(b));
  let total = all.reduce((sum, b) => sum + b.bytes, 0);
  for (const old of removable) {
    if (total <= maxBytes) break;
    remove(at(old));
    total -= old.bytes;
  }
}

/** Removes what a stopped process left half made. */
function tidy(dir) {
  for (const file of fs.readdirSync(dir)) {
    if (!/\.db\.partial(-wal|-shm|-journal)?$/.test(file)) continue;
    const full = path.join(dir, file);
    if (Date.now() - fs.statSync(full).mtimeMs > STALE_MS) fs.rmSync(full, { force: true });
  }
}

const sizeOf = (file) => (fs.existsSync(file) ? fs.statSync(file).size : 0);

async function copy(name, { env = process.env, date = new Date(), keep = DEFAULT_KEEP, maxBytes = MAX_BYTES, suffix = '' } = {}) {
  const source = databases(env)[name];
  if (!source) throw new Error(`unknown database "${name}" (use notifications or flashcards)`);
  if (!fs.existsSync(source)) return null;
  const dir = backupDir(env);
  fs.mkdirSync(dir, { recursive: true });
  tidy(dir);
  const size = sizeOf(source) + sizeOf(`${source}-wal`);
  // Half: so that the newest copy of each of the two databases always fits.
  if (size > maxBytes / 2) throw new Error(`${name}: the database is too large to keep copies of here`);
  const { bavail, bsize } = fs.statfsSync(dir);
  if (bavail * bsize < size + FREE_MARGIN) throw new Error(`${name}: not enough free space on the disk for a copy`);

  const target = path.join(dir, `${name}-${stamp(date)}${suffix}.db`);
  const partial = `${target}.partial`;
  try {
    const db = new Database(source, { readonly: true });
    try {
      await db.backup(partial);
    } finally {
      db.close();
    }
    // A backup inherits WAL mode; switch it off so the copy is one self-contained file.
    const self = new Database(partial);
    self.pragma('journal_mode = DELETE');
    self.close();
    const counts = check(partial, name);
    fs.renameSync(partial, target);
    prune(name, env, keep, maxBytes);
    return { app: name, file: target, bytes: fs.statSync(target).size, counts };
  } catch (err) {
    throw new Error(`${name}: ${err.message}`);
  } finally {
    remove(partial);
  }
}

// One copy at a time: the daily run and a request for a backup must not write the same file.
let queue = Promise.resolve();
function backupOne(name, options) {
  const result = queue.then(() => copy(name, options));
  queue = result.catch(() => {});
  return result;
}

/** Saves every database. One that fails does not stop the other; the failures are thrown together. */
async function backupAll(options = {}) {
  const done = [];
  const failed = [];
  for (const name of Object.keys(REQUIRED_TABLES)) {
    try {
      const result = await backupOne(name, options);
      if (result) done.push(result);
    } catch (err) {
      failed.push(err.message);
    }
  }
  if (failed.length) throw new Error(failed.join('; '));
  return done;
}

/** Rows of each table, or null if the database cannot be read at all. */
function rowsOf(file, name) {
  let db;
  try {
    db = new Database(file, { fileMustExist: true });
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all());
    return Object.fromEntries(REQUIRED_TABLES[name]
      .map((t) => [t, tables.has(t) ? db.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get() : 0]));
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** check(), and no table may be empty where the live database has rows. */
function checkReplacement(file, live, name) {
  const counts = check(file, name);
  const now = fs.existsSync(live) ? rowsOf(live, name) : null;
  const lost = REQUIRED_TABLES[name].find((table) => counts[table] === 0 && now?.[table] > 0);
  if (lost) throw new Error(`${path.basename(file)}: its ${lost} table is empty, and the live database has ${now[lost]} rows`);
  return counts;
}

/** Checks a backup and queues it; it replaces the live database at the next start. */
function stageRestore(name, file, env = process.env) {
  const live = databases(env)[name];
  if (!live) throw new Error(`unknown database "${name}" (use notifications or flashcards)`);
  const counts = checkReplacement(file, live, name);
  const staged = `${live}.restore`;
  try {
    fs.copyFileSync(file, `${staged}.partial`);
    check(`${staged}.partial`, name);
    fs.renameSync(`${staged}.partial`, staged);
  } finally {
    fs.rmSync(`${staged}.partial`, { force: true });
  }
  return { app: name, staged, live, counts };
}

/** Copies the live database into the backups folder, so that the restore can be undone. */
function keepLive(name, live, env) {
  // Fold recent writes into the main file. A damaged database cannot do that, and is kept as it lies.
  let healthy = true;
  let current;
  try {
    current = new Database(live);
    current.pragma('wal_checkpoint(TRUNCATE)');
    current.pragma('journal_mode = DELETE');
  } catch {
    healthy = false;
  } finally {
    current?.close();
  }
  fs.mkdirSync(backupDir(env), { recursive: true });
  const kept = path.join(backupDir(env), `${name}-${stamp(new Date())}-before-restore.db`);
  try {
    fs.copyFileSync(live, `${kept}.partial`);
    if (!healthy && fs.existsSync(`${live}-wal`)) fs.copyFileSync(`${live}-wal`, `${kept}-wal`);
    fs.renameSync(`${kept}.partial`, kept);
  } finally {
    fs.rmSync(`${kept}.partial`, { force: true });
  }
  prune(name, env);
}

/** Called once at start-up, before any module opens a database. */
function applyStagedRestores(env = process.env, log = console.log) {
  const applied = [];
  for (const [name, live] of Object.entries(databases(env))) {
    const staged = `${live}.restore`;
    if (!fs.existsSync(staged)) continue;
    try {
      checkReplacement(staged, live, name);
      if (fs.existsSync(live)) keepLive(name, live, env);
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

/** Saves each database that has no copy from the last 20 hours. */
async function runDue({ env = process.env, log = console.log } = {}) {
  for (const name of Object.keys(REQUIRED_TABLES)) {
    try {
      const newest = listBackups(env).find((b) => b.app === name && !b.beforeRestore);
      if (newest && Date.now() - Date.parse(newest.created_at) < 20 * 3600 * 1000) continue;
      const done = await backupOne(name, { env });
      if (done) log(`[Backup] Saved ${path.basename(done.file)}`);
    } catch (err) {
      log(`[Backup] Failed: ${err.message}`);
    }
  }
}

/** One backup shortly after start (if none is from the last 20 hours), then one a day. */
function startSchedule({ env = process.env, log = console.log, everyMs = 60 * 60 * 1000, firstDelayMs = 60 * 1000 } = {}) {
  const run = () => runDue({ env, log });
  const first = setTimeout(run, firstDelayMs);
  const timer = setInterval(run, everyMs);
  first.unref();
  timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}

module.exports = {
  databases, backupDir, check, listBackups, backupOne, backupAll, stageRestore, applyStagedRestores, runDue, startSchedule,
};
