'use strict';
// Development helper: `HEADROOM_CAPTURE=<dir> electron .` renders each screen
// with sample data and writes PNGs, so the UI can be reviewed without clicking
// through it (and on a machine with no display).

const fs = require('node:fs');
const path = require('node:path');

const H = 3600 * 1000;

function sample(now) {
  const meter = (key, label, usedPct, hoursLeft, windowH) => {
    const m = { key, label, usedPct, resetsAt: now + hoursLeft * H, windowSec: windowH * 3600 };
    const elapsed = 1 - (hoursLeft / windowH);
    return { ...m, pace: elapsed > 0.1 ? (usedPct / 100) / elapsed : null };
  };
  const daily = Array.from({ length: 17 }, (_, i) => ({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, amount: [3.1, 4.4, 0.6, 0.2, 5.8, 7.9, 6.2, 9.4, 1.1, 0.4, 8.8, 12.3, 10.1, 6.7, 9.9, 3.2, 4.05][i] }));
  const src = (o) => ({ status: 'ok', error: null, stale: false, plan: null, account: null, updatedAt: now - 90000, meters: [], spend: null, balance: null, refreshing: false, via: null, ...o });
  const withHeadline = (s) => ({ ...s, headline: s.meters.length ? [...s.meters].sort((a, b) => b.usedPct - a.usedPct)[0] : null });
  return { generatedAt: now, sources: [
    src({ id: 'claude-plan', provider: 'claude', kind: 'plan', name: 'Claude', via: 'Claude Code', plan: 'Max',
      meters: [meter('session', 'Session', 82, 1.4, 5), meter('week', 'Week', 41, 70, 168)],
      credits: { label: 'Extra usage', unit: 'USD', period: 'month', used: 79.5, limit: 320, usedPct: 24.8, reached: false, resetsAt: null, asOf: now - 20 * 60000 } }),
    src({ id: 'chatgpt-plan', provider: 'chatgpt', kind: 'plan', name: 'ChatGPT', via: 'Codex CLI', plan: 'Plus',
      meters: [meter('session', 'Session', 100, 2.3, 5), meter('week', 'Week', 19, 139, 168)],
      credits: { label: 'Credits', unit: 'credits', period: 'month', used: 477, limit: 3125, usedPct: 15.3, reached: false, resetsAt: now + 13 * 24 * H, asOf: null } }),
    src({ id: 'gemini-plan', provider: 'gemini', kind: 'plan', name: 'Gemini', via: 'Gemini CLI', plan: 'Google AI Pro',
      meters: [meter('gemini-2.5-pro', '2.5 Pro', 96, 9, 24), meter('gemini-2.5-flash', '2.5 Flash', 12, 9, 24)] }),
    src({ id: 'openrouter#1', provider: 'openrouter', kind: 'api', name: 'OpenRouter', label: 'Personal',
      spend: { currency: 'USD', today: 0.84, month: 11.92, daily: [] }, balance: { remaining: 38.08, total: 50, scope: 'account' } }),
    src({ id: 'openrouter#2', provider: 'openrouter', kind: 'api', name: 'OpenRouter', label: 'Work',
      spend: { currency: 'USD', today: 3.1, month: 61.4, daily: [] }, balance: { remaining: 138.6, total: 200, scope: 'account' } }),
    src({ id: 'claude-api#1', provider: 'claude', kind: 'api', name: 'Claude API',
      spend: { currency: 'USD', today: 4.05, month: daily.reduce((a, d) => a + d.amount, 0), daily } }),
    src({ id: 'openai-api#1', provider: 'chatgpt', kind: 'api', name: 'OpenAI API',
      spend: { currency: 'USD', today: 1.32, month: 27.4, daily: daily.map((d) => ({ ...d, amount: d.amount * 0.29 })) } }),
  ].map(withHeadline) };
}

