// Starting from nothing: no notifications, no folders, no decks.
const { test, expect } = require('./pages/fixtures');

test.use({ emptyData: true });

test('the first notification can be created', async ({ notifications, api }) => {
  await notifications.open();
  expect(await notifications.pending()).toEqual([]);

  await notifications.create({ message: 'First one', when: '2027-05-01T08:00' });
  await expect.poll(() => notifications.pending()).toEqual(['First one']);
  expect(await api.pendingNotifications()).toHaveLength(1);
});

test('the first deck and its first card can be created', async ({ library, deck, api }) => {
  await library.open();
  await library.createDeck({ name: '最初のデッキ' });
  await deck.expectName('最初のデッキ');
  for (const mode of ['card', 'learn', 'quiz', 'review']) await deck.expectCanStudy(mode, false);

  await deck.addCard('犬', '狗');
  await deck.expectWords(['犬']);
  const { id } = await api.deckNamed('最初のデッキ');
  expect(await api.pairs(id)).toEqual([['犬', '狗']]);
});
