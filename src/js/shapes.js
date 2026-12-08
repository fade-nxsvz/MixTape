// Built-in shape library. Every shape is an SVG path in its box (0..w, 0..h), so outline effects
// (Drawing Progress, Stroke Taper, Stroke Color) work the same on all of them.
// Shape fields: type, w, h, radius (corner / bulge), points (count), inner (0..1 ratio: thickness, inner radius, depth).

const f = (n) => Math.round(n * 100) / 100;
const P = (pts, close = true) => `M${pts.map(([x, y]) => `${f(x)} ${f(y)}`).join('L')}${close ? 'Z' : ''}`;
const TAU = Math.PI * 2;

function ellipseD(cx, cy, rx, ry, ccw = false) {
  const s = ccw ? 0 : 1;
  return `M${f(cx - rx)} ${f(cy)}A${f(rx)} ${f(ry)} 0 1 ${s} ${f(cx + rx)} ${f(cy)}A${f(rx)} ${f(ry)} 0 1 ${s} ${f(cx - rx)} ${f(cy)}Z`;
}
// Points around an ellipse (start angle -90°: the top).
function radial(n, w, h, rFn, rot = -Math.PI / 2) {
  const out = [];
  for (let i = 0; i < n; i++) { const a = rot + (i / n) * TAU; const r = rFn(i); out.push([w / 2 + Math.cos(a) * (w / 2) * r, h / 2 + Math.sin(a) * (h / 2) * r]); }
  return out;
}
// Closed polygon with rounded corners (radius in px, clamped to half of each edge).
function roundPoly(pts, r) {
  if (!r || r <= 0) return P(pts);
  const n = pts.length; let d = '';
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n]; const p1 = pts[i]; const p2 = pts[(i + 1) % n];
    const l1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]); const l2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const rr = Math.min(r, l1 / 2, l2 / 2);
    const a = [p1[0] + ((p0[0] - p1[0]) / l1) * rr, p1[1] + ((p0[1] - p1[1]) / l1) * rr];
    const b = [p1[0] + ((p2[0] - p1[0]) / l2) * rr, p1[1] + ((p2[1] - p1[1]) / l2) * rr];
    d += `${i ? 'L' : 'M'}${f(a[0])} ${f(a[1])}Q${f(p1[0])} ${f(p1[1])} ${f(b[0])} ${f(b[1])}`;
  }
  return `${d}Z`;
}
function arcBand(cx, cy, rx, ry, k, a0, a1) {
  // ring segment from angle a0 to a1 (radians, clockwise), inner radius ratio k
  const pt = (r, a) => [cx + Math.cos(a) * rx * r, cy + Math.sin(a) * ry * r];
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const [x0, y0] = pt(1, a0); const [x1, y1] = pt(1, a1); const [x2, y2] = pt(k, a1); const [x3, y3] = pt(k, a0);
  if (k <= 0.001) return `M${f(cx)} ${f(cy)}L${f(x0)} ${f(y0)}A${f(rx)} ${f(ry)} 0 ${large} 1 ${f(x1)} ${f(y1)}Z`;
  return `M${f(x0)} ${f(y0)}A${f(rx)} ${f(ry)} 0 ${large} 1 ${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}A${f(rx * k)} ${f(ry * k)} 0 ${large} 0 ${f(x3)} ${f(y3)}Z`;
}
const arrowPts = (w, h, k) => { const sh = h * (0.5 - Math.max(0.05, k) / 2); const head = Math.min(w * 0.45, h * 0.9); return [[0, sh], [w - head, sh], [w - head, 0], [w, h / 2], [w - head, h], [w - head, h - sh], [0, h - sh]]; };
const rotPts = (pts, w, h, deg) => {
  const a = (deg * Math.PI) / 180; const c = Math.cos(a); const s = Math.sin(a);
  return pts.map(([x, y]) => { const dx = (x - w / 2) / w; const dy = (y - h / 2) / h; return [w / 2 + (dx * c - dy * s) * w, h / 2 + (dx * s + dy * c) * h]; });
};

