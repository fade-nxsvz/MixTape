// Ruler sliders (the Alight Motion feel): tick marks scroll under a fixed accent line, like turning a dial.
// Dragging changes the value from where it is (a click never jumps it), at a sensitivity you can set;
// Shift is 10x finer, Alt 4x coarser. Double-click resets. While a ruler has focus (after a click), the mouse
// wheel nudges it one step; otherwise the wheel scrolls the panel as usual.
// Value boxes show the number in the accent colour: drag sideways on one to scrub, click to type.
import { el, icon, clamp } from './util.js';
import { on } from './state.js';
import { tok, tokA } from './theme.js';

export const SLIDER_SENS = [['0.25', 'Low'], ['0.5', 'Medium'], ['1', 'Normal']];
export const sliderPrefs = {
  get sens() { return Number(localStorage.getItem('mixtape.sliderSens') || 0.5); },
  set sens(v) { localStorage.setItem('mixtape.sliderSens', String(v)); },
  // 'dial': dragging left raises the value (Alight Motion). 'push': dragging right raises it, like the value boxes.
  get dir() { return localStorage.getItem('mixtape.sliderDir') === 'push' ? 'push' : 'dial'; },
  set dir(v) { localStorage.setItem('mixtape.sliderDir', v === 'push' ? 'push' : 'dial'); rulers.forEach((r) => r.redraw()); },
};
export const PX_PER_UNIT = 8;

// Tick spacing for a range: the smallest unit at least `step` that keeps the range under 2000 ticks.
export function rulerUnit(min, max, step) {
  const range = Math.max(1e-9, Number(max) - Number(min));
  for (const unit of [0.01, 0.1, 1, 5, 10, 100]) if (unit >= Number(step) - 1e-9 && range / unit <= 2000) return { unit, major: unit * 10 };
  return { unit: 100, major: 1000 };
}
const decimals = (s) => { const t = String(s); const i = t.indexOf('.'); return i < 0 ? 0 : Math.min(6, t.length - i - 1); };
function snapTo(v, step, min, max) {
  const st = Number(step) || 0.01;
  return clamp(+(Math.round(v / st) * st).toFixed(decimals(st)), min, max);
}
const signOf = (dir) => (dir === 'push' ? 1 : -1);
// Value after dragging the ruler dxPx pixels (dragging left raises it, like turning a dial; in 'push' mode the other way).
export function rulerValue(v0, dxPx, { unit, pxPerUnit = PX_PER_UNIT, k = 1, min, max, step, dir = sliderPrefs.dir }) {
  return snapTo(v0 + signOf(dir) * (dxPx / pxPerUnit) * unit * k, step, min, max);
}
const modK = (e) => (e.shiftKey ? 0.1 : e.altKey ? 4 : 1) * sliderPrefs.sens;

// The small buttons beside a ruler: 0 (only where 0 is in range and is not already the default) and reset.
function quickBtns(min, max, def, zero, reset) {
  const btn = (title, fn, face) => el('button', { class: 'sl-btn', title, 'aria-label': title, onclick: fn }, face);
  return [
    ...(def !== 0 && min <= 0 && max >= 0 ? [btn('Set to 0', zero, '0')] : []),
    ...(def !== undefined ? [btn('Reset to default', reset, icon('undo', 11))] : []),
  ];
}

// ---------- the ruler ----------
const rulers = new Set();
on('theme', () => rulers.forEach((r) => r.redraw()));
const ro = new ResizeObserver((entries) => entries.forEach((e) => e.target.redraw && e.target.redraw()));

