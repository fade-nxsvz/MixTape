// Editor layout: either a side rail and full-height inspector or top rail and full-width timeline.
// Panel sizes and the drawer's open state are kept between sessions. When the window is too narrow, the drawer
// gives way first; the inspector never gets narrower than 260 px.
import { clamp } from './util.js';
import { layoutCanvas } from './player.js';
import { on } from './state.js';

const KEY = 'mixtape.layout';
const DEF = { drawerW: 240, inspW: 320, tlH: 300, drawerOpen: true, railTab: 'media' };
export const layoutState = (() => { try { return { ...DEF, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEF }; } })();
function save() { localStorage.setItem(KEY, JSON.stringify(layoutState)); }

const RESIZERS = 8; const MIN_PREVIEW = 360; const MIN_INSP = 260; const MIN_DRAWER = 180;

export function applyLayout() {
  const root = document.documentElement;
  const drawer = document.getElementById('drawer');
  if (!drawer) return;
  const W = window.innerWidth; const H = window.innerHeight;
  const style = getComputedStyle(root);
  const rail = parseFloat(style.getPropertyValue('--rail-w')); // zero for a horizontal rail
  const gutters = parseFloat(style.getPropertyValue('--panel-gutters')) || 0;
  const available = W - rail - gutters - RESIZERS - MIN_PREVIEW;
  let insp = clamp(layoutState.inspW, MIN_INSP, 600);
  // In a workspace, let the inspector contract before hiding the requested drawer.
  // These size limits only affect the current window, never the saved panel sizes.
  if (style.getPropertyValue('--fit-drawer') && layoutState.drawerOpen && available >= MIN_INSP + MIN_DRAWER) {
    insp = Math.min(insp, available - MIN_DRAWER);
  }
  const open = layoutState.drawerOpen && available >= insp + MIN_DRAWER;
  const drawerW = clamp(layoutState.drawerW, MIN_DRAWER, open ? Math.min(520, available - insp) : 520);
  if (!open) insp = Math.max(MIN_INSP, Math.min(insp, available));
  root.style.setProperty('--drawer-w', `${drawerW}px`);
  root.style.setProperty('--insp-w', `${insp}px`);
  const top = parseFloat(style.getPropertyValue('--top-h')) || 32;
  const railH = parseFloat(style.getPropertyValue('--rail-h')) || 0;
  const minUpper = parseFloat(style.getPropertyValue('--min-upper')) || 220;
  root.style.setProperty('--tl-h', `${clamp(layoutState.tlH, 140, Math.max(140, H - top - railH - minUpper))}px`);
  drawer.classList.toggle('hidden', !open);
  document.getElementById('drawer-resizer').classList.toggle('hidden', !open);
  document.body.classList.toggle('drawer-closed', !open);
  layoutCanvas();
}

export function setDrawerOpen(open) { layoutState.drawerOpen = !!open; save(); applyLayout(); }
export const drawerOpen = () => !document.getElementById('drawer').classList.contains('hidden');
export function rememberTab(id) { layoutState.railTab = id; save(); }

function dragResizer(id, axis, onMove) {
  const r = document.getElementById(id);
  r.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const look = document.documentElement.dataset.look;
    const reversed = axis === 'x' ? look === 'mirror' : look === 'rewind';
    const p0 = axis === 'x' ? e.clientX : e.clientY;
    // Anchor drags to the visible divider, even when the preferred size was clamped.
    const root = document.documentElement.style;
    const start = { drawerW: parseFloat(root.getPropertyValue('--drawer-w')), inspW: parseFloat(root.getPropertyValue('--insp-w')), tlH: parseFloat(root.getPropertyValue('--tl-h')) };
    r.classList.add('drag');
    const mv = (ev) => { onMove(((axis === 'x' ? ev.clientX : ev.clientY) - p0) * (reversed ? -1 : 1), start); applyLayout(); };
    const up = () => { r.classList.remove('drag'); window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); save(); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  });
}

// Names under the library's icons (looks that already name them ignore this)
export const railNames = { get: () => localStorage.getItem('mixtape.railNames') === '1', set: (v) => { localStorage.setItem('mixtape.railNames', v ? '1' : '0'); document.documentElement.toggleAttribute('data-names', v); requestAnimationFrame(applyLayout); } };

export function initLayout() {
  document.documentElement.toggleAttribute('data-names', railNames.get());
  dragResizer('drawer-resizer', 'x', (d, s) => { layoutState.drawerW = clamp(s.drawerW + d, MIN_DRAWER, 520); });
  dragResizer('insp-resizer', 'x', (d, s) => { layoutState.inspW = clamp(s.inspW - d, MIN_INSP, 600); });
  dragResizer('row-resizer', 'y', (d, s) => { layoutState.tlH = clamp(s.tlH - d, 140, window.innerHeight - 252); });
  window.addEventListener('resize', applyLayout);
  on('theme', () => requestAnimationFrame(applyLayout)); // a new look can change the rail's width
  applyLayout();
}
