'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const claude = require('../src/main/providers/claude-plan');
const chatgpt = require('../src/main/providers/chatgpt-plan');
const gemini = require('../src/main/providers/gemini-plan');
const api = require('../src/main/providers/api-spend');
const { pace, headline } = require('../src/main/engine');

const at = (iso) => Date.parse(iso);

test('claude: parses /usage text as printed by Claude Code (Dec 2026)', () => {
  const text = [
    'You are currently using your subscription to power your Claude Code usage',
    '',
    'Current session: 49% used · 2h 40m of 5h · resets Dec 17, 6:30am (UTC)',
    'Current week (all models): 9% used · day 5 of 7 · resets Dec 20, 4am (UTC)',
    'Current week (Fable): 16% used · resets Dec 20, 4am (UTC)',
    '',
    'Last 24h · 159 requests · 2 sessions',
    '  74%  Start fresh when you switch tasks · run /clear',
  ].join('\n');
  const meters = claude.parseUsageText(text, at('2026-12-17T04:10:00Z'));
  assert.deepEqual(meters.map((m) => [m.key, m.label, m.usedPct]), [
    ['session', 'Session', 49], ['week', 'Week', 9], ['week_fable', 'Week · Fable', 16],
  ]);
  assert.equal(meters[0].resetsAt, at('2026-12-17T06:30:00Z'));
  assert.equal(meters[0].windowSec, 5 * 3600);
  assert.equal(meters[1].resetsAt, at('2026-12-20T04:00:00Z'));
});

test('claude: older "at" format, zones, missing reset, year rollover', () => {
  const now = at('2026-06-30T12:00:00Z');
  assert.equal(claude.parseResetsAt('Jul 4 at 3am (Europe/London)', now), at('2026-07-04T02:00:00Z'));
  assert.equal(claude.parseResetsAt('Jun 30 at 6:50pm (America/New_York)', now), at('2026-06-30T22:50:00Z'));
  assert.equal(claude.parseResetsAt('Jan 2 at 1am (UTC)', at('2026-12-31T20:00:00Z')), at('2027-01-02T01:00:00Z'));
  assert.equal(claude.parseResetsAt('6:30pm (UTC)', now), at('2026-06-30T18:30:00Z'));
  assert.equal(claude.parseResetsAt('9am (UTC)', now), at('2026-07-01T09:00:00Z'));
  assert.equal(claude.parseResetsAt('sometime soon', now), null);
  const [m] = claude.parseUsageText('Current week (Sonnet only): 0% used', now);
  assert.deepEqual([m.key, m.label, m.usedPct, m.resetsAt], ['week_sonnet', 'Week · Sonnet', 0, null]);
});

test('claude: cache is used only when fresh and for the current account', () => {
  const now = at('2026-09-17T10:00:00Z');
  const root = (over = {}) => ({
    oauthAccount: { accountUuid: 'a' },
    cachedUsageUtilization: {
      fetchedAtMs: now - 60_000, accountUuid: 'a',
      utilization: { five_hour: { utilization: 31, resets_at: '2026-09-17T11:20:00.147737+00:00' }, seven_day: null },
      ...over,
    },
  });
  const ok = claude.parseCache(root(), now);
  assert.equal(ok.meters.length, 1);
  assert.equal(ok.meters[0].usedPct, 31);
  assert.equal(ok.meters[0].resetsAt, at('2026-09-17T11:20:00.147Z'));
  assert.equal(claude.parseCache(root({ fetchedAtMs: now - 3_600_000 }), now), null);
  assert.equal(claude.parseCache(root({ accountUuid: 'someone-else' }), now), null);
  assert.equal(claude.parseCache({}, now), null);
});

test('chatgpt: app-server result, shortest window first', () => {
  const parsed = chatgpt.parseRateLimitsResult({
    rateLimits: {
      primary: { usedPercent: 19, windowDurationMins: 10080, resetsAt: 1797982363 },
      secondary: { usedPercent: 44, windowDurationMins: 300, resetsAt: 1797486755 },
      planType: 'team',
    },
  });
  assert.deepEqual(parsed.meters.map((m) => [m.key, m.usedPct]), [['session', 44], ['week', 19]]);
  assert.equal(parsed.meters[0].resetsAt, 1797486755000);
  assert.equal(parsed.plan, 'team');
  assert.equal(chatgpt.parseRateLimitsResult({}), null);
});

test('chatgpt: rollout line drops windows that have already reset', () => {
  const line = JSON.stringify({ payload: { rate_limits: {
    primary: { used_percent: 12.5, window_minutes: 300, resets_at: 1000 },
    secondary: { used_percent: 40, window_minutes: 10080, resets_at: 5000 },
    plan_type: 'plus',
  } } });
  const parsed = chatgpt.parseRolloutLine(line, 2000 * 1000);
  assert.deepEqual(parsed.meters.map((m) => m.key), ['week']);
  assert.equal(chatgpt.parseRolloutLine(line, 9000 * 1000), null);
  assert.equal(chatgpt.parseRolloutLine('not json'), null);
});

