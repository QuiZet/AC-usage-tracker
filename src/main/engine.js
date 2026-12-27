'use strict';
// The list of things Headroom can connect to, and the loop that polls the
// connected ones into a single snapshot the panel and widgets render.

const { EventEmitter } = require('node:events');
const claudePlan = require('./providers/claude-plan');
const chatgptPlan = require('./providers/chatgpt-plan');
const geminiPlan = require('./providers/gemini-plan');
const antigravityPlan = require('./providers/antigravity-plan');
const apiSpend = require('./providers/api-spend');
const { explain } = require('./providers/util');
const { split } = require('./store');

const MIN = 60 * 1000;

// kind 'plan': subscription limits read from a CLI login already on this machine.
// kind 'api':  spend read with a key the user pastes.
const SOURCES = [
  {
    id: 'claude-plan', provider: 'claude', kind: 'plan', name: 'Claude', subtitle: 'Plan limits',
    via: 'Claude Code', interval: 3 * MIN, detect: claudePlan.detect, fetch: claudePlan.fetchSource,
    help: 'Reads your plan limits through the Claude Code CLI on this computer.',
    installUrl: 'https://claude.com/claude-code',
  },
  {
    id: 'chatgpt-plan', provider: 'chatgpt', kind: 'plan', name: 'ChatGPT', subtitle: 'Plan limits',
    via: 'Codex CLI', interval: 3 * MIN, detect: chatgptPlan.detect, fetch: chatgptPlan.fetchSource,
    help: 'Reads your plan limits through the Codex CLI on this computer.',
    installUrl: 'https://developers.openai.com/codex/cli',
  },
  {
    id: 'gemini-plan', provider: 'gemini', kind: 'plan', name: 'Gemini', subtitle: 'Daily quota',
    via: 'Gemini CLI', interval: 5 * MIN, detect: geminiPlan.detect, fetch: geminiPlan.fetchSource,
    help: 'Reads your daily quota with the Gemini CLI\'s Google login on this computer.',
    installUrl: 'https://github.com/google-gemini/gemini-cli',
  },
  {
    id: 'antigravity-plan', provider: 'antigravity', kind: 'plan', name: 'Antigravity', subtitle: 'Model quota',
    via: 'Antigravity', interval: 3 * MIN, detect: antigravityPlan.detect, fetch: antigravityPlan.fetchSource,
    help: 'Reads your model quota through the Antigravity CLI (`agy`) or a running Antigravity session.',
    installUrl: 'https://antigravity.google',
  },
  {
    id: 'openrouter', provider: 'openrouter', kind: 'api', name: 'OpenRouter', subtitle: 'Credits and spend',
    interval: 3 * MIN, fetch: apiSpend.openrouter,
    keyLabel: 'API key', keyHint: 'sk-or-…', keyUrl: 'https://openrouter.ai/settings/keys',
    help: 'Any OpenRouter key works.',
  },
  {
    id: 'claude-api', provider: 'claude', kind: 'api', name: 'Claude API', subtitle: 'Spend this month',
    interval: 15 * MIN, fetch: apiSpend.anthropic,
    keyLabel: 'Admin key', keyHint: 'sk-ant-admin…', keyUrl: 'https://platform.claude.com/settings/admin-keys',
    help: 'Needs an Admin key; regular API keys cannot read spend. Figures lag by a few hours.',
  },
  {
    id: 'openai-api', provider: 'chatgpt', kind: 'api', name: 'OpenAI API', subtitle: 'Spend this month',
    interval: 15 * MIN, fetch: apiSpend.openai,
    keyLabel: 'Admin key', keyHint: 'sk-admin-…', keyUrl: 'https://platform.openai.com/settings/organization/admin-keys',
    help: 'Needs an Admin key; regular API keys cannot read spend.',
  },
];

const byId = Object.fromEntries(SOURCES.map((s) => [s.id, s]));

