'use strict';
const { esc, badge, pct, money, amount, countdown, ago, level, ring, elapsedFraction, paceNote } = window.ui;
const api = window.headroom;
const root = document.getElementById('root');

let state = null;
let view = 'overview';
const drafts = {};   // sourceId -> key being typed
const busy = {};     // sourceId -> true while connecting
const errors = {};
const addingTo = {}; // sourceId -> true while the "add another key" form is open   // sourceId -> message
let preselected = false;
let refreshing = false;

const isMac = () => state.platform === 'darwin';
const trayName = () => (isMac() ? 'menu bar' : 'system tray');

// ---- overview -------------------------------------------------------------------

function meterBlock(m) {
  const lvl = level(m.usedPct);
  const tick = elapsedFraction(m);
  const left = countdown(m.resetsAt);
  const note = paceNote(m);
  const sub = [left ? `Resets in ${left}` : null, note ? `<span class="t-${note.cls}">${esc(note.text)}</span>` : null].filter(Boolean).join(' · ');
  return `<div class="meter">
    <div class="meter-top"><span>${esc(m.label)}</span><span class="num"><strong>${pct(m.usedPct)}</strong> used</span></div>
    <div class="bar ${lvl} ${m.usedPct < 0.5 ? 'empty' : ''}"><i style="width:${Math.min(100, m.usedPct)}%"></i>${tick == null ? '' : `<b style="left:${(tick * 100).toFixed(1)}%" title="How far through this window you are"></b>`}</div>
    ${sub ? `<div class="meter-sub">${sub}</div>` : ''}
  </div>`;
}

// What you fall back on when a plan window is used up before it resets.
function creditBlock(c, meters) {
  const drawing = meters.some((m) => m.usedPct >= 100);
  const unit = c.unit === 'USD' ? '' : ' credits';
  let figures;
  if (c.limit != null) figures = `<strong>${amount(c.used, c.unit)}</strong> of ${amount(c.limit, c.unit)}${unit}`;
  else if (c.remaining != null) figures = `<strong>${amount(c.remaining, c.unit)}</strong>${unit} left`;
  else figures = `<strong>${amount(c.used, c.unit)}</strong>${unit} used`;
  const left = countdown(c.resetsAt);
  const notes = [
    c.reached ? '<span class="t-hot">Limit reached</span>' : drawing ? '<span class="t-warn">In use now: a plan limit is used up</span>' : 'For when a limit runs out',
    left ? `Resets in ${left}` : c.period === 'month' ? 'Monthly' : null,
  ].filter(Boolean).join(' · ');
  const bar = c.usedPct == null ? '' : `<div class="bar ${level(c.usedPct)} ${c.usedPct < 0.5 ? 'empty' : ''}"><i style="width:${Math.min(100, c.usedPct)}%"></i></div>`;
  return `<div class="meter credit" title="${c.asOf ? `As of ${ago(c.asOf)}` : ''}">
    <div class="meter-top"><span>${esc(c.label)}</span><span class="num">${figures}</span></div>
    ${bar}<div class="meter-sub">${notes}</div>
  </div>`;
}

function spark(daily) {
  if (!daily || daily.length < 2) return '';
  const max = Math.max(...daily.map((d) => d.amount), 0.01);
  const bars = daily.map((d) => `<i style="height:${Math.max(4, (d.amount / max) * 100)}%" title="${esc(d.date)}: ${money(d.amount)}"></i>`).join('');
  return `<div class="spark" aria-hidden="true">${bars}</div><div class="spark-cap muted"><span>${esc(daily[0].date.slice(5))}</span><span>Daily spend (UTC)</span><span>${esc(daily[daily.length - 1].date.slice(5))}</span></div>`;
}

function spendBlock(s) {
  const stats = [];
  if (s.balance) stats.push(['Credits left', money(s.balance.remaining), s.balance.scope === 'key' ? `of ${money(s.balance.total)} key limit` : `of ${money(s.balance.total)} bought`]);
  if (s.spend) {
    stats.push(['Today', money(s.spend.today), '']);
    stats.push(['This month', money(s.spend.month), '']);
  }
  let bar = '';
  if (s.balance && s.balance.total > 0) {
    const used = (1 - s.balance.remaining / s.balance.total) * 100;
    bar = `<div class="bar ${level(used)} ${used < 0.5 ? 'empty' : ''}"><i style="width:${Math.min(100, used)}%"></i></div>`;
  }
  return `<div class="stats">${stats.map(([k, v, hint]) => `<div><div class="muted">${k}</div><div class="stat num">${v}</div>${hint ? `<div class="hint muted">${esc(hint)}</div>` : ''}</div>`).join('')}</div>${bar}${spark(s.spend?.daily)}`;
}

