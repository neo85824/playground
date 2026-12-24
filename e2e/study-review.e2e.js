// Spaced repetition: due cards are graded, and the grade decides when they come back.
const { test, expect } = require('./pages/fixtures');
const { dateFromNow, unique } = require('./pages/api');

/** What each grade makes of a card that was never reviewed (SM-2 with quality 1, 3, 4 and 5). */
const FIRST_REVIEW = {
  Again: { ease_factor: 1.96, interval_days: 1, repetitions: 0 },
  Hard: { ease_factor: 2.36, interval_days: 1, repetitions: 1 },
  Good: { ease_factor: 2.5, interval_days: 1, repetitions: 1 },
  Easy: { ease_factor: 2.6, interval_days: 1, repetitions: 1 },
};
const GRADES = Object.keys(FIRST_REVIEW);
const known = (daysOverdue) => ({ ease_factor: 2.6, interval_days: 15, repetitions: 3, due_date: dateFromNow(-daysOverdue) });
const LATER = { ease_factor: 2.5, interval_days: 6, repetitions: 2, due_date: dateFromNow(3) };

/** Due dates may be counted from the UTC or the Taipei calendar day. */
function expectDueIn(days, dueDate) {
  expect([dateFromNow(days), dateFromNow(days + 8 / 24)]).toContain(dueDate);
}

test('the four grades schedule a card as before', async ({ api, review }) => {
  const deck = await api.addDeck({ cards: GRADES.map((grade) => [grade.toLowerCase(), `${grade}!`]) });
  await review.open(deck.id);
  const graded = new Set();
  while (graded.size < 4) {
    const word = await review.current();
    if (graded.has(word)) break;
    const grade = GRADES.find((g) => g.toLowerCase() === word);
    await review.grade(grade);
    graded.add(word);
    const { due_date: due, ...saved } = await api.schedule(deck.id, word);
    expect(saved, grade).toEqual(FIRST_REVIEW[grade]);
    expectDueIn(1, due);
  }
  expect(graded.size).toBe(4);
});

test('keys 1 to 4 are the grades, but only on a revealed card', async ({ api, review, onPhone }) => {
  test.skip(onPhone, 'needs a keyboard');
  const deck = await api.addDeck({ cards: GRADES.map((grade) => [grade.toLowerCase(), `${grade}!`]) });
  await review.open(deck.id);
  const first = await review.current();
  await review.gradeWithKeyboard('4');
  await review.expectRemaining(4);
  await review.expectShown(first);

  for (let i = 0; i < 4; i++) {
    const word = await review.current();
    const key = GRADES.findIndex((g) => g.toLowerCase() === word) + 1;
    await review.flipWithKeyboard();
    await review.expectShown(`${GRADES[key - 1]}!`);
    await review.gradeWithKeyboard(String(key));
    await expect.poll(() => api.schedule(deck.id, word)).toMatchObject(FIRST_REVIEW[GRADES[key - 1]]);
    await expect.poll(() => review.current()).not.toBe(`${GRADES[key - 1]}!`);
  }
});

test('a known card moves further into the future', async ({ api, review }) => {
  const deck = await api.addDeck({ cards: [['終電', '末班車', known(1)]] });
  await review.open(deck.id);
  await review.grade('Good');
  await review.expectFinished();
  const { due_date: due, ...saved } = await api.schedule(deck.id, '終電');
  expect(saved).toEqual({ ease_factor: 2.6, interval_days: 39, repetitions: 4 });
  expectDueIn(39, due);
});

test('only due and new cards come up', async ({ api, review }) => {
  const deck = await api.addDeck({ cards: [['overdue', 'a', known(2)], ['later', 'b', LATER], ['new', 'c']] });
  await review.open(deck.id);
  await review.expectRemaining(2);
  const seen = [];
  for (let i = 0; i < 2; i++) { seen.push(await review.current()); await review.grade('Good'); }
  await review.expectFinished();
  expect(seen.sort()).toEqual(['new', 'overdue']);
  expect(await api.schedule(deck.id, 'later')).toEqual(LATER);
});

test('a failed card comes back in the same session', async ({ api, review }) => {
  const deck = await api.addDeck({ cards: [['一', 'one'], ['二', 'two']] });
  await review.open(deck.id);
  const failed = await review.current();
  await review.grade('Again');
  const other = await review.current();
  expect(other).not.toBe(failed);
  await review.grade('Good');
  await review.expectShown(failed);
  await review.grade('Good');
  await review.expectFinished();
  expect(await api.dueWords(deck.id)).toEqual([]);
});

