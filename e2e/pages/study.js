/** The four study screens of a deck. */
const { expect } = require('@playwright/test');

/** What all modes share: a card with two sides, the A/B direction, shuffling, and leaving. */
class Study {
  constructor(page, path) {
    this.page = page;
    this.path = path;
    this.flipCard = page.getByRole('button', { name: /^(Front|Back): / });
  }

  open(deckId) { return this.page.goto(`/flashcard/decks/${deckId}/${this.path}`); }
  goBack() { return this.page.getByRole('button', { name: 'Close', exact: true }).click(); }

  /** The text on the side that faces the user. */
  async current() { return (await this.flipCard.getAttribute('aria-label')).replace(/^(Front|Back): /, ''); }
  expectShown(text) { return expect.poll(() => this.current()).toBe(text); }

  // When something is wrong: what is said, the way to try again, and the pages shown instead of the deck.
  problem() { return this.page.getByRole('alert'); }
  note() { return this.page.getByRole('status'); }
  retryButton() { return this.page.getByRole('button', { name: 'Retry', exact: true }); }
  expectScreen(heading) { return expect(this.page.getByRole('heading', { name: heading })).toBeVisible(); }
  loading() { return this.page.getByText('Loading…'); }
  focusCard() { return this.flipCard.focus(); }

  /** Turns the card over by clicking it. */
  flip() { return this.flipCard.click(); }
  flipWithKeyboard() { return this.page.keyboard.press('Space'); }

  /** Switches between showing the word first and showing the translation first. */
  switchDirection() { return this.page.getByRole('button', { name: /^(A→B|B→A)$/ }).click(); }
  toggleShuffle() { return this.page.getByRole('button', { name: /^Shuffle/ }).click(); }
}

class CardStudy extends Study {
  constructor(page) { super(page, 'cards'); }

  /** Space only works while the card has the focus. */
  async flipWithKeyboard() {
    await this.flipCard.focus();
    await this.page.keyboard.press('Space');
  }

  nextButton() { return this.page.getByRole('button', { name: /Next/ }); }
  previousButton() { return this.page.getByRole('button', { name: /Prev/ }); }
  next() { return this.nextButton().click(); }
  previous() { return this.previousButton().click(); }
  nextWithKeyboard() { return this.page.keyboard.press('ArrowRight'); }
  previousWithKeyboard() { return this.page.keyboard.press('ArrowLeft'); }

  /** Goes to the first card and walks to the last; returns the texts in the order they came up. */
  async walkThrough() {
    await this.flipCard.waitFor();
    while (await this.previousButton().isEnabled()) await this.previous();
    const seen = [await this.current()];
    while (await this.nextButton().isEnabled()) {
      await this.next();
      seen.push(await this.current());
    }
    return seen;
  }
}

class LearnStudy extends Study {
  constructor(page) { super(page, 'learn'); }

  async answer(name) {
    const button = this.page.getByRole('button', { name });
    await this.flipCard.waitFor();
    if (!(await button.isVisible())) await this.flip();
    await button.click();
    await expect(button).toBeHidden();
  }

  answerButton(name) { return this.page.getByRole('button', { name }); }

  /** Turns the card over if needed and answers it. */
  gotIt() { return this.answer(/Got it/); }
  stillLearning() { return this.answer(/Still learning/); }
  answerWithKeyboard(knewIt) { return this.page.keyboard.press(knewIt ? '2' : '1'); }

  expectProgress({ known, remaining }) {
    return Promise.all([
      expect(this.page.getByText(new RegExp(`^${known}/\\d+ known$`))).toBeVisible(),
      expect(this.page.getByText(new RegExp(`^${remaining} cards? remaining$`))).toBeVisible(),
    ]);
  }

  /** The end screen, with how many cards were learned. */
  async expectFinished(learned) {
    await expect(this.page.getByRole('heading', { name: 'Session complete!' })).toBeVisible();
    await expect(this.page.getByText(`You learned ${learned} of ${learned} cards.`)).toBeVisible();
  }

  studyAgain() { return this.page.getByRole('button', { name: 'Study Again' }).click(); }
}

