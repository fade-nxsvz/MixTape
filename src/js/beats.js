// Beats of a song and which beats start a bar. Two detectors:
//   AI: Beat This! (a small transformer, downloaded on request, run by beatmodel.js in the main process).
//       Here: its log-mel input features and the peak picking of its output ("minimal" postprocessing).
//   Built-in: signal analysis, no download.
//     1. onsets: how much the (log) spectrum rises from one 12 ms frame to the next ("spectral flux"),
//        with high frequencies (hi-hats, which often play twice per beat) counted at a quarter
//     2. tempo: the repeat period of those onsets (autocorrelation, leaning toward 70-150 BPM)
//     3. beats: the chain of onsets that best fits that period (dynamic programming, after Ellis 2007)
//     4. bars: every 4th (or 3rd) beat, starting on the beat where bass hits and harmony changes are strongest
// Plus editing: add / remove / tap beats, set the bar start, halve or double the tempo, fill a steady grid.
// Beat data (stored on the media item): { times: [s], down: [bool], bpm, perBar, source }. Times are seconds of
// the source file, so they stay right when a clip is trimmed, split or sped up. v0.5 data had { first } instead of down.
// No imports, so it all runs under Node for testing.

export const SR = 11025;
const N = 512;
const HOP = 128;
const FPS = SR / HOP; // onset frames per second (about 86)
const NB = 16; // coarse spectrum bands for harmony changes

