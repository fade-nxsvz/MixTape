// Session log (opt-in, off by default): which buttons, tabs, menus and shortcuts you use, what you drag, and when,
// so a screen recording of an editing session can be matched to exact actions and timings.
// Saved only on this computer (Documents\MixTape\Session logs, one .jsonl file per time it is turned on) and never
// sent anywhere. Text you type is never recorded, only that you typed into a field. Turning it off keeps the files.
import { state, on, selection, selectedClip } from './state.js';
import { el, toast } from './util.js';

const KEY = 'mixtape.sessionLog';
let active = false; let file = null; let buf = []; let t0 = 0; let timer = null; let badge = null;
const listeners = [];

export const sessionLogOn = () => localStorage.getItem(KEY) === '1';

export async function setSessionLog(v) {
  localStorage.setItem(KEY, v ? '1' : '0');
  if (v) await start(); else await stop();
  updateBadge();
  toast(v ? 'Session log on: your clicks, shortcuts and drags are saved to Documents\\MixTape\\Session logs' : 'Session log off. The log files are kept.', 'ok', 5000);
}
export const openSessionLogs = () => window.api.sessionLogFolder();
export const sessionLogFile = () => file; // the newest log (the self-test reads it back)

export function initSessionLog() {
  badge = el('button', { class: 'badge rec hidden', title: 'Session log is on (click to turn it off). The files stay in Documents\\MixTape\\Session logs.', onclick: () => setSessionLog(false) }, '● Session log');
  const right = document.querySelector('.top-right');
  if (right) right.prepend(badge);
  if (sessionLogOn()) start();
  updateBadge();
}
function updateBadge() { if (badge) badge.classList.toggle('hidden', !active); }

// ---------- writing ----------
const clock = () => { const d = new Date(); return `${d.toTimeString().slice(0, 8)}.${String(d.getMilliseconds()).padStart(3, '0')}`; };
function log(ev, data = {}) {
  if (!active) return;
  buf.push(JSON.stringify({ t: +((performance.now() - t0) / 1000).toFixed(2), at: clock(), ev, ...data }));
}
async function flush() {
  if (!file || !buf.length) return;
  const lines = buf; buf = [];
  try { await window.api.sessionLogAppend(file, lines); } catch (e) { console.warn('session log', e); }
}

async function start() {
  if (active) return;
  file = await window.api.sessionLogStart();
  active = true; t0 = performance.now();
  log('log started', { date: new Date().toISOString(), window: [window.innerWidth, window.innerHeight], project: state.project ? state.project.name : null });
  hook();
  timer = setInterval(flush, 2000);
}
async function stop() {
  if (!active) return;
  log('log stopped');
  active = false;
  await flush();
  clearInterval(timer); timer = null;
  for (const [target, type, fn, opt] of listeners) target.removeEventListener(type, fn, opt);
  listeners.length = 0;
}

// ---------- what was used, in words ----------
function areaOf(n) {
  if (!n || !n.closest) return 'other';
  const m = n.closest('.modal');
  if (m) { const h = m.querySelector('.modal-head'); return `dialog: ${(h ? h.textContent : '').trim().slice(0, 40)}`; }
  if (n.closest('.ctx-menu')) return 'right-click menu';
  if (n.closest('#menu')) return 'main menu';
  if (n.closest('.graph-panel')) return 'graph editor';
  if (n.closest('#lib-tabs')) return 'library tabs';
  if (n.closest('#lib-subnav')) return 'library sub-tabs';
  if (n.closest('#lib-content')) return 'library';
  if (n.closest('#insp-tabs')) return 'inspector tabs';
  if (n.closest('#insp-body')) return 'inspector';
  if (n.closest('#timeline')) return 'timeline';
  if (n.closest('#stage')) return 'preview';
  if (n.closest('.topbar')) return 'top bar';
  if (n.closest('#home')) return 'home';
  return 'other';
}
const short = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 70);
function what(n) {
  if (!n || !n.closest) return '';
  const c = n.closest('.clip');
  if (n.closest('.kfm')) return 'keyframe marker';
  if (n.closest('.trim')) return `clip ${n.closest('.trim').classList.contains('l') ? 'left' : 'right'} edge`;
  const hit = n.closest('button, select, input, textarea, label, a, .tile, .chip, .ge-prop, .lib-tab, .insp-tab, .mthumb, [title]');
  const prop = n.closest('.prop');
  const plabel = prop && prop.querySelector('.plabel');
  if (hit && plabel && !['input', 'select', 'textarea'].includes(hit.tagName.toLowerCase())) return `${short(plabel.textContent)}: ${short(hit.getAttribute('title') || hit.textContent || hit.className).slice(0, 40)}`;
  if (hit) {
    const tag = hit.tagName.toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      const row = hit.closest('.prop, .cut-row, .field-row, label');
      const lab = row && row.querySelector('.plabel, label');
      return `${tag}${hit.type ? `:${hit.type}` : ''} ${short(lab ? lab.textContent : hit.title || hit.placeholder || '')}`.trim();
    }
    if (hit.classList.contains('tile')) return `tile: ${short((hit.querySelector('.tname') || hit).textContent)}`;
    return short(hit.getAttribute('title') || hit.getAttribute('aria-label') || hit.textContent || hit.className);
  }
  if (c) return `clip (${c.className.match(/kind-(\w+)/)?.[1] || 'layer'})`;
  if (n.tagName === 'CANVAS') return `canvas ${short(n.className)}`;
  return short(n.className && typeof n.className === 'string' ? n.className : n.tagName.toLowerCase());
}
const typing = (n) => n && (n.isContentEditable || ['input', 'textarea'].includes((n.tagName || '').toLowerCase()) && !['checkbox', 'radio', 'range', 'button', 'color'].includes(n.type));

