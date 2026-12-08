// Generates build\icon.png (512x512) — a flat cassette-tape app icon.
// Pure Node: raster into an RGBA buffer, encode a PNG with zlib. No dependencies.
// electron-builder turns this PNG into the Windows .ico at build time.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const S = 512;
const buf = new Uint8Array(S * S * 4); // RGBA, starts fully transparent

// ---- colours ----
const TEAL = [34, 195, 166];   // #22C3A6 accent
const DARK = [21, 22, 26];     // #15161A near-black
const HUB  = [13, 14, 17];     // slightly darker hub

// ---- drawing helpers (simple src-over compositing, 4x supersampled edges) ----
function px(x, y, [r, g, b], a) {
  if (x < 0 || y < 0 || x >= S || y >= S || a <= 0) return;
  const i = (y * S + x) * 4;
  const sa = a, da = buf[i + 3] / 255, out = sa + da * (1 - sa);
  if (out <= 0) return;
  for (let c = 0; c < 3; c++) buf[i + c] = Math.round((rgb(buf, i, c) * da * (1 - sa) + [r, g, b][c] * sa) / out);
  buf[i + 3] = Math.round(out * 255);
}
function rgb(b, i, c) { return b[i + c]; }
// coverage of a pixel by a shape's signed distance (>0 inside), ~1px antialias
const cover = (d) => Math.max(0, Math.min(1, d + 0.5));

function roundRect(x0, y0, x1, y1, rad, col, alpha = 1) {
  for (let y = Math.floor(y0 - 1); y <= Math.ceil(y1 + 1); y++)
    for (let x = Math.floor(x0 - 1); x <= Math.ceil(x1 + 1); x++) {
      // distance inside the rounded rectangle
      const dx = Math.max(x0 + rad - x, x - (x1 - rad), 0);
      const dy = Math.max(y0 + rad - y, y - (y1 - rad), 0);
      let d;
      if (dx > 0 && dy > 0) d = rad - Math.hypot(dx, dy);
      else d = Math.min(x - x0, x1 - x, y - y0, y1 - y);
      const a = cover(d) * alpha;
      if (a > 0) px(x, y, col, a);
    }
}
function circle(cx, cy, r, col, alpha = 1) {
  for (let y = Math.floor(cy - r - 1); y <= Math.ceil(cy + r + 1); y++)
    for (let x = Math.floor(cx - r - 1); x <= Math.ceil(cx + r + 1); x++) {
      const a = cover(r - Math.hypot(x - cx, y - cy)) * alpha;
      if (a > 0) px(x, y, col, a);
    }
}

// ---- compose the icon ----
// 1. teal rounded-square tile
roundRect(24, 24, S - 24, S - 24, 112, TEAL);
// 2. dark tape window (upper body)
roundRect(96, 150, S - 96, 312, 40, DARK);
// 3. two reels cut into the window (teal), each with a dark hub
const ry = 231;
for (const cx of [196, 316]) {
  circle(cx, ry, 54, TEAL);
  circle(cx, ry, 17, HUB);
}
// 4. the tape stretched between the reels
roundRect(196, ry - 7, 316, ry + 7, 7, HUB);
// 5. dark label bar across the lower face
roundRect(150, 346, S - 150, 392, 20, DARK);

// ---- PNG encode ----
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0, 0);
  return Buffer.concat([len, td, crc]);
}
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8;   // bit depth
ihdr[9] = 6;   // colour type RGBA
// filter byte 0 per scanline
const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0;
  for (let x = 0; x < S * 4; x++) raw[y * (S * 4 + 1) + 1 + x] = buf[y * S * 4 + x];
}
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const outDir = path.resolve(__dirname, '..', 'build');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'icon.png');
fs.writeFileSync(outFile, png);
console.log('[icon] wrote', outFile, Math.round(png.length / 1024), 'KB', `${S}x${S}`);