function card(s) {
  let body;
  if (s.meters.length) body = s.meters.map(meterBlock).join('') + (s.credits ? creditBlock(s.credits, s.meters) : '');
  else if (s.spend || s.balance) body = spendBlock(s);
  else if (s.status === 'loading') body = '<div class="muted">Checking…</div>';
  else body = '';
  const problem = s.error ? `<div class="problem">${esc(s.error)}${s.stale ? ' Showing the last numbers.' : ''}</div>` : '';
  const who = s.account?.organization || s.account?.email;
  const meta = [s.via ? `via ${s.via}` : null, who, s.updatedAt ? `updated ${ago(s.updatedAt)}` : null].filter(Boolean).map(esc).join(' · ');
  return `<section class="card ${s.stale ? 'stale' : ''}">
    <header>${badge(s.provider)}<div class="card-title"><div><strong>${esc(s.name)}</strong>${s.label ? ` <span class="chip">${esc(s.label)}</span>` : ''}${s.plan ? ` <span class="chip">${esc(s.plan)}</span>` : ''}</div><div class="muted meta">${meta}</div></div></header>
    ${body}${problem}
  </section>`;
}

// One ring per connection across the top: the whole picture in a glance.
function glance(sources) {
  const items = sources.map((s) => {
    const used = s.headline ? s.headline.usedPct : s.balance && s.balance.total > 0 ? (1 - s.balance.remaining / s.balance.total) * 100 : null;
    if (used == null) return '';
    const value = s.headline ? pct(s.headline.usedPct) : money(s.balance.remaining);
    return `<div class="glance-item ${s.stale ? 'stale' : ''}" title="${esc(s.name)}">
      <div class="glance-ring">${ring(used, { size: 52, stroke: 5 })}${badge(s.provider)}</div>
      <div class="glance-value">${value}</div><div class="glance-name">${esc(s.label || s.name)}</div></div>`;
  }).filter(Boolean);
  return items.length > 1 ? `<div class="glance">${items.slice(0, 4).join('')}</div>` : '';
}

function overview() {
  const sources = state.snapshot.sources;
  if (!sources.length) {
    return `<div class="empty"><h2>Nothing connected yet</h2><p class="muted">Connect a plan or paste an API key to see how much you have left.</p><button class="primary" data-nav="connections">Connect something</button></div>`;
  }
  return glance(sources) + sources.map(card).join('');
}

// ---- connections ----------------------------------------------------------------

function planRow(src) {
  const found = state.detection[src.id]?.found;
  const on = state.connected.includes(src.id);
  const detail = state.detection[src.id]?.detail || '';
  return `<div class="conn">
    ${badge(src.provider)}
    <div class="conn-main">
      <div><strong>${esc(src.name)}</strong> <span class="muted">${esc(src.subtitle)}</span></div>
      <div class="muted small">${found || on ? esc(detail) : `${esc(detail)}. <a href="${esc(src.installUrl)}">${src.via === src.name ? `Get ${esc(src.via)}` : `Get the ${esc(src.via)}`}</a>`}</div>
    </div>
    <label class="switch" title="${found || on ? '' : `Needs the ${esc(src.via)}`}"><input type="checkbox" data-plan="${esc(src.id)}" ${on ? 'checked' : ''} ${found || on ? '' : 'disabled'} aria-label="Connect ${esc(src.name)}"><span></span></label>
  </div>`;
}

