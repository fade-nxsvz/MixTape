// Player bar (transport, timecode, quality, ratio) and the on-canvas transform gizmo.
import { state, on, commit, selectedClip, select, media, ASPECTS, dimsForAspect, projectDuration, findClip, ctxTracks, ctxGroups, walkClips } from './state.js';
import { el, icon, fmtTimecode, clamp, toast } from './util.js';
import { evalProp, setValue, prop } from './keyframes.js';
import { EFFECT_MAP } from './effects.js';
import { PIN_MAX, PIN_REST } from './fx/pinwarp.js';
import { I, mul, inv, apply, applyLin, natSize, boxPoint, parentMatrix, layerSizes } from './xform.js';
import { worldMatrix, parentOf, xctxFor } from './layers.js';
import { renderer, toggle, stepFrames, requestRender, layoutCanvas } from './player.js';
import { fitFor } from './media.js';
import { returnOnStop, setReturnOnStop, onEditPrefs, anchorAlt, centerSnap } from './editprefs.js';
import { activeMasks, maskShapeAt, pathEdgeAt } from './masks.js';
import { activeCamera, cameraAt, layerPoint3D, projectPoint } from './cam3d.js';
import { keyLabel } from './shortcuts.js';
import { importPaths } from './media.js';

// Save the frame under the playhead as a PNG at the project's full size (transparent where the background is
// Transparent) into Documents\MixTape\Generated, and add it to Media. Returns the media item.
let snapping = false;
export async function saveFrame() {
  const P = state.project;
  if (!P || snapping) return null;
  snapping = true;
  try {
    if (state.playing) { toggle(); await new Promise((r) => setTimeout(r, 150)); } // pause so videos settle on one frame
    const w = P.width; const h = P.height;
    const buf = new Uint8Array(w * h * 4);
    renderer.render(P, state.time, w, h, { mediaOf: media, pixels: buf, alpha: true });
    requestRender(); // put the preview back
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const g = cv.getContext('2d'); const img = g.createImageData(w, h);
    for (let y = 0; y < h; y++) img.data.set(buf.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4); // GL rows are bottom-up
    g.putImageData(img, 0, 0);
    const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
    const file = await window.api.bgSave(`${P.name || 'Frame'} ${fmtTimecode(state.time, P.fps)}`, new Uint8Array(await blob.arrayBuffer()), 'frame');
    const [m] = await importPaths([file]);
    toast(`Frame saved to Media (${file.split(/[\\/]/).pop()})`, 'ok');
    return m || null;
  } catch (e) {
    toast(`Could not save the frame: ${e.message || e}`, 'error');
    return null;
  } finally { snapping = false; }
}

let canvas; let stage; let svg;

