'use strict';

// Desk Companion — tablet page logic.
// Polls /api/status from the PC, keeps the clock and agenda live, runs the
// focus timer locally, and posts deck button presses back to the PC.

const POLL_MS = 4000;
const $ = (id) => document.getElementById(id);

let state = { status: null, lastOk: 0, focusMinutes: 25 };

// ---- Clock -----------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');
// 12-hour clock with am/pm, e.g. 2:05 pm.
const hhmm = (d) => {
  const h = d.getHours() % 12 || 12;
  return `${h}:${pad(d.getMinutes())} ${d.getHours() < 12 ? 'am' : 'pm'}`;
};

function tickClock() {
  const now = new Date();
  $('clock').textContent = hhmm(now);
  $('date').textContent = now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

// ---- Calendar --------------------------------------------------------------

function minutesUntil(date) {
  return Math.round((date - Date.now()) / 60000);
}

function relative(mins) {
  if (mins <= 0) return 'now';
  if (mins < 60) return `in ${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `in ${h} h ${m} min` : `in ${h} h`;
}

function renderCalendar() {
  const cal = state.status && state.status.calendar;
  const all = (cal && cal.events ? cal.events : [])
    .map((e) => ({ ...e, startDate: new Date(e.start), endDate: new Date(e.end) }))
    .sort((a, b) => a.startDate - b.startDate);
  const events = all.filter((e) => !e.allDay);
  const tasks = all.filter((e) => e.allDay);

  const now = Date.now();
  const upcoming = events.filter((e) => e.endDate > now);
  const next = upcoming[0];

  if (next) {
    const started = next.startDate <= now;
    $('next').hidden = false;
    $('next-empty').hidden = true;
    $('next').classList.toggle('now', started);
    $('next-label').textContent = started
      ? `Now · ends ${hhmm(next.endDate)}`
      : `Next · ${relative(minutesUntil(next.startDate))}`;
    $('next-title').textContent = next.title || 'Untitled';
    $('next-sub').textContent = [hhmm(next.startDate) + ' – ' + hhmm(next.endDate), next.location].filter(Boolean).join(' · ');
  } else {
    $('next').hidden = true;
    $('next-empty').hidden = false;
  }

  // Agenda: today's timed events with the ones already over dimmed, then
  // untimed tasks from the tasks file.
  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);
  const agenda = events.filter((e) => e.startDate <= todayEnd).slice(-8);
  const list = $('agenda');
  list.innerHTML = '';
  const addRow = (e, label) => {
    const li = document.createElement('li');
    if (e.allDay) li.classList.add('task');
    else if (e.endDate <= now) li.classList.add('past');
    else if (e.startDate <= now) li.classList.add('now');
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = label;
    const s = document.createElement('span');
    s.className = 's';
    s.textContent = e.title || 'Untitled';
    li.append(t, s);
    list.appendChild(li);
  };
  for (const e of agenda) addRow(e, hhmm(e.startDate));
  for (const e of tasks) addRow(e, '☐');

  if (cal) {
    const labels = { outlook: 'Outlook calendar', graph: 'Outlook calendar', tasks: "Today's tasks" };
    $('source').textContent = labels[cal.source] || 'Sample events';
    $('source').title = cal.error || '';
  }
}


// ---- Microphone tile -------------------------------------------------------

function renderSystem() {
  const s = state.status;
  if (!s) return;

  if (s.mic) {
    const tile = $('mic-tile');
    tile.classList.toggle('live', s.mic.inUse);
    $('mic').textContent = s.mic.inUse ? 'Live' : 'Idle';
    $('mic-apps').textContent = s.mic.inUse ? s.mic.apps.join(', ') : 'Nobody listening';
  }
}

// ---- Notifications ---------------------------------------------------------

function ago(ms) {
  const mins = Math.round((Date.now() - ms) / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h} h`;
  return `${Math.floor(h / 24)} d`;
}

function renderNotifications() {
  const n = state.status && state.status.notifications;
  const feed = document.querySelector('.feed');
  const list = $('feed');
  const items = (n && n.items) || [];
  feed.classList.toggle('has-items', items.length > 0);
  $('feed-count').textContent = items.length ? String(items.length) : '';
  if (n && n.source === 'sample') $('feed-count').textContent = `${items.length} · sample`;

  list.innerHTML = '';
  for (const item of items) {
    const li = document.createElement('li');
    if (Date.now() - item.at < 2 * 60000) li.classList.add('fresh');
    const app = document.createElement('span');
    app.className = 'app';
    app.dataset.app = item.app;
    app.textContent = item.app;
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = item.title || item.app;
    const when = document.createElement('span');
    when.className = 'when';
    when.textContent = ago(item.at);
    li.append(app, title, when);
    if (item.body) {
      const body = document.createElement('span');
      body.className = 'body';
      body.textContent = item.body;
      li.appendChild(body);
    }
    list.appendChild(li);
  }
}

// ---- Deck ------------------------------------------------------------------

let deckBuilt = false;

function buildDeck(actions) {
  if (deckBuilt || !actions) return;
  deckBuilt = true;
  const deck = $('deck');
  for (const a of actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.id = a.id;
    const dot = document.createElement('i');
    const label = document.createElement('span');
    label.textContent = a.label;
    btn.append(dot, label);
    btn.addEventListener('click', () => fireAction(a.id, btn));
    deck.appendChild(btn);
  }
}

async function fireAction(id, btn) {
  btn.classList.add('busy');
  btn.classList.remove('failed');
  try {
    const res = await fetch(`/api/action/${id}`, { method: 'POST' });
    if (!res.ok) throw new Error(await res.text());
  } catch (err) {
    btn.classList.add('failed');
    setTimeout(() => btn.classList.remove('failed'), 2000);
  } finally {
    setTimeout(() => btn.classList.remove('busy'), 250);
  }
}

// ---- Focus timer -----------------------------------------------------------

let focus = { endsAt: 0, done: false };
try { focus = JSON.parse(localStorage.getItem('focus') || '{}'); } catch (_) { /* fresh start */ }
if (!focus.endsAt) focus = { endsAt: 0, done: false };

function saveFocus() {
  try { localStorage.setItem('focus', JSON.stringify(focus)); } catch (_) { /* ok without it */ }
}

function renderFocus() {
  const tile = $('focus-tile');
  const total = state.focusMinutes * 60;
  if (focus.endsAt) {
    const remaining = Math.max(0, Math.round((focus.endsAt - Date.now()) / 1000));
    $('focus').textContent = `${pad(Math.floor(remaining / 60))}:${pad(remaining % 60)}`;
    if (remaining === 0) {
      tile.classList.remove('running');
      tile.classList.add('done');
      $('focus-hint').textContent = 'Done · tap to reset';
    } else {
      tile.classList.add('running');
      tile.classList.remove('done');
      $('focus-hint').textContent = 'Tap to stop';
    }
  } else {
    tile.classList.remove('running', 'done');
    $('focus').textContent = `${pad(Math.floor(total / 60))}:00`;
    $('focus-hint').textContent = 'Tap to start';
  }
}

$('focus-tile').addEventListener('click', () => {
  focus = focus.endsAt ? { endsAt: 0 } : { endsAt: Date.now() + state.focusMinutes * 60000 };
  saveFocus();
  renderFocus();
});

// ---- Link status and polling ----------------------------------------------

function renderLink() {
  const dot = $('link-dot');
  const age = Date.now() - state.lastOk;
  if (!state.lastOk || age > POLL_MS * 4) {
    dot.className = 'dot lost';
    $('link').textContent = state.lastOk ? 'Link lost · reconnecting' : 'Connecting to PC';
  } else if (age > POLL_MS * 2) {
    dot.className = 'dot stale';
    $('link').textContent = 'Link slow';
  } else {
    dot.className = 'dot';
    $('link').textContent = `Linked over USB · ${state.status.host}`;
  }
}

async function poll() {
  try {
    const res = await fetch('/api/status', { cache: 'no-store' });
    if (!res.ok) throw new Error(res.statusText);
    state.status = await res.json();
    state.lastOk = Date.now();
    state.focusMinutes = state.status.focusMinutes || 25;
    buildDeck(state.status.actions);
    renderSystem();
    renderNotifications();
    renderCalendar();
  } catch (_) {
    // renderLink will show the drop
  }
  renderLink();
}

// ---- Tablet battery (the page itself runs on the tablet) ------------------

async function watchBattery() {
  if (!navigator.getBattery) return;
  try {
    const b = await navigator.getBattery();
    const show = () => {
      $('battery').textContent = `Tablet ${Math.round(b.level * 100)}%${b.charging ? ' · charging' : ''}`;
    };
    b.addEventListener('levelchange', show);
    b.addEventListener('chargingchange', show);
    show();
  } catch (_) { /* not available */ }
}

// ---- Keep the screen on ----------------------------------------------------

let wakeLock = null;
async function keepAwake() {
  if (!('wakeLock' in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch (_) { /* fall back to the Android stay-awake setting */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !wakeLock) keepAwake();
});

// ---- Offline copy and the shell escape hatch ------------------------------

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* still works online */ });
}

// When the page runs inside the launcher app, the app exposes window.Shell.
// A long press on the clock opens Android settings, the one way out of kiosk.
(function escapeHatch() {
  let timer = null;
  const clock = $('clock');
  const start = () => {
    timer = setTimeout(() => {
      if (window.Shell && window.Shell.openSettings) window.Shell.openSettings();
    }, 900);
  };
  const cancel = () => clearTimeout(timer);
  clock.addEventListener('pointerdown', start);
  clock.addEventListener('pointerup', cancel);
  clock.addEventListener('pointercancel', cancel);
  clock.addEventListener('pointerleave', cancel);
})();

// ---- Boot ------------------------------------------------------------------

tickClock();
renderFocus();
poll();
watchBattery();
keepAwake();
setInterval(tickClock, 1000);
setInterval(renderFocus, 1000);
setInterval(renderCalendar, 30000);
setInterval(poll, POLL_MS);
