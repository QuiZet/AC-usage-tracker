'use strict';
// Claude subscription limits (Pro / Max / Team), read through Claude Code.
//
// Two sources, cheapest first:
//   1. ~/.claude.json `cachedUsageUtilization`, which Claude Code writes when
//      it refreshes its own usage bars. A file read, but only as fresh as the
//      last Claude Code session.
//   2. `claude --print /usage`, a client-side command that costs no tokens
//      (num_turns 0) and prints the same numbers as text.
//
// Headroom never reads Claude Code's stored credentials; the CLI makes the call.

const fs = require('node:fs');
const path = require('node:path');
const { home, findBinary, run, readJson } = require('./util');

const FIVE_HOURS = 5 * 3600;
const SEVEN_DAYS = 7 * 24 * 3600;
const CACHE_MAX_AGE_MS = 5 * 60 * 1000;

function configDir() {
  return process.env.CLAUDE_CONFIG_DIR || null;
}

function stateFile() {
  const dir = configDir();
  return dir ? path.join(dir, '.claude.json') : path.join(home, '.claude.json');
}

function account(root) {
  const oauth = root?.oauthAccount;
  if (!oauth) return null;
  const org = oauth.organizationName;
  return {
    email: oauth.emailAddress || null,
    organization: org && !/'s Organization$/.test(org) ? org : null,
  };
}

// ---- source 1: Claude Code's own cache --------------------------------------

function meterFromBucket(key, label, bucket, windowSec) {
  if (!bucket || typeof bucket.utilization !== 'number') return null;
  const resetsAt = bucket.resets_at ? Date.parse(bucket.resets_at) : NaN;
  return { key, label, usedPct: bucket.utilization, resetsAt: Number.isNaN(resetsAt) ? null : resetsAt, windowSec };
}

// The newer shape: a flat list, one entry per limit.
function metersFromLimits(limits) {
  return (Array.isArray(limits) ? limits : []).map((l) => {
    const percent = typeof l.percent_precise === 'number' ? l.percent_precise : l.percent;
    if (typeof percent !== 'number') return null;
    const resetsAt = l.resets_at ? Date.parse(l.resets_at) : NaN;
    const base = { usedPct: percent, resetsAt: Number.isNaN(resetsAt) ? null : resetsAt };
    if (l.kind === 'session') return { key: 'session', label: 'Session', windowSec: FIVE_HOURS, ...base };
    if (l.kind === 'weekly_all') return { key: 'week', label: 'Week', windowSec: SEVEN_DAYS, ...base };
    if (l.group === 'weekly') {
      const model = l.scope?.model?.display_name || l.scope_key || 'Other';
      return { key: `week_${String(l.scope_key || model).toLowerCase().replace(/[^a-z0-9]+/g, '_')}`, label: `Week · ${model}`, windowSec: SEVEN_DAYS, ...base };
    }
    return null;
  }).filter(Boolean);
}

// `maxAge` in ms. A meter whose window has already reset is dropped: its
// number belongs to a window that is over.
function parseCache(root, now = Date.now(), maxAge = CACHE_MAX_AGE_MS) {
  const cached = root?.cachedUsageUtilization;
  const util = cached?.utilization;
  if (!util || typeof cached.fetchedAtMs !== 'number') return null;
  if (now - cached.fetchedAtMs > maxAge) return null;
  // The cache outlives a login switch; it is stamped with the account it was fetched for.
  const current = root?.oauthAccount?.accountUuid;
  if (cached.accountUuid && current && cached.accountUuid !== current) return null;
  let meters = [
    meterFromBucket('session', 'Session', util.five_hour, FIVE_HOURS),
    meterFromBucket('week', 'Week', util.seven_day, SEVEN_DAYS),
    meterFromBucket('week_opus', 'Week · Opus', util.seven_day_opus, SEVEN_DAYS),
    meterFromBucket('week_sonnet', 'Week · Sonnet', util.seven_day_sonnet, SEVEN_DAYS),
  ].filter(Boolean);
  const listed = metersFromLimits(util.limits);
  // Prefer the list when it says more (it carries per-model weekly limits).
  if (listed.length > meters.length) meters = listed;
  meters = meters.filter((m) => !m.resetsAt || m.resetsAt > now);
  return meters.length ? { meters, updatedAt: cached.fetchedAtMs } : null;
}

