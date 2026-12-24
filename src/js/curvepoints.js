// Curves made of points: { e: 'points', pts: [{ x, y, ix, iy, ox, oy, c }] }, in the 0..1 box of a stretch.
// x, y: the point. ix, iy / ox, oy: its handles before and after it, measured from the point. c: a corner, whose two
// handles move on their own. Two points at the same x are a jump. pointsValue (keyframes.js) plays them.
import { easeValue, bezierT, pointsValue, BEZIER_OF, CURVE_DEFAULTS, stutterCount } from './keyframes.js';
import { clamp } from './util.js';

const r4 = (v) => +(+v).toFixed(4) + 0; // + 0: no -0 in saved projects
export const point = (x, y, ix = 0, iy = 0, ox = 0, oy = 0, c = false) => ({ x: r4(x), y: r4(y), ix: r4(ix), iy: r4(iy), ox: r4(ox), oy: r4(oy), ...(c ? { c: true } : {}) });

// Where a preset has a sharp turn or a jump. Between these it is smooth.
function breaks(a, span) {
  const p = { ...(CURVE_DEFAULTS[a.e] || {}), ...(a.p || {}) }; const out = [0, 1];
  const every = (w, extra = []) => { for (let k = 1; k * w < 1; k++) { out.push(k * w); } for (let k = 0; k * w < 1; k++) for (const x of extra) out.push((k + x) * w); };
  const bounce = (w, h) => { const T = w / (1 + Math.sqrt(h)); let s = T; for (let k = 1, d = h; k < 200 && s < 1 && d > 1e-3; k++, d *= h) { out.push(s); s += 2 * Math.sqrt(d) * T; } if (s < 1) out.push(s); };
  if (a.e === 'bounce') { if (a.p) bounce(p.w, clamp(p.h, 0, 1)); else out.push(1 / 2.75, 2 / 2.75, 2.5 / 2.75); }
  else if (a.e === 'stutter') bounce(2 / (1 + 2 * stutterCount(a, span)), 1);
  else if (a.e === 'steps') { const w = clamp(a.p && a.p.n && !a.p.w ? 1 / a.p.n : p.w, 0.01, 1); every(w, p.sm > 0 && p.sm < 1 ? [p.sm] : []); }
  else if (a.e === 'elasticSteps') every(clamp(p.w, 0.01, 1), [0.5]);
  else if (a.e === 'cyclic') every(Math.max(0.01, p.w), [p.s]);
  else if (a.e === 'elastic' && a.p) out.push(p.w / 4, 1 - Math.min(0.25, p.w * 0.5));
  else if (a.e === 'expoInOut' || a.e === 'easeInOut') out.push(0.5);
  return [...new Set(out.map((x) => +x.toFixed(6)))].filter((x) => x >= 0 && x <= 1).sort((x, y) => x - y);
}

