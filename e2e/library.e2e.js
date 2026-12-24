// The flashcard home: folders, decks, and how they are shown.
const { test, expect } = require('./pages/fixtures');
const { unique } = require('./pages/api');

test.describe('folders', () => {
  test('can be created, renamed and deleted; decks inside survive', async ({ library, api }) => {
    const [name, renamed, deckName] = [unique('N5'), unique('N4'), unique('文法')];
    await library.open();
    await library.createFolder(name);
    await library.expectFolder(name);
    const { id } = await api.folder(name);
    await api.addDeck({ name: deckName, folderId: id, cards: [['犬', '狗']] });

    await library.renameFolder(name, renamed);
    expect(await api.folder(renamed)).toMatchObject({ id });
    await library.expectFolder(name, false);

    await library.deleteFolder(renamed);
    await library.expectFolder(renamed, false);
    expect(await api.folder(renamed)).toBeUndefined();
    const deck = await api.deckNamed(deckName);
    expect(deck).toMatchObject({ folder_id: null, card_count: 1 });
  });

  test('filter the decks', async ({ library, api }) => {
    const [folderName, inside, outside] = [unique('Travel'), unique('inside'), unique('outside')];
    const folder = await api.addFolder(folderName);
    await api.addDeck({ name: inside, folderId: folder.id });
    await api.addDeck({ name: outside });

    await library.open();
    await library.expectDeck(inside);
    await library.expectDeck(outside);

    await library.selectFolder(folderName);
    await library.expectDeck(outside, false);
    await library.expectDeck(inside);

    await library.showAllDecks();
    await library.expectDeck(outside);
    await library.expectDeck(inside);
  });

  test('deleting the selected folder goes back to all decks', async ({ library, api }) => {
    const [folderName, inside, outside] = [unique('Temp'), unique('inside'), unique('outside')];
    const folder = await api.addFolder(folderName);
    await api.addDeck({ name: inside, folderId: folder.id });
    await api.addDeck({ name: outside });

    await library.open();
    await library.selectFolder(folderName);
    await library.expectDeck(outside, false);
    await library.deleteFolder(folderName);
    await library.expectDeck(outside);
    await library.expectDeck(inside);
  });
});

test.describe('decks', () => {
  test('show their number of cards and open on click', async ({ page, library, deck, api }) => {
    const { id, name } = await api.addDeck({ description: 'Two animals', cards: [['犬', '狗'], ['猫', '貓']] });
    await library.open();
    await library.expectDeck(name);
    expect(await library.cardCount(name)).toBe(2);

    await library.openDeck(name);
    await expect(page).toHaveURL(new RegExp(`/flashcard/decks/${id}$`));
    await deck.expectWords(['犬', '猫']);
    await deck.goBack();
    await library.expectDeck(name);
  });

  test('can be created with a description in a folder', async ({ library, deck, api }) => {
    const [name, folderName] = [unique('買い物'), unique('Shop')];
    const folder = await api.addFolder(folderName);
    await library.open();
    await library.createDeck({ name, description: 'At the counter', folder: folderName });

    await deck.expectName(name);
    await deck.expectText('At the counter');
    expect(await api.deckNamed(name)).toMatchObject({ description: 'At the counter', folder_id: folder.id });
  });

  test('created while a folder is selected land in that folder', async ({ library, api }) => {
    const [name, folderName] = [unique('deck'), unique('Current')];
    const folder = await api.addFolder(folderName);
    await library.open();
    await library.selectFolder(folderName);
    await library.createDeck({ name });
    expect(await api.deckNamed(name)).toMatchObject({ folder_id: folder.id });
  });

  test('creating one can be abandoned', async ({ library, api }) => {
    const name = unique('never mind');
    await library.open();
    await library.createDeckButBackOut({ name });
    expect(await api.deckNamed(name)).toBeUndefined();
  });

  test('deleting asks first; studied decks can be deleted too', async ({ library, api }) => {
    const { id, name, cards } = await api.addDeck({ cards: [['犬', '狗']] });
    await api.recordLearnAnswer(id, cards[0].id, true);
    await library.open();

    await library.deleteDeckButBackOut(name);
    await library.expectDeck(name);
    expect(await api.deckNamed(name)).toBeTruthy();

    await library.deleteDeck(name);
    await library.expectDeck(name, false);
    expect(await api.deckNamed(name)).toBeUndefined();
  });
});

