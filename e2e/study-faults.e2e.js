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
