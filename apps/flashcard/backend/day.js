/**
 * The review day. Cards are planned by calendar date, and the date changes at midnight in Taipei,
 * whatever timezone the server itself is in.
 */
const TAIPEI = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' });

/** "2027-03-11" */
const today = (now = Date.now()) => TAIPEI.format(now);

/** The date `days` after "YYYY-MM-DD", in the same form. */
const addDays = (day, days) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86400000).toISOString().split('T')[0];

module.exports = { today, addDays };
