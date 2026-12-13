// Audio effects for audio and video clips: pitch, pitch-follows-speed, EQ, filters, reverb, echo,
// distortion, compressor, balance and 8D auto-pan. The preview runs them through Web Audio; the export
// builds the same chain from ffmpeg filters (main.js, audioFxFilters). Keep both sides in step.
import { evalProp, hasKeys, tracePoints } from './keyframes.js';

export const AFX_DEFAULTS = {
  pitch: 0, followSpeed: false,
  bass: 0, mid: 0, treble: 0,
  lowCut: 20, highCut: 20000,
  reverb: 0, room: 1.5,
  echo: 0, echoDelay: 0.3, echoFeedback: 0.35,
  drive: 0, compress: false, denoise: false,
  balance: 0, pan8d: 0, pan8dRate: 0.15,
};

// [key, label, min, max, step, unit]
export const AFX_PARAMS = {
  pitch: ['Pitch', -12, 12, 0.5, 'semitones'],
  bass: ['Bass', -12, 18, 0.5, 'dB'], mid: ['Mids', -12, 12, 0.5, 'dB'], treble: ['Treble', -12, 12, 0.5, 'dB'],
  lowCut: ['Low cut', 20, 2000, 10, 'Hz'], highCut: ['High cut', 500, 20000, 50, 'Hz'],
  reverb: ['Reverb', 0, 1, 0.01, ''], room: ['Room size', 0.2, 6, 0.1, 's'],
  echo: ['Echo', 0, 1, 0.01, ''], echoDelay: ['Echo delay', 0.05, 1.5, 0.01, 's'], echoFeedback: ['Echo repeats', 0, 0.9, 0.01, ''],
  drive: ['Distortion', 0, 1, 0.01, ''],
  balance: ['Balance', -1, 1, 0.01, 'L / R'], pan8d: ['8D pan', 0, 1, 0.01, ''], pan8dRate: ['8D speed', 0.02, 2, 0.01, 'Hz'],
};

export const AFX_PRESETS = [
  ['Bass boost', { bass: 12, drive: 0.12 }],
  ['Chipmunk', { pitch: 8 }],
  ['Deep voice', { pitch: -5, bass: 3 }],
  ['Telephone', { lowCut: 400, highCut: 3200, mid: 6, drive: 0.25 }],
  ['Radio', { lowCut: 250, highCut: 6000, mid: 4, drive: 0.15, compress: true }],
  ['Underwater', { highCut: 600, reverb: 0.3, room: 1.2 }],
  ['Stadium', { reverb: 0.45, room: 4 }],
  ['Echo', { echo: 0.5, echoDelay: 0.32, echoFeedback: 0.4 }],
  ['8D audio', { pan8d: 1, pan8dRate: 0.15, reverb: 0.15, room: 2 }],
  ['Lo-fi', { highCut: 4500, lowCut: 120, drive: 0.2, compress: true }],
];

// Controls that take keyframes. The export can follow these over time (volume and expression filters, or
// commands sent to ffmpeg's EQ, reverb mix and pitch filters). The rest set up the effect's structure and stay fixed.
export const AFX_KEYED = ['pitch', 'bass', 'mid', 'treble', 'lowCut', 'highCut', 'reverb', 'balance'];

const isProp = (v) => !!(v && typeof v === 'object' && 'v' in v);
// The clip's audio effect values at local time lt (keyframed controls evaluated, the rest as stored).
export function afxAt(c, lt = 0) {
  const out = { ...AFX_DEFAULTS };
  for (const [k, v] of Object.entries(c.audioFx || {})) out[k] = isProp(v) ? evalProp(v, lt) : v;
  return out;
}
export const afxOf = (c) => afxAt(c, 0);
export const volumeAt = (c, lt = 0) => { const v = evalProp(c.volume ?? 1, lt); return typeof v === 'number' ? v : 1; };
// Loudest the clip gets: 0 means it is silent the whole time.
export const volumeMax = (c) => (isProp(c.volume) && c.volume.k.length ? Math.max(...c.volume.k.map((k) => Number(k.v))) : volumeAt(c));
export function afxActive(c) {
  const f = c.audioFx;
  if (!f) return false;
  return Object.keys(AFX_DEFAULTS).some((k) => f[k] !== undefined && (isProp(f[k]) ? hasKeys(f[k]) || f[k].v !== AFX_DEFAULTS[k] : f[k] !== AFX_DEFAULTS[k]));
}
export const pitchRatio = (fx) => Math.pow(2, (fx.pitch || 0) / 12);