// Any curve as points with the same shape (within about 1 % of the height).
export function toPoints(a, span = 1) {
  if (a.e === 'points' && a.pts) return a.pts.map((q) => ({ ...q }));
  if (a.e === 'hold') return [point(0, 0, 0, 0, 0, 0, true), point(1, 0, 0, 0, 0, 0, true)];
  const bz = a.e === 'bezier' ? a.b || BEZIER_OF.linear : a.e === 'linear' || !a.e ? BEZIER_OF.linear : null;
  if (bz) return [point(0, 0, 0, 0, bz[0], bz[1]), point(1, 1, bz[2] - 1, bz[3] - 1)];
  // Random's wiggles need no exact match, and fewer points are easier to edit
  return fitPoints((u) => easeValue(a, u, span), breaks(a, span), a.e === 'random' ? 0.03 : 0.008);
}
// Points that follow f (0..1 to a value) within tol. bs: 0, 1 and wherever f turns sharply or jumps between them.
export function fitPoints(f, bs = [0, 1], tol = 0.008) {
  const E = 1e-6; const H = 1e-5;
  const pieces = []; // [x0, y0, slope0, x1, y1, slope1]
  const fit = (x0, x1, depth) => {
    // just inside the piece, so a jump or a corner at its end is not smeared into it
    const A = x0 + E; const B = x1 - E; const y0 = f(A); const y1 = f(B); const w = x1 - x0;
    const m0 = (f(A + H) - y0) / H; const m1 = (y1 - f(B - H)) / H;
    const herm = (s) => { const t = 1 - s; return t * t * t * y0 + 3 * t * t * s * (y0 + (m0 * w) / 3) + 3 * t * s * s * (y1 - (m1 * w) / 3) + s * s * s * y1; };
    let err = 0; let top = null; let prev = y0; let dir = 0;
    for (let i = 1; i <= 24; i++) {
      const s = i / 24; const v = f(A + s * (B - A)); if (i < 24) err = Math.max(err, Math.abs(v - herm(s)));
      const d = Math.sign(+(v - prev).toFixed(7)); if (dir && d && d !== dir && top === null) top = (i - 1) / 24; if (d) dir = d; prev = v;
    }
    if (err <= tol || depth <= 0 || w < 0.004) { pieces.push([x0, y0, m0, x1, y1, m1]); return; }
    let mid = x0 + (top && top > 0.1 && top < 0.9 ? top : 0.5) * w;
    if (top) { // settle on the exact peak or dip
      const sg = Math.sign(f(mid) - y0) || 1; let lo = mid - w / 24; let hi = mid + w / 24;
      for (let i = 0; i < 30; i++) { const l = lo + (hi - lo) / 3; const r = hi - (hi - lo) / 3; if (sg * f(l) < sg * f(r)) lo = l; else hi = r; }
      mid = (lo + hi) / 2;
    }
    fit(x0, mid, depth - 1); fit(mid, x1, depth - 1);
  };
  for (let i = 0; i < bs.length - 1; i++) if (bs[i + 1] - bs[i] > 1e-4) fit(bs[i], bs[i + 1], 40);
  const pts = [];
  pieces.forEach(([x0, y0, m0, x1, y1, m1], i) => {
    const w = x1 - x0; const out = [w / 3, (m0 * w) / 3];
    const last = pts[pts.length - 1];
    if (last && Math.abs(last.y - y0) < 2e-3) {
      last.ox = r4(out[0]); last.oy = r4(out[1]);
      if (Math.abs(pieces[i - 1][5] - m0) > 0.05 * (1 + Math.abs(m0))) last.c = true;
    } else { if (last) last.c = true; pts.push(point(x0, y0, 0, 0, out[0], out[1], !!last)); }
    pts.push(point(x1, y1, -w / 3, (-m1 * w) / 3));
  });
  pts[0].x = 0; pts[pts.length - 1].x = 1;
  // the curve may stop short of where the preset lands on the keyframe itself (Cyclic, Steps): that jump is kept
  return pts;
}

