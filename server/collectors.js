'use strict';

// Data collectors. Each returns a plain object the page can render.
// Microphone use and the Outlook calendar need Windows, so they shell out
// to PowerShell.

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const SCRIPTS = path.join(__dirname);
const { collectGraphCalendar } = require('./graph-calendar');

function powershell(args, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error((stderr || '').trim() || err.message));
        resolve(stdout.trim());
      }
    );
  });
}

// ---- Microphone in use -----------------------------------------------------
// Windows records which apps hold the microphone under the Capability Access
// Manager consent store. An app with LastUsedTimeStop = 0 is using it now.

const MIC_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$base = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone'
$apps = foreach ($p in @($base, "$base\\NonPackaged")) {
  Get-ChildItem $p -ErrorAction SilentlyContinue | ForEach-Object {
    $v = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
    if ($v.LastUsedTimeStart -gt 0 -and $v.LastUsedTimeStop -eq 0) {
      $name = ($_.PSChildName -split '#')[-1] -replace '\\.exe$',''
      $name -replace '_[a-z0-9]+$',''
    }
  }
}
ConvertTo-Json -InputObject @($apps) -Compress
`;

async function collectMic() {
  const out = await powershell(['-Command', MIC_SCRIPT], 10000);
  const apps = out ? JSON.parse(out) : [];
  return { inUse: apps.length > 0, apps };
}

// ---- Calendar --------------------------------------------------------------

function sampleEvents(config) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return (config.sampleEvents || []).map((e) => {
    const [h, m] = e.time.split(':').map(Number);
    const start = new Date(today);
    start.setHours(h, m, 0, 0);
    const end = new Date(start.getTime() + (e.durationMin || 30) * 60000);
    return {
      title: e.title,
      start: start.toISOString(),
      end: end.toISOString(),
      location: e.location || '',
      allDay: false,
    };
  });
}

// Hand-written plan for today, one item per line in tasks.txt. It is re-read
// on every calendar refresh, so edits appear without restarting the server.
//   09:30 Daily stand-up @ Teams          timed, 30 minutes by default
//   10:00-11:30 Design review @ Room 4B   timed with an explicit end
//   Send expense report                   untimed task, listed in the agenda

function parseTasks(text, now = new Date()) {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const events = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(\d{1,2}):(\d{2})(?:\s*-\s*(\d{1,2}):(\d{2}))?\s+(.+)$/);
    const body = m ? m[5] : line;
    const [title, ...locationParts] = body.split(/\s+@\s+/);
    const location = locationParts.join(' @ ');
    if (!m) {
      events.push({ title, location, start: day.toISOString(), end: day.toISOString(), allDay: true });
      continue;
    }
    const start = new Date(day);
    start.setHours(Number(m[1]), Number(m[2]), 0, 0);
    const end = new Date(day);
    if (m[3]) end.setHours(Number(m[3]), Number(m[4]), 0, 0);
    else end.setTime(start.getTime() + 30 * 60000);
    events.push({ title, location, start: start.toISOString(), end: end.toISOString(), allDay: false });
  }
  return events.sort((a, b) => new Date(a.start) - new Date(b.start));
}

function collectTasks(config) {
  const file = path.resolve(__dirname, '..', (config.calendar && config.calendar.tasksFile) || 'tasks.txt');
  try {
    return { source: 'tasks', events: parseTasks(fs.readFileSync(file, 'utf8')) };
  } catch (err) {
    return { source: 'tasks', events: [], error: `Cannot read ${file}` };
  }
}

// True when the desktop Outlook app is running. Talking to Outlook through COM
// would otherwise launch it, which hangs on a PC with no mail profile.
function outlookRunning() {
  return new Promise((resolve) => {
    execFile('tasklist.exe', ['/FI', 'IMAGENAME eq OUTLOOK.EXE', '/NH'], { windowsHide: true, timeout: 8000 },
      (err, stdout) => resolve(!err && /OUTLOOK\.EXE/i.test(stdout || '')));
  });
}

const OUTLOOK_BACKOFF_MS = 15 * 60 * 1000;
let outlookBlockedUntil = 0;
let lastOutlookError = '';

async function collectCalendar(config) {
  const wanted = (config.calendar && config.calendar.source) || 'auto';
  if (wanted === 'sample') {
    return { source: 'sample', events: sampleEvents(config) };
  }
  if (wanted === 'tasks') {
    return collectTasks(config);
  }
  if (wanted === 'graph') {
    try {
      return await collectGraphCalendar(config.calendar || {}, () => sampleEvents(config));
    } catch (err) {
      return { source: 'sample', events: sampleEvents(config), error: String(err.message || err) };
    }
  }
  if (Date.now() < outlookBlockedUntil) {
    return { source: 'sample', events: sampleEvents(config), error: `Outlook paused after an error: ${lastOutlookError}` };
  }
  if (!(await outlookRunning())) {
    return { source: 'sample', events: sampleEvents(config), error: 'Outlook is not running on this PC' };
  }
  try {
    const hours = String((config.calendar && config.calendar.hoursAhead) || 36);
    const out = await powershell(['-File', path.join(SCRIPTS, 'outlook.ps1'), '-HoursAhead', hours], 20000);
    const events = out ? JSON.parse(out) : [];
    events.sort((a, b) => new Date(a.start) - new Date(b.start));
    return { source: 'outlook', events };
  } catch (err) {
    // Outlook not signed in, blocked, or stuck in a dialog. Fall back so the
    // page still shows something, and leave Outlook alone for a while.
    lastOutlookError = String(err.message || err).split('\n')[0];
    outlookBlockedUntil = Date.now() + OUTLOOK_BACKOFF_MS;
    return { source: 'sample', events: sampleEvents(config), error: lastOutlookError };
  }
}

// ---- Notifications ---------------------------------------------------------
// Windows keeps every toast that is still in the Action Center in a small
// SQLite database. Reading it gives a live feed of Teams, Outlook, Slack and
// anything else that pops up, without touching the PC. The file is locked
// while Windows writes, so it is copied first and the copy is opened read-only.
// Needs Node 22.13 or newer for the built-in sqlite module.

const os = require('os');

let sqlite = null;
try { sqlite = require('node:sqlite'); } catch (_) { /* reported below */ }

const WPN_DB = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Windows', 'Notifications', 'wpndatabase.db');
const WPN_COPY = path.join(os.tmpdir(), 'desk-companion-wpn.db');
const FILETIME_EPOCH_MS = 11644473600000;

const APP_NAMES = [
  [/teams/i, 'Teams'], [/outlook/i, 'Outlook'], [/slack/i, 'Slack'], [/discord/i, 'Discord'],
  [/whatsapp/i, 'WhatsApp'], [/telegram/i, 'Telegram'], [/zoom/i, 'Zoom'], [/github/i, 'GitHub'],
  [/chrome/i, 'Chrome'], [/msedge|microsoftedge/i, 'Edge'], [/firefox/i, 'Firefox'], [/spotify/i, 'Spotify'],
  [/yourphonemessages/i, 'Phone'], [/yourphone|phonelink|crossdevice/i, 'Phone Link'],
  [/securityhealth|windows\.security|defender/i, 'Security'], [/explorer|shellexperience|windows\.immersive/i, 'Windows'],
];

function appName(primaryId) {
  for (const [re, name] of APP_NAMES) if (re.test(primaryId)) return name;
  const tail = String(primaryId).split('!').pop().split('\\').pop();
  const base = tail.replace(/\.exe$/i, '').split('_')[0].split('.').filter(Boolean).pop();
  return base || 'App';
}

function decodeXml(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}

function parseToast(payload) {
  // node:sqlite hands BLOBs back as Uint8Array, not Buffer.
  const xml = payload instanceof Uint8Array ? Buffer.from(payload).toString('utf8') : String(payload || '');
  const texts = [];
  for (const m of xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)) {
    const t = decodeXml(m[1]);
    if (t) texts.push(t);
  }
  return { title: texts[0] || '', body: texts.slice(1).join(' · ') };
}

function sampleNotifications() {
  const now = Date.now();
  return [
    { app: 'Teams', title: 'Priya Natarajan', body: 'Can we move the review to 15:00? Room 4B is free then.', at: now - 2 * 60000 },
    { app: 'Outlook', title: 'Release checklist for Thursday', body: 'Marco Bellini · please confirm the deploy window', at: now - 11 * 60000 },
    { app: 'GitHub', title: 'CI passed on main', body: 'tabletapp · build #214 · 3m 12s', at: now - 26 * 60000 },
    { app: 'Slack', title: '#platform', body: 'Dana: staging is back up, thanks all', at: now - 48 * 60000 },
    { app: 'Teams', title: 'Sprint review', body: 'Starts in 30 minutes · Room 4B', at: now - 70 * 60000 },
  ];
}

async function collectNotifications(config) {
  const opts = config.notifications || {};
  const max = opts.max || 8;
  if (opts.source === 'sample') {
    return { source: 'sample', items: sampleNotifications().slice(0, max) };
  }
  if (!sqlite) throw new Error('Notifications need Node 22.13 or newer (node:sqlite)');
  if (!fs.existsSync(WPN_DB)) throw new Error('Windows notification database not found');

  fs.copyFileSync(WPN_DB, WPN_COPY);
  for (const suffix of ['-wal', '-shm']) {
    const src = WPN_DB + suffix;
    if (fs.existsSync(src)) fs.copyFileSync(src, WPN_COPY + suffix);
    else if (fs.existsSync(WPN_COPY + suffix)) fs.unlinkSync(WPN_COPY + suffix);
  }

  const db = new sqlite.DatabaseSync(WPN_COPY, { readOnly: true });
  try {
    const stmt = db.prepare(`
      SELECT n.Payload AS payload, n.ArrivalTime AS arrival, n.ExpiryTime AS expiry, h.PrimaryId AS app
      FROM Notification n JOIN NotificationHandler h ON n.HandlerId = h.RecordId
      WHERE n.Type = 'toast'
      ORDER BY n.ArrivalTime DESC LIMIT ?`);
    stmt.setReadBigInts(true);
    const nowFt = BigInt(Date.now() + FILETIME_EPOCH_MS) * 10000n;
    const ignore = new Set((opts.ignoreApps || []).map((a) => a.toLowerCase()));
    const items = [];
    for (const row of stmt.all(max * 4)) {
      if (row.expiry && row.expiry !== 0n && row.expiry < nowFt) continue;
      const app = appName(row.app);
      if (ignore.has(app.toLowerCase())) continue;
      const { title, body } = parseToast(row.payload);
      if (!title && !body) continue;
      items.push({
        app,
        title,
        body: opts.showBody === false ? '' : body,
        at: Number(row.arrival / 10000n) - FILETIME_EPOCH_MS,
      });
      if (items.length >= max) break;
    }
    return { source: 'windows', items };
  } finally {
    db.close();
  }
}

// ---- Actions (the control deck) -------------------------------------------
// Keys 173-179 are the media virtual keys. WScript.Shell can send them.

const ACTIONS = {
  lock: { label: 'Lock', hint: 'Win + L', ps: 'rundll32.exe user32.dll,LockWorkStation' },
  mute: { label: 'Mute', hint: 'speakers', ps: '(New-Object -ComObject WScript.Shell).SendKeys([char]173)' },
  'volume-down': { label: 'Vol −', hint: '', ps: '(New-Object -ComObject WScript.Shell).SendKeys([char]174)' },
  'volume-up': { label: 'Vol +', hint: '', ps: '(New-Object -ComObject WScript.Shell).SendKeys([char]175)' },
  'play-pause': { label: 'Play', hint: 'pause', ps: '(New-Object -ComObject WScript.Shell).SendKeys([char]179)' },
};

function listActions() {
  return Object.entries(ACTIONS).map(([id, a]) => ({ id, label: a.label, hint: a.hint }));
}

async function runAction(name) {
  const action = ACTIONS[name];
  if (!action) throw new Error(`Unknown action "${name}"`);
  await powershell(['-Command', action.ps], 8000);
}

module.exports = { collectMic, collectCalendar, collectNotifications, listActions, runAction, parseTasks };
