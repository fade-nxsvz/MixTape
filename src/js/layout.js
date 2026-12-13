// Editor layout: icon rail | (drawer + preview) over the timeline | full-height inspector.
// Panel sizes and the drawer's open state are kept between sessions. When the window is too narrow, the drawer
// gives way first; the inspector never gets narrower than 260 px.
import { clamp } from './util.js';
import { layoutCanvas } from './player.js';
import { on } from './state.js';

const KEY = 'mixtape.layout';
const DEF = { drawerW: 240, inspW: 320, tlH: 300, drawerOpen: true, railTab: 'media' };
export const layoutState = (() => { try { return { ...DEF, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEF }; } })();
function save() { localStorage.setItem(KEY, JSON.stringify(layoutState)); }

const RESIZERS = 8; const MIN_PREVIEW = 360; const MIN_INSP = 260;

export function applyLayout() {
  const root = document.documentElement;
  const drawer = document.getElementById('drawer');
  if (!drawer) return;
  const W = window.innerWidth; const H = window.innerHeight;
  const RAIL = parseFloat(getComputedStyle(root).getPropertyValue('--rail-w')) || 44; // the look can widen the rail
  let insp = clamp(layoutState.inspW, MIN_INSP, 600);
  let drawerW = clamp(layoutState.drawerW, 180, 520);
  let open = layoutState.drawerOpen;
  if (open && RAIL + drawerW + MIN_PREVIEW + insp + RESIZERS > W) drawerW = Math.max(180, W - RAIL - MIN_PREVIEW - insp - RESIZERS);
  if (open && RAIL + drawerW + MIN_PREVIEW + insp + RESIZERS > W) open = false; // still too narrow: the drawer gives way
  if (RAIL + (open ? drawerW : 0) + MIN_PREVIEW + insp + RESIZERS > W) insp = Math.max(MIN_INSP, W - RAIL - (open ? drawerW : 0) - MIN_PREVIEW - RESIZERS);
  root.style.setProperty('--drawer-w', `${drawerW}px`);
  root.style.setProperty('--insp-w', `${insp}px`);
  root.style.setProperty('--tl-h', `${clamp(layoutState.tlH, 140, Math.max(140, H - 32 - 220))}px`);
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
    const p0 = axis === 'x' ? e.clientX : e.clientY;
    const start = { ...layoutState };
    r.classList.add('drag');
    const mv = (ev) => { onMove((axis === 'x' ? ev.clientX : ev.clientY) - p0, start); applyLayout(); };
    const up = () => { r.classList.remove('drag'); window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); save(); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  });
}

export function initLayout() {
  dragResizer('drawer-resizer', 'x', (d, s) => { layoutState.drawerW = clamp(s.drawerW + d, 180, 520); });
  dragResizer('insp-resizer', 'x', (d, s) => { layoutState.inspW = clamp(s.inspW - d, MIN_INSP, 600); });
  dragResizer('row-resizer', 'y', (d, s) => { layoutState.tlH = clamp(s.tlH - d, 140, window.innerHeight - 252); });
  window.addEventListener('resize', applyLayout);
  on('theme', () => requestAnimationFrame(applyLayout)); // a new look can change the rail's width
  applyLayout();
}
