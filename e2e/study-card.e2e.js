// Card mode: leafing through a deck.
const { test, expect } = require('./pages/fixtures');

const WORDS = ['一', '二', '三', '四', '五'];
const CARDS = WORDS.map((word, i) => [word, ['one', 'two', 'three', 'four', 'five'][i]]);

test.beforeEach(async ({ api, cards }) => {
  const deck = await api.addDeck({ cards: CARDS });
  await cards.open(deck.id);
  await cards.expectShown('一');
});

test('a click turns the card over and back', async ({ cards }) => {
  await cards.flip();
  await cards.expectShown('one');
  await cards.flip();
  await cards.expectShown('一');
});

test('buttons go forward and back, and a new card starts face up', async ({ cards }) => {
  await cards.flip();
  await cards.expectShown('one');
  await cards.next();
  await cards.expectShown('二');
  await cards.next();
  await cards.expectShown('三');
  await cards.previous();
  await cards.expectShown('二');
  expect(await cards.walkThrough()).toEqual(WORDS);
});

test('Space turns the card, arrow keys move and stop at both ends', async ({ cards, onPhone }) => {
  test.skip(onPhone, 'needs a keyboard');
  await cards.flipWithKeyboard();
  await cards.expectShown('one');
  await cards.flipWithKeyboard();
  await cards.expectShown('一');

  await cards.previousWithKeyboard();
  await cards.expectShown('一');
  for (const word of ['二', '三', '四', '五', '五']) {
    await cards.nextWithKeyboard();
    await cards.expectShown(word);
  }
  await cards.previousWithKeyboard();
  await cards.expectShown('四');
});

test('the direction can be switched, and stays switched', async ({ page, cards }) => {
  await cards.switchDirection();
  await cards.expectShown('one');
  await cards.flip();
  await cards.expectShown('一');
  await cards.next();
  await cards.expectShown('two');

  await page.reload();
  await cards.expectShown('two');
  await cards.switchDirection();
  await cards.expectShown('二');
});

test('shuffling keeps every card, is remembered, and can be undone', async ({ page, cards }) => {
  await cards.toggleShuffle();
  const shuffled = await cards.walkThrough();
  expect([...shuffled].sort()).toEqual([...WORDS].sort());

  await page.reload();
  expect(await cards.walkThrough()).toEqual(shuffled);

  await cards.toggleShuffle();
  expect(await cards.walkThrough()).toEqual(WORDS);
});

test('coming back continues at the same card', async ({ page, cards, deck }) => {
  await cards.next();
  await cards.next();
  await cards.expectShown('三');
  await page.reload();
  await cards.expectShown('三');

  await cards.goBack();
  await deck.study('card');
  await cards.expectShown('三');
});
