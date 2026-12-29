// WebGL2 compositor: draws layers with transforms (parents, nulls, groups), runs effect chains, blends with blend modes.
import { EFFECT_MAP, passesOf, fragSource, evalParams, amProject } from './effects.js';
import { evalProp } from './keyframes.js';
import { BLEND_MODES } from './presets.js';
import { hexToRgba, clamp } from './util.js';
import * as SRC from './sources.js';
import { S3D, loadS3D, followsTimelineCam } from './scene3dhook.js';
import { I, mul, inv, apply } from './mat.js';
import { enabledFx, layerMatrix, parentMatrix, boxPoint, layerSizes, isIdentity } from './xform.js';
import { activeMasks, drawMaskCanvas, matteSources, MATTE_INDEX } from './masks.js';
import { shownLive } from './live.js';
import { activeCamera, cameraAt, layerPoint3D, projectPoint, layerDepth } from './cam3d.js';

const VS = `#version 300 es
in vec2 a_pos; in vec2 a_uv; out vec2 v_uv;
void main(){ v_uv = a_uv; gl_Position = vec4(a_pos, 0., 1.); }`;

// 3D layers: positions arrive as clip coordinates (x*w, y*w, w) so the texture is mapped with true perspective.
const VS3 = `#version 300 es
in vec3 a_pos; in vec2 a_uv; out vec2 v_uv;
void main(){ v_uv = a_uv; gl_Position = vec4(a_pos.xy, 0., a_pos.z); }`;

const LAYER_FS = `#version 300 es
precision highp float;
uniform sampler2D u_tex; uniform vec4 u_crop; uniform vec4 u_color; uniform float u_solid; uniform vec2 u_size; uniform vec2 u_flip; uniform float u_alpha;
in vec2 v_uv; out vec4 o;
void main(){
  vec2 uv = v_uv;
  float l = u_crop.x; float t = u_crop.y; float r = u_crop.z; float b = u_crop.w;
  // distance (in render px) to the nearest crop edge, for anti-aliased edges
  float dx = min(uv.x - l, (1. - r) - uv.x) * u_size.x;
  float dy = min(uv.y - b, (1. - t) - uv.y) * u_size.y;
  float cov = clamp(min(dx, dy) + .5, 0., 1.);
  if (cov <= 0.) { o = vec4(0.); return; }
  vec2 suv = clamp(uv, 0., 1.);
  if (u_flip.x > .5) suv.x = 1. - suv.x;
  if (u_flip.y > .5) suv.y = 1. - suv.y;
  vec4 c = u_solid > .5 ? vec4(u_color.rgb * u_color.a, u_color.a) : texture(u_tex, suv);
  o = c * cov * u_alpha;
}`;

// Multiplies a layer by a mask: 0 alpha, 1 inverted alpha, 2 brightness, 3 inverted brightness.
const MASK_FS = `#version 300 es
precision highp float;
uniform sampler2D u_tex; uniform sampler2D u_mask; uniform int u_mode;
in vec2 v_uv; out vec4 o;
void main(){
  vec4 c = texture(u_tex, v_uv); vec4 m = texture(u_mask, v_uv);
  float a = m.a;
  if (u_mode >= 2) { vec3 rgb = m.a > 0. ? m.rgb / m.a : vec3(0.); a = clamp(dot(rgb, vec3(.2126, .7152, .0722)), 0., 1.) * m.a; }
  if (u_mode == 1 || u_mode == 3) a = 1. - a;
  o = c * a;
}`;

const BLEND_FS = `#version 300 es
precision highp float;
uniform sampler2D u_dst; uniform sampler2D u_src; uniform float u_op; uniform int u_mode;
in vec2 v_uv; out vec4 o;
float lum(vec3 c){ return dot(c, vec3(.3, .59, .11)); }
vec3 clipColor(vec3 c){ float l = lum(c); float n = min(c.r, min(c.g, c.b)); float x = max(c.r, max(c.g, c.b));
  if (n < 0.) c = l + (c - l) * l / max(l - n, 1e-5); if (x > 1.) c = l + (c - l) * (1. - l) / max(x - l, 1e-5); return c; }
vec3 setLum(vec3 c, float l){ return clipColor(c + (l - lum(c))); }
float sat(vec3 c){ return max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)); }
vec3 setSat(vec3 c, float s){ float mx = max(c.r, max(c.g, c.b)); float mn = min(c.r, min(c.g, c.b)); return mx > mn ? (c - mn) * s / (mx - mn) : vec3(0.); }
vec3 B(vec3 d, vec3 s){
  if (u_mode == 2) return d * s;
  if (u_mode == 3) return d + s - d * s;
  if (u_mode == 4) return mix(2. * d * s, 1. - 2. * (1. - d) * (1. - s), step(.5, d));
  if (u_mode == 5) return min(d, s);
  if (u_mode == 6) return max(d, s);
  if (u_mode == 7) { vec3 r = min(vec3(1.), d / max(1. - s, 1e-4)); return mix(vec3(0.), r, step(1e-5, d)); }
  if (u_mode == 8) { vec3 r = 1. - min(vec3(1.), (1. - d) / max(s, 1e-4)); return mix(r, vec3(1.), step(.99999, d)); }
  if (u_mode == 9) return mix(2. * d * s, 1. - 2. * (1. - d) * (1. - s), step(.5, s));
  if (u_mode == 10) { vec3 D = mix(((16. * d - 12.) * d + 4.) * d, sqrt(d), step(.25, d));
    return mix(d - (1. - 2. * s) * d * (1. - d), d + (2. * s - 1.) * (D - d), step(.5, s)); }
  if (u_mode == 11) return abs(d - s);
  if (u_mode == 12) return d + s - 2. * d * s;
  if (u_mode == 13) return max(d - s, 0.);
  if (u_mode == 14) return min(vec3(1.), d / max(s, 1e-4));
  if (u_mode == 15) return setLum(setSat(s, sat(d)), lum(d));
  if (u_mode == 16) return setLum(setSat(d, sat(s)), lum(d));
  if (u_mode == 17) return setLum(s, lum(d));
  if (u_mode == 18) return setLum(d, lum(s));
  return s;
}
void main(){
  vec4 D = texture(u_dst, v_uv); vec4 S = texture(u_src, v_uv) * u_op;
  if (u_mode == 0) { o = S + D * (1. - S.a); return; }
  if (u_mode == 1) { o = vec4(D.rgb + S.rgb, S.a + D.a * (1. - S.a)); return; }
  vec3 d = clamp(D.a > 0. ? D.rgb / D.a : vec3(0.), 0., 1.); vec3 s = clamp(S.a > 0. ? S.rgb / S.a : vec3(0.), 0., 1.);
  vec3 b = clamp(B(d, s), 0., 1.);
  o = vec4((1. - D.a) * S.rgb + (1. - S.a) * D.rgb + S.a * D.a * b, S.a + D.a - S.a * D.a);
}`;

