// The owner login: signing in, coming back to the page asked for, and a session that ends while a page is open.
const { test, expect } = require('./pages/fixtures');

const PASSWORD = 'correct horse battery';
test.use({ password: PASSWORD, signedIn: false });

const passwordField = (page) => page.getByLabel('Password');
const signIn = async (page, password = PASSWORD) => {
  await passwordField(page).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
};

test('a page asked for while signed out opens after signing in', async ({ page, api }) => {
  const deck = await api.addDeck({ cards: [['一', 'one']] });
  await page.goto(`/flashcard/decks/${deck.id}`);
  await expect(page).toHaveURL(`/login?next=${encodeURIComponent(`/flashcard/decks/${deck.id}`)}`);
  await signIn(page, 'wrong');
  await expect(page.getByRole('alert')).toHaveText('That password is not right. Try again.');
  await signIn(page);
  await expect(page).toHaveURL(`/flashcard/decks/${deck.id}`);
  await expect(page.getByRole('heading', { level: 1, name: deck.name })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: deck.name })).toBeVisible();
});

test('the portal and both apps open after one sign-in', async ({ page }) => {
  await page.goto('/');
  await signIn(page);
  for (const [url, heading] of [['/', 'Playground'], ['/notifications/', /Reminders|Notifications/], ['/flashcard/', /All Decks/]]) {
    await page.goto(url);
    await expect(page).toHaveURL(url);
    await expect(page.getByRole('heading', { name: heading }).first()).toBeVisible();
  }
});

test('when the session ends during study, signing in again leads back and the session goes on', async ({ page, context, api }) => {
  const deck = await api.addDeck({ cards: [['一', 'one'], ['二', 'two']] });
  const address = `/flashcard/decks/${deck.id}/sr`;
  await page.goto(address);
  await signIn(page);
  const grade = async () => {
    await page.getByRole('button', { name: /^Front/ }).click();
    await page.getByRole('button', { name: /\d ?Good/ }).click();
  };
  await grade();
  await expect(page.getByText('1 remaining')).toBeVisible();

  await context.clearCookies();
  await grade();
  await expect(page).toHaveURL(`/login?next=${encodeURIComponent(address)}`);
  await signIn(page);
  await expect(page).toHaveURL(address);
  await expect(page.getByText('1/2 done')).toBeVisible();
});

test('saving a reminder after the session ended goes to the login page', async ({ page, context, notifications }) => {
  await page.goto('/notifications/');
  await signIn(page);
  await notifications.startNew({ message: 'Water the plants' });
  await context.clearCookies();
  await notifications.submit();
  await expect(page).toHaveURL(`/login?next=${encodeURIComponent('/notifications/')}`);
});
