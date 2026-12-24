// The flashcard home when something goes wrong, and taking a deletion back.
const { test, expect } = require('./pages/fixtures');
const { dateFromNow, unique } = require('./pages/api');

const schedule = { ease_factor: 2.6, interval_days: 15, repetitions: 3, due_date: dateFromNow(4) };

/** A folder with one deck in it, and one deck outside. */
async function shelf(api) {
  const folder = await api.addFolder(unique('Folder'));
  const inside = await api.addDeck({ folderId: folder.id, cards: [['一', 'one', schedule]] });
  const outside = await api.addDeck({ cards: [['二', 'two']] });
  return { folder, inside, outside };
}

test('changing the folder clears the selection', async ({ library, api }) => {
  const { folder, inside } = await shelf(api);
  await library.open();
  await library.selectDecks([inside.name]);
  await library.selected(1);
  await library.selectFolder(folder.name);
  await library.heading(folder.name);
  await library.expectDeck(inside.name);
  await library.selected(0);
});

test('"No folder" means no folder, also while a folder is selected', async ({ library, api }) => {
  const { folder } = await shelf(api);
  await library.open();
  await library.selectFolder(folder.name);
  const name = unique('Loose');
  const form = await library.startNewDeck({ name });
  await expect(form.locator('select')).toHaveValue(String(folder.id));
  await form.locator('select').selectOption({ label: 'No folder' });
  await expect(form.locator('select')).toHaveValue('');
  await form.getByRole('button', { name: 'Create' }).dblclick();
  await expect.poll(async () => (await api.decks()).filter((d) => d.name === name).map((d) => d.folder_id)).toEqual([null]);
});

test('a late answer for the folder left behind is ignored', async ({ page, library, api }) => {
  const { folder, inside, outside } = await shelf(api);
  await library.open();
  await library.expectDeck(outside.name);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route(`**/api/decks?folder_id=${folder.id}`, async (route) => { await gate; await route.continue(); });
  await library.selectFolder(folder.name);
  await expect(page.getByText('Loading…')).toBeVisible();
  await library.expectDeck(outside.name, false); // not the other folder's decks under this folder's name
  await library.showAllDecks();
  await library.expectDeck(outside.name);
  release();
  await page.waitForLoadState('networkidle');
  await library.expectDeck(outside.name);
  await library.expectDeck(inside.name);
});

test('a deleted deck can be taken back, with its cards and their schedule', async ({ library, api }) => {
  const { inside, outside } = await shelf(api);
  await library.open();
  await library.deleteDeck(inside.name);
  await library.expectDeck(inside.name, false);
  await expect(library.undoBar()).toContainText(`Deleted ${inside.name}`);
  await library.undoDelete();
  await library.expectDeck(inside.name);
  await expect(library.undoBar()).toBeHidden();
  expect((await api.deck(inside.id)).cards).toEqual(inside.cards);
  await library.expectDeck(outside.name);
});

test('several deleted decks come back together; the offer ends after ten seconds', async ({ page, library, api }) => {
  const { inside, outside } = await shelf(api);
  await page.clock.install();
  await library.open();
  await library.selectDecks([inside.name, outside.name]);
  await library.deleteSelected();
  await expect(library.undoBar()).toContainText('Deleted 2 decks');
  await library.undoDelete();
  await library.expectDeck(inside.name);
  await library.expectDeck(outside.name);

  await library.deleteDeck(outside.name);
  await expect(library.undoBar().getByRole('button', { name: 'Undo' })).toBeEnabled(); // the deletion is through
  await page.clock.fastForward(9_000);
  await expect(library.undoBar()).toBeVisible();
  await page.clock.fastForward(1_500);
  await expect(library.undoBar()).toBeHidden();
});

test('decks that could not be deleted are reported, and the others are deleted', async ({ page, library, api }) => {
  const { inside, outside } = await shelf(api);
  await page.route(`**/api/decks/${outside.id}`, (route) => route.fulfill({ status: 500, json: { error: 'database is locked' } }));
  await library.open();
  await library.selectDecks([inside.name, outside.name]);
  await library.deleteSelected();
  await expect(library.problem()).toContainText('1 of 2 decks could not be deleted. database is locked');
  await library.expectDeck(inside.name, false);
  await library.expectDeck(outside.name);
  await library.selected(1);
});

test('an Undo that fails can be tried again', async ({ page, library, api }) => {
  const { inside } = await shelf(api);
  await library.open();
  await library.deleteDeck(inside.name);
  await page.route('**/api/decks/restore', (route) => route.abort());
  await library.undoDelete();
  await expect(library.undoBar()).toContainText('Could not bring back');
  await page.unroute('**/api/decks/restore');
  await library.undoDelete();
  await library.expectDeck(inside.name);
});

test('decks that cannot be loaded say so, not "No decks yet"', async ({ page, library, api }) => {
  const { outside } = await shelf(api);
  await page.route('**/api/decks', (route) => route.abort());
  await library.open();
  await expect(library.problem()).toContainText('Could not load the decks.');
  await expect(page.getByText('No decks yet')).toBeHidden();
  await page.unroute('**/api/decks');
  await library.retry();
  await library.expectDeck(outside.name);
});
