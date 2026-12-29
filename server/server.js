'use strict';

// Desk Companion server.
// Serves the dashboard page and a JSON snapshot of the PC to the tablet.
// Zero dependencies: copy the folder, run `node server/server.js`.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const collectors = require('./collectors');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
// Strip a UTF-8 byte-order mark in case the file was saved by Notepad or PowerShell.
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8').replace(/^﻿/, ''));
const PORT = Number(process.env.PORT || config.port || 8080);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

// ---- Background collection -------------------------------------------------
// Collectors run on timers and write into one snapshot, so /api/status is a
// cheap read and never spawns anything per request.

const snapshot = {
  mic: null,
  notifications: null,
  calendar: null,
  updated: {},
  errors: {},
};
const running = new Set();

async function refresh(key, fn) {
  if (running.has(key)) return;
  running.add(key);
  try {
    snapshot[key] = await fn(config);
    snapshot.updated[key] = Date.now();
    delete snapshot.errors[key];
  } catch (err) {
    snapshot.errors[key] = String((err && err.message) || err);
  } finally {
    running.delete(key);
  }
}

function schedule(key, fn, ms) {
  refresh(key, fn);
  setInterval(() => refresh(key, fn), ms).unref();
}

schedule('mic', collectors.collectMic, config.refresh.systemMs);
schedule('notifications', collectors.collectNotifications, config.refresh.systemMs);
schedule('calendar', collectors.collectCalendar, config.refresh.calendarMs);

// ---- HTTP ------------------------------------------------------------------

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(data),
  });
  res.end(data);
}

function serveStatic(req, res) {
  let urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, urlPath));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && pathname === '/api/status') {
    return sendJson(res, 200, {
      now: Date.now(),
      host: os.hostname(),
      focusMinutes: config.focusMinutes,
      actions: collectors.listActions(),
      ...snapshot,
    });
  }

  if (req.method === 'POST' && pathname.startsWith('/api/action/')) {
    const name = pathname.slice('/api/action/'.length);
    try {
      await collectors.runAction(name);
      return sendJson(res, 200, { ok: true, action: name });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: String((err && err.message) || err) });
    }
  }

  if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res);

  res.writeHead(405);
  res.end();
});

// Bind to loopback only. The tablet reaches it through `adb reverse`,
// so nothing on the office network can see this server.
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Desk Companion listening on http://localhost:${PORT}`);
  console.log(`Calendar source: ${config.calendar.source}`);
});