export function initPreview() {
  canvas = document.getElementById('canvas');
  stage = document.getElementById('stage');
  svg = document.getElementById('gizmo');
  // Enter or Escape ends drawing a pen mask
  window.addEventListener('keydown', (e) => { if (state.penMask && (e.key === 'Escape' || e.key === 'Enter') && !e.target.closest('input, textarea, select')) { e.preventDefault(); e.stopPropagation(); finishPen(); } }, true);
  // double-click a text in the preview to type
  stage.addEventListener('dblclick', async () => {
    const c = selectedClip(); if (!c || c.kind !== 'text' || state.penMask) return;
    (await import('./inspector.js')).openInspTab('text'); const ta = document.getElementById('insp-text'); if (ta) { ta.focus(); ta.select(); }
  });
  const playBtn = document.getElementById('btn-play');
  playBtn.appendChild(icon('play', 20));
  document.getElementById('btn-prev-frame').appendChild(icon('prev', 18));
  document.getElementById('btn-next-frame').appendChild(icon('next', 18));
  document.getElementById('btn-full').appendChild(icon('full', 16));
  const retBtn = document.getElementById('btn-return');
  retBtn.appendChild(icon('replay', 16));
  const drawRet = () => retBtn.classList.toggle('on', returnOnStop());
  retBtn.onclick = () => { setReturnOnStop(!returnOnStop()); toast(returnOnStop() ? 'Pausing returns the playhead to where playback started' : 'Pausing leaves the playhead where it is'); };
  drawRet(); onEditPrefs(drawRet);
  // A one-time tip for anyone who keeps reaching for the button (habit from phone editors)
  let playClicks = 0;
  playBtn.onclick = () => {
    toggle();
    if (++playClicks === 6 && !localStorage.getItem('mixtape.tipSpace')) {
      localStorage.setItem('mixtape.tipSpace', '1');
      toast(`Tip: ${keyLabel('play') || 'a key'} plays and pauses (set it in Menu > Keyboard shortcuts). All shortcuts are listed in Details.`);
    }
  };
  document.getElementById('btn-prev-frame').onclick = () => stepFrames(-1);
  document.getElementById('btn-next-frame').onclick = () => stepFrames(1);
  document.getElementById('btn-snap').appendChild(icon('snapshot', 16));
  document.getElementById('btn-snap').onclick = () => saveFrame();
  document.getElementById('btn-full').onclick =() => { document.getElementById('preview').classList.toggle('fullscreen'); setTimeout(layoutCanvas, 50); };
  on('playstate', (p) => { playBtn.innerHTML = ''; playBtn.appendChild(icon(p ? 'pause' : 'play', 20)); });

  const q = document.getElementById('quality');
  q.value = state.quality;
  q.onchange = () => { state.quality = q.value; requestRender(); updateInfo(); };
  const ratio = document.getElementById('ratio');
  Object.keys(ASPECTS).forEach((k) => ratio.appendChild(el('option', { value: k }, k)));
  // projects made from a dropped clip keep the clip's exact size ('custom'); the option only shows for them
  const customOpt = el('option', { value: 'custom' }, 'Clip');
  ratio.appendChild(customOpt);
  const showRatio = () => { const a = state.project.aspect || '16:9'; customOpt.hidden = a !== 'custom'; customOpt.textContent = `${state.project.width}×${state.project.height}`; ratio.value = a; };
  ratio.onchange = () => {
    const P = state.project;
    if (ratio.value === 'custom') return;
    const [w, h] = dimsForAspect(ratio.value);
    P.aspect = ratio.value; P.width = w; P.height = h;
    walkClips((c) => { if ((c.kind === 'video' || c.kind === 'image') && media(c.mediaId)) c.fit = fitFor(media(c.mediaId), c.fitMode); });
    layoutCanvas();
    commit();
  };

  const tcNow = document.getElementById('tc-now');
  const tcDur = document.getElementById('tc-dur');
  const updTc = () => { if (!state.project) return; tcNow.textContent = fmtTimecode(state.time, state.project.fps); tcDur.textContent = fmtTimecode(projectDuration(), state.project.fps); };
  on('time', updTc);
  on('project', () => { updTc(); showRatio(); updateInfo(); });
  on('load', () => { updTc(); showRatio(); layoutCanvas(); });
  let shown = 0;
  on('rendered', () => { drawGizmo(); if (canvas.width !== shown) { shown = canvas.width; updateInfo(); } });
  on('layout', () => { drawGizmo(); updateInfo(); });
  on('select', drawGizmo);
  on('ctx', drawGizmo);
  canvas.addEventListener('pointerdown', onCanvasDown);
  canvas.addEventListener('wheel', (e) => {
    const c = selectedClip();
    if (!c || !e.ctrlKey || c.kind === 'audio' || c.kind === 'adjustment') return;
    e.preventDefault();
    const lt = ltOf(c);
    setValue(c.transform.scale, lt, Math.max(1, evalProp(c.transform.scale, lt) * (e.deltaY < 0 ? 1.05 : 1 / 1.05)));
    requestRender();
    commitSoon();
  }, { passive: false });
}

let commitTimer = null;
function commitSoon() { clearTimeout(commitTimer); commitTimer = setTimeout(() => commit(), 400); }

