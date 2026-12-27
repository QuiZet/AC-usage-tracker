'use strict';
// Formatting and drawing shared by the panel and the desktop widget.
// Wrapped so its names do not collide with the page scripts that destructure window.ui.
(() => {
document.documentElement.dataset.platform = window.headroom?.platform || 'unknown';


const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const PROVIDERS = {
  claude: { mark: 'C', label: 'Claude' },
  chatgpt: { mark: 'G', label: 'ChatGPT' },
  gemini: { mark: 'Ge', label: 'Gemini' },
  antigravity: { mark: 'A', label: 'Antigravity' },
  openrouter: { mark: 'OR', label: 'OpenRouter' },
};

function badge(provider, size = '') {
  const p = PROVIDERS[provider] || { mark: '?' };
  return `<span class="badge ${size}" data-provider="${esc(provider)}" aria-hidden="true">${esc(p.mark)}</span>`;
}

function pct(n) { return `${Math.round(n)}%`; }

function money(n) {
  if (n == null) return '–';
  const abs = Math.abs(n);
  const digits = abs >= 1000 ? 0 : 2;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

// An amount of credits: dollars for a currency, a plain count otherwise.
function amount(n, unit) {
  if (n == null) return '–';
  if (unit === 'USD') return money(n);
  return Math.round(n).toLocaleString('en-US');
}

// "2h 19m", "3d 4h", "45m", "now"
function countdown(ms, now = Date.now()) {
  if (!ms) return null;
  let mins = Math.round((ms - now) / 60000);
  if (mins <= 0) return 'now';
  const d = Math.floor(mins / 1440); mins -= d * 1440;
  const h = Math.floor(mins / 60); mins -= h * 60;
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return mins ? `${h}h ${mins}m` : `${h}h`;
  return `${mins}m`;
}

function ago(ms, now = Date.now()) {
  if (!ms) return '';
  const mins = Math.round((now - ms) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const h = Math.round(mins / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

// calm < 75 <= warn < 90 <= hot
function level(usedPct) {
  return usedPct >= 90 ? 'hot' : usedPct >= 75 ? 'warn' : 'calm';
}

// A circular gauge with the number in the middle.
function ring(usedPct, { size = 44, stroke = 5, text } = {}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const filled = Math.max(0, Math.min(100, usedPct)) / 100 * c;
  return `<svg class="ring ${level(usedPct)}" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="${pct(usedPct)} used">
    <circle class="ring-track" cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke-width="${stroke}"/>
    <circle class="ring-fill" cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke-width="${stroke}"
      stroke-linecap="round" stroke-dasharray="${filled} ${c}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
    <text x="50%" y="50%" dy="0.35em" text-anchor="middle" class="ring-text">${esc(text ?? Math.round(usedPct))}</text>
  </svg>`;
}

// Where in its window a meter is right now, 0..1, or null if unknown.
function elapsedFraction(m, now = Date.now()) {
  if (!m.resetsAt || !m.windowSec) return null;
  const f = 1 - (m.resetsAt - now) / (m.windowSec * 1000);
  return f >= 0 && f <= 1 ? f : null;
}

function paceNote(m) {
  if (m.usedPct >= 100) return { cls: 'hot', text: 'Limit reached' };
  if (m.pace == null) return null;
  if (m.pace > 1.15) return { cls: 'warn', text: 'Running hot: on course to hit the limit before it resets' };
  return null;
}

window.ui = { esc, badge, pct, money, amount, countdown, ago, level, ring, elapsedFraction, paceNote, PROVIDERS };
})();