export function slider({ min, max, step = 0.01, value = 0, def, onInput, onChange }) {
  min = Number(min); max = Number(max); step = Number(step) || 0.01;
  const { unit, major } = rulerUnit(min, max, step);
  const cv = el('canvas', { class: 'sl-cv' });
  const node = el('div', { class: 'sl ruler', tabindex: '-1' }, cv, el('div', { class: 'sl-line' }));
  let v = Number(value) || 0;
  node.dragging = false;
  const draw = () => {
    if (!node.isConnected) { rulers.delete(node); return; }
    rulers.add(node);
    const w = node.clientWidth; const h = node.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const flip = -signOf(sliderPrefs.dir); // the ticks move with the pointer
    const cx = w / 2; const span = (cx / PX_PER_UNIT) * unit;
    const first = Math.ceil(Math.max(min, v - span) / unit); const last = Math.floor(Math.min(max, v + span) / unit);
    const minor = tok('--ruler-tick'); const maj = tok('--ruler-tick-major');
    for (let i = first; i <= last; i++) {
      const t = i * unit;
      const x = Math.round(cx + flip * ((t - v) / unit) * PX_PER_UNIT) + 0.5;
      const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
      const isMid = !isMajor && Math.abs(t / (major / 2) - Math.round(t / (major / 2))) < 1e-6;
      const f = Math.abs(x - cx) / cx;
      g.globalAlpha = Math.max(0, 1 - f * f);
      g.strokeStyle = isMajor ? maj : minor;
      g.lineWidth = 1;
      const th = isMajor ? h * 0.62 : isMid ? h * 0.42 : h * 0.28;
      g.beginPath(); g.moveTo(x, (h - th) / 2); g.lineTo(x, (h + th) / 2); g.stroke();
    }
    g.globalAlpha = 1;
    // the ends of the range
    for (const end of [min, max]) {
      const x = cx + flip * ((end - v) / unit) * PX_PER_UNIT;
      if (x > 0 && x < w) { g.fillStyle = tokA('--accent', 0.35); g.fillRect(Math.round(x) - 1, 2, 2, h - 4); }
    }
  };
  node.redraw = draw;
  node.setValue = (x) => { v = Number(x) || 0; draw(); };
  node.getValue = () => v;
  const emit = (nv, done) => { if (nv !== v) { v = nv; draw(); onInput && onInput(v); } if (done) onChange && onChange(v); };
  node.quick = quickBtns(min, max, def, () => emit(0, true), () => emit(clamp(Number(def), min, max), true));
  node.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    node.focus({ preventScroll: true });
    try { node.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    node.dragging = true; node.classList.add('drag');
    const v0 = v; let acc = v; let lastX = e.clientX; let moved = false; const x0 = e.clientX;
    const mv = (ev) => {
      if (!moved && Math.abs(ev.clientX - x0) < 3) return;
      moved = true;
      acc = clamp(acc + signOf(sliderPrefs.dir) * ((ev.clientX - lastX) / PX_PER_UNIT) * unit * modK(ev), min, max);
      lastX = ev.clientX;
      emit(snapTo(acc, step, min, max), false);
    };
    const up = () => {
      node.removeEventListener('pointermove', mv); node.removeEventListener('pointerup', up); node.removeEventListener('pointercancel', up);
      node.dragging = false; node.classList.remove('drag');
      if (moved && v !== v0) onChange && onChange(v);
    };
    node.addEventListener('pointermove', mv); node.addEventListener('pointerup', up); node.addEventListener('pointercancel', up);
  });
  node.addEventListener('dblclick', () => { if (def !== undefined) emit(snapTo(Number(def), step, min, max), true); });
  node.addEventListener('wheel', (e) => {
    if (document.activeElement !== node) return; // scroll the panel unless this ruler was clicked
    e.preventDefault();
    emit(snapTo(v + (e.deltaY < 0 ? 1 : -1) * step * (e.shiftKey ? 0.1 : e.altKey ? 10 : 1), step, min, max), true);
  }, { passive: false });
  node.title = 'Drag sideways to change · Shift: fine · Alt: coarse · double-click: reset · click, then wheel: nudge';
  ro.observe(node);
  requestAnimationFrame(draw);
  return node;
}

