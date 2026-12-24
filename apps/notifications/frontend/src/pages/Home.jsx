import { useState, useEffect, useCallback } from 'react';
import {
  getNotifications,
  createNotification,
  updateNotification,
  cancelNotification,
  fireNotification,
  reason,
} from '../api/client';
import { TIME_ZONE, describeRepeat, deviceIsElsewhere, parseStamp } from '@shared/js/time.js';
import NotificationForm from '../components/NotificationForm';

const STATUS_BADGE = {
  pending: 'bg-yellow-100 text-yellow-700',
  sent: 'bg-green-100 text-green-700',
  cancelled: 'bg-gray-100 text-gray-500',
};

const PRIORITY_LABEL = { 0: 'Normal', 1: 'High', 2: 'Emergency' };
const PRIORITY_COLOR = {
  0: 'text-gray-500',
  1: 'text-orange-500 font-medium',
  2: 'text-red-500 font-semibold',
};

function formatDate(value) {
  const d = parseStamp(value);
  if (!d) return '-';
  return d.toLocaleString('en-US', {
    timeZone: TIME_ZONE,
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

const MAX_TRIES = 10; // after these the scheduler leaves a reminder without a next try alone

export default function Home() {
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState({}); // id -> 'send' or 'cancel' while that is running

  const load = useCallback(async () => {
    try {
      const data = await getNotifications();
      setNotifications(data);
      setLoaded(true);
      setLoadError('');
    } catch (e) {
      setLoadError(reason(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function handleCreate(data) {
    await createNotification(data);
    load();
  }

  async function handleEdit(data) {
    await updateNotification(editing.id, data);
    setEditing(null);
    load();
  }

  function retry() {
    setLoading(true);
    load();
  }

  async function run(id, what, action, failed) {
    setBusy(all => ({ ...all, [id]: what }));
    try {
      await action(id);
    } catch (e) {
      alert(`${failed}: ${reason(e)}`);
    } finally {
      await load();
      setBusy(({ [id]: _, ...others }) => others);
    }
  }

  function handleCancel(id) {
    if (!confirm('Cancel this notification?')) return;
    run(id, 'cancel', cancelNotification, 'Failed to cancel');
  }

  const handleFire = (id) => run(id, 'send', fireNotification, 'Failed to send');

  const pending = notifications.filter(n => n.status === 'pending');

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-4xl mx-auto px-4 py-8">
        <div className="flex items-center justify-between mb-8">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Notifications</h1>
            <p className="text-sm text-gray-500 mt-0.5">
              Scheduled pushes to Discord{deviceIsElsewhere() && ' · times are Taipei time'}
            </p>
          </div>
          <button
            onClick={() => setShowForm(true)}
            className="px-4 py-2 bg-blue-500 text-white text-sm font-medium rounded-lg hover:bg-blue-600 transition-colors"
          >
            + New Notification
          </button>
        </div>

        {!loading && loadError && (
          <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-2xl bg-red-50 px-5 py-4 text-sm text-red-600">
            <span>Could not load the reminders. {loadError}</span>
            <button onClick={retry} className="shrink-0 px-3 py-1 rounded-lg bg-white font-medium border border-red-200">Retry</button>
          </div>
        )}

        {loading ? (
          <div className="text-center py-16 text-gray-400">Loading...</div>
        ) : !loaded ? null : pending.length === 0 ? (
          <div className="text-center py-16 text-gray-400">
            <p className="text-lg">{notifications.length ? 'Nothing scheduled' : 'No notifications yet'}</p>
            <p className="text-sm mt-1">Create one to get started</p>
          </div>
        ) : (
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 divide-y divide-gray-50">
            {pending.map(n => (
              <NotificationRow
                key={n.id}
                n={n}
                busy={busy[n.id]}
                onEdit={() => setEditing(n)}
                onCancel={() => handleCancel(n.id)}
                onFire={() => handleFire(n.id)}
              />
            ))}
          </div>
        )}
      </div>

      {showForm && (
        <NotificationForm onSubmit={handleCreate} onClose={() => setShowForm(false)} />
      )}
      {editing && (
        <NotificationForm initial={editing} onSubmit={handleEdit} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

/** Why the last delivery failed, how often it was tried, and when it is tried again. */
function Failure({ n }) {
  // Tries counted for an earlier time (an older version changed it) say nothing about this one.
  const tries = n.retry_for === n.next_fire_at ? n.attempts : 0;
  const next = (tries && n.retry_at) || n.next_fire_at;
  return (
    <div data-testid="failure" className="mt-2 text-xs text-red-600 break-words">
      <div>Last send failed: {n.last_error}.</div>
      <div>
        {tries > 0 && `Tries: ${tries}. `}
        {tries >= MAX_TRIES && !n.retry_at
          ? 'Not trying again: change the text or press Send now.'
          : `Next try: ${parseStamp(next) <= new Date() ? 'within a minute' : formatDate(next)}.`}
      </div>
    </div>
  );
}

function NotificationRow({ n, busy, onEdit, onCancel, onFire }) {
  return (
    <div className="px-5 py-4">
      <div className="flex items-start gap-4">
        <div className="flex-1 min-w-0">
          {n.title && <p className="text-xs font-medium text-gray-400 mb-0.5">{n.title}</p>}
          <p className="text-sm font-medium text-gray-900 truncate">{n.message}</p>
          <div className="flex flex-wrap items-center gap-3 mt-1.5">
            <span className="text-xs text-gray-500">{formatDate(n.next_fire_at)}</span>
            <span className="text-xs text-gray-400">{describeRepeat(n.repeat_interval_min, n.next_fire_at)}</span>
            <span className={`text-xs ${PRIORITY_COLOR[n.priority]}`}>{PRIORITY_LABEL[n.priority]}</span>
            {n.last_sent_at && (
              <span className="text-xs text-gray-400">Last sent {formatDate(n.last_sent_at)}</span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${STATUS_BADGE[n.status]}`}>
            {n.status}
          </span>
          <button
            onClick={onFire}
            disabled={!!busy}
            title="Send now"
            className="text-xs px-2.5 py-1 rounded-lg bg-gray-100 text-gray-600 hover:bg-gray-200 disabled:opacity-50 transition-colors"
          >
            {busy === 'send' ? '...' : 'Send now'}
          </button>
          {onEdit && (
            <button
              onClick={onEdit}
              className="text-xs px-2.5 py-1 rounded-lg bg-blue-50 text-blue-600 hover:bg-blue-100 transition-colors"
            >
              Edit
            </button>
          )}
          {onCancel && (
            <button
              onClick={onCancel}
              disabled={!!busy}
              className="text-xs px-2.5 py-1 rounded-lg bg-red-50 text-red-500 hover:bg-red-100 disabled:opacity-50 transition-colors"
            >
              {busy === 'cancel' ? '...' : 'Cancel'}
            </button>
          )}
        </div>
      </div>
      {n.last_error && <Failure n={n} />}
    </div>
  );
}
