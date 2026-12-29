// Where an applied transition goes on the timeline. No imports, so it can be checked with node.
// timing 'insert': it takes its own time and later clips move. 'cover': it sits on top. over: the moment in it when
// the next layer takes over, which lands on the cut (default: its end, so it ends on the cut).
export function planTiming({ kind, timing, dur, anchor, over = dur }) {
  const point = kind === 'outro' ? anchor.start + anchor.duration : anchor.start;
  if (timing === 'cover' && point - over >= -1e-6) return { start: Math.max(0, point - over), shiftFrom: null, fellBack: false };
  return { start: point, shiftFrom: point, fellBack: timing === 'cover' };
}

// Where the clips of an applied transition meet: { a: the end of A, b: the start of B } (an Intro has no a, an Outro no b).
// null when it isn't known which clips it belongs to; gone when one of them is no longer on this timeline.
const NEAR = 0.06;
function cutOf(g, clips) {
  const T = g.trans; const slot = (from) => { for (const t of g.tracks || []) for (const c of t.clips) if (c.live && c.slot && c.slot.from === from) return c.live.of; return undefined; };
  const ids = { a: T.kind === 'intro' ? null : T.a || slot('A'), b: T.kind === 'outro' ? null : T.b || slot('B') };
  if (ids.a === undefined || ids.b === undefined) return null;
  const a = clips.find((c) => c.id === ids.a); const b = clips.find((c) => c.id === ids.b);
  return { a: a ? a.start + a.duration : null, b: b ? b.start : null, gone: (ids.a && !a) || (ids.b && !b) };
}
function onCut(g, { a, b }) {
  const s = g.start; const e = s + g.duration; const p = b ?? a;
  if (a !== null && b !== null && Math.abs(b - a) >= NEAR) return Math.abs(a - s) < NEAR && Math.abs(b - e) < NEAR; // Insert: between them
  return p > s - NEAR && p < e + NEAR;
}
const apart = (e, on) => e.a !== null && e.b !== null && Math.abs((e.b - e.a) - (on[2] - on[1])) >= NEAR;

// Keep a transition on its cut. trans.on remembers where it and the cut stood ([start, a, b]): when only the cut has moved,
// the transition moves with it. Moved by hand, it keeps its new place. Returns true when it was moved.
export function followCut(g, clips) {
  const e = cutOf(g, clips); const on = g.trans.on; if (!e || e.gone) return false;
  // made longer or shorter, an inserted one pushes its next clip along: it still sits exactly between its clips
  const sits = e.b !== null && Math.abs(e.b - g.start - g.duration) < 1e-3 && (e.a === null || Math.abs(e.a - g.start) < 1e-3);
  if (on && !sits && Math.abs(g.start - on[0]) < 1e-6) {
    if (apart(e, on)) { if (onCut(g, e)) g.trans.on = [g.start, e.a, e.b]; return false; }
    const d = e.b !== null ? e.b - on[2] : e.a - on[1];
    if (Math.abs(d) < 1e-6 || g.start + d < -1e-6) return false; // no room before the cut: it stays
    g.start = Math.max(0, g.start + d);
    g.trans.on = [g.start, e.a === null ? null : on[1] + d, e.b === null ? null : on[2] + d]; // not e: small gaps would add up unseen
    return true;
  } else if (!onCut(g, e)) { delete g.trans.on; return false; }
  g.trans.on = [g.start, e.a, e.b];
  return false;
}
// The clips of a transition no longer meet, or one is gone.
export function offCut(g, clips) {
  const e = g.trans.on && cutOf(g, clips); return !!e && (!!e.gone || apart(e, g.trans.on));
}

// From how much of the picture each side fills over time ([{ t, a, b }], 0..1), the moment B takes over for good.
// hasA: the transition draws A itself; without it, what B leaves open still shows A.
export function takeOver(samples, dur, hasA = true) {
  let last = -1;
  samples.forEach((s, i) => { if (hasA ? s.a > s.b + 0.02 : s.b < 0.5) last = i; });
  if (last < 0 || last >= samples.length - 1) return dur;
  return (samples[last].t + samples[last + 1].t) / 2;
}
