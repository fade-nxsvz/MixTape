// 2D affine matrices [a, b, c, d, e, f]: (x, y) -> (a*x + c*y + e, b*x + d*y + f).
export const I = () => [1, 0, 0, 1, 0, 0];
export function mul(m, n) {
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}
export function inv(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return I();
  const a = m[3] / det; const b = -m[1] / det; const c = -m[2] / det; const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}
export const apply = (m, p) => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
export const applyLin = (m, p) => [m[0] * p[0] + m[2] * p[1], m[1] * p[0] + m[3] * p[1]];
export const Tm = (x, y) => [1, 0, 0, 1, x, y];
export const Rm = (rad) => { const c = Math.cos(rad); const s = Math.sin(rad); return [c, s, -s, c, 0, 0]; };
export const Sm = (sx, sy = sx) => [sx, 0, 0, sy, 0, 0];
