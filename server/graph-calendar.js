'use strict';

// Reads the signed-in user's calendar from Microsoft Graph. This works with the
// new Outlook app, which has no COM interface. The first use shows a device
// code to enter at microsoft.com/devicelogin; the refresh token is then cached
// under %LOCALAPPDATA% (outside the repo) so later starts stay signed in.

const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_CLIENT_ID = '14d82eec-204b-4c2f-b7e8-296a70dab67e'; // Microsoft Graph Command Line Tools
const SCOPE = 'Calendars.Read offline_access';
const GRAPH = 'https://graph.microsoft.com/v1.0';

const cacheDir = path.join(process.env.LOCALAPPDATA || os.homedir(), 'DeskCompanion');
const cacheFile = path.join(cacheDir, 'graph-token.json');

let tokens = null;       // { access_token, refresh_token, expires_at }
let pending = null;      // { userCode, verificationUri, expiresAt } while signing in
let signInError = '';

function loadCache() {
  try {
    return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  } catch {
    return null;
  }
}

function saveCache(t) {
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify({ refresh_token: t.refresh_token }), 'utf8');
}

function authBase(tenant) {
  return `https://login.microsoftonline.com/${tenant}/oauth2/v2.0`;
}

async function postForm(url, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error_description ? body.error_description.split('\r\n')[0] : `HTTP ${res.status}`);
    err.code = body.error;
    throw err;
  }
  return body;
}

function acceptToken(body) {
  tokens = {
    access_token: body.access_token,
    expires_at: Date.now() + (body.expires_in - 60) * 1000,
  };
  if (body.refresh_token) saveCache({ refresh_token: body.refresh_token });
}

async function startDeviceSignIn(clientId, tenant) {
  const dc = await postForm(`${authBase(tenant)}/devicecode`, { client_id: clientId, scope: SCOPE });
  pending = { userCode: dc.user_code, verificationUri: dc.verification_uri, expiresAt: Date.now() + dc.expires_in * 1000 };
  signInError = '';
  // Poll in the background until the user finishes signing in or the code expires.
  (async function poll() {
    const interval = (dc.interval || 5) * 1000;
    while (pending && Date.now() < pending.expiresAt) {
      await new Promise((r) => setTimeout(r, interval));
      try {
        const body = await postForm(`${authBase(tenant)}/token`, {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          client_id: clientId,
          device_code: dc.device_code,
        });
        acceptToken(body);
        pending = null;
        return;
      } catch (err) {
        if (err.code === 'authorization_pending' || err.code === 'slow_down') continue;
        signInError = err.message;
        pending = null;
        return;
      }
    }
    if (pending) signInError = 'Sign-in code expired';
    pending = null;
  })();
}

async function getAccessToken(clientId, tenant) {
  if (tokens && Date.now() < tokens.expires_at) return tokens.access_token;
  const cached = loadCache();
  if (cached && cached.refresh_token) {
    try {
      const body = await postForm(`${authBase(tenant)}/token`, {
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: cached.refresh_token,
        scope: SCOPE,
      });
      acceptToken(body);
      return tokens.access_token;
    } catch (err) {
      // Refresh token rejected (expired or revoked); sign in again below.
      signInError = err.message;
    }
  }
  if (!pending) await startDeviceSignIn(clientId, tenant);
  return null;
}

// Graph returns local-time strings unless asked for UTC; ask for UTC and mark it.
function toIso(value) {
  return new Date(/Z$|[+-]\d\d:\d\d$/.test(value) ? value : value + 'Z').toISOString();
}

// Returns { source, events, error? } in the same shape as the Outlook reader.
async function collectGraphCalendar(calCfg, sampleFallback) {
  const clientId = calCfg.graphClientId || DEFAULT_CLIENT_ID;
  const tenant = calCfg.tenant || 'organizations';
  const hours = Number(calCfg.hoursAhead) || 36;

  const token = await getAccessToken(clientId, tenant);
  if (!token) {
    const why = pending
      ? `Sign in at ${pending.verificationUri} with code ${pending.userCode}`
      : `Graph sign-in needed: ${signInError}`;
    return { source: 'sample', events: sampleFallback(), error: why };
  }

  const start = new Date();
  const end = new Date(start.getTime() + hours * 3600000);
  const url = new URL(`${GRAPH}/me/calendarView`);
  url.searchParams.set('startDateTime', start.toISOString());
  url.searchParams.set('endDateTime', end.toISOString());
  url.searchParams.set('$select', 'subject,start,end,location,isAllDay');
  url.searchParams.set('$orderby', 'start/dateTime');
  url.searchParams.set('$top', '40');

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="UTC"' },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body.error && body.error.message) || `Graph HTTP ${res.status}`);
  }
  const body = await res.json();
  const events = (body.value || []).map((e) => ({
    title: e.subject || '(no title)',
    start: toIso(e.start.dateTime),
    end: toIso(e.end.dateTime),
    location: (e.location && e.location.displayName) || '',
    allDay: !!e.isAllDay,
  }));
  return { source: 'graph', events };
}

module.exports = { collectGraphCalendar };
