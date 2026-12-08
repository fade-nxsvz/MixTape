// Built-in sound effects, synthesized with the Web Audio API and saved once as WAV files.
const SR = 48000;

function noise(ctx, dur) {
  const b = ctx.createBuffer(1, Math.ceil(SR * dur), SR);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const s = ctx.createBufferSource();
  s.buffer = b;
  return s;
}
function env(g, t0, pts) {
  g.gain.setValueAtTime(pts[0][1], t0 + pts[0][0]);
  for (let i = 1; i < pts.length; i++) g.gain.linearRampToValueAtTime(pts[i][1], t0 + pts[i][0]);
}
function osc(ctx, type, f) { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; return o; }

const SFX = {
  Whoosh: [1.0, (ctx, out) => {
    const n = noise(ctx, 1); const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(300, 0); bp.frequency.exponentialRampToValueAtTime(4200, 0.5); bp.frequency.exponentialRampToValueAtTime(700, 1);
    const g = ctx.createGain(); env(g, 0, [[0, 0], [0.45, 1], [1, 0]]);
    const p = ctx.createStereoPanner(); p.pan.setValueAtTime(-0.8, 0); p.pan.linearRampToValueAtTime(0.8, 1);
    n.connect(bp).connect(g).connect(p).connect(out); n.start();
  }],
  'Swoosh Down': [0.7, (ctx, out) => {
    const n = noise(ctx, 0.7); const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2;
    bp.frequency.setValueAtTime(5000, 0); bp.frequency.exponentialRampToValueAtTime(250, 0.7);
    const g = ctx.createGain(); env(g, 0, [[0, 0], [0.12, 1], [0.7, 0]]); n.connect(bp).connect(g).connect(out); n.start();
  }],
  Impact: [1.5, (ctx, out) => {
    const o = osc(ctx, 'sine', 95); o.frequency.exponentialRampToValueAtTime(32, 1.2);
    const g = ctx.createGain(); g.gain.setValueAtTime(1, 0); g.gain.exponentialRampToValueAtTime(0.001, 1.5);
    o.connect(g).connect(out); o.start();
    const n = noise(ctx, 0.3); const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1800;
    const g2 = ctx.createGain(); g2.gain.setValueAtTime(0.8, 0); g2.gain.exponentialRampToValueAtTime(0.001, 0.25);
    n.connect(lp).connect(g2).connect(out); n.start();
  }],
  'Bass Drop': [2.2, (ctx, out) => {
    const o = osc(ctx, 'sine', 160); o.frequency.exponentialRampToValueAtTime(30, 1.8);
    const sh = ctx.createWaveShaper(); const c = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = (i / 1023) * 2 - 1; c[i] = Math.tanh(x * 3); }
    sh.curve = c;
    const g = ctx.createGain(); env(g, 0, [[0, 0.9], [1.6, 0.7], [2.2, 0]]);
    o.connect(sh).connect(g).connect(out); o.start();
  }],
  Riser: [3.0, (ctx, out) => {
    const o = osc(ctx, 'sawtooth', 110); o.frequency.exponentialRampToValueAtTime(1600, 2.95);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(400, 0); lp.frequency.exponentialRampToValueAtTime(9000, 2.95);
    const g = ctx.createGain(); env(g, 0, [[0, 0], [2.9, 0.35], [3, 0]]);
    o.connect(lp).connect(g).connect(out); o.start();
    const n = noise(ctx, 3); const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.setValueAtTime(800, 0); hp.frequency.exponentialRampToValueAtTime(8000, 3);
    const g2 = ctx.createGain(); env(g2, 0, [[0, 0], [2.9, 0.4], [3, 0]]); n.connect(hp).connect(g2).connect(out); n.start();
  }],
  Pop: [0.2, (ctx, out) => {
    const o = osc(ctx, 'sine', 280); o.frequency.exponentialRampToValueAtTime(1100, 0.06);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.9, 0); g.gain.exponentialRampToValueAtTime(0.001, 0.18); o.connect(g).connect(out); o.start();
  }],
  Click: [0.08, (ctx, out) => {
    const n = noise(ctx, 0.08); const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2500;
    const g = ctx.createGain(); g.gain.setValueAtTime(1, 0); g.gain.exponentialRampToValueAtTime(0.001, 0.03); n.connect(hp).connect(g).connect(out); n.start();
  }],
  Beep: [0.35, (ctx, out) => { const o = osc(ctx, 'sine', 1000); const g = ctx.createGain(); env(g, 0, [[0, 0], [0.01, 0.5], [0.3, 0.5], [0.35, 0]]); o.connect(g).connect(out); o.start(); }],
  Ding: [2.2, (ctx, out) => {
    [[880, 0.5], [1760, 0.25], [2640, 0.12], [3520, 0.06]].forEach(([f, a], i) => {
      const o = osc(ctx, 'sine', f); const g = ctx.createGain(); g.gain.setValueAtTime(a, 0); g.gain.exponentialRampToValueAtTime(0.0005, 2.2 - i * 0.3);
      o.connect(g).connect(out); o.start();
    });
  }],
  Glitch: [0.7, (ctx, out) => {
    const g = ctx.createGain(); g.gain.value = 0.25; g.connect(out);
    for (let t = 0; t < 0.65; t += 0.045) {
      if (Math.random() < 0.3) continue;
      const o = osc(ctx, Math.random() < 0.5 ? 'square' : 'sawtooth', 80 + Math.random() * 2400);
      const gg = ctx.createGain(); env(gg, t, [[0, 0.8], [0.035, 0.8], [0.04, 0]]); o.connect(gg).connect(g); o.start(t); o.stop(t + 0.045);
    }
  }],
  'Camera Shutter': [0.4, (ctx, out) => {
    [0, 0.13].forEach((t) => {
      const n = noise(ctx, 0.08); const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 3000; bp.Q.value = 0.8;
      const g = ctx.createGain(); g.gain.setValueAtTime(1, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.06); n.connect(bp).connect(g).connect(out); n.start(t);
    });
  }],
  Snap: [0.25, (ctx, out) => {
    const n = noise(ctx, 0.25); const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2200; bp.Q.value = 1.5;
    const g = ctx.createGain(); g.gain.setValueAtTime(1.2, 0); g.gain.exponentialRampToValueAtTime(0.001, 0.12); n.connect(bp).connect(g).connect(out); n.start();
  }],
  Laser: [0.5, (ctx, out) => {
    const o = osc(ctx, 'square', 2200); o.frequency.exponentialRampToValueAtTime(160, 0.45);
    const g = ctx.createGain(); env(g, 0, [[0, 0.25], [0.45, 0.2], [0.5, 0]]); o.connect(g).connect(out); o.start();
  }],
  Heartbeat: [1.3, (ctx, out) => {
    [0, 0.28].forEach((t, i) => {
      const o = osc(ctx, 'sine', 70); o.frequency.setValueAtTime(70, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.2);
      const g = ctx.createGain(); g.gain.setValueAtTime(0, 0); g.gain.setValueAtTime(i ? 0.7 : 1, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
      o.connect(g).connect(out); o.start(t); o.stop(t + 0.3);
    });
  }],
  Notification: [0.7, (ctx, out) => {
    [[880, 0], [1320, 0.15]].forEach(([f, t]) => {
      const o = osc(ctx, 'triangle', f); const g = ctx.createGain(); g.gain.setValueAtTime(0, 0); g.gain.setValueAtTime(0.45, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
      o.connect(g).connect(out); o.start(t);
    });
  }],
  Typing: [1.6, (ctx, out) => {
    for (let t = 0.02; t < 1.5; t += 0.07 + Math.random() * 0.09) {
      const n = noise(ctx, 0.05); const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1800 + Math.random() * 2500;
      const g = ctx.createGain(); g.gain.setValueAtTime(0, 0); g.gain.setValueAtTime(0.7, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.03);
      n.connect(bp).connect(g).connect(out); n.start(t);
    }
  }],
};

function toWav(buf) {
  const ch = buf.numberOfChannels; const len = buf.length;
  const dv = new DataView(new ArrayBuffer(44 + len * ch * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + len * ch * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, ch, true); dv.setUint32(24, buf.sampleRate, true);
  dv.setUint32(28, buf.sampleRate * ch * 2, true); dv.setUint16(32, ch * 2, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, len * ch * 2, true);
  const data = []; for (let c = 0; c < ch; c++) data.push(buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) { const v = Math.max(-1, Math.min(1, data[c][i])); dv.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2; }
  return new Uint8Array(dv.buffer);
}

let cache = null;
export async function ensureSfx() {
  if (cache) return cache;
  let list = await window.api.listSfx();
  const have = new Set(list.map((p) => p.split(/[\\/]/).pop().replace(/\.wav$/i, '')));
  for (const [name, [dur, build]] of Object.entries(SFX)) {
    if (have.has(name)) continue;
    const ctx = new OfflineAudioContext(2, Math.ceil(SR * dur), SR);
    const master = ctx.createGain(); master.gain.value = 0.9; master.connect(ctx.destination);
    build(ctx, master);
    const buf = await ctx.startRendering();
    await window.api.saveSfx(name, toWav(buf));
  }
  list = await window.api.listSfx();
  cache = list.sort();
  return cache;
}
