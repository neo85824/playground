import { useNavigate } from 'react-router-dom';
import TopNav from './TopNav';

/** A sentence in place of the page, and what to do next. */
export function Notice({ title, children, actions }) {
  return (
    <div className="app">
      <TopNav />
      <main className="state">
        <h2>{title}</h2>
        <p>{children}</p>
        <div className="btns">
          {actions.map(([label, onClick], i) => (
            <button key={label} type="button" className={i === actions.length - 1 ? 'btn go' : 'btn'} onClick={onClick}>{label}</button>
          ))}
        </div>
      </main>
    </div>
  );
}

/** What a page of one deck shows until it has the deck: see useLoad(). Without deckId it goes back to the list. */
export default function StudyStatus({ status, onRetry, deckId }) {
  const navigate = useNavigate();
  if (status === 'missing') {
    return <Notice title="Deck not found" actions={[['Back to Decks', () => navigate('/')]]}>This deck no longer exists.</Notice>;
  }
  if (status === 'failed') {
    return (
      <Notice title="Could not load" actions={[[deckId ? 'Back to Deck' : 'Back to Decks', () => navigate(deckId ? `/decks/${deckId}` : '/')], ['Retry', onRetry]]}>
        The deck could not be loaded. Check the connection and try again.
      </Notice>
    );
  }
  return <p className="state">Loading…</p>;
}
