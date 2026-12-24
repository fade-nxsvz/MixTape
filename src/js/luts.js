// Look-up tables for the RGB Curves and LUT (.cube) effects: numbers in, a small RGBA picture for the shader out.
// { key, w, h, data } is cached by the renderer under its key.
import { mediaUrl } from './util.js';

export const FLAT = () => [[0, 0], [1, 1]];
// A smooth curve through the points that never overshoots between them (monotone cubic)
export function curveTable(pts, n = 256) {
  const P = (Array.isArray(pts) && pts.length > 1 ? pts : FLAT()).slice().sort((a, b) => a[0] - b[0]); const m = P.length;
  const d = []; for (let i = 0; i < m - 1; i++) d.push((P[i + 1][1] - P[i][1]) / Math.max(1e-6, P[i + 1][0] - P[i][0]));
  const t = P.map((_, i) => (i === 0 ? d[0] : i === m - 1 ? d[m - 2] : d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2));
  for (let i = 0; i < m - 1; i++) { if (!d[i]) { t[i] = 0; t[i + 1] = 0; continue; } const a = t[i] / d[i]; const b = t[i + 1] / d[i]; const s = a * a + b * b; if (s > 9) { const k = 3 / Math.sqrt(s); t[i] = k * a * d[i]; t[i + 1] = k * b * d[i]; } }
  const out = new Float32Array(n); let i = 0;
  for (let j = 0; j < n; j++) {
    const x = j / (n - 1);
    if (x <= P[0][0]) { out[j] = P[0][1]; continue; }
    if (x >= P[m - 1][0]) { out[j] = P[m - 1][1]; continue; }
    while (i < m - 2 && x > P[i + 1][0]) i++;
    const h = P[i + 1][0] - P[i][0]; const u = (x - P[i][0]) / h; const u2 = u * u; const u3 = u2 * u;
    out[j] = (2 * u3 - 3 * u2 + 1) * P[i][1] + (u3 - 2 * u2 + u) * h * t[i] + (3 * u2 - 2 * u3) * P[i + 1][1] + (u3 - u2) * h * t[i + 1];
  }
  return out.map((v) => Math.max(0, Math.min(1, v)));
}
export function curvesLut(P) {
  const all = curveTable(P.all); const ch = [P.red, P.green, P.blue].map((c) => curveTable(c)); const data = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) { ch.forEach((t, c) => { data[i * 4 + c] = Math.round(all[Math.round(t[i] * 255)] * 255); }); data[i * 4 + 3] = 255; }
  return { key: `curves:${JSON.stringify([P.all, P.red, P.green, P.blue])}`, w: 256, h: 1, data };
}

// A 3D .cube file as n slices of n x n side by side (blue picks the slice). Throws when it isn't one.
export function parseCube(text) {
  let n = 0; let lo = [0, 0, 0]; let hi = [1, 1, 1]; const v = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim(); if (!line || line[0] === '#') continue;
    const w = line.split(/\s+/); const num = w.map(Number);
    if (w[0] === 'LUT_3D_SIZE') n = num[1]; else if (w[0] === 'DOMAIN_MIN') lo = num.slice(1, 4); else if (w[0] === 'DOMAIN_MAX') hi = num.slice(1, 4);
    else if (w[0] === 'LUT_1D_SIZE') throw new Error('This is a 1D LUT. MixTape reads 3D .cube files.');
    else if (num.length === 3 && num.every(Number.isFinite)) v.push(num);
  }
  if (!Number.isInteger(n) || n < 2 || n > 65) throw new Error('This is not a 3D .cube file (size 2 to 65).');
  if (v.length !== n * n * n) throw new Error(`The file should hold ${n * n * n} colours but has ${v.length}.`);
  if (lo.some((x) => x !== 0) || hi.some((x) => x !== 1)) throw new Error('LUTs with a colour range other than 0 to 1 are not supported.');
  const data = new Uint8Array(n * n * n * 4);
  v.forEach((c, i) => { const r = i % n; const g = Math.floor(i / n) % n; const b = Math.floor(i / (n * n)); const o = (g * n * n + b * n + r) * 4; for (let k = 0; k < 3; k++) data[o + k] = Math.round(Math.max(0, Math.min(1, c[k])) * 255); data[o + 3] = 255; });
  return { n, w: n * n, h: n, data };
}
const files = new Map(); // path -> { lut } | { error } | { job }
// again: a file that failed before is read once more (not for drawing: every failure asks for a redraw)
export function loadCube(path, again = false) {
  if (again && files.has(path) && files.get(path).error) files.delete(path);
  if (!files.has(path)) {
    const e = {}; files.set(path, e);
    e.job = fetch(mediaUrl(path), { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error('The LUT file was not found.'); return r.text(); }).then((t) => { e.lut = { key: `cube:${path}`, ...parseCube(t) }; }).catch((x) => { e.error = x.message || String(x); }).then(() => window.dispatchEvent(new Event('mt-media-ready')));
  }
  return files.get(path);
}
export const cubeLut = (P) => (P.file ? loadCube(P.file).lut || null : null);
// Every LUT the project uses is in memory afterwards. Returns a message for each one that failed.
export async function lutsReady(walk) {
  const all = new Map(); walk((c) => { for (const fx of c.effects || []) if (fx.type === 'lut_file' && fx.enabled !== false && fx.params.file && fx.params.file.v && !all.has(fx.params.file.v)) all.set(fx.params.file.v, c.name || c.kind); });
  const got = [...all].map(([path, layer]) => ({ path, layer, e: loadCube(path, true) })); await Promise.all(got.map((g) => g.e.job));
  return got.filter((g) => g.e.error).map((g) => `The LUT "${g.path.split(/[\\/]/).pop()}" on the layer "${g.layer}" can't be used: ${g.e.error}`);
}
