import { useCallback, useEffect, useState } from 'react';
import { langOf } from '@shared/js/text.js';
import { getHistory, reason } from '../api/client';
import { dayAndTime } from '../lib/when';

/** What was sent, newest first, fifty at a time. `stamp` changes when something new has been sent. */
export default function History({ stamp, busy, onSendAgain }) {
  const [items, setItems] = useState(null);
  const [next, setNext] = useState(null);
  const [error, setError] = useState('');
  const [more, setMore] = useState(false);

  const load = useCallback(async () => {
    try {
      const page = await getHistory();
      setItems(page.items);
      setNext(page.next);
      setError('');
    } catch (e) {
      setError(reason(e));
    }
  }, []);

  useEffect(() => { load(); }, [load, stamp]);

  async function older() {
    setMore(true);
    try {
      const page = await getHistory(next);
      setItems((shown) => [...shown, ...page.items]);
      setNext(page.next);
      setError('');
    } catch (e) {
      setError(reason(e));
    } finally {
      setMore(false);
    }
  }

  const alert = error && (
    <p className="line alert" role="alert">
      <span>Could not load the history. {error}</span>
      <button type="button" className="btn" onClick={items ? older : load}>Try again</button>
    </p>
  );
  if (!items) return alert || <p className="state">Loading history…</p>;
  if (!items.length) return <div className="state"><h2>Nothing sent yet</h2><p>Sent reminders are listed here.</p></div>;
  return (
    <>
      <ul className="history">
        {items.map((item) => (
          <li key={item.id} className="past">
            <div className="past-text">
              <span className="past-when num">{dayAndTime(item.sent_at)}</span>
              {item.title && <span className="rem-title" lang={langOf(item.title)}>{item.title}</span>}
              <p className="rem-message" lang={langOf(item.message)}>{item.message}</p>
              {item.ok ? <span className="rem-details">Sent</span> : <span className="alert">Not delivered: {item.error}</span>}
            </div>
            <button type="button" className="btn" disabled={busy === item.id} onClick={() => onSendAgain(item)}>
              {busy === item.id ? 'Sending…' : 'Send again'}
            </button>
          </li>
        ))}
      </ul>
      {alert}
      {next && !error && (
        <button type="button" className="btn wide" disabled={more} onClick={older}>{more ? 'Loading…' : 'Show older'}</button>
      )}
    </>
  );
}
