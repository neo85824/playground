/** Studying over all decks at once, and what the study screens show of a card. */
const { test, expect } = require('./pages/fixtures');
const { dateFromNow } = require('./pages/api');

test.use({ emptyData: true });

const overdue = (days) => ({ ease_factor: 2.5, interval_days: 6, repetitions: 2, due_date: dateFromNow(-days) });

test.beforeEach(async ({ api }) => {
  for (const deck of await api.call('GET', '/api/decks')) await api.call('DELETE', `/api/decks/${deck.id}`);
});

test('a round takes the due cards of every deck, is continued later, and undo still works', async ({ page, api, review }) => {
  const first = await api.addDeck({ name: 'Trains', cards: [['一', 'one', overdue(9)], ['三', 'three', overdue(3)]] });
  const second = await api.addDeck({ name: 'Shops', cards: [['二', 'two', overdue(6)]] });
  await review.openAllDecks();

  await review.expectShown('一');
  await expect(page.getByText('Trains')).toBeVisible();
  await review.grade('Again');
  await review.expectShown('二');
  await expect(page.getByText('Shops')).toBeVisible();
  await review.grade('Good');
  await review.expectShown('三');

  // Left and opened again: the failed card is still to come, though it is no longer due today.
  await review.goBack();
  await expect(page).toHaveURL(/\/flashcard\/?$/);
  await review.openAllDecks();
  await review.expectShown('三');
  await review.expectRemaining(2);
  await review.undo();
  await review.expectShown('二');
  expect(await api.schedule(second.id, '二')).toEqual(overdue(6));
  await review.grade('Good');
  await review.grade('Good');
  await review.expectShown('一');
  await review.grade('Good');
  await review.expectFinished();
  expect(await api.dueWords(first.id)).toEqual([]);
  expect(await api.dueWords(second.id)).toEqual([]);
});

test('each grade says in how many days the card would come back, also after an undo', async ({ api, review }) => {
  await api.addDeck({ cards: [['一', 'one', overdue(1)], ['二', 'two', overdue(0)]] });
  await review.openAllDecks();
  await review.expectShown('一');
  await review.flip();
  for (const [grade, days] of [['Again', '1 day'], ['Hard', '7 days'], ['Good', '15 days'], ['Easy', '20 days']]) {
    await expect(review.gradeButton(grade)).toHaveAccessibleName(new RegExp(`${grade}, next in ${days}`));
  }
  await review.grade('Good');
  await review.expectShown('二');
  await review.undo();
  await review.expectShown('一');
  await review.flip();
  await expect(review.gradeButton('Easy')).toHaveAccessibleName(/Easy, next in 20 days/);
});

test('a reading in brackets stands above the word; other brackets stay', async ({ page, api, cards }) => {
  const { id } = await api.addDeck({ cards: [['私（わたし）', '我'], ['便利（な）', '方便']] });
  await cards.open(id);
  await cards.expectShown('私（わたし）'); // the card is still named by its stored text
  await expect(page.getByText('わたし', { exact: true })).toBeVisible();
  await expect(page.getByText('私', { exact: true })).toBeVisible();
  await cards.next();
  await expect(page.getByText('便利（な）', { exact: true })).toBeVisible();
});
