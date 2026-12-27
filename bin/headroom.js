#!/usr/bin/env node
'use strict';
// `headroom` on the command line, for installs through npm.
// The app needs the Electron runtime, which is too large to ship inside the
// package; it is downloaded once into ~/.headroom/runtime on first start.

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const appDir = path.join(__dirname, '..');
const pkg = require(path.join(appDir, 'package.json'));
const wanted = String(pkg.devDependencies.electron).replace(/^[^\d]*/, '');
const runtimeDir = path.join(os.homedir(), '.headroom', 'runtime');
const split = process.argv.indexOf('--', 2);
const args = process.argv.slice(2, split === -1 ? undefined : split);
const extra = split === -1 ? [] : process.argv.slice(split + 1); // passed on to the runtime

function electronFrom(dir) {
  try {
    const entry = require.resolve('electron', { paths: [dir] });
    const version = require(path.join(path.dirname(entry), 'package.json')).version;
    const binary = require(entry);
    if (typeof binary !== 'string' || !fs.existsSync(binary)) return null;
    return { binary, version };
  } catch { return null; }
}

function sameMajor(version) { return version.split('.')[0] === wanted.split('.')[0]; }

function installRuntime() {
  console.log(`Downloading the Headroom runtime (Electron ${wanted}, one time, about 100 MB)…`);
  fs.mkdirSync(runtimeDir, { recursive: true });
  const manifest = path.join(runtimeDir, 'package.json');
  if (!fs.existsSync(manifest)) fs.writeFileSync(manifest, '{"private":true}\n');
  const done = spawnSync('npm', ['install', `electron@${wanted}`, '--no-audit', '--no-fund', '--loglevel=error'], {
    cwd: runtimeDir, stdio: 'inherit', shell: process.platform === 'win32',
  });
  if (done.status !== 0) {
    console.error('Could not download the runtime. Check your connection and run `headroom` again.');
    process.exit(1);
  }
}

function findRuntime() {
  const local = electronFrom(appDir); // a source checkout with dev dependencies
  if (local) return local;
  const cached = electronFrom(runtimeDir);
  if (cached && sameMajor(cached.version)) return cached;
  installRuntime();
  const fresh = electronFrom(runtimeDir);
  if (!fresh) {
    console.error(`The runtime did not install correctly. Delete ${runtimeDir} and run \`headroom\` again.`);
    process.exit(1);
  }
  return fresh;
}

if (args.includes('--help') || args.includes('-h')) {
  console.log([
    `Headroom ${pkg.version}`,
    '',
    'Usage:',
    '  headroom               start Headroom in the background',
    '  headroom --foreground  start it attached to this terminal, with logs',
    '  headroom --version     print the version',
    '',
    'To stop it, choose Quit from its menu bar or tray icon.',
  ].join('\n'));
  process.exit(0);
}
if (args.includes('--version') || args.includes('-v')) {
  console.log(pkg.version);
  process.exit(0);
}

const { binary } = findRuntime();
if (args.includes('--foreground')) {
  const child = spawn(binary, [appDir, ...extra], { stdio: 'inherit' });
  child.on('exit', (code) => process.exit(code ?? 0));
} else {
  const child = spawn(binary, [appDir, ...extra], { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', (err) => { console.error(`Could not start Headroom: ${err.message}`); process.exit(1); });
  child.unref();
  const where = process.platform === 'darwin' ? 'menu bar' : 'system tray';
  console.log(`Headroom is running. Look for its icon in the ${where}.`);
}
