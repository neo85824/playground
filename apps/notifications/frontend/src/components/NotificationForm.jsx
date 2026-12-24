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

/** What the form shows when it opens. */
const fieldsOf = (initial) => ({
  title: initial?.title || '',
  message: initial?.message || '',
  // In Taipei time, whatever the device is set to. A new reminder starts a minute from now. An existing one shows
  // when it is sent next, which for a repeating one is no longer the time it started.
  when: toInputValue(initial ? initial.next_fire_at : new Date(Date.now() + 60000)),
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

export default function NotificationForm({ initial, onSubmit, onClose }) {
  const [start] = useState(() => fieldsOf(initial));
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
    if (!initial || scheduledAt !== start.when) {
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

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
          <h2 className="text-lg font-semibold text-gray-900">
            {initial ? 'Edit Notification' : 'New Notification'}
          </h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">&times;</button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="px-6 py-5 space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Title <span className="text-gray-400 font-normal">(optional)</span></label>
            <input
              type="text"
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="e.g. Meeting reminder"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Message <span className="text-red-500">*</span></label>
            <textarea
              value={message}
              onChange={e => setMessage(e.target.value)}
              placeholder="What should the notification say?"
              rows={3}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Date & Time <span className="text-gray-400 font-normal">(Taipei time)</span></label>
            <input
              type="datetime-local"
              value={scheduledAt}
              onChange={e => setScheduledAt(e.target.value)}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            {note && <p data-testid="past-note" role="status" className="mt-1.5 text-xs text-orange-600">{note.text}</p>}
          </div>

          <div>
            <div className="flex items-center gap-2 mb-2">
              <button
                type="button"
                onClick={() => setRepeat(v => !v)}
                className={`relative shrink-0 w-10 h-5 rounded-full overflow-hidden transition-colors ${repeat ? 'bg-blue-500' : 'bg-gray-200'}`}
              >
                <span className={`absolute left-0 top-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${repeat ? 'translate-x-5' : 'translate-x-0.5'}`} />
              </button>
              <span className="text-sm font-medium text-gray-700">Repeat</span>
            </div>
            {repeat && (
              <div className="space-y-2">
                <div className="flex gap-2 flex-wrap">
                  {REPEAT_PRESETS.map(p => (
                    <button
                      key={p.value}
                      type="button"
                      onClick={() => setRepeatMin(p.value)}
                      className={`px-3 py-1 rounded-lg text-xs font-medium border transition-colors ${repeatMin === p.value ? 'bg-blue-500 text-white border-blue-500' : 'bg-white text-gray-600 border-gray-200 hover:border-blue-300'}`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    value={repeatMin}
                    onChange={e => setRepeatMin(Number(e.target.value))}
                    className="w-20 border border-gray-200 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <span className="text-sm text-gray-500">minutes</span>
                </div>
              </div>
            )}
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Priority</label>
            <div className="flex gap-2">
              {PRIORITY_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setPriority(opt.value)}
                  className={`flex-1 py-2 rounded-lg text-xs font-medium border transition-colors ${
                    priority === opt.value
                      ? opt.value === 2 ? 'bg-red-500 text-white border-red-500'
                        : opt.value === 1 ? 'bg-orange-400 text-white border-orange-400'
                        : 'bg-blue-500 text-white border-blue-500'
                      : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {error && <p className="text-sm text-red-500">{error}</p>}

          <div className="flex gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-2 rounded-lg border border-gray-200 text-sm font-medium text-gray-600 hover:bg-gray-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="flex-1 py-2 rounded-lg bg-blue-500 text-white text-sm font-medium hover:bg-blue-600 disabled:opacity-50"
            >
              {loading ? 'Saving...' : initial ? 'Save Changes' : 'Create'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