// Pay-as-you-go spend once the plan limits are used up ("extra usage"), with
// its monthly cap. Only the cache carries it (the /usage text does not), and
// it moves slowly, so it is accepted at any age and shown with its own date.
function parseExtraUsage(root) {
  const cached = root?.cachedUsageUtilization;
  const extra = cached?.utilization?.extra_usage;
  if (!extra?.is_enabled || typeof extra.used_credits !== 'number') return null;
  const current = root?.oauthAccount?.accountUuid;
  if (cached.accountUuid && current && cached.accountUuid !== current) return null;
  const scale = 10 ** (typeof extra.decimal_places === 'number' ? extra.decimal_places : 2);
  const limit = typeof extra.monthly_limit === 'number' && extra.monthly_limit > 0 ? extra.monthly_limit / scale : null;
  const used = extra.used_credits / scale;
  return {
    label: 'Extra usage', unit: extra.currency || 'USD', period: 'month', used, limit,
    usedPct: limit ? Math.min(100, (used / limit) * 100) : null,
    reached: Boolean(extra.spend_limit_reached), resetsAt: null,
    asOf: typeof cached.fetchedAtMs === 'number' ? cached.fetchedAtMs : null,
  };
}

// ---- source 2: `claude --print /usage` --------------------------------------

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

// Offset in ms of `timeZone` from UTC at instant `at`.
function zoneOffset(timeZone, at) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    }).formatToParts(new Date(at));
    const v = Object.fromEntries(parts.map((p) => [p.type, Number(p.value)]));
    return Date.UTC(v.year, v.month - 1, v.day, v.hour, v.minute, v.second) - Math.floor(at / 1000) * 1000;
  } catch { return null; }
}

// "Dec 17, 6:30am (UTC)" / "Jul 4 at 3am (Europe/London)" / "6:30am (UTC)" -> epoch ms.
// The CLI omits the year (and the date, for a reset later today), so pick the
// candidate nearest to now and reject anything implausibly far away.
function parseResetsAt(raw, now = Date.now()) {
  const m = /^(?:([A-Za-z]{3})[a-z]*\.? (\d{1,2})(?:,| at)? )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?: \(([^)]+)\))?$/i
    .exec(String(raw).trim());
  if (!m) return null;
  const [, mon, day, h, min, ampm, tzName] = m;
  let hour = Number(h) % 12;
  if (ampm.toLowerCase() === 'pm') hour += 12;
  const minute = Number(min || 0);
  const tz = tzName || Intl.DateTimeFormat().resolvedOptions().timeZone;

  const toInstant = (y, mo, d) => {
    const wall = Date.UTC(y, mo, d, hour, minute);
    const off = zoneOffset(tz, wall);
    if (off === null) return null;
    // One refinement handles a DST change between the guess and the answer.
    const off2 = zoneOffset(tz, wall - off);
    return wall - (off2 ?? off);
  };

  const candidates = [];
  if (mon) {
    const month = MONTHS[mon.toLowerCase()];
    if (month === undefined) return null;
    const year = new Date(now).getUTCFullYear();
    for (const y of [year - 1, year, year + 1]) candidates.push(toInstant(y, month, Number(day)));
  } else {
    // Time only: the next occurrence of that wall-clock time in the zone.
    const off = zoneOffset(tz, now) ?? 0;
    const local = new Date(now + off);
    for (const add of [0, 1]) {
      candidates.push(toInstant(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + add));
    }
    const next = candidates.filter((c) => c !== null && c > now - 60000).sort((a, b) => a - b)[0];
    return next ?? null;
  }
  const best = candidates.filter((c) => c !== null)
    .sort((a, b) => Math.abs(a - now) - Math.abs(b - now))[0];
  if (best == null || Math.abs(best - now) > 60 * 24 * 3600 * 1000) return null;
  return best;
}

