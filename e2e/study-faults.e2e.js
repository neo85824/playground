// Studying when something goes wrong: double taps, slow and failed requests, two tabs, a deleted deck.
const { test, expect } = require('./pages/fixtures');
const { ReviewStudy } = require('./pages/study');
const { dateFromNow } = require('./pages/api');

const known = (daysOverdue) => ({ ease_factor: 2.6, interval_days: 15, repetitions: 3, due_date: dateFromNow(-daysOverdue) });
const threeCards = (api) => api.addDeck({ cards: [['一', 'one', known(3)], ['二', 'two', known(2)], ['三', 'three', known(1)]] });
const reviewedToday = async (api) => (await api.call('GET', '/api/study/summary')).reviewed_today;

/** Holds every request that matches until release() is called, and counts them. */
async function hold(page, url) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const held = { count: 0, release };
  await page.route(url, async (route) => { held.count += 1; await gate; await route.continue(); });
  return held;
}

test.describe('spaced repetition', () => {
  test('a double tap, or keys pressed while saving, grade once', async ({ page, api, review, onPhone }) => {
    const deck = await threeCards(api);
    await review.open(deck.id);
    const before = await reviewedToday(api);
    const held = await hold(page, '**/review');
    await review.flip();
    await review.gradeButton('Good').dblclick();
    await expect(review.gradeButton('Easy')).toBeDisabled();
    if (!onPhone) { await review.gradeWithKeyboard('4'); await review.gradeWithKeyboard('1'); }
    held.release();
    await review.expectRemaining(2);
    expect(held.count).toBe(1);
    expect(await reviewedToday(api)).toBe(before + 1);
  });

  test('an answer that is not saved keeps the card, says so and can be sent again', async ({ page, api, review }) => {
    const deck = await threeCards(api);
    await review.open(deck.id);
    await page.route('**/review', (route) => route.fulfill({ status: 500, json: { error: 'database is locked' } }));
    await review.flip();
    await review.gradeButton('Good').click();
    await expect(review.problem()).toContainText('Your answer was not saved. database is locked');
    await review.expectShown('one');
    await review.expectRemaining(3);
    await page.unroute('**/review');
    await review.retryButton().click();
    await review.expectShown('二');
    await expect(review.problem()).toBeHidden();
    expect((await api.schedule(deck.id, '一')).interval_days).toBe(39);
  });

  test('when only the reply is lost, sending again does not grade twice', async ({ page, api, review }) => {
    const deck = await threeCards(api);
    await review.open(deck.id);
    await page.route('**/review', async (route) => { await route.fetch(); await route.abort(); });
    await review.flip();
    await review.gradeButton('Good').click();
    await expect(review.problem()).toContainText('Could not reach the server.');
    const once = await api.schedule(deck.id, '一');
    await page.unroute('**/review');
    await review.retryButton().click();
    await review.expectShown('二');
    expect(await api.schedule(deck.id, '一')).toEqual(once);
    await review.undo();
    await review.expectShown('一');
    expect(await api.schedule(deck.id, '一')).toEqual(known(3));
  });

  test('undo after two grades of one card restores each state exactly', async ({ api, review }) => {
    const deck = await api.addDeck({ cards: [['一', 'one', known(2)]] });
    await review.open(deck.id);
    await review.grade('Again');
    const afterAgain = await api.schedule(deck.id, '一');
    await review.grade('Hard');
    await review.expectFinished();
    await review.undo();
    await review.expectShown('一');
    expect(await api.schedule(deck.id, '一')).toEqual(afterAgain);
    await review.undo();
    await expect.poll(() => api.schedule(deck.id, '一')).toEqual(known(2));
    await expect(review.undoButton()).toBeDisabled();
  });

  test('an undo that fails changes nothing and can be tried again', async ({ page, api, review }) => {
    const deck = await threeCards(api);
    await review.open(deck.id);
    await review.grade('Good');
    await page.route('**/api/cards/*', (route) => route.abort());
    await review.undo();
    await expect(review.problem()).toContainText('Undo did not finish.');
    await review.expectShown('二');
    await page.unroute('**/api/cards/*');
    await review.retryButton().click();
    await review.expectShown('一');
    expect(await api.schedule(deck.id, '一')).toEqual(known(3));
  });

  test('two tabs: a card graded in one is left alone by the other, grade and undo alike', async ({ page, context, api, review }) => {
    const deck = await threeCards(api);
    await review.open(deck.id);
    await review.expectShown('一');
    const other = new ReviewStudy(await context.newPage());
    await other.open(deck.id);
    await other.grade('Easy');
    const kept = await api.schedule(deck.id, '一');

    await review.flip();
    await review.gradeButton('Again').click();
    await expect(review.note()).toContainText('reviewed somewhere else');
    await review.expectShown('二');
    await review.expectRemaining(2);
    expect(await api.schedule(deck.id, '一')).toEqual(kept);

    await review.grade('Good'); // 二
    await api.call('POST', `/api/cards/${deck.cards[1].id}/review`, { quality: 5 });
    const later = await api.schedule(deck.id, '二');
    await review.undo();
    await expect(review.note()).toContainText('A later review of that card was kept.');
    expect(await api.schedule(deck.id, '二')).toEqual(later);
  });

  test('a session resumed later drops what was reviewed elsewhere, and its undo keeps the later review', async ({ page, api, review }) => {
    const deck = await threeCards(api);
    await review.open(deck.id);
    await review.grade('Good'); // 一
    await review.expectShown('二');
    for (const card of deck.cards.slice(0, 2)) await api.call('POST', `/api/cards/${card.id}/review`, { quality: 5 });
    const kept = await Promise.all(['一', '二'].map((word) => api.schedule(deck.id, word)));

    await page.reload();
    await review.expectShown('三');
    await review.expectRemaining(1);
    await review.undo();
    await expect(review.note()).toContainText('A later review of that card was kept.');
    expect(await Promise.all(['一', '二'].map((word) => api.schedule(deck.id, word)))).toEqual(kept);
    await review.expectShown('三');
  });

  test('a failed card that was passed elsewhere does not come back', async ({ page, api, review }) => {
    const deck = await threeCards(api);
    await review.open(deck.id);
    await review.grade('Again');
    await api.call('POST', `/api/cards/${deck.cards[0].id}/review`, { quality: 4 });
    await page.reload();
    await review.expectRemaining(2);
  });

  test('Space and Enter turn a focused card once; shortcuts with Ctrl or Alt are left alone', async ({ page, api, review, onPhone }) => {
    test.skip(onPhone, 'needs a keyboard');
    const deck = await threeCards(api);
    await review.open(deck.id);
    await review.focusCard();
    for (const key of ['Space', 'Enter']) {
      await page.keyboard.press(key);
      await review.expectShown('one');
      await page.keyboard.press(key);
      await review.expectShown('一');
    }
    await review.flip();
    const before = await reviewedToday(api);
    for (const key of ['Control+4', 'Alt+1', 'Meta+2']) await page.keyboard.press(key);
    await review.expectShown('one');
    await review.expectRemaining(3);
    expect(await reviewedToday(api)).toBe(before);
  });

  test('loading, failed, deck missing and all caught up are different screens', async ({ page, api, review }) => {
    const deck = await api.addDeck({ cards: [['later', 'b', { ...known(0), due_date: dateFromNow(3) }]] });
    const held = await hold(page, '**/due');
    await review.open(deck.id);
    await expect(review.loading()).toBeVisible();
    held.release();
    await review.expectScreen('All caught up!');

    await page.route('**/due', (route) => route.abort());
    await page.reload();
    await review.expectScreen('Could not load');
    await page.unroute('**/due');
    await review.retryButton().click();
    await review.expectScreen('All caught up!');

    await review.open(999999);
    await review.expectScreen('Deck not found');
  });

  test('a deck deleted during study says so', async ({ api, review }) => {
    const deck = await threeCards(api);
    await review.open(deck.id);
    await review.expectShown('一');
    await api.call('DELETE', `/api/decks/${deck.id}`);
    await review.flip();
    await review.gradeButton('Good').click();
    await review.expectScreen('Deck not found');
  });
});

