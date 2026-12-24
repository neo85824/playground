import { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { getDeck } from '../api';
import FlipCard from '../components/Card/FlipCard';
import StudyFrame, { Ticks } from '../components/Study/Frame';
import { hasKana } from '@shared/js/text.js';
import StudyStatus, { Notice } from '../components/Shared/StudyStatus';
import { useLoad } from '../lib/useLoad';
import { shuffleArray } from '../lib/shuffle';
import { loadSession, saveSession } from '../lib/sessionStorage';

export default function CardMode() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [cards, setCards] = useState([]);
  const [deckName, setDeckName] = useState('');
  const [index, setIndex] = useState(0);
  const [shuffled, setShuffled] = useState(false);
  const [reversed, setReversed] = useState(false);
  const [order, setOrder] = useState([]);

  const { status, retry } = useLoad(id, async () => {
    const data = await getDeck(id);
    return () => {
      setDeckName(data.name);
      setCards(data.cards);

      const session = loadSession('card', id);
      const validIds = new Set(data.cards.map((c) => c.id));
      const savedOrderIds = session?.orderIds;
      const canRestore = Array.isArray(savedOrderIds)
        && savedOrderIds.length === data.cards.length
        && savedOrderIds.every((cardId) => validIds.has(cardId));

      if (canRestore) {
        const idToIndex = new Map(data.cards.map((c, i) => [c.id, i]));
        setOrder(savedOrderIds.map((cardId) => idToIndex.get(cardId)));
        setIndex(Math.min(session.index ?? 0, savedOrderIds.length - 1));
        setShuffled(!!session.shuffled);
        setReversed(!!session.reversed);
      } else {
        setOrder(data.cards.map((_, i) => i));
        setIndex(0);
      }
    };
  });

  useEffect(() => {
    if (status !== 'ready' || !order.length) return;
    saveSession('card', id, {
      orderIds: order.map((i) => cards[i]?.id).filter((v) => v !== undefined),
      index,
      shuffled,
      reversed,
    });
  }, [status, order, index, shuffled, reversed, cards, id]);

  const handleKey = useCallback((e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return; // Alt+Left is the browser's Back
    if (e.key === 'ArrowRight') setIndex((i) => Math.min(i + 1, order.length - 1));
    if (e.key === 'ArrowLeft') setIndex((i) => Math.max(i - 1, 0));
  }, [order.length]);

  useEffect(() => {
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [handleKey]);

  function toggleShuffle() {
    if (shuffled) {
      setOrder(cards.map((_, i) => i));
    } else {
      setOrder(shuffleArray(cards.map((_, i) => i)));
    }
    setShuffled(!shuffled);
    setIndex(0);
  }

  if (status !== 'ready') return <StudyStatus status={status} onRetry={retry} deckId={id} />;

  const leave = () => navigate(`/decks/${id}`);

  if (!cards.length) {
    return (
      <Notice title="No cards yet" actions={[['Back to Deck', leave]]}>
        Add some cards to this deck to look through them.
      </Notice>
    );
  }

  const card = cards[order[index]];
  const japanese = hasKana(cards.map((c) => c.word));
  const states = order.map((_, i) => (i < index ? 'done' : i === index ? 'now' : ''));

  return (
    <StudyFrame
      onLeave={leave} title={deckName} japanese={japanese} count={`${index + 1}/${order.length}`}
      ticks={<Ticks states={states} label={`Card ${index + 1} of ${order.length}`} />}
      note={<span>Card {index + 1} of {order.length}</span>}
      tools={[
        { label: reversed ? 'B→A' : 'A→B', onClick: () => setReversed((r) => !r), pressed: reversed },
        { label: 'Shuffle', onClick: toggleShuffle, pressed: shuffled },
      ]}
      bar={(
        <>
          <button type="button" onClick={() => setIndex((i) => Math.max(i - 1, 0))} disabled={index === 0}>← Prev</button>
          <button type="button" onClick={() => setIndex((i) => Math.min(i + 1, order.length - 1))} disabled={index === order.length - 1}>Next →</button>
        </>
      )}
    >
      <FlipCard
        key={`${order[index]}-${index}`}
        japanese={japanese}
        word={reversed ? card.translation : card.word}
        translation={reversed ? card.word : card.translation}
      />
      <p className="last keys">Space turns the focused card. Arrow keys move.</p>
    </StudyFrame>
  );
}