// "Current session: 49% used · 2h 40m of 5h · resets Dec 17, 6:30am (UTC)"
// "Current week (all models): 9% used · day 5 of 7 · resets Dec 20, 4am (UTC)"
// "Current week (Fable): 16% used"                    <- no reset on an idle bucket
const LINE = /^Current (.+?): (\d+(?:\.\d+)?)% used(?: · (.+))?$/;

// Anything else that reads "<name> ... N% used|left": other Claude Code
// versions word and decorate these lines differently.
const LOOSE = /^[^A-Za-z0-9]*(?:Current\s+)?([A-Za-z][^:%]*?)\s*[:\-–|]?\s*[^A-Za-z0-9%]*(\d+(?:\.\d+)?)\s*%\s*(used|left|remaining)\b(.*)$/i;
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

function describe(name) {
  const n = name.trim().toLowerCase();
  if (/session|5.?h/.test(n)) return { key: 'session', label: 'Session', windowSec: FIVE_HOURS };
  if (/week|7.?d/.test(n)) {
    const scope = /\((.+)\)/.exec(name)?.[1] || 'all models';
    const model = scope.replace(/ only$/i, '');
    const all = /^all/i.test(scope);
    return {
      key: all ? 'week' : `week_${model.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
      label: all ? 'Week' : `Week · ${model}`, windowSec: SEVEN_DAYS,
    };
  }
  return null;
}

function parseUsageText(text, now = Date.now()) {
  const meters = [];
  const seen = new Set();
  for (const rawLine of String(text).replace(ANSI, '').split('\n')) {
    const line = rawLine.trim();
    let name; let pct; let tail;
    const strict = LINE.exec(line);
    if (strict) {
      [, name, pct, tail] = strict;
    } else {
      const loose = LOOSE.exec(line);
      if (!loose) continue;
      name = loose[1]; tail = loose[4];
      pct = /used/i.test(loose[3]) ? loose[2] : String(100 - Number(loose[2]));
    }
    const what = describe(name);
    if (!what || seen.has(what.key)) continue;
    seen.add(what.key);
    const resets = /resets?\s+(?:at\s+|on\s+)?(.+?)\s*$/i.exec((tail || '').split(' · ').find((part) => /^\s*resets?\b/i.test(part)) || '');
    meters.push({ ...what, usedPct: Number(pct), resetsAt: resets ? parseResetsAt(resets[1], now) : null });
  }
  return meters;
}

// The first thing Claude Code actually said, for an error the user can act on.
function firstLine(text) {
  const line = String(text).replace(ANSI, '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  return line.length > 110 ? `${line.slice(0, 110)}…` : line;
}

function probeDir(dataDir) {
  const dir = path.join(dataDir, 'claude-probe');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Every `claude --print` leaves a session file behind; at one probe every few
// minutes that would bury the user's real sessions in `claude --resume`.
function removeProbeSession(cwd, sessionId) {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId || '')) return;
  const projects = path.join(configDir() || path.join(home, '.claude'), 'projects');
  const encoded = cwd.replace(/[^a-zA-Z0-9]/g, '-');
  const dir = path.join(projects, encoded);
  try {
    fs.rmSync(path.join(dir, `${sessionId}.jsonl`), { force: true });
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch { /* nothing to clean */ }
}

// Claude Code answered /usage without plan limits. Ask it how it is signed in
// so the message says what to do about it.
function explainNoLimits(resultText, status, version) {
  const costOnly = /Estimated cost|Total duration \(API\)/i.test(resultText);
  if (status && status.loggedIn === false) return 'Claude Code is signed out. Run `claude` and log in with your Claude account.';
  if (status && status.authMethod && status.authMethod !== 'claude.ai') {
    return 'Claude Code on this computer is signed in for API billing, not with your Claude plan, so it has no plan limits to report. In a terminal run `claude /login` and choose your Claude account.';
  }
  if (status?.apiKeySource || (!status && /api key|console/i.test(resultText))) {
    return 'Claude Code is using an API key, which has no plan limits. Remove ANTHROPIC_API_KEY from your shell setup, or run `claude /login` and choose your Claude account.';
  }
  if (costOnly) {
    return `Claude Code${version ? ` ${version}` : ''} answered with session cost instead of plan limits. Update it with \`claude update\`, and check \`claude /login\` uses your Claude account.`;
  }
  const said = firstLine(resultText);
  return `Claude Code gave no plan limits${said ? `. It said: “${said}”` : '.'}`;
}

async function whyNoLimits(bin, resultText, cwd) {
  const [statusOut, versionOut] = await Promise.all([
    run(bin, ['auth', 'status', '--json'], { timeout: 10000, cwd }),
    run(bin, ['--version'], { timeout: 10000, cwd }),
  ]);
  let status = null;
  try { status = JSON.parse(statusOut?.stdout || ''); } catch { /* older CLI: no such command */ }
  const version = /\d+\.\d+\.\d+/.exec(versionOut?.stdout || '')?.[0] || null;
  return explainNoLimits(resultText, status, version);
}

let strictMcp = true; // latched off for a `claude` too old to know the flag

async function probeCli(bin, dataDir) {
  const cwd = probeDir(dataDir);
  const args = (strict) => ['--print', ...(strict ? ['--strict-mcp-config'] : []), '--output-format', 'json', '/usage'];
  let out = await run(bin, args(strictMcp), { timeout: 45000, cwd });
  if (strictMcp && out && !out.stdout.trim()) {
    const retry = await run(bin, args(false), { timeout: 45000, cwd });
    if (retry?.stdout.trim()) { strictMcp = false; out = retry; }
  }
  if (!out) return { error: 'Claude Code did not answer in time.' };
  let envelope;
  try { envelope = JSON.parse(out.stdout); } catch { return { error: 'Could not read Claude Code\'s usage output.' }; }
  removeProbeSession(cwd, envelope.session_id);
  if (typeof envelope.result !== 'string') return { error: 'Claude Code returned no usage.' };
  if (/not logged in|please run \/login/i.test(envelope.result)) return { error: 'Claude Code is signed out. Run `claude` and log in.' };
  const meters = parseUsageText(envelope.result);
  if (!meters.length) return { error: await whyNoLimits(bin, envelope.result, cwd) };
  return { meters };
}

// ---- public -----------------------------------------------------------------

async function detect() {
  const bin = await findBinary('claude');
  const root = readJson(stateFile());
  return {
    found: Boolean(bin),
    detail: bin ? (account(root)?.email ? `Signed in as ${account(root).email}` : 'Claude Code found') : 'Claude Code is not installed',
  };
}

async function fetchSource({ dataDir }) {
  const root = readJson(stateFile());
  const who = account(root);
  const plan = root?.oauthAccount?.seatTier || root?.oauthAccount?.organizationType || null;
  const base = { account: who, plan: prettyPlan(plan), credits: parseExtraUsage(root) };

  const cached = parseCache(root);
  if (cached) return { ...base, status: 'ok', meters: cached.meters, updatedAt: cached.updatedAt };

  // Last resort: what Claude Code itself last saved, however old, as long as
  // the windows it describes are still running.
  const saved = () => {
    const old = parseCache(root, Date.now(), 7 * 24 * 3600 * 1000);
    return old ? { ...base, status: 'ok', stale: true, meters: old.meters, updatedAt: old.updatedAt } : null;
  };

  const bin = await findBinary('claude');
  if (!bin) return saved() || { ...base, status: 'missing', error: 'Claude Code is not installed on this computer.' };
  const probed = await probeCli(bin, dataDir);
  if (probed.error) {
    const old = saved();
    return old ? { ...old, error: `${probed.error} Showing the numbers Claude Code last saved.` } : { ...base, status: 'error', error: probed.error };
  }
  return { ...base, status: 'ok', meters: probed.meters, updatedAt: Date.now() };
}

function prettyPlan(raw) {
  if (!raw) return null;
  const known = [['enterprise', 'Enterprise'], ['team', 'Team'], ['max', 'Max'], ['pro', 'Pro'], ['free', 'Free']];
  const hit = known.find(([needle]) => String(raw).toLowerCase().includes(needle));
  return hit ? hit[1] : null;
}

module.exports = { detect, fetchSource, explainNoLimits, parseUsageText, parseResetsAt, parseCache, parseExtraUsage };
