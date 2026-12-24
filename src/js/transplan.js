// Where an applied transition goes on the timeline. No imports, so it can be checked with node.
// timing 'insert': it takes its own time and later clips move. 'cover': it sits on top. over: the moment in it when
// the next layer takes over, which lands on the cut (default: its end, so it ends on the cut).
export function planTiming({ kind, timing, dur, anchor, over = dur }) {
  const point = kind === 'outro' ? anchor.start + anchor.duration : anchor.start;
  if (timing === 'cover' && point - over >= -1e-6) return { start: Math.max(0, point - over), shiftFrom: null, fellBack: false };
  return { start: point, shiftFrom: point, fellBack: timing === 'cover' };
}

// From how much of the picture each side fills over time ([{ t, a, b }], 0..1), the moment B takes over for good.
// hasA: the transition draws A itself; without it, what B leaves open still shows A.
export function takeOver(samples, dur, hasA = true) {
  let last = -1;
  samples.forEach((s, i) => { if (hasA ? s.a > s.b + 0.02 : s.b < 0.5) last = i; });
  if (last < 0 || last >= samples.length - 1) return dur;
  return (samples[last].t + samples[last + 1].t) / 2;
}
