/**
 * The review route against the rule of before the rebuild (`before`, that version's function, copied
 * unchanged) over 30 random histories of grades. Again and Good give exactly what they gave then, and every
 * grade counts repetitions and ease as it did. Hard and Easy have their own intervals since (`rule`).
 */
const { gradeCard } = require('../sm2');
const { api, db, newDeck, newCard, clear } = require('../../../../server/tests/support/flashcard-api');
const { freezeDate } = require('../../../../server/tests/support/characterization');

function before(quality, repetitions, easeFactor, intervalDays) {
  let reps = repetitions;
  let ef = easeFactor;
  let interval = intervalDays;

  if (quality >= 3) {
    if (reps === 0) interval = 1;
    else if (reps === 1) interval = 6;
    else interval = Math.round(interval * ef);
    reps++;
  } else {
    reps = 0;
    interval = 1;
  }

  ef = ef + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02));
  ef = Math.max(1.3, Math.round(ef * 1000) / 1000);

  return { repetitions: reps, easeFactor: ef, intervalDays: interval };
}

/** Today's rule: the old one, with other intervals for Hard (3) and Easy (5) on the way up. */
function rule(quality, repetitions, easeFactor, intervalDays) {
  const old = before(quality, repetitions, easeFactor, intervalDays);
  const good = before(4, repetitions, easeFactor, intervalDays).intervalDays;
  let interval = old.intervalDays;
  if (quality === 3) interval = [1, 3][repetitions] ?? Math.max(1, Math.min(good - 1, Math.round(intervalDays * 1.2)));
  if (quality === 5) {
    interval = repetitions === 0 ? 3 : Math.max(good + 1, Math.round((repetitions === 1 ? 6 : intervalDays * easeFactor) * 1.3));
  }
  return { ...old, intervalDays: interval };
}

/** The same "random" numbers on every run (mulberry32). */
function seeded(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 10:00 in Taipei, when the UTC day (the old rule) and the Taipei day are the same.
const NOW = '2027-03-11T02:00:00Z';
const inDays = (days) => {
  const due = new Date(NOW);
  due.setUTCDate(due.getUTCDate() + days);
  return due.toISOString().split('T')[0];
};

beforeAll(clear);
beforeEach(() => freezeDate(NOW));
afterEach(() => jest.useRealTimers());

const histories = Array.from({ length: 30 }, (_, n) => {
  const random = seeded(n + 1);
  // Mostly passing grades, so that intervals grow long, with failures in between.
  const grades = Array.from({ length: 3 + Math.floor(random() * 10) }, () => (random() < 0.75 ? 3 + Math.floor(random() * 3) : Math.floor(random() * 3)));
  // Every third one starts from a schedule an older deck might hold.
  const start = n % 3 ? null : { ease_factor: 1.3 + Math.round(random() * 170) / 100, interval_days: Math.floor(random() * 90), repetitions: Math.floor(random() * 6) };
  return [n + 1, grades, start];
});

test.each(histories)('history %i: %j', async (_, grades, start) => {
  const card = await newCard((await newDeck()).id);
  if (start) await api.put(`/api/cards/${card.id}`).send(start);
  let state = { repetitions: start?.repetitions ?? 0, easeFactor: start?.ease_factor ?? 2.5, intervalDays: start?.interval_days ?? 0 };
  for (const quality of grades) {
    state = rule(quality, state.repetitions, state.easeFactor, state.intervalDays);
    const { body } = await api.post(`/api/cards/${card.id}/review`).send({ quality });
    const expected = {
      repetitions: state.repetitions, ease_factor: state.easeFactor, interval_days: state.intervalDays, due_date: inDays(state.intervalDays),
    };
    expect(body).toMatchObject({ ...expected, nextReview: expected.due_date });
    expect(db.prepare('SELECT * FROM cards WHERE id = ?').get(card.id)).toMatchObject(expected);
    for (const next of [1, 3, 4, 5]) {
      expect(body.next_intervals[next]).toBe(rule(next, state.repetitions, state.easeFactor, state.intervalDays).intervalDays);
    }
  }
});

test('the histories cover every grade and long intervals', () => {
  expect(new Set(histories.flatMap(([, grades]) => grades))).toEqual(new Set([0, 1, 2, 3, 4, 5]));
  const longest = Math.max(...histories.map(([, grades]) => {
    let state = { repetitions: 0, easeFactor: 2.5, intervalDays: 0 };
    return Math.max(...grades.map((q) => (state = rule(q, state.repetitions, state.easeFactor, state.intervalDays)).intervalDays));
  }));
  expect(longest).toBeGreaterThan(100);
});

// [repetitions, ease, last interval] -> days for Again, Hard, Good, Easy
test.each([
  [[0, 2.5, 0], [1, 1, 1, 3]],
  [[1, 2.5, 1], [1, 3, 6, 8]],
  [[2, 2.5, 6], [1, 7, 15, 20]],
  [[3, 2.5, 15], [1, 18, 38, 49]],
  [[2, 1.3, 3], [1, 3, 4, 5]],
  [[4, 2.0, 38], [1, 46, 76, 99]],
])('from %j the four buttons give %j days', ([repetitions, ease_factor, interval_days], days) => {
  const card = { repetitions, ease_factor, interval_days };
  expect([1, 3, 4, 5].map((quality) => gradeCard(card, quality).intervalDays)).toEqual(days);
});

test('for every card, Hard is never later than Good and Easy is always later', () => {
  const wrong = [];
  for (let repetitions = 0; repetitions < 6; repetitions++) {
    for (let ease = 1300; ease <= 3500; ease += 50) {
      // A card that has passed twice is at least a day apart; before that the interval is not used.
      for (let interval_days = repetitions < 2 ? 0 : 1; interval_days <= 200; interval_days++) {
        const card = { repetitions, ease_factor: ease / 1000, interval_days };
        const [hard, good, easy] = [3, 4, 5].map((quality) => gradeCard(card, quality).intervalDays);
        // With nothing learned yet (the first review) Hard and Good both mean tomorrow.
        if (!(hard >= 1 && hard <= good && good < easy)) wrong.push([repetitions, ease, interval_days, hard, good, easy]);
      }
    }
  }
  expect(wrong).toEqual([]);
});
