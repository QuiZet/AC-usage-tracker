'use strict';
// Draws Headroom's icons (a ring with some room left in it) without any image
// tooling: a tiny supersampling rasteriser, a PNG encoder and an ICO wrapper.
//   build/icon.png              1024px app icon (electron-builder makes .icns/.ico from it)
//   build/tray/trayTemplate*.png  macOS menu bar (black, system tints it)
//   build/tray/tray.png|ico       Windows / Linux tray

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

function png(size, rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

function ico(images) { // [{ size, data: pngBuffer }]
  const header = Buffer.alloc(6); header.writeUInt16LE(1, 2); header.writeUInt16LE(images.length, 4);
  let offset = 6 + images.length * 16;
  const entries = images.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size; e[1] = size >= 256 ? 0 : size;
    e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(data.length, 8); e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

// layers: functions (x, y in 0..1) -> [r, g, b, a] or null, painted in order.
function draw(size, layers) {
  const out = Buffer.alloc(size * size * 4);
  const S = 4;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const x = (px + (sx + 0.5) / S) / size; const y = (py + (sy + 0.5) / S) / size;
          let c = [0, 0, 0, 0];
          for (const layer of layers) {
            const p = layer(x, y);
            if (!p) continue;
            const pa = p[3]; const na = pa + c[3] * (1 - pa);
            c = na ? [(p[0] * pa + c[0] * c[3] * (1 - pa)) / na, (p[1] * pa + c[1] * c[3] * (1 - pa)) / na, (p[2] * pa + c[2] * c[3] * (1 - pa)) / na, na] : c;
          }
          r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
        }
      }
      const i = (py * size + px) * 4;
      if (a > 0) { out[i] = Math.round(r / a); out[i + 1] = Math.round(g / a); out[i + 2] = Math.round(b / a); }
      out[i + 3] = Math.round((a / (S * S)) * 255);
    }
  }
  return png(size, out);
}

const roundRect = (inset, radius, color) => (x, y) => {
  const half = 0.5 - inset;
  const dx = Math.max(Math.abs(x - 0.5) - (half - radius), 0); const dy = Math.max(Math.abs(y - 0.5) - (half - radius), 0);
  return Math.hypot(dx, dy) <= radius ? color : null;
};

// An arc from 12 o'clock, clockwise, covering `fraction` of the circle, with round ends.
const arc = (radius, width, fraction, color) => (x, y) => {
  const dx = x - 0.5; const dy = y - 0.5; const d = Math.hypot(dx, dy);
  const end = fraction * 2 * Math.PI;
  let angle = Math.atan2(dx, -dy); if (angle < 0) angle += 2 * Math.PI;
  if (Math.abs(d - radius) <= width / 2 && angle <= end) return color;
  for (const t of [0, end]) {
    if (Math.hypot(dx - radius * Math.sin(t), dy + radius * Math.cos(t)) <= width / 2) return color;
  }
  return null;
};

const out = path.join(__dirname, '..', 'build');
fs.mkdirSync(path.join(out, 'tray'), { recursive: true });

const teal = [79, 195, 161, 1];
const appIcon = (size) => draw(size, [
  roundRect(0.08, 0.19, [21, 22, 26, 1]),
  arc(0.235, 0.085, 1, [255, 255, 255, 0.1]),
  arc(0.235, 0.085, 0.64, teal),
]);
fs.writeFileSync(path.join(out, 'icon.png'), appIcon(1024));

const template = (size) => draw(size, [arc(0.34, 0.13, 1, [0, 0, 0, 0.3]), arc(0.34, 0.13, 0.64, [0, 0, 0, 1])]);
fs.writeFileSync(path.join(out, 'tray', 'trayTemplate.png'), template(18));
fs.writeFileSync(path.join(out, 'tray', 'trayTemplate@2x.png'), template(36));

const tray = (size) => draw(size, [arc(0.36, 0.17, 1, [140, 147, 160, 0.55]), arc(0.36, 0.17, 0.64, teal)]);
fs.writeFileSync(path.join(out, 'tray', 'tray.png'), tray(32));
fs.writeFileSync(path.join(out, 'tray', 'tray.ico'), ico([16, 24, 32, 48].map((size) => ({ size, data: tray(size) }))));
console.log('icons written to', out);
