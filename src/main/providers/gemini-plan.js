'use strict';
// Gemini quota for a "Login with Google" Gemini CLI session.
//
// The Gemini CLI has no usage command to shell out to, so this makes the same
// two calls the CLI makes for its own /stats screen, with the CLI's saved
// login (~/.gemini/oauth_creds.json):
//   loadCodeAssist     -> which project and tier the login is on
//   retrieveUserQuota  -> per-model remaining fraction and reset time
// The token is used for those two read-only calls and is never written back.

const fs = require('node:fs');
const path = require('node:path');
const { home, findBinary, readJson, getJson } = require('./util');

const ENDPOINT = 'https://cloudcode-pa.googleapis.com/v1internal';
// Refreshing the CLI's token needs the OAuth client that issued it. Headroom
// ships no client of its own: it reads the one inside the Gemini CLI installed
// on this computer. If that cannot be found, an expired login simply waits
// until the CLI is next used (the CLI refreshes its own token).
let cliClient; // undefined = not looked up yet, null = not found

async function findCliClient() {
  if (cliClient !== undefined) return cliClient;
  cliClient = null;
  const bin = await findBinary('gemini');
  if (!bin) return null;
  let dir;
  try { dir = path.dirname(fs.realpathSync(bin)); } catch { return null; }
  const files = [];
  for (let i = 0; i < 4 && files.length < 40; i++, dir = path.dirname(dir)) {
    for (const sub of ['', 'bundle', 'dist',
      path.join('node_modules', '@google', 'gemini-cli-core', 'dist', 'src', 'code_assist'),
      path.join('lib', 'node_modules', '@google', 'gemini-cli', 'bundle'),
      path.join('node_modules', '@google', 'gemini-cli', 'bundle')]) {
      try {
        for (const name of fs.readdirSync(path.join(dir, sub))) {
          if (/\.(c|m)?js$/.test(name)) files.push(path.join(dir, sub, name));
        }
      } catch { /* not there */ }
    }
  }
  for (const file of files) {
    let text;
    try {
      if (fs.statSync(file).size > 60 * 1024 * 1024) continue;
      text = fs.readFileSync(file, 'utf8');
    } catch { continue; }
    const id = /["'`](\d+-[a-z0-9]+\.apps\.googleusercontent\.com)["'`]/.exec(text);
    if (!id) continue;
    // The secret is declared right after the id in the CLI's source.
    const secret = /["'`](GOCSPX-[A-Za-z0-9_-]+)["'`]/.exec(text.slice(id.index));
    if (secret) { cliClient = { id: id[1], secret: secret[1] }; break; }
  }
  return cliClient;
}

const credsFile = () => path.join(home, '.gemini', 'oauth_creds.json');

let cachedToken = null; // { token, expiresAt }

async function accessToken() {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60000) return cachedToken.token;
  const creds = readJson(credsFile());
  if (!creds) return null;
  if (creds.access_token && creds.expiry_date > Date.now() + 60000) {
    cachedToken = { token: creds.access_token, expiresAt: creds.expiry_date };
    return cachedToken.token;
  }
  if (!creds.refresh_token) return null;
  const client = await findCliClient();
  if (!client) return null;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: client.id, client_secret: client.secret,
      refresh_token: creds.refresh_token, grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) return null;
  const json = await res.json();
  cachedToken = { token: json.access_token, expiresAt: Date.now() + (json.expires_in || 3000) * 1000 };
  return cachedToken.token;
}

function modelLabel(id) {
  return String(id).replace(/^gemini-/, '').replace(/-preview.*$/, '').replace(/-/g, ' ')
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

// One meter per model, most-used first. Buckets for the same model (different
// token types) collapse to the tightest one.
function parseBuckets(buckets) {
  const byModel = new Map();
  for (const b of buckets || []) {
    if (!b.modelId || typeof b.remainingFraction !== 'number') continue;
    const usedPct = Math.max(0, Math.min(100, (1 - b.remainingFraction) * 100));
    const resetsAt = b.resetTime ? Date.parse(b.resetTime) : NaN;
    const prev = byModel.get(b.modelId);
    if (!prev || usedPct > prev.usedPct) {
      byModel.set(b.modelId, {
        key: b.modelId, label: modelLabel(b.modelId), usedPct,
        resetsAt: Number.isNaN(resetsAt) ? null : resetsAt, windowSec: 24 * 3600,
      });
    }
  }
  return [...byModel.values()].sort((a, b) => b.usedPct - a.usedPct);
}

async function detect() {
  const hasLogin = Boolean(readJson(credsFile()));
  const bin = await findBinary('gemini');
  return {
    found: hasLogin,
    detail: hasLogin ? 'Gemini CLI login found'
      : bin ? 'Gemini CLI found, but not signed in with Google' : 'Gemini CLI is not installed',
  };
}

async function fetchSource() {
  if (!readJson(credsFile())) {
    return { status: 'missing', error: 'No Gemini CLI login found. Run `gemini` and choose "Login with Google".' };
  }
  const token = await accessToken();
  if (!token) return { status: 'error', error: 'The Gemini CLI login needs refreshing. Open `gemini` once and it will update.' };
  const headers = { authorization: `Bearer ${token}` };
  const envProject = process.env.GOOGLE_CLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT_ID || undefined;

  const load = await getJson(`${ENDPOINT}:loadCodeAssist`, {
    method: 'POST', headers,
    body: { cloudaicompanionProject: envProject, metadata: { ideType: 'IDE_UNSPECIFIED', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' } },
  });
  const project = load?.cloudaicompanionProject || envProject;
  const plan = load?.paidTier?.name || load?.currentTier?.name || null;
  if (!project) return { status: 'error', error: 'This Google account has no Gemini CLI project yet. Run `gemini` once to finish setup.', plan };

  const quota = await getJson(`${ENDPOINT}:retrieveUserQuota`, { method: 'POST', headers, body: { project } });
  const meters = parseBuckets(quota?.buckets);
  if (!meters.length) return { status: 'error', error: 'Gemini reported no quota for this login.', plan };
  return { status: 'ok', meters, plan, updatedAt: Date.now() };
}

module.exports = { detect, fetchSource, parseBuckets };
