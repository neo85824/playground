import { useEffect, useState } from 'react';
import { formatClock } from '@shared/js/time.js';

/** The tabs at the top of every page, the Taipei clock and the switch between dark and light. */
export default function TopNav() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 5000);
    return () => clearInterval(timer);
  }, []);
  return (
    <nav className="top" aria-label="Main">
      <a href="/">Home</a>
      <a href="/notifications/" aria-current="page">Reminders</a>
      <a href="/flashcard/">Cards</a>
      <span className="clock num">{formatClock(now)}</span>
      <button type="button" className="theme" title="Toggle dark mode" aria-label="Switch between dark and light" onClick={() => window.playgroundTheme.toggle()}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M12 4a8 8 0 0 1 0 16z" /></svg>
      </button>
    </nav>
  );
}