const COPY_FS = `#version 300 es
precision highp float; uniform sampler2D u_tex; uniform float u_opaque; uniform float u_checker; in vec2 v_uv; out vec4 o;
// u_opaque: 0 = premultiplied as is, 1 = flattened over black, 2 = straight (un-premultiplied) alpha for export.
// u_checker: show transparency as a checkerboard (preview of a transparent background).
void main(){
  vec4 c = clamp(texture(u_tex, v_uv), 0., 1.);
  if (u_checker > .5) { vec2 q = floor(gl_FragCoord.xy / 10.); vec3 k = mix(vec3(.17), vec3(.26), mod(q.x + q.y, 2.)); o = vec4(c.rgb + k * (1. - c.a), 1.); return; }
  if (u_opaque > 1.5) { o = c.a > 0. ? vec4(clamp(c.rgb / c.a, 0., 1.), c.a) : vec4(0.); return; }
  o = u_opaque > .5 ? vec4(c.rgb, 1.) : c;
}`;

// An adjustment layer moved by a Move & Transform effect: the picture below through the inverse matrix, mirrored past
// its edges so no gap opens (from just inside them: footage often has a dark line at its very edge). u_a, u_b: the rows of the inverse, in project px from the centre (y down).
const MOVE_FS = `#version 300 es
precision highp float; uniform sampler2D u_tex; uniform vec3 u_a; uniform vec3 u_b; uniform vec2 u_size; in vec2 v_uv; out vec4 o;
void main(){ vec3 p = vec3((v_uv.x - .5) * u_size.x, (.5 - v_uv.y) * u_size.y, 1.);
  vec2 q = vec2(dot(u_a, p) / u_size.x + .5, .5 - dot(u_b, p) / u_size.y); vec2 e = max(1.5 / vec2(textureSize(u_tex, 0)), vec2(.0016, .0028)); o = texture(u_tex, clamp(1. - abs(1. - mod(q, 2.)), e, 1. - e)); }`;

const CLEAR_FS = `#version 300 es
precision highp float; uniform vec4 u_color; out vec4 o; void main(){ o = u_color; }`;

