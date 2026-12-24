import { useEffect, useRef, useState } from 'react';
import { describeRepeat, fromInputValue, quickTimes, relative, formatTime, toInputValue } from '@shared/js/time.js';
import { parseQuickAdd } from '@shared/js/quick-add.js';
import { langOf } from '@shared/js/text.js';
import { reason } from '../api/client';
import { formatDate } from '../lib/formatDate';
import { dayAndTime, shortDay, whenParts } from '../lib/when';
import Strip from './Strip';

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

const wholeMinutes = (value) => Number.isInteger(value) && value >= 1;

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
  const step = wholeMinutes(repeatMin) ? repeatMin * 60000 : 0;
  if (!step) return { text: 'That time has passed: it will be sent at once.' };
  const next = new Date(chosen.getTime() + (Math.floor((now - chosen.getTime()) / step) + 1) * step);
  if (isNew) return { text: `That time has passed: it will be sent at once, and next on ${formatDate(next)}.` };
  return { text: `That time has passed. The next turn is ${formatDate(next)}.`, saveAs: next };
}

/** The line as typed, with a mark under the words that were read as time. Lies behind the input. */
function Marks({ text, matched, scroll }) {
  const parts = [];
  let from = 0;
  for (const span of matched) {
    parts.push(text.slice(from, span.start), <u key={span.start}>{text.slice(span.start, span.end)}</u>);
    from = span.end;
  }
  parts.push(text.slice(from));
  return <div className="marks" aria-hidden="true" lang={langOf(text)}><div style={{ marginLeft: -scroll }}>{parts}</div></div>;
}

/** One line of the summary; a tap opens the exact field under it. Edited reminders show all fields at once. */
function Field({ name, label, value, rows, open, onToggle, children }) {
  return (
    <div className="param-group">
      {rows && (
        <button type="button" className="param" data-testid={`row-${name}`} aria-expanded={open} onClick={onToggle}>
          <span className="param-name">{label}</span>
          <span className="param-value" lang={langOf(value)}>{value}</span>
          <span className="param-mark" aria-hidden="true" />
        </button>
      )}
      <div className="param-field" hidden={rows && !open}>{children}</div>
    </div>
  );
}

