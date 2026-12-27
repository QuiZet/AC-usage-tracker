'use strict';
// Shared helpers for the provider readers: finding CLIs, running them, HTTP.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');

const isWin = process.platform === 'win32';
const home = os.homedir();

// Apps launched from Finder / the Start menu don't get the shell's PATH, so a
// CLI installed by npm, Homebrew or a version manager is invisible unless we
// also look where those put things.
function extraDirs() {
  const dirs = [
    path.join(home, '.local', 'bin'),
    path.join(home, '.gemini', 'bin'),
    path.join(home, '.claude', 'local'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.bun', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, 'bin'),
  ];
  if (isWin) {
    if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'npm'));
    if (process.env.LOCALAPPDATA) {
      dirs.push(path.join(process.env.LOCALAPPDATA, 'agy', 'bin'));
      dirs.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'claude'));
      dirs.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'));
    }
  } else {
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
    // nvm / fnm keep one bin dir per Node version; newest first.
    for (const root of [path.join(home, '.nvm', 'versions', 'node'),
                        path.join(home, '.local', 'share', 'fnm', 'node-versions')]) {
      try {
        for (const v of fs.readdirSync(root).sort().reverse()) {
          dirs.push(path.join(root, v, 'bin'), path.join(root, v, 'installation', 'bin'));
        }
      } catch { /* not installed */ }
    }
  }
  return dirs;
}

let shellPath; // resolved once: the login shell's PATH on macOS/Linux
function loginShellPath() {
  if (shellPath !== undefined || isWin) return Promise.resolve(shellPath || '');
  return new Promise((resolve) => {
    const shell = process.env.SHELL || '/bin/sh';
    execFile(shell, ['-ilc', 'printf "%s" "$PATH"'], { timeout: 4000 }, (err, stdout) => {
      shellPath = err ? '' : String(stdout).split('\n').pop().trim();
      resolve(shellPath);
    });
  });
}

async function searchPath() {
  const parts = [
    ...(process.env.PATH || '').split(path.delimiter),
    ...(await loginShellPath()).split(path.delimiter),
    ...extraDirs(),
  ].filter(Boolean);
  return [...new Set(parts)];
}

const binaryCache = new Map();

// Absolute path of `name`, or null. A miss is re-checked on the next call so
// installing a CLI after launch is picked up without a restart.
async function findBinary(name) {
  const hit = binaryCache.get(name);
  if (hit && fs.existsSync(hit)) return hit;
  const exts = isWin ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of await searchPath()) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      try {
        if (fs.statSync(candidate).isFile()) {
          binaryCache.set(name, candidate);
          return candidate;
        }
      } catch { /* keep looking */ }
    }
  }
  return null;
}

// npm installs CLIs on Windows as .cmd shims, which only run through a shell.
// Arguments passed here are fixed strings from this codebase, never user input.
function spawnCli(bin, args, options = {}) {
  const viaShell = isWin && /\.(cmd|bat)$/i.test(bin);
  return spawn(viaShell ? `"${bin}"` : bin, args, {
    windowsHide: true,
    shell: viaShell,
    ...options,
    env: { ...process.env, PATH: [process.env.PATH, ...extraDirs()].join(path.delimiter), ...options.env },
  });
}

// Runs a CLI to completion. Resolves { code, stdout } or null on timeout / spawn failure.
function run(bin, args, { timeout = 30000, cwd, env } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnCli(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch { return resolve(null); }
    let stdout = '';
    const timer = setTimeout(() => { child.kill(); resolve(null); }, timeout);
    child.stdout.on('data', (d) => { stdout += d; });
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout }); });
  });
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

class HttpError extends Error {
  constructor(status, body) {
    super(`HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

async function getJson(url, { headers = {}, method = 'GET', body, timeout = 15000 } = {}) {
  const res = await fetch(url, {
    method,
    headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON error page */ }
  if (!res.ok) throw new HttpError(res.status, json ?? text.slice(0, 300));
  return json;
}

// A short, human message for the UI; never includes the key.
function explain(err) {
  if (err instanceof HttpError || typeof err?.status === 'number') {
    if (err.status === 401) return 'That key was rejected (401). Check it and paste it again.';
    if (err.status === 403) return 'That key is not allowed to read usage (403).';
    if (err.status === 429) return 'Rate limited. Will retry shortly.';
    if (err.status >= 500) return `The provider is having trouble (${err.status}).`;
    return `Request failed (${err.status}).`;
  }
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'Timed out reaching the provider.';
  if (err?.cause?.code === 'ENOTFOUND' || err?.code === 'ENOTFOUND') return 'No network connection.';
  return err?.message ? String(err.message).slice(0, 140) : 'Something went wrong.';
}

const startOfUtcDay = (d = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const startOfUtcMonth = (d = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
const dayKey = (d) => new Date(d).toISOString().slice(0, 10);

// Turns [{date:'YYYY-MM-DD', amount}] into the spend block every API source shares.
function spendFromDaily(daily, now = new Date()) {
  const sorted = [...daily].sort((a, b) => a.date.localeCompare(b.date));
  const today = dayKey(now);
  return {
    currency: 'USD',
    today: sorted.find((d) => d.date === today)?.amount ?? 0,
    month: sorted.reduce((sum, d) => sum + d.amount, 0),
    daily: sorted,
  };
}

module.exports = {
  isWin, home, findBinary, spawnCli, run, readJson, getJson, explain, HttpError,
  startOfUtcDay, startOfUtcMonth, dayKey, spendFromDaily,
};
