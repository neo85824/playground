/**
 * Days until a passed card comes back. Good (4) is SM-2's interval; Hard (3) comes back sooner than that and
 * Easy (5) later, except at the first review, where Hard and Good both mean tomorrow.
 */
function passedInterval(quality, repetitions, easeFactor, intervalDays) {
  const grown = repetitions === 1 ? 6 : intervalDays * easeFactor;
  const good = repetitions === 0 ? 1 : Math.round(grown);
  if (quality === 5) return repetitions === 0 ? 3 : Math.max(good + 1, Math.round(grown * 1.3));
  if (quality !== 3 || repetitions === 0) return good;
  if (repetitions === 1) return 3;
  return Math.max(1, Math.min(good - 1, Math.round(intervalDays * 1.2)));
}

/** The spaced-repetition rule (SM-2): what a grade from 0 to 5 does to a card's schedule. */
function sm2(quality, repetitions, easeFactor, intervalDays) {
  let reps = repetitions;
  let ef = easeFactor;
  let interval = intervalDays;

  if (quality >= 3) {
    interval = passedInterval(quality, reps, ef, interval);
    reps++;
  } else {
    reps = 0;
    interval = 1;
  }

  ef = ef + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02));
  ef = Math.max(1.3, Math.round(ef * 1000) / 1000);

  return { repetitions: reps, easeFactor: ef, intervalDays: interval };
}

/** sm2() for a stored card, which may have empty schedule fields. */
const gradeCard = (card, quality) => sm2(quality, card.repetitions ?? 0, card.ease_factor ?? 2.5, card.interval_days ?? 0);

/** The card with the number of days each of the app's four buttons would give it. */
const withIntervals = (card) => ({
  ...card,
  next_intervals: Object.fromEntries([1, 3, 4, 5].map((quality) => [quality, gradeCard(card, quality).intervalDays])),
});

module.exports = { sm2, gradeCard, withIntervals };
