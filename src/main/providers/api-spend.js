'use strict';
// API spend for the three key-based connections.
//
//   Anthropic  - Usage and Cost Analytics API (needs an Admin key, sk-ant-admin…)
//   OpenAI     - organization costs API       (needs an Admin key, sk-admin-…)
//   OpenRouter - key + credits endpoints      (any OpenRouter key)
//
// Each returns { status, spend?, balance?, plan?, error? }.

const { Anthropic } = require('@anthropic-ai/sdk');
const { getJson, startOfUtcDay, startOfUtcMonth, dayKey, spendFromDaily } = require('./util');

// ---- Anthropic ------------------------------------------------------------------

// Rows are daily buckets; `amount` is a decimal string in cents.
function parseAnthropicRows(rows, now = new Date()) {
  const byDay = new Map();
  for (const row of rows) {
    const cents = Number(row?.cost?.amount);
    if (!row?.starting_at || Number.isNaN(cents)) continue;
    const key = dayKey(row.starting_at);
    byDay.set(key, (byDay.get(key) || 0) + cents / 100);
  }
  return spendFromDaily([...byDay].map(([date, amount]) => ({ date, amount })), now);
}

async function anthropic({ key }) {
  if (!/^sk-ant-admin/.test(key)) {
    return { status: 'error', error: 'Spend needs an Admin key (starts with sk-ant-admin). A regular API key cannot read it.' };
  }
  const client = new Anthropic({ apiKey: key, maxRetries: 1, timeout: 20000 });
  const now = new Date();
  const rows = [];
  const page = client.beta.organization.analytics.cost.list({
    starting_at: startOfUtcMonth(now).toISOString(),
    ending_at: new Date(startOfUtcDay(now).getTime() + 86400000).toISOString(),
    time_bucket_width: '1d',
    order_by: 'time',
    limit: 100,
  });
  for await (const row of page) rows.push(row);
  return { status: 'ok', spend: parseAnthropicRows(rows, now), updatedAt: Date.now() };
}

// ---- OpenAI ---------------------------------------------------------------------

function parseOpenAiBuckets(buckets, now = new Date()) {
  const daily = (buckets || []).map((b) => ({
    date: dayKey(b.start_time * 1000),
    amount: (b.results || []).reduce((sum, r) => sum + (Number(r?.amount?.value) || 0), 0),
  }));
  return spendFromDaily(daily, now);
}

async function openai({ key }) {
  const now = new Date();
  const start = Math.floor(startOfUtcMonth(now).getTime() / 1000);
  const buckets = [];
  let page = null;
  for (let i = 0; i < 4; i++) {
    const url = `https://api.openai.com/v1/organization/costs?start_time=${start}&bucket_width=1d&limit=31${page ? `&page=${encodeURIComponent(page)}` : ''}`;
    let json;
    try {
      json = await getJson(url, { headers: { authorization: `Bearer ${key}` } });
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        return { status: 'error', error: 'OpenAI rejected the key. Spend needs an Admin key (sk-admin-…) from Organization settings.' };
      }
      throw err;
    }
    buckets.push(...(json.data || []));
    if (!json.has_more || !json.next_page) break;
    page = json.next_page;
  }
  return { status: 'ok', spend: parseOpenAiBuckets(buckets, now), updatedAt: Date.now() };
}

// ---- OpenRouter -----------------------------------------------------------------

// `keyInfo` is GET /api/v1/key `.data`; `credits` is GET /api/v1/credits `.data` (or null).
function parseOpenRouter(keyInfo, credits) {
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const spend = {
    currency: 'USD',
    today: num(keyInfo?.usage_daily) ?? 0,
    month: num(keyInfo?.usage_monthly) ?? num(keyInfo?.usage) ?? 0,
    daily: [],
  };
  let balance = null;
  if (credits && num(credits.total_credits) !== null) {
    const total = credits.total_credits;
    const used = num(credits.total_usage) ?? 0;
    balance = { remaining: Math.max(0, total - used), total, scope: 'account' };
  } else if (num(keyInfo?.limit) !== null) {
    balance = { remaining: num(keyInfo.limit_remaining) ?? Math.max(0, keyInfo.limit - (keyInfo.usage || 0)), total: keyInfo.limit, scope: 'key' };
  }
  // OpenRouter's own name for the key, unless it is just the masked key itself.
  const keyLabel = typeof keyInfo?.label === 'string' && !/^sk-or-/.test(keyInfo.label) ? keyInfo.label : null;
  return { spend, balance, plan: keyInfo?.is_free_tier ? 'Free tier' : null, keyLabel };
}

async function openrouter({ key }) {
  const headers = { authorization: `Bearer ${key}` };
  const keyInfo = (await getJson('https://openrouter.ai/api/v1/key', { headers }))?.data;
  // Some keys may not read account credits; the per-key numbers still stand.
  const credits = await getJson('https://openrouter.ai/api/v1/credits', { headers }).then((j) => j?.data, () => null);
  return { status: 'ok', ...parseOpenRouter(keyInfo, credits), updatedAt: Date.now() };
}

module.exports = { anthropic, openai, openrouter, parseAnthropicRows, parseOpenAiBuckets, parseOpenRouter };
