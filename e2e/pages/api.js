/**
 * Sets up and checks data through the real HTTP API, plus the log of the fake Discord and the browser's
 * localStorage. No selectors here: none of this depends on how the screens look.
 */
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const { expect } = require('@playwright/test');

let counter = 0;
/** A name no other test uses, so tests can share one server. */
const unique = (label) => `${label} ${++counter}-${Date.now().toString(36)}`;

/** Asia/Taipei wall time ("2027-03-02T06:45") -> the instant, as stored by the app. */
const taipei = (wallTime) => new Date(`${wallTime}:00+08:00`).toISOString();

/** An instant as the user in Taipei should read it. Accepts SQLite's "YYYY-MM-DD HH:MM:SS" (UTC). */
function inTaipei(stored) {
  const iso = /^\d{4}-\d\d-\d\d /.test(stored) ? `${stored.replace(' ', 'T')}Z` : stored;
  const local = new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString();
  return { month: Number(local.slice(5, 7)), day: Number(local.slice(8, 10)), time: local.slice(11, 16) };
}

/** Calendar date `days` from now in Taipei, as stored in cards.due_date. */
const dateFromNow = (days) => new Date(Date.now() + 8 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);

const SCHEDULE_FIELDS = ['ease_factor', 'interval_days', 'repetitions', 'due_date'];

class Api {
  constructor(request, dataDir) {
    this.request = request;
    this.dataDir = dataDir;
  }

  async call(method, url, data) {
    const res = await this.request.fetch(url, { method, ...(data ? { data } : {}) });
    expect(res.ok(), `${method} ${url} -> ${res.status()}`).toBe(true);
    return res.json();
  }

  // Notifications ------------------------------------------------------------------------------------

  notifications() { return this.call('GET', '/api/notifications'); }

  async pendingNotifications() {
    const rows = (await this.notifications()).filter((n) => n.status === 'pending');
    return rows.sort((a, b) => new Date(a.next_fire_at) - new Date(b.next_fire_at));
  }

  async notification(message) { return (await this.notifications()).find((n) => n.message === message); }

  addNotification({ message, title, when, repeatMinutes, priority }) {
    return this.call('POST', '/api/notifications', {
      message, title, scheduled_at: taipei(when), repeat_interval_min: repeatMinutes, priority,
    });
  }

  /**
   * Writes a row straight into the server's database, for what the API cannot make: rows in old formats and rows
   * that have failed. A time the API would rewrite stays exactly as given.
   */
  storeNotification(fields) {
    const row = {
      title: null, message: 'm', repeat_interval_min: null, priority: 0, attempts: 0, last_error: null,
      retry_at: null, ...fields,
    };
    row.scheduled_at ??= row.next_fire_at;
    row.retry_for = row.attempts ? row.next_fire_at : null;
    const db = new Database(path.join(this.dataDir, 'notifications.db'));
    try {
      const columns = Object.keys(row);
      db.prepare(`INSERT INTO notifications (${columns}) VALUES (${columns.map((c) => `@${c}`)})`).run(row);
    } finally {
      db.close();
    }
  }

  /** What the fake Discord received, oldest first: [{ path, body: { content } }]. */
  discordMessages() {
    const log = path.join(this.dataDir, 'discord.jsonl');
    if (!fs.existsSync(log)) return [];
    return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  }

  /** ok, 401, 429, 500, timeout, ... (see e2e/support/no-network.cjs) */
  setDiscord(mode) { fs.writeFileSync(path.join(this.dataDir, 'discord-mode'), mode); }

  // Flashcards ---------------------------------------------------------------------------------------

  folders() { return this.call('GET', '/api/folders'); }
  async folder(name) { return (await this.folders()).find((f) => f.name === name); }
  addFolder(name) { return this.call('POST', '/api/folders', { name }); }

  decks() { return this.call('GET', '/api/decks'); }
  async deckNamed(name) { return (await this.decks()).find((d) => d.name === name); }
  deck(id) { return this.call('GET', `/api/decks/${id}`); }

  /** cards: [[word, translation, schedule?]]. Returns the deck with its cards, in order. */
  async addDeck({ name = unique('Deck'), description, folderId, cards = [] } = {}) {
    const deck = await this.call('POST', '/api/decks', { name, description, folder_id: folderId });
    for (const [word, translation, schedule] of cards) {
      const card = await this.call('POST', `/api/decks/${deck.id}/cards`, { word, translation });
      if (schedule) await this.call('PUT', `/api/cards/${card.id}`, schedule);
    }
    return this.deck(deck.id);
  }

  /** [[word, translation]] in deck order. */
  async pairs(deckId) { return (await this.deck(deckId)).cards.map((c) => [c.word, c.translation]); }

  async card(deckId, word) { return (await this.deck(deckId)).cards.find((c) => c.word === word); }

  /** The spaced-repetition fields of one card. */
  async schedule(deckId, word) {
    const card = await this.card(deckId, word);
    return Object.fromEntries(SCHEDULE_FIELDS.map((field) => [field, card[field]]));
  }

  async dueWords(deckId) { return (await this.call('GET', `/api/decks/${deckId}/due`)).map((c) => c.word); }

  /** { word: [answers, of which known] } as recorded by Learn. */
  async learnProgress(deckId) {
    const rows = await this.call('GET', `/api/decks/${deckId}/progress`);
    return Object.fromEntries(rows.map((r) => [r.word, [r.attempts, r.correct]]));
  }

  recordLearnAnswer(deckId, cardId, knewIt) {
    return this.call('POST', '/api/sessions/learn', { deck_id: deckId, card_id: cardId, knew_it: knewIt });
  }

  // Browser storage ----------------------------------------------------------------------------------

  /** Writes localStorage before any app code runs, as if left behind by an earlier visit. */
  async leaveInBrowser(page, entries) {
    await page.goto('/api/health');
    await page.evaluate((items) => {
      for (const [key, value] of Object.entries(items)) {
        localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
      }
    }, entries);
  }

  storedInBrowser(page, key) { return page.evaluate((k) => localStorage.getItem(k), key); }
}

module.exports = { Api, unique, taipei, inTaipei, dateFromNow };