// Decode any file the browser can play to mono samples at sr (both channels averaged).
export async function decodeMono(url, sr = SR) {
  const res = await fetch(url);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > 600 * 1024 * 1024) { if (res.body) res.body.cancel().catch(() => {}); throw new Error('This file is too large to analyse.'); }
  const buf = await res.arrayBuffer();
  const audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(buf);
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(audio.duration * sr)), sr);
  const src = off.createBufferSource();
  src.buffer = audio; src.connect(off.destination); src.start();
  return (await off.startRendering()).getChannelData(0);
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len; const wr = Math.cos(ang); const wi = Math.sin(ang); const h = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1; let ci = 0;
      for (let k = 0; k < h; k++) {
        const a = i + k; const b = a + h;
        const xr = re[b] * cr - im[b] * ci; const xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

const yieldUI = () => new Promise((r) => setTimeout(r, 0));
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
function zscore(a) {
  const m = mean(a); const sd = Math.sqrt(mean(a.map((v) => (v - m) ** 2))) || 1;
  return a.map((v) => (v - m) / sd);
}

// samples: mono Float32Array at SR. Returns beat data { times, down, bpm, perBar, source }.
export async function analyzeBeats(x, onProgress) {
  const nF = x.length >= N ? Math.floor((x.length - N) / HOP) + 1 : 0;
  const none = { times: [], down: [], bpm: 0, perBar: 4, source: 'builtin' };
  if (nF < FPS * 2) return none;
  const B = N / 2;
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const edges = [];
  for (let k = 0; k <= NB; k++) edges.push(Math.round(Math.exp(Math.log(2) + ((Math.log(B) - Math.log(2)) * k) / NB)));
  const flux = new Float32Array(nF); const low = new Float32Array(nF); const rms = new Float32Array(nF); const bands = new Float32Array(nF * NB);
  let prev = new Float32Array(B); let cur = new Float32Array(B);
  const re = new Float64Array(N); const im = new Float64Array(N);

  // 1. onset strength per frame
  for (let f = 0; f < nF; f++) {
    const o = f * HOP; let e = 0;
    for (let i = 0; i < N; i++) { const v = x[o + i]; e += v * v; re[i] = v * win[i]; im[i] = 0; }
    rms[f] = Math.sqrt(e / N);
    fft(re, im);
    let fl = 0; let lf = 0;
    for (let b = 1; b < B; b++) {
      const lm = Math.log1p(100 * Math.hypot(re[b], im[b]));
      cur[b] = lm;
      const d = lm - prev[b];
      if (d > 0) { fl += b <= 93 ? d : d * 0.25; if (b <= 7) lf += d; } // up to ~2 kHz counts fully; bins up to ~150 Hz: kick and bass
    }
    flux[f] = f ? fl : 0; low[f] = f ? lf : 0;
    for (let k = 0; k < NB; k++) {
      let s = 0;
      for (let b = edges[k]; b < edges[k + 1]; b++) s += cur[b];
      bands[f * NB + k] = s / Math.max(1, edges[k + 1] - edges[k]);
    }
    [prev, cur] = [cur, prev];
    if ((f & 2047) === 2047) { onProgress && onProgress((f / nF) * 0.8); await yieldUI(); }
  }
  // remove the slow-moving level so only rises count, then scale to unit spread
  const half = Math.round(FPS * 0.2);
  const cum = new Float64Array(nF + 1);
  for (let f = 0; f < nF; f++) cum[f + 1] = cum[f] + flux[f];
  const onset = new Float32Array(nF);
  for (let f = 0; f < nF; f++) {
    const a = Math.max(0, f - half); const b = Math.min(nF, f + half + 1);
    onset[f] = Math.max(0, flux[f] - (cum[b] - cum[a]) / (b - a));
  }
  let ss = 0;
  for (let f = 0; f < nF; f++) ss += onset[f] * onset[f];
  const sd = Math.sqrt(ss / nF);
  if (sd < 1e-6) return none; // silence or a steady tone
  for (let f = 0; f < nF; f++) onset[f] /= sd;

  // 2. tempo: autocorrelation of the onsets, plus its value at twice the lag, weighted toward 120 BPM
  const minLag = Math.floor((FPS * 60) / 210); const maxLag = Math.ceil((FPS * 60) / 55);
  const ac = new Float64Array(2 * maxLag + 3);
  for (let lag = minLag - 1; lag < ac.length; lag++) {
    let s = 0;
    for (let t = 0; t + lag < nF; t++) s += onset[t] * onset[t + lag];
    ac[lag] = s / Math.max(1, nF - lag);
  }
  const score = (lag) => (ac[lag] + 0.5 * ac[2 * lag]) * Math.exp(-0.5 * (Math.log2((60 * FPS) / lag / 110) / 0.8) ** 2);
  let L = minLag;
  for (let lag = minLag; lag <= maxLag; lag++) if (score(lag) > score(L)) L = lag;
  let period = L;
  { const a = score(L - 1); const b = score(L); const c = score(L + 1); const den = a - 2 * b + c; if (den < 0) period = L + (0.5 * (a - c)) / den; }
  onProgress && onProgress(0.85);
  await yieldUI();

  // 3. beat tracking: best chain of onsets spaced about one period apart
  const sig = Math.max(1, period / 16); const R = Math.ceil(sig * 3);
  const local = new Float64Array(nF);
  for (let t = 0; t < nF; t++) {
    let s = 0;
    for (let k = -R; k <= R; k++) { const u = t + k; if (u >= 0 && u < nF) s += onset[u] * Math.exp(-0.5 * (k / sig) ** 2); }
    local[t] = s;
  }
  const dMin = Math.max(1, Math.round(period / 2)); const dMax = Math.round(period * 2);
  const pen = new Float64Array(dMax + 1);
  for (let d = dMin; d <= dMax; d++) pen[d] = -100 * Math.log(d / period) ** 2;
  const cs = new Float64Array(nF); const back = new Int32Array(nF).fill(-1);
  for (let t = 0; t < nF; t++) {
    let best = -Infinity; let bi = -1;
    for (let d = dMin; d <= dMax && t - d >= 0; d++) { const v = cs[t - d] + pen[d]; if (v > best) { best = v; bi = t - d; } }
    cs[t] = local[t] + (best > 0 ? best : 0);
    back[t] = best > 0 ? bi : -1;
  }
  let end = nF - 1;
  for (let t = Math.max(0, nF - Math.round(period)); t < nF; t++) if (cs[t] > cs[end]) end = t;
  let frames = [];
  for (let t = end; t >= 0; t = back[t]) frames.push(t);
  frames.reverse();
  // land each beat on the strongest onset right next to it
  const w = Math.max(1, Math.round(period * 0.08));
  frames = frames.map((f) => { let bf = f; for (let k = -w; k <= w; k++) { const u = f + k; if (u >= 0 && u < nF && onset[u] > onset[bf]) bf = u; } return bf; });
  // drop beats in silence before the music starts and after it ends
  const sorted = Array.from(rms).sort((a, b) => a - b);
  const thr = 0.08 * sorted[Math.floor(sorted.length * 0.95)];
  let f0 = 0; while (f0 < nF && rms[f0] <= thr) f0++;
  let f1 = nF - 1; while (f1 > 0 && rms[f1] <= thr) f1--;
  frames = frames.filter((f, i) => f >= f0 - period * 0.25 && f <= f1 + period * 0.25 && (i === 0 || f > frames[i - 1]));
  // and beats at either end with no real onset under them (a fading tail, a quiet intro)
  const hit = frames.map((f) => onset[f]);
  const med = hit.slice().sort((a, b) => a - b)[Math.floor(hit.length / 2)] || 0;
  let i0 = 0; let i1 = frames.length - 1;
  while (i0 < i1 && hit[i0] < med * 0.3) i0++;
  while (i1 > i0 && hit[i1] < med * 0.3) i1--;
  frames = frames.slice(i0, i1 + 1);
  if (frames.length < 2) return none;

  // 4. accent of each beat: bass onset at the beat plus how much the sound changes across it
  const bandMean = (a, b) => {
    const v = new Float64Array(NB); const cnt = Math.max(1, b - a);
    for (let f = a; f < b; f++) for (let k = 0; k < NB; k++) v[k] += bands[f * NB + k];
    return v.map((s) => s / cnt);
  };
  const accentsOf = (frames) => {
  const n = frames.length; const nov = []; const bass = [];
  for (let i = 0; i < n; i++) {
    const f = frames[i];
    const a = i > 0 ? frames[i - 1] : Math.max(0, f - Math.round(period));
    const b = i < n - 1 ? frames[i + 1] : Math.min(nF, f + Math.round(period));
    const A = bandMean(a, f); const Bv = bandMean(f, b);
    let d = 0;
    for (let k = 0; k < NB; k++) d += (Bv[k] - A[k]) ** 2;
    nov.push(Math.sqrt(d));
    let mx = 0;
    for (let k = -2; k <= 2; k++) { const u = f + k; if (u >= 0 && u < nF && low[u] > mx) mx = low[u]; }
    bass.push(mx);
  }
  const zn = zscore(nov); const zb = zscore(bass);
  return zn.map((v, i) => Math.round((v + zb[i]) * 100) / 100);
  };
  const accent = accentsOf(frames);
  // a frame's flux peaks when a hit is about one hop past the window centre
  const times = frames.map((f) => Math.round((((f + 1) * HOP + N / 2) / SR) * 1000) / 1000);
  // a hit right at the start has no frame before it to rise from, so the grid can begin one beat late:
  // carry the grid back to the first sound (or 0 s), one beat at a time
  const pS = period / FPS; const tSound = (f0 * HOP) / SR;
  while (times[0] - pS > -0.03 && times[0] - pS >= tSound - pS * 0.25) {
    times.unshift(Math.max(0, Math.round((times[0] - pS) * 1000) / 1000));
    accent.unshift(0);
  }
  onProgress && onProgress(1);
  const first = barPhase(accent, 4).k;
  const frameAt = (t) => clamp01(Math.round((t * SR - N / 2) / HOP - 1), nF - 1);
  // How hard each of these times is hit, and how accented it is, for checking another detector's beats (not saved)
  const probe = {
    hits: (ts) => ts.map((t) => { const f = frameAt(t); let m = 0; for (let k = -4; k <= 4; k++) m = Math.max(m, onset[f + k] || 0); return m; }),
    accents: (ts) => accentsOf(ts.map(frameAt)),
    sound: (f0 * HOP) / SR,
  };
  return withProbe({ times, down: times.map((_, i) => (((i - first) % 4) + 4) % 4 === 0), bpm: Math.round(((60 * FPS) / period) * 10) / 10, perBar: 4, source: 'builtin' }, probe);
}
const clamp01 = (v, max) => Math.max(0, Math.min(max, v));
const withProbe = (bt, probe) => Object.defineProperty(bt, 'probe', { value: probe }); // not enumerable: never written to a project

// ---------- AI detector (Beat This!) ----------
// Input features, as in beat_this/preprocessing.py: 22050 Hz mono, STFT n_fft 1024, hop 441 (50 frames/s),
// periodic Hann, centred with reflect padding, magnitude / sqrt(1024), 128 Slaney mel bands 30-11000 Hz
// (torchaudio's filterbank, no area normalisation), then log1p(1000 x).
export const MEL = { sr: 22050, nfft: 1024, hop: 441, nmels: 128, fmin: 30, fmax: 11000, fps: 50 };
const LOGSTEP = Math.log(6.4) / 27;
const hzToMel = (f) => (f < 1000 ? f / (200 / 3) : 15 + Math.log(f / 1000) / LOGSTEP);
const melToHz = (m) => (m < 15 ? m * (200 / 3) : 1000 * Math.exp(LOGSTEP * (m - 15)));
let melBank = null;
function melFilters() {
  if (melBank) return melBank;
  const nF = MEL.nfft / 2 + 1; const M = MEL.nmels;
  const freqs = Array.from({ length: nF }, (_, j) => (j * Math.floor(MEL.sr / 2)) / (nF - 1));
  const m0 = hzToMel(MEL.fmin); const m1 = hzToMel(MEL.fmax);
  const fp = Array.from({ length: M + 2 }, (_, i) => melToHz(m0 + ((m1 - m0) * i) / (M + 1)));
  melBank = [];
  for (let m = 0; m < M; m++) {
    const w = []; let lo = -1;
    for (let j = 0; j < nF; j++) {
      const v = Math.max(0, Math.min((freqs[j] - fp[m]) / (fp[m + 1] - fp[m]), (fp[m + 2] - freqs[j]) / (fp[m + 2] - fp[m + 1])));
      if (v > 0) { if (lo < 0) lo = j; w[j - lo] = v; }
    }
    melBank.push({ lo: Math.max(0, lo), w: Float32Array.from(w) });
  }
  return melBank;
}

// x: mono samples at 22050 Hz. Returns { spect: Float32Array(frames * 128), frames }.
export async function melSpect(x, onProgress) {
  const { nfft, hop, nmels } = MEL; const half = nfft / 2; const nB = half + 1;
  const frames = Math.floor(x.length / hop) + 1;
  const spect = new Float32Array(frames * nmels);
  const bank = melFilters();
  const win = new Float64Array(nfft);
  for (let i = 0; i < nfft; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / nfft);
  const re = new Float64Array(nfft); const im = new Float64Array(nfft); const mag = new Float64Array(nB);
  const L = x.length; const norm = 1 / Math.sqrt(nfft);
  const at = (i) => { // reflect padding
    if (L < 2) return x[0] || 0;
    while (i < 0 || i >= L) i = i < 0 ? -i : 2 * (L - 1) - i;
    return x[i];
  };
  for (let f = 0; f < frames; f++) {
    const o = f * hop - half;
    if (o >= 0 && o + nfft <= L) for (let i = 0; i < nfft; i++) { re[i] = x[o + i] * win[i]; im[i] = 0; }
    else for (let i = 0; i < nfft; i++) { re[i] = at(o + i) * win[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k < nB; k++) mag[k] = Math.hypot(re[k], im[k]) * norm;
    for (let m = 0; m < nmels; m++) {
      const { lo, w } = bank[m]; let s = 0;
      for (let k = 0; k < w.length; k++) s += w[k] * mag[lo + k];
      spect[f * nmels + m] = Math.log1p(1000 * s);
    }
    if ((f & 1023) === 1023) { onProgress && onProgress(f / frames); await yieldUI(); }
  }
  return { spect, frames };
}

// "minimal" postprocessing: maxima within +/- 3 frames with logit > 0, adjacent frames merged, 50 frames per second.
function pickPeaks(logits) {
  const n = logits.length; const idx = [];
  for (let i = 0; i < n; i++) {
    const v = logits[i];
    if (!(v > 0)) continue;
    let mx = -Infinity;
    for (let k = -3; k <= 3; k++) { const j = i + k; const u = j < 0 || j >= n ? -Infinity : logits[j]; if (u > mx) mx = u; }
    if (v === mx) idx.push(i);
  }
  const out = [];
  for (let i = 0; i < idx.length;) {
    let j = i; while (j + 1 < idx.length && idx[j + 1] - idx[j] <= 1) j++;
    let s = 0; for (let k = i; k <= j; k++) s += idx[k];
    out.push(s / (j - i + 1)); i = j + 1;
  }
  return out.map((f) => f / MEL.fps);
}
// Beat and downbeat logits -> beat data. Each downbeat lands on its nearest beat.
export function beatsFromLogits(beat, downbeat) {
  const times = pickPeaks(beat).map((t) => Math.round(t * 1000) / 1000);
  const down = times.map(() => false);
  if (times.length) for (const d of pickPeaks(downbeat)) {
    let bi = 0; for (let i = 1; i < times.length; i++) if (Math.abs(times[i] - d) < Math.abs(times[bi] - d)) bi = i;
    down[bi] = true;
  }
  // most common bar length between downbeats (3 or 4), for the Bar length control and for filling
  const counts = { 3: 0, 4: 0 }; let last = -1;
  down.forEach((d, i) => { if (d) { if (last >= 0 && counts[i - last] !== undefined) counts[i - last]++; last = i; } });
  const bt = { times, down, bpm: 0, perBar: counts[3] > counts[4] ? 3 : 4, source: 'model' };
  refreshBpm(bt);
  return bt;
}

// ---------- reading ----------
export const isDownbeat = (bt, i) => {
  if (bt.down) return !!bt.down[i];
  const n = bt.perBar || 4; return (((i - (bt.first || 0)) % n) + n) % n === 0;
};

// Which beat of the bar is really the accented one, over the whole song. sure: how far it stands out (in standard
// errors); below 2 it is a coin toss, and k is the fallback.
export function barPhase(accent, perBar, fallback = 0) {
  const m = mean(accent); const sd = Math.sqrt(mean(accent.map((v) => (v - m) ** 2))) || 1;
  let k = 0; let sure = -Infinity;
  for (let i = 0; i < perBar; i++) {
    const a = accent.filter((_, j) => j % perBar === i); const rest = accent.filter((_, j) => j % perBar !== i);
    if (a.length < 3) continue;
    const z = (mean(a) - mean(rest)) / (sd / Math.sqrt(a.length));
    if (z > sure) { sure = z; k = i; }
  }
  return sure >= 2 ? { k, sure } : { k: fallback, sure };
}
// The AI's beats and the steady finder's, checked against how hard the song really hits. When one is twice as fast,
// it wins only if its extra beats are hit about as hard as the others (a drum and bass kick, not a hi-hat).
export function chooseBeats(ai, steady) {
  const P = steady && steady.probe;
  if (!P || steady.times.length < 4) return ai;
  if (ai.times.length < 4) return steady;
  const r = ai.bpm / steady.bpm; let bt = aiLooksOff(ai, steady) ? steady : ai;
  if (Math.abs(r - 2) < 0.15 || Math.abs(r - 0.5) < 0.04) {
    const [fast, slow] = r > 1 ? [ai, steady] : [steady, ai];
    const near = (t) => slow.times.some((x) => Math.abs(x - t) < 15 / fast.bpm);
    const h = P.hits(fast.times); const med = (a) => a.sort((x, y) => x - y)[a.length >> 1] || 0;
    bt = med(h.filter((_, i) => !near(fast.times[i]))) >= 0.7 * med(h.filter((_, i) => near(fast.times[i]))) ? fast : slow;
    if (bt === ai && !evenGrid(ai)) bt = steady;
  }
  if (bt === ai && evenGrid(ai)) {
    // no beats in the silence before the song
    while (bt.times.length > 4 && bt.times[0] < P.sound - 0.1) { bt.times.shift(); bt.down.shift(); }
    const acc = P.accents(bt.times); const votes = (n) => { const v = new Array(n).fill(0); bt.down.forEach((d, i) => { if (d) v[i % n]++; }); return v.indexOf(Math.max(...v)); };
    const four = barPhase(acc, 4, votes(4)); const three = barPhase(acc, 3, votes(3));
    const n = bt.perBar === 3 && three.sure >= 2 && three.sure > four.sure ? 3 : 4; const k = (n === 3 ? three : four).k;
    bt.perBar = n; bt.down = bt.times.map((_, i) => i % n === k);
  }
  return bt;
}
// Nearly every beat the same length apart
function evenGrid(bt) {
  const d = bt.times.slice(1).map((t, i) => t - bt.times[i]); const b = 60 / bt.bpm;
  return d.filter((x) => Math.abs(x - b) < b * 0.15).length >= d.length * 0.9;
}

// Beats that fall inside a clip, in the clip's local time (seconds from its start).
export function beatMarks(c, bt) {
  if (!bt || !bt.times) return [];
  if (c.remap && c.remap.k && c.remap.k.length) return []; // a remapped clip's own sound is off, so its beats don't apply
  const sp = c.speed || 1; const out = [];
  bt.times.forEach((t, i) => {
    const lt = (t - (c.in || 0)) / sp;
    if (lt >= -1e-6 && lt <= c.duration + 1e-6) out.push({ t: lt, down: isDownbeat(bt, i), i });
  });
  return out;
}
// Source time (seconds of the file) under a timeline time inside the clip, and back.
export const srcTime = (c, localT) => (c.in || 0) + localT * (c.speed || 1);

// ---------- editing (all change bt in place) ----------
export const emptyBeats = () => ({ times: [], down: [], bpm: 0, perBar: 4, source: 'manual' });
function ensureDown(bt) {
  if (!bt.down || bt.down.length !== bt.times.length) bt.down = bt.times.map((_, i) => isDownbeat(bt, i));
  delete bt.first; delete bt.accent;
}
export function refreshBpm(bt) {
  const d = []; for (let i = 1; i < bt.times.length; i++) d.push(bt.times[i] - bt.times[i - 1]);
  d.sort((a, b) => a - b);
  const med = d.length ? d[Math.floor(d.length / 2)] : 0;
  // the beat length most intervals agree with (within 8 %), so a run of off-beats doesn't halve the tempo
  let best = med; let bn = 0;
  for (const x of d) {
    let n = 0; let s = 0;
    for (const y of d) if (Math.abs(y - x) <= x * 0.08) { n++; s += y; }
    if (n > bn) { bn = n; best = s / n; }
  }
  const beat = bn >= d.length * 0.3 ? best : med;
  bt.bpm = beat > 0 ? Math.round((60 / beat) * 10) / 10 : 0;
}

// Does an AI beat grid look wrong next to the steady built-in one? True when its typical beat is about half or
// double the steady one, or when many of its beats sit much closer together than its usual beat (off-beats).
export function aiLooksOff(ai, steady) {
  if (!ai || !steady || ai.times.length < 4 || steady.times.length < 4 || !steady.bpm) return false;
  const d = []; for (let i = 1; i < ai.times.length; i++) d.push(ai.times[i] - ai.times[i - 1]);
  const med = d.slice().sort((a, b) => a - b)[Math.floor(d.length / 2)];
  const sp = 60 / steady.bpm;
  const r = med / sp;
  if (Math.abs(r - 0.5) < 0.08 || Math.abs(r - 2) < 0.25) return true;
  const short = d.filter((x) => x < med * 0.6).length / d.length;
  const shortSteady = d.filter((x) => x < sp * 0.6).length / d.length;
  return short > 0.2 || shortSteady > 0.2;
}
export function nearestBeat(bt, t) {
  let bi = -1; let bd = Infinity;
  bt.times.forEach((x, i) => { const d = Math.abs(x - t); if (d < bd) { bd = d; bi = i; } });
  return { i: bi, d: bd };
}
export function addBeat(bt, t, down = false) {
  ensureDown(bt);
  let i = 0; while (i < bt.times.length && bt.times[i] < t) i++;
  bt.times.splice(i, 0, Math.round(t * 1000) / 1000); bt.down.splice(i, 0, down);
  if (bt.source !== 'manual') bt.edited = true;
  refreshBpm(bt);
  return i;
}
export function removeBeat(bt, i) {
  ensureDown(bt);
  bt.times.splice(i, 1); bt.down.splice(i, 1);
  bt.edited = true;
  refreshBpm(bt);
}
// Paused: a beat within tol is removed, otherwise one is added. Tapping along while playing always adds
// (a tap within tol replaces the beat there). Returns 'added' or 'removed'.
export function toggleBeat(bt, t, tol, tapping = false) {
  const n = nearestBeat(bt, t);
  if (n.i >= 0 && n.d <= tol) {
    const wasDown = bt.down ? bt.down[n.i] : isDownbeat(bt, n.i);
    removeBeat(bt, n.i);
    if (!tapping) return 'removed';
    addBeat(bt, t, wasDown);
    return 'added';
  }
  addBeat(bt, t);
  return 'added';
}
// Beat i starts a bar; every perBar-th beat before and after it does too.
export function setBarStart(bt, i) {
  ensureDown(bt);
  const n = bt.perBar || 4;
  bt.down = bt.times.map((_, j) => (((j - i) % n) + n) % n === 0);
}
const firstDown = (bt) => { ensureDown(bt); const i = bt.down.indexOf(true); return i < 0 ? 0 : i; };
export function shiftBars(bt, by) { setBarStart(bt, firstDown(bt) + by); }
export function setPerBar(bt, n) { const i = firstDown(bt); bt.perBar = n; setBarStart(bt, i); }
// Keep every other beat (the set that holds the bar starts) - for when the detector marked the in-between notes.
export function halfTempo(bt) {
  ensureDown(bt);
  const ds = bt.down.map((d, i) => (d ? i : -1)).filter((i) => i >= 0);
  const even = ds.filter((i) => i % 2 === 0).length; const odd = ds.length - even;
  const keep = odd > even ? 1 : 0;
  bt.times = bt.times.filter((_, i) => i % 2 === keep);
  bt.down = bt.down.filter((_, i) => i % 2 === keep);
  bt.edited = true;
  refreshBpm(bt);
}
// Add a beat halfway between each pair.
export function doubleTempo(bt) {
  ensureDown(bt);
  const t = []; const d = [];
  bt.times.forEach((x, i) => {
    t.push(x); d.push(bt.down[i]);
    if (i + 1 < bt.times.length) { t.push(Math.round(((x + bt.times[i + 1]) / 2) * 1000) / 1000); d.push(false); }
  });
  bt.times = t; bt.down = d; bt.edited = true;
  refreshBpm(bt);
}
// Fit a steady tempo to the beats there are (at least 2, for example tapped along) and fill the whole file with it,
// keeping the bar starts in step. Returns false when there are too few beats.
export function fillGrid(bt, duration) {
  ensureDown(bt);
  const T = bt.times;
  if (T.length < 2) return false;
  const gaps = []; for (let i = 1; i < T.length; i++) gaps.push(T[i] - T[i - 1]);
  const sorted = gaps.slice().sort((a, b) => a - b);
  const p0 = sorted[0] > 0.05 ? sorted[0] : sorted[Math.floor(sorted.length / 2)]; // shortest gap: one beat (gaps may skip beats)
  if (!(p0 > 0.12)) return false;
  // beat numbers for each mark, then a least-squares line t = a + b k
  const k = [0]; for (let i = 1; i < T.length; i++) k.push(k[i - 1] + Math.max(1, Math.round(gaps[i - 1] / p0)));
  const n = T.length; const mk = k.reduce((s, v) => s + v, 0) / n; const mt = T.reduce((s, v) => s + v, 0) / n;
  let sxy = 0; let sxx = 0; for (let i = 0; i < n; i++) { sxy += (k[i] - mk) * (T[i] - mt); sxx += (k[i] - mk) ** 2; }
  const b = sxx > 0 ? sxy / sxx : p0; const a = mt - b * mk;
  if (!(b > 0.12)) return false;
  const di = bt.down.indexOf(true); const kd = di >= 0 ? k[di] : 0; const per = bt.perBar || 4;
  const times = []; const down = [];
  for (let j = Math.ceil(-a / b); a + j * b <= duration + 1e-6; j++) {
    times.push(Math.round((a + j * b) * 1000) / 1000);
    down.push((((j - kd) % per) + per) % per === 0);
  }
  bt.times = times; bt.down = down; bt.edited = true;
  refreshBpm(bt);
  return true;
}
