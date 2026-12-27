'use strict';
const path = require('node:path');
const {
  app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen, shell, safeStorage, Notification,
} = require('electron');
const { Store, split } = require('./store');
const { Engine, catalog } = require('./engine');
const { startServer } = require('./server');

const isMac = process.platform === 'darwin';
const PANEL = { width: 400, height: 640 };
const WIDGET_WIDTH = 304;

let store; let engine; let tray; let panel; let widget;
let quitting = false;
let hiddenByBlurAt = 0;
const alerted = new Set();

// Development: keep test runs away from the real settings.
if (process.env.HEADROOM_USER_DATA && !app.isPackaged) app.setPath('userData', process.env.HEADROOM_USER_DATA);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showPanel());
  app.whenReady().then(boot);
}

function boot() {
  if (isMac) app.dock?.hide();
  app.setAppUserModelId('app.headroom.desktop');

  store = new Store({ dir: app.getPath('userData'), safeStorage });
  engine = new Engine({ store, context: { dataDir: app.getPath('userData'), version: app.getVersion() } });
  engine.on('change', onSnapshot);

  registerIpc();
  createTray();
  createPanel();
  if (store.onboarded && store.settings.showWidget) createWidget();
  if (isMac) startServer(() => engine.snapshot());
  engine.start();

  if (!store.onboarded) showPanel({ centered: true });
  // Development only: renders every screen with sample data to PNG files.
  if (process.env.HEADROOM_CAPTURE && !app.isPackaged) {
    require('../../scripts/capture').run({ app, engine, store, getWindows: () => ({ panel, widget }), createWidget, broadcastState });
  }
}

app.on('before-quit', () => { quitting = true; });
// Clicking the macOS widget activates the app (or opens headroom://open).
// macOS also sends `activate` during a normal launch, so ignore the first seconds.
app.on('activate', () => { if (panel && process.uptime() > 5) showPanel(); });
app.on('open-url', (e) => { e.preventDefault(); if (panel) showPanel(); });
app.on('window-all-closed', () => { /* tray app: stays alive */ });

// ---- windows --------------------------------------------------------------------

// macOS gets the system's translucent material and native rounded corners.
// Elsewhere the window is transparent and the page draws its own rounded card.
const chrome = (material) => (isMac
  ? { transparent: false, backgroundColor: '#00000000', vibrancy: material, visualEffectState: 'active', roundedCorners: true }
  : { transparent: true, backgroundColor: '#00000000' });

const webPreferences = () => ({
  preload: path.join(__dirname, '..', 'renderer', 'preload.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
});

function lockDown(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

function createPanel() {
  panel = new BrowserWindow({
    ...PANEL, show: false, frame: false, resizable: false, maximizable: false, minimizable: false,
    fullscreenable: false, skipTaskbar: true, hasShadow: true, ...chrome('popover'),
    webPreferences: webPreferences(),
  });
  lockDown(panel);
  panel.loadFile(path.join(__dirname, '..', 'renderer', 'panel.html'));
  panel.on('blur', () => {
    // Setup stays open while the user copies a key from a browser.
    if (store.onboarded && !panel.webContents.isDevToolsOpened() && !process.env.HEADROOM_CAPTURE) {
      panel.hide();
      hiddenByBlurAt = Date.now();
    }
  });
  panel.on('close', (e) => { if (!quitting) { e.preventDefault(); panel.hide(); } });
}

function showPanel({ centered = false, view } = {}) {
  if (!panel) return;
  if (centered || !tray) {
    panel.center();
  } else {
    const t = tray.getBounds();
    const area = screen.getDisplayNearestPoint({ x: t.x, y: t.y }).workArea;
    const haveTray = t.width > 0;
    let x = haveTray ? Math.round(t.x + t.width / 2 - PANEL.width / 2) : area.x + area.width - PANEL.width - 12;
    // Menu bar on top (macOS) or taskbar wherever Windows has it.
    let y = haveTray && t.y < area.y + area.height / 2 ? t.y + t.height + 6 : area.y + area.height - PANEL.height - 12;
    x = Math.min(Math.max(x, area.x + 8), area.x + area.width - PANEL.width - 8);
    y = Math.min(Math.max(y, area.y + 8), area.y + area.height - PANEL.height - 8);
    panel.setPosition(x, y, false);
  }
  if (view) panel.webContents.send('navigate', view);
  panel.show();
  panel.focus();
}

function togglePanel() {
  // Clicking the tray icon while the panel is open blurs (and hides) it first;
  // without this check the same click would immediately reopen it.
  if (Date.now() - hiddenByBlurAt < 300) return;
  if (panel.isVisible() && panel.isFocused()) panel.hide(); else showPanel();
}

function createWidget() {
  if (widget) return;
  const area = screen.getPrimaryDisplay().workArea;
  const saved = store.settings.widgetPos;
  const onScreen = saved && screen.getAllDisplays().some(({ workArea: a }) =>
    saved.x >= a.x - 40 && saved.x < a.x + a.width - 40 && saved.y >= a.y - 10 && saved.y < a.y + a.height - 40);
  const pos = onScreen ? saved : { x: area.x + area.width - WIDGET_WIDTH - 20, y: area.y + 20 };

  widget = new BrowserWindow({
    width: WIDGET_WIDTH, height: 120, ...pos, show: false, frame: false, ...chrome('hud'),
    resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    skipTaskbar: true, hasShadow: isMac,
    alwaysOnTop: store.settings.widgetOnTop, webPreferences: webPreferences(),
  });
  lockDown(widget);
  if (isMac) widget.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });
  widget.loadFile(path.join(__dirname, '..', 'renderer', 'widget.html'));
  widget.once('ready-to-show', () => widget.showInactive());
  widget.on('moved', () => {
    const [x, y] = widget.getPosition();
    store.setSetting('widgetPos', { x, y });
  });
  widget.on('close', (e) => { if (!quitting) { e.preventDefault(); setWidgetVisible(false); } });
  widget.on('closed', () => { widget = null; });
}

