/** One sitting, from a new reminder to an exported deck, in the order a person would do it. */
const { test, expect } = require('./pages/fixtures');

test.use({ emptyData: true });

const pad = (n) => String(n).padStart(2, '0');

test('a reminder, then a deck, from start to end', async ({ page, api, notifications, library, deck, review, quiz }) => {
  test.setTimeout(60_000);

  // A reminder for ten minutes from now, typed in one line.
  await notifications.open();
  await notifications.openNew();
  await notifications.quickField().fill('Stretch in 10 minutes');
  const from = Date.now();
  await notifications.submit();
  await notifications.expectFormClosed();
  const made = await api.notification('Stretch');
  const due = Date.parse(made.next_fire_at);
  expect(due - from).toBeGreaterThan(9 * 60_000 - 1000);
  expect(due - from).toBeLessThan(11 * 60_000);

  // Edited, cancelled, and brought back.
  await notifications.edit('Stretch', { message: 'Stretch well' });
  await notifications.cancel('Stretch well');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(notifications.item('Stretch well')).toBeVisible();

  // Discord refuses: the reminder says that it was not delivered, and why.
  api.setDiscord('429');
  expect(await notifications.sendNowExpectingError('Stretch well')).toMatch(/Discord/);
  api.setDiscord('ok');

  // Thirty pasted lines, three of them unusable.
  await library.open();
  await library.createDeck({ name: 'Acceptance' });
  await deck.expectName('Acceptance');
  const good = Array.from({ length: 27 }, (_, i) => [i === 0 ? '駅' : `語${pad(i)}`, i === 0 ? '車站' : `word ${pad(i)}`]);
  const lines = [...good.map((pair) => pair.join('\t')), 'no separator here', '\tno word', 'no translation\t'];
  await deck.startPaste(lines.join('\n'));
  await expect(deck.importPreview()).toContainText('27 cards, 3 rows left out');
  await deck.confirmImport();
  await expect(page.getByTestId('card')).toHaveCount(27);
  const { id } = await api.deckNamed('Acceptance');

  // Ten cards with one hand: the card and the grades are all within the lower part of the screen or the card itself.
  await review.open(id);
  const height = page.viewportSize().height;
  for (let i = 0; i < 10; i++) {
    await review.flip();
    const box = await review.gradeButton('Good').boundingBox();
    expect(box.y).toBeGreaterThan(height * 0.6);
    await review.grade('Good');
  }
  await review.expectRemaining(17);

  // Closed and opened again, then the last grade taken back.
  await review.goBack();
  await review.open(id);
  await review.expectRemaining(17);
  await review.undo();
  await review.expectRemaining(18);

  // The typed quiz refuses a wrong Japanese answer.
  await quiz.open(id);
  await page.getByRole('button', { name: 'Shuffle on' }).click();
  await quiz.switchDirection();
  await quiz.start('typed');
  await quiz.expectShown('車站');
  await quiz.type('骨');
  await quiz.expectCorrection('✗ Answer: 駅');

  // The deck is deleted and brought back.
  await library.open();
  await library.deleteDeck('Acceptance');
  await library.undoDelete();
  await library.expectDeck('Acceptance');

  // What is exported is what was pasted.
  await deck.open(id);
  const { content } = await deck.exportCsv();
  expect(content).toBe(['word,translation', ...good.map(([word, translation]) => `"${word}","${translation}"`)].join('\n'));
});