export default function NotificationForm({ initial, newTime = false, text = '', onSubmit, onClose }) {
  const [start] = useState(() => fieldsOf(initial, newTime));
  const isNew = !initial;
  const [line, setLine] = useState(text);
  const [scroll, setScroll] = useState(0);
  const [title, setTitle] = useState(start.title);
  // For a new reminder these stay empty while the typed line decides them.
  const [ownMessage, setMessage] = useState(isNew ? null : start.message);
  const [ownWhen, setWhen] = useState(isNew ? null : start.when);
  const [ownRepeat, setRepeat] = useState(isNew ? null : start.repeat);
  const [ownRepeatMin, setRepeatMin] = useState(isNew ? null : start.repeatMin);
  const [priority, setPriority] = useState(start.priority);
  const [open, setOpen] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const quickField = useRef(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => { quickField.current?.focus(); }, []);
  useEffect(() => {
    const close = (event) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [onClose]);

  const read = (at) => (isNew && line.trim() ? parseQuickAdd(line, new Date(at)) : null);
  const parsed = read(now);
  const message = ownMessage ?? parsed?.message ?? '';
  const scheduledAt = ownWhen ?? (parsed?.at ? toInputValue(parsed.at) : start.when);
  const repeat = ownRepeat ?? !!parsed?.repeatMinutes;
  const repeatMin = ownRepeatMin ?? parsed?.repeatMinutes ?? start.repeatMin;

  // Where the time of a new reminder comes from: picked here, read from the line, or not given at all.
  const chosen = ownWhen !== null && (!isNew || ownWhen !== '');
  const fromLine = !chosen && parsed?.at ? parsed.at : null;
  const unusable = !chosen && !fromLine ? parsed?.assumed ?? null : null;
  const sendsNow = isNew && !chosen && !fromLine && !unusable;

  // Only for a time that was chosen here: one nobody touched is not sent with an edit, and for a new reminder
  // it means "now" however long the message took to type.
  const passedAt = (at) => (!chosen || (!isNew && scheduledAt === start.when) ? null
    : passed(fromInputValue(scheduledAt), at, { repeatMin: repeat ? repeatMin : null, isNew }));
  const note = passedAt(now);

  // An edit sends only what was changed here: a field nobody touched keeps its stored value to the letter, such as
  // the seconds of a time that the date field does not show.
  async function handleSubmit(e) {
    e.preventDefault();
    const data = {};
    const at = Date.now();
    if (isNew || title !== start.title) data.title = title.trim() || null;
    if (isNew || message !== start.message) {
      if (!message.trim()) return setError('Message is required');
      data.message = message.trim();
    }
    if (isNew && !chosen) {
      const latest = read(at);
      if (!latest?.at && latest?.assumed) return setError(`${latest.assumed}. Choose a time.`);
      data.scheduled_at = (latest?.at ?? new Date(at)).toISOString();
    } else if (isNew || newTime || scheduledAt !== start.when) {
      const date = fromInputValue(scheduledAt);
      if (!date) return setError('Choose a date and time');
      const late = passedAt(at);
      // The moment may have passed only just now: say so first, and save on the next press.
      if (late && late.text !== note?.text) return setNow(at);
      data.scheduled_at = (late?.saveAs ?? date).toISOString();
    }
    if (isNew || repeat !== start.repeat || (repeat && repeatMin !== start.repeatMin)) {
      if (repeat && !wholeMinutes(repeatMin)) {
        return setError('Repeat must be a whole number of minutes, at least 1');
      }
      data.repeat_interval_min = repeat ? repeatMin : null;
    }
    if (isNew || priority !== start.priority) data.priority = priority;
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

  const choice = (selected, label, choose) => (
    <button key={label} type="button" className="btn" aria-pressed={selected} onClick={choose}>{label}</button>
  );
  const field = (name) => ({ name, rows: isNew, open: !!open[name], onToggle: () => setOpen({ ...open, [name]: !open[name] }) });

  // What is shown large: the moment it will be sent.
  const sendAt = chosen ? fromInputValue(scheduledAt) : fromLine;
  const shown = sendAt && whenParts(sendAt, new Date(now));
  const repeatText = repeat && wholeMinutes(repeatMin) ? describeRepeat(repeatMin, sendAt) : 'Once';
  const rows = quickTimes(new Date(now));

  return (
    <div className="editor scrim">
      <div className="sheet" role="dialog" aria-modal="true" aria-label={isNew ? 'New reminder' : 'Edit reminder'}>
        <div className="sheet-head">
          <h2>{isNew ? 'New reminder' : 'Edit reminder'}</h2>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <div className="fields">
            {newTime && <p className="warn">Its time has passed. Choose a new one to bring it back.</p>}
            {isNew && (
              <>
                <div>
                  <label className="label" htmlFor="quick">What and when</label>
                  <div className="quick focusbox">
                    <Marks text={line} matched={parsed?.matched ?? []} scroll={scroll} />
                    <input
                      id="quick" ref={quickField} type="text" autoComplete="off" enterKeyHint="done" value={line} lang={langOf(line)}
                      placeholder="drink water tomorrow 9am"
                      onChange={(e) => { setLine(e.target.value); setScroll(e.target.scrollLeft); setError(''); }}
                      onSelect={(e) => setScroll(e.target.scrollLeft)}
                      onScroll={(e) => setScroll(e.target.scrollLeft)}
                    />
                  </div>
                </div>

                <div className="understood" aria-live="polite">
                  {sendAt || sendsNow ? (
                    <>
                      <p className="lab">{repeat ? 'First sent' : 'Sent'}</p>
                      <p className="big num">{sendAt ? shown.time : 'Now'}</p>
                      {sendAt && (
                        <>
                          <p className="of">
                            {shown.near ? `${shown.day}, ${shortDay(sendAt, new Date(now))}` : shown.day}
                            {repeat && wholeMinutes(repeatMin) ? `, then ${describeRepeat(repeatMin, sendAt).replace(/ at \d\d:\d\d$/, '').replace(/^E/, 'e')}` : ''}
                          </p>
                          <p className="meta">{relative(sendAt, new Date(now)).replace(/^./, (c) => c.toUpperCase())}</p>
                          <Strip reminders={[{ next_fire_at: sendAt, repeat_interval_min: repeat ? repeatMin : null }]} now={new Date(now)} />
                        </>
                      )}
                      {sendsNow && <p className="meta">{line.trim() ? 'No time in what you typed, so it goes as soon as you save.' : 'Type a time too, or it goes as soon as you save.'}</p>}
                    </>
                  ) : <p className="warn">{unusable}. Choose a time.</p>}
                  {fromLine && parsed.assumed && <p className="warn">{parsed.assumed}</p>}
                </div>
              </>
            )}

            {note && <p data-testid="past-note" role="status" className="warn">{note.text}</p>}

            <div className="params">
              <Field {...field('message')} label="Message" value={message || 'None yet'}>
                <label>
                  <span className={isNew ? 'sr' : 'label'}>Message</span>
                  <textarea className="input" value={message} lang={langOf(message)} onChange={e => setMessage(e.target.value)}
                    placeholder="What should the notification say?" rows={3} />
                </label>
              </Field>

              <Field {...field('when')} label="When" value={sendAt ? dayAndTime(sendAt, new Date(now)).replace(/^t/, 'T') : sendsNow ? 'Now' : 'Not set'}>
                <label>
                  <span className={isNew ? 'sr' : 'label'}>When (Taipei time)</span>
                  <input type="datetime-local" className="input" value={scheduledAt} onChange={e => setWhen(e.target.value)} />
                </label>
              </Field>

              <Field {...field('repeat')} label="Repeat" value={repeatText}>
                <button type="button" role="switch" aria-checked={repeat} className="switch" onClick={() => setRepeat(!repeat)}>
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
              </Field>

              <Field {...field('priority')} label="Priority" value={PRIORITY_OPTIONS.find((o) => o.value === priority)?.label ?? String(priority)}>
                {!isNew && <span className="label">Priority</span>}
                <div className="btns even">
                  {PRIORITY_OPTIONS.map(opt => choice(priority === opt.value, opt.label, () => setPriority(opt.value)))}
                </div>
              </Field>

              <Field {...field('title')} label="Title" value={title || 'None'}>
                <label>
                  <span className={isNew ? 'sr' : 'label'}>Title (optional)</span>
                  <input type="text" className="input" value={title} lang={langOf(title)} onChange={e => setTitle(e.target.value)} placeholder="e.g. Meeting reminder" />
                </label>
              </Field>
            </div>

            <div>
              <span className="label">Or pick a time</span>
              <div className="times">
                {rows.map((time) => (
                  <button key={time.id} type="button" onClick={() => { setWhen(toInputValue(time.at)); setError(''); }}>
                    <span className="num">{formatTime(time.at)}</span>
                    <span>{time.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {error && <p className="alert" role="alert">{error}</p>}
          </div>

          <div className="bar">
            <button type="button" onClick={onClose}>Close</button>
            <button type="submit" className="go" disabled={loading}>
              {loading ? 'Saving…' : !isNew ? 'Save changes' : sendsNow ? 'Save and send now' : 'Save reminder'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
