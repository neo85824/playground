const { test, expect } = require('./pages/fixtures');
const { unique } = require('./pages/api');

const ANIMALS = [['Dog', '狗'], ['Cat', '貓'], ['Bird', '鳥'], ['Hotdog', '熱狗']];

test.describe('name and description', () => {
  test('can be edited', async ({ deck, api }) => {
    const { id } = await api.addDeck({ description: 'old' });
    const name = unique('居酒屋');
    await deck.open(id);

    await deck.editInfoButBackOut({ name: 'not this', description: 'nor this' });
    expect(await api.deck(id)).toMatchObject({ description: 'old' });

    await deck.editInfo({ name, description: 'Ordering drinks' });
    await deck.expectName(name);
    await deck.expectText('Ordering drinks');
    expect(await api.deck(id)).toMatchObject({ name, description: 'Ordering drinks' });
  });

  test('the description can be removed, and the folder stays', async ({ deck, api }) => {
    const folder = await api.addFolder(unique('Folder'));
    const { id, name } = await api.addDeck({ description: 'gone soon', folderId: folder.id });
    await deck.open(id);
    await deck.editInfo({ description: '' });
    await deck.expectName(name);
    const saved = await api.deck(id);
    expect(saved.description || null).toBeNull();
    expect(saved.folder_id).toBe(folder.id);
  });
});

test.describe('cards', () => {
  test('can be added, in order', async ({ deck, api }) => {
    const { id } = await api.addDeck({ cards: [['犬', '狗']] });
    await deck.open(id);
    await deck.addCard('  猫 ', ' 貓  ');
    await deck.addCard('お箸を一膳ください', '請給我一雙筷子');
    await deck.expectWords(['犬', '猫', 'お箸を一膳ください']);
    expect(await api.pairs(id)).toEqual([['犬', '狗'], ['猫', '貓'], ['お箸を一膳ください', '請給我一雙筷子']]);
  });

  test('can be edited without losing their review schedule', async ({ deck, api }) => {
    const schedule = { ease_factor: 2.36, interval_days: 6, repetitions: 2, due_date: '2027-01-05' };
    const { id } = await api.addDeck({ cards: [['犬', '猫', schedule], ['鳥', '鳥']] });
    await deck.open(id);

    await deck.editCardButBackOut('犬', ['x', 'y']);
    await deck.expectWords(['犬', '鳥']);

    await deck.editCard('犬', ['いぬ', '狗']);
    await deck.expectWords(['いぬ', '鳥']);
    expect(await api.pairs(id)).toEqual([['いぬ', '狗'], ['鳥', '鳥']]);
    expect(await api.schedule(id, 'いぬ')).toEqual(schedule);
  });

  test('can be deleted one at a time, also after studying them', async ({ deck, api }) => {
    const { id, cards } = await api.addDeck({ cards: ANIMALS });
    await api.recordLearnAnswer(id, cards[1].id, true);
    await deck.open(id);

    await deck.deleteCardButBackOut('Cat');
    await deck.expectWords(['Dog', 'Cat', 'Bird', 'Hotdog']);

    await deck.deleteCard('Cat');
    await deck.expectWords(['Dog', 'Bird', 'Hotdog']);
    expect(await api.pairs(id)).toHaveLength(3);
  });

  test('can be searched by either side', async ({ deck, api }) => {
    const { id } = await api.addDeck({ cards: ANIMALS });
    await deck.open(id);
    await deck.search('DOG');
    await deck.expectWords(['Dog', 'Hotdog']);
    await deck.search('鳥');
    await deck.expectWords(['Bird']);
    await deck.search('elephant');
    await deck.expectWords([]);
    await deck.search('');
    await deck.expectWords(['Dog', 'Cat', 'Bird', 'Hotdog']);
  });

  test('can be deleted several at a time', async ({ deck, api }) => {
    const { id } = await api.addDeck({ cards: ANIMALS });
    await deck.open(id);
    await deck.selectCards(['Dog', 'Bird']);
    await deck.deleteSelected();
    await deck.expectWords(['Cat', 'Hotdog']);
    expect(await api.pairs(id)).toEqual([['Cat', '貓'], ['Hotdog', '熱狗']]);
  });

  test('"select all" during a search takes only the matches', async ({ deck, api }) => {
    const { id } = await api.addDeck({ cards: ANIMALS });
    await deck.open(id);
    await deck.search('dog');
    await deck.expectWords(['Dog', 'Hotdog']);
    await deck.selectAllCards();
    await deck.deleteSelected();
    await expect.poll(() => api.pairs(id)).toEqual([['Cat', '貓'], ['Bird', '鳥']]);
  });

  test('deleted cards can be brought back, with their schedule', async ({ deck, api }) => {
    const { id, cards } = await api.addDeck({ cards: ANIMALS });
    await api.call('POST', `/api/cards/${cards[0].id}/review`, { quality: 5 });
    const before = (await api.call('GET', `/api/decks/${id}`)).cards;
    await deck.open(id);

    await deck.deleteCard('Dog');
    await deck.expectWords(['Cat', 'Bird', 'Hotdog']);
    await deck.selectCards(['Bird']);
    await deck.deleteSelected();
    await deck.expectWords(['Cat', 'Hotdog']);
    await expect(deck.undoBar()).toContainText('Deleted 2 cards');

    await deck.undoDelete();
    await deck.expectWords(['Dog', 'Cat', 'Bird', 'Hotdog']);
    await expect(deck.undoBar()).toBeHidden();
    expect((await api.call('GET', `/api/decks/${id}`)).cards).toEqual(before);
  });

  test('the deck can be moved to a folder and out of it', async ({ deck, api }) => {
    const folder = await api.call('POST', '/api/folders', { name: 'Trips' });
    const { id, name } = await api.addDeck({ cards: ANIMALS });
    await deck.open(id);

    await deck.folderSelect().selectOption({ label: 'Trips' });
    await expect.poll(async () => (await api.call('GET', `/api/decks/${id}`)).folder_id).toBe(folder.id);
    await deck.folderSelect().selectOption({ label: 'No folder' });
    await expect.poll(async () => (await api.call('GET', `/api/decks/${id}`)).folder_id).toBe(null);
    await deck.expectName(name);
  });
});

