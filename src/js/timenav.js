// Timeline navigation maths (no DOM): edge jumps, edge auto-scroll speed, the overview strip's window.
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export const EDGE_JUMP = 0.75; // share of the visible width the view jumps when the scrub passes an edge
export const EDGE_REPEAT_MS = 350; // a held scrub past the edge keeps jumping this often

// New scrollLeft after jumping 75% of the view in `dir` (-1 left, 1 right), kept inside the content.
export function edgeJump(scrollLeft, viewW, contentW, dir) {
  return clamp(scrollLeft + dir * EDGE_JUMP * viewW, 0, Math.max(0, contentW - viewW));
}
// Smooth auto-scroll speed (px per 60 Hz frame) for a pointer `overPx` past the edge.
export function edgeSpeed(overPx) { return Math.min(60, 4 + Math.max(0, overPx) * 0.6); }

// The overview strip shows [0, total] seconds; returns the visible window in strip pixels.
export function overviewTotal(projectDur, scrollLeft, viewW, zoom, PAD) {
  return Math.max(1, projectDur, (scrollLeft + viewW - PAD) / zoom);
}
export function overviewMap(projectDur, stripW, scrollLeft, viewW, zoom, PAD) {
  const total = overviewTotal(projectDur, scrollLeft, viewW, zoom, PAD);
  const t0 = Math.max(0, (scrollLeft - PAD) / zoom);
  return { x: (t0 / total) * stripW, w: Math.max(4, ((viewW / zoom) / total) * stripW), total };
}
