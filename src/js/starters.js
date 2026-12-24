// Ready-made transitions, CCs, auras and shakes, so no tab is empty on a first start. They have the same shape as the
// user's own (see transitions.js, looks.js) but live here: read-only, and Edit saves a copy as the user's own.
import { state, makeClip, newTrack } from './state.js';
import { newEffect } from './ops.js';

const W = 1920; const H = 1080; const D = 0.5; const MID = D / 2;
// [seconds, value, easing to the next] ... as a keyframed property
const K = (...k) => ({ v: k[0][1], k: k.map(([t, v, e]) => ({ t, v, e: e || 'linear' })) });
const fx = (type, set = {}, keys = {}) => { const f = newEffect(type, {}, { am: true }); for (const [k, v] of Object.entries(set)) f.params[k].v = v; for (const [k, v] of Object.entries(keys)) f.params[k] = v; return f; };
// Tiles in front, so a layer that moves, turns or shrinks shows no gap
const cover = () => fx('am_tile', { mirror: true });
const smear = () => fx('motion_blur', { tune: 1.6 });
const slot = (from, start, end, props = {}, effects = []) => {
  const c = makeClip('image', { name: `Full frame ${from}`, start, duration: end - start, fit: 1, extra: { slot: { from, type: 'frame' } } });
  Object.assign(c.transform, props); c.effects = effects; return c;
};
const white = (keys) => { const c = makeClip('solid', { name: 'Flash', start: 0, duration: D, extra: { color: '#ffffff' } }); c.transform.opacity = keys; return c; }; // content colour

// Layers top first. A leaves, B arrives.
const CUTS = {
  Dissolve: () => [slot('A', 0, D, { opacity: K([0, 100, 'easeInOut'], [D, 0]) }), slot('B', 0, D)],
  'Push left': () => [slot('B', 0, D, { x: K([0, W, 'expoInOut'], [D, 0]) }, [smear()]), slot('A', 0, D, { x: K([0, 0, 'expoInOut'], [D, -W]) }, [smear()])],
  'Push up': () => [slot('B', 0, D, { y: K([0, H, 'expoInOut'], [D, 0]) }, [smear()]), slot('A', 0, D, { y: K([0, 0, 'expoInOut'], [D, -H]) }, [smear()])],
  Whip: () => [slot('A', 0, MID, { x: K([0, 0, 'expoIn'], [MID, -W * 0.5]) }, [cover(), smear()]), slot('B', MID, D, { x: K([0, W * 0.5, 'expoOut'], [MID, 0]) }, [cover(), smear()])],
  Spin: () => [slot('A', 0, MID, { rotation: K([0, 0, 'expoIn'], [MID, 80]) }, [cover(), smear()]), slot('B', MID, D, { rotation: K([0, -80, 'expoOut'], [MID, 0]) }, [cover(), smear()])],
  'Zoom through': () => [slot('A', 0, D * 0.6, { scale: K([0, 100, 'expoIn'], [D * 0.6, 340]), opacity: K([D * 0.35, 100], [D * 0.6, 0]) }, [smear()]), slot('B', 0, D, { scale: K([D * 0.3, 60, 'expoOut'], [D, 100]) }, [cover()])],
  'Zoom punch': () => [slot('A', 0, MID, { scale: K([0, 100, 'expoIn'], [MID, 135]) }), slot('B', MID, D, { scale: K([0, 150, 'expoOut'], [MID, 100]) })],
  Flash: () => [white(K([0, 0, 'easeIn'], [MID, 100, 'easeOut'], [D, 0])), slot('A', 0, MID), slot('B', MID, D)],
  Blur: () => [slot('A', 0, D, { opacity: K([D * 0.3, 100], [D * 0.7, 0]) }, [fx('gaussian_blur', {}, { strength: K([0, 0, 'easeIn'], [D * 0.7, 0.5]) })]), slot('B', 0, D, {}, [fx('gaussian_blur', {}, { strength: K([D * 0.3, 0.5, 'easeOut'], [D, 0]) })])],
  Glitch: () => {
    const torn = (a, b) => [fx('digital_glitch', { offset: 160, speed: 24 }, { amount: K([0, a], [MID, b]) }), fx('am_rgb_split', {}, { strength: K([0, a / 60], [MID, b / 60]) })];
    return [slot('A', 0, MID, {}, torn(0, 90)), slot('B', MID, D, {}, torn(90, 0))];
  },
};
const INTROS = {
  'Fade in': () => [slot('B', 0, D, { opacity: K([0, 0, 'easeInOut'], [D, 100]) })],
  'Random fade': () => [slot('B', 0, D, {}, [fx('random_fade', {}, { progress: K([0, 0], [D, 100]) })])],
  'Slide up': () => [slot('B', 0, D, { y: K([0, H, 'expoOut'], [D, 0]) }, [smear()])],
  'Zoom in': () => [slot('B', 0, D, { scale: K([0, 190, 'expoOut'], [D, 100]), opacity: K([0, 0], [0.12, 100]) }, [fx('gaussian_blur', {}, { strength: K([0, 0.3, 'easeOut'], [D, 0]) })])],
};
const OUTROS = {
  'Fade out': () => [slot('A', 0, D, { opacity: K([0, 100, 'easeInOut'], [D, 0]) })],
  'Slide down': () => [slot('A', 0, D, { y: K([0, 0, 'expoIn'], [D, H]) }, [smear()])],
  'Zoom out': () => [slot('A', 0, D, { scale: K([0, 100, 'expoIn'], [D, 20]), opacity: K([D - 0.12, 100], [D, 0]) }, [smear()])],
};

