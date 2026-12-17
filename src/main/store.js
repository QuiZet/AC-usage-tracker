'use strict';
// Settings and connections, in one JSON file under the app's user-data folder.
// API keys are encrypted with the OS keychain (Keychain on macOS, DPAPI on
// Windows) through Electron's safeStorage before they touch disk.
//
// A plan connection (Claude, ChatGPT, Gemini) is on or off. A key connection
// (OpenRouter, Claude API, OpenAI API) can hold several keys, each a separate
// "account" with its own name. Every connected thing has an instance id:
// the source id for a plan, `<source id>#<n>` for a key.

const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = {
  onboarded: false,
  connected: {},          // plan sourceId -> true
  accounts: {},           // key sourceId -> [{ id, label, enc }]
  settings: {
    launchAtLogin: true,
    showWidget: true,
    widgetOnTop: false,
    alerts: true,
    alertAt: 80,
    widgetPos: null,      // { x, y }
  },
};

const split = (instanceId) => {
  const at = String(instanceId).indexOf('#');
  return at < 0 ? { sourceId: String(instanceId), accountId: null }
    : { sourceId: instanceId.slice(0, at), accountId: instanceId.slice(at + 1) };
};

class Store {
  constructor({ dir, safeStorage }) {
    this.file = path.join(dir, 'config.json');
    this.safeStorage = safeStorage;
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* first run */ }
    this.data = {
      onboarded: Boolean(saved.onboarded),
      connected: { ...saved.connected },
      accounts: Object.fromEntries(Object.entries(saved.accounts || {}).map(([k, v]) => [k, [...v]])),
      settings: { ...DEFAULTS.settings, ...saved.settings },
    };
    // 0.1.x kept one key per source in `keys`; carry those over as the first account.
    for (const [sourceId, enc] of Object.entries(saved.keys || {})) {
      if (!this.data.accounts[sourceId]?.length) this.data.accounts[sourceId] = [{ id: '1', label: '', enc }];
      delete this.data.connected[sourceId];
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  get settings() { return this.data.settings; }
  setSetting(key, value) {
    if (!(key in DEFAULTS.settings)) return;
    this.data.settings[key] = value;
    this.save();
  }

  get onboarded() { return this.data.onboarded; }
  setOnboarded() { this.data.onboarded = true; this.save(); }

  // ---- plans --------------------------------------------------------------------

  connectPlan(sourceId) { this.data.connected[sourceId] = true; this.save(); }

  // ---- keys ---------------------------------------------------------------------

  accountsOf(sourceId) {
    return (this.data.accounts[sourceId] || []).map(({ id, label }) => ({ instanceId: `${sourceId}#${id}`, label }));
  }

  hasKey(sourceId, key) {
    return (this.data.accounts[sourceId] || []).some((a) => this.decrypt(a.enc) === key);
  }

  // Stores a key and returns its instance id. An unnamed second key gets "Key 2".
  addAccount(sourceId, key, label = '') {
    if (!this.safeStorage.isEncryptionAvailable()) throw new Error('This computer has no secure storage available for the key.');
    const list = this.data.accounts[sourceId] || (this.data.accounts[sourceId] = []);
    const id = String(Math.max(0, ...list.map((a) => Number(a.id) || 0)) + 1);
    const name = String(label || '').trim().slice(0, 40) || (list.length ? `Key ${list.length + 1}` : '');
    list.push({ id, label: name, enc: this.safeStorage.encryptString(key).toString('base64') });
    this.save();
    return `${sourceId}#${id}`;
  }

  rename(instanceId, label) {
    const { sourceId, accountId } = split(instanceId);
    const account = (this.data.accounts[sourceId] || []).find((a) => a.id === accountId);
    if (!account) return;
    account.label = String(label || '').trim().slice(0, 40);
    this.save();
  }

  // ---- both ---------------------------------------------------------------------

  // Everything connected, in a stable order: [{ instanceId, sourceId, label }].
  instances(sourceIds) {
    const out = [];
    for (const sourceId of sourceIds) {
      if (this.data.connected[sourceId]) out.push({ instanceId: sourceId, sourceId, label: '' });
      for (const a of this.accountsOf(sourceId)) out.push({ ...a, sourceId });
    }
    return out;
  }

  isConnected(instanceId) {
    const { sourceId, accountId } = split(instanceId);
    if (accountId === null) return Boolean(this.data.connected[sourceId]);
    return (this.data.accounts[sourceId] || []).some((a) => a.id === accountId);
  }

  disconnect(instanceId) {
    const { sourceId, accountId } = split(instanceId);
    if (accountId === null) delete this.data.connected[sourceId];
    else this.data.accounts[sourceId] = (this.data.accounts[sourceId] || []).filter((a) => a.id !== accountId);
    this.save();
  }

  getKey(instanceId) {
    const { sourceId, accountId } = split(instanceId);
    const account = (this.data.accounts[sourceId] || []).find((a) => a.id === accountId);
    return account ? this.decrypt(account.enc) : null;
  }

  decrypt(enc) {
    try { return this.safeStorage.decryptString(Buffer.from(enc, 'base64')); } catch { return null; }
  }
}

module.exports = { Store, split };