test.describe('importing', () => {
  const pasted = {
    'tab-separated lines': { text: '駅\t車站\n空港\t機場, 航廈', cards: [['駅', '車站'], ['空港', '機場, 航廈']] },
    'comma-separated lines': { text: '駅,車站\n 空港 , 機場 ', cards: [['駅', '車站'], ['空港', '機場']] },
    'quoted fields': { text: '"駅","車站"\n"say ""hi""","打招呼"', cards: [['駅', '車站'], ['say "hi"', '打招呼']] },
    'lines that are no pair': { text: '\n駅\t車站\njust one thing\n\t\n空港\t機場\n\n', cards: [['駅', '車站'], ['空港', '機場']] },
  };
  for (const [what, { text, cards }] of Object.entries(pasted)) {
    test(`pasted text: ${what}`, async ({ deck, api }) => {
      const { id } = await api.addDeck({ cards: [['先', '先']] });
      await deck.open(id);
      await deck.pasteImport(text);
      await deck.expectWords(['先', ...cards.map(([word]) => word)]);
      expect(await api.pairs(id)).toEqual([['先', '先'], ...cards]);
    });
  }

  test('a CSV file, after the cards that are there', async ({ deck, api }) => {
    const { id } = await api.addDeck({ cards: [['先', '先']] });
    await deck.open(id);
    await deck.importCsv('word,translation\n駅,車站\n"次は、上野です。","下一站, 上野"\n"say ""hi""",打招呼\n,沒有字\n');
    await deck.expectWords(['先', '駅', '次は、上野です。', 'say "hi"']);
    expect(await api.pairs(id)).toEqual([['先', '先'], ['駅', '車站'], ['次は、上野です。', '下一站, 上野'], ['say "hi"', '打招呼']]);
  });

  test('a CSV file with capitalised headers and extra columns', async ({ deck, api }) => {
    const { id } = await api.addDeck();
    await deck.open(id);
    await deck.importCsv('No,Word,Translation\r\n1,駅,車站\r\n2,空港,機場\r\n');
    await deck.expectWords(['駅', '空港']);
    expect(await api.pairs(id)).toEqual([['駅', '車站'], ['空港', '機場']]);
  });
});

test('exporting gives a CSV that can be imported again', async ({ deck, api }) => {
  const cards = [['改札口', '驗票口'], ['say "hi"', '打招呼, 問好'], ['お出口は右側です', '出口在右側']];
  const { id, name } = await api.addDeck({ name: unique('駅の日本語'), cards });
  await deck.open(id);
  const { fileName, content } = await deck.exportCsv();
  expect(fileName).toBe(`${name}.csv`);
  expect(content.trim().split(/\r?\n/)).toEqual([
    'word,translation',
    '"改札口","驗票口"',
    '"say ""hi""","打招呼, 問好"',
    '"お出口は右側です","出口在右側"',
  ]);

  const copy = await api.addDeck();
  await deck.open(copy.id);
  await deck.importCsv(content);
  await deck.expectWords(cards.map(([word]) => word));
  expect(await api.pairs(copy.id)).toEqual(cards);
});

test.describe('study modes', () => {
  test('need cards, and the quiz needs four', async ({ deck, api }) => {
    const { id } = await api.addDeck({ cards: ANIMALS.slice(0, 3) });
    await deck.open(id);
    for (const mode of ['card', 'learn', 'review']) await deck.expectCanStudy(mode, true);
    await deck.expectCanStudy('quiz', false);
    await deck.addCard('Fish', '魚');
    await deck.expectCanStudy('quiz', true);
  });

  test('open from the deck and lead back to it', async ({ page, deck, cards, learn, quiz, review, api }) => {
    const { id, name } = await api.addDeck({ cards: ANIMALS });
    const screens = { card: [cards, 'cards'], learn: [learn, 'learn'], quiz: [quiz, 'quiz'], review: [review, 'sr'] };
    await deck.open(id);
    for (const [mode, [screen, path]] of Object.entries(screens)) {
      await deck.study(mode);
      await expect(page).toHaveURL(new RegExp(`/flashcard/decks/${id}/${path}$`));
      await screen.goBack();
      await expect(page).toHaveURL(new RegExp(`/flashcard/decks/${id}$`));
      await deck.expectName(name);
    }
  });
});