// A key connection can hold several keys; each is listed with its own name.
function apiRow(src) {
  const accounts = state.accounts[src.id] || [];
  const adding = !accounts.length || addingTo[src.id];
  const head = `${badge(src.provider)}<div class="conn-main"><div><strong>${esc(src.name)}</strong> <span class="muted">${esc(src.subtitle)}</span></div>
    <div class="muted small">${esc(src.help)} <a href="${esc(src.keyUrl)}">Get a key</a></div></div>`;
  const list = accounts.map((a, i) => `<div class="account">
      <span class="dot" aria-hidden="true"></span>
      <input class="account-name" type="text" maxlength="40" spellcheck="false" autocomplete="off" data-rename="${esc(a.instanceId)}" value="${esc(a.label)}" placeholder="${accounts.length > 1 ? `Key ${i + 1}` : 'Add a name'}" aria-label="Name for this key" title="Click to rename">
      <button class="ghost" data-disconnect="${esc(a.instanceId)}" aria-label="Remove ${esc(a.label || 'key')}">Remove</button></div>`).join('');
  const form = adding ? `<form class="key-form" data-key-form="${esc(src.id)}">
      <input class="name" type="text" maxlength="40" autocomplete="off" spellcheck="false" placeholder="Name" aria-label="Name for this key (optional)" data-key="${esc(src.id)}:name" value="${esc(drafts[`${src.id}:name`] || '')}" ${busy[src.id] ? 'disabled' : ''}>
      <input type="password" autocomplete="off" spellcheck="false" placeholder="${esc(src.keyLabel)} (${esc(src.keyHint)})" aria-label="${esc(src.name)} ${esc(src.keyLabel)}" data-key="${esc(src.id)}" value="${esc(drafts[src.id] || '')}" ${busy[src.id] ? 'disabled' : ''}>
      <button class="primary" ${busy[src.id] ? 'disabled' : ''}>${busy[src.id] ? 'Checking…' : accounts.length ? 'Add' : 'Connect'}</button>
    </form>` : `<button class="link" data-add="${esc(src.id)}">Add another key</button>`;
  return `<div class="conn stack">${head}${list ? `<div class="accounts">${list}</div>` : ''}${form}
    ${errors[src.id] ? `<div class="problem">${esc(errors[src.id])}</div>` : ''}
  </div>`;
}

function connectionList() {
  const plans = state.catalog.filter((s) => s.kind === 'plan');
  const apis = state.catalog.filter((s) => s.kind === 'api');
  return `<h3>Your plans</h3><p class="muted small lead">Read from the command-line tools already signed in on this computer. Nothing to paste.</p>
    <div class="group">${plans.map(planRow).join('')}</div>
    <h3>API spend</h3><p class="muted small lead">Paste a key to track what you are spending.</p>
    <div class="group">${apis.map(apiRow).join('')}</div>`;
}

// ---- settings -------------------------------------------------------------------

function toggle(key, title, hint) {
  return `<div class="conn"><div class="conn-main"><div><strong>${title}</strong></div><div class="muted small">${hint}</div></div>
    <label class="switch"><input type="checkbox" data-setting="${key}" ${state.settings[key] ? 'checked' : ''} aria-label="${title}"><span></span></label></div>`;
}

function settings() {
  const s = state.settings;
  const macWidget = isMac() ? `<h3>Notification Centre widget</h3><p class="muted small lead">Click the date in the menu bar, choose <strong>Edit Widgets</strong>, and search for Headroom. The same widget can be dragged onto the desktop. It updates every few minutes while Headroom is running.</p>` : '';
  return `<h3>Widget</h3><div class="group">
      ${toggle('showWidget', 'Desktop widget', 'A small always-there card. Drag it by its top edge.')}
      ${toggle('widgetOnTop', 'Keep widget on top', 'Float above other windows instead of sitting on the desktop.')}
    </div>
    ${macWidget}
    <h3>Alerts</h3><div class="group">
      ${toggle('alerts', 'Warn me before I run out', 'A notification when a limit passes the level below, and again at 95%.')}
      <div class="conn"><div class="conn-main"><strong>Warn at</strong></div>
        <div class="seg" role="group" aria-label="Warn at">${[60, 70, 80, 90].map((v) => `<button data-alert="${v}" class="${s.alertAt === v ? 'on' : ''}" ${s.alerts ? '' : 'disabled'}>${v}%</button>`).join('')}</div></div>
    </div>
    <h3>General</h3><div class="group">
      ${toggle('launchAtLogin', 'Open at login', `Start quietly in the ${trayName()} when you sign in.`)}
    </div>
    <div class="foot muted small"><span>Headroom ${esc(state.version)}</span><button class="ghost" data-quit>Quit Headroom</button></div>`;
}

// ---- shell ----------------------------------------------------------------------