// ---------- reverb impulse (same numbers in main.js reverbIR) ----------
function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function reverbIR(size, sr) {
  const len = Math.max(1, Math.round(size * sr));
  return [0x1234567, 0x7654321].map((seed) => {
    const rnd = mulberry32(seed);
    const d = new Float32Array(len);
    let e = 0;
    for (let i = 0; i < len; i++) { const v = (rnd() * 2 - 1) * Math.exp((-6.9 * i) / len); d[i] = v; e += v * v; }
    const k = 1 / Math.sqrt(e);
    for (let i = 0; i < len; i++) d[i] *= k;
    return d;
  });
}
export const driveK = (d) => 1 + 30 * d;

// ---------- preview (Web Audio) ----------
// The pitch shifter lives in pitch-worklet.js (the page only runs scripts from app:, not blob: URLs).

const workletReady = new WeakMap();
function loadWorklet(ctx) {
  if (!workletReady.has(ctx)) {
    const url = new URL('./pitch-worklet.js', import.meta.url).href;
    workletReady.set(ctx, ctx.audioWorklet.addModule(url).then(() => true, (e) => { console.warn('pitch worklet', e); return false; }));
  }
  return workletReady.get(ctx);
}

const irCache = new Map();
function irBuffer(ctx, size) {
  const key = `${ctx.sampleRate}|${size.toFixed(2)}`;
  if (!irCache.has(key)) {
    const [l, r] = reverbIR(size, ctx.sampleRate);
    const b = ctx.createBuffer(2, l.length, ctx.sampleRate);
    b.copyToChannel(l, 0); b.copyToChannel(r, 1);
    irCache.set(key, b);
  }
  return irCache.get(key);
}

