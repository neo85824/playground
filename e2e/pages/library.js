/**
 * The flashcard home: folders and decks. Folders live in a column on desktop and in a panel plus a row of tabs
 * on phones; callers don't have to care.
 */
const { expect } = require('@playwright/test');
const { confirming, backingOut } = require('./dialogs');

class Library {
  constructor(page, onPhone) {
    this.page = page;
    this.onPhone = onPhone;
    this.main = page.locator('main');
    this.sidebar = page.locator('aside');
    this.sheet = page.getByRole('dialog', { name: 'Folders' });
    /** Where folders are renamed, deleted and added. */
    this.manager = onPhone ? this.sheet : this.sidebar;
  }

  open() { return this.page.goto('/flashcard/'); }

  // Folders ------------------------------------------------------------------------------------------

  openSheet() { return this.main.getByRole('button', { name: 'Folders' }).click(); }

  /** The element that holds one folder with its rename and delete buttons. */
  folder(name) {
    return this.manager.getByTestId('folder').filter({ has: this.page.getByText(name, { exact: true }) });
  }

  async createFolder(name) {
    if (this.onPhone) await this.openSheet();
    await this.manager.getByPlaceholder('Folder name').fill(name);
    await this.manager.getByRole('button', { name: 'Add folder' }).click();
    if (this.onPhone) await expect(this.sheet).toBeHidden();
  }

  async renameFolder(name, newName) {
    if (this.onPhone) await this.openSheet();
    await this.folder(name).getByRole('button', { name: 'Rename' }).click();
    const input = this.page.locator('input:focus');
    await input.fill(newName);
    await input.press('Enter');
    await expect(this.folder(newName)).toBeVisible();
    if (this.onPhone) await this.closeSheet();
  }

  async deleteFolder(name) {
    if (this.onPhone) await this.openSheet();
    await confirming(this.page, () => this.folder(name).getByRole('button', { name: 'Delete' }).click());
    await expect(this.folder(name)).toBeHidden();
    if (this.onPhone) await this.closeSheet();
  }

  closeSheet() { return this.sheet.getByRole('button', { name: 'Close' }).click(); }

  folderTab(name) {
    const bar = this.onPhone ? this.page.getByTestId('folder-tabs') : this.sidebar.getByTestId('folders');
    return bar.getByRole('button').filter({ has: this.page.getByText(name, { exact: true }) })
      .or(bar.getByRole('button', { name, exact: true }));
  }

  /** Shows one folder's decks. */
  selectFolder(name) { return this.folderTab(name).first().click(); }
  showAllDecks() { return this.folderTab(this.onPhone ? 'All' : 'All Decks').click(); }

  /** Waits until the folder is offered as a filter (or no longer is). */
  expectFolder(name, exists = true) { return expect(this.folderTab(name)).toHaveCount(exists ? 1 : 0); }

  // Decks --------------------------------------------------------------------------------------------

  /** One deck, in either view. */
  tile(name) {
    return this.main.getByTestId('deck').filter({ has: this.page.getByText(name, { exact: true }) });
  }

  expectDeck(name, exists = true) { return expect(this.tile(name)).toHaveCount(exists ? 1 : 0); }

  async cardCount(name) {
    const count = this.tile(name).getByTestId('card-count');
    return parseInt(await count.innerText(), 10);
  }

  openDeck(name) { return this.tile(name).click(); }

  async startNewDeck({ name, description, folder } = {}) {
    await this.main.getByRole('button', { name: 'New deck' }).click();
    const form = this.page.locator('form', { hasText: 'New deck' });
    if (name) await form.getByPlaceholder('Deck name').fill(name);
    if (description) await form.getByPlaceholder('Description (optional)').fill(description);
    if (folder) await form.locator('select').selectOption({ label: folder });
    return form;
  }

  /** Creates a deck; the app then opens it. */
  async createDeck(fields) {
    const form = await this.startNewDeck(fields);
    await form.getByRole('button', { name: 'Create' }).click();
    await this.page.waitForURL(/\/flashcard\/decks\/\d+$/);
  }

  async createDeckButBackOut(fields) {
    const form = await this.startNewDeck(fields);
    await form.getByRole('button', { name: 'Cancel' }).click();
    await expect(form).toBeHidden();
  }

  async pressDelete(name) {
    await this.tile(name).getByTitle('Delete deck').click();
  }

  deleteDeck(name) { return confirming(this.page, () => this.pressDelete(name)); }
  deleteDeckButBackOut(name) { return backingOut(this.page, () => this.pressDelete(name)); }

  // Several decks at once ----------------------------------------------------------------------------

  async selectDecks(names) {
    await this.main.getByRole('button', { name: 'Select', exact: true }).click();
    for (const name of names) await this.tile(name).click();
  }

  async selectAllDecks() {
    await this.main.getByRole('button', { name: 'Select', exact: true }).click();
    await this.main.locator('label', { hasText: 'Select all' }).click();
  }

  /** folder: a folder's name, or null for "no folder". */
  async moveSelectedTo(folder) {
    const opener = this.main.getByRole('button', { name: 'Move to folder' });
    await opener.click();
    await opener.locator('xpath=following-sibling::div').getByRole('button', { name: folder ?? 'No folder', exact: true }).click();
    await expect(opener).toBeHidden();
  }

  deleteSelected() {
    return confirming(this.page, () => this.main.getByTestId('bulk').getByRole('button', { name: 'Delete', exact: true }).click());
  }

  // Undo and failures --------------------------------------------------------------------------------

  undoBar() { return this.page.getByTestId('undo'); }
  undoDelete() { return this.undoBar().getByRole('button', { name: 'Undo' }).click(); }
  problem() { return this.page.getByRole('alert'); }
  retry() { return this.page.getByRole('button', { name: 'Retry' }).click(); }
  selected(count) { return expect(this.main.locator('label', { hasText: count ? `${count} selected` : 'Select all' })).toBeVisible(); }
  heading(name) { return expect(this.main.getByRole('heading', { level: 2, name })).toBeVisible(); }

  // Look ---------------------------------------------------------------------------------------------

  /** 'grid' or 'list'. Desktop only. */
  setView(view) { return this.main.getByTitle(view === 'list' ? 'List view' : 'Grid view').click(); }

  toggleTheme() { return this.page.getByTitle('Toggle dark mode').click(); }

  isDark() { return this.page.evaluate(() => document.documentElement.getAttribute('data-theme') === 'dark'); }
}

module.exports = { Library };
