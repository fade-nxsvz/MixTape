// The 3D editor: a full-window workspace over the app for one 'scene3d' layer. Outliner on the left, viewport in the
// middle (orbit with the mouse, move / rotate / scale with the gizmo), properties on the right, a time bar below.
// It edits clip.scene in place; every change is an ordinary commit, so Ctrl+Z works and the timeline follows.
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { THREE, SceneSync, makeObject, cloneObject, PRIMS, LIGHTS, MATS } from './scene3d.js';
import { MODEL_EXT, addModelMedia } from './models.js';
import { activeCamera, cameraAt } from './cam3d.js';
import { makePlace } from './scene3dhook.js';
import { state, on, off, commit, findClip, absStart, undo, redo, media as mediaById } from './state.js';
import { evalProp, setValue, toggleKey, keyIndexAt, hasKeys } from './keyframes.js';
import { el, icon, toast, fmtTimecode } from './util.js';
import { seek, toggle, pause } from './player.js';
import { customFonts } from './fonts.js';

const FONTS = ['Arial', 'Arial Black', 'Impact', 'Segoe UI', 'Georgia', 'Times New Roman', 'Consolas', 'Comic Sans MS', 'Trebuchet MS', 'Verdana'];
let ed = null; // the open editor

export function openSceneEditor(clipId) {
  if (ed) ed.close();
  const f = findClip(clipId);
  if (!f || !f.clip.scene) { toast('That layer has no 3D scene.', 'warn'); return; }
  pause();
  ed = new Editor(clipId);
}

