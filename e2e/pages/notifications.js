/** The notifications app: the list of pending notifications and the create/edit form. */
const { expect } = require('@playwright/test');
const { confirming, backingOut } = require('./dialogs');

const REPEAT_PRESETS = { 15: '15m', 30: '30m', 60: '1h', 120: '2h', 1440: 'Daily' };
const PRIORITIES = ['Normal', 'High', 'Emergency'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * "Tue 2 Mar 2027 06:45", "Last sent today, 11:10" -> { month: 3, day: 2, time: "06:45" }. Today, tomorrow and
 * yesterday are Taipei days.
 */
function readTime(text) {
  const [time] = text.match(/\d\d:\d\d/);
  const date = text.match(/(\d{1,2}) ([A-Z][a-z]{2})/);
  if (date) return { month: MONTHS.indexOf(date[2]) + 1, day: Number(date[1]), time };
  const away = /tomorrow/i.test(text) ? 1 : /yesterday/i.test(text) ? -1 : 0;
  const day = new Date(Date.now() + (8 + away * 24) * 3600_000);
  return { month: day.getUTCMonth() + 1, day: day.getUTCDate(), time };
}

class Notifications {
  constructor(page) {
    this.page = page;
    this.rows = page.getByTestId('reminder');
    this.form = page.locator('form');
  }

  async open() {
    await this.page.goto('/notifications/');
    await expect(this.page.getByText('Loading...')).toBeHidden();
  }

  /** What a row says about a delivery that failed. */
  failure(message) { return this.item(message).getByTestId('failure'); }

  /** How the list words the repeat rule. */
  repeatText(message) { return this.item(message).getByText(/^(Once|Every\b.*|Daily)$/); }

  button(message, name) { return this.item(message).getByRole('button', { name }); }

  /** Brings a reminder's buttons up: on a narrow screen a row shows them after a tap. */
  async choose(message) {
    const item = this.item(message);
    await item.waitFor({ state: 'attached' });
    const more = this.page.getByRole('button', { name: /more not delivered/ });
    if (!(await item.isVisible()) && await more.isVisible()) await more.click();
    const toggle = item.getByRole('button', { name: 'Show actions' });
    if (await toggle.isVisible() && (await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  }

  async startEdit(message) {
    await this.choose(message);
    await this.button(message, 'Edit').click();
  }
  /** The value in the date and time field of the open form. */
  whenField() { return this.form.locator('input[type="datetime-local"]'); }
  /** What the form says about a time that has passed. */
  pastNote() { return this.form.getByTestId('past-note'); }
  repeatSwitch() { return this.form.getByTestId('repeat-track'); }
  saveButton() { return this.form.getByRole('button', { name: /^(Save reminder|Save and send now|Save changes|Saving…)$/ }); }

  item(message) {
    return this.rows.filter({ has: this.page.getByText(message, { exact: true }) });
  }

  /** The messages in the pending list, from top to bottom. */
  pending() {
    return this.rows.evaluateAll((rows) => rows.map((row) => [...row.querySelectorAll('p')].at(-1).textContent));
  }

  /** What the list says about the next delivery: { month, day, time }. */
  async nextTime(message) {
    return readTime(await this.item(message).getByTestId('when').textContent());
  }

  async lastSentTime(message) {
    return readTime(await this.item(message).getByText(/^Last sent/).innerText());
  }

  // Form ---------------------------------------------------------------------------------------------

  /** Starts a new notification without saving it. Fields that are left out keep their default. */
  async startNew(fields = {}) {
    await this.openNew();
    // A new reminder shows its fields as lines of a summary; a tap opens the exact field.
    for (const name of ['message', 'when', 'repeat', 'priority', 'title']) await this.form.getByTestId(`row-${name}`).click();
    await this.fill(fields);
  }

  /** The form for a new reminder, as it opens: one line to type in. */
  async openNew() {
    await this.page.getByRole('button', { name: /New reminder/ }).click();
  }

  quickField() { return this.form.getByLabel('What and when'); }

  /** when: Asia/Taipei wall time, "2027-01-15T09:30". repeatMinutes: null turns repeating off. */
  async fill({ message, title, when, repeatMinutes, priority }) {
    if (message !== undefined) await this.form.getByPlaceholder('What should the notification say?').fill(message);
    if (title !== undefined) await this.form.getByPlaceholder('e.g. Meeting reminder').fill(title);
    if (when !== undefined) await this.form.locator('input[type="datetime-local"]').fill(when);
    if (repeatMinutes !== undefined) await this.setRepeat(repeatMinutes);
    if (priority !== undefined) await this.form.getByRole('button', { name: PRIORITIES[priority], exact: true }).click();
  }

  async setRepeat(minutes) {
    const custom = this.form.locator('input[type="number"]');
    if ((await custom.isVisible()) !== (minutes !== null)) {
      await this.repeatSwitch().click();
    }
    if (minutes === null) return;
    const preset = REPEAT_PRESETS[minutes];
    if (preset) await this.form.getByRole('button', { name: preset, exact: true }).click();
    else await custom.fill(String(minutes));
  }

  submit() { return this.form.getByRole('button', { name: /^(Save reminder|Save and send now|Save changes)$/ }).click(); }

  expectFormOpen() { return expect(this.form).toBeVisible(); }
  expectFormClosed() { return expect(this.form).toBeHidden(); }

  async closeWithoutSaving() {
    await this.form.getByRole('button', { name: 'Close' }).click();
    await this.expectFormClosed();
  }

  async create(fields) {
    await this.startNew(fields);
    await this.submit();
    await this.expectFormClosed();
  }

  /** Changes only the given fields of an existing notification. */
  async edit(message, fields) {
    await this.startEdit(message);
    await this.fill(fields);
    await this.submit();
    await this.expectFormClosed();
  }

  // Actions on one notification ----------------------------------------------------------------------

  async cancel(message) {
    await this.choose(message);
    await confirming(this.page, () => this.button(message, 'Cancel').click());
  }

  /** Starts to cancel, then changes their mind. */
  async cancelButBackOut(message) {
    await this.choose(message);
    await backingOut(this.page, () => this.button(message, 'Cancel').click());
  }

  async sendNow(message) {
    await this.choose(message);
    await this.button(message, 'Send now').click();
  }

  /** Sends, expects it to fail, and returns the error text the user gets to see. */
  async sendNowExpectingError(message) {
    const told = this.page.waitForEvent('dialog').then(async (dialog) => {
      const text = dialog.message();
      await dialog.accept();
      return text;
    });
    await this.sendNow(message);
    return told;
  }
}

module.exports = { Notifications };
