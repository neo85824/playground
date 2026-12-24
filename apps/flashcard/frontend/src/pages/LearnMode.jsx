import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { getDeck, saveLearnResult, reason } from '../api';
import FlipCard from '../components/Card/FlipCard';
import StudyFrame, { Ticks } from '../components/Study/Frame';
import { hasKana } from '@shared/js/text.js';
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

  const leave = () => navigate(`/decks/${id}`);
  const japanese = hasKana(originalOrder.map((c) => c.word));

  if (!queue.length && !done) {
    return (
      <Notice title="No cards yet" actions={[['Back to Deck', leave]]}>
        Add some cards to this deck to learn them.
      </Notice>
    );
  }

  if (done) {
    return (
      <StudyFrame
        onLeave={leave} title={deckName} japanese={japanese} count={`${known.length}/${totalCards} known`}
        ticks={<Ticks states={Array(known.length).fill('done')} label="All cards known" />}
        bar={(
          <>
            <button type="button" onClick={leave}>Back to Deck</button>
            <button
              type="button" className="go"
              onClick={() => {
                setQueue(shuffled ? shuffleArray(known) : originalOrder.filter((c) => known.some((k) => k.id === c.id)));
                setKnown([]);
                setRevealed(false);
              }}
            >Study again</button>
          </>
        )}
      >
        <div className="result">
          <h2>Session complete!</h2>
          <p className="big num">{known.length}<small>/ {totalCards}</small></p>
          <p>You learned <strong>{known.length}</strong> of <strong>{totalCards}</strong> cards.</p>
        </div>
      </StudyFrame>
    );
  }

  const card = queue[0];
  const progress = totalCards - queue.length;
  const states = [...Array(Math.max(progress, 0)).fill('done'), 'now', ...Array(queue.length - 1).fill('')];

  return (
    <StudyFrame
      onLeave={leave} title={deckName} japanese={japanese} count={`${known.length}/${totalCards} known`}
      ticks={<Ticks states={states} label={`${known.length} of ${totalCards} known`} />}
      note={<span>{queue.length} card{queue.length !== 1 ? 's' : ''} remaining</span>}
      tools={[
        { label: reversed ? 'B→A' : 'A→B', onClick: () => setReversed((r) => !r), pressed: reversed },
        { label: 'Shuffle', onClick: toggleShuffle, pressed: shuffled },
      ]}
      bar={revealed ? (
        <div className="grades">
          <button type="button" className="again" onClick={() => respond(false)} disabled={busy}>
            <span>Still learning</span>
            <span className="key">Key 1</span>
          </button>
          <button type="button" onClick={() => respond(true)} disabled={busy}>
            <span>Got it</span>
            <span className="key">Key 2</span>
          </button>
        </div>
      ) : (
        <p className="bar-hint">Tap the card to see the answer<span className="keys">, or press Space</span></p>
      )}
    >
      <FlipCard
        key={card.id}
        japanese={japanese}
        word={reversed ? card.translation : card.word}
        translation={reversed ? card.word : card.translation}
        forceFlipped={revealed}
        onClick={(isFlipped) => setRevealed(isFlipped)}
      />
      {failure && (
        <p role="alert" className="study-message alert">
          {failure.message}
          <button type="button" className="btn" onClick={() => respond(failure.knewIt)} disabled={busy}>Retry</button>
        </p>
      )}
    </StudyFrame>
  );
}
