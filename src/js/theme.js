// Interface theme: dark (near-black) or light, or follow Windows, plus a look and an interface size. Every interface colour is a CSS token in the
// THEME block of styles.css; canvas drawing code reads the same tokens through tok(). Changing the theme emits 'theme'
// so canvas drawers can repaint.
import { emit } from './state.js';

const KEY = 'mixtape.theme';
const ORDER = ['dark', 'light', 'system'];
const cache = new Map();
const mq = window.matchMedia('(prefers-color-scheme: dark)');

export const themePref = () => (ORDER.includes(localStorage.getItem(KEY)) ? localStorage.getItem(KEY) : 'dark');
export function effectiveTheme() {
  const p = themePref();
  return p === 'system' ? (mq.matches ? 'dark' : 'light') : p;
}
// Looks: the same layout dressed differently (type, corners, accent colour and a few home-screen and rail changes).
// The last three borrow the colours and feel of other editors, so people used to them feel at home.
// Each works with both dark and light. Their colours are in the THEME block of styles.css, the rest just below it.
export const LOOKS = [
  { id: 'studio', name: 'MixTape-Studio', note: 'The default. Monospace type, teal, square corners, tapes in a list.' },
  { id: 'soft', name: 'MixTape-Soft', note: 'Rounded corners and Segoe UI in violet. Tapes show as picture cards and the side rail has labels.' },
  { id: 'cassette', name: 'MixTape-Cassette', note: 'Warm amber on brown-greys. Bigger tape labels, and the new-tape column moves to the right.' },
  { id: 'compact', name: 'MixTape-Compact', note: 'Blue, with tighter spacing and smaller rows, so more fits on a small screen.' },
  { id: 'ink', name: 'MixTape-Ink', note: 'Black and white with no accent colour. Thin dividers in place of boxes.' },
  { id: 'neon', name: 'MixTape-Neon', note: 'Hot pink on blue-blacks, with a soft glow on whatever is selected.' },
  // Looks for people coming from other editors: their colours and feel, on MixTape's own layout.
  { id: 'capcut', name: 'CapCut PC', note: 'Like CapCut on PC: near-black with rounded panel cards, cyan highlights, a labelled side rail and picture cards for tapes.' },
  { id: 'aftereffects', name: 'After Effects', note: 'Like Adobe After Effects: neutral greys, blue selection and playhead, panels set apart by dark seams, and layer bars in muted label colours.' },
  { id: 'resolve', name: 'DaVinci Resolve', note: 'Like DaVinci Resolve: blue-tinted greys, orange highlights, a red playhead, blue video clips and green audio.' },
];
const LOOK_KEY = 'mixtape.look';
export const lookPref = () => (LOOKS.some((l) => l.id === localStorage.getItem(LOOK_KEY)) ? localStorage.getItem(LOOK_KEY) : 'studio');
export function setLookPref(v) { localStorage.setItem(LOOK_KEY, LOOKS.some((l) => l.id === v) ? v : 'studio'); apply(); }

// Interface size: zooms the whole window (text, panels, icons), like Ctrl+plus in a browser.
export const SIZES = [[0.9, '90%'], [1, '100%'], [1.1, '110%'], [1.25, '125%']];
const SIZE_KEY = 'mixtape.uiSize';
export const sizePref = () => { const v = Number(localStorage.getItem(SIZE_KEY)); return SIZES.some(([f]) => f === v) ? v : 1; };
export function setSizePref(v) { localStorage.setItem(SIZE_KEY, String(v)); if (window.api && window.api.setZoom) window.api.setZoom(sizePref()); }

function apply() {
  const t = effectiveTheme();
  document.documentElement.dataset.theme = t;
  document.documentElement.dataset.look = lookPref();
  cache.clear();
  if (window.api && window.api.setThemeBg) window.api.setThemeBg(t);
  emit('theme', t);
}
export function setThemePref(v) {
  localStorage.setItem(KEY, ORDER.includes(v) ? v : 'dark');
  apply();
}
export function cycleTheme() { setThemePref(ORDER[(ORDER.indexOf(themePref()) + 1) % ORDER.length]); }
export function themeLabel(p = themePref()) { return { dark: 'Dark', light: 'Light', system: 'System' }[p]; }

let started = false;
export function initTheme() {
  if (started) return;
  started = true;
  apply();
  if (sizePref() !== 1 && window.api && window.api.setZoom) window.api.setZoom(sizePref());
  mq.addEventListener('change', () => { if (themePref() === 'system') apply(); });
}

// Current value of a theme token, e.g. tok('--line') -> '#1F2125'.
export function tok(name) {
  let v = cache.get(name);
  if (v === undefined) {
    v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    cache.set(name, v);
  }
  return v;
}
// Token with alpha, for canvas strokes: tokA('--accent', 0.4) -> 'rgba(34,195,166,0.4)'.
export function tokA(name, a) {
  const v = tok(name);
  const m = /^#([0-9a-f]{6})$/i.exec(v);
  if (!m) return v;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
