import { langOf } from '@shared/js/text.js';

const keepFocus = (e) => e.preventDefault(); // so that Space keeps turning the card after a tap on a tool

/**
 * One mark for each card of the round: 'done', 'again' (to be seen again), 'now' or '' (to come). A long
 * round is drawn as one filled line, since its marks would be too thin to see.
 */
export function Ticks({ states, label }) {
  const settled = states.filter((s) => s === 'done').length;
  if (states.length > 40) {
    return (
      <div className="ticks long" role="img" aria-label={label}>
        <i style={{ width: `${(100 * settled) / states.length}%` }} />
      </div>
    );
  }
  return (
    <div className="ticks" role="img" aria-label={label} style={{ gridTemplateColumns: `repeat(${states.length}, 1fr)` }}>
      {states.map((state, i) => <i key={i} className={state} />)}
    </div>
  );
}

/** The frame of every study screen: the way out, what is studied, how far along, the card, and the bar. */
export default function StudyFrame({ leave = 'Close', onLeave, title, japanese, count, ticks, note, tools, bar, children }) {
  return (
    <div className="app study">
      <header className="study-top">
        <button type="button" onClick={onLeave}>{leave}</button>
        <h1 lang={langOf(title, japanese)} title={title}>{title}</h1>
        <span className="num">{count}</span>
      </header>
      <main>
        {ticks}
        {note && <p className="study-note">{note}</p>}
        {children}
        {tools && (
          <div className="tools">
            {tools.map(({ label, onClick, disabled, pressed }) => (
              <button key={label} type="button" onMouseDown={keepFocus} onClick={onClick} disabled={disabled} aria-pressed={pressed}>{label}</button>
            ))}
          </div>
        )}
      </main>
      {bar && <div className="bar">{bar}</div>}
    </div>
  );
}
