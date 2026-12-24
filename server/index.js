require('dotenv').config();
const backup = require('./backup');

// A queued restore is swapped in first: everything required below opens the databases.
backup.applyStagedRestores();

const { createApp } = require('./app');
const scheduler = require('../apps/notifications/backend/scheduler');

const { app, auth } = createApp();
const PORT = process.env.PORT || 3002;
let stopBackups = () => {};

const server = app.listen(PORT, () => {
  console.log(`Playground running on http://localhost:${server.address().port}`);
  console.log(`[Server] Owner login is ${auth.enabled ? 'on' : 'off'}`);
  if (auth.weak) console.warn('[Server] OWNER_PASSWORD is short: use at least 10 characters.');
  scheduler.start();
  stopBackups = backup.startSchedule();
});

// A deploy stops the old process: finish the send in progress and save it first. In the container node is
// process 1, which ignores these signals unless it handles them.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, async () => {
    console.log(`[Server] ${signal}: stopping`);
    stopBackups();
    const closed = new Promise((resolve) => server.close(resolve));
    await Promise.race([Promise.all([closed, scheduler.stop()]), new Promise((resolve) => setTimeout(resolve, 12000))]);
    process.exit(0);
  });
}