const G = {
  rect: (w, h) => P([[0, 0], [w, 0], [w, h], [0, h]]),
  roundrect: (w, h, s) => roundPoly([[0, 0], [w, 0], [w, h], [0, h]], s.radius ?? 40),
  squircle: (w, h) => { const n = 4.5; const pts = []; for (let i = 0; i < 96; i++) { const a = (i / 96) * TAU; const c = Math.cos(a); const si = Math.sin(a); pts.push([w / 2 + Math.sign(c) * Math.pow(Math.abs(c), 2 / n) * w / 2, h / 2 + Math.sign(si) * Math.pow(Math.abs(si), 2 / n) * h / 2]); } return P(pts); },
  ellipse: (w, h) => ellipseD(w / 2, h / 2, w / 2, h / 2),
  semicircle: (w, h) => `M0 ${f(h)}A${f(w / 2)} ${f(h)} 0 0 1 ${f(w)} ${f(h)}Z`,
  quarter: (w, h) => `M0 ${f(h)}L0 0A${f(w)} ${f(h)} 0 0 1 ${f(w)} ${f(h)}Z`,
  pie: (w, h, s) => arcBand(w / 2, h / 2, w / 2, h / 2, 0, -Math.PI / 2, -Math.PI / 2 + TAU * Math.min(0.999, s.inner ?? 0.75)),
  ring: (w, h, s) => `${ellipseD(w / 2, h / 2, w / 2, h / 2)}${ellipseD(w / 2, h / 2, (w / 2) * (s.inner ?? 0.6), (h / 2) * (s.inner ?? 0.6), true)}`,
  arc: (w, h, s) => arcBand(w / 2, h / 2, w / 2, h / 2, s.inner ?? 0.7, Math.PI, TAU),
  crescent: (w, h, s) => { const k = s.inner ?? 0.45; return `M${f(w / 2)} 0A${f(w / 2)} ${f(h / 2)} 0 1 0 ${f(w / 2)} ${f(h)}A${f(w * k)} ${f(h / 2)} 0 1 1 ${f(w / 2)} 0Z`; },
  triangle: (w, h) => P([[w / 2, 0], [w, h], [0, h]]),
  righttri: (w, h) => P([[0, 0], [w, h], [0, h]]),
  roundtri: (w, h, s) => roundPoly([[w / 2, 0], [w, h], [0, h]], s.radius ?? 40),
  diamond: (w, h) => P([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]),
  parallelogram: (w, h, s) => { const k = w * (s.inner ?? 0.25); return P([[k, 0], [w, 0], [w - k, h], [0, h]]); },
  trapezoid: (w, h, s) => { const k = w * (s.inner ?? 0.25); return P([[k, 0], [w - k, 0], [w, h], [0, h]]); },
  pentagon: (w, h, s) => roundPoly(radial(5, w, h, () => 1), s.radius ? s.radius * 0.5 : 0),
  hexagon: (w, h, s) => roundPoly(radial(6, w, h, () => 1, 0), s.radius ? s.radius * 0.5 : 0),
  octagon: (w, h, s) => roundPoly(radial(8, w, h, () => 1, Math.PI / 8), s.radius ? s.radius * 0.5 : 0),
  polygon: (w, h, s) => roundPoly(radial(Math.max(3, Math.round(s.points ?? 6)), w, h, () => 1), s.radius ? s.radius * 0.5 : 0),
  star: (w, h, s) => roundPoly(radial(Math.max(3, Math.round(s.points ?? 5)) * 2, w, h, (i) => (i % 2 ? s.inner ?? 0.45 : 1)), s.radius ? s.radius * 0.3 : 0),
  star4: (w, h, s) => { const k = s.inner ?? 0.25; const c = [w / 2, h / 2]; let d = `M${f(w / 2)} 0`; const q = [[w, h / 2], [w / 2, h], [0, h / 2], [w / 2, 0]]; let prev = [w / 2, 0]; for (const p of q) { const m = [c[0] + ((prev[0] + p[0]) / 2 - c[0]) * k, c[1] + ((prev[1] + p[1]) / 2 - c[1]) * k]; d += `Q${f(m[0])} ${f(m[1])} ${f(p[0])} ${f(p[1])}`; prev = p; } return `${d}Z`; },
  star6: (w, h, s) => P(radial(12, w, h, (i) => (i % 2 ? s.inner ?? 0.58 : 1))),
  burst: (w, h, s) => P(radial(Math.max(6, Math.round(s.points ?? 16)) * 2, w, h, (i) => (i % 2 ? s.inner ?? 0.78 : 1))),
  badge: (w, h, s) => { const n = Math.max(6, Math.round(s.points ?? 14)); const pts = []; for (let i = 0; i <= n * 8; i++) { const a = -Math.PI / 2 + (i / (n * 8)) * TAU; const r = 1 - (1 - (s.inner ?? 0.9)) * (0.5 - 0.5 * Math.cos(a * n)); pts.push([w / 2 + Math.cos(a) * (w / 2) * r, h / 2 + Math.sin(a) * (h / 2) * r]); } return P(pts); },
  gear: (w, h, s) => { const n = Math.max(4, Math.round(s.points ?? 10)); const k = s.inner ?? 0.78; const pts = []; for (let i = 0; i < n; i++) { const a = -Math.PI / 2 + (i / n) * TAU; const da = TAU / n; [[0, k], [0.12, 1], [0.38, 1], [0.5, k]].forEach(([o, r]) => pts.push([w / 2 + Math.cos(a + o * da) * (w / 2) * r, h / 2 + Math.sin(a + o * da) * (h / 2) * r])); pts.push([w / 2 + Math.cos(a + da * 0.75) * (w / 2) * k, h / 2 + Math.sin(a + da * 0.75) * (h / 2) * k]); } return P(pts) + ellipseD(w / 2, h / 2, w * 0.16, h * 0.16, true); },
  flower: (w, h, s) => { const n = Math.max(3, Math.round(s.points ?? 6)); const k = s.inner ?? 0.45; const pts = []; for (let i = 0; i <= 240; i++) { const a = -Math.PI / 2 + (i / 240) * TAU; const r = k + (1 - k) * Math.abs(Math.cos((a + Math.PI / 2) * n / 2)); pts.push([w / 2 + Math.cos(a) * (w / 2) * r, h / 2 + Math.sin(a) * (h / 2) * r]); } return P(pts); },
  heart: (w, h) => `M${f(w / 2)} ${f(h * 0.95)}C${f(-w * 0.05)} ${f(h * 0.55)} ${f(w * 0.05)} ${f(-h * 0.05)} ${f(w / 2)} ${f(h * 0.25)}C${f(w * 0.95)} ${f(-h * 0.05)} ${f(w * 1.05)} ${f(h * 0.55)} ${f(w / 2)} ${f(h * 0.95)}Z`,
  teardrop: (w, h) => `M${f(w / 2)} 0C${f(w * 0.62)} ${f(h * 0.25)} ${f(w)} ${f(h * 0.45)} ${f(w)} ${f(h * 0.68)}A${f(w / 2)} ${f(h * 0.32)} 0 0 1 0 ${f(h * 0.68)}C0 ${f(h * 0.45)} ${f(w * 0.38)} ${f(h * 0.25)} ${f(w / 2)} 0Z`,
  leaf: (w, h) => `M0 ${f(h)}C0 ${f(h * 0.3)} ${f(w * 0.3)} 0 ${f(w)} 0C${f(w)} ${f(h * 0.7)} ${f(w * 0.7)} ${f(h)} 0 ${f(h)}Z`,
  capsule: (w, h) => roundPoly([[0, 0], [w, 0], [w, h], [0, h]], Math.min(w, h) / 2),
  cross: (w, h, s) => { const k = (s.inner ?? 0.34) / 2; const a = w * (0.5 - k); const b = w * (0.5 + k); const c = h * (0.5 - k); const d = h * (0.5 + k); return P([[a, 0], [b, 0], [b, c], [w, c], [w, d], [b, d], [b, h], [a, h], [a, d], [0, d], [0, c], [a, c]]); },
  xmark: (w, h, s) => { const k = (s.inner ?? 0.3) / 2; const a = w * (0.5 - k); const b = w * (0.5 + k); const c = h * (0.5 - k); const d = h * (0.5 + k); return P(rotPts([[a, 0], [b, 0], [b, c], [w, c], [w, d], [b, d], [b, h], [a, h], [a, d], [0, d], [0, c], [a, c]], w, h, 45).map(([x, y]) => [w / 2 + (x - w / 2) * 0.86, h / 2 + (y - h / 2) * 0.86])); },
  check: (w, h, s) => { const t = (s.inner ?? 0.22); return P([[0, h * 0.55], [w * t * 0.9, h * (0.55 - t * 0.6)], [w * 0.36, h * (0.78 - t * 0.9)], [w * (1 - t * 0.7), 0], [w, h * t * 0.7], [w * 0.36, h]]); },
  arrow: (w, h, s) => P(arrowPts(w, h, s.inner ?? 0.45)),
  arrowLeft: (w, h, s) => P(arrowPts(w, h, s.inner ?? 0.45).map(([x, y]) => [w - x, y])),
  arrowUp: (w, h, s) => P(arrowPts(h, w, s.inner ?? 0.45).map(([x, y]) => [y, h - x])),
  arrowDown: (w, h, s) => P(arrowPts(h, w, s.inner ?? 0.45).map(([x, y]) => [y, x])),
  arrowDouble: (w, h, s) => { const sh = h * (0.5 - (s.inner ?? 0.45) / 2); const hd = Math.min(w * 0.3, h * 0.9); return P([[0, h / 2], [hd, 0], [hd, sh], [w - hd, sh], [w - hd, 0], [w, h / 2], [w - hd, h], [w - hd, h - sh], [hd, h - sh], [hd, h]]); },
  chevron: (w, h, s) => { const t = w * (s.inner ?? 0.4); return P([[0, 0], [t, 0], [w, h / 2], [t, h], [0, h], [w - t, h / 2]]); },
  chevronDouble: (w, h, s) => { const t = w * (s.inner ?? 0.22); const m = w / 2; return P([[0, 0], [t, 0], [m, h / 2], [t, h], [0, h], [m - t, h / 2]]) + P([[m, 0], [m + t, 0], [w, h / 2], [m + t, h], [m, h], [w - t, h / 2]]); },
  play: (w, h, s) => roundPoly([[0, 0], [w, h / 2], [0, h]], s.radius ? s.radius * 0.5 : 0),
  bubble: (w, h) => `${ellipseD(w / 2, h * 0.42, w / 2, h * 0.42).replace(/Z$/, '')}ZM${f(w * 0.22)} ${f(h * 0.72)}L${f(w * 0.12)} ${f(h)}L${f(w * 0.42)} ${f(h * 0.8)}Z`,
  bubbleRect: (w, h, s) => { const r = Math.min(s.radius ?? 40, w / 4, h / 4); const b = h * 0.8; return `${roundPoly([[0, 0], [w, 0], [w, b], [0, b]], r)}M${f(w * 0.18)} ${f(b - 1)}L${f(w * 0.14)} ${f(h)}L${f(w * 0.4)} ${f(b - 1)}Z`; },
  cloud: (w, h) => `M${f(w * 0.25)} ${f(h * 0.9)}A${f(w * 0.2)} ${f(h * 0.22)} 0 0 1 ${f(w * 0.18)} ${f(h * 0.5)}A${f(w * 0.2)} ${f(h * 0.25)} 0 0 1 ${f(w * 0.45)} ${f(h * 0.25)}A${f(w * 0.24)} ${f(h * 0.28)} 0 0 1 ${f(w * 0.85)} ${f(h * 0.42)}A${f(w * 0.17)} ${f(h * 0.24)} 0 0 1 ${f(w * 0.8)} ${f(h * 0.9)}Z`,
  bolt: (w, h) => P([[w * 0.62, 0], [w * 0.1, h * 0.58], [w * 0.45, h * 0.58], [w * 0.32, h], [w * 0.9, h * 0.38], [w * 0.55, h * 0.38], [w * 0.75, 0]]),
  shield: (w, h) => `M${f(w / 2)} 0L${f(w)} ${f(h * 0.15)}C${f(w)} ${f(h * 0.6)} ${f(w * 0.75)} ${f(h * 0.85)} ${f(w / 2)} ${f(h)}C${f(w * 0.25)} ${f(h * 0.85)} 0 ${f(h * 0.6)} 0 ${f(h * 0.15)}Z`,
  tag: (w, h) => P([[0, 0], [w * 0.72, 0], [w, h / 2], [w * 0.72, h], [0, h]]) + ellipseD(w * 0.72, h / 2, Math.min(w, h) * 0.07, Math.min(w, h) * 0.07, true),
  bookmark: (w, h, s) => P([[0, 0], [w, 0], [w, h], [w / 2, h * (1 - (s.inner ?? 0.25))], [0, h]]),
  ribbon: (w, h) => P([[0, h * 0.2], [w * 0.12, h * 0.2], [w * 0.12, 0], [w * 0.88, 0], [w * 0.88, h * 0.2], [w, h * 0.2], [w * 0.92, h * 0.6], [w, h], [w * 0.75, h], [w * 0.75, h * 0.8], [w * 0.25, h * 0.8], [w * 0.25, h], [0, h], [w * 0.08, h * 0.6]]),
  house: (w, h) => P([[w / 2, 0], [w, h * 0.45], [w * 0.86, h * 0.45], [w * 0.86, h], [w * 0.14, h], [w * 0.14, h * 0.45], [0, h * 0.45]]),
  pin: (w, h) => `M${f(w / 2)} ${f(h)}C${f(w * 0.2)} ${f(h * 0.62)} 0 ${f(h * 0.5)} 0 ${f(h * 0.36)}A${f(w / 2)} ${f(h * 0.36)} 0 0 1 ${f(w)} ${f(h * 0.36)}C${f(w)} ${f(h * 0.5)} ${f(w * 0.8)} ${f(h * 0.62)} ${f(w / 2)} ${f(h)}Z${ellipseD(w / 2, h * 0.36, w * 0.17, h * 0.12, true)}`,
  frame: (w, h, s) => { const t = Math.min(w, h) * (1 - (s.inner ?? 0.8)) / 2; return P([[0, 0], [w, 0], [w, h], [0, h]]) + P([[t, t], [t, h - t], [w - t, h - t], [w - t, t]]); },
  line: (w, h) => P([[0, h / 2 - Math.max(1, h * 0.02)], [w, h / 2 - Math.max(1, h * 0.02)], [w, h / 2 + Math.max(1, h * 0.02)], [0, h / 2 + Math.max(1, h * 0.02)]]),
  wave: (w, h, s) => { const n = Math.max(1, Math.round(s.points ?? 3)); const t = h * (s.inner ?? 0.25) / 2; const top = []; const bot = []; for (let i = 0; i <= 120; i++) { const x = (i / 120) * w; const y = h / 2 + Math.sin((i / 120) * TAU * n) * (h / 2 - t); top.push([x, y - t]); bot.push([x, y + t]); } return P([...top, ...bot.reverse()]); },
  zigzag: (w, h, s) => { const n = Math.max(1, Math.round(s.points ?? 4)) * 2; const t = h * (s.inner ?? 0.25) / 2; const top = []; const bot = []; for (let i = 0; i <= n; i++) { const x = (i / n) * w; const y = i % 2 ? h - t : t; top.push([x, y - t]); bot.push([x, y + t]); } return P([...top, ...bot.reverse()]); },
  spiral: (w, h, s) => { const turns = Math.max(1, s.points ?? 3); const t = (s.inner ?? 0.12) / turns; const a = []; const b = []; for (let i = 0; i <= 360; i++) { const u = i / 360; const ang = u * TAU * turns; const r = 0.08 + u * 0.92; a.push([w / 2 + Math.cos(ang) * (w / 2) * Math.max(0, r - t), h / 2 + Math.sin(ang) * (h / 2) * Math.max(0, r - t)]); b.push([w / 2 + Math.cos(ang) * (w / 2) * r, h / 2 + Math.sin(ang) * (h / 2) * r]); } return P([...a, ...b.reverse()]); },
  blob: (w, h, s) => { const n = Math.max(3, Math.round(s.points ?? 5)); const seed = s.inner ?? 0.5; const pts = []; for (let i = 0; i < 160; i++) { const a = (i / 160) * TAU; let r = 0.8; for (let k = 1; k <= 3; k++) r += Math.sin(a * (n + k - 1) / k + seed * 17 * k) * 0.06 / k; pts.push([w / 2 + Math.cos(a) * (w / 2) * r, h / 2 + Math.sin(a) * (h / 2) * r]); } return P(pts); },
};

