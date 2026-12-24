import { useEffect, useState } from 'react';
import { fromInputValue, toInputValue } from '@shared/js/time.js';
import { reason } from '../api/client';
import { formatDate } from '../lib/formatDate';

const PRIORITY_OPTIONS = [
  { value: 0, label: 'Normal' },
  { value: 1, label: 'High' },
  { value: 2, label: 'Emergency' },
];

const REPEAT_PRESETS = [
  { label: '15m', value: 15 },
  { label: '30m', value: 30 },
  { label: '1h', value: 60 },
  { label: '2h', value: 120 },
  { label: 'Daily', value: 1440 },
];

/** What the form shows when it opens. With `newTime` the old time has gone by and a later one is offered. */
const fieldsOf = (initial, newTime) => ({
  title: initial?.title || '',
  message: initial?.message || '',
  // In Taipei time, whatever the device is set to. A new reminder starts a minute from now. An existing one shows
  // when it is sent next, which for a repeating one is no longer the time it started.
  when: toInputValue(initial && !newTime ? initial.next_fire_at : new Date(Date.now() + (newTime ? 3600000 : 60000))),
  repeat: !!initial?.repeat_interval_min,
  repeatMin: initial?.repeat_interval_min || 60,
  priority: initial?.priority ?? 0,
});

/**
 * What saving a time that has passed will do, or null for a time still to come. A new reminder goes out at once.
 * A repeating one that is being changed waits for its next turn, so `saveAs` is that turn.
 */
function passed(chosen, now, { repeatMin, isNew }) {
  if (!chosen || chosen.getTime() > now) return null;
  const step = Number.isInteger(repeatMin) && repeatMin >= 1 ? repeatMin * 60000 : 0;
  if (!step) return { text: 'That time has passed: it will be sent at once.' };
  const next = new Date(chosen.getTime() + (Math.floor((now - chosen.getTime()) / step) + 1) * step);
  if (isNew) return { text: `That time has passed: it will be sent at once, and next on ${formatDate(next)}.` };
  return { text: `That time has passed. The next turn is ${formatDate(next)}.`, saveAs: next };
}

export default function NotificationForm({ initial, newTime = false, onSubmit, onClose }) {
  const [start] = useState(() => fieldsOf(initial, newTime));
  const [title, setTitle] = useState(start.title);
  const [message, setMessage] = useState(start.message);
  const [scheduledAt, setScheduledAt] = useState(start.when);
  const [repeat, setRepeat] = useState(start.repeat);
  const [repeatMin, setRepeatMin] = useState(start.repeatMin);
  const [priority, setPriority] = useState(start.priority);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);

  // Only for a time that was chosen here: one nobody touched is not sent with an edit, and for a new reminder
  // it means "now" however long the message took to type.
  const passedAt = (at) => (scheduledAt === start.when ? null
    : passed(fromInputValue(scheduledAt), at, { repeatMin: repeat ? repeatMin : null, isNew: !initial }));
  const note = passedAt(now);

  // An edit sends only what was changed here: a field nobody touched keeps its stored value to the letter, such as
  // the seconds of a time that the date field does not show.
  async function handleSubmit(e) {
    e.preventDefault();
    const data = {};
    if (!initial || title !== start.title) data.title = title.trim() || null;
    if (!initial || message !== start.message) {
      if (!message.trim()) return setError('Message is required');
      data.message = message.trim();
    }
    if (!initial || newTime || scheduledAt !== start.when) {
      const date = fromInputValue(scheduledAt);
      if (!date) return setError('Choose a date and time');
      const late = passedAt(Date.now());
      // The moment may have passed only just now: say so first, and save on the next press.
      if (late && late.text !== note?.text) return setNow(Date.now());
      data.scheduled_at = (late?.saveAs ?? date).toISOString();
    }
    if (!initial || repeat !== start.repeat || (repeat && repeatMin !== start.repeatMin)) {
      if (repeat && !(Number.isInteger(repeatMin) && repeatMin >= 1)) {
        return setError('Repeat must be a whole number of minutes, at least 1');
      }
      data.repeat_interval_min = repeat ? repeatMin : null;
    }
    if (!initial || priority !== start.priority) data.priority = priority;
    if (!Object.keys(data).length) return onClose();

    setError('');
    setLoading(true);
    try {
      await onSubmit(data);
      onClose();
    } catch (err) {
      setError(reason(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const close = (event) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [onClose]);

  const choice = (chosen, label, choose) => (
    <button key={label} type="button" className="btn" aria-pressed={chosen} onClick={choose}>{label}</button>
  );

  return (
    <div className="editor scrim">
      <div className="sheet" role="dialog" aria-modal="true" aria-label={initial ? 'Edit reminder' : 'New reminder'}>
        <div className="sheet-head">
          <h2>{initial ? 'Edit reminder' : 'New reminder'}</h2>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <div className="fields">
            {newTime && <p className="warn">Its time has passed. Choose a new one to bring it back.</p>}
            <label>
              <span className="label">Message</span>
              <textarea className="input" value={message} onChange={e => setMessage(e.target.value)}
                placeholder="What should the notification say?" rows={3} />
            </label>

            <div>
              <label>
                <span className="label">When (Taipei time)</span>
                <input type="datetime-local" className="input" value={scheduledAt} onChange={e => setScheduledAt(e.target.value)} />
              </label>
              {note && <p data-testid="past-note" role="status" className="warn">{note.text}</p>}
            </div>

            <div>
              <button type="button" role="switch" aria-checked={repeat} className="switch" onClick={() => setRepeat(v => !v)}>
                <i className="track" data-testid="repeat-track"><span /></i>
                Repeat
              </button>
              {repeat && (
                <>
                  <div className="btns">
                    {REPEAT_PRESETS.map(p => choice(repeatMin === p.value, p.label, () => setRepeatMin(p.value)))}
                  </div>
                  <label className="every">
                    Every
                    <input type="number" min={1} className="input" value={repeatMin} onChange={e => setRepeatMin(Number(e.target.value))} />
                    minutes
                  </label>
                </>
              )}
            </div>

            <div>
              <span className="label">Priority</span>
              <div className="btns even">
                {PRIORITY_OPTIONS.map(opt => choice(priority === opt.value, opt.label, () => setPriority(opt.value)))}
              </div>
            </div>

            <label>
              <span className="label">Title (optional)</span>
              <input type="text" className="input" value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Meeting reminder" />
            </label>

            {error && <p className="alert" role="alert">{error}</p>}
          </div>

          <div className="bar">
            <button type="button" onClick={onClose}>Close</button>
            <button type="submit" className="go" disabled={loading}>
              {loading ? 'Saving…' : initial ? 'Save changes' : 'Save reminder'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
