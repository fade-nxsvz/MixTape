// Speed ramps (velocity edits): named speed shapes written as ordinary time-remap keyframes, so everything stays
// editable in the remap lane and the graph editor. The clip keeps its length and shows the same stretch of video;
// the ramp only moves where in the clip that video plays fast or slow.
import { prop, setKey, srcRange, remapped } from './keyframes.js';

// Relative speed at u (0..1 through the clip). Only the shape matters: it is scaled to fit the clip.
export const SPEED_RAMPS = [
  { id: 'montage', name: 'Montage', hint: 'Fast, slow in the middle, fast again', r: (u) => 0.25 + 2.4 * Math.abs(2 * u - 1) ** 2 },
  { id: 'hero', name: 'Hero', hint: 'Normal, a long slow middle, then a fast finish', r: (u) => (u < 0.2 ? 1 : u < 0.75 ? 0.2 : 0.2 + (u - 0.75) * 7) },
  { id: 'bullet', name: 'Bullet', hint: 'Fast, nearly frozen in the middle, fast', r: (u) => 0.06 + 3 * Math.abs(2 * u - 1) ** 4 },
  { id: 'flashIn', name: 'Flash in', hint: 'Starts slow and rushes to the end', r: (u) => 0.2 + 2.8 * u * u },
  { id: 'flashOut', name: 'Flash out', hint: 'Rushes in and slows to a stop', r: (u) => 0.2 + 2.8 * (1 - u) * (1 - u) },
  { id: 'hit', name: 'Velocity hit', hint: 'Speeds up into the hit just before the middle, then slows right down', r: (u) => 0.3 + 2.6 * Math.exp(-(((u - 0.45) / 0.12) ** 2)) - (u > 0.45 ? 0.15 * (u - 0.45) : 0) },
];

// Writes the ramp onto a video clip. Returns false when the clip has no video under it.
export function applySpeedRamp(c, id, steps = 16) {
  const R = SPEED_RAMPS.find((x) => x.id === id);
  if (!R || c.kind !== 'video' || !(c.duration > 0)) return false;
  const [a, b] = remapped(c) ? srcRange(c) : [c.in || 0, (c.in || 0) + c.duration * (c.speed || 1)];
  // integrate the speed shape so the keys cover a..b exactly
  const N = 400; const cum = [0];
  for (let i = 1; i <= N; i++) cum.push(cum[i - 1] + Math.max(0.01, R.r((i - 0.5) / N)) / N);
  const total = cum[N];
  c.remap = prop(a);
  for (let j = 0; j <= steps; j++) {
    const u = j / steps;
    setKey(c.remap, u * c.duration, a + ((b - a) * cum[Math.round(u * N)]) / total, 'linear');
  }
  return true;
}