// type, name, which settings apply (r = corner radius, p = points, i = inner ratio) and the label for "inner".
export const SHAPE_LIST = [
  ['rect', 'Rectangle', ''], ['roundrect', 'Rounded rectangle', 'r'], ['squircle', 'Squircle', ''], ['capsule', 'Capsule', ''],
  ['ellipse', 'Circle', ''], ['semicircle', 'Semicircle', ''], ['quarter', 'Quarter circle', ''], ['pie', 'Pie', 'i:Amount'],
  ['ring', 'Ring', 'i:Hole size'], ['arc', 'Arc', 'i:Hole size'], ['crescent', 'Crescent', 'i:Curve'], ['frame', 'Frame', 'i:Hole size'],
  ['triangle', 'Triangle', ''], ['roundtri', 'Rounded triangle', 'r'], ['righttri', 'Right triangle', ''], ['play', 'Play', 'r'],
  ['diamond', 'Diamond', ''], ['parallelogram', 'Parallelogram', 'i:Slant'], ['trapezoid', 'Trapezoid', 'i:Slant'],
  ['pentagon', 'Pentagon', 'r'], ['hexagon', 'Hexagon', 'r'], ['octagon', 'Octagon', 'r'], ['polygon', 'Polygon', 'rp'],
  ['star', 'Star', 'rpi:Inner radius'], ['star4', 'Sparkle', 'i:Pinch'], ['star6', 'Six-point star', 'i:Inner radius'], ['burst', 'Burst', 'pi:Inner radius'],
  ['badge', 'Seal', 'pi:Scallop depth'], ['gear', 'Gear', 'pi:Tooth depth'], ['flower', 'Flower', 'pi:Center size'], ['blob', 'Blob', 'pi:Variation'],
  ['heart', 'Heart', ''], ['teardrop', 'Drop', ''], ['leaf', 'Leaf', ''], ['cloud', 'Cloud', ''], ['bolt', 'Lightning', ''],
  ['cross', 'Plus', 'i:Thickness'], ['xmark', 'Cross', 'i:Thickness'], ['check', 'Check', 'i:Thickness'],
  ['arrow', 'Arrow right', 'i:Thickness'], ['arrowLeft', 'Arrow left', 'i:Thickness'], ['arrowUp', 'Arrow up', 'i:Thickness'], ['arrowDown', 'Arrow down', 'i:Thickness'],
  ['arrowDouble', 'Double arrow', 'i:Thickness'], ['chevron', 'Chevron', 'i:Thickness'], ['chevronDouble', 'Double chevron', 'i:Thickness'],
  ['bubble', 'Speech bubble', ''], ['bubbleRect', 'Speech box', 'r'], ['shield', 'Shield', ''], ['tag', 'Tag', ''], ['bookmark', 'Bookmark', 'i:Notch'],
  ['ribbon', 'Banner', ''], ['house', 'House', ''], ['pin', 'Map pin', ''], ['line', 'Line', ''], ['wave', 'Wave', 'pi:Thickness'],
  ['zigzag', 'Zigzag', 'pi:Thickness'], ['spiral', 'Spiral', 'pi:Thickness'],
].map(([type, name, uses]) => ({ type, name, radius: uses.includes('r'), points: uses.includes('p'), inner: uses.includes('i') ? uses.split('i:')[1] : null }));
export const SHAPE_INFO = Object.fromEntries(SHAPE_LIST.map((s) => [s.type, s]));

