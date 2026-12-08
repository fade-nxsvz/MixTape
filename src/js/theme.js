// Interface theme: dark (near-black) or light, or follow Windows. Every interface colour is a CSS token in the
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
function apply() {
  const t = effectiveTheme();
  document.documentElement.dataset.theme = t;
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
