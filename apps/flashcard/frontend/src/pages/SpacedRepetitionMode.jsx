import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { getDeck, getDueCards, getQueue, reviewCard, undoReview, reason } from '../api';
import { hasKana, langOf } from '@shared/js/text.js';
import StudyFrame, { Ticks } from '../components/Study/Frame';
import FlipCard from '../components/Card/FlipCard';
import StudyStatus, { Notice } from '../components/Shared/StudyStatus';
import { useLoad } from '../lib/useLoad';
import { notAShortcut } from '../lib/keys';
import { shuffleArray } from '../lib/shuffle';
import { loadSession, saveSession } from '../lib/sessionStorage';

const GRADES = [
  { quality: 1, label: 'Again' },
  { quality: 3, label: 'Hard' },
  { quality: 4, label: 'Good' },
  { quality: 5, label: 'Easy' },
];
const days = (n) => `${n} day${n === 1 ? '' : 's'}`;
/** The address of the round over all decks has no deck id. */
const EVERY = 'all';
const whole = { limit: 1000, new_limit: 1000 };

/**
 * What a round starts from: the name over it, the cards a saved session may refer to, and those that are
 * due. Over all decks that is today's queue, or everything due when a session is taken up again, plus the
 * decks of the cards graded in it, which are no longer due but can still be undone or come round again.
 */
async function load(id) {
  if (id !== EVERY) {
    const [deck, due] = await Promise.all([getDeck(id), getDueCards(id)]);
    return { name: deck.name, cards: deck.cards, due };
  }
  const session = loadSession('spaced-repetition', id);
  const resuming = Boolean(session && !session.done && session.queueIds?.length);
  const { cards: due } = await getQueue(resuming ? whole : undefined);
  const cards = [...due];
  if (resuming && Array.isArray(session.reviewed)) {
    const deckIds = new Set(session.reviewed.map((r) => r?.deck_id).filter(Boolean));
    const decks = await Promise.all([...deckIds].map((deckId) => getDeck(deckId).catch((e) => {
      if (e.response?.status === 404) return null; // deleted since: its cards are gone
      throw e;
    })));
    const have = new Set(due.map((c) => c.id));
    for (const deck of decks) for (const card of deck?.cards ?? []) if (!have.has(card.id)) cards.push({ ...card, deck_name: deck.name });
  }
  return { name: 'All decks', cards, due };
}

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
  const id = useParams().id ?? EVERY;
  const leave = () => navigate(id === EVERY ? '/' : `/decks/${id}`);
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
    const { name, cards, due } = await load(id);
    return () => {
      setDeckName(name);
      allCardsRef.current = cards;
      const session = resume(loadSession('spaced-repetition', id), cards, due);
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
        ...(id === EVERY && { deck_id: r.deck_id }),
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
  const deckIsGone = () => (id === EVERY ? Promise.resolve(false) : getDeck(id).then(() => false, (e) => e.response?.status === 404));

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
      setQueue((q) => (quality < 3 ? [...q.slice(1), { ...graded, deck_name: card.deck_name }] : q.slice(1)));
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
      const deck_name = allCardsRef.current.find((c) => c.id === last.id)?.deck_name;
      return { queue: [{ ...restored, deck_name }, ...others], reviewed: history };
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

  if (status !== 'ready') return <StudyStatus status={status} onRetry={retry} deckId={id === EVERY ? undefined : id} />;

  const back = id === EVERY ? 'Back to Decks' : 'Back to Deck';
  const messages = (
    <>
      {notice && <p role="status" className="study-message warn">{notice}</p>}
      {failure && (
        <p role="alert" className="study-message alert">
          {failure.message}
          <button type="button" className="btn" onClick={failure.again} disabled={busy}>Retry</button>
        </p>
      )}
    </>
  );

  if (!queue.length && !done) {
    return (
      <Notice title="All caught up!" actions={[[back, leave]]}>
        No cards due for review today. Come back tomorrow!
        {notice && <span className="warn block">{notice}</span>}
      </Notice>
    );
  }

  if (done) {
    const passed = reviewed.filter(r => r.quality >= 3).length;
    return (
      <StudyFrame
        onLeave={leave} title={deckName} count={`${total}/${total} done`}
        ticks={<Ticks states={Array(total).fill('done')} label={`${total} of ${total} graded`} />}
        bar={(
          <>
            <button type="button" onClick={leave}>{back}</button>
            <button type="button" className="go" onClick={goBack} disabled={busy}>Undo last</button>
          </>
        )}
      >
        <div className="result">
          <h2>Session done!</h2>
          <p className="big num">{passed}<small>/ {total}</small></p>
          <p>cards passed. Each comes back on the day your grade set.</p>
          {messages}
        </div>
      </StudyFrame>
    );
  }

  const card = queue[0];
  const progress = total - queue.length;
  const japanese = hasKana(allCardsRef.current.filter((c) => c.deck_id === card.deck_id).map((c) => c.word));
  const graded = new Set(reviewed.map((r) => r.id));
  const waiting = new Set(queue.map((c) => c.id));
  const rest = queue.slice(1);
  const states = [
    ...[...graded].filter((cardId) => !waiting.has(cardId)).map(() => 'done'),
    ...rest.filter((c) => graded.has(c.id)).map(() => 'again'),
    'now',
    ...rest.filter((c) => !graded.has(c.id)).map(() => ''),
  ];

  return (
    <StudyFrame
      onLeave={leave} title={deckName} japanese={japanese} count={`${progress}/${total} done`}
      ticks={<Ticks states={states} label={`${progress} of ${total} done`} />}
      note={<><span>{queue.length} remaining</span>{card.deck_name && <span lang={langOf(card.deck_name, japanese)}>{card.deck_name}</span>}</>}
      tools={[
        { label: 'Undo', onClick: goBack, disabled: busy || reviewed.length === 0 },
        { label: 'Restart', onClick: restartSession, disabled: busy || reviewed.length === 0 },
        { label: reversed ? 'B→A' : 'A→B', onClick: () => setReversed((r) => !r), pressed: reversed },
        { label: 'Shuffle', onClick: toggleShuffle, pressed: shuffled },
      ]}
      bar={revealed ? (
        <div className="grades">
          {GRADES.map(({ quality, label }, i) => {
            const next = card.next_intervals?.[quality];
            return (
              <button
                key={quality} type="button" className={quality < 3 ? 'again' : undefined}
                onClick={() => grade(quality)} disabled={busy}
                aria-label={next === undefined ? `${i + 1} ${label}` : `${i + 1} ${label}, next in ${days(next)}`}
              >
                {next !== undefined && <b className="num">{next}<small>d</small></b>}
                <span>{label}</span>
                <span className="key">Key {i + 1}</span>
              </button>
            );
          })}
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
      <p className="last">{card.interval_days > 0 ? `Last interval ${days(card.interval_days)}` : 'New card'}</p>
      {messages}
    </StudyFrame>
  );
}
