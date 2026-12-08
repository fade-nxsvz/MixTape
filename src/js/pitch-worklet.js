// Pitch shifter for the preview (AudioWorklet): two read taps sweep through a short delay line and
// cross-fade, so the pitch changes by `ratio` while the speed stays the same.
class MixTapePitch extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'ratio', defaultValue: 1, minValue: 0.25, maxValue: 4 }]; }
  constructor() { super(); this.N = 16384; this.buf = [new Float32Array(this.N), new Float32Array(this.N)]; this.w = 0; this.ph = 0; this.W = Math.round(0.06 * sampleRate); }
  process(inputs, outputs, params) {
    const inp = inputs[0]; const out = outputs[0];
    if (!inp || !inp.length) return true;
    const r = params.ratio[0]; const N = this.N; const W = this.W;
    const n = inp[0].length; let ph = this.ph; let w = this.w;
    for (let i = 0; i < n; i++) {
      for (let ch = 0; ch < out.length; ch++) this.buf[ch & 1][w] = (inp[ch] || inp[0])[i];
      if (Math.abs(r - 1) < 1e-4) { for (let ch = 0; ch < out.length; ch++) out[ch][i] = (inp[ch] || inp[0])[i]; }
      else {
        const p2 = (ph + 0.5) % 1;
        const g1 = Math.sin(Math.PI * ph) ** 2; const g2 = Math.sin(Math.PI * p2) ** 2;
        let pos1 = w - (ph * W + 1); while (pos1 < 0) pos1 += N;
        let pos2 = w - (p2 * W + 1); while (pos2 < 0) pos2 += N;
        const a1 = Math.floor(pos1); const f1 = pos1 - a1; const a2 = Math.floor(pos2); const f2 = pos2 - a2;
        for (let ch = 0; ch < out.length; ch++) {
          const b = this.buf[ch & 1];
          const y1 = b[a1] + (b[(a1 + 1) % N] - b[a1]) * f1; const y2 = b[a2] + (b[(a2 + 1) % N] - b[a2]) * f2;
          out[ch][i] = y1 * g1 + y2 * g2;
        }
        ph += (1 - r) / W; ph -= Math.floor(ph);
      }
      w = (w + 1) % N;
    }
    this.ph = ph; this.w = w;
    return true;
  }
}
registerProcessor('mixtape-pitch', MixTapePitch);
