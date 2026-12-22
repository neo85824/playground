/**
 * Starts the real server on throwaway databases with a fake Discord.
 *   node e2e/support/serve.cjs [--port 4100] [--dir /tmp/somewhere] [--empty] [--keep]
 * Used by the browser tests and by `npm run demo`. Never touches database/ and never reaches the network.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { seed } = require('./seed.cjs');

const argv = process.argv.slice(2);
const opt = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const root = path.join(__dirname, '../..');
const port = opt('port', process.env.PORT || '4100');
const dir = opt('dir', fs.mkdtempSync(path.join(os.tmpdir(), 'playground-demo-')));

const reuse = argv.includes('--keep') && fs.existsSync(path.join(dir, 'flashcards.db'));
const dbs = reuse
  ? { DB_PATH: path.join(dir, 'notifications.db'), FLASHCARD_DB_PATH: path.join(dir, 'flashcards.db') }
  : seed(dir, { empty: argv.includes('--empty') });

const child = spawn(process.execPath, ['-r', path.join(__dirname, 'no-network.cjs'), path.join(root, 'server/index.js')], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env, ...dbs, PORT: port,
    BACKUP_DIR: path.join(dir, 'backups'),
    MOCK_DISCORD_LOG: path.join(dir, 'discord.jsonl'),
    MOCK_DISCORD_MODE_FILE: path.join(dir, 'discord-mode'),
  },
});
console.log(`Demo data in ${dir}. Discord is faked, nothing is sent.`);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
child.on('exit', (code) => process.exit(code ?? 0));