// How a meter is doing against the clock: > 1 means it runs out before it resets.
function pace(meter, now = Date.now()) {
  if (!meter.resetsAt || !meter.windowSec) return null;
  const windowMs = meter.windowSec * 1000;
  const elapsed = windowMs - (meter.resetsAt - now);
  if (elapsed < windowMs * 0.1 || elapsed > windowMs) return null; // too early to call
  return (meter.usedPct / 100) / (elapsed / windowMs);
}

// The meter that will block you first: highest use, shortest window as tie-break.
function headline(meters) {
  if (!meters?.length) return null;
  return [...meters].sort((a, b) => b.usedPct - a.usedPct || (a.windowSec ?? 0) - (b.windowSec ?? 0))[0];
}

class Engine extends EventEmitter {
  // store: { instances(sourceIds), isConnected(id), getKey(id) }; context: passed to every fetch.
  // Ids here are instance ids: a source id, or `<source id>#<n>` for one of several keys.
  constructor({ store, context }) {
    super();
    this.store = store;
    this.context = context;
    this.results = new Map();  // id -> last result
    this.lastTry = new Map();  // id -> ms
    this.inFlight = new Map(); // id -> Promise
    this.timer = null;
  }

  start() {
    this.tick();
    this.timer = setInterval(() => this.tick(), 30 * 1000);
  }

  stop() { clearInterval(this.timer); }

  connected() {
    return this.store.instances(SOURCES.map((s) => s.id)).map((i) => ({ ...i, source: byId[i.sourceId] }));
  }

  tick(force = false) {
    const now = Date.now();
    const due = this.connected().filter((i) => force || now - (this.lastTry.get(i.instanceId) || 0) >= i.source.interval);
    return Promise.all(due.map((i) => this.refresh(i.instanceId)));
  }

  refreshAll() { return this.tick(true); }

  refresh(id) {
    if (this.inFlight.has(id)) return this.inFlight.get(id);
    const source = byId[split(id).sourceId];
    this.lastTry.set(id, Date.now());
    const job = (async () => {
      let result;
      try {
        result = await source.fetch({ ...this.context, key: this.store.getKey(id) });
      } catch (err) {
        result = { status: 'error', error: explain(err) };
      }
      // A failed refresh keeps the last good numbers on screen, marked stale.
      const prev = this.results.get(id);
      if (result.status !== 'ok' && prev?.status === 'ok') {
        result = { ...prev, stale: true, error: result.error };
      }
      if (this.store.isConnected(id)) this.results.set(id, result);
      this.inFlight.delete(id);
      this.emit('change', this.snapshot());
      return result;
    })();
    this.inFlight.set(id, job);
    return job;
  }

  forget(id) {
    this.results.delete(id);
    this.lastTry.delete(id);
    this.emit('change', this.snapshot());
  }

  // One-off fetch with a candidate key, without storing anything.
  async test(id, key) {
    try {
      return await byId[id].fetch({ ...this.context, key });
    } catch (err) {
      return { status: 'error', error: explain(err) };
    }
  }

  async detectAll() {
    const out = {};
    await Promise.all(SOURCES.filter((s) => s.detect).map(async (s) => {
      try { out[s.id] = await s.detect(); } catch { out[s.id] = { found: false, detail: 'Could not check' }; }
    }));
    return out;
  }

  snapshot() {
    const now = Date.now();
    const sources = this.connected().map(({ instanceId, label, source: s }) => {
      const r = this.results.get(instanceId) || { status: 'loading' };
      const meters = (r.meters || []).map((m) => ({ ...m, pace: pace(m, now) }));
      return {
        id: instanceId, provider: s.provider, kind: s.kind, name: s.name, label: label || null, via: s.via || null,
        status: r.status, error: r.error || null, stale: Boolean(r.stale),
        plan: r.plan || null, account: r.account || null, updatedAt: r.updatedAt || null,
        meters, headline: headline(meters), credits: r.credits || null, spend: r.spend || null, balance: r.balance || null,
        refreshing: this.inFlight.has(instanceId),
      };
    });
    return { generatedAt: now, sources };
  }
}

function catalog() {
  return SOURCES.map(({ detect, fetch, interval, ...rest }) => rest);
}

module.exports = { Engine, SOURCES, catalog, pace, headline };
