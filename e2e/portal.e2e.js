const { test, expect } = require('./pages/fixtures');

test('leads to the notifications app', async ({ page, portal }) => {
  await portal.open();
  await portal.openNotifications();
  await expect(page).toHaveURL(/\/notifications\/?$/);
  await expect(page.getByText('Move it to the dryer')).toBeVisible();
});

test('leads to the flashcard app', async ({ page, portal, library }) => {
  await portal.open();
  await portal.openFlashcards();
  await expect(page).toHaveURL(/\/flashcard\/?$/);
  await library.expectDeck('駅の日本語');
});

test('bookmarks into the apps keep working', async ({ page, deck, library, api }) => {
  await page.goto('/notifications');
  await expect(page.getByText('Move it to the dryer')).toBeVisible();

  await page.goto('/flashcard');
  await library.expectDeck('駅の日本語');

  const { id } = await api.deckNamed('駅の日本語');
  await page.goto(`/flashcard/decks/${id}`);
  await deck.expectName('駅の日本語');
});