// ---------- listeners ----------
function add(target, type, fn, opt = true) { target.addEventListener(type, fn, opt); listeners.push([target, type, fn, opt]); }
let down = null; let lastDown = null; let typedIn = null; const wheels = new Map(); let editTimer = null; let edits = 0;
function hook() {
  add(document, 'pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now(), button: e.button, area: areaOf(e.target), what: what(e.target) }; lastDown = down; });
  add(document, 'pointerup', (e) => {
    if (!down) return;
    const dx = e.clientX - down.x; const dy = e.clientY - down.y;
    if (Math.hypot(dx, dy) > 5) log('drag', { area: down.area, what: down.what, button: ['left', 'middle', 'right'][down.button] || down.button, ms: Math.round(performance.now() - down.t), dx: Math.round(dx), dy: Math.round(dy) });
    down = null;
  });
  add(document, 'click', (e) => log('click', { area: areaOf(e.target), what: what(e.target) }));
  add(document, 'dblclick', (e) => log('double-click', { area: areaOf(e.target), what: what(e.target) }));
  add(document, 'contextmenu', (e) => log('right-click', { area: areaOf(e.target), what: what(e.target) }));
  add(document, 'change', (e) => {
    const n = e.target; if (typing(n)) return; // typed values are private
    log('change', { area: areaOf(n), what: what(n), value: n.type === 'checkbox' ? n.checked : n.tagName === 'SELECT' ? short(n.options[n.selectedIndex] && n.options[n.selectedIndex].text) : n.value });
  });
  add(document, 'focusout', (e) => { if (e.target === typedIn) typedIn = null; });
  add(window, 'keydown', (e) => {
    if (e.repeat || ['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (typing(e.target) && !ctrl && e.key !== 'Escape' && e.key !== 'Enter') {
      if (typedIn !== e.target) { typedIn = e.target; log('typing', { area: areaOf(e.target), what: what(e.target) }); }
      return;
    }
    const k = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
    log('key', { key: `${ctrl ? 'Ctrl+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.altKey ? 'Alt+' : ''}${k}`, area: areaOf(document.activeElement) });
  });
  add(document, 'wheel', (e) => {
    const area = areaOf(e.target); const now = performance.now();
    const w = wheels.get(area);
    if (w && now - w.last < 700) { w.n++; w.last = now; return; }
    if (w && w.n > 1) log('wheel', { area, steps: w.n, ctrl: w.ctrl, shift: w.shift });
    wheels.set(area, { n: 1, last: now, ctrl: e.ctrlKey, shift: e.shiftKey });
    log('wheel start', { area, ctrl: e.ctrlKey, shift: e.shiftKey });
  }, { capture: true, passive: true });
  // the window itself only: focus and blur of buttons and fields also reach a capturing listener on window
  add(window, 'focus', (e) => { if (e.target === window) log('app focused'); });
  add(window, 'blur', (e) => { if (e.target === window) log('app in background'); });
  add(window, 'beforeunload', () => { log('app closing'); flush(); });
}
// Which properties of the selected layer an edit changed: names like transform.anchorX or fx[wide_angle].params.strength,
// never the values. The layer as it was is kept to compare against.
let prevClip = null;
export function diffPaths(a, b, p = '', d = 0, out = []) {
  if (out.length >= 10 || a === b) return out;
  const same = typeof a === 'object' && typeof b === 'object' && a && b ? JSON.stringify(a) === JSON.stringify(b) : a === b;
  if (same) return out;
  if (d === 3 && /\.(k|v)$/.test(p)) { out.push(`${p.slice(0, -2)}${p.endsWith('.k') ? ' (keyframes)' : ''}`); return out; } // a property's value or keys
  if (d >= 4 || typeof a !== 'object' || typeof b !== 'object' || !a || !b) { out.push(p || '(layer)'); return out; }
  if (Array.isArray(a) && Array.isArray(b) && [...a, ...b].every((x) => x && typeof x === 'object' && x.type)) { // effects, by type
    if (a.length !== b.length) { out.push(`${p} (${b.length > a.length ? 'added' : 'removed'})`); return out; }
    a.forEach((x, i) => diffPaths(x, b[i], `${p}[${b[i].type}]`, d + 1, out));
    return out;
  }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diffPaths(a[k], b[k], p ? `${p}.${k}` : k, d + 1, out);
  return out;
}
function clipChanges() {
  const c = selectedClip();
  if (!c) { prevClip = null; return []; }
  const obj = JSON.parse(JSON.stringify(c));
  const out = prevClip && prevClip.id === c.id ? diffPaths(prevClip.obj, obj) : [];
  prevClip = { id: c.id, obj };
  return out;
}
// App events: what the clicks led to.
let appHooked = false; let changed = new Set(); let lastVia = null;
export function hookAppEvents() {
  if (appHooked) return; appHooked = true;
  on('select', () => { const c = selectedClip(); clipChanges(); log('selected', { layers: selection().length, kind: c ? c.kind : null }); });
  on('fxadded', ({ fx }) => log('effect added', { type: fx.type }));
  on('project', () => { // edits (commits, undo, redo), counted in bursts so a drag is one line
    if (!active) return;
    edits++;
    for (const p of clipChanges()) changed.add(p);
    if (lastDown && performance.now() - lastDown.t < 30000) lastVia = `${lastDown.area} | ${lastDown.what}`;
    clearTimeout(editTimer);
    editTimer = setTimeout(() => {
      const c = selectedClip();
      log('edit', { count: edits, layer: c ? c.kind : null, changed: [...changed].slice(0, 12), via: lastVia });
      edits = 0; changed = new Set(); lastVia = null;
    }, 400);
  });
  on('saved', () => log('project saved'));
}