test('gemini: one meter per model, tightest bucket, most used first', () => {
  const meters = gemini.parseBuckets([
    { modelId: 'gemini-2.5-flash', remainingFraction: 0.9, resetTime: '2026-12-18T00:00:00Z' },
    { modelId: 'gemini-2.5-pro', remainingFraction: 0.25, resetTime: '2026-12-18T00:00:00Z', tokenType: 'REQUESTS' },
    { modelId: 'gemini-2.5-pro', remainingFraction: 0.6, tokenType: 'TOKENS' },
    { modelId: 'broken' },
  ]);
  assert.deepEqual(meters.map((m) => [m.label, Math.round(m.usedPct)]), [['2.5 Pro', 75], ['2.5 Flash', 10]]);
  assert.equal(meters[0].resetsAt, at('2026-12-18T00:00:00Z'));
});

test('anthropic: cents strings become dollars per day', () => {
  const spend = api.parseAnthropicRows([
    { starting_at: '2026-12-16T00:00:00Z', cost: { amount: '1250.000000' } },
    { starting_at: '2026-12-17T00:00:00Z', cost: { amount: '300.500000' } },
    { starting_at: '2026-12-17T00:00:00Z', cost: { amount: '99.500000' } },
  ], new Date('2026-12-17T10:00:00Z'));
  assert.equal(spend.today, 4);
  assert.equal(spend.month, 16.5);
  assert.deepEqual(spend.daily.map((d) => d.date), ['2026-12-16', '2026-12-17']);
});

test('openai: sums results inside each daily bucket', () => {
  const spend = api.parseOpenAiBuckets([
    { start_time: at('2026-12-17T00:00:00Z') / 1000, results: [{ amount: { value: 1.5 } }, { amount: { value: 0.25 } }] },
    { start_time: at('2026-12-01T00:00:00Z') / 1000, results: [] },
  ], new Date('2026-12-17T10:00:00Z'));
  assert.equal(spend.today, 1.75);
  assert.equal(spend.month, 1.75);
});

test('openrouter: account credits win over the per-key limit', () => {
  const key = { usage: 12, usage_daily: 0.4, usage_monthly: 9, limit: 20, limit_remaining: 8, is_free_tier: false };
  const withCredits = api.parseOpenRouter(key, { total_credits: 50, total_usage: 12 });
  assert.deepEqual(withCredits.balance, { remaining: 38, total: 50, scope: 'account' });
  assert.equal(withCredits.spend.today, 0.4);
  assert.equal(withCredits.spend.month, 9);
  assert.deepEqual(api.parseOpenRouter(key, null).balance, { remaining: 8, total: 20, scope: 'key' });
  assert.equal(api.parseOpenRouter({ usage: 3, limit: null }, null).balance, null);
});

test('engine: pace and headline', () => {
  const now = 10 * 3600 * 1000;
  const hour = 3600 * 1000;
  // 60% used with half the 5h window gone: on course for 120%.
  assert.equal(pace({ usedPct: 60, windowSec: 5 * 3600, resetsAt: now + 2.5 * hour }, now), 1.2);
  assert.equal(pace({ usedPct: 60, windowSec: 5 * 3600, resetsAt: now + 4.9 * hour }, now), null);
  assert.equal(pace({ usedPct: 60, windowSec: null, resetsAt: null }, now), null);
  assert.equal(headline([{ key: 'a', usedPct: 10 }, { key: 'b', usedPct: 80 }]).key, 'b');
  assert.equal(headline([]), null);
});

test('claude: extra usage comes from the cache at any age, in dollars', () => {
  const root = { oauthAccount: { accountUuid: 'a' }, cachedUsageUtilization: { fetchedAtMs: 1000, accountUuid: 'a', utilization: {
    extra_usage: { is_enabled: true, monthly_limit: 320000, used_credits: 79531, currency: 'USD', decimal_places: 2, spend_limit_reached: false },
  } } };
  const c = claude.parseExtraUsage(root);
  assert.deepEqual([c.used, c.limit, c.unit, c.asOf, c.reached], [795.31, 3200, 'USD', 1000, false]);
  assert.equal(Math.round(c.usedPct * 10) / 10, 24.9);
  root.cachedUsageUtilization.utilization.extra_usage.is_enabled = false;
  assert.equal(claude.parseExtraUsage(root), null);
  assert.equal(claude.parseExtraUsage({}), null);
});

