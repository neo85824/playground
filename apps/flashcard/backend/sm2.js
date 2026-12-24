/** The spaced-repetition rule (SM-2): what a grade from 0 to 5 does to a card's schedule. */
function sm2(quality, repetitions, easeFactor, intervalDays) {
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

/** sm2() for a stored card, which may have empty schedule fields. */
const gradeCard = (card, quality) => sm2(quality, card.repetitions ?? 0, card.ease_factor ?? 2.5, card.interval_days ?? 0);

/** The card with the number of days each of the app's four buttons would give it. */
const withIntervals = (card) => ({
  ...card,
  next_intervals: Object.fromEntries([1, 3, 4, 5].map((quality) => [quality, gradeCard(card, quality).intervalDays])),
});

module.exports = { sm2, gradeCard, withIntervals };
