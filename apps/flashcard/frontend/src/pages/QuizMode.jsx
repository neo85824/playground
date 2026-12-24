import { useState, useEffect, useRef, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { getDeck, saveQuizResult, reason } from '../api';
import StudyFrame, { Ticks } from '../components/Study/Frame';
import Side from '../components/Study/Side';
import { hasKana, langOf } from '@shared/js/text.js';
import StudyStatus, { Notice } from '../components/Shared/StudyStatus';
import { useLoad } from '../lib/useLoad';
import { shuffleArray } from '../lib/shuffle';
import { checkAnswer } from '../lib/checkAnswer';
import { loadSession, saveSession, clearSession } from '../lib/sessionStorage';

/** The right card and up to three others, no two of which would read the same. */
function getChoices(cards, correctCard, side) {
  const shown = (c) => String(c[side]).normalize('NFKC').trim().toLowerCase();
  const texts = new Map(shuffleArray(cards).map((c) => [shown(c), c]));
  texts.delete(shown(correctCard));
  const others = [...texts.values()];
  const picked = shuffleArray(others).slice(0, 3);
  return shuffleArray([...picked, correctCard]);
}

export default function QuizMode() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [deckName, setDeckName] = useState('');
  const [allCards, setAllCards] = useState([]);
  const [mode, setMode] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [qIndex, setQIndex] = useState(0);
  const [selected, setSelected] = useState(null);
  const [typedAnswer, setTypedAnswer] = useState('');
  const [answered, setAnswered] = useState(false);
  const [correct, setCorrect] = useState(null);
  const [score, setScore] = useState(0);
  const [missed, setMissed] = useState([]);
  const [done, setDone] = useState(false);
  const [saving, setSaving] = useState(''); // '', 'saving', 'saved', or why it failed
  const [savedAfterAll, setSavedAfterAll] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const startTime = useRef(Date.now());
  const [shuffled, setShuffled] = useState(true);
  const [reversed, setReversed] = useState(false);
  const [resumable, setResumable] = useState(null);
  const typedRef = useRef();
  const timer = useRef();
  const stopTimer = () => clearTimeout(timer.current);
  useEffect(() => stopTimer, []);

  const { status, retry, setMissing } = useLoad(id, async () => {
    const data = await getDeck(id);
    return () => {
      setDeckName(data.name);
      setAllCards(data.cards);

      const session = loadSession('quiz', id);
      const byId = new Map(data.cards.map((c) => [c.id, c]));
      const questionIds = session?.questionIds;
      const missedIds = session?.missedIds;
      const canResume = !session?.done
        && Array.isArray(questionIds) && questionIds.length > 0
        && questionIds.every((cardId) => byId.has(cardId))
        && Array.isArray(missedIds) && missedIds.every((cardId) => byId.has(cardId))
        && typeof session.qIndex === 'number' && session.qIndex < questionIds.length;

      setResumable(canResume ? session : null);
    };
  });

  useEffect(() => {
    if (status !== 'ready' || !mode) return;
    // Kept until the result is on the server, so that a reload can still send it.
    if (done && saving === 'saved') return clearSession('quiz', id);
    saveSession('quiz', id, {
      mode,
      questionIds: questions.map((c) => c.id),
      qIndex,
      score,
      missedIds: missed.map((c) => c.id),
      shuffled,
      reversed,
      answered,
      selected,
      done: false,
    });
  }, [status, mode, questions, qIndex, score, missed, shuffled, reversed, answered, selected, done, saving, id]);

  /** A question not yet answered. */
  function freshQuestion() {
    setAnswered(false);
    setSelected(null);
    setTypedAnswer('');
    setCorrect(null);
  }

  function startQuiz(selectedMode) {
    stopTimer();
    clearSession('quiz', id);
    setQuestions(shuffled ? shuffleArray(allCards) : allCards);
    setMode(selectedMode);
    setQIndex(0);
    setScore(0);
    setMissed([]);
    setDone(false);
    setSaving('');
    setSavedAfterAll(false);
    startTime.current = Date.now();
    freshQuestion();
    setResumable(null);
  }

  function resumeQuiz() {
    if (!resumable) return;
    const byId = new Map(allCards.map((c) => [c.id, c]));
    const resumed = resumable.questionIds.map((cardId) => byId.get(cardId));
    // An answered question is not asked again: its score is already counted.
    const next = resumable.qIndex + (resumable.answered ? 1 : 0);
    setQuestions(resumed);
    setMode(resumable.mode);
    setQIndex(Math.min(next, resumed.length - 1));
    setScore(resumable.score);
    setMissed(resumable.missedIds.map((cardId) => byId.get(cardId)));
    setShuffled(!!resumable.shuffled);
    setReversed(!!resumable.reversed);
    setDone(false);
    setSaving('');
    setSavedAfterAll(false);
    startTime.current = Date.now();
    freshQuestion();
    setResumable(null);
    if (next >= resumed.length) {
      setAnswered(true);
      finishQuiz(resumable.score, resumed.length, resumable.mode);
    }
  }

  function leaveForMenu() {
    stopTimer();
    setMode(null);
    freshQuestion();
  }

  /** Records the answer and, after a pause in which it is shown, goes on. */
  function answer(isCorrect, pause) {
    const nextScore = isCorrect ? score + 1 : score;
    setAnswered(true);
    setCorrect(isCorrect);
    setScore(nextScore);
    if (!isCorrect) setMissed((m) => [...m, questions[qIndex]]);
    timer.current = setTimeout(() => advance(nextScore), pause);
  }

  function handleMCAnswer(choice) {
    if (answered) return;
    setSelected(choice.id);
    answer(choice.id === questions[qIndex].id, 1400);
  }

  function handleTypedAnswer(e) {
    e.preventDefault();
    if (answered) return;
    const target = reversed ? questions[qIndex].word : questions[qIndex].translation;
    answer(checkAnswer(typedAnswer, target), 1600);
  }

  function advance(nextScore) {
    if (qIndex + 1 >= questions.length) {
      finishQuiz(nextScore, questions.length, mode);
    } else {
      setQIndex(qIndex + 1);
      freshQuestion();
      timer.current = setTimeout(() => typedRef.current?.focus(), 50);
    }
  }

  async function finishQuiz(finalScore, total, quizMode, again = false) {
    if (!again) {
      setElapsed(Math.round((Date.now() - startTime.current) / 1000));
      setDone(true);
    }
    setSaving('saving');
    try {
      await saveQuizResult({ deck_id: Number(id), score: finalScore, total, mode: quizMode });
      setSaving('saved');
      setSavedAfterAll(again);
    } catch (e) {
      if (e.response?.status === 404) {
        clearSession('quiz', id);
        return setMissing();
      }
      setSaving(reason(e));
    }
  }

  const card = questions[qIndex];
  const choices = useMemo(() => {
    if (mode !== 'multiple_choice' || !card) return [];
    return getChoices(allCards, card, reversed ? 'word' : 'translation');
  }, [mode, allCards, card, reversed]);

  if (status !== 'ready') return <StudyStatus status={status} onRetry={retry} deckId={id} />;

  const leave = () => navigate(`/decks/${id}`);
  const japanese = hasKana(allCards.map((c) => c.word));

  if (!allCards.length) {
    return (
      <Notice title="No cards yet" actions={[['Back to Deck', leave]]}>
        Add some cards to this deck to take a quiz.
      </Notice>
    );
  }

  if (!mode) {
    return (
      <StudyFrame
        onLeave={leave} title={deckName} japanese={japanese}
        tools={[
          { label: reversed ? 'B→A' : 'A→B', onClick: () => setReversed((r) => !r), pressed: reversed },
          { label: `Shuffle ${shuffled ? 'on' : 'off'}`, onClick: () => setShuffled((s) => !s), pressed: shuffled },
        ]}
      >
        <div className="quiz-menu">
          <h2>Choose quiz mode</h2>
          {resumable && (
            <button type="button" className="resume" onClick={resumeQuiz}>
              <b>Continue Quiz</b>
              <span>
                {resumable.qIndex + (resumable.answered ? 1 : 0) >= resumable.questionIds.length
                  ? 'All questions answered: see your result'
                  : `Resume at question ${resumable.qIndex + (resumable.answered ? 2 : 1)} of ${resumable.questionIds.length}`}
              </span>
            </button>
          )}
          <button type="button" onClick={() => startQuiz('multiple_choice')}>
            <b>Multiple Choice</b>
            <span>Pick the correct translation</span>
          </button>
          <button type="button" onClick={() => startQuiz('typed')}>
            <b>Typed Answer</b>
            <span>Type the translation (typos OK)</span>
          </button>
        </div>
      </StudyFrame>
    );
  }

  const missedIds = new Set(missed.map((c) => c.id));
  const states = questions.map((c, i) => (missedIds.has(c.id) ? 'again' : done || i < qIndex ? 'done' : i === qIndex ? 'now' : ''));

  if (done) {
    const mins = Math.floor(elapsed / 60);
    const secs = elapsed % 60;
    return (
      <StudyFrame
        onLeave={leave} title={deckName} japanese={japanese}
        ticks={<Ticks states={states} label={`${score} of ${questions.length} right`} />}
        bar={(
          <>
            <button type="button" onClick={leave}>Back to Deck</button>
            <button type="button" className="go" onClick={() => startQuiz(mode)}>Retry quiz</button>
          </>
        )}
      >
        <div className="result">
          <h2>Quiz complete!</h2>
          <p className="big num">{score}/{questions.length}</p>
          <p>Time: {mins > 0 ? `${mins}m ` : ''}{secs}s</p>
          {saving && saving !== 'saving' && saving !== 'saved' && (
            <p role="alert" className="study-message alert">
              Your result was not saved. {saving}
              <button type="button" className="btn" onClick={() => finishQuiz(score, questions.length, mode, true)}>Try saving again</button>
            </p>
          )}
          {savedAfterAll && <p role="status" className="study-message done-note">Result saved.</p>}
          {missed.length > 0 && (
            <>
              <h3 className="sec">Missed cards</h3>
              <ul className="missed">
                {missed.map((c) => (
                  <li key={c.id} data-testid="missed-card">
                    <span lang={langOf(c.word, japanese)}>{c.word}</span>
                    <span lang={langOf(c.translation)}>{c.translation}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </StudyFrame>
    );
  }

  const answerOf = (c) => (reversed ? c.word : c.translation);

  return (
    <StudyFrame
      leave="Change mode" onLeave={leaveForMenu} title={deckName} japanese={japanese} count={`${qIndex + 1} / ${questions.length}`}
      ticks={<Ticks states={states} label={`Question ${qIndex + 1} of ${questions.length}`} />}
      note={<span>{score} correct</span>}
    >
      <div className="question">
        <p className="lab">Translate</p>
        <div data-testid="prompt" className="prompt"><Side text={reversed ? card.translation : card.word} japanese={japanese} /></div>
      </div>

      {mode === 'multiple_choice' && (
        <div className="choices" data-testid="choices">
          {choices.map((choice) => {
            const state = !answered ? undefined : choice.id === card.id ? 'right' : choice.id === selected ? 'wrong' : 'other';
            return (
              <button type="button" key={choice.id} className={state} onClick={() => handleMCAnswer(choice)} disabled={answered} aria-label={answerOf(choice)}>
                <Side text={answerOf(choice)} japanese={japanese} plain />
              </button>
            );
          })}
        </div>
      )}

      {mode === 'typed' && (
        <form className="typed" onSubmit={handleTypedAnswer}>
          <input
            ref={typedRef}
            autoFocus
            aria-label="Your answer"
            autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
            value={typedAnswer}
            onChange={(e) => setTypedAnswer(e.target.value)}
            disabled={answered}
            placeholder="Type the translation…"
            className={answered ? `input ${correct ? 'right' : 'wrong'}` : 'input'}
          />
          {answered && (
            <p className={correct ? 'verdict done-note' : 'verdict alert'}>
              {correct ? '✓ Correct!' : `✗ Answer: ${answerOf(card)}`}
            </p>
          )}
          {!answered && <button type="submit" className="btn go">Check</button>}
        </form>
      )}
    </StudyFrame>
  );
}
