import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { getDeck, getDueCards, reviewCard, undoReview, reason } from '../api';
import FlipCard from '../components/Card/FlipCard';
import ProgressBar from '../components/Shared/ProgressBar';
import StudyStatus, { Notice } from '../components/Shared/StudyStatus';
import { useLoad } from '../lib/useLoad';
import { notAShortcut } from '../lib/keys';
import { shuffleArray } from '../lib/shuffle';
import { loadSession, saveSession } from '../lib/sessionStorage';

const GRADES = [
  { quality: 1, label: 'Again',  sub: 'Forgot',       cls: 'border-red-200 dark:border-red-800 text-red-500 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20' },
  { quality: 3, label: 'Hard',   sub: 'Nearly',        cls: 'border-orange-200 dark:border-orange-800 text-orange-500 dark:text-orange-400 hover:bg-orange-50 dark:hover:bg-orange-900/20' },
  { quality: 4, label: 'Good',   sub: 'Got it',        cls: 'border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-900/20' },
  { quality: 5, label: 'Easy',   sub: 'Too easy',      cls: 'border-indigo-200 dark:border-indigo-800 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-900/20' },
];

const keepFocus = (e) => e.preventDefault();

/**
 * The queue and the graded cards of an interrupted session, or null to start with what is due. Cards that are
 * no longer due are dropped: except those failed in this session, unless they have been passed since.
 */
function resume(session, cards, due) {
  if (!session || session.done || !Array.isArray(session.queueIds) || !Array.isArray(session.reviewed)) return null;
  const byId = new Map(cards.map((c) => [c.id, c]));
  const dueIds = new Set(due.map((c) => c.id));
  const reviewed = session.reviewed.filter((r) => r && byId.has(r.id)).map((r) => ({ ...r }));
  const failed = new Set(reviewed.filter((r) => r.quality < 3).map((r) => r.id));
  const queue = session.queueIds
    .filter((cardId) => dueIds.has(cardId) || (failed.has(cardId) && byId.get(cardId).repetitions === 0))
    .map((cardId) => byId.get(cardId));
  return queue.length ? { queue, reviewed, shuffled: !!session.shuffled, reversed: !!session.reversed } : null;
}