function updateInfo() {
  const P = state.project;
  if (!P) return;
  const r = canvas.width ? `${canvas.width}×${canvas.height}` : '';
  const info = document.getElementById('preview-info');
  const format = `${P.width}×${P.height} · ${P.fps} fps`;
  info.textContent = `${format} · preview ${r}`;
  info.dataset.format = format;
  document.getElementById('quality').title = `Preview quality · ${info.textContent}`;
}

// project px -> stage px
function mapper() {
  const P = state.project;
  const cr = canvas.getBoundingClientRect();
  const sr = stage.getBoundingClientRect();
  const k = cr.width / P.width;
  return {
    k,
    to: ([x, y]) => [cr.left - sr.left + (x + P.width / 2) * k, cr.top - sr.top + (y + P.height / 2) * k],
    from: (cx, cy) => [(cx - cr.left) / k - P.width / 2, (cy - cr.top) / k - P.height / 2],
  };
}

// Matrix from the edited timeline to the screen (the groups we are inside, outermost first).
function ctxMatrix() {
  let m = I();
  for (const g of ctxGroups()) m = mul(m, worldMatrix(g));
  return m;
}
const offsetOf = (c) => { const f = findClip(c.id); return f ? f.offset : 0; };
const ltOf = (c) => clamp(state.time - offsetOf(c) - c.start, 0, c.duration);

// Full on-screen matrix of a layer and its box size.
function screenOf(c) {
  const size = natSize(c, state.project, layerSizes);
  if (!size) return null;
  return { m: mul(ctxMatrix(), worldMatrix(c)), size };
}
function cornersOf(c) {
  const s = screenOf(c);
  if (!s) return null;
  if (c.threeD) { // projected through the camera of the timeline the layer is on
    const tracks = xctxFor(c).tracks; const t = state.time - offsetOf(c);
    const cam = cameraAt(activeCamera(tracks, t), t, state.project);
    const W = worldMatrix(c); const lt = ltOf(c); const G = ctxMatrix();
    return [[0, 1], [1, 1], [1, 0], [0, 0]].map(([u, v]) => { const q = projectPoint(cam, layerPoint3D(c, W, lt, [(u - 0.5) * s.size.w, (0.5 - v) * s.size.h])); return apply(G, [q[0], q[1]]); });
  }
  return [boxPoint(s.m, s.size, 0, 1), boxPoint(s.m, s.size, 1, 1), boxPoint(s.m, s.size, 1, 0), boxPoint(s.m, s.size, 0, 0)]; // TL, TR, BR, BL (y down)
}
function anchorOf(c) {
  const s = screenOf(c);
  if (!s) return null;
  const lt = ltOf(c);
  return apply(s.m, [evalProp(c.transform.anchorX, lt), evalProp(c.transform.anchorY, lt)]);
}

function visibleAt(c) { const t = state.time - offsetOf(c); return t >= c.start && t < c.start + c.duration; }
const canGizmo = (c) => c && c.kind !== 'audio' && c.kind !== 'adjustment' && c.kind !== 'camera' && !(c.kind === 'scene3d' && c.scene && c.scene.camMode === 'timeline');

// Layers a collaborator has selected (collab.js): outlined in their colour.
let peerSel = [];
export function setPeerSelection(ids) { peerSel = ids || []; if (svg) drawGizmo(); }