const FIVE = [['一', 'one'], ['二', 'two'], ['三', 'three'], ['四', 'four'], ['五', 'five']];
const TRANSLATION = Object.fromEntries(FIVE);

test.describe('quiz', () => {
  /** Answers the question on screen, rightly or wrongly, and returns what was asked. */
  async function answer(quiz, right = true) {
    const word = await quiz.question();
    if (right) await quiz.choose(TRANSLATION[word]);
    else await quiz.choose((await quiz.choices()).find((text) => text !== TRANSLATION[word]));
    return word;
  }

  /** The result requests that were sent. */
  function results(page) {
    const sent = [];
    page.on('request', (request) => { if (request.url().endsWith('/api/sessions/quiz')) sent.push(request.postDataJSON()); });
    return sent;
  }

  test('the saved result counts the last answer', async ({ page, api, quiz }) => {
    const deck = await api.addDeck({ cards: FIVE });
    await quiz.open(deck.id);
    const sent = results(page);
    await quiz.start('choice');
    for (let i = 0; i < 5; i++) { await answer(quiz); await quiz.next(); }
    await quiz.expectFinished(5, 5);
    await expect.poll(() => sent.map((r) => [r.score, r.total])).toEqual([[5, 5]]);
  });

  test('a reload after answering continues with the next question', async ({ page, api, quiz }) => {
    const deck = await api.addDeck({ cards: FIVE });
    await quiz.open(deck.id);
    const sent = results(page);
    await quiz.start('choice');
    const first = await answer(quiz);
    await page.reload();
    await quiz.continueQuiz();
    await quiz.expectQuestion(2, 5);
    expect(await quiz.question()).not.toBe(first);
    for (let i = 1; i < 4; i++) { await answer(quiz); await quiz.next(); }
    await answer(quiz);
    await page.reload(); // after the last answer, before the result
    await quiz.continueQuiz();
    await quiz.expectFinished(5, 5);
    await expect.poll(() => sent.map((r) => r.score)).toEqual([5]);
    await page.reload();
    await quiz.expectCanContinue(false);
  });

  test('a result that is not saved can be sent again, also after a reload', async ({ page, api, quiz }) => {
    const deck = await api.addDeck({ cards: FIVE.slice(0, 4) });
    await page.route('**/api/sessions/quiz', (route) => route.abort());
    await quiz.open(deck.id);
    await quiz.start('choice');
    for (let i = 0; i < 4; i++) { await answer(quiz, i > 0); await quiz.next(); }
    await quiz.expectFinished(3, 4);
    await expect(quiz.problem()).toContainText('Your result was not saved.');

    await page.reload();
    await quiz.continueQuiz();
    await quiz.expectFinished(3, 4);
    await expect(quiz.problem()).toContainText('Your result was not saved.');
    await page.unroute('**/api/sessions/quiz');
    const sent = results(page);
    await quiz.saveAgain();
    await expect(quiz.note()).toHaveText('Result saved.');
    expect(sent.map((r) => [r.score, r.total])).toEqual([[3, 4]]);
    await page.reload();
    await quiz.expectCanContinue(false);
  });

  test('leaving for the menu stops the pause before the next question', async ({ page, api, quiz }) => {
    const deck = await api.addDeck({ cards: FIVE.slice(0, 1) });
    const sent = results(page);
    await quiz.open(deck.id);
    await quiz.start('choice');
    await answer(quiz);
    await quiz.changeMode();
    await quiz.next();
    await quiz.start('choice');
    await quiz.expectQuestion(1, 1);
    await quiz.next();
    await quiz.expectQuestion(1, 1); // the earlier pause does not finish this quiz
    expect(sent).toEqual([]);
  });

  test('no two choices read the same', async ({ api, quiz }) => {
    const deck = await api.addDeck({ cards: [['a', 'same'], ['b', 'same'], ['c', 'Same '], ['d', 'other'], ['e', 'third']] });
    await quiz.open(deck.id);
    await quiz.start('choice');
    for (let i = 0; i < 5; i++) {
      await quiz.expectQuestion(i + 1, 5);
      const texts = (await quiz.choices()).map((t) => t.trim().toLowerCase());
      expect(texts.length).toBeGreaterThan(1);
      expect([...new Set(texts)]).toEqual(texts);
      await quiz.choose((await quiz.choices())[0]);
      await quiz.next();
    }
  });

  test('loading, failed, deck missing and no cards are different screens', async ({ page, api, quiz }) => {
    const deck = await api.addDeck();
    const held = await hold(page, `**/api/decks/${deck.id}`);
    await quiz.open(deck.id);
    await expect(quiz.loading()).toBeVisible();
    held.release();
    await quiz.expectScreen('No cards yet');
    await page.route(`**/api/decks/${deck.id}`, (route) => route.fulfill({ status: 500, json: { error: 'x' } }));
    await page.reload();
    await quiz.expectScreen('Could not load');
    await page.unroute(`**/api/decks/${deck.id}`);
    await quiz.retryButton().click();
    await quiz.expectScreen('No cards yet');
    await quiz.open(999999);
    await quiz.expectScreen('Deck not found');
  });
});

