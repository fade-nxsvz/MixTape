// Copy / paste of whole layers, and "Paste attributes": copy chosen characteristics of one layer onto others.
import { state, findClip, ctxTracks, walkClips, placeClip, addTrack, reIdClips, dropStrayParent, select, commit, selection, localNow, media as mediaById } from './state.js';
import { EFFECT_MAP } from './effects.js';
import { evalProp, prop, scaleKeys, remapped } from './keyframes.js';
import { el, icon, deepClone, toast, uid, clamp } from './util.js';

// ---------- packing layers (shared with saved presets) ----------
// A pack holds layers with their timing relative to the earliest one and their stacking (row 0 = top).
const in3d = (c) => ((c.scene && c.scene.objects) || []).map((o) => o.geo).filter((g) => g && g.mediaId); // models and pictures in a 3D layer
export function packClips(ids) {
  const tracks = ctxTracks();
  const rows = [];
  tracks.forEach((t) => {
    const cs = t.clips.filter((c) => ids.includes(c.id));
    if (cs.length) rows.push({ type: t.type, clips: cs });
  });
  if (!rows.length) return null;
  const start = Math.min(...rows.flatMap((r) => r.clips.map((c) => c.start)));
  const end = Math.max(...rows.flatMap((r) => r.clips.map((c) => c.start + c.duration)));
  const mediaIds = new Set();
  const out = rows.map((r, i) => ({ type: r.type, row: i, clips: r.clips.map((c) => { const k = deepClone(c); k.start -= start; return k; }) }));
  out.forEach((r) => walkClips((x) => { if (x.mediaId) mediaIds.add(x.mediaId); in3d(x).forEach((g) => mediaIds.add(g.mediaId)); }, [r]));
  return { rows: out, duration: end - start, media: [...mediaIds].map((id) => mediaById(id)).filter(Boolean).map((m) => deepClone(m)) };
}

// Insert a pack at local time `start` in the timeline being edited. Returns the new top-level clips.
export function unpackClips(pack, start = localNow(), trackId) {
  const P = state.project;
  // media: reuse entries already in the project (same id or same file), add the rest
  const mediaMap = new Map();
  for (const m of pack.media || []) {
    const same = P.media.find((x) => x.id === m.id) || P.media.find((x) => x.path === m.path);
    if (same) mediaMap.set(m.id, same.id);
    else { const k = deepClone(m); P.media.push(k); mediaMap.set(m.id, k.id); }
  }
  const tracks = ctxTracks();
  const here = new Set(tracks.flatMap((t) => t.clips.map((c) => c.id)));
  const rows = deepClone(pack.rows);
  const idMap = reIdClips(rows.flatMap((r) => r.clips)); const made = new Set(idMap.values());
  const all = [];
  rows.forEach((r) => r.clips.forEach((c) => {
    c.start += start;
    walkClips((x) => { for (const o of [x, ...in3d(x)]) if (mediaMap.has(o.mediaId)) o.mediaId = mediaMap.get(o.mediaId); }, [{ clips: [c] }]);
    if (c.parent && !made.has(c.parent)) {
      if (!here.has(c.parent)) { delete c.parent; delete c.parentBase; }
      else dropStrayParent(c, tracks); // the parent stayed behind: keep the link only if it is there at the new time
    }
    if (c.matte && c.matte.layer && !made.has(c.matte.layer) && !here.has(c.matte.layer)) delete c.matte;
    if (c.trans && ![c.trans.a, c.trans.b].some((id) => made.has(id))) delete c.trans.on; // pasted without its clips: it is on no cut
    all.push(c);
  }));
  const visualRows = rows.filter((r) => r.type === 'visual');
  if (visualRows.length === 1) visualRows[0].clips.forEach((c) => placeClip(c, trackId, tracks));
  else {
    // new tracks on top of the stack, keeping the pack's stacking order
    for (let i = visualRows.length - 1; i >= 0; i--) {
      const t = addTrack('visual', Math.max(0, tracks.findIndex((x) => x.type === 'visual')), tracks);
      visualRows[i].clips.forEach((c) => t.clips.push(c));
      t.clips.sort((a, b) => a.start - b.start);
    }
  }
  rows.filter((r) => r.type !== 'visual').forEach((r) => r.clips.forEach((c) => placeClip(c, undefined, tracks)));
  return all;
}