function drawGizmo() {
  svg.innerHTML = '';
  if (state.playing || !state.project) return;
  const M = mapper();
  const ns = 'http://www.w3.org/2000/svg';
  const mk = (tag, attrs) => { const n = document.createElementNS(ns, tag); Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v)); svg.appendChild(n); return n; };
  for (const id of peerSel) {
    const o = findClip(id) && findClip(id).clip;
    if (!canGizmo(o) || !visibleAt(o)) continue;
    const p = cornersOf(o);
    if (p) mk('polygon', { points: p.map(M.to).map((q) => q.join(',')).join(' '), class: 'bbox peer' });
  }
  for (const id of state.multi) {
    const o = findClip(id) && findClip(id).clip;
    if (!canGizmo(o) || !visibleAt(o)) continue;
    const p = cornersOf(o);
    if (p) mk('polygon', { points: p.map(M.to).map((q) => q.join(',')).join(' '), class: 'bbox multi' });
  }
  const c = selectedClip();
  if (!canGizmo(c) || !visibleAt(c)) return;
  const pts = cornersOf(c);
  if (!pts) return;
  const sp = pts.map(M.to);
  const an = anchorOf(c);
  // parent link
  const par = parentOf(c);
  if (par && visibleAt(par)) {
    const pa = anchorOf(par);
    if (pa && an) { const a = M.to(an); const b = M.to(pa); mk('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: 'parent-link' }); mk('circle', { cx: b[0], cy: b[1], r: 4, class: 'parent-dot' }); }
  }
  mk('polygon', { points: sp.map((p) => p.join(',')).join(' '), class: c.kind === 'null' ? 'bbox null' : 'bbox' });
  if (an) {
    const a = M.to(an);
    const r = c.kind === 'null' ? 12 : 6;
    mk('line', { x1: a[0] - r, y1: a[1], x2: a[0] + r, y2: a[1], class: 'anchor' });
    mk('line', { x1: a[0], y1: a[1] - r, x2: a[0], y2: a[1] + r, class: 'anchor' });
    if (c.kind === 'null') mk('circle', { cx: a[0], cy: a[1], r: r * 0.6, class: 'anchor' });
    if (!c.threeD) { // drag the crosshair: moves the pivot, the layer stays where it is
      const hitA = mk('circle', { cx: a[0], cy: a[1], r: 9, class: 'anchor-hit' });
      const t = document.createElementNS(ns, 'title'); t.textContent = anchorAlt() ? 'Drag to move the layer. Alt+drag moves the anchor point (what the layer rotates and scales around).' : 'Drag to move the anchor point (what the layer rotates and scales around). The layer stays put. Snaps to the centre, corners and edges.';
      hitA.appendChild(t);
      hitA.addEventListener('pointerdown', (e) => { if (anchorAlt() && !e.altKey) onCanvasDown(e); else anchorDrag(e, c); });
    }
  }
  sp.forEach((p, i) => {
    const h = mk('rect', { x: p[0] - 5, y: p[1] - 5, width: 10, height: 10, class: 'handle' });
    h.addEventListener('pointerdown', (e) => startDrag(e, c, 'scale', i));
  });
  const top = [(sp[0][0] + sp[1][0]) / 2, (sp[0][1] + sp[1][1]) / 2];
  const center = [(sp[0][0] + sp[2][0]) / 2, (sp[0][1] + sp[2][1]) / 2];
  const dir = [top[0] - center[0], top[1] - center[1]];
  const len = Math.hypot(dir[0], dir[1]) || 1;
  const knob = [top[0] + (dir[0] / len) * 24, top[1] + (dir[1] / len) * 24];
  mk('line', { x1: top[0], y1: top[1], x2: knob[0], y2: knob[1], stroke: 'var(--accent)', 'stroke-width': 1.5 });
  const r = mk('circle', { cx: knob[0], cy: knob[1], r: 6, class: 'rot' });
  r.addEventListener('pointerdown', (e) => startDrag(e, c, 'rotate'));
  drawMasks(c, M, mk);
  if (an) drawPins(c, M, mk, an);
}

// Pin Warp pins on the selected layer: a ring where each pin sits, a dot where it pulls to. Drag the dot to bend,
// Alt+drag (or drag the ring) to move where the pin sits. Values are canvas px from the layer's anchor.
function drawPins(c, M, mk, an) {
  const lt = ltOf(c);
  (c.effects || []).forEach((fx) => {
    if (fx.type !== 'pin_warp' || fx.enabled === false) return;
    const val = (k, d) => (fx.params[k] ? evalProp(fx.params[k], lt) : d);
    const n = Math.round(val('pins', 3));
    for (let i = 1; i <= Math.min(n, PIN_MAX); i++) {
      const rest = val(`pin${i}`, PIN_REST[i - 1]); const mx = Number(val(`mx${i}`, 0)) || 0; const my = Number(val(`my${i}`, 0)) || 0;
      const R = M.to([an[0] + rest[0], an[1] + rest[1]]); const T = M.to([an[0] + rest[0] + mx, an[1] + rest[1] + my]);
      if (mx || my) mk('line', { x1: R[0], y1: R[1], x2: T[0], y2: T[1], class: 'pin-link' });
      const ring = mk('circle', { cx: R[0], cy: R[1], r: 7, class: 'pin-rest' });
      const dot = mk('circle', { cx: T[0], cy: T[1], r: 5, class: `pin-dot ${mx || my ? 'moved' : ''}` });
      const tip = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      tip.textContent = `Pin ${i}: drag to pull the picture, Alt+drag to move where the pin sits`;
      dot.appendChild(tip);
      dot.addEventListener('pointerdown', (e) => pinDrag(e, c, fx, i, e.altKey ? 'rest' : 'move', an));
      ring.addEventListener('pointerdown', (e) => pinDrag(e, c, fx, i, 'rest', an));
    }
  });
}
function pinDrag(e, c, fx, i, mode, an) {
  e.preventDefault(); e.stopPropagation();
  const M = mapper(); const lt = ltOf(c);
  const def = EFFECT_MAP.pin_warp;
  const P = (k) => { if (!fx.params[k]) { const pd = def.params.find((q) => q.k === k); fx.params[k] = prop(Array.isArray(pd.d) ? pd.d.slice() : pd.d); } return fx.params[k]; };
  const rest0 = evalProp(P(`pin${i}`), lt);
  let moved = false;
  const mv = (ev) => {
    moved = true;
    const p = M.from(ev.clientX, ev.clientY);
    const q = [p[0] - an[0], p[1] - an[1]];
    if (mode === 'rest') setValue(P(`pin${i}`), lt, [Math.round(q[0]), Math.round(q[1])]);
    else { setValue(P(`mx${i}`), lt, Math.round(q[0] - rest0[0])); setValue(P(`my${i}`), lt, Math.round(q[1] - rest0[1])); }
    requestRender();
  };
  const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); if (moved) commit(); };
  window.addEventListener('pointermove', mv);
  window.addEventListener('pointerup', up);
}

