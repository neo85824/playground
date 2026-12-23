/**
 * Study sessions that an earlier version left in the browser. The JSON below is exactly what the version
 * of December 2026 writes; phones in use hold such sessions, so every later version has to resume them.
 */
const { test, expect } = require('./pages/fixtures');
const { dateFromNow } = require('./pages/api');

const CARDS = [['一', 'one'], ['二', 'two'], ['三', 'three'], ['四', 'four'], ['五', 'five']];
const TRANSLATION = Object.fromEntries(CARDS);
const LATER = { ease_factor: 2.5, interval_days: 6, repetitions: 2, due_date: dateFromNow(3) };

const key = (mode, deckId) => `flashcard:session:${mode}:${deckId}`;

/** A deck, plus ids('三', '一') to refer to its cards the way sessions do. */
async function deckWithIds(api, cards = CARDS) {
  const deck = await api.addDeck({ cards });
  const idOf = Object.fromEntries(deck.cards.map((c) => [c.word, c.id]));
  return { deckId: deck.id, ids: (...words) => words.map((word) => idOf[word]) };
}

test('card mode: order, position and direction', async ({ page, api, cards }) => {
  const { deckId, ids } = await deckWithIds(api);
  await api.leaveInBrowser(page, {
    [key('card', deckId)]: { orderIds: ids('三', '一', '五', '二', '四'), index: 2, shuffled: true, reversed: true },
  });
  await cards.open(deckId);
  await cards.expectShown('five');
  await cards.next();
  await cards.expectShown('two');
  expect(await cards.walkThrough()).toEqual(['three', 'one', 'five', 'two', 'four']);
  await cards.toggleShuffle(); // it was on, so this restores the deck order
  expect(await cards.walkThrough()).toEqual(['one', 'two', 'three', 'four', 'five']);
});

test('learn mode: known cards, queue and direction', async ({ page, api, learn }) => {
  const { deckId, ids } = await deckWithIds(api);
  await api.leaveInBrowser(page, {
    [key('learn', deckId)]: { queueIds: ids('四', '一', '三'), knownIds: ids('五', '二'), shuffled: true, reversed: false, done: false },
  });
  await learn.open(deckId);
  await learn.expectProgress({ known: 2, remaining: 3 });
  const seen = [];
  for (let i = 0; i < 3; i++) { seen.push(await learn.current()); await learn.gotIt(); }
  expect(seen).toEqual(['四', '一', '三']);
  await learn.expectFinished(5);
});

test('learn mode: a finished session does not come back', async ({ page, api, learn }) => {
  const { deckId, ids } = await deckWithIds(api);
  await api.leaveInBrowser(page, {
    [key('learn', deckId)]: { queueIds: ids('三'), knownIds: ids('一', '二', '四', '五', '三'), shuffled: true, reversed: false, done: true },
  });
  await learn.open(deckId);
  await learn.expectProgress({ known: 0, remaining: 5 });
});

for (const [mode, kind] of [['multiple_choice', 'multiple choice'], ['typed', 'typed']]) {
  test(`quiz, ${kind}: question, score, missed cards and direction`, async ({ page, api, quiz }) => {
    const { deckId, ids } = await deckWithIds(api);
    const reversed = mode === 'typed';
    await api.leaveInBrowser(page, {
      [key('quiz', deckId)]: {
        mode, questionIds: ids('五', '二', '四', '一', '三'), qIndex: 3, score: 2, missedIds: ids('二'), shuffled: true, reversed, done: false,
      },
    });
    await quiz.open(deckId);
    await quiz.expectCanContinue(true);
    await quiz.continueQuiz();

    const answer = (text) => (mode === 'typed' ? quiz.type(text) : quiz.choose(text));
    await quiz.expectQuestion(4, 5);
    await quiz.expectShown(reversed ? 'one' : '一');
    await answer(reversed ? '一' : 'one');
    await quiz.next();
    await quiz.expectQuestion(5, 5);
    await quiz.expectShown(reversed ? 'three' : '三');
    await answer(reversed ? 'something else' : (await quiz.choices()).find((c) => c !== 'three'));
    await quiz.next();
    await quiz.expectFinished(3, 5);
    expect(await quiz.missed()).toEqual([['二', 'two'], ['三', 'three']]);
  });
}

