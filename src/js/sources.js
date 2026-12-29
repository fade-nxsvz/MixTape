// Media elements per clip (video/audio), image cache, and canvas rasterizing for text and shapes.
import { mediaUrl, hexToRgba, rgbaCss } from './util.js';
import { shapeD } from './shapes.js';
import { srcRange } from './keyframes.js';
import { state } from './state.js';

const holder = document.createElement('div');
holder.style.cssText = 'position:fixed;left:-10000px;top:0;width:2px;height:2px;overflow:hidden;opacity:0;pointer-events:none';
document.body.appendChild(holder);

const els = new Map(); // clipId -> { el, src }
// a copy in a live transition slot (live.js) plays its original's element: both always show the same frame
export const elKey = (clip) => clip.srcOf || clip.id;

// Generated versions of a clip's footage (smooth slow-mo, or interpolated / enhanced for an export).
// A version covers source time [from, to] of the original file and starts at `from`.
let overrides = new Map(); // clipId -> { file, from, to }
const missing = new Set();
export function setSourceOverrides(map) { overrides = map || new Map(); }
export function smoothCovers(s, clip) {
  if (!s || !s.file) return false;
  const [a, b] = srcRange(clip);
  return a >= s.from - 1e-3 && b <= s.to + 1e-3;
}
export function sourceOf(clip, m) {
  if (clip.kind === 'video') {
    const o = overrides.get(elKey(clip));
    if (o) return { path: o.file, offset: o.from, dur: o.to - o.from, generated: true };
    const s = clip.smooth;
    if (s && s.on && smoothCovers(s, clip) && !missing.has(s.file)) return { path: s.file, offset: s.from, dur: s.to - s.from, generated: true };
    // the all-keyframe preview copy (never while exporting)
    if (m.scrub && !state.exporting && !missing.has(m.scrub) && localStorage.getItem('mixtape.scrubCopy') !== 'off') return { path: m.scrub, offset: 0, dur: m.duration || 1e9, generated: true, scrub: true };
  }
  return { path: m.proxy || m.path, offset: 0, dur: m.duration || 1e9 };
}
// the last 200 media element errors (code + Chromium's message), for diagnosis
export const mediaErrors = [];
let scrubLost = () => {};
export function setScrubLost(f) { scrubLost = f; }
export function clearMissing(file) { missing.delete(file); }
export function isMissing(file) { return missing.has(file); }

export function mediaElFor(clip, m) {
  const S = sourceOf(clip, m);
  const src = mediaUrl(S.path);
  const key = elKey(clip);
  const rec = els.get(key);
  if (rec && rec.src === src) return rec.el;
  if (rec) dropEl(key);
  const el = document.createElement(m.type === 'audio' ? 'audio' : 'video');
  el.crossOrigin = 'anonymous';
  el.preload = 'auto';
  el.playsInline = true;
  el.addEventListener('error', () => {
    const e = el.error;
    mediaErrors.push({ t: Date.now(), clip: clip.id, path: S.path, scrub: !!S.scrub, code: e && e.code, msg: e && e.message });
    if (mediaErrors.length > 200) mediaErrors.shift();
  });
  if (S.generated) el.addEventListener('error', () => { missing.add(S.path); dropEl(key); if (S.scrub) scrubLost(S.path); }, { once: true });
  // the player may already be idle when the first frame decodes: ask for one more render
  el.addEventListener('loadeddata', () => window.dispatchEvent(new Event('mt-media-ready')), { once: true });
  el.src = src;
  holder.appendChild(el);
  els.set(key, { el, src });
  return el;
}
export function existingEl(clipId) { const r = els.get(clipId); return r ? r.el : null; }
function dropEl(id) {
  const r = els.get(id);
  if (!r) return;
  try { r.el.pause(); r.el.removeAttribute('src'); r.el.load(); } catch { /* ignore */ }
  // its preview audio chain (player.js gainFor) must be taken apart, or it keeps the element alive
  if (r.el._chain) { r.el._chain.dispose(); r.el._chain = null; r.el._gain = null; }
  r.el.remove();
  els.delete(id);
}
// Let go of one clip's media element (used by throwaway renders such as preset thumbnails).
export function releaseEl(id) { dropEl(id); }
export function gcEls(validIds) { for (const id of [...els.keys()]) if (!validIds.has(id)) dropEl(id); }
export function eachEl(fn) { for (const [id, r] of els) fn(id, r.el); }

