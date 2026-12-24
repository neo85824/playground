import { useCallback, useEffect, useState } from 'react';
import { formatDay } from '@shared/js/time.js';
import { dayHeights, studyCount } from '@shared/js/next.js';
import { getSummary, reason } from '../../api';

/** What "Study now" holds: GET /api/study/summary, loading and failing on its own. `stamp` asks again. */
export function useSummary(stamp) {
  const [state, setState] = useState({ summary: null, error: '' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    getSummary().then(
      (summary) => { if (current) setState({ summary, error: '' }); },
      (e) => { if (current) setState((old) => ({ ...old, error: reason(e) })); },
    );
    return () => { current = false; };
  }, [stamp, attempt]);
  return { ...state, retry: useCallback(() => { setState((old) => ({ ...old, error: '' })); setAttempt((n) => n + 1); }, []) };
}

export const roundSize = (summary) => (summary ? studyCount(summary) : 0);

const cards = (n) => (n === 1 ? 'card' : 'cards');

/** The large figure: how many cards the next round has, the streak and the last fourteen days. */
export default function Today({ summary, error, retry }) {
  if (!summary) {
    return error ? (
      <div className="state" role="status">
        <p>Could not load what to study. {error}</p>
        <div className="btns"><button type="button" className="btn" onClick={retry}>Try again</button></div>
      </div>
    ) : <p className="state">Loading what to study…</p>;
  }
  const size = studyCount(summary);
  const reviews = Math.min(summary.due, size);
  const fresh = size - reviews;
  const streak = summary.streak_days;
  return (
    <section className="study-now" aria-label="To study">
      <p className="lab">
        <span>To study now</span>
        {streak > 0 && <span><b>{streak} {streak === 1 ? 'day' : 'days'}</b> in a row</span>}
      </p>
      <p className="big num">{size}<small>{cards(size)}</small></p>
      <p className="meta">
        {size > 0 ? <><span className="hi">{reviews}</span> due and <span className="hi">{fresh}</span> new</> : 'Nothing due.'}
        {(summary.due > reviews || summary.new > fresh) && <>, of {summary.due} due and {summary.new} new</>}
        {size === 0 && summary.next_due_date && <> Next ones on {formatDay(`${summary.next_due_date}T00:00:00+08:00`)}.</>}
      </p>
      <div className="days" role="img" aria-label={`Cards graded on each of the last ${summary.days.length} days`}>
        {dayHeights(summary.days).map((height, i) => {
          const today = i === summary.days.length - 1;
          const day = summary.days[i];
          return <i key={day.date} className={today ? (day.count ? 'today some' : 'today') : undefined} style={{ height: `${height}%` }} />;
        })}
      </div>
      <p className="daycap" aria-hidden="true"><span>Last 14 days</span><span>Today</span></p>
    </section>
  );
}
