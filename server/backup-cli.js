#!/usr/bin/env node
/**
 * npm run backup                          save both databases now
 * npm run backup -- list                  show saved backups
 * npm run restore -- <file> [app]         queue a backup; it takes effect at the next server start
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const backup = require('./backup');

async function main([command = 'save', file, app]) {
  if (command === 'save') {
    const done = await backup.backupAll();
    if (!done.length) return console.log('Nothing to back up: no database files found.');
    for (const d of done) console.log(`Saved ${d.file} (${Object.entries(d.counts).map(([t, n]) => `${n} ${t}`).join(', ')})`);
  } else if (command === 'list') {
    const all = backup.listBackups();
    console.log(all.length ? `${backup.backupDir()}\n${all.map((b) => `  ${b.file}  ${Math.ceil(b.bytes / 1024)} KB`).join('\n')}` : 'No backups yet.');
  } else if (command === 'restore' && file) {
    const found = fs.existsSync(file) ? file : path.join(backup.backupDir(), file);
    const name = app || path.basename(found).split('-')[0].replace(/\.db$/, '');
    const r = backup.stageRestore(name, found);
    console.log(`Checked and queued (${Object.entries(r.counts).map(([t, n]) => `${n} ${t}`).join(', ')}).`);
    console.log(`Restart the server to switch ${name} to it. To cancel, delete ${r.staged}`);
  } else {
    console.log('Usage: npm run backup [-- list]   |   npm run restore -- <backup file> [notifications|flashcards]');
    process.exitCode = 1;
  }
}

main(process.argv.slice(2)).catch((err) => { console.error(err.message); process.exitCode = 1; });
