import { useState, useEffect, useCallback, useRef } from 'react';
import {
  getNotifications,
  getStatus,
  createNotification,
  updateNotification,
  cancelNotification,
  restoreNotification,
  fireNotification,
  reason,
} from '../api/client';
import { dayDistance, deviceIsElsewhere, parseStamp, relative } from '@shared/js/time.js';
import { splitPending } from '@shared/js/next.js';
import NotificationForm from '../components/NotificationForm';
import History from '../components/History';
import Strip from '../components/Strip';
import TopNav from '../components/TopNav';
import { Next, Row } from '../components/Reminder';
import { shortDay } from '../lib/when';

const UNDO_SECONDS = 10;
const FAILED_SHOWN = 2;

/** Why nothing gets through, when it is more than one reminder's own trouble. */
function banner(status, failed) {
  const discord = status?.discord;
  if (!discord) return null;
  if (!discord.configured) return 'Discord is not set up, so nothing can be sent.';
  if (failed.length || !discord.last_error_at) return null; // the failed reminders say it themselves
  if (discord.last_ok_at && discord.last_ok_at >= discord.last_error_at) return null;
  return `The last send to Discord failed: ${discord.last_error}.`;
}

function groupsOf(reminders, now) {
  const groups = new Map();
  for (const n of reminders) {
    const date = parseStamp(n.next_fire_at);
    const away = date ? dayDistance(date, now) : 2;
    const name = away <= 0 ? 'Today' : away === 1 ? `Tomorrow, ${shortDay(date, now)}` : 'Later';
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(n);
  }
  return [...groups];
}

