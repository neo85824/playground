/** The start page at "/". */
class Portal {
  constructor(page) { this.page = page; }

  open() { return this.page.goto('/'); }
  openNotifications() { return this.page.getByRole('link', { name: /notifications/i }).click(); }
  openFlashcards() { return this.page.getByRole('link', { name: /flashcards/i }).click(); }
}

module.exports = { Portal };