// ---------- value box ----------
// A number box in the accent colour: drag sideways to scrub, click to type, arrows to nudge (Shift: x10).
export function valueBox({ value = 0, step = 0.01, min = -Infinity, max = Infinity, onInput, onChange }) {
  step = Number(step) || 0.01;
  const n = el('input', { type: 'text', class: 'vbox', inputmode: 'decimal', spellcheck: 'false', value: String(value) });
  const unit = Number.isFinite(min) && Number.isFinite(max) ? rulerUnit(min, max, step).unit : Math.max(step, 0.1);
  const read = () => { const v = parseFloat(n.value); return Number.isNaN(v) ? null : v; };
  const put = (v) => { n.value = String(+Number(v).toFixed(Math.max(decimals(step), 0))); };
  n.addEventListener('input', () => { const v = read(); if (v !== null) onInput && onInput(clamp(v, min, max)); });
  n.addEventListener('change', () => { const v = read(); if (v !== null) { const c = clamp(v, min, max); if (c !== v) put(c); } onChange && onChange(); });
  n.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { n.blur(); e.stopPropagation(); return; }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const v = snapTo((read() ?? 0) + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1), step, min, max);
      put(v); onInput && onInput(v); onChange && onChange();
    }
    e.stopPropagation();
  });
  // drag to scrub (only while not typing in it)
  n.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || document.activeElement === n) return;
    e.preventDefault();
    const x0 = e.clientX; let lastX = x0; let moved = false; let acc = read() ?? 0;
    try { n.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    const mv = (ev) => {
      if (!moved && Math.abs(ev.clientX - x0) < 3) return;
      moved = true; n.classList.add('scrub');
      acc = clamp(acc + ((ev.clientX - lastX) / PX_PER_UNIT) * unit * modK(ev), min, max);
      lastX = ev.clientX;
      const v = snapTo(acc, step, min, max);
      put(v); onInput && onInput(v);
    };
    const up = () => {
      n.removeEventListener('pointermove', mv); n.removeEventListener('pointerup', up); n.removeEventListener('pointercancel', up);
      n.classList.remove('scrub');
      if (moved) onChange && onChange(); else { n.focus(); n.select(); }
    };
    n.addEventListener('pointermove', mv); n.addEventListener('pointerup', up); n.addEventListener('pointercancel', up);
  });
  n.title = 'Drag sideways to change · click to type · arrows nudge';
  return n;
}

// ---------- paired values (X/Y, W/H) with a chain link ----------
// specs: [{ value, min, max, step }, { ... }]. One ruler drives the box last touched, or both when linked
// (linked keeps their ratio). onInput([a, b]) on every change, onChange() when an edit ends.
export function pairRow(label, specs, { linked = false, onLink, onInput, onChange, kf, active = 0, onActive } = {}) {
  const vals = specs.map((s) => Number(s.value) || 0);
  let link = !!linked;
  const boxes = specs.map((s, i) => valueBox({ ...s, onInput: (v) => setPair(i, v, true), onChange: () => onChange && onChange() }));
  boxes.forEach((b, i) => b.addEventListener('pointerdown', () => { active = i; onActive && onActive(i); mark(); }, true));
  const chain = el('button', { class: `chain ${link ? 'on' : ''}`, title: 'Link: change both together, keeping their ratio' }, icon(link ? 'link' : 'unlink', 13));
  chain.onclick = () => { link = !link; chain.classList.toggle('on', link); chain.innerHTML = ''; chain.append(icon(link ? 'link' : 'unlink', 13)); onLink && onLink(link); };
  const s0 = specs[0];
  const ruler = slider({ min: s0.min, max: s0.max, step: s0.step, value: vals[0], def: s0.def, onInput: (v) => setPair(active, v), onChange: () => onChange && onChange() });
  const mark = () => { boxes.forEach((b, i) => b.classList.toggle('act', i === active)); ruler.setValue(vals[active]); };
  const show = (skip) => boxes.forEach((b, i) => { if (i !== skip && document.activeElement !== b) b.value = String(+vals[i].toFixed(3)); });
  function setPair(i, v, fromBox) {
    const old = vals[i];
    vals[i] = v;
    if (link && old) { const j = 1 - i; const s = specs[j]; vals[j] = snapTo(vals[j] * (v / old), s.step || 0.01, s.min ?? -Infinity, s.max ?? Infinity); }
    show(fromBox ? i : -1);
    if (i === active && !ruler.dragging) ruler.setValue(vals[i]);
    onInput && onInput(vals.slice());
  }
  // the buttons act on what the ruler drives: the highlighted box, or both when linked
  const jump = (to) => {
    for (const i of link ? [0, 1] : [active]) vals[i] = to(specs[i]);
    show(-1); ruler.setValue(vals[active]);
    onInput && onInput(vals.slice()); onChange && onChange();
  };
  const row = el('div', { class: 'prop pair' },
    el('span', { class: 'plabel', title: label }, label),
    el('div', { class: 'pair-boxes' }, boxes[0], chain, boxes[1]),
    kf || el('span'),
    el('div', { class: 'pair-ruler' }, ruler, ...quickBtns(s0.min, s0.max, s0.def, () => jump(() => 0), () => jump((s) => s.def))));
  row.setPair = (i, v) => setPair(i, v);
  row.setValues = (ab) => { vals[0] = Number(ab[0]) || 0; vals[1] = Number(ab[1]) || 0; show(-1); if (!ruler.dragging) ruler.setValue(vals[active]); };
  row.isBusy = () => ruler.dragging || boxes.some((b) => document.activeElement === b || b.classList.contains('scrub'));
  mark();
  return row;
}
