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

// macOS: an npm install has no app to click. This puts a small launcher in
// ~/Applications so Headroom shows up in Spotlight and Launchpad. It only runs
// this command; it is created on this computer, so macOS does not block it.
function ensureMacApp() {
  if (process.platform !== 'darwin' || process.env.HEADROOM_NO_APP) return null;
  try {
    const app = path.join(os.homedir(), 'Applications', 'Headroom.app');
    const exe = path.join(app, 'Contents', 'MacOS', 'Headroom');
    const quote = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;
    const script = [
      '#!/bin/sh',
      '# Created by the `headroom` command (npm install). Safe to delete.',
      `export PATH=${quote(path.dirname(process.execPath))}:"$PATH":/usr/local/bin:/opt/homebrew/bin`,
      `exec ${quote(process.execPath)} ${quote(__filename)}`,
      '',
    ].join('\n');
    let current = null;
    try { current = fs.readFileSync(exe, 'utf8'); } catch { /* not there yet */ }
    if (current === script) return null;
    // Never overwrite a real app that happens to sit there.
    if (current !== null && !current.includes('Created by the `headroom` command')) return null;
    if (current === null && fs.existsSync(app)) return null;

    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.mkdirSync(path.join(app, 'Contents', 'Resources'), { recursive: true });
    fs.writeFileSync(exe, script, { mode: 0o755 });
    fs.chmodSync(exe, 0o755);
    fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Headroom</string>
  <key>CFBundleDisplayName</key><string>Headroom</string>
  <key>CFBundleIdentifier</key><string>app.headroom.launcher</string>
  <key>CFBundleExecutable</key><string>Headroom</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${pkg.version}</string>
  <key>CFBundleVersion</key><string>${pkg.version}</string>
  <key>LSUIElement</key><true/>
</dict></plist>
`);
    makeIcon(path.join(app, 'Contents', 'Resources', 'icon.icns'));
    spawnSync('touch', [app]); // nudges Finder and Spotlight to notice it
    return current === null ? app : null;
  } catch { return null; }
}

// Best effort: without an icon the launcher still works.
function makeIcon(target) {
  const source = path.join(appDir, 'build', 'icon.png');
  if (!fs.existsSync(source)) return;
  const set = path.join(os.tmpdir(), `headroom-${process.pid}.iconset`);
  try {
    fs.mkdirSync(set, { recursive: true });
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const px = String(size * scale);
        const name = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
        spawnSync('sips', ['-z', px, px, source, '--out', path.join(set, name)], { stdio: 'ignore' });
      }
    }
    spawnSync('iconutil', ['-c', 'icns', set, '-o', target], { stdio: 'ignore' });
  } catch { /* no icon */ } finally {
    fs.rmSync(set, { recursive: true, force: true });
  }
}

if (args.includes('--help') || args.includes('-h')) {
  console.log([
    `Headroom ${pkg.version}`,
    '',
    'Usage:',
    '  headroom               start Headroom in the background',
    '  headroom --foreground  start it attached to this terminal, with logs',
    '  headroom --version     print the version',
    '  headroom --diagnose    print what Headroom can see of Antigravity (safe to share)',
    '',
    'To stop it, choose Quit from its menu bar or tray icon.',
    'On macOS, starting it once also adds a Headroom launcher to ~/Applications.',
  ].join('\n'));
  process.exit(0);
}
if (args.includes('--version') || args.includes('-v')) {
  console.log(pkg.version);
  process.exit(0);
}

if (args.includes('--diagnose')) {
  // Plain Node, no app needed: what Headroom can see of Antigravity on this computer.
  const antigravity = require(path.join(appDir, 'src', 'main', 'providers', 'antigravity-plan.js'));
  console.log(`Headroom ${pkg.version} on ${process.platform} ${os.release()} (${process.arch})`);
  antigravity.diagnose().then((report) => { console.log(`\nAntigravity\n${report}`); process.exit(0); },
    (err) => { console.error(err); process.exit(1); });
  return;
}

const { binary } = findRuntime();
const madeApp = ensureMacApp();
if (args.includes('--foreground')) {
  const child = spawn(binary, [appDir, ...extra], { stdio: 'inherit' });
  child.on('exit', (code) => process.exit(code ?? 0));
} else {
  const child = spawn(binary, [appDir, ...extra], { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', (err) => { console.error(`Could not start Headroom: ${err.message}`); process.exit(1); });
  child.unref();
  const where = process.platform === 'darwin' ? 'menu bar' : 'system tray';
  console.log(`Headroom is running. Look for its icon in the ${where}.`);
  if (madeApp) console.log('Added Headroom to your Applications folder: next time, open it from Spotlight or Launchpad.');
}
