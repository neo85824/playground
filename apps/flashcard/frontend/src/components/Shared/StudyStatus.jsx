import { useNavigate } from 'react-router-dom';

/** A card in the middle of the page with a sentence and what to do next. */
export function Notice({ title, children, actions }) {
  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex flex-col items-center justify-center px-4">
      <div className="bg-white dark:bg-gray-800 rounded-3xl shadow-lg p-10 text-center max-w-sm w-full">
        <h2 className="text-2xl font-bold text-gray-800 dark:text-gray-100 mb-2">{title}</h2>
        <p className="text-gray-400 dark:text-gray-500 text-sm mb-6">{children}</p>
        <div className="flex gap-3">
          {actions.map(([label, onClick], i) => (
            <button
              key={label}
              onClick={onClick}
              className={`flex-1 py-2.5 rounded-xl text-sm font-medium ${i === actions.length - 1
                ? 'bg-indigo-500 text-white hover:bg-indigo-600'
                : 'border border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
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
  return <div className="flex items-center justify-center h-screen text-gray-400">Loading…</div>;
}