test('spaced repetition: queue, and undo of grades from back then', async ({ page, api, review }) => {
  // 一 was failed and waits at the end, 二 was graded Good; 三 and 四 are still to do. 五 was not due.
  const failed = { ease_factor: 1.96, interval_days: 1, repetitions: 0, due_date: dateFromNow(1) };
  const passed = { ease_factor: 2.5, interval_days: 15, repetitions: 3, due_date: dateFromNow(15) };
  const beforeFailing = { ease_factor: 2.5, interval_days: 0, repetitions: 0, due_date: null };
  const beforePassing = { ease_factor: 2.5, interval_days: 6, repetitions: 2, due_date: dateFromNow(-1) };
  const { deckId, ids } = await deckWithIds(api, [
    ['一', 'one', failed], ['二', 'two', passed], ['三', 'three'], ['四', 'four'], ['五', 'five', LATER],
  ]);
  const reviewed = [
    { id: ids('一')[0], word: '一', translation: 'one', quality: 1, ...beforeFailing },
    { id: ids('二')[0], word: '二', translation: 'two', quality: 4, ...beforePassing },
  ];
  await api.leaveInBrowser(page, {
    [key('spaced-repetition', deckId)]: { queueIds: ids('四', '三', '一'), reviewed, shuffled: true, reversed: false, done: false },
  });

  await review.open(deckId);
  await review.expectShown('四');
  await review.expectRemaining(3);

  await review.undo();
  await review.expectShown('二');
  expect(await api.schedule(deckId, '二')).toEqual(beforePassing);
  await review.undo();
  await review.expectShown('一');
  expect(await api.schedule(deckId, '一')).toEqual(beforeFailing);

  const seen = [];
  for (let i = 0; i < 4; i++) { seen.push(await review.current()); await review.grade('Good'); }
  expect(seen).toEqual(['一', '二', '四', '三']);
  await review.expectFinished();
});

test.describe('sessions that cannot be resumed start fresh', () => {
  const unusable = {
    'a card in them was deleted since': (ids) => {
      const gone = 999999;
      return {
        card: { orderIds: [...ids('二', '一', '三', '四'), gone], index: 3, shuffled: true, reversed: false },
        learn: { queueIds: [gone], knownIds: ids('一', '二', '三', '四'), shuffled: true, reversed: false, done: false },
        quiz: { mode: 'typed', questionIds: [...ids('一', '二'), gone], qIndex: 1, score: 1, missedIds: [], shuffled: true, reversed: false, done: false },
        'spaced-repetition': { queueIds: [gone], reviewed: [], shuffled: false, reversed: false, done: false },
      };
    },
    'they are damaged': () => Object.fromEntries(['card', 'learn', 'quiz', 'spaced-repetition'].map((mode) => [mode, '{"orderIds":[1,'])),
  };

  for (const [reason, sessions] of Object.entries(unusable)) {
    test(`because ${reason}`, async ({ page, api, cards, learn, quiz, review }) => {
      const { deckId, ids } = await deckWithIds(api);
      await api.leaveInBrowser(page, Object.fromEntries(
        Object.entries(sessions(ids)).map(([mode, session]) => [key(mode, deckId), session]),
      ));

      await cards.open(deckId);
      await cards.expectShown('一');
      await learn.open(deckId);
      await learn.expectProgress({ known: 0, remaining: 5 });
      expect(Object.keys(TRANSLATION)).toContain(await learn.current());
      await review.open(deckId);
      await review.expectRemaining(5);
      await quiz.open(deckId);
      await quiz.expectCanContinue(false);
      await quiz.start('choice');
      await quiz.expectQuestion(1, 5);
    });
  }
});