function setWidgetVisible(visible) {
  store.setSetting('showWidget', visible);
  if (visible) createWidget();
  else if (widget) { const w = widget; widget = null; w.destroy(); }
  refreshTrayMenu();
  broadcastState();
}

// ---- tray -----------------------------------------------------------------------

function trayIcon() {
  const dir = path.join(__dirname, '..', '..', 'build', 'tray');
  if (isMac) {
    const img = nativeImage.createFromPath(path.join(dir, 'trayTemplate.png'));
    img.setTemplateImage(true);
    return img;
  }
  return nativeImage.createFromPath(path.join(dir, process.platform === 'win32' ? 'tray.ico' : 'tray.png'));
}

function createTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip('Headroom');
  tray.on('click', togglePanel);
  tray.on('right-click', () => tray.popUpContextMenu(trayMenu()));
  refreshTrayMenu();
}

function trayMenu() {
  return Menu.buildFromTemplate([
    { label: 'Open Headroom', click: () => showPanel() },
    { label: 'Refresh now', click: () => engine.refreshAll() },
    { type: 'separator' },
    { label: 'Show desktop widget', type: 'checkbox', checked: store.settings.showWidget, click: (item) => setWidgetVisible(item.checked) },
    { label: 'Connections…', click: () => showPanel({ view: 'connections' }) },
    { type: 'separator' },
    { label: 'Quit Headroom', click: () => app.quit() },
  ]);
}

function refreshTrayMenu() {
  // Linux only shows a tray menu that was set up front; macOS and Windows pop it on right-click.
  if (process.platform === 'linux' && tray) tray.setContextMenu(trayMenu());
}

function updateTray(snapshot) {
  if (!tray) return;
  const lines = [];
  let top = null;
  for (const s of snapshot.sources) {
    if (s.headline) {
      lines.push(`${s.name}: ${Math.round(s.headline.usedPct)}% (${s.headline.label.toLowerCase()})`);
      if (!top || s.headline.usedPct > top.usedPct) top = s.headline;
    } else if (s.balance) {
      lines.push(`${s.name}: $${s.balance.remaining.toFixed(2)} left`);
    } else if (s.spend) {
      lines.push(`${s.name}: $${s.spend.month.toFixed(2)} this month`);
    }
  }
  tray.setToolTip(lines.length ? `Headroom\n${lines.join('\n')}` : 'Headroom');
  if (isMac) tray.setTitle(top ? ` ${Math.round(top.usedPct)}%` : '');
}

// ---- snapshot fan-out -----------------------------------------------------------

function onSnapshot(snapshot) {
  for (const win of [panel, widget]) {
    if (win && !win.isDestroyed()) win.webContents.send('snapshot', snapshot);
  }
  updateTray(snapshot);
  maybeAlert(snapshot);
}

// One notification per meter, per window, per threshold.
function maybeAlert(snapshot) {
  if (!store.settings.alerts || !Notification.isSupported()) return;
  for (const s of snapshot.sources) {
    if (s.stale) continue;
    // Credits are watched like any other limit.
    const credit = s.credits?.usedPct != null
      ? [{ key: 'credits', label: s.credits.label, usedPct: s.credits.usedPct, resetsAt: s.credits.resetsAt }] : [];
    for (const m of [...s.meters, ...credit]) {
      const threshold = [95, store.settings.alertAt].find((t) => m.usedPct >= t);
      if (!threshold) continue;
      const key = `${s.id}|${m.key}|${m.resetsAt}|${threshold}`;
      const lower = `${s.id}|${m.key}|${m.resetsAt}|95`;
      if (alerted.has(key) || alerted.has(lower)) continue;
      alerted.add(key);
      const when = m.resetsAt ? ` Resets ${new Date(m.resetsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.` : '';
      const n = new Notification({
        title: `${s.name}: ${Math.round(m.usedPct)}% of ${m.label.toLowerCase()} limit used`,
        body: `${Math.max(0, 100 - Math.round(m.usedPct))}% left.${when}`,
      });
      n.on('click', () => showPanel());
      n.show();
    }
  }
}

