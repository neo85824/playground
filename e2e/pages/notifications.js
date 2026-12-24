/** The notifications app: the list of pending notifications and the create/edit form. */
const { expect } = require('@playwright/test');
const { confirming, backingOut } = require('./dialogs');

const REPEAT_PRESETS = { 15: '15m', 30: '30m', 60: '1h', 120: '2h', 1440: 'Daily' };
const PRIORITIES = ['Normal', 'High', 'Emergency'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Jan 15, 09:30 PM" -> { month: 1, day: 15, time: "21:30" } */
function readTime(text) {
  const [, month, day, hour, minute, half] = text.match(/([A-Z][a-z]{2}) (\d+), (\d\d):(\d\d) ([AP]M)/);
  const h = (Number(hour) % 12) + (half === 'PM' ? 12 : 0);
  return { month: MONTHS.indexOf(month) + 1, day: Number(day), time: `${String(h).padStart(2, '0')}:${minute}` };
}

class Notifications {
  constructor(page) {
    this.page = page;
    this.rows = page.locator('.divide-y > div');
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
  startEdit(message) { return this.button(message, 'Edit').click(); }
  /** The value in the date and time field of the open form. */
  whenField() { return this.form.locator('input[type="datetime-local"]'); }
  /** What the form says about a time that has passed. */
  pastNote() { return this.form.getByTestId('past-note'); }
  repeatSwitch() { return this.form.getByText('Repeat', { exact: true }).locator('xpath=preceding-sibling::button'); }
  saveButton() { return this.form.getByRole('button', { name: /^(Create|Save Changes|Saving\.\.\.)$/ }); }

  item(message) {
    return this.rows.filter({ has: this.page.getByText(message, { exact: true }) });
  }

  /** The messages in the pending list, from top to bottom. */
  pending() {
    return this.rows.evaluateAll((rows) => rows.map((row) => [...row.querySelectorAll('p')].at(-1).textContent));
  }

  /** What the list says about the next delivery: { month, day, time }. */
  async nextTime(message) {
    return readTime(await this.item(message).locator('span').first().innerText());
  }

  async lastSentTime(message) {
    return readTime(await this.item(message).getByText(/^Last sent/).innerText());
  }

  // Form ---------------------------------------------------------------------------------------------

  /** Starts a new notification without saving it. Fields that are left out keep their default. */
  async startNew(fields = {}) {
    await this.page.getByRole('button', { name: /New Notification/ }).click();
    await this.fill(fields);
  }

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

  submit() { return this.form.getByRole('button', { name: /^(Create|Save Changes)$/ }).click(); }

  expectFormOpen() { return expect(this.form).toBeVisible(); }
  expectFormClosed() { return expect(this.form).toBeHidden(); }

  async closeWithoutSaving() {
    await this.form.getByRole('button', { name: 'Cancel' }).click();
    await this.expectFormClosed();
  }

  async create(fields) {
    await this.startNew(fields);
    await this.submit();
    await this.expectFormClosed();
  }

  /** Changes only the given fields of an existing notification. */
  async edit(message, fields) {
    await this.item(message).getByRole('button', { name: 'Edit' }).click();
    await this.fill(fields);
    await this.submit();
    await this.expectFormClosed();
  }

  // Actions on one notification ----------------------------------------------------------------------

  cancel(message) {
    return confirming(this.page, () => this.item(message).getByRole('button', { name: 'Cancel' }).click());
  }

  /** Starts to cancel, then changes their mind. */
  cancelButBackOut(message) {
    return backingOut(this.page, () => this.item(message).getByRole('button', { name: 'Cancel' }).click());
  }

  sendNow(message) { return this.item(message).getByRole('button', { name: 'Send now' }).click(); }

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
