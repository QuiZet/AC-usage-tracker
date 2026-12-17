'use strict';
// ChatGPT plan limits (Plus / Pro / Team), read through the Codex CLI.
//
//   1. `codex app-server`: line-delimited JSON-RPC over stdio. Asks the
//      backend, so it reflects usage from the web, the IDE and other machines.
//   2. The newest rollout file under ~/.codex/sessions, which records limits
//      only while a CLI turn runs here. Used when app-server is unavailable.
//
// Headroom never opens ~/.codex/auth.json; the CLI makes the call.

const fs = require('node:fs');
const path = require('node:path');
const { home, findBinary, spawnCli } = require('./util');

const METHOD_NOT_FOUND = -32601;

function codexHome() {
  return process.env.CODEX_HOME || path.join(home, '.codex');
}

function labelFor(windowSec, slot) {
  if (windowSec === 5 * 3600) return { key: 'session', label: 'Session' };
  if (windowSec === 7 * 24 * 3600) return { key: 'week', label: 'Week' };
  if (!windowSec) return { key: slot, label: 'Limit' };
  const hours = windowSec / 3600;
  const name = hours >= 24 ? `${Math.round(hours / 24)}d` : `${Math.round(hours)}h`;
  return { key: `window_${name}`, label: name };
}

// The slot (`primary` / `secondary`) carries no fixed meaning; the window
// length is the only reliable way to tell a 5-hour limit from a weekly one.
function meter(raw, slot, { camel, dropExpired = false, now = Date.now() }) {
  if (!raw) return null;
  const used = camel ? raw.usedPercent : raw.used_percent;
  if (typeof used !== 'number') return null;
  const reset = camel ? raw.resetsAt : raw.resets_at;
  const mins = camel ? raw.windowDurationMins : raw.window_minutes;
  const resetsAt = typeof reset === 'number' ? reset * 1000 : null;
  // A rollout older than its own window holds numbers from a window that has
  // since rolled over.
  if (dropExpired && resetsAt && resetsAt < now) return null;
  const windowSec = typeof mins === 'number' ? mins * 60 : null;
  return { ...labelFor(windowSec, slot), usedPct: used, resetsAt, windowSec };
}

function sortMeters(meters) {
  return meters.filter(Boolean).sort((a, b) => (a.windowSec ?? Infinity) - (b.windowSec ?? Infinity));
}

// A workspace's credit allowance, drawn on once the plan windows are used up.
// `individualLimit` is this member's allowance; amounts arrive as strings.
function parseCredits(limits) {
  const own = limits?.individualLimit;
  const used = Number(own?.used);
  const limit = Number(own?.limit);
  if (own && Number.isFinite(used) && Number.isFinite(limit) && limit > 0) {
    return {
      label: 'Credits', unit: 'credits', period: 'month', used, limit,
      usedPct: Math.min(100, (used / limit) * 100),
      reached: Boolean(limits.spendControlReached),
      resetsAt: typeof own.resetsAt === 'number' ? own.resetsAt * 1000 : null, asOf: null,
    };
  }
  const balance = Number(limits?.credits?.balance);
  if (limits?.credits?.hasCredits && limits.credits.balance != null && Number.isFinite(balance)) {
    return { label: 'Credits', unit: 'credits', period: null, used: null, limit: null, remaining: balance, usedPct: null, reached: balance <= 0, resetsAt: null, asOf: null };
  }
  return null;
}

function parseRateLimitsResult(result) {
  const limits = result?.rateLimits;
  if (!limits) return null;
  const meters = sortMeters([
    meter(limits.primary, 'primary', { camel: true }),
    meter(limits.secondary, 'secondary', { camel: true }),
  ]);
  return meters.length ? { meters, plan: limits.planType || null, credits: parseCredits(limits) } : null;
}

function parseRolloutLine(line, now = Date.now()) {
  let obj;
  try { obj = JSON.parse(line); } catch { return null; }
  const limits = obj?.payload?.rate_limits;
  if (!limits) return null;
  const meters = sortMeters([
    meter(limits.primary, 'primary', { camel: false, dropExpired: true, now }),
    meter(limits.secondary, 'secondary', { camel: false, dropExpired: true, now }),
  ]);
  return meters.length ? { meters, plan: limits.plan_type || null } : null;
}