export default function Home() {
  const [notifications, setNotifications] = useState([]);
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [form, setForm] = useState(() => (new URLSearchParams(window.location.search).has('new') ? {} : null));
  const [busy, setBusy] = useState({}); // id -> 'send' or 'cancel' while that is running
  const [resending, setResending] = useState(null);
  const [tab, setTab] = useState('upcoming');
  const [openId, setOpenId] = useState(null);
  const [allFailed, setAllFailed] = useState(false);
  const [toast, setToast] = useState(null); // { text, undo?, seconds }
  const [sends, setSends] = useState(0);
  const [now, setNow] = useState(() => new Date());
  const request = useRef(0);

  const load = useCallback(async () => {
    const mine = ++request.current;
    getStatus().then(setStatus, () => {});
    try {
      const data = await getNotifications();
      if (mine !== request.current) return;
      setNotifications(data);
      setNow(new Date());
      setLoaded(true);
      setLoadError('');
    } catch (e) {
      if (mine === request.current) setLoadError(reason(e));
    } finally {
      if (mine === request.current) setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // The countdown moves by itself, and what the server has sent since shows up without a reload.
  useEffect(() => {
    const tick = setInterval(() => setNow(new Date()), 10000);
    const poll = setInterval(() => { if (!document.hidden) load(); }, 30000);
    const back = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
      document.removeEventListener('visibilitychange', back);
    };
  }, [load]);

  // "/notifications/?new=1" opens the form once; a reload should not open it again.
  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(toast.seconds > 1 ? { ...toast, seconds: toast.seconds - 1 } : null), 1000);
    return () => clearTimeout(timer);
  }, [toast]);

  const say = (text, undo) => setToast({ text, undo, seconds: undo ? UNDO_SECONDS : 4 });

  async function save(data) {
    if (form.initial) await updateNotification(form.initial.id, data);
    else await createNotification(data);
    say(form.initial ? 'Changes saved.' : 'Reminder saved.');
    load();
  }

  function retry() {
    setLoading(true);
    load();
  }

  async function run(id, what, action, failed) {
    setBusy(all => ({ ...all, [id]: what }));
    let done = false;
    try {
      await action(id);
      done = true;
    } catch (e) {
      alert(`${failed}: ${reason(e)}`);
    } finally {
      await load();
      setBusy(({ [id]: _, ...others }) => others);
    }
    return done;
  }

  async function cancel(n) {
    if (!confirm('Cancel this reminder?')) return;
    if (await run(n.id, 'cancel', cancelNotification, 'Failed to cancel')) say(`Cancelled “${n.title || n.message}”`, n);
  }

  async function send(n) {
    if (await run(n.id, 'send', fireNotification, 'Failed to send')) {
      say('Sent.');
      setSends((count) => count + 1);
    }
  }

  async function undo(n) {
    setToast(null);
    try {
      await restoreNotification(n.id);
      say('Brought back.');
    } catch (e) {
      // Its time went by while it was cancelled: it needs a new one.
      if (e.response?.data?.code === 'time_passed') setForm({ initial: n, newTime: true });
      else alert(`Could not bring it back: ${reason(e)}`);
    }
    load();
  }

  /** Sends what the history line shows: the reminder itself while it still says that, otherwise a copy. */
  async function sendAgain(item) {
    setResending(item.id);
    try {
      const same = notifications.find((n) => n.id === item.notification_id);
      let id = same && same.message === item.message && (same.title || null) === (item.title || null) ? same.id : null;
      if (id === null) {
        const copy = await createNotification({
          title: item.title, message: item.message, priority: item.priority, scheduled_at: new Date().toISOString(),
        });
        id = copy.id;
      }
      await fireNotification(id);
      say('Sent again.');
    } catch (e) {
      alert(`Failed to send: ${reason(e)}`);
    } finally {
      await load();
      setResending(null);
      setSends((count) => count + 1);
    }
  }

  const pending = notifications.filter(n => n.status === 'pending');
  const { failed, upcoming } = splitPending(pending);
  const [next, ...rest] = upcoming;
  const warning = banner(status, failed);
  const actions = (n) => ({
    busy: busy[n.id],
    onSend: () => send(n),
    onEdit: () => setForm({ initial: n }),
    onCancel: () => cancel(n),
  });
  const row = (n, hidden) => (
    <Row key={n.id} n={n} now={now} hidden={hidden === true} open={openId === n.id} onToggle={() => setOpenId(openId === n.id ? null : n.id)} {...actions(n)} />
  );
  const empty = loaded && !pending.length;

  return (
    <div className="app reminders">
      <TopNav />
      <main>
        <h1 className="sr">Reminders</h1>
        {warning && <p className="banner" role="status">{warning}</p>}
        {deviceIsElsewhere() && <p className="zone">Times are Taipei time.</p>}
        {!loading && loadError && (
          <div role="alert" className="line alert">
            <span>Could not load the reminders. {loadError}</span>
            <button type="button" onClick={retry} className="btn">Retry</button>
          </div>
        )}

        {loading ? (
          <p className="state">Loading...</p>
        ) : !loaded ? null : (
          <div className="split">
            <div className="split-side">
              {next ? (
                <Next n={next} now={now} until={relative(next.next_fire_at, now)} {...actions(next)} />
              ) : (
                <div className="state">
                  <h2>{notifications.length ? (failed.length ? 'Nothing else scheduled' : 'Nothing scheduled') : 'No notifications yet'}</h2>
                  <p>Reminders are sent to Discord at the time you give.</p>
                </div>
              )}
              {!empty && <Strip reminders={pending} now={now} />}
              <div className="side-add">
                <label className="label" htmlFor="side-line">Type a reminder, then press Enter</label>
                <input
                  className="input" id="side-line" autoComplete="off" placeholder="drink water tomorrow 9am"
                  onKeyDown={(e) => {
                    // Enter also ends the composing of Chinese and Japanese text.
                    if (e.key !== 'Enter' || e.nativeEvent.isComposing || !e.target.value.trim()) return;
                    setForm({ text: e.target.value });
                    e.target.value = '';
                  }}
                />
              </div>
            </div>

            <div className="split-main">
              <div className="tabsel" role="tablist" aria-label="Reminders">
                <button type="button" role="tab" aria-selected={tab === 'upcoming'} onClick={() => setTab('upcoming')}>Upcoming {pending.length}</button>
                <button type="button" role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}>History</button>
              </div>

              {tab === 'history' ? (
                <History stamp={sends} busy={resending} onSendAgain={sendAgain} />
              ) : (
                <>
                  {failed.length > 0 && (
                    <section className="fail">
                      <h2>Not delivered</h2>
                      <ul>
                        {failed.map((n, i) => row(n, !allFailed && i >= FAILED_SHOWN))}
                      </ul>
                      {!allFailed && failed.length > FAILED_SHOWN && (
                        <button type="button" className="btn wide" onClick={() => setAllFailed(true)}>
                          Show {failed.length - FAILED_SHOWN} more not delivered
                        </button>
                      )}
                    </section>
                  )}
                  {groupsOf(rest, now).map(([name, list]) => (
                    <section key={name}>
                      <h2 className="sec">{name}</h2>
                      <ul>{list.map(row)}</ul>
                    </section>
                  ))}
                  {!rest.length && !failed.length && (
                    <p className="state">{next ? 'Nothing after this one.' : 'Nothing coming up.'}</p>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </main>

      {toast && (
        <div className="toast" role="status" data-testid="toast">
          <span>{toast.text}</span>
          {toast.undo && <button type="button" onClick={() => undo(toast.undo)}>Undo ({toast.seconds} s)</button>}
        </div>
      )}

      <div className="bar">
        <button type="button" className="go" onClick={() => setForm({})}>+ New reminder</button>
      </div>

      {form && (
        <NotificationForm initial={form.initial} newTime={form.newTime} text={form.text} onSubmit={save} onClose={() => setForm(null)} />
      )}
    </div>
  );
}