// Shape-mask outlines on the selected layer; the mask being edited gets move and resize handles.
function drawMasks(c, M, mk) {
  const pen = state.penMask ? (c.masks || []).find((m) => m.id === state.penMask) : null;
  const masks = activeMasks(c);
  if ((!masks.length && !pen) || state.maskEditOff) return;
  const S = screenOf(c);
  if (!S) return;
  const o = M.to([0, 0]); // layer matrices measure from the canvas centre
  const toScreen = mul([M.k, 0, 0, M.k, o[0], o[1]], S.m); // layer px -> stage px
  const lt = ltOf(c);
  const boxOf = (sh) => mul(toScreen, mul([Math.cos(sh.rot), Math.sin(sh.rot), -Math.sin(sh.rot), Math.cos(sh.rot), sh.x, sh.y], [1, 0, 0, 1, -sh.w / 2, -sh.h / 2]));
  // drawing a pen mask: clicks anywhere on the preview add points (drawn under the point handles)
  if (pen) {
    const sh = maskShapeAt(pen, lt); const L = boxOf(sh);
    const hit = mk('rect', { x: 0, y: 0, width: '100%', height: '100%', class: 'pen-catch' });
    hit.addEventListener('pointerdown', (e) => penClick(e, c, pen, L, sh));
    hit.addEventListener('dblclick', (e) => { e.preventDefault(); finishPen(); });
  }
  const list = pen && !masks.includes(pen) ? [...masks, pen] : masks;
  for (const m of list) {
    const sh = maskShapeAt(m, lt);
    const L = boxOf(sh);
    const active = m.id === state.maskEdit || m === pen;
    if (sh.d) mk('path', { d: sh.d, transform: `matrix(${L.join(' ')})`, class: `mask-outline ${active ? 'active' : ''}`, 'vector-effect': 'non-scaling-stroke' });
    if (!active) continue;
    if (m.type === 'path') {
      const line = mk('path', { d: sh.d, transform: `matrix(${L.join(' ')})`, class: 'pen-line', 'vector-effect': 'non-scaling-stroke' });
      if (m !== pen) line.addEventListener('dblclick', (e) => { e.preventDefault(); e.stopPropagation(); insertPoint(c, m, L, sh, apply(inv(L), svgPoint(e))); });
      else line.remove();
      drawPathPoints(c, m, L, sh, mk, lt); continue;
    }
    const ctr = apply(L, [sh.w / 2, sh.h / 2]); const cor = apply(L, [sh.w, sh.h]);
    const hc = mk('circle', { cx: ctr[0], cy: ctr[1], r: 6, class: 'mask-handle' });
    const hs = mk('rect', { x: cor[0] - 5, y: cor[1] - 5, width: 10, height: 10, class: 'mask-handle' });
    hc.addEventListener('pointerdown', (e) => maskDrag(e, c, m, toScreen, 'move'));
    hs.addEventListener('pointerdown', (e) => maskDrag(e, c, m, toScreen, 'size', sh));
  }
}
// ---------- pen masks ----------
// Points live in 0..1 of the mask's box. With keyframes, a new or removed point changes every key the same way.
const ptsNow = (m, lt) => (evalProp(m.pts, lt) || []).slice();
function editAllKeys(m, fn) { m.pts.v = fn(m.pts.v.slice()); for (const k of m.pts.k || []) k.v = fn(k.v.slice()); }
function svgPoint(e) { const r = svg.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
export function finishPen() {
  if (!state.penMask) return;
  const c = selectedClip(); for (const m of (c && c.masks) || []) if (m.id === state.penMask) delete m.drawing;
  state.penMask = null;
  commit();
}
function penClick(e, c, m, L, sh) {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const p = svgPoint(e);
  const cur = ptsNow(m, ltOf(c));
  // a click on the first point closes the path
  if (cur.length >= 6) { const f = apply(L, [cur[0] * sh.w, cur[1] * sh.h]); if (Math.hypot(f[0] - p[0], f[1] - p[1]) < 10) { finishPen(); return; } }
  const q = apply(inv(L), p);
  const nx = +(q[0] / sh.w).toFixed(4); const ny = +(q[1] / sh.h).toFixed(4);
  if (!m.drawing && insertPoint(c, m, L, sh, q)) return; // on the outline of a finished path: a point right there
  editAllKeys(m, (a) => [...a, nx, ny]);
  commit();
}
// Puts a point on the outline under q (box px), in every path key at the same place along its edge. False when q is not on it.
function insertPoint(c, m, L, sh, q) {
  const cur = ptsNow(m, ltOf(c)); if (cur.length < 6) return false;
  const e = pathEdgeAt(cur, sh.w, sh.h, q[0], q[1], m.smooth !== false, m.closed !== false);
  if (!e || e.d * Math.hypot(L[0], L[1]) > 9) return false;
  const now = [+(q[0] / sh.w).toFixed(4), +(q[1] / sh.h).toFixed(4)]; const same = JSON.stringify(cur);
  editAllKeys(m, (a) => {
    const n = a.length / 2; const j = ((e.i + 1) % n) * 2; const k = e.i * 2;
    const p = JSON.stringify(a) === same ? now : [+(a[k] + (a[j] - a[k]) * e.t).toFixed(4), +(a[k + 1] + (a[j + 1] - a[k + 1]) * e.t).toFixed(4)];
    a.splice(k + 2, 0, ...p); return a;
  });
  commit(); return true;
}
function drawPathPoints(c, m, L, sh, mk, lt) {
  const pts = ptsNow(m, lt);
  for (let i = 0; i + 1 < pts.length; i += 2) {
    const s = apply(L, [pts[i] * sh.w, pts[i + 1] * sh.h]);
    const h = mk('circle', { cx: s[0], cy: s[1], r: i === 0 ? 6 : 5, class: `mask-handle pen-pt ${i === 0 ? 'first' : ''}` });
    const t = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    t.textContent = i === 0 && state.penMask ? 'Click to close the path' : 'Drag to move this point. Alt+click removes it.';
    h.appendChild(t);
    h.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (i === 0 && state.penMask && pts.length >= 6) { finishPen(); return; }
      if (e.altKey) { if (pts.length > 6) { editAllKeys(m, (a) => { a.splice(i, 2); return a; }); commit(); } return; }
      const back = inv(L); let moved = false;
      const mv = (ev) => {
        moved = true;
        const q = apply(back, svgPoint(ev));
        const now = ptsNow(m, lt); now[i] = +(q[0] / sh.w).toFixed(4); now[i + 1] = +(q[1] / sh.h).toFixed(4);
        setValue(m.pts, lt, now);
        requestRender();
      };
      const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); if (moved) commit(); };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
    });
  }
}

