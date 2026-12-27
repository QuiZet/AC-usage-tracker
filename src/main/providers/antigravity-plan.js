'use strict';
// Google Antigravity quota.
//
// Preferred path: ask the `agy` CLI (`agy usage --json`), which uses the
// official quota command and works even when the Antigravity desktop app is
// closed.
//
// Fallback path (when `agy` is not installed): ask a running Antigravity
// language server owned by the current user on a loopback port.

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { isWin, home, findBinary, run } = require('./util');

const SERVICE = '/exa.language_server_pb.LanguageServerService/GetUserStatus';
const BODY = JSON.stringify({ metadata: { ideName: 'antigravity', extensionName: 'antigravity', ideVersion: 'unknown', locale: 'en' } });
const MAX_METERS = 6;

function dataDir() { return path.join(home, '.gemini', 'antigravity'); }

// ---- reading `agy usage --json` -----------------------------------------------

function parseWindow(windowStr, name) {
  const raw = String(windowStr || '').trim().toLowerCase();
  const text = String(name || '').trim().toLowerCase();
  if (raw === '5h' || /five\s*hour|5\s*hour/.test(text)) return { label: '5h', windowSec: 5 * 3600 };
  if (raw === 'weekly' || raw === '7d' || raw === '1w' || /week/.test(text)) return { label: 'Week', windowSec: 7 * 24 * 3600 };
  if (raw === 'daily' || raw === '24h' || raw === '1d' || /daily|24\s*hour/.test(text)) return { label: 'Day', windowSec: 24 * 3600 };
  const m = /^(\d+)\s*([mhdw])$/.exec(raw);
  if (m) {
    const mult = { m: 60, h: 3600, d: 86400, w: 7 * 86400 }[m[2]];
    return { label: `${m[1]}${m[2]}`, windowSec: Number(m[1]) * mult };
  }
  const clean = String(windowStr || name || '').replace(/\s*Limit\s*Remaining$/i, '').trim();
  return { label: clean || null, windowSec: null };
}

