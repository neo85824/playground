/** The start page at "/". */
class Portal {
  constructor(page) { this.page = page; }

  open() { return this.page.goto('/'); }
  openNotifications() { return this.page.getByRole('link', { name: 'Reminders', exact: true }).click(); }
  openFlashcards() { return this.page.getByRole('link', { name: 'Cards', exact: true }).click(); }
}

module.exports = { Portal };