// Adds a point on the curve at u without changing its shape. Returns its place in the list.
export function splitAt(pts, u) {
  u = clamp(u, 0.001, 0.999);
  const near = pts.findIndex((q) => Math.abs(q.x - u) < 1e-3); if (near >= 0) return near;
  const i = pts.findIndex((q, n) => n < pts.length - 1 && u > q.x && u < pts[n + 1].x);
  const a = pts[i]; const b = pts[i + 1]; const w = b.x - a.x;
  const P = [[a.x, a.y], [a.x + clamp(a.ox, 0, w), a.y + a.oy], [b.x + clamp(b.ix, -w, 0), b.y + b.iy], [b.x, b.y]];
  const s = bezierT((P[1][0] - a.x) / w, (P[2][0] - a.x) / w, (u - a.x) / w);
  const mid = (p, q) => [p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s];
  const ab = mid(P[0], P[1]); const bc = mid(P[1], P[2]); const cd = mid(P[2], P[3]); const abc = mid(ab, bc); const bcd = mid(bc, cd); const m = mid(abc, bcd);
  a.ox = r4(ab[0] - a.x); a.oy = r4(ab[1] - a.y); b.ix = r4(cd[0] - b.x); b.iy = r4(cd[1] - b.y);
  pts.splice(i + 1, 0, point(m[0], m[1], abc[0] - m[0], abc[1] - m[1], bcd[0] - m[0], bcd[1] - m[1]));
  return i + 1;
}
export function removePoint(pts, i) {
  if (i <= 0 || i >= pts.length - 1) return false; // the ends belong to the keyframes
  pts.splice(i, 1); return true;
}
// The ends stay at the keyframes' times; other points stay between their neighbours.
export function movePoint(pts, i, x, y) {
  const q = pts[i]; const last = pts.length - 1;
  q.x = r4(i === 0 ? 0 : i === last ? 1 : clamp(x, pts[i - 1].x, pts[i + 1].x)); q.y = r4(y);
}
// side: 'i' before the point, 'o' after it. A smooth point turns its other handle along, keeping that one's length.
export function moveHandle(q, side, dx, dy, alone = false) {
  const other = side === 'i' ? 'o' : 'i';
  dx = side === 'i' ? Math.min(0, dx) : Math.max(0, dx);
  q[`${side}x`] = r4(dx); q[`${side}y`] = r4(dy);
  if (alone) q.c = true;
  if (q.c) return;
  const len = Math.hypot(q[`${other}x`], q[`${other}y`]); const now = Math.hypot(dx, dy);
  if (now > 1e-6) { q[`${other}x`] = r4((-dx / now) * len); q[`${other}y`] = r4((-dy / now) * len); }
}
// kind: 'smooth' (one line through the point), 'corner' (handles free), 'line' (no handles: straight to its neighbours)
export function setPointKind(pts, i, kind) {
  const q = pts[i]; const a = pts[i - 1]; const b = pts[i + 1];
  if (kind === 'line') { Object.assign(q, { ix: 0, iy: 0, ox: 0, oy: 0, c: true }); return; }
  if (kind === 'corner') { q.c = true; }
  if (kind === 'smooth') delete q.c;
  const none = (s) => Math.hypot(q[`${s}x`], q[`${s}y`]) < 1e-4;
  const l = a ? (q.x - a.x) / 3 : 0; const r = b ? (b.x - q.x) / 3 : 0;
  // handles that lie along the line between the neighbours, flat at a peak or a dip
  const flat = a && b && (q.y - a.y) * (b.y - q.y) <= 0;
  const m = flat ? 0 : ((b || q).y - (a || q).y) / Math.max(1e-3, (b || q).x - (a || q).x);
  if (kind === 'smooth' || none('i')) { q.ix = r4(-l); q.iy = r4(-m * l); }
  if (kind === 'smooth' || none('o')) { q.ox = r4(r); q.oy = r4(m * r); }
}
// The curve turned round: ease in becomes ease out
export const reversePoints = (pts) => pts.slice().reverse().map((q) => point(1 - q.x, 1 - q.y, -q.ox, -q.oy, -q.ix, -q.iy, q.c));
// Upside down about the straight line's middle: rises become dips
export const flipPoints = (pts) => pts.map((q) => point(q.x, 1 - q.y, q.ix, -q.iy, q.ox, -q.oy, q.c));

// Lowest and highest value of a curve
export function curveRange(a, span = 1) {
  if (['linear', 'hold', 'easeIn', 'easeOut', 'easeInOut', 'sineInOut', 'expoIn', 'expoOut', 'expoInOut', 'bounce', 'stutter', 'steps', 'cyclic', undefined].includes(a.e)) return [0, 1];
  let lo = 0; let hi = 1;
  if (a.e === 'points' && a.pts) for (const q of a.pts) { lo = Math.min(lo, q.y); hi = Math.max(hi, q.y); }
  for (let i = 0; i <= 48; i++) { const v = a.e === 'points' && a.pts ? pointsValue(a.pts, i / 48) : easeValue(a, i / 48, span); lo = Math.min(lo, v); hi = Math.max(hi, v); }
  return [lo, hi];
}
