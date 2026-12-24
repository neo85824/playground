import { useState, useEffect } from 'react';
import Side from '../Study/Side';

/** A card as large as the screen allows. A tap, Space or Enter shows the other side under the first. */
export default function FlipCard({ word, translation, forceFlipped = false, onClick, japanese }) {
  const [flipped, setFlipped] = useState(forceFlipped);

  useEffect(() => {
    setFlipped(forceFlipped);
  }, [forceFlipped, word]);

  function handleClick() {
    const next = !flipped;
    setFlipped(next);
    onClick?.(next);
  }

  return (
    <div
      className={flipped ? 'face flipped' : 'face'}
      onClick={handleClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if ((e.key !== ' ' && e.key !== 'Enter') || e.ctrlKey || e.altKey || e.metaKey) return;
        e.preventDefault(); // Space would scroll the page
        if (!e.repeat) handleClick();
      }}
      aria-label={flipped ? 'Back: ' + translation : 'Front: ' + word}
    >
      <Side text={word} japanese={japanese} />
      {flipped && (
        <span className="answer">
          <Side text={translation} japanese={japanese} />
        </span>
      )}
      <span className="hint">{flipped ? 'Tap to hide the answer' : 'Tap to see the answer'}</span>
    </div>
  );
}
