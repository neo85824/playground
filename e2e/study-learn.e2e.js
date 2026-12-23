// Learn mode: "got it" takes a card out, "still learning" brings it back.
const { test, expect } = require('./pages/fixtures');

const CARDS = [['一', 'one'], ['二', 'two'], ['三', 'three']];
const TRANSLATION = Object.fromEntries(CARDS);

async function openNewDeck({ api, learn }, cards = CARDS) {
  const deck = await api.addDeck({ cards });
  await learn.open(deck.id);
  await learn.flipCard.waitFor();
  return deck;
}

test('knowing every card finishes the session and records the answers', async ({ api, learn }) => {
  const deck = await openNewDeck({ api, learn });
  const seen = [];
  for (let known = 0; known < 3; known++) {
    await learn.expectProgress({ known, remaining: 3 - known });
    const word = await learn.current();
    seen.push(word);
    await learn.flip();
    await learn.expectShown(TRANSLATION[word]);
    await learn.gotIt();
  }
  await learn.expectFinished(3);
  expect(seen.sort()).toEqual(['一', '三', '二']);
  expect(await api.learnProgress(deck.id)).toEqual({ 一: [1, 1], 二: [1, 1], 三: [1, 1] });
});

test('a card still being learned comes back until it is known', async ({ api, learn }) => {
  const deck = await openNewDeck({ api, learn });
  const hard = await learn.current();
  await learn.stillLearning();
  await learn.expectProgress({ known: 0, remaining: 3 });

  const later = [];
  for (let i = 0; i < 3; i++) { later.push(await learn.current()); await learn.gotIt(); }
  await learn.expectFinished(3);
  expect(later).toContain(hard);
  expect((await api.learnProgress(deck.id))[hard]).toEqual([2, 1]);
});

test('Space, 1 and 2 do the same from the keyboard, but only on a revealed card', async ({ api, learn, onPhone }) => {
  test.skip(onPhone, 'needs a keyboard');
  const deck = await openNewDeck({ api, learn });
  const first = await learn.current();

  await learn.answerWithKeyboard(true);
  await learn.answerWithKeyboard(false);
  await learn.expectShown(first);
  await learn.expectProgress({ known: 0, remaining: 3 });

  await learn.flipWithKeyboard();
  await learn.expectShown(TRANSLATION[first]);
  await learn.answerWithKeyboard(false);
  await expect.poll(async () => (await api.learnProgress(deck.id))[first]).toEqual([1, 0]);
  await learn.expectProgress({ known: 0, remaining: 3 });

  for (let known = 1; known <= 3; known++) {
    await expect.poll(async () => Object.keys(TRANSLATION).includes(await learn.current())).toBe(true);
    const word = await learn.current();
    await learn.flipWithKeyboard();
    await learn.expectShown(TRANSLATION[word]);
    await learn.answerWithKeyboard(true);
    if (known < 3) await learn.expectProgress({ known, remaining: 3 - known });
  }
  await learn.expectFinished(3);
});

test('"study again" starts over with all cards', async ({ api, learn }) => {
  await openNewDeck({ api, learn }, CARDS.slice(0, 2));
  for (const round of [1, 2]) {
    await test.step(`round ${round}`, async () => {
      await learn.expectProgress({ known: 0, remaining: 2 });
      await learn.gotIt();
      await learn.gotIt();
      await learn.expectFinished(2);
    });
    if (round === 1) await learn.studyAgain();
  }
});

test('coming back continues with the same card and count', async ({ page, api, learn, deck }) => {
  await openNewDeck({ api, learn });
  await learn.gotIt();
  const next = await learn.current();
  await learn.expectProgress({ known: 1, remaining: 2 });

  await page.reload();
  await learn.expectShown(next);
  await learn.expectProgress({ known: 1, remaining: 2 });

  await learn.goBack();
  await deck.study('learn');
  await learn.expectShown(next);
  await learn.expectProgress({ known: 1, remaining: 2 });
});

test('after finishing, the next visit starts fresh', async ({ api, learn }) => {
  const deck = await openNewDeck({ api, learn }, CARDS.slice(0, 2));
  await learn.gotIt();
  await learn.gotIt();
  await learn.expectFinished(2);
  await learn.open(deck.id);
  await learn.expectProgress({ known: 0, remaining: 2 });
});

test('the direction can be switched, and stays switched', async ({ page, api, learn }) => {
  await openNewDeck({ api, learn });
  const word = await learn.current();
  await learn.switchDirection();
  await learn.expectShown(TRANSLATION[word]);
  await learn.flip();
  await learn.expectShown(word);
  await page.reload();
  await learn.expectShown(TRANSLATION[word]);
});

test('turning shuffle off puts the remaining cards in deck order, after the current one', async ({ api, learn }) => {
  const words = ['一', '二', '三', '四', '五', '六'];
  await openNewDeck({ api, learn }, words.map((w) => [w, `${w}!`]));
  const current = await learn.current();
  await learn.toggleShuffle(); // Learn starts shuffled
  const seen = [];
  for (let i = 0; i < words.length; i++) { seen.push(await learn.current()); await learn.gotIt(); }
  expect(seen).toEqual([current, ...words.filter((w) => w !== current)]);
});