// Builds the effect chain for one media element. Returns { gain, update(fx, speed) }.
export function buildPreviewChain(ctx, src) {
  const G = (v = 1) => { const g = ctx.createGain(); g.gain.value = v; return g; };
  const bq = (type, f, q) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; if (q !== undefined) b.Q.value = q; return b; };
  const pre = G();
  const hp = bq('highpass', 20, -3.0103); const lp = bq('lowpass', 20000, -3.0103);
  const bass = bq('lowshelf', 100); const mid = bq('peaking', 1000, 1); const treb = bq('highshelf', 3000);
  const shaper = ctx.createWaveShaper(); shaper.oversample = '2x';
  const comp = ctx.createDynamicsCompressor(); const compOut = G();
  const sum = G(); const dry = G(); const wet = G(0); const conv = ctx.createConvolver(); conv.normalize = false;
  const delay = ctx.createDelay(2); const fb = G(0); const echoWet = G(0);
  const split = ctx.createChannelSplitter(2); const gl = G(); const gr = G(); const merge = ctx.createChannelMerger(2);
  const lfo = ctx.createOscillator(); lfo.type = 'sine'; const lfoL = G(0); const lfoR = G(0);
  const master = G();
  src.connect(pre); pre.connect(hp);
  hp.connect(lp).connect(bass).connect(mid).connect(treb).connect(shaper);
  shaper.connect(compOut);
  compOut.connect(dry).connect(sum);
  compOut.connect(conv); conv.connect(wet).connect(sum);
  compOut.connect(delay); delay.connect(fb).connect(delay); delay.connect(echoWet).connect(sum);
  sum.connect(split); split.connect(gl, 0); split.connect(gr, 1); gl.connect(merge, 0, 0); gr.connect(merge, 0, 1);
  lfo.connect(lfoL).connect(gl.gain); lfo.connect(lfoR).connect(gr.gain); lfo.start();
  merge.connect(master).connect(ctx.destination);

  let pitchNode = null; let pitchWanted = false; let compOn = false; let lastDrive = -1; let lastRoom = -1; let lastRate = -1;
  const attachPitch = () => {
    if (pitchNode || pitchWanted) return;
    pitchWanted = true;
    loadWorklet(ctx).then((ok) => {
      if (!ok) return;
      if (chain.dead) return;
      pitchNode = new AudioWorkletNode(ctx, 'mixtape-pitch', { outputChannelCount: [2] });
      pre.disconnect(); pre.connect(pitchNode).connect(hp);
      if (chain.fx) chain.update(chain.fx);
    });
  };
  const chain = {
    gain: master,
    fx: null,
    // Take the chain apart when its media element is dropped. A connected chain (with its running oscillator)
    // keeps itself, the element and the element's decoder alive for good, which leaked ~200 MB per project reopen.
    dispose() {
      if (chain.dead) return;
      chain.dead = true;
      try { lfo.stop(); } catch { /* never started */ }
      for (const n of [src, pre, hp, lp, bass, mid, treb, shaper, comp, compOut, sum, dry, wet, conv, delay, fb, echoWet, split, gl, gr, merge, lfo, lfoL, lfoR, master, pitchNode]) {
        if (n) try { n.disconnect(); } catch { /* not connected */ }
      }
      conv.buffer = null; shaper.curve = null;
    },
    update(fx) {
      chain.fx = fx;
      const r = pitchRatio(fx);
      if (Math.abs(r - 1) > 1e-4) attachPitch();
      if (pitchNode) pitchNode.parameters.get('ratio').value = r;
      hp.frequency.value = fx.lowCut; lp.frequency.value = Math.min(fx.highCut, ctx.sampleRate / 2 - 100);
      bass.gain.value = fx.bass; mid.gain.value = fx.mid; treb.gain.value = fx.treble;
      if (fx.drive !== lastDrive) {
        lastDrive = fx.drive;
        if (fx.drive <= 0) shaper.curve = null;
        else {
          const K = driveK(fx.drive); const n = 2048; const c = new Float32Array(n); const t = Math.tanh(K);
          for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(K * x) / t; }
          shaper.curve = c;
        }
      }
      if (fx.compress !== compOn) {
        compOn = fx.compress;
        shaper.disconnect();
        if (compOn) { comp.threshold.value = -24; comp.knee.value = 6; comp.ratio.value = 4; comp.attack.value = 0.005; comp.release.value = 0.2; shaper.connect(comp).connect(compOut); compOut.gain.value = 2; }
        else { shaper.connect(compOut); compOut.gain.value = 1; }
      }
      wet.gain.value = fx.reverb; dry.gain.value = 1 - fx.reverb;
      if (fx.reverb > 0) { if (fx.room !== lastRoom || !conv.buffer) { lastRoom = fx.room; conv.buffer = irBuffer(ctx, fx.room); } }
      else if (conv.buffer) { conv.buffer = null; lastRoom = -1; }
      delay.delayTime.value = fx.echoDelay; fb.gain.value = fx.echo > 0 ? fx.echoFeedback : 0; echoWet.gain.value = fx.echo;
      const bl = Math.min(1, 1 - fx.balance); const br = Math.min(1, 1 + fx.balance);
      const a = fx.pan8d;
      gl.gain.value = bl * (1 - a / 2); gr.gain.value = br * (1 - a / 2);
      lfoL.gain.value = (bl * a) / 2; lfoR.gain.value = (-br * a) / 2;
      if (fx.pan8dRate !== lastRate) { lastRate = fx.pan8dRate; lfo.frequency.value = fx.pan8dRate; }
    },
  };
  return chain;
}

// What goes to the export (main.js turns it into ffmpeg filters): the values at the start of the exported part
// (local time a), and for each keyframed control its course from a to b as [t, value] points (t from 0 = a).
export function exportFx(c, a = 0, b = c.duration) {
  if (!afxActive(c)) return null;
  const fx = afxAt(c, a);
  const auto = {};
  for (const k of AFX_KEYED) { const p = c.audioFx[k]; if (isProp(p) && hasKeys(p)) auto[k] = tracePoints(p, a, b); }
  if (Object.keys(auto).length) fx.auto = auto;
  return fx;
}
export function exportVolume(c, a = 0, b = c.duration) {
  return isProp(c.volume) && hasKeys(c.volume) ? tracePoints(c.volume, a, b) : null;
}