const bc = (contrast, brightness = 0) => fx('am_brightness_contrast', { contrast, brightness });
const sat = (saturation) => fx('am_vibrance', { saturation });
const glow = (color, radius, alpha, hardness = 0.3) => fx('am_glow', { color, radius, alpha, hardness, blendMode: 0 });
const LOOKS = {
  cc: {
    Punchy: () => [bc(28), sat(22)],
    'Warm film': () => [fx('color_balance', { hr: 16, hg: 5, hb: -14, sb: 8 }), bc(8), fx('am_light_glow', { diffusion: 0.4, threshold: 0.6, alpha: 35, color: [1, 0.85, 0.65, 1] })],
    'Cold night': () => [fx('color_balance', { sr: -14, sb: 26, mb: 10, hb: 6 }), bc(16, -6), fx('vignette', { amount: 45 })],
    'Manga ink': () => [sat(-100), bc(70)],
    Faded: () => [fx('am_exposure', { offset: 0.09 }), bc(-14), sat(-22)],
  },
  aura: {
    'White glow': () => [glow([1, 1, 1, 1], 130, 95)],
    // a bright tight glow with a wide one round it
    'Blue energy': () => [glow([0.55, 0.85, 1, 1], 34, 100, 0.5), glow([0.1, 0.4, 1, 1], 190, 90, 0.1)],
    'Red rage': () => [glow([1, 0.7, 0.45, 1], 30, 100, 0.5), glow([1, 0.08, 0.12, 1], 190, 95, 0.1)],
    'Dark shadow': () => [fx('am_solid_color', { color: [0, 0, 0, 1] }), fx('gaussian_blur', { strength: 0.35 })],
  },
  shake: {
    Hit: () => [cover(), fx('am_oscillate', { freq: 8, angle: 45 }, { mag: K([0, 150, 'expoOut'], [0.6, 0]) })],
    'Side to side': () => [cover(), fx('am_oscillate', { freq: 5, angle: 0 }, { mag: K([0, 230, 'easeOut'], [0.6, 0]) })],
    Rumble: () => [cover(), fx('am_jitter', { freq: 24, mag: 16, slack: 100 })],
    Tilt: () => [cover(), fx('am_swing', { freq: 0.1 }, { a1: K([0, 14, 'easeInOut'], [0.15, -10, 'easeInOut'], [0.32, 6, 'easeInOut'], [0.5, 0]), a2: K([0, 14, 'easeInOut'], [0.15, -10, 'easeInOut'], [0.32, 6, 'easeInOut'], [0.5, 0]) })],
    'Zoom hit': () => [fx('am_scale_assist', { axis: 2 }, { scale: K([0, 1.3, 'expoOut'], [0.5, 1]) })],
  },
};
const LENGTH = { cc: 3, aura: 3, shake: 0.6 };
const idOf = (kind, name) => `starter_${kind}_${name.toLowerCase().replace(/\W+/g, '_')}`;

const transition = (kind, name, layers) => ({
  id: idOf(kind, name), starter: true, type: 'transition', version: 1, name, kind, duration: D, created: 0,
  project: { width: W, height: H, fps: 30 }, pack: { rows: layers().map((c, i) => ({ type: 'visual', row: i, clips: [c] })), duration: D, media: [] },
});
let made = null; // built once: makeClip needs an open project
const all = () => made || (made = [
  ...Object.entries({ cut: CUTS, intro: INTROS, outro: OUTROS }).flatMap(([kind, set]) => Object.entries(set).map(([n, f]) => transition(kind, n, f))),
  ...Object.entries(LOOKS).flatMap(([kind, set]) => Object.entries(set).map(([n, f]) => ({ id: idOf(kind, n), starter: true, type: 'look', version: 1, name: n, kind, duration: LENGTH[kind], created: 0, effects: f(), ...(kind === 'aura' ? { behind: true } : {}) }))),
]);
export const starters = (type, kind) => (state.project ? all().filter((p) => p.type === type && (!kind || p.kind === kind)) : []);

// ---------- small pictures of them ----------
// draw(tracks, t, media): renders tracks at time t (transitions.js, passed in so these two files don't need each other)
const thumbs = new Map();
export async function starterThumb(p, sample, draw) {
  if (thumbs.has(p.id)) return thumbs.get(p.id);
  const media = new Map(); const pic = async (c, from, type) => { const m = await sample(from, type); media.set(m.id, m); c.mediaId = m.id; c.fit = (c.fit || 1) * state.project.width / m.width; return c; };
  const rows = JSON.parse(JSON.stringify(p.pack ? p.pack.rows : [])); let t = 0.36 * (p.kind === 'cut' ? 1 : 0.6) * (p.duration / D);
  if (p.type === 'look') {
    t = p.kind === 'shake' ? 0.03 : p.duration / 3;
    const layer = async (type, effects, scale = 100) => { const c = await pic(makeClip('image', { start: 0, duration: p.duration, fit: type === 'subject' ? 0.75 : 1 }), 'B', type); c.effects = effects; c.transform.scale.v = scale; return { type: 'visual', clips: [c] }; };
    const fxs = JSON.parse(JSON.stringify(p.effects));
    if (p.kind === 'aura') rows.push(await layer('subject', []), await layer('subject', fxs, 108), { type: 'visual', clips: [makeClip('solid', { start: 0, duration: p.duration, extra: { color: '#4a5168' } })] }); // content colour
    else rows.push(await layer('frame', fxs));
  } else for (const r of rows) for (const c of r.clips) if (c.slot) await pic(c, c.slot.from, c.slot.type);
  const cv = await draw(rows.map((r) => ({ ...newTrack('visual'), clips: r.clips })), t, (id) => media.get(id));
  const url = cv.toDataURL('image/jpeg', 0.8); thumbs.set(p.id, url); return url;
}