// Sensible defaults per type (inner ratio / point count), used when a shape is created or switched.
export const SHAPE_DEFAULTS = {
  pie: { inner: 0.75 }, ring: { inner: 0.6 }, arc: { inner: 0.7 }, crescent: { inner: 0.45 }, frame: { inner: 0.8 }, parallelogram: { inner: 0.25 }, trapezoid: { inner: 0.25 },
  polygon: { points: 6 }, star: { points: 5, inner: 0.45 }, star4: { inner: 0.25 }, star6: { inner: 0.58 }, burst: { points: 16, inner: 0.78 }, badge: { points: 14, inner: 0.9 },
  gear: { points: 10, inner: 0.78 }, flower: { points: 6, inner: 0.45 }, blob: { points: 5, inner: 0.5 }, cross: { inner: 0.34 }, xmark: { inner: 0.3 }, check: { inner: 0.22 },
  arrow: { inner: 0.45 }, arrowLeft: { inner: 0.45 }, arrowUp: { inner: 0.45 }, arrowDown: { inner: 0.45 }, arrowDouble: { inner: 0.45 }, chevron: { inner: 0.4 }, chevronDouble: { inner: 0.22 },
  bookmark: { inner: 0.25 }, wave: { points: 3, inner: 0.25 }, zigzag: { points: 4, inner: 0.25 }, spiral: { points: 3, inner: 0.12 },
  line: { h: 40 }, capsule: { h: 200 }
};

export function shapeD(sh) {
  const g = G[sh.type] || G.rect;
  return g(Math.max(1, sh.w || 100), Math.max(1, sh.h || 100), sh);
}
