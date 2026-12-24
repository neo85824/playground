import { describeRepeat, parseStamp } from '@shared/js/time.js';
import { PRIORITY_WORDS } from '@shared/js/next.js';
import { langOf } from '@shared/js/text.js';
import { formatDate } from '../lib/formatDate';
import { dayAndTime, whenParts } from '../lib/when';

const MAX_TRIES = 10; // after these the scheduler leaves a reminder without a next try alone

/** Why the last delivery failed, how often it was tried, and when it is tried again. */
function Failure({ n, now }) {
  // Tries counted for an earlier time (an older version changed it) say nothing about this one.
  const tries = n.retry_for === n.next_fire_at ? n.attempts : 0;
  const next = (tries && n.retry_at) || n.next_fire_at;
  return (
    <div data-testid="failure" className="failure">
      <strong>{n.last_error}.</strong>{' '}
      <span>
        {tries > 0 && `Tries: ${tries}. `}
        {tries >= MAX_TRIES && !n.retry_at
          ? 'Not trying again: change the text or press Send now.'
          : `Next try: ${parseStamp(next) <= now ? 'within a minute' : formatDate(next)}.`}
      </span>
    </div>
  );
}

/** The title, when there is one, and the message; the message is always the paragraph. */
function Words({ n, id }) {
  return (
    <>
      {n.title && <span className="rem-title" lang={langOf(n.title)}>{n.title}</span>}
      <p id={id} className={n.title ? 'rem-message under' : 'rem-message'} lang={langOf(n.message)} title={n.message.length > 40 ? n.message : undefined}>{n.message}</p>
    </>
  );
}

function Details({ n, now }) {
  return (
    <span className="rem-details">
      <span>{describeRepeat(n.repeat_interval_min, n.next_fire_at)}</span>
      {PRIORITY_WORDS[n.priority] && <> · <span className="pri">{PRIORITY_WORDS[n.priority]}</span></>}
      {n.last_sent_at && <> · <span>Last sent {dayAndTime(n.last_sent_at, now)}</span></>}
    </span>
  );
}

function Actions({ busy, onSend, onEdit, onCancel }) {
  return (
    <div className="acts rem-acts">
      <button type="button" onClick={onSend} disabled={!!busy}>{busy === 'send' ? 'Sending…' : 'Send now'}</button>
      <button type="button" onClick={onEdit}>Edit</button>
      <button type="button" onClick={onCancel} disabled={!!busy}>{busy === 'cancel' ? 'Cancelling…' : 'Cancel'}</button>
    </div>
  );
}

/** A long text gets the whole width, with its time above it. */
const isLong = (text) => [...text].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 0x2e7f ? 2 : 1), 0) > 56;

/**
 * One row of the list. On a narrow screen its actions open with a tap; on a wide one, and for a reminder
 * that was not delivered, the row shows them.
 */
export function Row({ n, now, open, hidden, onToggle, ...actions }) {
  const { day, time, near } = whenParts(n.next_fire_at, now);
  const id = `reminder-${n.id}`;
  const classes = ['rem', open && 'open', n.last_error && 'failed', isLong(n.message) && 'long'].filter(Boolean).join(' ');
  return (
    <li className={classes} data-testid="reminder" hidden={hidden}>
      <div className="rem-head">
        <div className="rem-text">
          <Words n={n} id={id} />
          <Details n={n} now={now} />
        </div>
        <span className="rem-when num" data-testid="when">
          <span className={near ? 'sr' : 'rem-day'}>{day} </span>{time}
        </span>
        <button type="button" className="rem-toggle" aria-label="Show actions" aria-expanded={open} aria-describedby={id} onClick={onToggle} />
      </div>
      {n.last_error && <Failure n={n} now={now} />}
      <Actions {...actions} />
    </li>
  );
}

/** The large readout: the reminder that is sent next, with its actions. */
export function Next({ n, now, until, ...actions }) {
  const { day, time, near } = whenParts(n.next_fire_at, now);
  return (
    <div className="next" data-testid="reminder">
      <p className="lab">
        <span>Next, <b>{until}</b></span>
        {day !== 'Today' && !near && <span>{day}</span>}
        {day === 'Tomorrow' && <span>Tomorrow</span>}
      </p>
      <span className="big num" data-testid="when"><span className="sr">{day} </span>{time}</span>
      <div className="next-text">
        <Words n={n} id={`reminder-${n.id}`} />
      </div>
      <div className="meta"><Details n={n} now={now} /></div>
      <Actions {...actions} />
    </div>
  );
}