test.describe('learn mode', () => {
  const key = (deckId) => `flashcard:session:learn:${deckId}`;
  const stored = async (api, page, deckId) => JSON.parse(await api.storedInBrowser(page, key(deckId)));

  test('a session goes on after cards were added to the deck', async ({ page, api, learn }) => {
    const deck = await api.addDeck({ cards: FIVE.slice(0, 3) });
    await learn.open(deck.id);
    await learn.gotIt();
    await learn.expectProgress({ known: 1, remaining: 2 });
    await api.call('POST', `/api/decks/${deck.id}/cards`, { word: '四', translation: 'four' });
    await page.reload();
    await learn.expectProgress({ known: 1, remaining: 3 });
    const { queueIds } = await stored(api, page, deck.id);
    expect(queueIds.at(-1)).toBe((await api.card(deck.id, '四')).id);
  });

  test('a missed card returns at least three cards later', async ({ page, api, learn }) => {
    const deck = await api.addDeck({ cards: Array.from({ length: 8 }, (_, i) => [`w${i}`, `t${i}`]) });
    await learn.open(deck.id);
    for (let i = 0; i < 12; i++) {
      await learn.flipCard.waitFor();
      const [head] = (await stored(api, page, deck.id)).queueIds;
      await learn.stillLearning();
      await expect.poll(async () => (await stored(api, page, deck.id)).queueIds.indexOf(head)).toBeGreaterThanOrEqual(3);
    }
  });

  test('a double tap answers once; a failed save keeps the card until it is sent', async ({ page, api, learn }) => {
    const deck = await api.addDeck({ cards: FIVE.slice(0, 3) });
    await learn.open(deck.id);
    const held = await hold(page, '**/api/sessions/learn');
    await learn.flip();
    await learn.answerButton(/Got it/).dblclick();
    await expect(learn.answerButton(/Still learning/)).toBeDisabled();
    held.release();
    await learn.expectProgress({ known: 1, remaining: 2 });
    expect(held.count).toBe(1);

    await page.unroute('**/api/sessions/learn');
    await page.route('**/api/sessions/learn', (route) => route.abort());
    const word = await learn.current();
    await learn.flip();
    await learn.answerButton(/Got it/).click();
    await expect(learn.problem()).toContainText('Your answer was not saved.');
    await learn.expectProgress({ known: 1, remaining: 2 });
    await page.unroute('**/api/sessions/learn');
    await learn.retryButton().click();
    await learn.expectProgress({ known: 2, remaining: 1 });
    expect((await api.learnProgress(deck.id))[word]).toEqual([1, 1]);
  });

  test('no cards, deck missing, deck deleted during study', async ({ api, learn }) => {
    await learn.open((await api.addDeck()).id);
    await learn.expectScreen('No cards yet');
    await learn.open(999999);
    await learn.expectScreen('Deck not found');
    const deck = await api.addDeck({ cards: FIVE.slice(0, 2) });
    await learn.open(deck.id);
    await learn.flipCard.waitFor();
    await api.call('DELETE', `/api/decks/${deck.id}`);
    await learn.flip();
    await learn.answerButton(/Got it/).click();
    await learn.expectScreen('Deck not found');
  });
});