function parseJsonLoose(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { /* may have leading notices */ }
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try { return JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
}

function parseCliUsage(input) {
  const json = typeof input === 'string' ? parseJsonLoose(input) : input;
  if (!json || typeof json !== 'object') return null;
  if (json.status && String(json.status).toUpperCase() !== 'SUCCESS') return null;
  const payload = json.command?.data || json.data || json;
  const groups = payload?.groups || payload?.quota_groups;
  if (!Array.isArray(groups)) return null;

  const seen = new Set();
  const meters = [];
  for (const g of groups) {
    const buckets = Array.isArray(g?.buckets) ? g.buckets : [];
    if (!buckets.length) continue;
    const groupShort = String(g?.name || '').replace(/\s+Models$/i, '').trim();
    const groupMeters = [];
    for (const b of buckets) {
      if (!b || typeof b !== 'object') continue;
      const resetRaw = b.reset_time ?? b.resetTime ?? b.reset_at ?? b.resetsAt;
      const hasReset = typeof resetRaw === 'string' && resetRaw.length > 0;
      let usedPct = null;
      if (typeof b.remaining_fraction === 'number') usedPct = (1 - b.remaining_fraction) * 100;
      else if (typeof b.remainingFraction === 'number') usedPct = (1 - b.remainingFraction) * 100;
      else if (typeof b.remaining_percent === 'number') usedPct = 100 - b.remaining_percent;
      else if (typeof b.used_percent === 'number') usedPct = b.used_percent;
      else if (typeof b.usedPercent === 'number') usedPct = b.usedPercent;
      else if (hasReset) usedPct = 100;
      if (usedPct == null || Number.isNaN(usedPct)) continue;

      const win = parseWindow(b.window, b.name);
      const label = [groupShort, win.label].filter(Boolean).join(' · ') || String(b.name || b.id || 'Quota');
      const key = String(b.id || label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const resetsAt = hasReset ? Date.parse(resetRaw) : NaN;
      groupMeters.push({
        key,
        label,
        usedPct: Math.max(0, Math.min(100, usedPct)),
        resetsAt: Number.isNaN(resetsAt) ? null : resetsAt,
        windowSec: win.windowSec,
      });
    }
    groupMeters.sort((a, b) => (a.windowSec ?? Infinity) - (b.windowSec ?? Infinity));
    meters.push(...groupMeters);
  }
  if (!meters.length) return null;
  return {
    meters: meters.slice(0, MAX_METERS),
    plan: typeof payload?.plan === 'string' ? payload.plan : null,
    account: typeof payload?.email === 'string' ? { email: payload.email } : null,
    credits: null,
  };
}

async function fetchFromCli() {
  const bin = await findBinary('agy');
  if (!bin) return { bin: null };
  const out = await run(bin, ['usage', '--json'], { timeout: 15000 });
  if (!out) return { bin, reason: 'timed out running `agy usage --json`' };
  const json = parseJsonLoose(out.stdout);
  const parsed = parseCliUsage(json);
  if (parsed) return { bin, parsed, json };

  const payload = json?.command?.data || json?.data || json;
  const groups = payload?.groups || payload?.quota_groups;
  const emptyBuckets = Array.isArray(groups) && groups.every((g) => !Array.isArray(g?.buckets) || g.buckets.length === 0);
  const msg = String(json?.error || json?.response || out.stdout || '').replace(/\s+/g, ' ').trim();
  const authIssue = /sign\s*in|log\s*in|unauthenticated|not authenticated|unauthorized/i.test(msg);
  return {
    bin,
    json,
    emptyBuckets,
    authIssue,
    reason: msg ? msg.slice(0, 140) : `exit code ${out.code}`,
  };
}

// ---- fallback: finding a running Antigravity language server -------------------

// One line of `ps -axo pid=,uid=,command=` -> { pid, uid, command }.
function parsePsLine(line) {
  const m = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
  return m ? { pid: Number(m[1]), uid: Number(m[2]), command: m[3] } : null;
}

// Is this command line an Antigravity process that serves the local API?
function isAntigravity(command) {
  const exe = path.basename(command.trim().split(/\s+/)[0] || '').toLowerCase().replace(/\.exe$/, '');
  if (exe === 'agy') return true;
  return exe.startsWith('language_server') && /antigravity/i.test(command);
}

function csrfToken(command) {
  return /--csrf_token[= ]+(\S+)/.exec(command)?.[1] || null;
}

function ownProcesses(psOutput, uid) {
  return String(psOutput).split('\n').map(parsePsLine)
    .filter((p) => p && p.uid === uid && isAntigravity(p.command))
    .map((p) => ({ pid: p.pid, csrf: csrfToken(p.command) }));
}

// For --diagnose: the program and its flag names, never the values (one is a secret).
function describeCommand(command) {
  const parts = command.trim().split(/\s+/);
  const flags = parts.slice(1).filter((x) => x.startsWith('-')).map((x) => x.split('=')[0]);
  return `${path.basename(parts[0])} ${[...new Set(flags)].join(' ')}`.trim();
}

// `lsof -Fpn` output -> Map(pid -> [loopback ports]).
function parseLsof(output) {
  const ports = new Map();
  let pid = null;
  for (const line of String(output).split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    const m = line[0] === 'n' && /^n(?:127\.0\.0\.1|\[::1\]|localhost):(\d+)$/.exec(line);
    if (m && pid != null) ports.set(pid, [...new Set([...(ports.get(pid) || []), Number(m[1])])]);
  }
  return ports;
}

// `ss -ltnpH` output -> Map(pid -> [loopback ports]).
function parseSs(output) {
  const ports = new Map();
  for (const line of String(output).split('\n')) {
    const port = /\s(?:127\.0\.0\.1|\[::1\]):(\d+)\s/.exec(line)?.[1];
    if (!port) continue;
    for (const m of line.matchAll(/pid=(\d+)/g)) {
      const pid = Number(m[1]);
      ports.set(pid, [...new Set([...(ports.get(pid) || []), Number(port)])]);
    }
  }
  return ports;
}

async function unixTargets() {
  const ps = await run('ps', ['-axo', 'pid=,uid=,command='], { timeout: 8000 });
  const procs = ownProcesses(ps?.stdout || '', os.userInfo().uid);
  if (!procs.length) return [];
  let ports = new Map();
  const lsof = await run(fs.existsSync('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof',
    ['-nP', '-a', '-p', procs.map((p) => p.pid).join(','), '-iTCP', '-sTCP:LISTEN', '-Fpn'], { timeout: 8000 });
  if (lsof?.stdout) ports = parseLsof(lsof.stdout);
  if (!ports.size) {
    const ss = await run('ss', ['-ltnpH'], { timeout: 8000 });
    if (ss?.stdout) ports = parseSs(ss.stdout);
  }
  return procs.flatMap((p) => (ports.get(p.pid) || []).map((port) => ({ port, csrf: p.csrf, pid: p.pid })));
}

// Windows: processes in this login session only, with the ports they listen on.
const WIN_SCRIPT = [
  '$s=(Get-Process -Id $PID).SessionId;',
  "Get-CimInstance Win32_Process | Where-Object { $_.SessionId -eq $s -and ($_.Name -eq 'agy.exe' -or $_.Name -like 'language_server*') } | ForEach-Object {",
  '  $ports=@(Get-NetTCPConnection -State Listen -OwningProcess $_.ProcessId -ErrorAction SilentlyContinue | Where-Object { $_.LocalAddress -eq "127.0.0.1" -or $_.LocalAddress -eq "::1" } | Select-Object -ExpandProperty LocalPort);',
  '  [pscustomobject]@{ name=$_.Name; command=$_.CommandLine; ports=$ports }',
  '} | ConvertTo-Json -Compress -Depth 3',
].join(' ');

function parseWindows(output) {
  let rows;
  try { rows = JSON.parse(String(output).trim() || '[]'); } catch { return []; }
  return (Array.isArray(rows) ? rows : [rows])
    .filter((r) => r && isAntigravity(`${r.name} ${r.command || ''}`))
    .flatMap((r) => [].concat(r.ports || []).map((port) => ({ port: Number(port), csrf: csrfToken(r.command || '') })));
}

async function windowsTargets() {
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_SCRIPT], { timeout: 12000 });
  return parseWindows(out?.stdout || '');
}

function targets() { return isWin ? windowsTargets() : unixTargets(); }

// ---- asking the local server ---------------------------------------------------

// Loopback only. The app's server uses a self-signed certificate, so the TLS
// attempt does not verify it; the address is fixed to loopback.
// Resolves { status, body } or { failure: 'refused' | 'timeout' | ... }.
function postHost(host, secure, port, csrf) {
  return new Promise((resolve) => {
    const req = (secure ? https : http).request({
      host, port, path: SERVICE, method: 'POST', timeout: 4000,
      rejectUnauthorized: false,
      headers: {
        'Content-Type': 'application/json', 'Connect-Protocol-Version': '1',
        'Content-Length': Buffer.byteLength(BODY), ...(csrf ? { 'X-Codeium-Csrf-Token': csrf } : {}),
      },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { if (body.length < 4e6) body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (err) => resolve({ failure: err.code === 'ECONNREFUSED' ? 'refused' : err.message === 'timeout' ? 'timeout' : (err.code || 'failed') }));
    req.end(BODY);
  });
}

async function post(secure, port, csrf) {
  const res = await postHost('127.0.0.1', secure, port, csrf);
  if (res.failure === 'refused') return postHost('::1', secure, port, csrf);
  return res;
}

// ---- reading the local server answer ------------------------------------------

function parseCredits(label, available, monthly, now) {
  if (typeof available !== 'number' || typeof monthly !== 'number' || monthly <= 0) return null;
  const used = Math.max(0, monthly - available);
  return {
    label, unit: 'credits', period: 'Monthly', used, limit: monthly, remaining: Math.max(0, available),
    usedPct: Math.min(100, (used / monthly) * 100), reached: available <= 0, resetsAt: null, asOf: now,
  };
}

function parseUserStatus(json, now = Date.now()) {
  const status = json?.userStatus;
  if (!status) return null;
  const configs = status.cascadeModelConfigData?.clientModelConfigs;
  const seen = new Set();
  const meters = (Array.isArray(configs) ? configs : []).map((c) => {
    const remaining = c?.quotaInfo?.remainingFraction;
    // A model with no remainingFraction at all has used its whole allowance
    // when a reset time is given; otherwise it has no quota to show.
    const hasReset = typeof c?.quotaInfo?.resetTime === 'string';
    if (typeof c?.label !== 'string' || (typeof remaining !== 'number' && !hasReset)) return null;
    const resetsAt = hasReset ? Date.parse(c.quotaInfo.resetTime) : NaN;
    const usedPct = Math.max(0, Math.min(100, (1 - (typeof remaining === 'number' ? remaining : 0)) * 100));
    const key = c.label.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    if (seen.has(key)) return null;
    seen.add(key);
    return { key, label: c.label, usedPct, resetsAt: Number.isNaN(resetsAt) ? null : resetsAt, windowSec: null };
  }).filter(Boolean);
  if (!meters.length) return null;
  meters.sort((a, b) => b.usedPct - a.usedPct);
  const plan = status.planStatus;
  const info = plan?.planInfo;
  return {
    meters: meters.slice(0, MAX_METERS),
    plan: info?.planName || null,
    account: status.email ? { email: status.email } : null,
    credits: parseCredits('Prompt credits', plan?.availablePromptCredits, info?.monthlyPromptCredits, now),
  };
}

// ---- source -----------------------------------------------------------------------

async function detect() {
  if (await findBinary('agy')) return { found: true, detail: 'Antigravity CLI found' };
  const running = (await targets().catch(() => [])).length > 0;
  if (running) return { found: true, detail: 'Antigravity is running' };
  const installed = fs.existsSync(dataDir());
  return {
    found: installed,
    detail: installed ? 'Antigravity found. Open it or install the `agy` CLI to read your quota' : 'Antigravity is not installed',
  };
}

async function fetchSource() {
  const cli = await fetchFromCli();
  if (cli.parsed) return { status: 'ok', ...cli.parsed, updatedAt: Date.now() };

  const found = await targets();
  let answered = false;
  const seen = new Set();
  for (const { port, csrf } of found) {
    for (const secure of [false, true]) {
      const res = await post(secure, port, csrf);
      seen.add(res.status ? `HTTP ${res.status}` : res.failure);
      if (res.status !== 200) continue;
      answered = true;
      let parsed = null;
      try { parsed = parseUserStatus(JSON.parse(res.body)); } catch { /* not the answer we know */ }
      if (parsed) return { status: 'ok', ...parsed, updatedAt: Date.now() };
    }
  }

  if (cli.bin) {
    if (cli.authIssue) return { status: 'error', error: 'Sign in to Antigravity (or run `agy login`), then refresh.' };
    if (cli.emptyBuckets) return { status: 'error', error: 'Antigravity reported no quota limits for this account.' };
    return { status: 'error', error: `Could not read Antigravity quota (${cli.reason}). Run \`headroom --diagnose\` for details.` };
  }
  if (!found.length) return { status: 'error', error: 'Antigravity is not running. Open it (or install the `agy` CLI) and refresh.' };
  const detail = [...seen].filter(Boolean).slice(0, 4).join(', ');
  return {
    status: 'error',
    error: answered ? 'Antigravity answered, but not with quota numbers Headroom understands. Run `headroom --diagnose` and report what it prints.'
      : `Antigravity is running but would not give its quota (${detail || 'no reply'}). Run \`headroom --diagnose\` and report what it prints.`,
  };
}

// A report safe to paste: no token values, no account details, no quota bodies.
async function diagnose() {
  const lines = [];
  const cli = await fetchFromCli();
  if (cli.bin) {
    const ver = await run(cli.bin, ['--version'], { timeout: 5000 });
    lines.push(`agy CLI: ${cli.bin} (${(ver?.stdout || '').trim() || 'unknown version'})`);
    if (cli.parsed) {
      lines.push(`  agy usage --json: readable (${cli.parsed.meters.length} meters: ${cli.parsed.meters.map((m) => m.label).join(', ')})`);
    } else {
      lines.push(`  agy usage --json: NOT readable (${cli.reason || 'no output'})`);
    }
  } else {
    lines.push('agy CLI: not found');
  }

  if (!isWin) {
    const ps = await run('ps', ['-axo', 'pid=,uid=,command='], { timeout: 8000 });
    const mine = String(ps?.stdout || '').split('\n').map(parsePsLine)
      .filter((p) => p && p.uid === os.userInfo().uid && /agy|antigravity|language_server/i.test(p.command));
    lines.push(`processes mentioning Antigravity: ${mine.length}`);
    for (const p of mine) lines.push(`  pid ${p.pid} ${isAntigravity(p.command) ? '[used]' : '[ignored]'} ${describeCommand(p.command)}`);
  }
  const found = await targets();
  lines.push(`ports to ask: ${found.length}`);
  for (const { port, csrf, pid } of found) {
    for (const secure of [false, true]) {
      const res = await post(secure, port, csrf);
      let note = res.failure || `HTTP ${res.status}`;
      if (res.status === 200) {
        try {
          const json = JSON.parse(res.body);
          const status = json.userStatus || {};
          const configs = status.cascadeModelConfigData?.clientModelConfigs;
          note += ` keys=[${Object.keys(json)}] userStatus=[${Object.keys(status)}] models=${Array.isArray(configs) ? configs.length : 'none'}`;
          if (Array.isArray(configs) && configs[0]) note += ` model keys=[${Object.keys(configs[0])}] quota keys=[${Object.keys(configs[0].quotaInfo || {})}]`;
          note += parseUserStatus(json) ? ' -> readable' : ' -> NOT readable';
        } catch { note += ' (not JSON)'; }
      } else if (res.body) {
        note += ` ${res.body.replace(/\s+/g, ' ').slice(0, 160)}`;
      }
      lines.push(`  ${pid ? `pid ${pid} ` : ''}port ${port} ${secure ? 'https' : 'http '} token=${csrf ? 'yes' : 'no'}: ${note}`);
    }
  }
  return lines.join('\n');
}

module.exports = {
  detect, fetchSource, diagnose, parseCliUsage, parseUserStatus, ownProcesses, isAntigravity, csrfToken, parseLsof, parseSs, parseWindows,
};