function onboarding() {
  const count = state.connected.length;
  return `<div class="welcome">
      <div class="logo" aria-hidden="true"></div>
      <h1>Welcome to Headroom</h1>
      <p class="muted">Choose what to keep an eye on.</p>
    </div>
    <div class="scroll" data-view="setup">${connectionList()}</div>
    <footer class="cta"><span class="muted small">${count ? `${count} connected` : 'Nothing connected yet'}</span>
      <button class="primary big" data-finish>${count ? 'Done' : 'Skip for now'}</button></footer>`;
}

function shell() {
  const tabs = [['overview', 'Overview'], ['connections', 'Connections'], ['settings', 'Settings']];
  const content = view === 'overview' ? overview() : view === 'connections' ? connectionList() : settings();
  return `<header class="top">
      <nav class="tabs" role="tablist">${tabs.map(([id, label]) => `<button role="tab" aria-selected="${view === id}" data-nav="${id}" class="${view === id ? 'on' : ''}">${label}</button>`).join('')}</nav>
      <button class="icon ${refreshing ? 'spin' : ''}" data-refresh title="Refresh now" aria-label="Refresh now">↻</button>
    </header>
    <div class="scroll" data-view="${view}">${content}</div>`;
}

function render() {
  if (!state) return;
  const scroller = root.querySelector('.scroll');
  const key = state.onboarded ? view : 'setup';
  const top = scroller?.dataset.view === key ? scroller.scrollTop : 0;
  const active = document.activeElement?.dataset?.key;
  root.innerHTML = state.onboarded ? shell() : onboarding();
  const next = root.querySelector('.scroll');
  if (next) next.scrollTop = top;
  if (active) {
    const input = root.querySelector(`[data-key="${CSS.escape(active)}"]`);
    if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  }
}

// ---- events ---------------------------------------------------------------------

root.addEventListener('click', async (e) => {
  const link = e.target.closest('a[href]');
  if (link) { e.preventDefault(); return api.openExternal(link.href); }
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.nav) { view = t.dataset.nav; return render(); }
  if (t.dataset.disconnect) return api.disconnect(t.dataset.disconnect);
  if (t.dataset.add) { addingTo[t.dataset.add] = true; return render(); }
  if (t.dataset.alert) return api.setSetting('alertAt', Number(t.dataset.alert));
  if ('finish' in t.dataset) { view = 'overview'; return api.finishOnboarding(); }
  if ('quit' in t.dataset) return api.quit();
  if ('refresh' in t.dataset) {
    refreshing = true; render();
    await api.refresh();
    refreshing = false; render();
  }
});

root.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.plan) return t.checked ? api.connect(t.dataset.plan) : api.disconnect(t.dataset.plan);
  if (t.dataset.setting) return api.setSetting(t.dataset.setting, t.checked);
  if (t.dataset.rename) return api.rename(t.dataset.rename, t.value);
});

// Enter in a name field saves it (the change event does the work on blur).
root.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.dataset?.rename) { e.preventDefault(); e.target.blur(); }
});

root.addEventListener('input', (e) => {
  if (e.target.dataset.key) drafts[e.target.dataset.key] = e.target.value;
});

root.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = e.target.dataset.keyForm;
  if (!id || busy[id]) return;
  busy[id] = true; delete errors[id]; render();
  const res = await api.connect(id, drafts[id] || '', drafts[`${id}:name`] || '');
  delete busy[id];
  if (res.ok) { delete drafts[id]; delete drafts[`${id}:name`]; delete addingTo[id]; } else errors[id] = res.error || 'Could not connect.';
  render();
});

document.addEventListener('keydown', (e) => { if (e.key === 'Escape') api.hidePanel(); });

// On first run, switch on every plan whose CLI is already here: one less thing to click.
async function preselect() {
  if (preselected || state.onboarded) return;
  preselected = true;
  const ids = state.catalog.filter((s) => s.kind === 'plan' && state.detection[s.id]?.found && !state.connected.includes(s.id)).map((s) => s.id);
  for (const id of ids) await api.connect(id);
}

api.onSnapshot((snap) => {
  if (!state) return;
  state.snapshot = snap;
  if (state.onboarded && view === 'overview') render();
});
api.onState((s) => { state = s; render(); });
api.onNavigate((v) => { view = v; render(); });
api.state().then((s) => { state = s; render(); preselect(); });
setInterval(() => { if (state?.onboarded && view === 'overview') render(); }, 30000);
