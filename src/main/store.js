'use strict';
// Settings and connections, in one JSON file under the app's user-data folder.
// API keys are encrypted with the OS keychain (Keychain on macOS, DPAPI on
// Windows) through Electron's safeStorage before they touch disk.

const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = {
  onboarded: false,
  connected: {},          // sourceId -> true
  keys: {},               // sourceId -> base64 ciphertext
  settings: {
    launchAtLogin: true,
    showWidget: true,
    widgetOnTop: false,
    alerts: true,
    alertAt: 80,
    widgetPos: null,      // { x, y }
  },
};

class Store {
  constructor({ dir, safeStorage }) {
    this.file = path.join(dir, 'config.json');
    this.safeStorage = safeStorage;
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* first run */ }
    this.data = {
      ...DEFAULTS, ...saved,
      connected: { ...saved.connected },
      keys: { ...saved.keys },
      settings: { ...DEFAULTS.settings, ...saved.settings },
    };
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

  isConnected(id) { return Boolean(this.data.connected[id]); }
  connectedIds() { return Object.keys(this.data.connected).filter((id) => this.data.connected[id]); }

  canEncrypt() { return this.safeStorage.isEncryptionAvailable(); }

  connect(id, key) {
    if (key) {
      if (!this.canEncrypt()) throw new Error('This computer has no secure storage available for the key.');
      this.data.keys[id] = this.safeStorage.encryptString(key).toString('base64');
    }
    this.data.connected[id] = true;
    this.save();
  }

  disconnect(id) {
    delete this.data.connected[id];
    delete this.data.keys[id];
    this.save();
  }

  getKey(id) {
    const enc = this.data.keys[id];
    if (!enc) return null;
    try { return this.safeStorage.decryptString(Buffer.from(enc, 'base64')); } catch { return null; }
  }
}

module.exports = { Store };