// While pictures are taken of a video, the preview loop (player.js) leaves it alone: it would move it back to the playhead.
export function holdEl(el, on) { el._held = (el._held || 0) + (on ? 1 : -1); }
// On a busy PC `seeked` can come before the new frame can be drawn, and the one before it shows (el._late). The browser says
// when the frame is there, but not while the window is covered or minimised: after one miss, stop waiting until it does again.
let silent = false;
export function seekTo(el, t, there = () => {}) {
  el._late = !!el.requestVideoFrameCallback;
  el.currentTime = t;
  if (el._late) el.requestVideoFrameCallback(() => { silent = false; el._late = false; there(); });
}
// Seek and wait until the frame at `t` can be drawn.
export function seekExact(el, t, timeout = 8000) {
  return new Promise((resolve) => {
    if (el.readyState >= 2 && Math.abs(el.currentTime - t) < 1e-4 && !el.seeking && (!el._late || silent)) { resolve(); return; }
    let sought = false; let done = false; let grace = 0;
    const fin = () => { if (done) return; done = true; el.removeEventListener('seeked', onSeeked); clearTimeout(timer); clearTimeout(grace); resolve(); };
    const onSeeked = () => {
      if (el.seeking) return; // that event was for an earlier seek
      sought = true;
      if (!el._late || silent) fin(); else if (!grace) grace = setTimeout(() => { silent = true; fin(); }, 250);
    };
    const timer = setTimeout(fin, timeout);
    el.addEventListener('seeked', onSeeked);
    seekTo(el, t, () => { if (sought) fin(); });
  });
}
export function whenReady(el, timeout = 10000) {
  return new Promise((resolve) => {
    if (el.readyState >= 2) { resolve(true); return; }
    const t = setTimeout(() => resolve(false), timeout);
    const ok = () => { clearTimeout(t); resolve(true); };
    el.addEventListener('loadeddata', ok, { once: true });
    el.addEventListener('error', () => { clearTimeout(t); resolve(false); }, { once: true });
  });
}

// ---------- images ----------
const images = new Map(); // mediaId -> HTMLImageElement
export function imageFor(m) {
  let img = images.get(m.id);
  if (!img) {
    img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.addEventListener('load', () => window.dispatchEvent(new Event('mt-media-ready')), { once: true }); // as for videos above
    img.src = mediaUrl(m.path);
    images.set(m.id, img);
  }
  return img;
}
// A file was located again (packs.js): load it afresh.
export function forgetMedia(id) { images.delete(id); placeholders.delete(id); }

// What a missing file shows on the canvas: a striped card at the media's own size with its name on it.
const placeholders = new Map(); // mediaId -> canvas
// content colours: the card is part of the picture (and of an export), so it looks the same in both themes
const PH = { bg: '#26262c', stripe: 'rgba(255,255,255,.06)', mark: '#e0a03a', name: 'rgba(255,255,255,.8)', hint: 'rgba(255,255,255,.45)' }; // content colour
export function placeholderFor(m, fallbackW = 1280, fallbackH = 720) {
  let cv = placeholders.get(m.id);
  if (cv) return cv;
  let w = m.width || fallbackW; let h = m.height || fallbackH;
  const k = Math.min(1, 1280 / Math.max(w, h)); w = Math.max(64, Math.round(w * k)); h = Math.max(64, Math.round(h * k));
  cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d');
  g.fillStyle = PH.bg; g.fillRect(0, 0, w, h);
  g.strokeStyle = PH.stripe; g.lineWidth = Math.max(6, w / 40);
  for (let x = -h; x < w; x += g.lineWidth * 3) { g.beginPath(); g.moveTo(x, h); g.lineTo(x + h, 0); g.stroke(); }
  g.strokeStyle = PH.mark; g.lineWidth = Math.max(2, Math.round(Math.min(w, h) / 120)); g.strokeRect(g.lineWidth / 2, g.lineWidth / 2, w - g.lineWidth, h - g.lineWidth);
  const fs = Math.max(12, Math.round(Math.min(w, h) / 14));
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = PH.mark; g.font = `600 ${fs}px system-ui, sans-serif`;
  g.fillText('Missing media', w / 2, h / 2 - fs * 0.8, w * 0.9);
  g.fillStyle = PH.name; g.font = `${Math.round(fs * 0.7)}px system-ui, sans-serif`;
  g.fillText(m.name || 'file', w / 2, h / 2 + fs * 0.4, w * 0.9);
  g.fillStyle = PH.hint; g.font = `${Math.round(fs * 0.55)}px system-ui, sans-serif`;
  g.fillText('Locate it in Media', w / 2, h / 2 + fs * 1.3, w * 0.9);
  placeholders.set(m.id, cv);
  return cv;
}