function maskDrag(e, c, m, toScreen, mode, sh0) {
  e.preventDefault(); e.stopPropagation();
  const lt = ltOf(c);
  const back = inv(toScreen);
  const x0 = e.clientX; const y0 = e.clientY;
  const px = evalProp(m.x, lt); const py = evalProp(m.y, lt); const w0 = evalProp(m.w, lt); const h0 = evalProp(m.h, lt);
  const rot = sh0 ? sh0.rot : 0;
  let moved = false;
  const mv = (ev) => {
    moved = true;
    const [dx, dy] = applyLin(back, [ev.clientX - x0, ev.clientY - y0]); // in layer px
    if (mode === 'move') { setValue(m.x, lt, Math.round(px + dx)); setValue(m.y, lt, Math.round(py + dy)); }
    else {
      // project the drag onto the mask's own axes; the mask grows around its centre
      const ux = dx * Math.cos(rot) + dy * Math.sin(rot); const uy = -dx * Math.sin(rot) + dy * Math.cos(rot);
      let nw = Math.max(2, w0 + ux * 2); let nh = Math.max(2, h0 + uy * 2);
      if (ev.shiftKey) { const k = Math.max(nw / w0, nh / h0); nw = w0 * k; nh = h0 * k; }
      setValue(m.w, lt, Math.round(nw)); setValue(m.h, lt, Math.round(nh));
    }
    requestRender();
  };
  const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); if (moved) commit(); };
  window.addEventListener('pointermove', mv);
  window.addEventListener('pointerup', up);
}