test('undo puts the card and its schedule back', async ({ api, review }) => {
  const deck = await api.addDeck({ cards: [['一', 'one', known(2)], ['二', 'two', known(1)]] });
  await review.open(deck.id);

  for (const grade of ['Easy', 'Again']) {
    await test.step(`after ${grade}`, async () => {
      const word = await review.current();
      const before = await api.schedule(deck.id, word);
      await review.grade(grade);
      expect(await api.schedule(deck.id, word)).not.toEqual(before);
      await review.undo();
      await review.expectShown(word);
      await review.expectRemaining(2);
      expect(await api.schedule(deck.id, word)).toEqual(before);
    });
  }
});

test('the last grade can be undone from the end screen', async ({ api, review }) => {
  const schedule = known(1);
  const deck = await api.addDeck({ cards: [['一', 'one', schedule]] });
  await review.open(deck.id);
  await review.grade('Easy');
  await review.expectFinished();
  await review.undo();
  await review.expectShown('一');
  expect(await api.schedule(deck.id, '一')).toEqual(schedule);
});

test('restart undoes the whole session', async ({ api, review }) => {
  const words = ['一', '二', '三'];
  const deck = await api.addDeck({ cards: words.map((w, i) => [w, `${w}!`, known(3 - i)]) });
  const schedules = () => Promise.all(words.map((w) => api.schedule(deck.id, w)));
  const before = await schedules();
  await review.open(deck.id);
  const first = await review.current();
  await review.grade('Again');
  await review.grade('Hard');

  await review.restart();
  await review.expectShown(first);
  await review.expectRemaining(3);
  expect(await schedules()).toEqual(before);
});

test('coming back continues the session, with failed cards still in it and undo still possible', async ({ page, api, review }) => {
  const schedule = known(3);
  const deck = await api.addDeck({ cards: [['一', 'one', schedule], ['二', 'two', known(2)], ['三', 'three', known(1)]] });
  await review.open(deck.id);
  await review.expectShown('一'); // longest overdue first
  await review.grade('Again');
  await review.expectShown('二');
  expect(await api.dueWords(deck.id)).not.toContain('一');

  await page.reload();
  await review.expectShown('二');
  await review.expectRemaining(3);
  await review.undo();
  await review.expectShown('一');
  expect(await api.schedule(deck.id, '一')).toEqual(schedule);

  await review.grade('Again');
  await page.reload();
  const seen = [];
  for (let i = 0; i < 3; i++) { seen.push(await review.current()); await review.grade('Good'); }
  expect(seen).toEqual(['二', '三', '一']);
  await review.expectFinished();
});

test('nothing due', async ({ api, review }) => {
  const deck = await api.addDeck({ cards: [['later', 'b', LATER]] });
  await review.open(deck.id);
  await review.expectCaughtUp();
});

test('after finishing, nothing is left for today', async ({ api, review }) => {
  const deck = await api.addDeck({ cards: [['一', 'one']] });
  await review.open(deck.id);
  await review.grade('Good');
  await review.expectFinished();
  await review.open(deck.id);
  await review.expectCaughtUp();
});

test('the direction can be switched, and stays switched', async ({ page, api, review }) => {
  const deck = await api.addDeck({ cards: [['一', 'one']] });
  await review.open(deck.id);
  await review.expectShown('一');
  await review.switchDirection();
  await review.expectShown('one');
  await page.reload();
  await review.expectShown('one');
  await review.flip();
  await review.expectShown('一');
});

test('shuffling keeps the current card and every other one', async ({ api, review }) => {
  const words = ['一', '二', '三', '四', '五'];
  const deck = await api.addDeck({ cards: words.map((w) => [w, `${w}!`]) });
  await review.open(deck.id);
  const current = await review.current();
  await review.toggleShuffle();
  const seen = [];
  for (let i = 0; i < words.length; i++) { seen.push(await review.current()); await review.grade('Good'); }
  expect(seen[0]).toBe(current);
  expect([...seen].sort()).toEqual([...words].sort());
});

test('every button above the card stays on the screen', async ({ page, api, review, viewport }) => {
  const deck = await api.addDeck({ name: unique('駅の日本語とコンビニ会話の復習'), cards: [['一', 'one'], ['二', 'two']] });
  await review.open(deck.id);
  await review.expectShown('一');
  for (const name of [/Back/, /Undo/, /Restart/, /^A→B$/, /^Shuffle/]) {
    await expect(page.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
});