export default function SpacedRepetitionMode() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [deckName, setDeckName] = useState('');
  const [queue, setQueue] = useState([]);
  const [reviewed, setReviewed] = useState([]); // each card as it was before its grade, and the grade
  const [revealed, setRevealed] = useState(false);
  const [shuffled, setShuffled] = useState(false);
  const [reversed, setReversed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null); // { message, again() }
  const [notice, setNotice] = useState('');
  const working = useRef(false);
  const allCardsRef = useRef([]);

  const { status, retry, setMissing } = useLoad(id, async () => {
    const [deck, due] = await Promise.all([getDeck(id), getDueCards(id)]);
    return () => {
      setDeckName(deck.name);
      allCardsRef.current = deck.cards;
      const session = resume(loadSession('spaced-repetition', id), deck.cards, due);
      setQueue(session ? session.queue : due);
      setReviewed(session ? session.reviewed : []);
      setShuffled(session ? session.shuffled : false);
      setReversed(session ? session.reversed : false);
      setRevealed(false);
      setFailure(null);
      setNotice('');
    };
  });

  const done = !queue.length && reviewed.length > 0;
  const total = new Set([...queue, ...reviewed].map((c) => c.id)).size;

  useEffect(() => {
    if (status !== 'ready') return;
    saveSession('spaced-repetition', id, {
      queueIds: queue.map((c) => c.id),
      reviewed: reviewed.map((r) => ({
        id: r.id,
        word: r.word,
        translation: r.translation,
        quality: r.quality,
        ease_factor: r.ease_factor,
        interval_days: r.interval_days,
        repetitions: r.repetitions,
        due_date: r.due_date,
      })),
      shuffled,
      reversed,
      done,
    });
  }, [status, queue, reviewed, shuffled, reversed, done, id]);

  function toggleShuffle() {
    setQueue((q) => {
      if (q.length <= 1) return q;
      const [head, ...rest] = q;
      if (shuffled) {
        const restIds = new Set(rest.map((c) => c.id));
        const ordered = allCardsRef.current.filter((c) => restIds.has(c.id));
        return [head, ...ordered];
      }
      return [head, ...shuffleArray(rest)];
    });
    setShuffled(!shuffled);
  }

  /** Runs one change at a time: a second tap or key press while one is being saved does nothing. */
  async function oneAtATime(change) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await change();
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  /** After a 404: the card is gone, and maybe the whole deck. */
  const deckIsGone = () => getDeck(id).then(() => false, (e) => e.response?.status === 404);

  function grade(quality) {
    oneAtATime(async () => {
      const card = queue[0];
      setNotice('');
      let graded;
      try {
        graded = await reviewCard(card, quality);
      } catch (e) {
        const code = e.response?.status;
        if (code === 404 && await deckIsGone()) return setMissing();
        if (code !== 404 && code !== 409) {
          return setFailure({ message: `Your answer was not saved. ${reason(e)}`, again: () => grade(quality) });
        }
        setNotice(code === 404 ? 'That card has been deleted.' : 'That card was reviewed somewhere else, so it was left as it is.');
        setRevealed(false);
        setQueue((q) => q.slice(1));
        return;
      }
      setReviewed((r) => [...r, { ...card, quality }]);
      // A failed card (quality < 3) comes round again, as it now is.
      setQueue((q) => (quality < 3 ? [...q.slice(1), graded] : q.slice(1)));
      setRevealed(false);
    });
  }

  /** Takes the last grade back, on the server first. Returns the queue and history as they then are. */
  async function undoOne(currentQueue, currentReviewed) {
    const last = currentReviewed[currentReviewed.length - 1];
    const others = currentQueue.filter((c) => c.id !== last.id);
    const history = currentReviewed.slice(0, -1);
    try {
      const restored = await undoReview(last, last.quality);
      return { queue: [restored, ...others], reviewed: history };
    } catch (e) {
      const code = e.response?.status;
      if (code !== 404 && code !== 409) throw e;
      // Deleted or reviewed again since: what is there now stays.
      return { queue: others, reviewed: history, refused: code === 409 ? 'A later review of that card was kept.' : 'That card has been deleted.' };
    }
  }

  function undo(all) {
    oneAtATime(async () => {
      let state = { queue, reviewed };
      setNotice('');
      try {
        do {
          state = await undoOne(state.queue, state.reviewed);
          if (state.refused) setNotice(state.refused);
          setQueue(state.queue);
          setReviewed(state.reviewed);
          setRevealed(false);
        } while (all && state.reviewed.length);
      } catch (e) {
        setFailure({ message: `Undo did not finish. ${reason(e)}`, again: () => undo(all) });
      }
    });
  }

  const goBack = () => { if (reviewed.length) undo(false); };
  const restartSession = () => { if (reviewed.length) undo(true); };

  useEffect(() => {
    function onKey(e) {
      if (status !== 'ready' || !queue.length || notAShortcut(e)) return;
      if (e.key === ' ') { e.preventDefault(); setRevealed((r) => !r); }
      if (revealed) {
        if (e.key === '1') grade(1);
        if (e.key === '2') grade(3);
        if (e.key === '3') grade(4);
        if (e.key === '4') grade(5);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (status !== 'ready') return <StudyStatus status={status} onRetry={retry} deckId={id} />;

  const messages = (
    <>
      {notice && <p role="status" className="text-center text-sm text-orange-600 dark:text-orange-400 mt-3">{notice}</p>}
      {failure && (
        <p role="alert" className="text-center text-sm text-red-500 mt-3">
          {failure.message}{' '}
          <button onClick={failure.again} disabled={busy} className="underline">Retry</button>
        </p>
      )}
    </>
  );

  if (!queue.length && !done) {
    return (
      <Notice title="All caught up!" actions={[['Back to Deck', () => navigate(`/decks/${id}`)]]}>
        No cards due for review today. Come back tomorrow!
        {notice && <span className="block mt-2 text-orange-600">{notice}</span>}
      </Notice>
    );
  }

  if (done) {
    const passed = reviewed.filter(r => r.quality >= 3).length;
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex flex-col items-center justify-center px-4">
        <div className="bg-white dark:bg-gray-800 rounded-3xl shadow-lg p-10 text-center max-w-sm w-full">
          <h2 className="text-2xl font-bold text-gray-800 dark:text-gray-100 mb-2">Session done!</h2>
          <p className="text-gray-500 dark:text-gray-400 text-sm mb-1">
            <strong className="text-emerald-600">{passed}</strong> / {total} cards passed
          </p>
          <p className="text-xs text-gray-400 dark:text-gray-500">Cards are scheduled for future review based on your ratings.</p>
          {messages}
          <div className="flex gap-3 mt-6">
            <button onClick={() => navigate(`/decks/${id}`)} className="flex-1 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 text-sm">Back to Deck</button>
            <button onClick={goBack} disabled={busy} className="flex-1 py-2.5 rounded-xl bg-indigo-500 text-white hover:bg-indigo-600 text-sm font-medium disabled:opacity-50">↩ Undo Last</button>
          </div>
        </div>
      </div>
    );
  }

  const card = queue[0];
  const progress = total - queue.length;

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex flex-col items-center py-10 px-4">
      <div className="w-full max-w-2xl">
        <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 sm:gap-0 mb-6">
          <button onClick={() => navigate(`/decks/${id}`)} className="text-sm text-indigo-500 hover:underline">← Back</button>
          <h2 className="font-semibold text-gray-700 dark:text-gray-200">{deckName} — Spaced Rep</h2>
          <div className="flex flex-wrap sm:flex-nowrap items-center justify-end gap-3 ml-auto sm:ml-0">
            <span className="text-sm text-gray-400 dark:text-gray-500">{progress}/{total} done</span>
            <button
              onMouseDown={keepFocus}
              onClick={goBack}
              disabled={busy || reviewed.length === 0}
              className="text-sm px-3 py-1 rounded-lg border border-gray-200 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >
              ↩ Undo
            </button>
            <button
              onMouseDown={keepFocus}
              onClick={restartSession}
              disabled={busy || reviewed.length === 0}
              className="text-sm px-3 py-1 rounded-lg border border-gray-200 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >
              ↺ Restart
            </button>
            <button
              onMouseDown={keepFocus}
              onClick={() => setReversed((r) => !r)}
              className={`text-sm px-3 py-1 rounded-lg border transition-colors ${
                reversed
                  ? 'bg-indigo-50 dark:bg-indigo-900/40 border-indigo-300 dark:border-indigo-600 text-indigo-600 dark:text-indigo-300'
                  : 'border-gray-200 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800'
              }`}
            >
              {reversed ? 'B→A' : 'A→B'}
            </button>
            <button
              onMouseDown={keepFocus}
              onClick={toggleShuffle}
              className={`text-sm px-3 py-1 rounded-lg border transition-colors ${
                shuffled
                  ? 'bg-indigo-50 dark:bg-indigo-900/40 border-indigo-300 dark:border-indigo-600 text-indigo-600 dark:text-indigo-300'
                  : 'border-gray-200 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800'
              }`}
            >
              Shuffle
            </button>
          </div>
        </div>

        <div className="mb-4">
          <ProgressBar current={progress} total={total} />
          <p className="text-center text-sm text-gray-400 dark:text-gray-500 mt-2">{queue.length} remaining</p>
        </div>

        {card.interval_days > 0 && (
          <p className="text-center text-xs text-gray-300 dark:text-gray-600 mb-2">
            Last interval: {card.interval_days}d · EF: {(card.ease_factor ?? 2.5).toFixed(2)}
          </p>
        )}

        <FlipCard
          key={card.id}
          word={reversed ? card.translation : card.word}
          translation={reversed ? card.word : card.translation}
          forceFlipped={revealed}
          onClick={(isFlipped) => setRevealed(isFlipped)}
        />

        {revealed ? (
          <>
            <div className="grid grid-cols-4 gap-2 mt-6">
              {GRADES.map(({ quality, label, sub, cls }, i) => (
                <button key={quality} onClick={() => grade(quality)} disabled={busy}
                  className={`disabled:opacity-50 py-3 rounded-2xl border-2 font-medium text-sm transition-colors ${cls}`}>
                  <span className="text-xs block text-gray-300 dark:text-gray-600">{i + 1}</span>
                  {label}
                  <span className="block text-xs opacity-60">{sub}</span>
                </button>
              ))}
            </div>
            <p className="text-center text-xs text-gray-300 dark:text-gray-600 mt-2">Keys 1–4 to grade</p>
          </>
        ) : (
          <p className="text-center text-sm text-gray-400 dark:text-gray-500 mt-6">Click or press Space to reveal</p>
        )}
        {messages}
      </div>
    </div>
  );
}
