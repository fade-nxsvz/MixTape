// Animated previews for the Effects, Adjust and Transitions tabs: a 2-second loop of each effect on a
// sample scene, drawn by a second renderer and cached as a strip of frames (memory and disk).
// The tile shows the strip with a CSS steps() animation, so playing 200 previews costs almost nothing.
import { Renderer } from './renderer.js';
import { makeClip } from './state.js';
import { EFFECT_MAP, controlsOf } from './effects.js';
import { newEffect } from './ops.js';
import { DEFAULT_TEXT, DEFAULT_SHAPE } from './presets.js';
import { SHAPE_DEFAULTS } from './shapes.js';
import { setImage } from './sources.js';

export const PREVIEW_VERSION = 5; // bump when the scene or timing changes
const PW = 1920; const PH = 1200; // the sample project (16:10, the tile shape)
const OW = 192; const OH = 120; // one preview frame
const FRAMES = 24; const LOOP = 2; // 2 s at 12 fps

let R = null;
const mem = new Map(); // key -> object URL of the strip
const queue = []; // { key, build, els:Set }
const waiting = new Map(); // key -> entry
let busy = false;
let pruned = false;

// ---------- sample pictures ----------
function paint(w, h, fn) { const c = document.createElement('canvas'); c.width = w; c.height = h; fn(c.getContext('2d'), w, h); return c; }
const PHOTO = { id: '__pv_photo', type: 'image', width: 1920, height: 1200, path: '' };
const CHECK = { id: '__pv_check', type: 'image', width: 1200, height: 1200, path: '' };
const MEDIA = new Map([[PHOTO.id, PHOTO], [CHECK.id, CHECK]]);
let picsReady = null;
function pictures() {
  if (picsReady) return picsReady;
  const photo = paint(1920, 1200, (g, w, h) => {
    const sky = g.createLinearGradient(0, 0, 0, h * 0.62);
    sky.addColorStop(0, '#1b2a6b'); sky.addColorStop(0.55, '#c8507a'); sky.addColorStop(1, '#ffb36b'); // content colour
    g.fillStyle = sky; g.fillRect(0, 0, w, h);
    const sx = w * 0.68; const sy = h * 0.47;
    const glow = g.createRadialGradient(sx, sy, 10, sx, sy, 420); glow.addColorStop(0, 'rgba(255,240,180,.95)'); glow.addColorStop(0.25, 'rgba(255,190,90,.55)'); glow.addColorStop(1, 'rgba(255,150,80,0)'); // content colour
    g.fillStyle = glow; g.fillRect(0, 0, w, h);
    g.fillStyle = '#fff4c8'; g.beginPath(); g.arc(sx, sy, 110, 0, Math.PI * 2); g.fill(); // content colour
    const ridge = (col, base, amp, seed) => { g.fillStyle = col; g.beginPath(); g.moveTo(0, h); for (let x = 0; x <= w; x += 40) g.lineTo(x, base - amp * (0.5 + 0.5 * Math.sin(x / 210 + seed) * Math.cos(x / 97 + seed * 2))); g.lineTo(w, h); g.fill(); };
    ridge('#6a3d8f', h * 0.6, 260, 1.3); ridge('#2e2a5c', h * 0.66, 200, 4.1); // content colour
    const lake = g.createLinearGradient(0, h * 0.66, 0, h); lake.addColorStop(0, '#ff9f6b'); lake.addColorStop(0.3, '#7a3f78'); lake.addColorStop(1, '#141433'); // content colour
    g.fillStyle = lake; g.fillRect(0, h * 0.66, w, h * 0.34);
    g.strokeStyle = 'rgba(255,230,180,.55)'; g.lineWidth = 6; // content colour
    for (let i = 0; i < 9; i++) { const y = h * 0.7 + i * 34; const half = 220 - i * 18; g.beginPath(); g.moveTo(sx - half, y); g.lineTo(sx + half, y); g.stroke(); }
    // a person and a tree (silhouettes)
    g.fillStyle = '#0d0b1e'; // content colour
    g.beginPath(); g.arc(470, 640, 46, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.moveTo(420, 700); g.lineTo(520, 700); g.lineTo(545, 900); g.lineTo(505, 900); g.lineTo(492, 1010); g.lineTo(448, 1010); g.lineTo(435, 900); g.lineTo(395, 900); g.closePath(); g.fill();
    g.fillRect(180, 520, 30, 300);
    g.beginPath(); g.arc(195, 470, 120, 0, Math.PI * 2); g.arc(120, 540, 85, 0, Math.PI * 2); g.arc(280, 540, 90, 0, Math.PI * 2); g.fill();
    g.fillRect(0, 800, 760, 400); g.beginPath(); g.ellipse(760, 800, 120, 40, 0, Math.PI, 0); g.fill();
    // balloons (colour for the colour effects)
    [['#ff3b5c', 1180, 300], ['#ffd400', 1320, 230], ['#22d3ee', 1460, 320]].forEach(([c, x, y]) => { // content colour
      g.strokeStyle = 'rgba(255,255,255,.7)'; g.lineWidth = 3; g.beginPath(); g.moveTo(x, y + 80); g.quadraticCurveTo(x + 20, y + 200, x - 10, y + 330); g.stroke(); // content colour
      const b = g.createRadialGradient(x - 25, y - 30, 8, x, y, 90); b.addColorStop(0, '#ffffff'); b.addColorStop(0.25, c); b.addColorStop(1, c); // content colour
      g.fillStyle = b; g.beginPath(); g.ellipse(x, y, 70, 85, 0, 0, Math.PI * 2); g.fill();
    });
  });
  const check = paint(1200, 1200, (g, w, h) => {
    const n = 8; const s = w / n;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { g.fillStyle = (x + y) % 2 ? '#f2f2f2' : '#3b82f6'; g.fillRect(x * s, y * s, s, s); } // content colour
    g.strokeStyle = '#ffd400'; g.lineWidth = 24; g.strokeRect(12, 12, w - 24, h - 24); // content colour
    g.fillStyle = '#ff3b5c'; g.beginPath(); g.arc(w / 2, h / 2, s * 1.1, 0, Math.PI * 2); g.fill(); // content colour
  });
  const load = (cv, m) => new Promise((res) => { const img = new Image(); img.onload = () => { setImage(m.id, img); res(); }; img.src = cv.toDataURL('image/png'); });
  picsReady = Promise.all([load(photo, PHOTO), load(check, CHECK)]);
  return picsReady;
}

// The sample photo as a media item, once it is in the image cache (preset thumbnails draw grades over it).
export async function samplePhoto() { await pictures(); return PHOTO; }

// ---------- scenes ----------
const imageClip = (m, scale = 100, extra = {}) => { const c = makeClip('image', { mediaId: m.id, duration: 10, fit: Math.min(PW / m.width, PH / m.height) }); c.transform.scale.v = scale; Object.assign(c, extra); return c; };
const project = (clips) => ({ width: PW, height: PH, fps: 30, bg: '#1a1b20', media: [PHOTO, CHECK], tracks: clips.map((c, i) => ({ id: `pvt${i}`, type: 'visual', clips: [c], hidden: false, locked: false, muted: false })).reverse() }); // content colour

// The main number of an effect, eased from "no effect" to its default and back, so the loop shows what it does.
function rampFor(def) {
  for (const p of controlsOf(def)) {
    if (p.t !== 'f' || /seed|speed|freq|phase|evol|time|rate|offset|count|octave|detail/i.test(`${p.k} ${p.n}`)) continue;
    const zero = p.min > 0 ? p.min : p.max < 0 ? p.max : 0;
    let to = p.d;
    if (Math.abs(to - zero) < 1e-6) to = zero + (p.unit === '°' ? 90 : (p.max - zero) * 0.5);
    return { k: p.k, from: zero, to };
  }
  return null;
}
function effectScene(def) {
  const fx = newEffect(def.id);
  const r = rampFor(def);
  if (r && fx.params[r.k]) fx.params[r.k].k = [{ t: 0.1, v: r.from, e: 'easeInOut' }, { t: 0.8, v: r.to, e: 'linear' }, { t: 1.45, v: r.to, e: 'easeInOut' }, { t: 1.95, v: r.from, e: 'linear' }];
  const photo = imageClip(PHOTO);
  if (def.only === 'text') {
    const t = makeClip('text', { duration: 10, extra: { text: { ...DEFAULT_TEXT, content: 'Aa', size: 420, bold: true, color: '#ffffff' } } }); // content colour
    t.effects.push(fx);
    photo.transform.opacity.v = 55;
    return project([photo, t]);
  }
  if (def.only === 'shape' || def.shape) {
    const s = makeClip('shape', { duration: 10, extra: { shape: { ...DEFAULT_SHAPE, type: 'star', ...(SHAPE_DEFAULTS.star || {}), w: 700, h: 700, fill: '#ffd400' } } }); // content colour
    s.effects.push(fx);
    photo.transform.opacity.v = 60;
    return project([photo, s]);
  }
  if (def.cat === '3D & Perspective') {
    const c = imageClip(CHECK, 72); c.effects.push(fx);
    return project([imageClip(PHOTO, 100, {}), c]);
  }
  if (def.cat === 'Move & Transform' || def.xform || def.special) {
    const bg = imageClip(CHECK, 170); bg.transform.opacity.v = 35;
    photo.transform.scale.v = 55; photo.effects.push(fx);
    return project([bg, photo]);
  }
  photo.effects.push(fx);
  return project([photo]);
}
function animScene(type) {
  const bg = imageClip(CHECK, 170); bg.transform.opacity.v = 30;
  const photo = imageClip(PHOTO, 62);
  photo.duration = 1.9; photo.start = 0.1;
  photo.animIn = { type, dur: 1.1 };
  photo.animOut = { type: 'none', dur: 0.5 };
  return project([bg, photo]);
}

// ---------- rendering ----------
function renderer() {
  if (!R) { const cv = document.createElement('canvas'); cv.width = OW; cv.height = OH; R = new Renderer(cv); }
  return R;
}
async function renderStrip(proj) {
  await pictures();
  const r = renderer();
  const strip = document.createElement('canvas'); strip.width = OW; strip.height = OH * FRAMES;
  const g = strip.getContext('2d');
  const px = new Uint8Array(OW * OH * 4);
  const img = new ImageData(OW, OH);
  const mediaOf = (id) => MEDIA.get(id);
  for (let f = 0; f < FRAMES; f++) {
    r.render(proj, (f / FRAMES) * LOOP, OW, OH, { mediaOf, pixels: px });
    for (let y = 0; y < OH; y++) img.data.set(px.subarray((OH - 1 - y) * OW * 4, (OH - y) * OW * 4), y * OW * 4); // GL rows are bottom-up
    for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
    g.putImageData(img, 0, f * OH);
  }
  return new Promise((res) => strip.toBlob(res, 'image/webp', 0.82));
}

const keyOf = (kind, id) => `${kind}-${id}-v${PREVIEW_VERSION}`;
async function pump() {
  if (busy) return;
  busy = true;
  if (!pruned) { pruned = true; window.api.previewPrune(`-v${PREVIEW_VERSION}`).catch(() => {}); }
  try {
    while (queue.length) {
      const job = queue.shift();
      waiting.delete(job.key);
      let url = mem.get(job.key);
      if (!url) {
        let bytes = await window.api.previewRead(`${job.key}.webp`).catch(() => null);
        let blob = bytes ? new Blob([bytes], { type: 'image/webp' }) : null;
        if (!blob) {
          try { blob = await renderStrip(job.build()); } catch (e) { console.warn('preview', job.key, e); blob = null; }
          if (blob) window.api.previewWrite(`${job.key}.webp`, new Uint8Array(await blob.arrayBuffer())).catch(() => {});
          await new Promise((r) => setTimeout(r, 0)); // let the UI breathe between renders
        }
        if (!blob) continue;
        url = URL.createObjectURL(blob);
        mem.set(job.key, url);
      }
      job.els.forEach((e) => show(e, url));
    }
  } finally { busy = false; }
}
function show(target, url) {
  if (!target.isConnected) return;
  const d = target.querySelector('.fx-anim') || target.appendChild(Object.assign(document.createElement('div'), { className: 'fx-anim' }));
  d.style.backgroundImage = `url("${url}")`;
  target.classList.add('has-anim');
}
const io = new IntersectionObserver((entries) => {
  for (const en of entries) {
    if (!en.isIntersecting) continue;
    io.unobserve(en.target);
    const { key, build } = en.target._pv;
    const url = mem.get(key);
    if (url) { show(en.target, url); continue; }
    let job = waiting.get(key);
    if (!job) { job = { key, build, els: new Set() }; waiting.set(key, job); queue.unshift(job); } // newest on screen first
    job.els.add(en.target);
  }
  pump();
}, { rootMargin: '200px' });

function attach(tprev, key, build) {
  tprev._pv = { key, build };
  io.observe(tprev); // the tile is not on the page yet; the observer shows it (from memory when cached)
  return tprev;
}
export function effectPreview(tprev, effectId) {
  const def = EFFECT_MAP[effectId];
  return def ? attach(tprev, keyOf('fx', effectId), () => effectScene(def)) : tprev;
}
export function animPreview(tprev, animType) {
  return animType === 'none' ? tprev : attach(tprev, keyOf('anim', animType), () => animScene(animType));
}
// For the self-test: render one strip now.
export async function previewStripFor(effectId) { return renderStrip(effectScene(EFFECT_MAP[effectId])); }
export async function animStripFor(type) { return renderStrip(animScene(type)); }