test.describe('several decks at once', () => {
  test('can be moved into a folder and out again', async ({ library, api }) => {
    const folderName = unique('Target');
    const folder = await api.addFolder(folderName);
    const [a, b, other] = await Promise.all(['a', 'b', 'other'].map((n) => api.addDeck({ name: unique(n) })));
    const folderOf = async (deck) => (await api.deckNamed(deck.name)).folder_id;

    await library.open();
    await library.selectDecks([a.name, b.name]);
    await library.moveSelectedTo(folderName);
    expect(await Promise.all([a, b, other].map(folderOf))).toEqual([folder.id, folder.id, null]);

    await library.selectFolder(folderName);
    await library.expectDeck(other.name, false);
    await library.expectDeck(a.name);
    await library.selectAllDecks();
    await library.moveSelectedTo(null);
    expect(await Promise.all([a, b, other].map(folderOf))).toEqual([null, null, null]);
  });

  test('can be deleted', async ({ library, api }) => {
    const [a, b, keep] = await Promise.all(['a', 'b', 'keep'].map((n) => api.addDeck({ name: unique(n) })));
    await library.open();
    await library.selectDecks([a.name, b.name, keep.name]);
    await library.tile(keep.name).click(); // changed their mind about this one
    await library.deleteSelected();

    await library.expectDeck(a.name, false);
    await library.expectDeck(b.name, false);
    await library.expectDeck(keep.name);
    const left = (await api.decks()).map((d) => d.name);
    expect(left).toContain(keep.name);
    expect(left).not.toContain(a.name);
    expect(left).not.toContain(b.name);
  });
});

test.describe('remembered in the browser', () => {
  test('grid or list view', async ({ page, library, api, onPhone }) => {
    test.skip(onPhone, 'the switch only exists on wide screens');
    await library.open();
    await library.setView('list');
    await library.expectDeck('駅の日本語');
    expect(await api.storedInBrowser(page, 'deckViewMode')).toBe('list');

    await page.reload();
    await library.expectDeck('駅の日本語');
    expect(await library.cardCount('駅の日本語')).toBe(12);
    expect(await api.storedInBrowser(page, 'deckViewMode')).toBe('list');

    await library.setView('grid');
    await library.expectDeck('駅の日本語');
    expect(await api.storedInBrowser(page, 'deckViewMode')).toBe('grid');
  });

  for (const view of ['list', 'grid']) {
    test(`a ${view} view chosen on an earlier visit`, async ({ page, library, deck, api }) => {
      await api.leaveInBrowser(page, { deckViewMode: view });
      await library.open();
      await library.openDeck('駅の日本語');
      await deck.expectName('駅の日本語');
    });
  }

  test('a theme the old app wrote by itself does not turn the light on', async ({ page, library, api }) => {
    await api.leaveInBrowser(page, { theme: 'light' });
    await library.open();
    await library.expectDeck('駅の日本語');
    expect(await library.isDark()).toBe(true);
  });

  test('dark or light theme', async ({ page, library, deck, api }) => {
    await library.open();
    expect(await library.isDark()).toBe(true); // the default
    await library.toggleTheme();
    await expect.poll(() => library.isDark()).toBe(false);
    expect(await api.storedInBrowser(page, 'theme')).toBe('light');

    await library.openDeck('駅の日本語');
    await deck.expectName('駅の日本語');
    await page.reload();
    await deck.expectName('駅の日本語');
    expect(await library.isDark()).toBe(false);

    await deck.goBack();
    await library.toggleTheme();
    await expect.poll(() => api.storedInBrowser(page, 'theme')).toBe('dark');
  });
});
