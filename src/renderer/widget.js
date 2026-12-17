'use strict';
const { esc, badge, pct, money, amount, countdown, ago, level, ring } = window.ui;
const root = document.getElementById('root');
let snapshot = null;

function row(s) {
  let lead; let sub; let side = '';
  const h = s.headline;
  if (h) {
    lead = ring(h.usedPct, { size: 42, stroke: 4.5 }) + badge(s.provider, 'sm');
    const left = countdown(h.resetsAt);
    sub = h.usedPct >= 100 ? `Limit reached${left ? ` · back in ${left}` : ''}` : left ? `Resets in ${left}` : `${pct(100 - h.usedPct)} left`;
    const mini = (label, used, text) => `
      <div class="mini"><span>${esc(label)}</span>
        <div class="bar ${level(used)} ${used < 0.5 ? 'empty' : ''}"><i style="width:${Math.min(100, used)}%"></i></div>
        <span class="num">${text}</span></div>`;
    const c = s.credits;
    const others = s.meters.filter((m) => m.key !== h.key).slice(0, c ? 1 : 2);
    side = others.map((m) => mini(m.label.replace(/^Week · /, ''), m.usedPct, pct(m.usedPct))).join('');
    if (c?.usedPct != null) side += mini(c.unit === 'USD' ? 'Extra' : 'Credits', c.usedPct, pct(c.usedPct));
    // Once a window is used up, what matters is the credit you are now drawing on.
    if (c && h.usedPct >= 100 && c.limit != null) sub = `${amount(Math.max(0, c.limit - c.used), c.unit)}${c.unit === 'USD' ? ' extra' : ' credits'} left`;
  } else if (s.balance) {
    const used = s.balance.total > 0 ? (1 - s.balance.remaining / s.balance.total) * 100 : 0;
    lead = ring(used, { size: 42, stroke: 4.5, text: '$' }) + badge(s.provider, 'sm');
    sub = `${money(s.spend?.today ?? 0)} today`;
    side = `<strong class="num">${money(s.balance.remaining)}</strong><br>left`;
  } else if (s.spend) {
    lead = badge(s.provider);
    sub = `${money(s.spend.today)} today`;
    side = `<strong class="num">${money(s.spend.month)}</strong><br>this month`;
  } else {
    lead = badge(s.provider);
    sub = s.status === 'loading' ? 'Checking…' : esc(s.error || 'No data yet');
  }
  const tag = h ? `<small>${esc(h.label)}</small>` : s.label ? `<small>${esc(s.label)}</small>` : '';
  return `<button class="w-row ${s.stale ? 'stale' : ''}" title="${esc(s.error || (s.updatedAt ? `Updated ${ago(s.updatedAt)}` : ''))}">
    <div class="w-lead">${lead}</div>
    <div class="w-main"><div class="w-title">${esc(s.name)}${tag}</div><div class="w-sub">${sub}</div></div>
    <div class="w-side">${side}</div>
  </button>`;
}

function render() {
  const sources = snapshot?.sources || [];
  const newest = Math.max(0, ...sources.map((s) => s.updatedAt || 0));
  const body = sources.length
    ? `<div class="w-rows">${sources.map(row).join('')}</div>`
    : `<div class="w-empty">Nothing connected yet.<br><button data-open="connections">Connect something</button></div>`;
  root.innerHTML = `<div class="w-head"><span>Headroom</span><time>${newest ? ago(newest) : ''}</time><button id="menu" title="Widget options" aria-label="Widget options">⋯</button></div>${body}`;
}

root.addEventListener('click', (e) => {
  if (e.target.closest('#menu')) return window.headroom.widgetMenu();
  const open = e.target.closest('[data-open]');
  if (open) return window.headroom.showPanel(open.dataset.open);
  if (e.target.closest('.w-row')) window.headroom.showPanel('overview');
});
root.addEventListener('contextmenu', (e) => { e.preventDefault(); window.headroom.widgetMenu(); });

new ResizeObserver(() => window.headroom.widgetHeight(root.offsetHeight)).observe(root);

window.headroom.onSnapshot((s) => { snapshot = s; render(); });
window.headroom.onState((s) => { snapshot = s.snapshot; render(); });
window.headroom.state().then((s) => { snapshot = s.snapshot; render(); });
setInterval(render, 30000); // keeps countdowns moving between refreshes
