// Inspector controls of the RGB Curves and LUT effects.
import { state, commit } from './state.js';
import { el, icon, clamp, toast } from './util.js';
import { requestRender } from './player.js';
import { tok } from './theme.js';
import { curveTable, FLAT, loadCube } from './luts.js';

const CHANNELS = [['all', 'All', '--text'], ['red', 'Red', '#ff5a5a'], ['green', 'Green', '#4fd16b'], ['blue', 'Blue', '#5a94ff']]; // content colours
let channel = 'all';
export function curvesControl(fx) {
  const size = 220; const cv = el('canvas', { class: 'cv-box', width: size, height: size, title: 'Click to add a point, drag it, double-click it to remove it' });
  const pts = () => fx.params[channel].v; const colour = (c) => (c[2].startsWith('--') ? tok(c[2]) : c[2]);
  const draw = () => {
    const g = cv.getContext('2d'); g.fillStyle = tok('--raised'); g.fillRect(0, 0, size, size); g.strokeStyle = tok('--line'); g.beginPath();
    for (const q of [0.25, 0.5, 0.75]) { g.moveTo(q * size, 0); g.lineTo(q * size, size); g.moveTo(0, q * size); g.lineTo(size, q * size); } g.moveTo(0, size); g.lineTo(size, 0); g.stroke();
    for (const c of [...CHANNELS.filter((x) => x[0] !== channel), CHANNELS.find((x) => x[0] === channel)]) {
      const on = c[0] === channel; const t = curveTable(fx.params[c[0]].v, 111); if (!on && t.every((v, i) => Math.abs(v - i / 110) < 0.004)) continue;
      g.globalAlpha = on ? 1 : 0.35; g.strokeStyle = colour(c); g.lineWidth = on ? 2 : 1.2; g.beginPath(); t.forEach((v, i) => g.lineTo((i / 110) * size, (1 - v) * size)); g.stroke(); g.globalAlpha = 1;
    }
    g.fillStyle = colour(CHANNELS.find((x) => x[0] === channel)); for (const [x, y] of pts()) { g.beginPath(); g.arc(x * size, (1 - y) * size, 5, 0, Math.PI * 2); g.fill(); }
  };
  const at = (e) => { const r = cv.getBoundingClientRect(); return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp(1 - (e.clientY - r.top) / r.height, 0, 1)]; };
  const hit = ([x, y]) => pts().findIndex((p) => Math.hypot(p[0] - x, p[1] - y) < 0.05);
  cv.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return; e.preventDefault(); const p = at(e); let i = hit(p);
    if (i < 0) { const q = [p[0], curveTable(pts())[Math.round(p[0] * 255)]]; if (Math.abs(q[1] - p[1]) > 0.12) q[1] = p[1]; pts().push(q); pts().sort((a, b) => a[0] - b[0]); i = pts().indexOf(q); }
    const mv = (ev) => { const [x, y] = at(ev); const P = pts(); P[i] = [+clamp(x, i ? P[i - 1][0] + 0.01 : 0, i < P.length - 1 ? P[i + 1][0] - 0.01 : 1).toFixed(4), +y.toFixed(4)]; draw(); requestRender(); };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); commit(); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); draw(); requestRender();
  });
  cv.addEventListener('dblclick', (e) => { const i = hit(at(e)); if (i > 0 && i < pts().length - 1) { pts().splice(i, 1); draw(); requestRender(); commit(); } });
  const seg = el('div', { class: 'seg' }); const tabs = () => { seg.innerHTML = ''; for (const [id, n] of CHANNELS) seg.append(el('button', { class: id === channel ? 'active' : '', onclick: () => { channel = id; tabs(); draw(); } }, n)); };
  tabs(); draw();
  return el('div', { class: 'cv-wrap' }, seg, cv, el('button', { class: 'btn small', onclick: () => { fx.params[channel].v = FLAT(); draw(); requestRender(); commit(); } }, 'Reset this curve'));
}
export function lutControl(p) {
  const name = el('span', { class: 'muted small' }); const say = () => { const e = p.v ? loadCube(p.v) : null; name.textContent = !p.v ? 'No file chosen' : e.error ? e.error : p.v.split(/[\\/]/).pop(); };
  const pick = async () => { const f = await window.api.pickLut(); if (!f) return; const e = loadCube(f, true); await e.job; if (e.error) { toast(e.error, 'error', 7000); return; } p.v = f; if (state.project) commit(); requestRender(); say(); };
  say();
  return el('div', { class: 'field-row' }, el('button', { class: 'btn small', onclick: pick }, icon('folder', 14), 'Choose .cube file…'), name);
}