class Editor {
  constructor(clipId) {
    this.id = clipId; this.sel = null; this.mode = 'translate'; this.view = 'free'; this.alive = true;
    const top = el('div', { class: 's3d-top' });
    this.outEl = el('div', { class: 's3d-out' });
    this.propEl = el('div', { class: 's3d-props' });
    this.cv = el('canvas', { class: 's3d-cv' });
    this.viewEl = el('div', { class: 's3d-view' }, this.cv);
    this.timeEl = el('div', { class: 's3d-time' });
    this.root = el('div', { class: 's3d' }, top, this.outEl, this.viewEl, this.propEl, this.timeEl);
    document.body.appendChild(this.root);

    // top bar: add objects, gizmo mode, view, done
    const add = (ic, label, fn, tip) => el('button', { class: 'btn small', title: tip || `Add ${label.toLowerCase()}`, onclick: fn }, icon(ic, 14), label);
    const primMenu = el('select', { class: 's3d-add', title: 'Add a shape' }, el('option', { value: '' }, '+ Shape'), ...Object.entries(PRIMS).map(([k, [n]]) => el('option', { value: k }, n)));
    primMenu.onchange = () => { if (primMenu.value) this.addObj(makeObject(primMenu.value)); primMenu.value = ''; };
    const lightMenu = el('select', { class: 's3d-add', title: 'Add a light' }, el('option', { value: '' }, '+ Light'), ...Object.entries(LIGHTS).map(([k, n]) => el('option', { value: k }, n)));
    lightMenu.onchange = () => { if (lightMenu.value) this.addObj(makeObject('light', { kind: lightMenu.value })); lightMenu.value = ''; };
    this.modeSeg = el('div', { class: 'seg' });
    this.viewSeg = el('div', { class: 'seg' });
    top.append(el('span', { class: 's3d-title' }, icon('orbit', 16), this.clip.name),
      primMenu, add('text', 'Text', () => this.addObj(makeObject('text'))),
      add('image', 'Picture', () => this.pickMedia('image')), add('box', 'Model', () => this.pickMedia('model'), 'Import a model: GLB, glTF, OBJ, FBX, STL, or a Blender .blend file (needs Blender installed)'), lightMenu,
      el('span', { class: 's3d-gap' }), this.modeSeg, this.viewSeg,
      el('button', { class: 'btn small', title: 'Move the scene camera to where you are looking from', onclick: () => this.cameraFromView() }, icon('camera', 14), 'Camera here'),
      el('button', { class: 'btn small accent', onclick: () => this.close() }, icon('check', 14), 'Done'));

    // three
    this.r = new THREE.WebGLRenderer({ canvas: this.cv, antialias: true });
    this.r.outputColorSpace = THREE.SRGBColorSpace; this.r.toneMapping = THREE.ACESFilmicToneMapping; this.r.shadowMap.type = THREE.PCFSoftShadowMap;
    this.sync = new SceneSync(); this.sync.onAsync = () => { this.dirty = true; };
    this.cam = new THREE.PerspectiveCamera(45, 1, 0.05, 1000); this.cam.position.set(5, 4, 7);
    this.orbit = new OrbitControls(this.cam, this.cv); this.orbit.target.set(0, 0.5, 0); this.orbit.enableDamping = true;
    this.grid = new THREE.GridHelper(20, 20, 0x3a3f46, 0x25282d);
    this.camHelper = new THREE.CameraHelper(this.sync.camera);
    this.gizmo = new TransformControls(this.cam, this.cv);
    this.gizmo.addEventListener('dragging-changed', (e) => { this.orbit.enabled = !e.value; if (!e.value) commit(); });
    this.gizmo.addEventListener('objectChange', () => this.fromGizmo());
    this.helpers = new THREE.Group(); this.helpers.add(this.grid, this.camHelper, this.gizmo.getHelper());
    this.cv.addEventListener('pointerdown', (e) => { this.down = [e.clientX, e.clientY]; });
    this.cv.addEventListener('pointerup', (e) => { if (this.down && Math.hypot(e.clientX - this.down[0], e.clientY - this.down[1]) < 4 && !this.gizmo.dragging) this.pick(e); this.down = null; });
    this.cv.addEventListener('dblclick', () => this.focus());

    this.onKey = (e) => this.key(e);
    window.addEventListener('keydown', this.onKey, true);
    this.offs = [];
    const listen = (evt, fn) => { on(evt, fn); this.offs.push([evt, fn]); };
    listen('time', () => { if (!this.alive) return; this.dirty = true; this.drawTime(); if (!state.playing) this.drawProps(); });
    listen('playstate', () => { if (this.alive) { this.drawTime(); this.drawProps(); } });
    listen('project', () => { if (!this.alive) return; if (!findClip(this.id)) { this.close(); return; } this.drawAll(); });
    this.ro = new ResizeObserver(() => { this.dirty = true; }); this.ro.observe(this.viewEl);
    this.drawAll();
    const loop = () => { if (!this.alive) return; this.frame(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  get clip() { const f = findClip(this.id); return f && f.clip; }
  get scene() { return this.clip.scene; }
  get lt() { const c = this.clip; return Math.max(0, Math.min(c.duration, state.time - absStart(c))); }
  obj(id = this.sel) { return this.scene.objects.find((o) => o.id === id) || null; }

  close() {
    this.alive = false; ed = null;
    window.removeEventListener('keydown', this.onKey, true);
    this.ro.disconnect(); this.gizmo.detach(); this.gizmo.dispose(); this.orbit.dispose(); this.r.dispose();
    this.root.remove();
    for (const [evt, fn] of this.offs) off(evt, fn);
  }

  // ---------- drawing ----------
  frame() {
    const w = this.viewEl.clientWidth; const h = this.viewEl.clientHeight;
    if (!w || !h) return;
    if (this.cv.width !== Math.round(w * devicePixelRatio) || this.cv.height !== Math.round(h * devicePixelRatio)) { this.r.setPixelRatio(devicePixelRatio); this.r.setSize(w, h, false); this.dirty = true; }
    const moved = this.orbit.update();
    if (!this.dirty && !moved && !state.playing) return;
    this.dirty = false;
    const P = state.project;
    // through the timeline's 3D camera when the layer uses it, so "Camera" view shows what the export shows
    let cam3 = null;
    if (this.scene.camMode === 'timeline') { const f = findClip(this.id); if (f) { const tc = f.clip.start + this.lt; cam3 = cameraAt(activeCamera(f.tracks, tc), tc, P); } }
    this.sync.update(this.scene, this.lt, P.width / P.height, this.r, { cam3, H: P.height });
    if (this.helpers.parent !== this.sync.scene) this.sync.scene.add(this.helpers);
    const through = this.view === 'camera';
    this.helpers.visible = !through; this.sync.camera.updateMatrixWorld(); this.camHelper.update();
    const node = this.sel && this.sync.nodes.get(this.sel);
    if (node && !through) { if (this.gizmo.object !== node.root) this.gizmo.attach(node.root); } else if (this.gizmo.object) this.gizmo.detach();
    this.gizmo.setMode(this.mode);
    if (through) {
      // show exactly the frame: letterbox the camera's aspect inside the viewport
      const a = P.width / P.height; let vw = w; let vh = w / a; if (vh > h) { vh = h; vw = h * a; }
      this.r.setScissorTest(true); this.r.setViewport(0, 0, w, h); this.r.setScissor(0, 0, w, h); this.r.setClearColor(0x0b0c0e, 1); this.r.clear();
      const x = (w - vw) / 2; const y = (h - vh) / 2;
      this.r.setViewport(x, y, vw, vh); this.r.setScissor(x, y, vw, vh);
      this.r.setClearColor(0x1a1b1e, 1); this.r.clear();
      this.r.render(this.sync.scene, this.sync.camera);
      this.r.setScissorTest(false);
    } else {
      this.cam.aspect = w / h; this.cam.updateProjectionMatrix();
      this.r.setViewport(0, 0, w, h); this.r.setClearColor(0x1a1b1e, 1);
      this.r.render(this.sync.scene, this.cam);
    }
  }
  drawAll() { this.dirty = true; this.drawTop(); this.drawOutliner(); this.drawProps(); this.drawTime(); }
  drawTop() {
    const seg = (host, items, get, set) => { host.innerHTML = ''; items.forEach(([v, l, tip]) => host.append(el('button', { class: get() === v ? 'active' : '', title: tip, onclick: () => { set(v); this.drawTop(); this.dirty = true; } }, l))); };
    seg(this.modeSeg, [['translate', 'Move', 'W'], ['rotate', 'Rotate', 'E'], ['scale', 'Scale', 'R']], () => this.mode, (v) => { this.mode = v; });
    seg(this.viewSeg, [['free', 'Free view', 'Orbit: drag · Pan: right-drag · Zoom: wheel'], ['camera', 'Camera view', 'What the export shows']], () => this.view, (v) => { this.view = v; });
  }
  drawOutliner() {
    const E = this.outEl; E.innerHTML = '';
    const row = (id, ic, name, extra) => el('div', { class: `s3d-row ${this.sel === id ? 'active' : ''}`, onclick: () => this.select(id) }, icon(ic, 14), el('span', { class: 's3d-name' }, name), extra || null);
    E.append(el('div', { class: 's3d-head' }, 'Scene'), row('__scene', 'gear', 'Scene settings'), row('__camera', 'camera', 'Camera'));
    E.append(el('div', { class: 's3d-head' }, 'Objects'));
    const kids = (pid, depth) => this.scene.objects.filter((o) => (o.parent || null) === pid).forEach((o) => {
      const eye = el('button', { class: 'icon-btn', title: o.visible === false ? 'Show' : 'Hide', onclick: (e) => { e.stopPropagation(); o.visible = o.visible === false; commit(); } }, icon(o.visible === false ? 'eyeoff' : 'eye', 13));
      const r = row(o.id, o.type === 'light' ? 'sun' : o.type === 'text' ? 'text' : o.type === 'image' ? 'image' : 'box', o.name, eye);
      r.style.paddingLeft = `${6 + depth * 12}px`;
      E.append(r); kids(o.id, depth + 1);
    });
    kids(null, 0);
  }
  drawTime() {
    const c = this.clip; if (!c) return;
    const E = this.timeEl; const lt = this.lt;
    if (!this.timeBits) {
      this.playBtn = el('button', { class: 'icon-btn', title: 'Play / pause (Space)', onclick: () => toggle() });
      this.tc = el('span', { class: 'mono small' });
      this.range = el('input', { type: 'range', min: 0, step: 0.001, class: 's3d-range' });
      this.range.oninput = () => seek(absStart(this.clip) + Number(this.range.value));
      this.ticks = el('div', { class: 's3d-ticks' });
      E.append(this.playBtn, this.tc, el('div', { class: 's3d-track' }, this.ticks, this.range));
      this.timeBits = true;
    }
    this.playBtn.innerHTML = ''; this.playBtn.append(icon(state.playing ? 'pause' : 'play', 14));
    this.tc.textContent = `${fmtTimecode(lt, state.project.fps)} / ${fmtTimecode(c.duration, state.project.fps)}`;
    this.range.max = c.duration; this.range.value = lt;
    // key marks of the selected object (or the camera)
    const ts = new Set(); const o = this.obj();
    const each = (g) => Object.values(g || {}).forEach((p) => { if (hasKeys(p)) p.k.forEach((k) => ts.add(k.t)); });
    if (o) { each(o.t); each(o.mat); each(o.light); } else if (this.sel === '__camera') each(this.scene.camera);
    this.ticks.innerHTML = '';
    ts.forEach((t) => this.ticks.append(el('span', { class: 's3d-tick', style: { left: `${(t / c.duration) * 100}%` } })));
  }

  // ---------- properties ----------
  drawProps() {
    if (this.editing) return; // don't rebuild under a field being typed in
    const E = this.propEl; E.innerHTML = '';
    const S = this.scene; const lt = this.lt;
    const sec = (t) => E.appendChild(el('div', { class: 's3d-head' }, t));
    if (this.sel === '__scene' || !this.sel) {
      sec('Scene');
      E.append(this.colorRow('Background', S.bg === 'transparent' ? '#000000' : S.bg, (v) => { S.bg = v; }, S.bg === 'transparent' ? 'Transparent' : null, () => { S.bg = 'transparent'; }));
      E.append(this.selRow('Reflections', S.env, [['studio', 'Studio'], ['none', 'None']], (v) => { S.env = v; }));
      E.append(this.checkRow('Shadows', S.shadows !== false, (v) => { S.shadows = v; }));
      E.append(this.selRow('Camera', S.camMode || 'own', [['own', "The scene's own"], ['timeline', "Timeline's 3D camera"], ['file', 'From the model file']], (v) => { S.camMode = v; if (v === 'timeline' && !S.place) S.place = makePlace(state.project); }));
      if (!this.sel) E.append(el('div', { class: 'muted small s3d-tip' }, 'Click an object to edit it. W / E / R: move, rotate, scale · F or double-click: focus · Del: delete · Ctrl+D: duplicate'));
      return;
    }
    if (this.sel === '__camera') {
      const C = S.camera;
      sec('Camera');
      E.append(this.vecRow('Position', [C.px, C.py, C.pz], 0.05), this.vecRow('Looks at', [C.tx, C.ty, C.tz], 0.05), this.numRow('Field of view', C.fov, 0.5, 5, 140));
      return;
    }
    const o = this.obj(); if (!o) return;
    const nameIn = el('input', { type: 'text', value: o.name, class: 's3d-in' });
    nameIn.onchange = () => { o.name = nameIn.value || o.name; commit(); };
    E.append(el('div', { class: 's3d-f' }, el('label', {}, 'Name'), nameIn));
    const parents = this.scene.objects.filter((x) => x.id !== o.id && !this.isAncestor(o.id, x.id));
    E.append(this.selRow('Linked to', o.parent || '', [['', 'None'], ...parents.map((x) => [x.id, x.name])], (v) => { o.parent = v || null; }));
    sec('Transform');
    E.append(this.vecRow('Position', [o.t.px, o.t.py, o.t.pz], 0.02), this.vecRow('Rotation', [o.t.rx, o.t.ry, o.t.rz], 1), this.vecRow('Scale', [o.t.sx, o.t.sy, o.t.sz], 0.01));
    if (o.type !== 'light') E.append(this.vecPlain('Spin (°/s)', o.spin, 1));
    const G = o.geo;
    if (PRIMS[o.type]) {
      sec('Shape');
      for (const [k, v] of Object.entries(G)) E.append(this.plainNum({ w: 'Width', h: 'Height', d: 'Depth', r: 'Radius', tube: 'Thickness', bevel: 'Round edges', p: 'Winds', q: 'Turns', detail: 'Detail' }[k] || k, G, k, ['p', 'q', 'detail'].includes(k) ? 1 : 0.02, 0, ['p', 'q', 'detail'].includes(k) ? 12 : 50));
    } else if (o.type === 'text') {
      sec('Text');
      const ta = el('textarea', { class: 's3d-in', rows: 2 }); ta.value = G.text; ta.onchange = () => { G.text = ta.value; commit(); };
      E.append(ta);
      const fonts = [...customFonts().map((f) => f.family || f.name || f), ...FONTS].filter((x, i, a) => typeof x === 'string' && a.indexOf(x) === i);
      E.append(this.selRow('Font', G.font, fonts.map((f) => [f, f]), (v) => { G.font = v; }));
      E.append(this.selRow('Weight', String(G.weight), [['400', 'Regular'], ['700', 'Bold'], ['900', 'Black']], (v) => { G.weight = Number(v); }));
      E.append(this.plainNum('Size', G, 'size', 0.02, 0.05, 20), this.plainNum('Depth', G, 'depth', 0.01, 0, 10), this.plainNum('Bevel', G, 'bevel', 0.005, 0, 1));
    } else if (o.type === 'image') {
      sec('Picture'); E.append(this.plainNum('Width', G, 'w', 0.02, 0.05, 100));
    } else if (o.type === 'model') {
      sec('Model');
      E.append(this.checkRow('Size and place from the file', G.fit === false, (v) => { G.fit = !v; }));
      if (G.fit !== false) E.append(this.plainNum('Size', G, 'size', 0.02, 0.05, 100));
      const nd = this.sync.nodes.get(o.id); const anims = (nd && nd.anims) || [];
      E.append(this.checkRow('Play its animation', G.anim, (v) => { G.anim = v; }));
      if (anims.length > 1) E.append(this.selRow('Animation', String(G.clip | 0), anims.map((a, i) => [String(i), a]), (v) => { G.clip = Number(v); }));
      E.append(this.checkRow('Keep its own materials', G.own, (v) => { G.own = v; }));
      const m = mediaById(G.mediaId);
      if (m && m.source) E.append(el('div', { class: 'muted small s3d-tip' }, `From ${m.source.split(/[\\/]/).pop()} (Blender). Save it in Blender and reopen the project to update.`));
    }
    if (o.type === 'light') {
      sec('Light');
      E.append(this.colorRow('Color', o.light.color, (v) => { o.light.color = v; }), this.numRow('Intensity', o.light.intensity, 0.05, 0, 500));
      if (['dir', 'point', 'spot'].includes(o.light.kind)) E.append(this.checkRow('Casts shadows', o.light.shadow, (v) => { o.light.shadow = v; }));
      return;
    }
    if (o.type !== 'model' || !G.own) {
      const M = o.mat;
      sec('Material');
      E.append(this.selRow('Kind', M.kind, MATS, (v) => { M.kind = v; }));
      if (!['normal', 'shadow'].includes(M.kind)) E.append(this.colorRow('Color', M.color, (v) => { M.color = v; }));
      if (M.kind === 'standard') E.append(this.numRow('Metal', M.metal, 0.01, 0, 1), this.numRow('Roughness', M.rough, 0.01, 0, 1));
      if (['standard', 'toon', 'glass', 'metal'].includes(M.kind)) E.append(this.colorRow('Glow color', M.emissive, (v) => { M.emissive = v; }), this.numRow('Glow', M.glow, 0.05, 0, 20));
      if (M.kind !== 'shadow') E.append(this.numRow('Opacity', M.opacity, 0.01, 0, 1), this.checkRow('Wireframe', M.wire, (v) => { M.wire = v; }));
    }
    const X = o.mods;
    sec('Modifiers');
    E.append(this.plainNum('Copies', X.array, 'n', 1, 1, 200), X.array.n > 1 ? this.vecPlain('Copy offset', null, 0.02, X.array, ['dx', 'dy', 'dz']) : '',
      this.selRow('Mirror', X.mirror, [['', 'Off'], ['x', 'Across X'], ['y', 'Across Y'], ['z', 'Across Z']], (v) => { X.mirror = v; }),
      this.plainNum('Outline', X, 'outline', 0.005, 0, 0.5), X.outline > 0 ? this.colorRow('Outline color', X.outlineColor, (v) => { X.outlineColor = v; }) : '');
    void lt;
  }
  isAncestor(anc, id) { let o = this.obj(id); let n = 0; while (o && o.parent && n++ < 64) { if (o.parent === anc) return true; o = this.obj(o.parent); } return false; }

  // a keyframeable number: drag the label to scrub, type to set, diamond to key
  numField(p, step, min = -1e6, max = 1e6) {
    const lt = this.lt;
    const inp = el('input', { type: 'number', step, class: 's3d-num', value: +Number(evalProp(p, lt)).toFixed(4) });
    const set = (v) => { setValue(p, this.lt, Math.min(max, Math.max(min, v))); this.dirty = true; };
    inp.onfocus = () => { this.editing = true; }; inp.onblur = () => { this.editing = false; };
    inp.onchange = () => { set(Number(inp.value) || 0); commit(); };
    const keyed = keyIndexAt(p, lt) >= 0;
    const kb = el('button', { class: `s3d-key ${keyed ? 'on' : hasKeys(p) ? 'some' : ''}`, title: keyed ? 'Remove keyframe' : 'Add keyframe here', onclick: () => { toggleKey(p, this.lt); commit(); } }, icon('diamond', 10));
    return { inp, kb, scrub: (lab) => this.scrubber(lab, () => Number(evalProp(p, this.lt)) || 0, step, set) };
  }
  scrubber(lab, get, step, set) {
    lab.classList.add('s3d-scrub');
    lab.onpointerdown = (e) => {
      const x0 = e.clientX; const v0 = get(); lab.setPointerCapture(e.pointerId);
      lab.onpointermove = (m) => { set(v0 + (m.clientX - x0) * step * (m.shiftKey ? 10 : 1)); this.drawPropsSoon(); };
      lab.onpointerup = () => { lab.onpointermove = null; lab.onpointerup = null; commit(); };
    };
  }
  drawPropsSoon() { if (!this.pp) this.pp = requestAnimationFrame(() => { this.pp = 0; this.drawProps(); this.drawTime(); }); }
  numRow(label, p, step, min, max) {
    const f = this.numField(p, step, min, max); const lab = el('label', {}, label); f.scrub(lab);
    return el('div', { class: 's3d-f' }, lab, f.inp, f.kb);
  }
  vecRow(label, ps, step) {
    const lab = el('label', {}, label); const box = el('div', { class: 's3d-vec' });
    ps.forEach((p, i) => { const f = this.numField(p, step); const ax = el('span', { class: `s3d-ax a${i}` }, 'XYZ'[i]); f.scrub(ax); box.append(ax, f.inp); });
    const anyKeyed = ps.some((p) => keyIndexAt(p, this.lt) >= 0);
    const kb = el('button', { class: `s3d-key ${anyKeyed ? 'on' : ps.some(hasKeys) ? 'some' : ''}`, title: 'Keyframe all three', onclick: () => { ps.forEach((p) => { if ((keyIndexAt(p, this.lt) >= 0) === anyKeyed) toggleKey(p, this.lt); }); commit(); } }, icon('diamond', 10));
    return el('div', { class: 's3d-f' }, lab, box, kb);
  }
  // plain (not animated) numbers
  plainNum(label, obj, k, step, min, max) {
    const inp = el('input', { type: 'number', step, class: 's3d-num', value: obj[k] });
    const set = (v) => { obj[k] = Math.min(max, Math.max(min, step >= 1 ? Math.round(v) : v)); this.dirty = true; };
    inp.onfocus = () => { this.editing = true; }; inp.onblur = () => { this.editing = false; };
    inp.onchange = () => { set(Number(inp.value) || 0); commit(); };
    const lab = el('label', {}, label); this.scrubber(lab, () => obj[k], step, set);
    return el('div', { class: 's3d-f' }, lab, inp);
  }
  vecPlain(label, arr, step, obj, keys = [0, 1, 2]) {
    const tgt = obj || arr; const box = el('div', { class: 's3d-vec' });
    keys.forEach((k, i) => {
      const inp = el('input', { type: 'number', step, class: 's3d-num', value: tgt[k] });
      inp.onchange = () => { tgt[k] = Number(inp.value) || 0; commit(); };
      const ax = el('span', { class: `s3d-ax a${i}` }, 'XYZ'[i]); this.scrubber(ax, () => tgt[k], step, (v) => { tgt[k] = v; this.dirty = true; });
      box.append(ax, inp);
    });
    return el('div', { class: 's3d-f' }, el('label', {}, label), box, el('span'));
  }
  selRow(label, value, opts, set) {
    const s = el('select', { class: 's3d-in' }, ...opts.map(([v, l]) => el('option', { value: v }, l)));
    s.value = value; s.onchange = () => { set(s.value); commit(); };
    return el('div', { class: 's3d-f' }, el('label', {}, label), s);
  }
  checkRow(label, value, set) {
    const c = el('input', { type: 'checkbox' }); c.checked = !!value; c.onchange = () => { set(c.checked); commit(); };
    return el('label', { class: 's3d-f check' }, c, el('span', {}, label));
  }
  colorRow(label, value, set, altLabel, alt) {
    const c = el('input', { type: 'color', value: value || '#ffffff' });
    c.oninput = () => { set(c.value); this.dirty = true; }; c.onchange = () => commit();
    return el('div', { class: 's3d-f' }, el('label', {}, label), c, altLabel ? el('span', { class: 'muted small' }, altLabel) : alt ? el('button', { class: 'btn ghost small', onclick: () => { alt(); commit(); } }, 'Clear') : el('span'));
  }

  // ---------- actions ----------
  select(id) { this.sel = id; this.drawOutliner(); this.drawProps(); this.drawTime(); this.dirty = true; }
  addObj(o) {
    // new things land in front of the orbit target
    if (o.type !== 'light') { o.t.px.v = +this.orbit.target.x.toFixed(2); o.t.pz.v = +this.orbit.target.z.toFixed(2); }
    this.scene.objects.push(o); this.sel = o.id; commit();
  }
  async pickMedia(kind) {
    const paths = await window.api.openMedia(kind);
    if (!paths || !paths.length) return;
    const p = paths[0];
    if (kind === 'model' && !MODEL_EXT.includes(p.split('.').pop().toLowerCase())) { toast(`Pick a model file: ${MODEL_EXT.join(', ').toUpperCase()}`, 'warn'); return; }
    let m;
    if (kind === 'image') { const { importPaths } = await import('./media.js'); [m] = await importPaths([p]); }
    else m = await addModelMedia(p);
    if (!m) return;
    const keep = kind === 'model' && /\.(glb|gltf|blend)$/i.test(m.source || m.path);
    this.addObj(makeObject(kind, { name: m.name.replace(/\.[^.]+$/, ''), geo: kind === 'image' ? { mediaId: m.id, w: 2 } : { mediaId: m.id, size: 2, anim: true, own: true, fit: !keep, clip: 0 } }));
  }
  pick(e) {
    const r = this.cv.getBoundingClientRect();
    const ray = new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.view === 'camera' ? this.sync.camera : this.cam);
    const roots = [...this.sync.nodes.values()].map((n) => n.root);
    const hit = ray.intersectObjects(roots, true).find((h) => h.object.isMesh && !h.object.userData.hull);
    let o = hit && hit.object; while (o && !o.userData.objId) o = o.parent;
    this.select(o ? o.userData.objId : null);
  }
  fromGizmo() {
    const o = this.obj(); const n = o && this.sync.nodes.get(o.id); if (!n) return;
    const R = n.root; const lt = this.lt; const sp = o.spin || [0, 0, 0];
    setValue(o.t.px, lt, R.position.x); setValue(o.t.py, lt, R.position.y); setValue(o.t.pz, lt, R.position.z);
    setValue(o.t.rx, lt, R.rotation.x / (Math.PI / 180) - sp[0] * lt); setValue(o.t.ry, lt, R.rotation.y / (Math.PI / 180) - sp[1] * lt); setValue(o.t.rz, lt, R.rotation.z / (Math.PI / 180) - sp[2] * lt);
    setValue(o.t.sx, lt, R.scale.x); setValue(o.t.sy, lt, R.scale.y); setValue(o.t.sz, lt, R.scale.z);
    this.drawPropsSoon();
  }
  focus() {
    const n = this.sel && this.sync.nodes.get(this.sel); if (!n) return;
    const box = new THREE.Box3().setFromObject(n.root); if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3()); const r = box.getSize(new THREE.Vector3()).length() || 1;
    const dir = this.cam.position.clone().sub(this.orbit.target).normalize();
    this.orbit.target.copy(c); this.cam.position.copy(c).add(dir.multiplyScalar(r * 1.6)); this.dirty = true;
  }
  cameraFromView() {
    const C = this.scene.camera; const lt = this.lt;
    [['px', this.cam.position.x], ['py', this.cam.position.y], ['pz', this.cam.position.z], ['tx', this.orbit.target.x], ['ty', this.orbit.target.y], ['tz', this.orbit.target.z]].forEach(([k, v]) => setValue(C[k], lt, v));
    commit(); toast('Scene camera moved to this view', 'ok');
  }
  key(e) {
    const t = e.target; const typing = /^(input|textarea|select)$/i.test(t.tagName || '');
    const k = e.key.toLowerCase(); const mod = e.ctrlKey || e.metaKey;
    if (mod && k === 'z') { e.preventDefault(); e.stopPropagation(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && k === 'y') { e.preventDefault(); e.stopPropagation(); redo(); return; }
    if (typing) return;
    e.stopPropagation();
    if (k === 'escape') { if (this.sel) this.select(null); else this.close(); return; }
    if (k === ' ') { e.preventDefault(); toggle(); return; }
    if (k === 'w') this.mode = 'translate'; else if (k === 'e') this.mode = 'rotate'; else if (k === 'r') this.mode = 'scale';
    else if (k === 'f') this.focus();
    else if ((k === 'delete' || k === 'backspace') && this.obj()) {
      const id = this.sel;
      this.scene.objects = this.scene.objects.filter((o) => o.id !== id);
      this.scene.objects.forEach((o) => { if (o.parent === id) o.parent = null; });
      this.sel = null; commit(); return;
    } else if (mod && k === 'd' && this.obj()) { e.preventDefault(); const c = cloneObject(this.obj()); this.scene.objects.push(c); this.sel = c.id; commit(); return; }
    else return;
    this.drawTop(); this.dirty = true;
  }
}

void mediaById;

