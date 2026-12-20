// Project canvases and DOM controls share the theme tokens in styles.css, workspaces.css and appearance.css.
// Changing appearance clears cached colors before canvas drawers repaint.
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
// The old look is a read-only fallback. Each new choice overrides only its own axis.
export const APPEARANCE = {
  look: { label: 'Layout', items: {
    rewind: 'Rewind', mirror: 'Mirror', vault: 'Vault', splice: 'Splice', folio: 'Folio',
    studio: 'Studio', compact: 'Compact', cassette: 'Cassette', ink: 'Ink', soft: 'Soft',
    cobalt: 'Graphite', capcut: 'CapCut PC', aftereffects: 'After Effects', resolve: 'DaVinci Resolve',
  } },
  palette: { label: 'UI color', items: {
    zinc: 'Zinc', fjord: 'Fjord', clay: 'Clay', onyx: 'Black / white', cobalt: 'Graphite', aftereffects: 'Grey', studio: 'Carbon', splice: 'Steel',
    folio: 'Paper', cassette: 'Sepia', ink: 'Ink', neon: 'Midnight', soft: 'Mist', capcut: 'Slate', resolve: 'Blue grey',
  } },
  highlight: { label: 'Highlights', items: {
    studio: 'Teal', splice: 'Lime', folio: 'Coral', cobalt: 'Cobalt', ember: 'Ember', sage: 'Sage',
    cassette: 'Amber', soft: 'Violet', neon: 'Rose', ink: 'Monochrome', capcut: 'Cyan', resolve: 'Tangerine',
    frost: 'Ice', brass: 'Brass', cherry: 'Cherry',
  } },
  typeface: { label: 'Text font', items: {
    segoe: 'Segoe UI', mono: 'Cascadia Mono', bahnschrift: 'Bahnschrift', calibri: 'Calibri', georgia: 'Georgia', tahoma: 'Tahoma',
  } },
};

const legacy = localStorage.getItem('mixtape.look');
const old = ['studio', 'soft', 'cassette', 'compact', 'ink', 'neon', 'cobalt', 'ember', 'sage', 'onyx',
  'capcut', 'aftereffects', 'resolve', 'splice', 'folio'].includes(legacy) ? legacy : 'studio';
const defaults = {
  look: ({ ember: 'cobalt', sage: 'cobalt', onyx: 'cobalt', neon: 'studio' })[old] || old,
  palette: ({ ember: 'cobalt', sage: 'cobalt', compact: 'studio' })[old] || old,
  highlight: ({ compact: 'cobalt', aftereffects: 'cobalt', onyx: 'ink' })[old] || old,
  typeface: ['studio', 'compact', 'ink', 'cassette', 'neon'].includes(old) ? 'mono' : 'segoe',
};

export function appearancePref(axis) {
  const value = localStorage.getItem('mixtape.ui.' + axis);
  const items = APPEARANCE[axis].items;
  return Object.hasOwn(items, value) ? value : defaults[axis];
}
export function setAppearance(axis, value) {
  if (!Object.hasOwn(APPEARANCE, axis) || !Object.hasOwn(APPEARANCE[axis].items, value)) return;
  localStorage.setItem('mixtape.ui.' + axis, value);
  apply();
}
export const lookPref = () => appearancePref('look');
export const setLookPref = value => setAppearance('look', value);

export function glowPref() {
  const value = localStorage.getItem('mixtape.ui.glow');
  return value === null ? old === 'neon' : value === '1';
}
export function setGlow(enabled) {
  localStorage.setItem('mixtape.ui.glow', enabled ? '1' : '0');
  document.documentElement.toggleAttribute('data-glow', enabled);
}

// Interface size: zooms the whole window (text, panels, icons), like Ctrl+plus in a browser.
export const SIZES = [[0.9, '90%'], [1, '100%'], [1.1, '110%'], [1.25, '125%']];
const SIZE_KEY = 'mixtape.uiSize';
export const sizePref = () => { const v = Number(localStorage.getItem(SIZE_KEY)); return SIZES.some(([f]) => f === v) ? v : 1; };
export function setSizePref(v) { localStorage.setItem(SIZE_KEY, String(v)); if (window.api && window.api.setZoom) window.api.setZoom(sizePref()); }

function apply() {
  const t = effectiveTheme();
  document.documentElement.dataset.theme = t;
  for (const axis of Object.keys(APPEARANCE)) document.documentElement.dataset[axis] = appearancePref(axis);
  document.documentElement.toggleAttribute('data-glow', glowPref());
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