// Motion Blur that follows only some of the movement (Alight Motion's Position / Scale / Angle switches).
function mbMatrix(W0, Wk, P) {
  if (P.usePos !== false && P.useScale !== false && P.useAngle !== false) return Wk;
  const a = { r: Math.atan2(W0[1], W0[0]), s: Math.hypot(W0[0], W0[1]) }; const b = { r: Math.atan2(Wk[1], Wk[0]), s: Math.hypot(Wk[0], Wk[1]) };
  const dr = P.useAngle !== false ? b.r - a.r : 0; const ds = P.useScale !== false && a.s > 1e-9 ? b.s / a.s : 1;
  const c = Math.cos(dr) * ds; const sn = Math.sin(dr) * ds;
  const t = P.usePos !== false ? [Wk[4], Wk[5]] : [W0[4], W0[5]];
  return [c * W0[0] - sn * W0[1], sn * W0[0] + c * W0[1], c * W0[2] - sn * W0[3], sn * W0[2] + c * W0[3], t[0], t[1]];
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { alpha: false, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.float = !!gl.getExtension('EXT_color_buffer_float');
    gl.getExtension('OES_texture_float_linear');
    this.w = 0; this.h = 0;
    this.pool = [];
    this.all = [];
    this.programs = new Map();
    this.broken = new Set();
    this.texCache = new Map(); // clip id -> texture (video)
    this.canvasTex = new Map(); // canvas/image -> texture (LRU)
    this.sizes = layerSizes; // clip id -> natural size in project px (shared with the UI)
    this.errors = [];

    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 0, 0, 1, -1, 1, 0, -1, 1, 0, 1, 1, 1, 1, 1]), gl.STATIC_DRAW);
    this.dyn = gl.createBuffer();
    this.vao = gl.createVertexArray();

    this.pLayer = this.program('layer', VS, LAYER_FS);
    this.pBlend = this.program('blend', VS, BLEND_FS);
    this.pCopy = this.program('copy', VS, COPY_FS);
    this.pClear = this.program('clear', VS, CLEAR_FS);
    this.pMask = this.program('mask', VS, MASK_FS);
    this.pMove = this.program('move', VS, MOVE_FS);
    this.pLayer3 = this.program('layer3', VS3, LAYER_FS);
    this.maskTex = this.makeTex();
    this.white = this.makeTex();
    gl.bindTexture(gl.TEXTURE_2D, this.white);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
  }

  // ---------- GL plumbing ----------
  compile(type, src, name) {
    const gl = this.gl;
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      gl.deleteShader(s);
      throw new Error(`Shader "${name}" failed: ${log}`);
    }
    return s;
  }
  program(name, vs, fs) {
    if (this.programs.has(name)) return this.programs.get(name);
    const gl = this.gl;
    const p = gl.createProgram();
    gl.attachShader(p, this.compile(gl.VERTEX_SHADER, vs, name));
    gl.attachShader(p, this.compile(gl.FRAGMENT_SHADER, fs, name));
    gl.bindAttribLocation(p, 0, 'a_pos');
    gl.bindAttribLocation(p, 1, 'a_uv');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`Program "${name}" link failed: ${gl.getProgramInfoLog(p)}`);
    const prog = { p, u: new Map() };
    prog.loc = (n) => { if (!prog.u.has(n)) prog.u.set(n, gl.getUniformLocation(p, n)); return prog.u.get(n); };
    this.programs.set(name, prog);
    return prog;
  }
  effectProgram(def, i) {
    const key = `fx:${def.id}:${i}`;
    if (this.broken.has(key)) return null;
    try { return this.program(key, VS, fragSource(def, passesOf(def)[i])); } catch (e) {
      this.broken.add(key);
      this.errors.push(String(e.message || e));
      console.error(e);
      return null;
    }
  }
  makeTex() {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  target(w, h, eightBit = false) {
    const gl = this.gl;
    const tex = this.makeTex();
    if (this.float && !eightBit) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb, w, h };
  }
  ensureSize(w, h) {
    if (w === this.w && h === this.h) return;
    const gl = this.gl;
    for (const t of this.all) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
    if (this.out8) { gl.deleteTexture(this.out8.tex); gl.deleteFramebuffer(this.out8.fb); this.out8 = null; }
    this.all = []; this.pool = [];
    this.w = w; this.h = h;
  }
  acquire() {
    const t = this.pool.pop() || this.target(this.w, this.h);
    if (!this.all.includes(t)) this.all.push(t);
    return t;
  }
  release(t) { if (t && !this.pool.includes(t)) this.pool.push(t); }

  drawWith(prog, target, setup, verts = null, comps = 2) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, target ? target.w : this.canvas.width, target ? target.h : this.canvas.height);
    gl.useProgram(prog.p);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, verts ? this.dyn : this.quad);
    if (verts) gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    const stride = (comps + 2) * 4;
    gl.vertexAttribPointer(0, comps, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, comps * 4);
    setup(prog);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  bindTex(unit, tex) { const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); }
  clearTarget(t, rgba) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.viewport(0, 0, t.w, t.h);
    gl.clearColor(rgba[0] * rgba[3], rgba[1] * rgba[3], rgba[2] * rgba[3], rgba[3]);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }
  upload(tex, source) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  }
  staticTex(source) {
    let t = this.canvasTex.get(source);
    if (t) { this.canvasTex.delete(source); this.canvasTex.set(source, t); return t; }
    t = this.makeTex();
    this.upload(t, source);
    this.canvasTex.set(source, t);
    if (this.canvasTex.size > 120) {
      const [k, old] = this.canvasTex.entries().next().value;
      this.gl.deleteTexture(old);
      this.canvasTex.delete(k);
    }
    return t;
  }

  // ---------- sources ----------
  sourceFor(clip, ctx, L, fxs, rs) {
    const { project, mediaOf } = ctx;
    if (clip.kind === 'video') {
      const m = mediaOf(clip.mediaId);
      if (!m) return null;
      if (m.missing) { const c = SRC.placeholderFor(m, project.width, project.height); return { tex: this.staticTex(c), w: m.width || c.width, h: m.height || c.height }; }
      const el = SRC.mediaElFor(clip, m);
      let tex = this.texCache.get(clip.id);
      if (el.readyState >= 2 && el.videoWidth) {
        if (!tex) { tex = this.makeTex(); this.texCache.set(clip.id, tex); }
        try { this.upload(tex, el); } catch (e) { console.warn(e); }
        tex.w = el.videoWidth; tex.h = el.videoHeight;
      }
      if (!tex || !tex.w) return null;
      // an enhanced (upscaled) version keeps the layer's size: it only adds detail
      return { tex, w: m.width || tex.w, h: m.height || tex.h };
    }
    if (clip.kind === 'image') {
      const m = mediaOf(clip.mediaId);
      if (!m) return null;
      if (m.missing) { const c = SRC.placeholderFor(m, project.width, project.height); return { tex: this.staticTex(c), w: m.width || c.width, h: m.height || c.height }; }
      const img = SRC.imageFor(m);
      if (!img.complete || !img.naturalWidth) return null;
      return { tex: this.staticTex(img), w: img.naturalWidth, h: img.naturalHeight };
    }
    if (clip.kind === 'text') {
      let tx = clip.text;
      for (const fx of fxs) {
        const def = EFFECT_MAP[fx.type];
        if (def.text) tx = def.text(evalParams(def, fx, L.pt), tx, { lt: L.pt, dur: clip.duration, fps: project.fps || 30, absT: ctx.absT }) || tx;
      }
      let chars = L.an.chars;
      if (tx._chars !== undefined && tx._chars !== null) chars = chars === null || chars === undefined ? tx._chars : Math.min(chars, tx._chars);
      const r = SRC.rasterText(tx, rs, chars);
      return { tex: this.staticTex(r.canvas), w: r.w, h: r.h };
    }
    if (clip.kind === 'shape') {
      let sh = clip.shape;
      for (const fx of fxs) {
        const def = EFFECT_MAP[fx.type];
        if (def.shape) sh = def.shape(evalParams(def, fx, L.pt), sh, { lt: L.pt, dur: clip.duration }) || sh;
      }
      const r = SRC.rasterShape(sh, rs);
      return { tex: this.staticTex(r.canvas), w: r.w, h: r.h };
    }
    if (clip.kind === 'scene3d') {
      // three.js draws the scene on its own canvas; it loads on first use (the preview redraws when it's in)
      if (!S3D.render) { loadS3D(); return null; }
      const cam3 = followsTimelineCam(clip) ? (ctx.cam3 || cameraAt(activeCamera(ctx.tracks, ctx.tctx), ctx.tctx, project)) : null;
      const r = S3D.render(clip, L.pt, project, Math.min(rs, 2), { cam3 });
      if (!r) return null;
      let tex = this.texCache.get(clip.id);
      if (!tex) { tex = this.makeTex(); this.texCache.set(clip.id, tex); }
      this.upload(tex, r.canvas);
      return { tex, w: project.width, h: project.height };
    }
    if (clip.kind === 'solid') return { tex: this.white, w: project.width, h: project.height, solid: hexToRgba(clip.color || '#ffffff') };
    if (clip.kind === 'group') {
      // A group is a nested composition rendered at the group's own (local) time.
      const gt = clip.hold ? clamp(L.pt, clip.hold[0], clip.hold[1]) : L.pt; // a live slot stands still outside its layer's time
      let inner = this.acquire();
      this.clearTarget(inner, [0, 0, 0, 0]);
      const ictx = this.makeCtx(project, clip.tracks || [], gt, ctx.absT + gt - L.pt, ctx.s, mediaOf, ctx);
      inner = this.renderTracks(ictx, inner);
      return { tex: inner.tex, w: project.width, h: project.height, target: inner };
    }    return null;
  }

  // ---------- transforms ----------
  // A drawing context: the tracks a clip lives in (parents are looked up there) and that context's time.
  // outer: the context of the group this one is inside (a layer mask may come from outside the group).
  makeCtx(project, tracks, tctx, absT, s, mediaOf, outer = null) {
    const index = new Map();
    for (const tr of tracks) for (const c of tr.clips) index.set(c.id, c);
    return { project, tracks, sizes: this.sizes, find: (id) => index.get(id), tctx, absT, s, mediaOf, outer };
  }
  // World matrix of a clip at its local time lt (parents evaluated at the same moment).
  layerAt(clip, ctx, lt) {
    const c2 = { ...ctx, tctx: clip.start + lt };
    const r = layerMatrix(clip, lt, c2);
    // parents only move, scale and rotate a layer; its own effects then run where it ended up (as in Alight Motion)
    return { W: mul(parentMatrix(clip, c2), r.m), an: r.an, mods: r.mods, pt: r.pt };
  }
  // Layer box as shader uniforms (UV units, y up).
  boxUniforms(W, size, anchor, project) {
    const PW = project.width; const PH = project.height;
    const c = apply(W, [0, 0]); const a = apply(W, anchor);
    return {
      lc: [0.5 + c[0] / PW, 0.5 - c[1] / PH],
      lx: [(W[0] * size.w) / PW, (-W[1] * size.w) / PH],
      ly: [(-W[2] * size.h) / PW, (W[3] * size.h) / PH],
      la: [0.5 + a[0] / PW, 0.5 - a[1] / PH],
    };
  }

  // ---------- frame ----------
  render(project, t, w, h, opts = {}) {
    const gl = this.gl;
    amProject(project);
    this.ensureSize(w, h);
    const s = w / project.width;
    let acc = this.acquire();
    const clear = project.bg === 'transparent';
    this.clearTarget(acc, clear ? [0, 0, 0, 0] : hexToRgba(project.bg || '#000000'));
    const ctx = this.makeCtx(project, project.tracks, t, t, s, opts.mediaOf);
    acc = this.renderTracks(ctx, acc);
    if (opts.pixels) {
      if (!this.out8) this.out8 = this.target(w, h, true);
      // opts.alpha: straight RGBA for formats that keep transparency; otherwise flattened over black
      this.drawWith(this.pCopy, this.out8, (p) => { this.bindTex(0, acc.tex); gl.uniform1i(p.loc('u_tex'), 0); gl.uniform1f(p.loc('u_opaque'), opts.alpha ? 2 : 1); gl.uniform1f(p.loc('u_checker'), 0); });
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.out8.fb);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, opts.pixels);
    } else {
      if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
      this.drawWith(this.pCopy, null, (p) => { this.bindTex(0, acc.tex); gl.uniform1i(p.loc('u_tex'), 0); gl.uniform1f(p.loc('u_opaque'), 1); gl.uniform1f(p.loc('u_checker'), clear ? 1 : 0); });
    }
    this.release(acc);
  }

  renderTracks(ctx, acc) {
    const tracks = ctx.tracks.filter((tr) => tr.type === 'visual' && !tr.hidden);
    const mattes = matteSources(tracks);
    const doubled = shownLive(tracks.flatMap((tr) => tr.clips), ctx.tctx);
    const list = [];
    for (let i = tracks.length - 1; i >= 0; i--) {
      for (const clip of tracks[i].clips) {
        if (clip.hidden || mattes.has(clip.id) || doubled.has(clip.id) || ctx.tctx < clip.start - (clip.run ? clip.run[0] : 0) - 1e-9 || ctx.tctx >= clip.start + clip.duration + (clip.run ? clip.run[1] : 0) - 1e-9) continue;
        list.push(clip);
      }
    }
    // 3D layers that sit next to each other in the stack are drawn far to near, as seen from the camera
    if (list.some((c) => c.threeD)) {
      ctx.cam3 = cameraAt(activeCamera(ctx.tracks, ctx.tctx), ctx.tctx, ctx.project);
      for (let a = 0; a < list.length; a++) {
        if (!list[a].threeD) continue;
        let b = a; while (b + 1 < list.length && list[b + 1].threeD) b++;
        if (b > a) {
          const run = list.slice(a, b + 1).map((c, i) => { const lt = ctx.tctx - c.start; const L = this.layerAt(c, ctx, lt); return { c, i, d: layerDepth(c, L.W, L.pt, ctx.cam3) }; });
          run.sort((x, y) => (y.d - x.d) || (x.i - y.i));
          run.forEach((r, i) => { list[a + i] = r.c; });
        }
        a = b;
      }
    }
    for (const clip of list) { try { acc = this.drawClip(clip, ctx, acc); } catch (e) { console.error(e); } }
    return acc;
  }

  // Draw a source quad through matrix W into target (alpha multiplies the result).
  drawQuad(target, src, W, clip, an, alpha, s, project, p3 = null) {
    const gl = this.gl;
    const pxW = Math.max(1e-3, Math.hypot(W[0], W[1]) * src.w * s); const pxH = Math.max(1e-3, Math.hypot(W[2], W[3]) * src.h * s);
    const ex = 1 / pxW; const ey = 1 / pxH; // grow quad by 1px for edge AA
    const W2 = project.width / 2; const H2 = project.height / 2;
    const corners = [[-ex, -ey], [1 + ex, -ey], [-ex, 1 + ey], [1 + ex, 1 + ey]];
    let verts; let prog = this.pLayer; let comps = 2;
    if (p3) {
      verts = new Float32Array(20); prog = this.pLayer3; comps = 3;
      corners.forEach(([u, v], i) => {
        const P = layerPoint3D(clip, W, p3.lt, [(u - 0.5) * src.w, (0.5 - v) * src.h]);
        const [sx, sy, w] = projectPoint(p3.cam, P);
        verts.set([(sx / W2) * w, (-sy / H2) * w, w, u, v], i * 5);
      });
    } else {
      verts = new Float32Array(16);
      corners.forEach(([u, v], i) => {
        const [X, Y] = boxPoint(W, src, u, v);
        verts.set([X / W2, -Y / H2, u, v], i * 4);
      });
    }
    const crop = clip.crop || { l: 0, t: 0, r: 0, b: 0 };
    const ac = an.crop || [0, 0, 0, 0];
    this.drawWith(prog, target, (p) => {
      this.bindTex(0, src.tex);
      gl.uniform1i(p.loc('u_tex'), 0);
      gl.uniform4f(p.loc('u_crop'), Math.min(1, (crop.l + ac[0]) / 100), Math.min(1, (crop.t + ac[1]) / 100), Math.min(1, (crop.r + ac[2]) / 100), Math.min(1, (crop.b + ac[3]) / 100));
      gl.uniform2f(p.loc('u_size'), pxW, pxH);
      gl.uniform2f(p.loc('u_flip'), clip.flipX ? 1 : 0, clip.flipY ? 1 : 0);
      gl.uniform1f(p.loc('u_solid'), src.solid ? 1 : 0);
      gl.uniform1f(p.loc('u_alpha'), alpha);
      const c = src.solid || [1, 1, 1, 1];
      gl.uniform4f(p.loc('u_color'), c[0], c[1], c[2], c[3]);
    }, verts, comps);
  }
  over(top, bottom) {
    const gl = this.gl;
    const out = this.acquire();
    this.drawWith(this.pBlend, out, (p) => {
      this.bindTex(0, bottom.tex); this.bindTex(1, top.tex);
      gl.uniform1i(p.loc('u_dst'), 0); gl.uniform1i(p.loc('u_src'), 1);
      gl.uniform1f(p.loc('u_op'), 1); gl.uniform1i(p.loc('u_mode'), 0);
    });
    return out;
  }

  drawClip(clip, ctx, acc) {
    const gl = this.gl;
    const { project, s } = ctx;
    if (clip.kind === 'null' || clip.kind === 'camera') return acc;
    const lt = ctx.tctx - clip.start;
    const fxs = enabledFx(clip);
    const special = (k) => fxs.find((fx) => EFFECT_MAP[fx.type].special === k);
    let L = this.layerAt(clip, ctx, lt);
    if (followsTimelineCam(clip)) L = { ...L, W: I() };
    let chain = fxs.filter((fx) => {
      const def = EFFECT_MAP[fx.type];
      if (def.xform || def.text || def.special) return false;
      if (def.only && def.only !== clip.kind) return false;
      if (def.shape && clip.kind === 'shape') return false;
      return passesOf(def).length > 0;
    });
    if (L.an.blur > 0.3) chain = [{ type: 'gaussian_blur', params: { strength: { v: L.an.blur }, dir: { v: 0 }, edge: { v: false } } }, ...chain];
    if (L.an.fx && L.an.fx.length) chain = [...chain, ...L.an.fx]; // effects an in / out animation adds while it plays (flash, 3D flip, whip blur…)
    let flat = null; // the whole layer stretched over a target, for a first effect that wants it (Tiles)
    let layer; let box;
    if (clip.kind === 'adjustment') {
      layer = this.acquire();
      const mv = L.mods ? mul(L.mods.pre, L.mods.post) : I();
      if (isIdentity(mv) || Math.abs(mv[0] * mv[3] - mv[1] * mv[2]) < 1e-9) this.drawWith(this.pCopy, layer, (p) => { this.bindTex(0, acc.tex); gl.uniform1i(p.loc('u_tex'), 0); gl.uniform1f(p.loc('u_opaque'), 0); gl.uniform1f(p.loc('u_checker'), 0); });
      else {
        const n = inv(mv);
        this.drawWith(this.pMove, layer, (p) => { this.bindTex(0, acc.tex); gl.uniform1i(p.loc('u_tex'), 0); gl.uniform3f(p.loc('u_a'), n[0], n[2], n[4]); gl.uniform3f(p.loc('u_b'), n[1], n[3], n[5]); gl.uniform2f(p.loc('u_size'), project.width, project.height); });
      }
      box = this.boxUniforms(I(), { w: project.width, h: project.height }, [0, 0], project);
    } else {
      const userScale = Math.max(Math.hypot(L.W[0], L.W[1]), Math.hypot(L.W[2], L.W[3]));
      const rs = clamp(Math.round(s * Math.max(1, userScale) * 4) / 4, 0.25, 8);
      const src = this.sourceFor(clip, ctx, L, fxs, rs);
      if (!src) return acc;
      const prev = this.sizes.get(clip.id);
      this.sizes.set(clip.id, { w: src.w, h: src.h });
      if (!prev || prev.w !== src.w || prev.h !== src.h) L = this.layerAt(clip, ctx, lt);

      // 3D layers project through the camera
      const p3At = (Lx) => (clip.threeD && !followsTimelineCam(clip) ? { cam: ctx.cam3 || cameraAt(activeCamera(ctx.tracks, ctx.tctx), ctx.tctx, project), lt: Lx.pt } : null);
      // Main copy, optionally with motion blur (the quad drawn across the shutter, averaged).
      let main = this.acquire();
      this.clearTarget(main, [0, 0, 0, 0]);
      const mb = special('motion');
      const anchor = [evalProp(clip.transform.anchorX, L.pt), evalProp(clip.transform.anchorY, L.pt)];
      const wantsFlat = chain.length && EFFECT_MAP[chain[0].type].flat && !clip.threeD && !special('echo') && !activeMasks(clip).length;
      const whole = () => { const f = this.acquire(); this.clearTarget(f, [0, 0, 0, 0]); this.drawQuad(f, src, [project.width / src.w, 0, 0, project.height / src.h, 0, 0], clip, L.an, 1, s, project); return f; };
      if (mb && wantsFlat && chain[0].type === 'am_tile') {
        // Tiles on a blurred layer: tile it at every moment of the shutter, then average. Tiling the blurred layer
        // would repeat its faded edge, a dark line between the tiles.
        const P = evalParams(EFFECT_MAP.motion_blur, mb, lt);
        const n = Math.max(2, Math.round(P.samples)); const span = (P.shutter / 360) / (project.fps || 30); const all = whole();
        for (let k = 0; k < n; k++) {
          const Lk = this.layerAt(clip, ctx, lt + (k / (n - 1) - 0.5) * span);
          const one = this.applyEffect(chain[0], this.acquire(), L.pt, ctx, { ...this.boxUniforms(mbMatrix(L.W, Lk.W, P), src, anchor, project), dur: clip.duration, flat: all }, acc);
          gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
          this.drawQuad(main, { tex: one.tex, w: project.width, h: project.height }, I(), {}, {}, 1 / n, s, project);
          gl.disable(gl.BLEND);
          this.release(one);
        }
        this.release(all); chain = chain.slice(1);
      } else if (mb) {
        const P = evalParams(EFFECT_MAP.motion_blur, mb, lt);
        const n = Math.max(2, Math.round(P.samples)); const span = (P.shutter / 360) / (project.fps || 30);
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
        for (let k = 0; k < n; k++) {
          const Lk = this.layerAt(clip, ctx, lt + (k / (n - 1) - 0.5) * span);
          this.drawQuad(main, src, mbMatrix(L.W, Lk.W, P), clip, Lk.an, 1 / n, s, project, p3At(Lk));
        }
        gl.disable(gl.BLEND);
      } else this.drawQuad(main, src, L.W, clip, L.an, 1, s, project, p3At(L));

      // Echo Keyframes: earlier positions of the layer drawn as fading copies.
      const echo = special('echo');
      if (echo) {
        const P = evalParams(EFFECT_MAP.echo_keyframes, echo, lt);
        const n = Math.max(1, Math.round(P.count));
        const ech = this.acquire();
        this.clearTarget(ech, [0, 0, 0, 0]);
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        for (let k = n; k >= 1; k--) {
          const Lk = this.layerAt(clip, ctx, Math.max(0, lt - k * P.delay));
          const a = (P.opacity / 100) * Math.max(0, 1 - ((k - 1) / n) * (P.decay / 100));
          this.drawQuad(ech, src, Lk.W, clip, Lk.an, a, s, project, p3At(Lk));
        }
        gl.disable(gl.BLEND);
        layer = P.order > 0.5 ? this.over(ech, main) : this.over(main, ech);
        this.release(ech); this.release(main);
      } else layer = main;
      if (!mb && wantsFlat) flat = whole();
      if (src.target) this.release(src.target);
      box = this.boxUniforms(L.W, src, anchor, project);
    }

    box.dur = clip.duration;
    // shape masks cut the layer before its effects (so a blur or glow follows the mask's edge)
    if (activeMasks(clip).length) {
      const mc = drawMaskCanvas(clip, clip.kind === 'adjustment' ? I() : L.W, L.pt, this.w, this.h, project);
      this.upload(this.maskTex, mc);
      layer = this.masked(layer, this.maskTex, 0);
    }
    for (const fx of chain) {
      layer = this.applyEffect(fx, layer, L.pt, ctx, { ...box, flat }, acc);
      if (flat) { this.release(flat); flat = null; }
    }
    if (flat) this.release(flat);
    // layer mask (track matte): another layer, drawn on its own, decides where this one shows
    if (clip.matte && clip.matte.layer && (ctx.matteDepth || 0) < 3) {
      // look in this timeline first, then in the timelines of the groups around it (drawn at their own time)
      let mctx = ctx; let src = ctx.find(clip.matte.layer);
      while (!src && mctx.outer) { mctx = mctx.outer; src = mctx.find(clip.matte.layer); }
      let mt = this.acquire();
      this.clearTarget(mt, [0, 0, 0, 0]);
      if (src && src.id !== clip.id && mctx.tctx >= src.start - 1e-9 && mctx.tctx < src.start + src.duration - 1e-9) {
        mt = this.drawClip(src, { ...mctx, matteDepth: (ctx.matteDepth || 0) + 1 }, mt);
      }
      layer = this.masked(layer, mt.tex, MATTE_INDEX[clip.matte.mode] ?? 0);
      this.release(mt);
    }

    const modOp = L.mods ? L.mods.opacity : 1;
    const opacity = clamp((evalProp(clip.transform.opacity, L.pt) / 100) * L.an.opacity * modOp, 0, 1);
    const out = this.acquire();
    const mode = Math.max(0, BLEND_MODES.indexOf(clip.blend || 'normal'));
    this.drawWith(this.pBlend, out, (p) => {
      this.bindTex(0, acc.tex); this.bindTex(1, layer.tex);
      gl.uniform1i(p.loc('u_dst'), 0); gl.uniform1i(p.loc('u_src'), 1);
      gl.uniform1f(p.loc('u_op'), opacity); gl.uniform1i(p.loc('u_mode'), mode);
    });
    this.release(acc); this.release(layer);
    return out;
  }

  // The texture of a look-up table (luts.js); a white pixel while there is none
  lutTex(d) {
    if (!d) return this.white;
    if (!this.luts) this.luts = new Map();
    let t = this.luts.get(d.key);
    if (!t) {
      const gl = this.gl; t = this.makeTex(); gl.bindTexture(gl.TEXTURE_2D, t); const was = [gl.UNPACK_FLIP_Y_WEBGL, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL].map((k) => [k, gl.getParameter(k)]); was.forEach(([k]) => gl.pixelStorei(k, false));
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, d.w, d.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, d.data);
      was.forEach(([k, v]) => gl.pixelStorei(k, v));
      this.luts.set(d.key, t);
      if (this.luts.size > 24) { const [k, old] = this.luts.entries().next().value; gl.deleteTexture(old); this.luts.delete(k); }
    }
    return t;
  }
  // layer x mask -> new target (the input target is released)
  masked(layer, maskTex, mode) {
    const gl = this.gl;
    const out = this.acquire();
    this.drawWith(this.pMask, out, (p) => {
      this.bindTex(0, layer.tex); this.bindTex(1, maskTex);
      gl.uniform1i(p.loc('u_tex'), 0); gl.uniform1i(p.loc('u_mask'), 1); gl.uniform1i(p.loc('u_mode'), mode);
    });
    this.release(layer);
    return out;
  }

  applyEffect(fx, input, lt, ctx, box, bg) {
    const gl = this.gl;
    const { project, s } = ctx;
    const def = EFFECT_MAP[fx.type];
    if (!def) return input;
    const passes = passesOf(def);
    const outs = [];
    let prev = input;
    const PW = project.width; const PH = project.height;
    const PV = evalParams(def, fx, lt); // shader values (converted from the Alight Motion controls when the effect has them)
    for (let j = 0; j < passes.length; j++) {
      const pass = passes[j];
      const prog = this.effectProgram(def, j);
      if (!prog) { outs.forEach((o) => this.release(o)); return input; }
      const inT = pass.in === undefined ? prev : pass.in === -1 ? input : outs[pass.in];
      const aux = pass.aux || [];
      const tgt = this.acquire();
      this.drawWith(prog, tgt, (p) => {
        this.bindTex(0, inT.tex); this.bindTex(1, input.tex);
        this.bindTex(2, (aux[0] !== undefined ? outs[aux[0]] : input).tex);
        this.bindTex(3, (aux[1] !== undefined ? outs[aux[1]] : input).tex);
        this.bindTex(4, bg.tex);
        this.bindTex(5, (box.flat || input).tex);
        if (def.lut) { this.bindTex(6, this.lutTex(def.lut(PV))); gl.uniform1i(p.loc('u_lut'), 6); }
        gl.uniform1i(p.loc('u_tex'), 0); gl.uniform1i(p.loc('u_orig'), 1); gl.uniform1i(p.loc('u_aux'), 2); gl.uniform1i(p.loc('u_aux2'), 3); gl.uniform1i(p.loc('u_bg'), 4);
        gl.uniform1i(p.loc('u_flat'), 5); gl.uniform1f(p.loc('u_hasflat'), box.flat ? 1 : 0);
        gl.uniform2f(p.loc('u_res'), this.w, this.h);
        gl.uniform1f(p.loc('u_time'), lt);
        gl.uniform1f(p.loc('u_pxs'), s);
        gl.uniform2f(p.loc('u_lc'), box.lc[0], box.lc[1]);
        gl.uniform2f(p.loc('u_lx'), box.lx[0], box.lx[1]);
        gl.uniform2f(p.loc('u_ly'), box.ly[0], box.ly[1]);
        gl.uniform2f(p.loc('u_la'), box.la[0], box.la[1]);
        gl.uniform1f(p.loc('u_dur'), box.dur || 0);
        gl.uniform1f(p.loc('u_fps'), project.fps || 30);
        const u = pass.u || {};
        const d = u.u_dir || [0, 0];
        gl.uniform2f(p.loc('u_dir'), d[0], d[1]);
        gl.uniform1f(p.loc('u_rmul'), u.u_rmul ?? 1);
        for (const pd of def.params) {
          if (['str', 'l', 'sec', 'cv', 'file'].includes(pd.t)) continue;
          const loc = p.loc(`p_${pd.k}`);
          if (loc === null) continue;
          let v = PV[pd.k];
          if (pd.t === 'c') { const c = Array.isArray(v) ? v : pd.d; gl.uniform4f(loc, c[0], c[1], c[2], c[3] ?? 1); }
          else if (pd.t === 'p') {
            const q = Array.isArray(v) ? v : pd.d;
            if (pd.rel) gl.uniform2f(loc, box.la[0] + q[0] / PW, box.la[1] - q[1] / PH);
            else gl.uniform2f(loc, 0.5 + q[0] / PW, 0.5 - q[1] / PH);
          } else {
            if (typeof v === 'boolean') v = v ? 1 : 0;
            v = Number(v) || 0;
            if (pd.px) v *= s;
            gl.uniform1f(loc, v);
          }
        }
      });
      outs.push(tgt);
      prev = tgt;
      if (pass.drop) { this.release(outs[j - 1]); outs[j - 1] = null; } // nothing after this needs the pass before it
    }
    for (const o of outs) if (o && o !== prev) this.release(o);
    if (input !== prev) this.release(input);
    return prev;
  }

  // Compile every effect program once (used by the self test and to warm up).
  compileAll() {
    const fails = [];
    for (const def of Object.values(EFFECT_MAP)) {
      passesOf(def).forEach((_, i) => { if (!this.effectProgram(def, i)) fails.push(`${def.id}#${i}`); });
    }
    return fails;
  }

  dropClipTextures(validIds) {
    for (const [id, tex] of this.texCache) if (!validIds.has(id)) { this.gl.deleteTexture(tex); this.texCache.delete(id); }
  }
}
