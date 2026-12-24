require('dotenv').config();
const axios = require('axios');

const LIMIT = 2000; // characters Discord accepts in one message
const TIMEOUT_MS = 10000;
const SHORT_WAIT_MS = 5000;
const RATE_LIMIT_TRIES = 3;

/** Cuts text into parts Discord accepts: at line breaks where it can, never through a character. */
function split(text) {
  const parts = [];
  let rest = text;
  while (rest.length > LIMIT) {
    let cut = rest.lastIndexOf('\n', LIMIT);
    let skip = 1;
    if (cut <= 0) {
      cut = LIMIT;
      skip = 0;
      if (/[\uD800-\uDBFF]/.test(rest[cut - 1])) cut -= 1; // first half of an emoji
    }
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut + skip);
  }
  parts.push(rest);
  const filled = parts.filter((part) => part.trim()); // Discord refuses an empty message
  return filled.length ? filled : [text];
}

/** How long Discord asks to wait, in milliseconds; 0 when it does not say. */
function retryAfter(err) {
  const seconds = Number(err.response?.data?.retry_after ?? err.response?.headers?.['retry-after']);
  return seconds > 0 ? Math.ceil(seconds * 1000) : 0;
}

async function post(body) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await axios.post(
        `https://discord.com/api/v10/channels/${process.env.DISCORD_CHANNEL_ID}/messages`,
        body,
        {
          headers: { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}` },
          timeout: TIMEOUT_MS,
          signal: AbortSignal.timeout(TIMEOUT_MS + 5000), // whatever happens, the request ends
        }
      );
    } catch (err) {
      const wait = retryAfter(err);
      if (err.response?.status !== 429 || wait > SHORT_WAIT_MS || attempt >= RATE_LIMIT_TRIES) throw err;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

/**
 * Posts a reminder to the channel, in several messages if it is long.
 * With a nonce, Discord drops a repeat of the same message that arrives within a few minutes.
 * skip leaves out parts that already arrived; a failure says in err.partsSent how many have.
 */
async function send(title, message, { nonce, skip = 0 } = {}) {
  const parts = split(title ? `**${title}**\n${message}` : String(message));
  for (let i = skip; i < parts.length; i++) {
    const body = { content: parts[i] };
    if (nonce) Object.assign(body, { nonce: parts.length > 1 ? `${nonce}-${i + 1}` : nonce, enforce_nonce: true });
    try {
      await post(body);
    } catch (err) {
      err.partsSent = i;
      throw err;
    }
  }
}

const timedOut = (err) => ['ECONNABORTED', 'ETIMEDOUT', 'ERR_CANCELED'].includes(err.code);

/** A failed send as a word a program can act on. */
function code(err) {
  const status = err.response?.status;
  const known = {
    400: 'discord_rejected', 401: 'discord_bad_token', 403: 'discord_forbidden', 404: 'discord_no_channel',
    429: 'discord_rate_limited',
  };
  if (status) return known[status] || (status >= 500 ? 'discord_unavailable' : 'discord_refused');
  return timedOut(err) ? 'discord_timeout' : 'discord_unreachable';
}

const configured = () => Boolean(process.env.DISCORD_BOT_TOKEN && process.env.DISCORD_CHANNEL_ID);

/** A failed send as a sentence for the user. */
function describe(err) {
  const status = err.response?.status;
  if (status === 400) return 'Discord rejected the message';
  if (status === 401) return 'Discord refused the bot token';
  if (status === 403) return 'The bot is not allowed to post in that channel';
  if (status === 404) return 'Discord could not find the channel';
  if (status === 429) return 'Discord asked to slow down';
  if (status >= 500) return `Discord had a problem (error ${status})`;
  if (status) return `Discord refused the message (error ${status})`;
  if (timedOut(err)) return 'Discord did not answer in time';
  return 'Could not reach Discord';
}

module.exports = { send, describe, code, configured, retryAfter };