// Anchor drag: the new anchor is the layer point under the pointer; position moves by the same amount (in the parent's
// space), since position is where the anchor lands, so the layer itself doesn't move. Snaps to the box's centre,
// corners and edge midpoints.
export function anchorDrag(e, c) {
  e.preventDefault(); e.stopPropagation();
  const M = mapper(); const lt = ltOf(c); const T = c.transform;
  const s = screenOf(c); if (!s) return;
  const toLayer = inv(s.m);
  const toParent = inv(mul(ctxMatrix(), parentMatrix(c, xctxFor(c))));
  const ax0 = evalProp(T.anchorX, lt) || 0; const ay0 = evalProp(T.anchorY, lt) || 0;
  const x0 = evalProp(T.x, lt); const y0 = evalProp(T.y, lt);
  const A0 = apply(s.m, [ax0, ay0]);
  const cs = cornersOf(c) || [];
  const snaps = cs.length === 4 ? [...cs, [(cs[0][0] + cs[2][0]) / 2, (cs[0][1] + cs[2][1]) / 2], ...cs.map((p, i) => [(p[0] + cs[(i + 1) % 4][0]) / 2, (p[1] + cs[(i + 1) % 4][1]) / 2])] : [];
  let moved = false;
  const mv = (ev) => {
    moved = true;
    let p = M.from(ev.clientX, ev.clientY);
    if (!(anchorAlt() ? ev.shiftKey : ev.altKey)) for (const q of snaps) if (Math.hypot(p[0] - q[0], p[1] - q[1]) < 8 / M.k) { p = q; break; }
    const [ax, ay] = apply(toLayer, p);
    const [dx, dy] = applyLin(toParent, [p[0] - A0[0], p[1] - A0[1]]);
    setValue(T.anchorX, lt, Math.round(ax * 10) / 10); setValue(T.anchorY, lt, Math.round(ay * 10) / 10);
    setValue(T.x, lt, Math.round((x0 + dx) * 10) / 10); setValue(T.y, lt, Math.round((y0 + dy) * 10) / 10);
    requestRender();
  };
  const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); if (moved) commit(); };
  window.addEventListener('pointermove', mv);
  window.addEventListener('pointerup', up);
}