// ---------- copy / paste layers ----------
let clipBuf = null;
export function copySelection() {
  const ids = selection();
  if (!ids.length) return false;
  clipBuf = packClips(ids);
  const primary = findClip(state.sel);
  attrSource = primary ? deepClone(primary.clip) : null;
  attrSourceTime = primary ? clamp(state.time - primary.offset - primary.clip.start, 0, primary.clip.duration) : 0;
  return !!clipBuf;
}
export const hasClipboard = () => !!clipBuf;
export function pasteClips() {
  if (!clipBuf) return [];
  const added = unpackClips(clipBuf, localNow());
  if (added.length) { select(added[added.length - 1].id); added.slice(0, -1).forEach((c) => state.multi.push(c.id)); commit(); }
  return added;
}

// ---------- paste attributes ----------
let attrSource = null; let attrSourceTime = 0;
export const hasAttrSource = () => !!attrSource;

export const ATTR_GROUPS = [
  { k: 'transform', label: 'Position, scale, rotation and anchor', ok: (s, d) => !!s.transform && d.kind !== 'audio' },
  { k: 'opacity', label: 'Opacity and blending mode', ok: (s, d) => d.kind !== 'audio' },
  { k: 'effects', label: 'Effects', ok: (s, d) => (s.effects || []).length > 0 && d.kind !== 'audio' },
  { k: 'anims', label: 'In / out animations', ok: (s, d) => d.kind !== 'audio' && ((s.animIn && s.animIn.type !== 'none') || (s.animOut && s.animOut.type !== 'none')) },
  { k: 'crop', label: 'Crop and flip', ok: (s, d) => d.kind !== 'audio' },
  { k: 'text', label: 'Text style (font, color, outline, shadow, background)', ok: (s, d) => s.kind === 'text' && d.kind === 'text' },
  { k: 'shape', label: 'Shape style (fill, stroke)', ok: (s, d) => s.kind === 'shape' && d.kind === 'shape' },
  { k: 'shapeGeom', label: 'Shape type and size', ok: (s, d) => s.kind === 'shape' && d.kind === 'shape' },
  { k: 'audio', label: 'Volume and fades', ok: (s, d) => ['video', 'audio'].includes(s.kind) && ['video', 'audio'].includes(d.kind) },
  { k: 'speed', label: 'Speed', ok: (s, d) => !['group', 'camera'].includes(d.kind) && (['video', 'audio'].includes(s.kind) || (s.speed || 1) !== 1) },
  { k: 'parent', label: 'Parent layer link', ok: (s, d) => !!s.parent && s.id !== d.id },
  { k: 'color', label: 'Solid color', ok: (s, d) => s.kind === 'solid' && d.kind === 'solid' },
  { k: 'masks', label: 'Shape masks', ok: (s, d) => (s.masks || []).length > 0 && d.kind !== 'audio' && d.kind !== 'null' },
  { k: 'matte', label: 'Layer mask link', ok: (s, d) => !!(s.matte && s.matte.layer) && s.matte.layer !== d.id && d.kind !== 'audio' },
];
const TEXT_STYLE = ['font', 'size', 'color', 'bold', 'italic', 'align', 'letterSpacing', 'lineHeight', 'strokeWidth', 'strokeColor', 'shadow', 'shadowColor', 'shadowBlur', 'shadowX', 'shadowY', 'bg', 'bgColor', 'bgOpacity', 'bgPadding', 'bgRadius'];
const SHAPE_STYLE = ['fill', 'fillOn', 'stroke', 'strokeWidth', 'strokeOpacity', 'fillGrad'];
const SHAPE_GEOM = ['type', 'w', 'h', 'radius', 'points', 'inner', 'path', 'params'];

