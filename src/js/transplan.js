// Where an applied transition goes on the timeline. No imports, so it can be checked with node.
// timing 'insert': it takes its own time and later clips move. 'cover': it sits on top and ends at the same point.
export function planTiming({ kind, timing, dur, anchor }) {
  const point = kind === 'outro' ? anchor.start + anchor.duration : anchor.start;
  if (timing === 'cover' && point - dur >= -1e-6) return { start: Math.max(0, point - dur), shiftFrom: null, fellBack: false };
  return { start: point, shiftFrom: point, fellBack: timing === 'cover' };
}