// Put an already loaded picture in the cache (used by the effect previews' sample scenes).
export function setImage(id, img) { images.set(id, img); }
export function imageReady(m) {
  const img = imageFor(m);
  if (img.complete) return Promise.resolve(img.naturalWidth > 0);
  // listeners, not onload: several callers may wait for the same picture
  return new Promise((r) => { img.addEventListener('load', () => r(true), { once: true }); img.addEventListener('error', () => r(false), { once: true }); });
}

// ---------- raster cache (text, shapes) ----------
const raster = new Map();
function cacheGet(key, make) {
  let v = raster.get(key);
  if (v) { raster.delete(key); raster.set(key, v); return v; }
  v = make();
  raster.set(key, v);
  if (raster.size > 80) raster.delete(raster.keys().next().value);
  return v;
}
const MAX_DIM = 8192;

function roundRect(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function rasterText(t, scale, chars = null) {
  const key = `T|${JSON.stringify(t)}|${scale}|${chars}`;
  return cacheGet(key, () => {
    let content = String(t.content ?? '');
    if (chars !== null && chars !== undefined) content = content.slice(0, Math.max(0, chars));
    if (t._cursor) content += '|'; // Text Progress typing cursor
    const lines = content.split('\n');
    const s = scale;
    const fontStr = `${t.italic ? 'italic ' : ''}${t.bold ? 'bold ' : ''}${t.size * s}px "${t.font}", "Segoe UI", sans-serif`;
    const meas = document.createElement('canvas').getContext('2d');
    meas.font = fontStr;
    if ('letterSpacing' in meas) meas.letterSpacing = `${(t.letterSpacing || 0) * s}px`;
    const widths = lines.map((l) => meas.measureText(l || ' ').width);
    const full = String(t.content ?? '').split('\n').map((l) => meas.measureText(l || ' ').width);
    const textW = Math.max(1, ...full); // box size from the full text so typewriter doesn't jump
    const lineH = t.size * (t.lineHeight || 1.15) * s;
    const fullLines = String(t.content ?? '').split('\n').length;
    const textH = Math.max(lineH, fullLines * lineH);
    const pc = t.perChar;
    const pcPad = pc ? t.size * Math.max(0, pc.scale / 100 - 1) * 0.7 + Math.max(Math.abs(pc.x), Math.abs(pc.y)) + (pc.rotation ? t.size * 0.5 : 0) : 0;
    const pad = ((t.strokeWidth || 0) + (t.shadow ? t.shadowBlur * 2 + Math.max(Math.abs(t.shadowX), Math.abs(t.shadowY)) : 0) + (t.bg ? t.bgPadding : 0) + pcPad) * s + 6;
    const cw = Math.min(MAX_DIM, Math.ceil(textW + pad * 2));
    const ch = Math.min(MAX_DIM, Math.ceil(textH + pad * 2));
    const cv = document.createElement('canvas');
    cv.width = cw; cv.height = ch;
    const ctx = cv.getContext('2d');
    if (t.bg) {
      const bp = t.bgPadding * s;
      ctx.fillStyle = rgbaCss(hexToRgba(t.bgColor, t.bgOpacity));
      roundRect(ctx, pad - bp, pad - bp, textW + bp * 2, textH + bp * 2, t.bgRadius * s);
      ctx.fill();
    }
    ctx.font = fontStr;
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${(t.letterSpacing || 0) * s}px`;
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    const drawRun = (str, x, y) => {
      if (t.shadow) {
        ctx.save();
        ctx.shadowColor = t.shadowColor; ctx.shadowBlur = t.shadowBlur * s; ctx.shadowOffsetX = t.shadowX * s; ctx.shadowOffsetY = t.shadowY * s;
        ctx.fillStyle = t.color; ctx.fillText(str, x, y);
        if (t.strokeWidth > 0) { ctx.lineWidth = t.strokeWidth * 2 * s; ctx.strokeStyle = t.strokeColor; ctx.strokeText(str, x, y); }
        ctx.restore();
      }
      if (t.strokeWidth > 0) { ctx.lineWidth = t.strokeWidth * 2 * s; ctx.strokeStyle = t.strokeColor; ctx.strokeText(str, x, y); }
      ctx.fillStyle = t.color;
      ctx.fillText(str, x, y);
    };
    // Text Transform: each character (or word) in the range is offset / scaled / rotated / faded.
    let weightAt = null; let unitOf = null;
    if (pc) {
      const src = String(t.content ?? '');
      const units = []; let n = 0; let inWord = false;
      for (const c of src) {
        if (c === '\n' || (pc.basis === 1 && /\s/.test(c))) { units.push(-1); inWord = false; continue; }
        if (pc.basis === 1) { if (!inWord) { n++; inWord = true; } units.push(n - 1); } else units.push(n++);
      }
      const a = Math.min(pc.start, pc.end) / 100; const b = Math.max(pc.start, pc.end) / 100; const soft = (pc.soft / 100) * 0.5;
      const step = (lo, hi, x) => (hi - lo < 1e-5 ? (x >= hi ? 1 : 0) : smooth(lo, hi, x));
      unitOf = (gi) => units[gi] ?? -1;
      weightAt = (k) => { if (k < 0 || !n) return 0; const f0 = (k + 0.5) / n; return step(a - soft, a, f0) * (1 - step(b, b + soft, f0)); };
    }
    const srcLines = String(t.content ?? '').split('\n');
    let gBase = 0;
    lines.forEach((line, i) => {
      const w = widths[i];
      const fw = full[i] ?? w;
      let x = pad;
      if (t.align === 'center') x = pad + (textW - fw) / 2;
      else if (t.align === 'right') x = pad + textW - fw;
      const y = pad + lineH * (i + 0.5);
      if (!pc) drawRun(line, x, y);
      else {
        const chars = [...line];
        let pre = '';
        chars.forEach((c, j) => {
          const x0 = ctx.measureText(pre).width; pre += c;
          const cwid = ctx.measureText(c).width;
          const wgt = weightAt(unitOf(gBase + j));
          if (wgt <= 0) { drawRun(c, x + x0, y); return; }
          const sc = 1 + (pc.scale / 100 - 1) * wgt;
          ctx.save();
          ctx.globalAlpha = clampN(1 + (pc.opacity / 100 - 1) * wgt, 0, 1);
          ctx.translate(x + x0 + cwid / 2 + pc.x * s * wgt, y + pc.y * s * wgt);
          ctx.rotate((pc.rotation * wgt * Math.PI) / 180);
          ctx.scale(sc, sc);
          drawRun(c, -cwid / 2, 0);
          ctx.restore();
        });
      }
      gBase += [...(srcLines[i] ?? line)].length + 1;
    });
    return { canvas: cv, w: cw / s, h: ch / s };
  });
}

// ---------- shapes ----------
// Outline of a path as polylines with cumulative length, sampled with an SVG path element.
const svgNS = 'http://www.w3.org/2000/svg';
const svgHost = document.createElementNS(svgNS, 'svg');
svgHost.setAttribute('width', '0'); svgHost.setAttribute('height', '0');
holder.appendChild(svgHost);
const svgPath = document.createElementNS(svgNS, 'path');
svgHost.appendChild(svgPath);
const outlines = new Map();
function outlineOf(d) {
  let o = outlines.get(d);
  if (o) return o;
  svgPath.setAttribute('d', d);
  const L = svgPath.getTotalLength() || 1;
  const n = Math.round(clampN(L / 3, 64, 2400));
  const step = L / n;
  const runs = []; let cur = [];
  let prev = null;
  for (let i = 0; i <= n; i++) {
    const p = svgPath.getPointAtLength((i / n) * L);
    const q = { x: p.x, y: p.y, u: i / n };
    if (prev && Math.hypot(q.x - prev.x, q.y - prev.y) > step * 3) { if (cur.length > 1) runs.push(cur); cur = []; }
    cur.push(q); prev = q;
  }
  if (cur.length > 1) runs.push(cur);
  o = { runs, L };
  outlines.set(d, o);
  if (outlines.size > 200) outlines.delete(outlines.keys().next().value);
  return o;
}
const clampN = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (a, b, x) => { const t = clampN((x - a) / (b - a || 1e-6), 0, 1); return t * t * (3 - 2 * t); };

// Is outline position u (0..1) inside the visible trim range?
function trimTest(trim) {
  if (!trim) return () => true;
  let a = Math.min(trim.start, trim.end) / 100; let b = Math.max(trim.start, trim.end) / 100;
  if (b - a >= 0.9999) return () => true;
  if (b - a <= 1e-4) return () => false;
  const off = (trim.offset || 0) / 100;
  a += off; b += off;
  return (u) => { const v = u - Math.floor(u - a); return v >= a && v <= b; };
}
function taperMul(tp) {
  if (!tp) return () => 1;
  const off = (tp.offset || 0) / 100;
  return (u) => {
    const v = ((u - off) % 1 + 1) % 1;
    let m = 1;
    if (tp.startLen > 0) m = Math.min(m, tp.startW / 100 + (1 - tp.startW / 100) * smooth(0, tp.startLen / 100, v));
    if (tp.endLen > 0) m = Math.min(m, tp.endW / 100 + (1 - tp.endW / 100) * smooth(0, tp.endLen / 100, 1 - v));
    return m;
  };
}

export function rasterShape(sh, scale) {
  const key = `S|${JSON.stringify(sh)}|${scale}`;
  return cacheGet(key, () => {
    const s = scale;
    const sw = sh.strokeWidth > 0 ? sh.strokeWidth : sh.trim ? (sh.trimWidth || 8) : 0;
    const pad = sw * s + 4;
    const w = sh.w * s; const h = sh.h * s;
    const cw = Math.min(MAX_DIM, Math.ceil(w + pad * 2));
    const ch = Math.min(MAX_DIM, Math.ceil(h + pad * 2));
    const cv = document.createElement('canvas');
    cv.width = cw; cv.height = ch;
    const ctx = cv.getContext('2d');
    const d = shapeD(sh);
    const path = new Path2D(d);
    ctx.translate(pad, pad);
    ctx.scale(s, s);
    // fill (Drawing Progress can hide it or fade it in as the outline completes)
    let fillA = sh.fillOn ? 1 : 0;
    if (sh.trim && fillA) {
      const span = Math.abs(sh.trim.end - sh.trim.start) / 100;
      const mode = Math.round(sh.trimFill || 0);
      fillA = mode === 1 ? 1 : mode === 2 ? smooth(0.8, 1, span) : span >= 0.9999 ? 1 : 0;
    }
    if (fillA > 0) { ctx.globalAlpha = fillA; ctx.fillStyle = sh.fill; ctx.fill(path, 'evenodd'); ctx.globalAlpha = 1; }
    if (sw > 0) {
      let style = sh.stroke;
      if (sh.strokeGrad) { const g = ctx.createLinearGradient(0, 0, sh.w, 0); g.addColorStop(0, sh.strokeGrad[0]); g.addColorStop(1, sh.strokeGrad[1]); style = g; }
      ctx.strokeStyle = style; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.globalAlpha = sh.strokeOpacity ?? 1;
      if (!sh.trim && !sh.taper) { ctx.lineWidth = sw; ctx.stroke(path); }
      else {
        // walk the outline: only the trimmed part, with tapered width
        const { runs } = outlineOf(d);
        const vis = trimTest(sh.trim); const mul = taperMul(sh.taper);
        for (const run of runs) {
          for (let i = 1; i < run.length; i++) {
            const a = run[i - 1]; const b = run[i];
            const um = (a.u + b.u) / 2;
            if (!vis(um)) continue;
            const lw = sw * mul(um);
            if (lw <= 0.01) continue;
            ctx.lineWidth = lw;
            ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
          }
        }
      }
      ctx.globalAlpha = 1;
    }
    return { canvas: cv, w: cw / s, h: ch / s };
  });
}
