/** Preload (node -r): the real scheduler job, run every FAST_CRON_MS instead of every minute. */
const cron = require('node-cron');

cron.schedule = (expression, job) => {
  const timer = setInterval(() => job(new Date()), Number(process.env.FAST_CRON_MS));
  return { stop: () => clearInterval(timer) };
};