// A property copied with or without its keyframes.
function propCopy(p, withKeys, t) { return withKeys ? deepClone(p) : prop(deepClone(evalProp(p, t))); }

// opts: { [group key]: true, keys: bool, fxMode: 'add' | 'replace', fxIds: [effect ids] }
export function applyAttributes(src, dst, opts, srcTime = attrSourceTime) {
  const keys = opts.keys !== false;
  if (opts.transform) {
    for (const k of ['x', 'y', 'scale', 'scaleX', 'scaleY', 'rotation', 'anchorX', 'anchorY', 'z', 'rotX', 'rotY']) if (src.transform[k]) dst.transform[k] = propCopy(src.transform[k], keys, srcTime);
    if (src.threeD) dst.threeD = true;
  }
  if (opts.opacity) { dst.transform.opacity = propCopy(src.transform.opacity, keys, srcTime); dst.blend = src.blend; }
  if (opts.effects) {
    const pick = (src.effects || []).filter((fx) => !opts.fxIds || opts.fxIds.includes(fx.id)).map((fx) => {
      const c = deepClone(fx); c.id = uid('fx');
      if (!keys && c.params) for (const [k, v] of Object.entries(c.params)) if (v && typeof v === 'object' && 'v' in v) c.params[k] = propCopy(v, false, srcTime);
      return c;
    }).filter((fx) => { const d = EFFECT_MAP[fx.type]; return d && (!d.only || d.only === dst.kind); });
    dst.effects = opts.fxMode === 'replace' ? pick : [...(dst.effects || []), ...pick];
  }
  if (opts.anims) { dst.animIn = deepClone(src.animIn); dst.animOut = deepClone(src.animOut); }
  if (opts.crop) { dst.crop = deepClone(src.crop); dst.flipX = src.flipX; dst.flipY = src.flipY; }
  if (opts.text && dst.text) for (const k of TEXT_STYLE) if (k in src.text) dst.text[k] = deepClone(src.text[k]);
  if (opts.shape && dst.shape) for (const k of SHAPE_STYLE) if (k in src.shape) dst.shape[k] = deepClone(src.shape[k]);
  if (opts.shapeGeom && dst.shape) for (const k of SHAPE_GEOM) if (k in src.shape) dst.shape[k] = deepClone(src.shape[k]);
  if (opts.audio) {
    const pc = (v) => (v && typeof v === 'object' && 'v' in v ? propCopy(v, keys, srcTime) : v);
    dst.volume = pc(src.volume); dst.fadeIn = src.fadeIn; dst.fadeOut = src.fadeOut; dst.muted = src.muted;
    dst.audioFx = src.audioFx ? Object.fromEntries(Object.entries(src.audioFx).map(([k, v]) => [k, pc(v)])) : undefined;
  }
  if (opts.speed && remapped(src) && dst.kind === 'video') { // a speed ramp, stretched to this clip and starting where this clip starts
    const m = mediaById(dst.mediaId); const k = dst.duration / src.duration; const from = evalProp(src.remap, 0); const to = remapped(dst) ? evalProp(dst.remap, 0) : dst.in || 0;
    dst.remap = deepClone(src.remap);
    dst.remap.k.forEach((q) => { q.t *= k; q.v = clamp(to + (q.v - from) * k, 0, (m && m.duration) || Infinity); });
  } else if (opts.speed && src.speed !== dst.speed) {
    const m = dst.mediaId ? mediaById(dst.mediaId) : null;
    const old = dst.speed || 1; dst.speed = src.speed;
    scaleKeys(dst, old / dst.speed);
    let d = (dst.duration * old) / dst.speed;
    if (m && m.duration) d = Math.min(d, (m.duration - dst.in) / dst.speed);
    dst.duration = Math.max(1 / state.project.fps, d);
  }
  if (opts.parent) {
    const f = findClip(dst.id);
    if (f && f.tracks.some((t) => t.clips.some((c) => c.id === src.parent)) && src.parent !== dst.id) { dst.parent = src.parent; delete dst.parentBase; }
  }
  if (opts.color) dst.color = src.color;
  if (opts.masks) dst.masks = (src.masks || []).map((m) => {
    const c = deepClone(m); c.id = uid('mask');
    if (!keys) for (const [k, v] of Object.entries(c)) if (v && typeof v === 'object' && 'v' in v) c[k] = propCopy(v, false, srcTime);
    return c;
  });
  if (opts.matte && src.matte && src.matte.layer !== dst.id) dst.matte = deepClone(src.matte);
}