class ReviewStudy extends Study {
  constructor(page) { super(page, 'sr'); }

  /** The round over all decks, where "Study N cards" leads. */
  openAllDecks() { return this.page.goto('/flashcard/study'); }

  /** Turns the card over if needed and grades it: Again, Hard, Good or Easy. */
  gradeButton(grade) { return this.page.getByRole('button', { name: new RegExp(`\\d ?${grade}`) }); }

  async grade(grade) {
    const button = this.gradeButton(grade);
    await this.flipCard.waitFor();
    if (!(await button.isVisible())) await this.flip();
    await button.click();
    await expect(button).toBeHidden();
  }

  gradeWithKeyboard(key) { return this.page.keyboard.press(key); }

  expectRemaining(count) { return expect(this.page.getByText(`${count} remaining`, { exact: true })).toBeVisible(); }
  expectFinished() { return expect(this.page.getByRole('heading', { name: 'Session done!' })).toBeVisible(); }

  /** Nothing is due. The same screen flashes by while the deck is still loading, so wait for that first. */
  async expectCaughtUp() {
    await this.page.waitForLoadState('networkidle');
    await expect(this.page.getByRole('heading', { name: 'All caught up!' })).toBeVisible();
  }

  undoButton() { return this.page.getByRole('button', { name: /Undo/ }); }
  undo() { return this.undoButton().click(); }
  restart() { return this.page.getByRole('button', { name: /Restart/ }).click(); }
}

class QuizStudy extends Study {
  constructor(page) {
    super(page, 'quiz');
    this.options = page.getByTestId('choices').getByRole('button');
    this.input = page.getByPlaceholder('Type the translation…');
    this.prompt = page.getByTestId('prompt');
  }

  /** The quiz moves on by itself after a pause; a fake clock lets next() skip it. */
  async open(deckId) {
    if (!this.clock) { await this.page.clock.install(); this.clock = true; }
    await super.open(deckId);
  }

  /** kind: 'choice' or 'typed'. */
  start(kind) { return this.page.getByRole('button', { name: kind === 'typed' ? /Typed Answer/ : /Multiple Choice/ }).click(); }

  continueButton() { return this.page.getByRole('button', { name: /Continue Quiz/ }); }
  continueQuiz() { return this.continueButton().click(); }
  async expectCanContinue(can) {
    await expect(this.page.getByRole('button', { name: /Multiple Choice/ })).toBeVisible();
    await this.page.waitForLoadState('networkidle');
    await expect(this.continueButton()).toBeVisible({ visible: can });
  }

  expectQuestion(number, total) { return expect(this.page.getByText(`${number} / ${total}`, { exact: true })).toBeVisible(); }
  async question() { return (await this.prompt.innerText()).trim(); }
  expectShown(text) { return expect(this.prompt).toHaveText(text); }

  /** The texts to choose from. */
  choices() { return this.options.allInnerTexts(); }
  choose(text) { return this.page.getByRole('button', { name: text, exact: true }).click(); }

  async type(text) {
    await this.input.fill(text);
    await this.input.press('Enter');
  }

  /** After a wrong typed answer the right one is shown. */
  expectCorrection(text) { return expect(this.page.getByText(text)).toBeVisible(); }

  /** Goes on to the next question, or to the result after the last one. */
  next() { return this.page.clock.fastForward(2_000); }

  async expectFinished(score, total) {
    await expect(this.page.getByRole('heading', { name: 'Quiz complete!' })).toBeVisible();
    await expect(this.page.getByText(`${score}/${total}`, { exact: true })).toBeVisible();
  }

  /** The missed cards on the result screen: [[word, translation]]. */
  missed() {
    return this.page.getByTestId('missed-card').evaluateAll((rows) => rows.map((row) => [...row.children].map((cell) => cell.textContent)));
  }

  retry() { return this.page.getByRole('button', { name: 'Retry' }).click(); }
  saveAgain() { return this.page.getByRole('button', { name: 'Try saving again' }).click(); }
  changeMode() { return this.page.getByRole('button', { name: 'Change mode' }).click(); }
}

module.exports = { CardStudy, LearnStudy, QuizStudy, ReviewStudy };
