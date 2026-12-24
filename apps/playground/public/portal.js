/** The start page: what comes next, and how much there is to study. Each half loads and fails on its own. */
import { dayDistance, describeRepeat, formatClock, formatDay, formatTime, parseStamp } from '/shared/js/time.js';
import { countdown, dayHeights, PRIORITY_WORDS, splitPending, studyCount } from '/shared/js/next.js';
import { mountStrip } from '/shared/js/strip.js';
import { langOf } from '/shared/js/text.js';

/** A new element with attributes and children; strings become text, never markup. */
function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) if (value !== undefined) node.setAttribute(name, value);
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}
const userText = (tag, attributes, text) => el(tag, { ...attributes, lang: langOf(text) }, text);

async function get(url) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout?.(15000) });
  } catch {
    throw new Error('Check the connection.');
  }
  const body = await res.json().catch(() => null);
  if (res.status === 401 && body?.login) {
    location.assign(`${body.login}?next=${encodeURIComponent(location.pathname)}`);
  }
  if (!res.ok || !body) throw new Error(body?.error || `The server answered ${res.status}.`);
  return body;
}

/** One half of the page: loads, draws, and on failure says so with a way to try again. */
function half(section, { url, loading, failed, draw }) {
  let data = null;
  let request = 0;
  const show = () => data && draw(section, data);
  async function load() {
    const mine = ++request;
    try {
      const body = await get(url);
      if (mine !== request) return;
      data = body;
      show();
    } catch (error) {
      if (mine !== request || data) return; // keep what is shown; the next load may work
      const again = el('button', { type: 'button', class: 'btn' }, 'Try again');
      again.addEventListener('click', () => { section.replaceChildren(el('p', { class: 'state' }, loading)); load(); });
      section.replaceChildren(el('div', { class: 'state', role: 'alert' },
        el('p', {}, `${failed} ${error.message}`), el('div', { class: 'btns' }, again)));
    }
  }
  return { load, show };
}

const strip = el('div', { class: 'strip' });
let drawStrip = null;

const when = (value, now) => (dayDistance(value, now) === 0 ? formatTime(value) : `${formatDay(value, now)}, ${formatTime(value)}`);
const nameOf = (reminder) => reminder.title || reminder.message;

function drawReminders(section, list) {
  const now = new Date();
  const { failed, upcoming } = splitPending(list);
  const [next, ...rest] = upcoming;
  const parts = [];

  if (next) {
    const big = el('p', { class: 'big num' });
    for (const [value, unit] of countdown(next.next_fire_at, now)) {
      big.append(String(value), unit ? el('small', {}, unit) : '');
    }
    const priority = PRIORITY_WORDS[next.priority];
    parts.push(
      el('p', { class: 'lab' }, el('span', {}, 'Next reminder in')),
      big,
      userText('p', { class: 'of' }, next.message),
      el('p', { class: 'meta' }, [when(next.next_fire_at, now), next.repeat_interval_min && describeRepeat(next.repeat_interval_min)]
        .filter(Boolean).join(' · '), priority ? ' · ' : '', priority ? el('span', { class: 'pri' }, priority) : ''),
    );
  } else {
    parts.push(el('div', { class: 'state' },
      el('h2', {}, failed.length ? 'Nothing else scheduled' : 'Nothing scheduled'),
      el('p', {}, 'New reminders show up here.')));
  }

  if (list.length) parts.push(strip);

  if (failed.length) {
    const more = failed.length > 1 ? ` and ${failed.length - 1} more` : '';
    parts.push(el('a', { class: 'failline', href: '/notifications/' },
      el('span', {}, `Not delivered: ${nameOf(failed[0])}${more}`),
      el('span', { class: 'num' }, `${formatTime(failed[0].next_fire_at)} ›`)));
  }
  for (const reminder of rest.slice(0, 2)) {
    const away = dayDistance(reminder.next_fire_at, now);
    const date = parseStamp(reminder.next_fire_at);
    parts.push(el('a', { class: 'then', href: '/notifications/' },
      el('span', { class: 'num' }, formatTime(date), away > 0 ? el('small', {}, away === 1 ? 'Tmrw' : formatDay(date, now).replace(/^\w+ /, '')) : null),
      userText('span', { class: 'what' }, reminder.message)));
  }

  section.replaceChildren(...parts);
  if (list.length) {
    drawStrip ??= mountStrip(strip);
    drawStrip.update(list, now);
  }
}

function drawCards(section, summary) {
  const number = (label, value) => el('div', {}, el('dt', {}, label), el('dd', { class: 'num' }, String(value)));
  const days = el('div', { class: 'days', role: 'img', 'aria-label': `Cards graded on each of the last ${summary.days.length} days` });
  dayHeights(summary.days).forEach((height, i) => {
    const today = i === summary.days.length - 1;
    const bar = el('i', today ? { class: summary.days[i].count ? 'today some' : 'today' } : {});
    bar.style.height = `${height}%`;
    days.append(bar);
  });
  const count = studyCount(summary);
  const next = !count && summary.next_due_date
    ? el('p', { class: 'meta' }, `No cards to study today. Next ones on ${formatDay(`${summary.next_due_date}T00:00:00+08:00`)}.`) : null;

  section.replaceChildren(
    el('dl', { class: 'trio' }, number('Cards due', summary.due), number('New', summary.new), number('Days in a row', summary.streak_days)),
    days,
    el('p', { class: 'daycap', 'aria-hidden': 'true' }, el('span', {}, 'Last 14 days'), el('span', {}, 'Today')),
    next ?? '',
  );

  const study = document.getElementById('study');
  study.textContent = count ? `Study ${count} ${count === 1 ? 'card' : 'cards'}` : 'Open cards';
  study.href = count ? '/flashcard/study' : '/flashcard/';
}

const halves = [
  half(document.getElementById('reminders'), {
    url: '/api/notifications?status=pending', loading: 'Loading reminders…', failed: 'Could not load the reminders.', draw: drawReminders,
  }),
  half(document.getElementById('cards'), {
    url: '/api/study/summary', loading: 'Loading cards…', failed: 'Could not load the cards.', draw: drawCards,
  }),
];

const clock = document.getElementById('clock');
const tick = () => { clock.textContent = formatClock(new Date()); };
document.getElementById('theme').addEventListener('click', () => window.playgroundTheme.toggle());

const refresh = () => halves.forEach((part) => part.load());
tick();
refresh();
// The countdown moves on its own; the data is fetched again each minute and on coming back to the page.
setInterval(() => { tick(); if (!document.hidden) halves[0].show(); }, 10000);
setInterval(() => { if (!document.hidden) refresh(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
window.addEventListener('pageshow', (event) => { if (event.persisted) refresh(); });
