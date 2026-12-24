import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { getDeck, saveLearnResult, reason } from '../api';
import FlipCard from '../components/Card/FlipCard';
import ProgressBar from '../components/Shared/ProgressBar';
import StudyStatus, { Notice } from '../components/Shared/StudyStatus';
import { useLoad } from '../lib/useLoad';
import { notAShortcut } from '../lib/keys';
import { shuffleArray } from '../lib/shuffle';
import { loadSession, saveSession } from '../lib/sessionStorage';

export default function LearnMode() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [deckName, setDeckName] = useState('');
  const [queue, setQueue] = useState([]);
  const [known, setKnown] = useState([]);
  const [revealed, setRevealed] = useState(false);
  const [totalCards, setTotalCards] = useState(0);
  const [shuffled, setShuffled] = useState(true);
  const [reversed, setReversed] = useState(false);
  const [originalOrder, setOriginalOrder] = useState([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null); // { message, knewIt } of an answer that was not saved
  const working = useRef(false);

  const { status, retry, setMissing } = useLoad(id, async () => {
    const data = await getDeck(id);
    return () => {
      setDeckName(data.name);
      setTotalCards(data.cards.length);
      setOriginalOrder(data.cards);
      setRevealed(false);
      setFailure(null);

      const session = loadSession('learn', id);
      const byId = new Map(data.cards.map((c) => [c.id, c]));
      const queueIds = session?.queueIds;
      const knownIds = session?.knownIds;
      const canRestore = !session?.done
        && Array.isArray(queueIds) && Array.isArray(knownIds)
        && [...queueIds, ...knownIds].every((cardId) => byId.has(cardId))
        && queueIds.length > 0;

      if (canRestore) {
        const saved = new Set([...queueIds, ...knownIds]);
        const added = data.cards.filter((c) => !saved.has(c.id)); // to the deck, since the session began
        setQueue([...queueIds.map((cardId) => byId.get(cardId)), ...added]);
        setKnown(knownIds.map((cardId) => byId.get(cardId)));
        setShuffled(!!session.shuffled);
        setReversed(!!session.reversed);
      } else {
        setQueue(shuffleArray(data.cards));
        setKnown([]);
        setShuffled(true);
      }
    };
  });

  const done = !queue.length && known.length > 0;

  useEffect(() => {
    if (status !== 'ready') return;
    saveSession('learn', id, {
      queueIds: queue.map((c) => c.id),
      knownIds: known.map((c) => c.id),
      shuffled,
      reversed,
      done,
    });
  }, [status, queue, known, shuffled, reversed, done, id]);

  function toggleShuffle() {
    setQueue((q) => {
      if (q.length <= 1) return q;
      const [head, ...rest] = q;
      if (shuffled) {
        // turning shuffle off: restore remaining cards to original deck order
        const restIds = new Set(rest.map((c) => c.id));
        const ordered = originalOrder.filter((c) => restIds.has(c.id));
        return [head, ...ordered];
      }
      return [head, ...shuffleArray(rest)];
    });
    setShuffled(!shuffled);
  }

  async function respond(knewIt) {
    const card = queue[0];
    if (!card || working.current) return;
    working.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await saveLearnResult({ deck_id: Number(id), card_id: card.id, knew_it: knewIt });
    } catch (e) {
      // 404: the card or the deck has been deleted.
      if (e.response?.status !== 404) return setFailure({ message: `Your answer was not saved. ${reason(e)}`, knewIt });
      if (await getDeck(id).then(() => false, (err) => err.response?.status === 404)) return setMissing();
      setRevealed(false);
      setTotalCards((n) => n - 1);
      return setQueue((q) => q.slice(1));
    } finally {
      working.current = false;
      setBusy(false);
    }
    const remaining = queue.slice(1);
    if (knewIt) {
      setKnown((k) => [...k, card]);
    } else {
      // Not again at once: after at least three other cards, or last when there are fewer.
      const earliest = Math.min(3, remaining.length);
      remaining.splice(earliest + Math.floor(Math.random() * (remaining.length - earliest + 1)), 0, card);
    }
    setRevealed(false);
    setQueue(remaining);
  }

  // Keyboard shortcuts: Space to reveal, 1 = still learning, 2 = got it
  useEffect(() => {
    function onKey(e) {
      if (status !== 'ready' || !queue.length || notAShortcut(e)) return;
      if (e.key === ' ') { e.preventDefault(); setRevealed(r => !r); }
      if (e.key === '1' && revealed) respond(false);
      if (e.key === '2' && revealed) respond(true);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (status !== 'ready') return <StudyStatus status={status} onRetry={retry} deckId={id} />;
  if (!queue.length && !done) {
    return (
      <Notice title="No cards yet" actions={[['Back to Deck', () => navigate(`/decks/${id}`)]]}>
        Add some cards to this deck to learn them.
      </Notice>
    );
  }

  if (done) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex flex-col items-center justify-center px-4">
        <div className="bg-white dark:bg-gray-800 rounded-3xl shadow-lg p-10 text-center max-w-sm w-full">
          <h2 className="text-2xl font-bold text-gray-800 dark:text-gray-100 mb-2">Session complete!</h2>
          <p className="text-gray-400 dark:text-gray-400 mb-2">
            You learned <strong className="text-emerald-600">{known.length}</strong> of <strong>{totalCards}</strong> cards.
          </p>
          <div className="flex gap-3 mt-6">
            <button onClick={() => navigate(`/decks/${id}`)} className="flex-1 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 text-sm">Back to Deck</button>
            <button
              onClick={() => {
                setQueue(shuffled ? shuffleArray(known) : originalOrder.filter((c) => known.some((k) => k.id === c.id)));
                setKnown([]);
                setRevealed(false);
              }}
              className="flex-1 py-2.5 rounded-xl bg-indigo-500 text-white hover:bg-indigo-600 text-sm font-medium"
            >Study Again</button>
          </div>
        </div>
      </div>
    );
  }

  const card = queue[0];
  const progress = totalCards - queue.length;

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex flex-col items-center py-10 px-4">
      <div className="w-full max-w-2xl">
        <div className="flex items-center justify-between mb-6">
          <button onClick={() => navigate(`/decks/${id}`)} className="text-sm text-indigo-500 hover:underline">← Back</button>
          <h2 className="font-semibold text-gray-700 dark:text-gray-200">{deckName} — Learn</h2>
          <div className="flex items-center gap-3">
            <span className="text-sm text-gray-400 dark:text-gray-500">{known.length}/{totalCards} known</span>
            <button
              onMouseDown={(e) => e.preventDefault()}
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
              onMouseDown={(e) => e.preventDefault()}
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
          <ProgressBar current={progress} total={totalCards} />
          <p className="text-center text-sm text-gray-400 dark:text-gray-500 mt-2">{queue.length} card{queue.length !== 1 ? 's' : ''} remaining</p>
        </div>

        <FlipCard
          key={card.id}
          word={reversed ? card.translation : card.word}
          translation={reversed ? card.word : card.translation}
          forceFlipped={revealed}
          onClick={(isFlipped) => setRevealed(isFlipped)}
        />

        {revealed ? (
          <div className="flex gap-4 mt-6 justify-center">
            <button
              onClick={() => respond(false)}
              disabled={busy}
              className="disabled:opacity-50 flex-1 max-w-48 py-3 rounded-2xl border-2 border-red-200 dark:border-red-800 text-red-500 dark:text-red-400 font-medium hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
            >
              <span className="text-xs block text-red-300 dark:text-red-600">press 1</span>
              Still learning
            </button>
            <button
              onClick={() => respond(true)}
              disabled={busy}
              className="disabled:opacity-50 flex-1 max-w-48 py-3 rounded-2xl border-2 border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400 font-semibold hover:bg-emerald-50 dark:hover:bg-emerald-900/20 transition-colors"
            >
              <span className="text-xs block text-emerald-300 dark:text-emerald-600">press 2</span>
              Got it
            </button>
          </div>
        ) : (
          <p className="text-center text-sm text-gray-400 dark:text-gray-500 mt-6">Click or press Space to reveal · 1 = still learning · 2 = got it</p>
        )}
        {failure && (
          <p role="alert" className="text-center text-sm text-red-500 mt-3">
            {failure.message}{' '}
            <button onClick={() => respond(failure.knewIt)} disabled={busy} className="underline">Retry</button>
          </p>
        )}
      </div>
    </div>
  );
}