// Dialog: choose what to paste from the copied layer onto the selected layers.
export function openPasteAttributes() {
  if (!attrSource) { toast('Copy a layer first (Ctrl+C), then select the layers to paste onto.', 'warn'); return; }
  const targets = selection().map((id) => findClip(id)).filter(Boolean).map((f) => f.clip).filter((c) => c.id !== attrSource.id || selection().length === 1);
  if (!targets.length) { toast('Select the layers to paste onto.', 'warn'); return; }
  const src = attrSource;
  const avail = ATTR_GROUPS.filter((g) => targets.some((d) => g.ok(src, d)));
  if (!avail.length) { toast('Nothing on the copied layer applies to the selected layers.', 'warn'); return; }
  const checks = {};
  const body = el('div', { class: 'modal-body paste-attrs' });
  body.appendChild(el('p', { class: 'muted' }, `From "${src.name || src.kind}" onto ${targets.length === 1 ? `"${targets[0].name || targets[0].kind}"` : `${targets.length} layers`}.`));
  const list = el('div', { class: 'check-list' });
  for (const g of avail) {
    const cb = el('input', { type: 'checkbox' });
    cb.checked = ['transform', 'effects'].includes(g.k) || (g.k === 'text' || g.k === 'shape');
    checks[g.k] = cb;
    list.appendChild(el('label', { class: 'check' }, cb, g.label));
    if (g.k === 'effects') {
      const sub = el('div', { class: 'check-sub' });
      const fxChecks = [];
      for (const fx of src.effects) {
        const d = EFFECT_MAP[fx.type];
        if (!d) continue;
        const c2 = el('input', { type: 'checkbox' }); c2.checked = true; c2.dataset.fx = fx.id; fxChecks.push(c2);
        sub.appendChild(el('label', { class: 'check' }, c2, d.name));
      }
      const mode = el('select', {}, el('option', { value: 'add' }, 'Add to existing effects'), el('option', { value: 'replace' }, 'Replace existing effects'));
      sub.appendChild(mode);
      checks.fxChecks = fxChecks; checks.fxMode = mode;
      list.appendChild(sub);
    }
  }
  body.appendChild(list);
  const keysCb = el('input', { type: 'checkbox' }); keysCb.checked = true;
  body.appendChild(el('label', { class: 'check keys' }, keysCb, 'Include keyframes (off: paste the values at the copied layer\'s current frame)'));
  const close = () => back.remove();
  const apply = () => {
    const opts = { keys: keysCb.checked };
    for (const g of avail) opts[g.k] = checks[g.k].checked;
    if (checks.fxChecks) { opts.fxIds = checks.fxChecks.filter((c) => c.checked).map((c) => c.dataset.fx); opts.fxMode = checks.fxMode.value; }
    let n = 0;
    for (const d of targets) { const okOpts = { ...opts }; for (const g of avail) if (!g.ok(src, d)) okOpts[g.k] = false; applyAttributes(src, d, okOpts); n++; }
    close(); commit();
    toast(`Pasted onto ${n} layer${n === 1 ? '' : 's'}.`);
  };
  const foot = el('div', { class: 'modal-foot' }, el('button', { class: 'btn', onclick: close }, 'Cancel'), el('button', { class: 'btn primary', onclick: apply }, 'Paste'));
  const modal = el('div', { class: 'modal small' }, el('div', { class: 'modal-head' }, 'Paste attributes', el('button', { class: 'icon-btn', onclick: close }, icon('x', 16))), body, foot);
  const back = el('div', { class: 'modal-back' }, modal);
  back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
  document.getElementById('modal-root').appendChild(back);
}