// ---- app-server ---------------------------------------------------------------

function askAppServer(bin, version) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnCli(bin, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] });
    } catch { return resolve({ kind: 'failed' }); }

    const replies = new Map();
    let buffer = '';
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.stdin.end(); } catch { /* already closed */ }
      child.kill();
      resolve(value);
    };
    const conclude = () => {
      const limits = replies.get(2);
      const acct = replies.get(3);
      if (!limits) return finish({ kind: 'failed' });
      const account = acct?.result?.account
        ? { email: acct.result.account.email || null, organization: acct.result.account.workspaceName || null,
            type: acct.result.account.type || null, plan: acct.result.account.planType || null }
        : null;
      if (limits.error) {
        return finish({ kind: limits.error.code === METHOD_NOT_FOUND ? 'unsupported' : 'empty', account });
      }
      const parsed = parseRateLimitsResult(limits.result);
      finish(parsed ? { kind: 'ok', ...parsed, account } : { kind: 'empty', account });
    };
    const timer = setTimeout(conclude, 20000);

    child.on('error', () => finish({ kind: 'failed' }));
    child.on('close', conclude);
    child.stdin.on('error', () => { /* server exited before reading */ });
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1 && msg.error) return finish({ kind: 'unsupported' });
        if (msg.id === 2 || msg.id === 3) replies.set(msg.id, msg);
        if (replies.has(2) && replies.has(3)) conclude();
      }
    });

    const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'headroom', version } } });
    send({ jsonrpc: '2.0', method: 'initialized', params: {} });
    send({ jsonrpc: '2.0', id: 2, method: 'account/rateLimits/read', params: {} });
    send({ jsonrpc: '2.0', id: 3, method: 'account/read', params: { refreshToken: false } });
  });
}

// ---- rollout fallback -----------------------------------------------------------

function newestRollout(dir) {
  let best = null;
  const walk = (d, depth) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 4) walk(full, depth + 1); continue; }
      if (!e.name.startsWith('rollout-') || !e.name.endsWith('.jsonl')) continue;
      try {
        const { mtimeMs } = fs.statSync(full);
        if (!best || mtimeMs > best.mtimeMs) best = { path: full, mtimeMs };
      } catch { /* vanished */ }
    }
  };
  walk(dir, 0);
  return best;
}

function readRollout() {
  const newest = newestRollout(path.join(codexHome(), 'sessions'));
  if (!newest) return null;
  let text;
  try { text = fs.readFileSync(newest.path, 'utf8'); } catch { return null; }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('rate_limits')) continue;
    const parsed = parseRolloutLine(lines[i]);
    if (parsed) return { ...parsed, updatedAt: newest.mtimeMs };
  }
  return null;
}

// ---- public -----------------------------------------------------------------

let appServerSupported = true;

async function detect() {
  const bin = await findBinary('codex');
  return { found: Boolean(bin), detail: bin ? 'Codex CLI found' : 'Codex CLI is not installed' };
}

function prettyPlan(raw) {
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : null;
}

async function fetchSource({ version = '0' } = {}) {
  const bin = await findBinary('codex');
  let account = null;
  if (bin && appServerSupported) {
    const res = await askAppServer(bin, version);
    if (res.kind === 'unsupported') appServerSupported = false;
    account = res.account || null;
    if (res.kind === 'ok') {
      return { status: 'ok', meters: res.meters, credits: res.credits, plan: prettyPlan(res.plan || account?.plan), account, updatedAt: Date.now() };
    }
    if (account?.type === 'apiKey') {
      return { status: 'error', error: 'Codex is signed in with an API key, which has no plan limits.', account };
    }
  }
  const rollout = readRollout();
  if (rollout) {
    return { status: 'ok', meters: rollout.meters, plan: prettyPlan(rollout.plan), account, updatedAt: rollout.updatedAt, stale: true };
  }
  if (!bin) return { status: 'missing', error: 'The Codex CLI is not installed on this computer.' };
  return { status: 'error', error: 'Codex reported no limits. Run `codex` and sign in with ChatGPT.', account };
}

module.exports = { detect, fetchSource, parseRateLimitsResult, parseRolloutLine, parseCredits };