async function fullState() {
  return {
    platform: process.platform,
    version: app.getVersion(),
    onboarded: store.onboarded,
    settings: store.settings,
    catalog: catalog(),
    connected: engine.connected().map((i) => i.instanceId),
    accounts: Object.fromEntries(catalog().filter((s) => s.kind === 'api').map((s) => [s.id, store.accountsOf(s.id)])),
    detection: await engine.detectAll(),
    snapshot: engine.snapshot(),
  };
}

async function broadcastState() {
  const state = await fullState();
  for (const win of [panel, widget]) {
    if (win && !win.isDestroyed()) win.webContents.send('state', state);
  }
}

function applyLoginItem() {
  const openAtLogin = store.settings.launchAtLogin;
  if (app.isPackaged) return app.setLoginItemSettings({ openAtLogin });
  // Started through npm: Windows can relaunch the runtime with the app's folder.
  // macOS only registers real app bundles, so there it needs the installer.
  if (process.platform === 'win32') {
    app.setLoginItemSettings({ openAtLogin, path: process.execPath, args: [app.getAppPath()] });
  }
}

// ---- IPC ------------------------------------------------------------------------

const ALLOWED_LINKS = /^https:\/\/([a-z0-9-]+\.)*(claude\.com|claude\.ai|anthropic\.com|openai\.com|openrouter\.ai|github\.com|google\.com)(\/|$)/i;

function registerIpc() {
  const known = new Set(catalog().map((s) => s.id));
  const source = (id) => { if (!known.has(id)) throw new Error('Unknown connection'); return catalog().find((s) => s.id === id); };

  ipcMain.handle('state', fullState);

  ipcMain.handle('connect', async (_e, id, key, label) => {
    const src = source(id);
    let instanceId = id;
    if (src.kind === 'api') {
      const trimmed = String(key || '').trim();
      if (!trimmed) return { ok: false, error: 'Paste a key first.' };
      if (store.hasKey(id, trimmed)) return { ok: false, error: 'That key is already connected.' };
      const result = await engine.test(id, trimmed);
      if (result.status !== 'ok') return { ok: false, error: result.error };
      try {
        instanceId = store.addAccount(id, trimmed, String(label || '').trim() || result.keyLabel || '');
      } catch (err) { return { ok: false, error: err.message }; }
    } else {
      store.connectPlan(id);
    }
    engine.refresh(instanceId);
    broadcastState();
    return { ok: true };
  });

  // `id` is an instance id: a plan's source id, or `<source id>#<n>` for one key.
  ipcMain.handle('disconnect', (_e, id) => {
    source(split(String(id)).sourceId);
    store.disconnect(id);
    engine.forget(id);
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle('rename', (_e, id, label) => {
    source(split(String(id)).sourceId);
    store.rename(String(id), label);
    engine.emit('change', engine.snapshot());
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle('refresh', () => engine.refreshAll().then(() => true));

  ipcMain.handle('set-setting', (_e, key, value) => {
    if (key === 'showWidget') return setWidgetVisible(Boolean(value));
    if (key === 'alertAt') value = Math.min(95, Math.max(50, Number(value) || 80));
    else value = Boolean(value);
    store.setSetting(key, value);
    if (key === 'launchAtLogin') applyLoginItem();
    if (key === 'widgetOnTop' && widget) widget.setAlwaysOnTop(value);
    broadcastState();
  });

  ipcMain.handle('finish-onboarding', () => {
    store.setOnboarded();
    applyLoginItem();
    if (store.settings.showWidget) createWidget();
    broadcastState();
  });

  ipcMain.on('open-external', (_e, url) => {
    if (typeof url === 'string' && ALLOWED_LINKS.test(url)) shell.openExternal(url);
  });
  ipcMain.on('show-panel', (_e, view) => showPanel({ view: typeof view === 'string' ? view : undefined }));
  ipcMain.on('hide-panel', () => { if (store.onboarded) panel.hide(); });
  ipcMain.on('quit', () => app.quit());

  ipcMain.on('widget-height', (e, height) => {
    if (!widget || e.sender !== widget.webContents) return;
    const h = Math.min(900, Math.max(60, Math.round(Number(height) || 0)));
    const [x, y] = widget.getPosition();
    widget.setBounds({ x, y, width: WIDGET_WIDTH, height: h });
  });

  ipcMain.on('widget-menu', (e) => {
    if (!widget || e.sender !== widget.webContents) return;
    Menu.buildFromTemplate([
      { label: 'Open Headroom', click: () => showPanel() },
      { label: 'Refresh now', click: () => engine.refreshAll() },
      { type: 'separator' },
      { label: 'Keep on top', type: 'checkbox', checked: store.settings.widgetOnTop, click: (item) => {
        store.setSetting('widgetOnTop', item.checked);
        widget?.setAlwaysOnTop(item.checked);
        broadcastState();
      } },
      { label: 'Hide widget', click: () => setWidgetVisible(false) },
    ]).popup({ window: widget });
  });
}