test('chatgpt: workspace credit allowance', () => {
  const limits = { credits: { hasCredits: true, unlimited: false, balance: null },
    individualLimit: { limit: '3125', used: '477.1297889947891', remainingPercent: 85, resetsAt: 1798761600 }, spendControlReached: false };
  const c = chatgpt.parseCredits(limits);
  assert.deepEqual([c.limit, Math.round(c.used), Math.round(c.usedPct), c.resetsAt, c.unit], [3125, 477, 15, 1798761600000, 'credits']);
  assert.equal(chatgpt.parseCredits({ credits: { hasCredits: true, balance: '40' } }).remaining, 40);
  assert.equal(chatgpt.parseCredits({ credits: { hasCredits: false, balance: null }, individualLimit: null }), null);
});

test('store: several keys per connection, and migration from one key', () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const { Store } = require('../src/main/store');
  const safeStorage = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => b.toString().slice(4) };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-test-'));
  const old = Buffer.from('enc:sk-old').toString('base64');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ connected: { 'claude-plan': true, openrouter: true }, keys: { openrouter: old } }));
  const store = new Store({ dir, safeStorage });
  assert.equal(store.getKey('openrouter#1'), 'sk-old');
  const second = store.addAccount('openrouter', 'sk-new');
  assert.equal(second, 'openrouter#2');
  assert.equal(store.hasKey('openrouter', 'sk-new'), true);
  assert.deepEqual(store.instances(['claude-plan', 'openrouter']).map((i) => [i.instanceId, i.label]),
    [['claude-plan', ''], ['openrouter#1', ''], ['openrouter#2', 'Key 2']]);
  store.disconnect('openrouter#1');
  assert.equal(store.isConnected('openrouter#1'), false);
  assert.equal(store.addAccount('openrouter', 'sk-third', 'Work'), 'openrouter#3');
  const reloaded = new Store({ dir, safeStorage });
  assert.deepEqual(reloaded.accountsOf('openrouter').map((a) => a.label), ['Key 2', 'Work']);
  assert.equal(reloaded.getKey('openrouter#3'), 'sk-third');
  fs.rmSync(dir, { recursive: true });
});

test('claude: other wordings of the usage lines still parse', () => {
  const now = at('2026-12-17T04:10:00Z');
  const text = ['Session usage', '  \u001b[1mCurrent session\u001b[0m  ████░░  41% used · resets 6:30am (UTC)',
    'Weekly (all models) - 72% left', '  75%  Start fresh when you switch tasks · run /clear', 'Top skills: /x 6%'].join('\n');
  const meters = claude.parseUsageText(text, now);
  assert.deepEqual(meters.map((m) => [m.key, m.usedPct]), [['session', 41], ['week', 28]]);
  assert.equal(meters[0].resetsAt, at('2026-12-17T06:30:00Z'));
  assert.deepEqual(claude.parseUsageText('Nothing to see\n 75%  a tip', now), []);
});

test('claude: an old cache still serves windows that have not reset, including the limits list', () => {
  const now = at('2026-12-17T05:00:00Z');
  const root = { oauthAccount: { accountUuid: 'a' }, cachedUsageUtilization: { fetchedAtMs: now - 3 * 3600 * 1000, accountUuid: 'a', utilization: {
    five_hour: { utilization: 90, resets_at: '2026-12-17T04:00:00+00:00' },
    seven_day: { utilization: 18, resets_at: '2026-12-20T04:00:00+00:00' },
    limits: [
      { kind: 'session', group: 'session', percent: 90, resets_at: '2026-12-17T04:00:00+00:00' },
      { kind: 'weekly_all', group: 'weekly', percent: 18, percent_precise: 17.5, resets_at: '2026-12-20T04:00:00+00:00' },
      { kind: 'weekly_scoped', group: 'weekly', percent: 35, resets_at: '2026-12-20T04:00:00+00:00', scope: { model: { display_name: 'Fable' } }, scope_key: 'fable' },
    ],
  } } };
  assert.equal(claude.parseCache(root, now), null);
  const old = claude.parseCache(root, now, 7 * 24 * 3600 * 1000);
  assert.deepEqual(old.meters.map((m) => [m.key, m.label, m.usedPct]), [['week', 'Week', 17.5], ['week_fable', 'Week · Fable', 35]]);
});

test('claude: says why there are no plan limits', () => {
  const cost = 'Estimated cost:        $0.0000\nTotal duration (API):  0s\nUsage:                 0 input, 0 output';
  assert.match(claude.explainNoLimits(cost, { loggedIn: true, authMethod: 'console' }, '2.1.330'), /API billing/);
  assert.match(claude.explainNoLimits(cost, { loggedIn: false }, null), /signed out/);
  assert.match(claude.explainNoLimits(cost, { loggedIn: true, authMethod: 'claude.ai' }, '2.1.330'), /2\.1\.330 answered with session cost.*claude update/);
  assert.match(claude.explainNoLimits(cost, null, null), /session cost/);
  assert.match(claude.explainNoLimits('Something odd', null, null), /It said: “Something odd”/);
  assert.deepEqual(claude.parseUsageText(cost), []);
});

