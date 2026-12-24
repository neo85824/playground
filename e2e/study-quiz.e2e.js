// Quiz mode: multiple choice or typed answers.
const { test, expect } = require('./pages/fixtures');

const CARDS = [
  ['成田空港', 'Narita airport'], ['乗り換え', 'changing trains'], ['改札口', 'ticket gate'], ['待合室', 'waiting room'], ['始発', 'first train of the day'],
];
const ANSWER = Object.fromEntries(CARDS);
const WRONG = 'purple elephant';

/** The result that gets saved when the quiz ends. The API has no way to read results back. */
async function savedResult(page, finish) {
  const saved = page.waitForResponse((res) => res.url().endsWith('/api/sessions/quiz') && res.request().method() === 'POST');
  await finish();
  const response = await saved;
  expect(response.status()).toBe(201);
  return response.request().postDataJSON();
}

const otherChoice = async (quiz, right) => (await quiz.choices()).find((choice) => choice !== right);

test('multiple choice: right and wrong answers, missed cards, saved result', async ({ page, api, quiz }) => {
  const deck = await api.addDeck({ cards: CARDS });
  await quiz.open(deck.id);
  await quiz.start('choice');

  const asked = [];
  for (let i = 1; i <= 4; i++) {
    await quiz.expectQuestion(i, 5);
    const word = await quiz.question();
    asked.push(word);
    const choices = await quiz.choices();
    expect(new Set(choices).size).toBe(4);
    expect(choices).toContain(ANSWER[word]);
    for (const choice of choices) expect(Object.values(ANSWER)).toContain(choice);
    await quiz.choose(ANSWER[word]);
    await quiz.next();
  }
  await quiz.expectQuestion(5, 5);
  const last = await quiz.question();
  asked.push(last);
  await quiz.choose(await otherChoice(quiz, ANSWER[last]));
  const result = await savedResult(page, () => quiz.next());

  await quiz.expectFinished(4, 5);
  expect(await quiz.missed()).toEqual([[last, ANSWER[last]]]);
  expect(result).toEqual({ deck_id: deck.id, score: 4, total: 5, mode: 'multiple_choice' });
  expect(asked.sort()).toEqual(Object.keys(ANSWER).sort());
});

test('a perfect score shows no missed cards', async ({ api, quiz }) => {
  const deck = await api.addDeck({ cards: CARDS.slice(0, 4) });
  await quiz.open(deck.id);
  await quiz.start('choice');
  for (let i = 1; i <= 4; i++) {
    await quiz.expectQuestion(i, 4);
    await quiz.choose(ANSWER[await quiz.question()]);
    await quiz.next();
  }
  await quiz.expectFinished(4, 4);
  expect(await quiz.missed()).toEqual([]);
});

test('typed answers: case and small typos are forgiven, wrong ones are corrected', async ({ page, api, quiz }) => {
  const deck = await api.addDeck({ cards: CARDS });
  const typed = {
    成田空港: '  narita AIRPORT ',      // case and spaces
    乗り換え: 'chaning trains',          // one letter missing
    改札口: 'ticket gate',
    待合室: WRONG,
    始発: 'frist train of the day',      // two letters swapped
  };
  await quiz.open(deck.id);
  await quiz.toggleShuffle(); // deck order, so the wrong answer isn't the last one
  await quiz.start('typed');
  let result;
  for (let i = 1; i <= 5; i++) {
    await quiz.expectQuestion(i, 5);
    const word = await quiz.question();
    expect(word).toBe(CARDS[i - 1][0]);
    await quiz.type(typed[word]);
    if (typed[word] === WRONG) await quiz.expectCorrection(ANSWER[word]);
    if (i < 5) await quiz.next();
    else result = await savedResult(page, () => quiz.next());
  }
  await quiz.expectFinished(4, 5);
  expect(await quiz.missed()).toEqual([['待合室', 'waiting room']]);
  expect(result).toMatchObject({ deck_id: deck.id, total: 5, mode: 'typed' });
});

test('typed answers: another short word is wrong, also in Chinese and Japanese', async ({ api, quiz }) => {
  const answers = [['りんご', '蘋果', '發票'], ['来る', 'くる', 'いく'], ['くるま', 'car', 'cat']];
  const deck = await api.addDeck({ cards: answers.map(([word, translation]) => [word, translation]) });
  await quiz.open(deck.id);
  await quiz.toggleShuffle();
  await quiz.start('typed');
  for (const [i, [, translation, typed]] of answers.entries()) {
    await quiz.expectQuestion(i + 1, 3);
    await quiz.type(typed);
    await quiz.expectCorrection(translation);
    await quiz.next();
  }
  await quiz.expectFinished(0, 3);
});

test('retry starts over', async ({ api, quiz }) => {
  const deck = await api.addDeck({ cards: CARDS.slice(0, 4) });
  await quiz.open(deck.id);
  await quiz.start('typed');
  for (let i = 1; i <= 4; i++) {
    await quiz.expectQuestion(i, 4);
    await quiz.type(WRONG);
    await quiz.next();
  }
  await quiz.expectFinished(0, 4);
  expect(await quiz.missed()).toHaveLength(4);

  await quiz.retry();
  for (let i = 1; i <= 4; i++) {
    await quiz.expectQuestion(i, 4);
    await quiz.type(ANSWER[await quiz.question()]);
    await quiz.next();
  }
  await quiz.expectFinished(4, 4);
});

test('the other way round, in deck order', async ({ api, quiz }) => {
  const deck = await api.addDeck({ cards: CARDS });
  await quiz.open(deck.id);
  await quiz.switchDirection();
  await quiz.toggleShuffle();
  await quiz.start('choice');
  for (const [i, [word, translation]] of CARDS.entries()) {
    await quiz.expectQuestion(i + 1, 5);
    await quiz.expectShown(translation);
    expect(await quiz.choices()).toContain(word);
    await quiz.choose(word);
    await quiz.next();
  }
  await quiz.expectFinished(5, 5);
});

test('an unfinished quiz can be continued after coming back', async ({ page, api, quiz }) => {
  const deck = await api.addDeck({ cards: CARDS });
  await quiz.open(deck.id);
  await quiz.expectCanContinue(false);
  await quiz.start('typed');
  const missed = await quiz.question();
  await quiz.type(WRONG);
  await quiz.next();
  await quiz.expectQuestion(2, 5);
  await quiz.type(ANSWER[await quiz.question()]);
  await quiz.next();
  await quiz.expectQuestion(3, 5);
  const third = await quiz.question();

  await page.reload();
  await quiz.expectCanContinue(true);
  await quiz.continueQuiz();
  await quiz.expectQuestion(3, 5);
  await quiz.expectShown(third);
  for (let i = 3; i <= 5; i++) {
    await quiz.expectQuestion(i, 5);
    await quiz.type(ANSWER[await quiz.question()]);
    await quiz.next();
  }
  await quiz.expectFinished(4, 5);
  expect(await quiz.missed()).toEqual([[missed, ANSWER[missed]]]);

  await quiz.open(deck.id);
  await quiz.expectCanContinue(false);
});

test('starting a new quiz instead of continuing begins at question 1', async ({ page, api, quiz }) => {
  const deck = await api.addDeck({ cards: CARDS });
  await quiz.open(deck.id);
  await quiz.start('choice');
  await quiz.choose(ANSWER[await quiz.question()]);
  await quiz.next();
  await quiz.expectQuestion(2, 5);

  await page.reload();
  await quiz.expectCanContinue(true);
  await quiz.start('choice');
  await quiz.expectQuestion(1, 5);
});