test.describe('deck page', () => {
  const CARD_URL = '**/api/cards/*';

  test('a card cannot be saved blank', async ({ page, api, deck }) => {
    const { id } = await api.addDeck({ cards: FIVE.slice(0, 2) });
    await deck.open(id);
    const sent = [];
    page.on('request', (request) => { if (request.method() === 'PUT') sent.push(request.url()); });
    await deck.startEditCard('一', ['   ', 'one']);
    await expect(deck.saveButton()).toBeDisabled();
    await deck.startEditCardFields(['一', '']);
    await expect(deck.saveButton()).toBeDisabled();
    expect(sent).toEqual([]);
    expect(await api.pairs(id)).toEqual(FIVE.slice(0, 2));
  });

  test('saving a new or edited card twice sends it once, and a failure keeps what was typed', async ({ page, api, deck }) => {
    const { id } = await api.addDeck({ cards: FIVE.slice(0, 1) });
    await deck.open(id);
    const held = await hold(page, `**/api/decks/${id}/cards`);
    await deck.startAddCard('二', 'two');
    await deck.saveButton().dblclick();
    await expect(deck.saveButton()).toBeDisabled();
    held.release();
    await deck.expectWords(['一', '二']);
    expect(held.count).toBe(1);

    await page.route(CARD_URL, (route) => route.fulfill({ status: 500, json: { error: 'database is locked' } }));
    await deck.startEditCard('一', ['一番', 'first']);
    await deck.saveButton().click();
    await expect(deck.problem()).toContainText('The card was not saved. database is locked');
    await expect(deck.rows.locator('input').first()).toHaveValue('一番');
    await page.unroute(CARD_URL);
    await deck.saveButton().click();
    await deck.expectWords(['一番', '二']);
    await expect(deck.problem()).toBeHidden();
  });

  test('searching clears the selection, so that no hidden card is deleted', async ({ api, deck }) => {
    const { id } = await api.addDeck({ cards: FIVE.slice(0, 3) });
    await deck.open(id);
    await deck.selectCards(['一', '二']);
    await deck.search('三');
    await deck.expectSelected(0);
    await deck.selectAll();
    await deck.deleteSelected();
    await deck.search('');
    await deck.expectWords(['一', '二']);
  });

  test('loading, failed and missing are different screens', async ({ page, api, deck }) => {
    const { id, name } = await api.addDeck();
    await page.route(`**/api/decks/${id}`, (route) => route.abort());
    await deck.visit(id);
    await deck.expectScreen('Could not load');
    await page.unroute(`**/api/decks/${id}`);
    await deck.retry();
    await deck.expectName(name);
    await deck.visit(999999);
    await deck.expectScreen('Deck not found');
  });
});

test.describe('card mode', () => {
  test('loading, failed, deck missing and no cards are different screens', async ({ page, api, cards }) => {
    const deck = await api.addDeck();
    const held = await hold(page, `**/api/decks/${deck.id}`);
    await cards.open(deck.id);
    await expect(cards.loading()).toBeVisible();
    held.release();
    await cards.expectScreen('No cards yet');
    await page.route(`**/api/decks/${deck.id}`, (route) => route.abort());
    await page.reload();
    await cards.expectScreen('Could not load');
    await page.unroute(`**/api/decks/${deck.id}`);
    await cards.retryButton().click();
    await cards.expectScreen('No cards yet');
    await cards.open(999999);
    await cards.expectScreen('Deck not found');
  });

  test('arrow keys with Alt or Ctrl are left to the browser', async ({ page, api, cards, onPhone }) => {
    test.skip(onPhone, 'needs a keyboard');
    const deck = await api.addDeck({ cards: FIVE.slice(0, 3) });
    await cards.open(deck.id);
    await cards.expectShown('一');
    await page.keyboard.press('Control+ArrowRight');
    await page.keyboard.press('Meta+ArrowRight');
    await cards.expectShown('一');
    await cards.nextWithKeyboard();
    await cards.expectShown('二');
  });
});