test('antigravity: only my own processes, their ports, and the quota answer', () => {
  const ag = require('../src/main/providers/antigravity-plan');
  const ps = [
    '  101  1000 agy --dangerously-skip-permissions',
    '  102  2000 /home/other/.local/bin/agy remote-control serve',
    '  103  1000 /Applications/Antigravity.app/Contents/Resources/bin/language_server_macos_arm --app_data_dir antigravity --csrf_token abc-123 --x',
    '  104  1000 /opt/windsurf/language_server_linux_x64 --app_data_dir windsurf',
    '  105  1000 node /usr/bin/agy-helper',
  ].join('\n');
  assert.deepEqual(ag.ownProcesses(ps, 1000), [{ pid: 101, csrf: null }, { pid: 103, csrf: 'abc-123' }]);
  assert.deepEqual([...ag.parseLsof('p101\nf12\nn127.0.0.1:41001\nf13\nn127.0.0.1:41002\np103\nn*:5000\nn[::1]:6000')],
    [[101, [41001, 41002]], [103, [6000]]]);
  assert.deepEqual([...ag.parseSs('LISTEN 0 4096 127.0.0.1:41001 0.0.0.0:* users:(("agy",pid=101,fd=12))\nLISTEN 0 4096 0.0.0.0:22 0.0.0.0:*')],
    [[101, [41001]]]);
  assert.deepEqual(ag.parseWindows(JSON.stringify({ name: 'agy.exe', command: 'agy.exe', ports: [41001] })), [{ port: 41001, csrf: null }]);

  const now = at('2026-12-27T10:00:00Z');
  const parsed = ag.parseUserStatus({ userStatus: {
    email: 'you@example.com',
    planStatus: { availablePromptCredits: 400, planInfo: { planName: 'Pro', monthlyPromptCredits: 500 } },
    cascadeModelConfigData: { clientModelConfigs: [
      { label: 'Gemini 3 Pro', quotaInfo: { remainingFraction: 0.6, resetTime: '2026-12-27T15:00:00Z' } },
      { label: 'Claude Opus', quotaInfo: { resetTime: '2026-12-27T12:00:00Z' } },
      { label: 'No quota model' },
    ] },
  } }, now);
  assert.deepEqual(parsed.meters.map((m) => [m.label, Math.round(m.usedPct), m.resetsAt]),
    [['Claude Opus', 100, at('2026-12-27T12:00:00Z')], ['Gemini 3 Pro', 40, at('2026-12-27T15:00:00Z')]]);
  assert.equal(parsed.plan, 'Pro');
  assert.equal(parsed.credits.remaining, 400);
  assert.equal(parsed.credits.usedPct, 20);
  assert.equal(ag.parseUserStatus({ userStatus: { cascadeModelConfigData: { clientModelConfigs: [] } } }), null);
});

test('antigravity: parses `agy usage --json` output with 5h before weekly', () => {
  const ag = require('../src/main/providers/antigravity-plan');
  const cliJson = {
    conversation_id: '',
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.75, reset_time: '2027-01-03T04:18:54Z' },
              { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.4, reset_time: '2026-12-27T09:18:54Z' },
            ],
          },
          {
            name: 'Third-Party Models',
            buckets: [],
          },
          {
            name: 'Claude & GPT Models',
            buckets: [
              { id: 'third-party-5h', name: 'Five Hour Limit Remaining', window: '5h', reset_time: '2026-12-27T10:00:00Z' },
            ],
          },
        ],
      },
    },
  };
  const parsed = ag.parseCliUsage(cliJson);
  assert.deepEqual(parsed.meters.map((m) => [m.key, m.label, Math.round(m.usedPct), m.windowSec, m.resetsAt]), [
    ['gemini_5h', 'Gemini · 5h', 60, 5 * 3600, at('2026-12-27T09:18:54Z')],
    ['gemini_weekly', 'Gemini · Week', 25, 7 * 24 * 3600, at('2027-01-03T04:18:54Z')],
    ['third_party_5h', 'Claude & GPT · 5h', 100, 5 * 3600, at('2026-12-27T10:00:00Z')],
  ]);
  assert.equal(ag.parseCliUsage({ status: 'ERROR', error: 'Not signed in' }), null);
  assert.equal(ag.parseCliUsage({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'Third-Party', buckets: [] }] } } }), null);
  assert.equal(ag.parseCliUsage('not json'), null);
});
