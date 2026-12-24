/** One deck: its name, its cards, importing and exporting, and the way into the study modes. */
const fs = require('fs');
const { expect } = require('@playwright/test');
const { confirming, backingOut } = require('./dialogs');

const MODES = { card: 'Card Mode', learn: 'Learn Mode', quiz: 'Quiz Mode', review: 'Spaced Rep' };

class Deck {
  constructor(page) {
    this.page = page;
    this.rows = page.getByTestId('card');
    this.header = page.getByTestId('deck-head');
    this.toolbar = page.getByTestId('cards-toolbar');
    this.dialog = page.getByRole('dialog');
  }

  async open(id) {
    await this.page.goto(`/flashcard/decks/${id}`);
    await expect(this.toolbar).toBeVisible();
  }

  // By name: for a moment after a click the old screen, with its own h1 elements, is still up (React renders the new
  // route in a transition), and a locator that matches two elements fails at once instead of waiting.
  expectName(name) { return expect(this.page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible(); }
  expectText(text) { return expect(this.page.getByText(text, { exact: true })).toBeVisible(); }
  goBack() { return this.page.getByRole('button', { name: /Back/ }).click(); }

  // Name and description -----------------------------------------------------------------------------

  async startEditInfo({ name, description }) {
    await this.header.getByRole('button', { name: 'Edit deck' }).click();
    if (name !== undefined) await this.page.getByPlaceholder('Deck name').fill(name);
    if (description !== undefined) await this.page.getByPlaceholder('Description (optional)').fill(description);
  }

  async editInfo(fields) {
    await this.startEditInfo(fields);
    await this.page.getByRole('button', { name: 'Save' }).click();
    await expect(this.page.locator('h1')).toBeVisible();
  }

  async editInfoButBackOut(fields) {
    await this.startEditInfo(fields);
    await this.page.getByRole('button', { name: 'Cancel' }).click();
  }

  // Cards --------------------------------------------------------------------------------------------

  row(word) { return this.rows.filter({ has: this.page.getByText(word, { exact: true }) }); }

  /** The words in the card list, from top to bottom. */
  expectWords(words) { return expect(this.page.getByTestId('card-word')).toHaveText(words); }

  async addCard(word, translation) {
    await this.page.getByRole('button', { name: '+ Add card' }).click();
    await this.page.getByPlaceholder('Word', { exact: true }).fill(word);
    await this.page.getByPlaceholder('Translation', { exact: true }).fill(translation);
    await this.page.getByRole('button', { name: 'Save' }).click();
    await expect(this.page.getByPlaceholder('Word', { exact: true })).toBeHidden();
  }

  saveButton() { return this.page.getByRole('button', { name: /^(Save|Saving…)$/ }); }
  problem() { return this.page.getByRole('alert'); }
  retry() { return this.page.getByRole('button', { name: 'Retry', exact: true }).click(); }
  expectScreen(heading) { return expect(this.page.getByRole('heading', { name: heading })).toBeVisible(); }
  visit(id) { return this.page.goto(`/flashcard/decks/${id}`); }
  expectSelected(count) { return expect(this.page.locator('label', { hasText: count ? `${count} selected` : 'Select all' })).toBeVisible(); }
  selectAll() { return this.page.locator('label', { hasText: 'Select all' }).click(); }

  async startAddCard(word, translation) {
    await this.page.getByRole('button', { name: '+ Add card' }).click();
    await this.page.getByPlaceholder('Word', { exact: true }).fill(word);
    await this.page.getByPlaceholder('Translation', { exact: true }).fill(translation);
  }

  async startEditCard(word, pair) {
    await this.row(word).getByRole('button', { name: 'Edit' }).click();
    await this.startEditCardFields(pair);
  }

  /** Types into the card that is being edited. */
  async startEditCardFields([newWord, newTranslation]) {
    const fields = this.rows.locator('input');
    await fields.nth(0).fill(newWord);
    await fields.nth(1).fill(newTranslation);
  }

  async editCard(word, pair) {
    await this.startEditCard(word, pair);
    await this.rows.getByRole('button', { name: 'Save' }).click();
    await expect(this.rows.locator('input')).toHaveCount(0);
  }

  async editCardButBackOut(word, pair) {
    await this.startEditCard(word, pair);
    await this.rows.getByRole('button', { name: 'Cancel' }).click();
  }

  async pressDelete(word) {
    await this.row(word).getByRole('button', { name: 'Delete' }).click();
  }

  deleteCard(word) { return confirming(this.page, () => this.pressDelete(word)); }
  deleteCardButBackOut(word) { return backingOut(this.page, () => this.pressDelete(word)); }

  search(text) { return this.toolbar.getByPlaceholder('Search…').fill(text); }

  startSelecting() { return this.toolbar.getByRole('button', { name: 'Select', exact: true }).click(); }

  async selectCards(words) {
    await this.startSelecting();
    for (const word of words) await this.row(word).click();
  }

  /** Selects every card that is listed, which is only the matches while a search is active. */
  async selectAllCards() {
    await this.startSelecting();
    await this.page.locator('label', { hasText: 'Select all' }).click();
  }

  deleteSelected() {
    return confirming(this.page, () => this.page.getByTestId('bulk').getByRole('button', { name: 'Delete', exact: true }).click());
  }

  undoBar() { return this.page.getByTestId('undo'); }
  undoDelete() { return this.undoBar().getByRole('button', { name: 'Undo' }).click(); }
  folderSelect() { return this.header.getByRole('combobox'); }

  // Import and export --------------------------------------------------------------------------------

  importPreview() { return this.dialog.getByTestId('import-preview'); }
  importButton() { return this.dialog.getByRole('button', { name: /^Import(ing…| \d+ cards?)?$/ }); }
  importResult() { return this.dialog.getByRole('status'); }

  async startPaste(text) {
    await this.toolbar.getByRole('button', { name: 'Paste text' }).click();
    if (text !== undefined) await this.dialog.locator('textarea').fill(text);
  }

  async chooseFile(content, name = 'cards.csv') {
    await this.toolbar.getByRole('button', { name: 'Import CSV' }).click();
    await this.dialog.locator('input[type="file"]').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(content) });
  }

  /** Imports what the open dialog previews, and closes it. */
  async confirmImport() {
    await this.importButton().click();
    await expect(this.importResult()).toBeVisible();
    await this.dialog.getByRole('button', { name: 'Done' }).click();
    await expect(this.dialog).toBeHidden();
  }

  async pasteImport(text) {
    await this.startPaste(text);
    await this.confirmImport();
  }

  async importCsv(content) {
    await this.chooseFile(content);
    await this.confirmImport();
  }

  /** Downloads the deck: { fileName, content }. */
  async exportCsv() {
    const started = this.page.waitForEvent('download');
    await this.toolbar.getByRole('button', { name: 'Export CSV' }).click();
    const download = await started;
    return { fileName: download.suggestedFilename(), content: fs.readFileSync(await download.path(), 'utf8') };
  }

  // Studying -----------------------------------------------------------------------------------------

  /** mode: card, learn, quiz or review. */
  modeButton(mode) { return this.page.getByRole('button', { name: MODES[mode] }); }
  study(mode) { return this.modeButton(mode).click(); }
  expectCanStudy(mode, can) { return can ? expect(this.modeButton(mode)).toBeEnabled() : expect(this.modeButton(mode)).toBeDisabled(); }
}

module.exports = { Deck };