async function run({ app, engine, store, getWindows, createWidget, broadcastState }) {
  const dir = process.env.HEADROOM_CAPTURE;
  fs.mkdirSync(dir, { recursive: true });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const shoot = async (win, name) => {
    await wait(700);
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(dir, `${name}.png`), img.toPNG());
    console.log('captured', name, img.getSize());
  };
  if (process.env.HEADROOM_CAPTURE_LIVE) return live({ app, getWindows, shoot, wait });
  try {
    if (process.env.HEADROOM_THEME) require('electron').nativeTheme.themeSource = process.env.HEADROOM_THEME;
    engine.stop();
    const snap = sample(Date.now());
    engine.snapshot = () => snap;
    engine.detectAll = async () => ({
      'claude-plan': { found: true, detail: 'Signed in as you@example.com' },
      'chatgpt-plan': { found: true, detail: 'Codex CLI found' },
      'gemini-plan': { found: false, detail: 'Gemini CLI is not installed' },
      'antigravity-plan': { found: false, detail: 'Antigravity is not installed' },
    });
    engine.refresh = async () => ({});
    const { panel } = getWindows();
    panel.webContents.on('console-message', (e) => console.log('renderer Error:', e.message));
    await wait(1500);

    // First run
    store.data.connected = { 'claude-plan': true, 'chatgpt-plan': true };
    await broadcastState();
    panel.show();
    await shoot(panel, '1-setup');

    // After setup
    store.data.onboarded = true;
    store.data.connected = { 'claude-plan': true, 'chatgpt-plan': true, 'gemini-plan': true };
    store.data.accounts = { openrouter: [{ id: '1', label: 'Personal', enc: '' }, { id: '2', label: 'Work', enc: '' }], 'claude-api': [{ id: '1', label: '', enc: '' }], 'openai-api': [{ id: '1', label: '', enc: '' }] };
    await broadcastState();
    await shoot(panel, '2-overview');
    await panel.webContents.executeJavaScript('document.querySelector(".scroll").scrollTop = 99999');
    await shoot(panel, '3-overview-bottom');
    for (const [i, view] of [[4, 'connections'], [5, 'settings']]) {
      panel.webContents.send('navigate', view);
      await shoot(panel, `${i}-${view}`);
    }
    createWidget();
    await wait(1200);
    await shoot(getWindows().widget, '6-widget');
    await hero(dir, shoot);
  } catch (err) {
    console.error('capture failed', err);
  }
  app.exit(0);
}

// Composes the captured screens into the image at the top of the README.
async function hero(dir, shoot) {
  const { BrowserWindow } = require('electron');
  const html = `<!doctype html><meta charset="utf-8"><style>
    html, body { margin: 0; height: 100%; overflow: hidden; }
    body { background:
      radial-gradient(900px 520px at 18% 12%, #3d4fd6 0%, transparent 62%),
      radial-gradient(820px 560px at 88% 92%, #b0437e 0%, transparent 60%),
      radial-gradient(700px 500px at 70% 10%, #1f8f8a 0%, transparent 60%),
      #0d1022; position: relative; }
    img { position: absolute; filter: drop-shadow(0 30px 50px rgba(0,0,0,.5)) drop-shadow(0 4px 12px rgba(0,0,0,.35)); }
    .setup { left: 96px; top: 70px; width: 360px; }
    .panel { left: 500px; top: 40px; width: 400px; }
    .widget { left: 944px; top: 150px; width: 304px; }
  </style>
  <img class="setup" src="1-setup.png"><img class="panel" src="2-overview.png"><img class="widget" src="6-widget.png">`;
  fs.writeFileSync(path.join(dir, 'hero.html'), html);
  const win = new BrowserWindow({ width: 1344, height: 720, show: true, frame: false, webPreferences: { sandbox: true } });
  await win.loadFile(path.join(dir, 'hero.html'));
  await shoot(win, 'hero');
  win.destroy();
}

// Real first run against whatever is signed in on this machine: auto-detect,
// connect, press Done, and capture what the user would see.
async function live({ app, getWindows, shoot, wait }) {
  try {
    const { panel } = getWindows();
    panel.webContents.on('console-message', (e) => console.log('renderer Error:', e.message));
    await wait(30000);
    await shoot(panel, 'live-1-setup');
    await panel.webContents.executeJavaScript('document.querySelector("[data-finish]").click()');
    await wait(1500);
    await shoot(panel, 'live-2-overview');
    await shoot(getWindows().widget, 'live-3-widget');
  } catch (err) {
    console.error('capture failed', err);
  }
  app.exit(0);
}

module.exports = { run };