function inside(p, poly) {
  let ins = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]; const [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}

function onCanvasDown(e) {
  if (e.button !== 0 || !state.project) return;
  const M = mapper();
  const sr = stage.getBoundingClientRect();
  const p = [e.clientX - sr.left, e.clientY - sr.top];
  const sel = selectedClip();
  const hit = (c) => { const pts = cornersOf(c); return pts && inside(p, pts.map(M.to)); };
  const additive = e.ctrlKey || e.shiftKey;
  let target = !additive && canGizmo(sel) && visibleAt(sel) && hit(sel) ? sel : null;
  if (!target) {
    for (const tr of ctxTracks()) {
      if (tr.type !== 'visual' || tr.hidden) continue;
      const c = tr.clips.find((x) => !x.hidden && visibleAt(x) && x.kind !== 'adjustment' && x.kind !== 'camera' && hit(x));
      if (c) { target = c; break; }
    }
  }
  if (!target) { if (!additive) select(null); return; }
  if (additive) { select(target.id, true); return; }
  if (target.id !== state.sel) select(target.id);
  startDrag(e, target, 'move');
}

function startDrag(e, c, mode) {
  e.preventDefault();
  e.stopPropagation();
  const M = mapper();
  const lt = ltOf(c);
  const T = c.transform;
  const x0 = evalProp(T.x, lt); const y0 = evalProp(T.y, lt);
  const s0 = evalProp(T.scale, lt); const r0 = evalProp(T.rotation, lt);
  const start = M.from(e.clientX, e.clientY);
  // screen -> the layer's parent space (groups we are in, then the parent layer)
  const toParent = inv(mul(ctxMatrix(), parentMatrix(c, xctxFor(c))));
  const pts = cornersOf(c);
  const center = pts ? [(pts[0][0] + pts[2][0]) / 2, (pts[0][1] + pts[2][1]) / 2] : start;
  const anchor0 = anchorOf(c) || center;
  const d0 = Math.hypot(start[0] - center[0], start[1] - center[1]) || 1;
  const a0 = Math.atan2(start[1] - center[1], start[0] - center[0]);
  const flip = Math.sign(toParent[0] * toParent[3] - toParent[1] * toParent[2]) || 1;
  let moved = false;
  const mv = (ev) => {
    const p = M.from(ev.clientX, ev.clientY);
    moved = true;
    if (mode === 'move') {
      let dx = p[0] - start[0]; let dy = p[1] - start[1];
      if (ev.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      if (centerSnap() && !ev.altKey) { // snap the anchor to the frame center
        const ax = anchor0[0] + dx; const ay = anchor0[1] + dy;
        if (Math.abs(ax) < 6 / M.k) dx = -anchor0[0];
        if (Math.abs(ay) < 6 / M.k) dy = -anchor0[1];
      }
      const [lx, ly] = applyLin(toParent, [dx, dy]);
      setValue(T.x, lt, Math.round((x0 + lx) * 10) / 10); setValue(T.y, lt, Math.round((y0 + ly) * 10) / 10);
    } else if (mode === 'scale') {
      const d = Math.hypot(p[0] - center[0], p[1] - center[1]);
      setValue(T.scale, lt, Math.max(0.5, Math.round(s0 * (d / d0) * 10) / 10));
    } else if (mode === 'rotate') {
      const a = Math.atan2(p[1] - center[1], p[0] - center[0]);
      let r = r0 + (flip * (a - a0) * 180) / Math.PI;
      if (ev.shiftKey) r = Math.round(r / 15) * 15;
      setValue(T.rotation, lt, Math.round(r * 10) / 10);
    }
    requestRender();
  };
  const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); if (moved) commit(); };
  window.addEventListener('pointermove', mv);
  window.addEventListener('pointerup', up);
}
