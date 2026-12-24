// Filters (Color Grade presets), clip in/out animations, text and shape presets.
import { clamp } from './util.js';
import { EASINGS } from './keyframes.js';

// ---------- filters ----------
export const FILTERS = [
  { name: 'Warm', css: 'linear-gradient(135deg,#f6d365,#fda085)', p: { temperature: 40, saturation: 10, contrast: 8 } },
  { name: 'Cool', css: 'linear-gradient(135deg,#a1c4fd,#5b8def)', p: { temperature: -40, tint: 5, contrast: 5 } },
  { name: 'Vintage', css: 'linear-gradient(135deg,#d6b98c,#6f7f8f)', p: { fade: 40, saturation: -25, temperature: 25, split: 40, shadowTint: '#3a5b8c', highlightTint: '#f2c38a', vignette: 30 } },
  { name: 'Noir', css: 'linear-gradient(135deg,#eee,#111)', p: { saturation: -100, contrast: 40, vignette: 40 } },
  { name: 'Teal & Orange', css: 'linear-gradient(135deg,#1a8c8c,#ff9a3c)', p: { split: 80, shadowTint: '#1a8c8c', highlightTint: '#ff9a3c', saturation: 15, contrast: 15 } },
  { name: 'Faded', css: 'linear-gradient(135deg,#d9d4cf,#8c8c96)', p: { fade: 60, contrast: -20, saturation: -20 } },
  { name: 'Vivid', css: 'linear-gradient(135deg,#ff0844,#ffb199,#00d2ff)', p: { saturation: 45, contrast: 20, highlights: -10, shadows: 10 } },
  { name: 'Cyberpunk', css: 'linear-gradient(135deg,#3d1a8c,#ff3cac)', p: { split: 90, shadowTint: '#3d1a8c', highlightTint: '#ff3cac', tint: 20, contrast: 20, saturation: 20 } },
  { name: 'Golden Hour', css: 'linear-gradient(135deg,#ffcc66,#ff7e3c)', p: { temperature: 60, exposure: 0.15, highlights: 15, saturation: 15, split: 30, highlightTint: '#ffcc66' } },
  { name: 'Moody', css: 'linear-gradient(135deg,#203040,#4a4a52)', p: { exposure: -0.25, contrast: 25, saturation: -30, shadows: -20, vignette: 50, split: 40, shadowTint: '#203040' } },
  { name: 'Pastel', css: 'linear-gradient(135deg,#fbc2eb,#a6c1ee)', p: { fade: 30, saturation: -15, highlights: 20, exposure: 0.2, tint: 10 } },
  { name: 'Bleach Bypass', css: 'linear-gradient(135deg,#c9c9c9,#5a5a5a)', p: { saturation: -55, contrast: 45, highlights: 10 } },
  { name: 'Matrix', css: 'linear-gradient(135deg,#0a3d1a,#b8ffb8)', p: { tint: -60, split: 50, shadowTint: '#0a3d1a', highlightTint: '#b8ffb8', contrast: 20 } },
  { name: 'Sunset', css: 'linear-gradient(135deg,#5a2a7a,#ffb070)', p: { temperature: 35, tint: 25, split: 60, shadowTint: '#5a2a7a', highlightTint: '#ffb070', saturation: 20 } },
  { name: 'Arctic', css: 'linear-gradient(135deg,#e0f7ff,#7fb2d9)', p: { temperature: -55, exposure: 0.2, saturation: -20, fade: 15 } },
  { name: 'High Contrast', css: 'linear-gradient(135deg,#fff,#000)', p: { contrast: 60, saturation: 10 } },
  // ----- edit CCs: a Color Grade plus a few effects. fx: [type, params, keys that follow Intensity, { pre: before the grade }] -----
  // near-monochrome, cold, crushed blacks and glowing whites (matched to anime edits' "cold CC")
  { name: 'Cool Mono', css: 'linear-gradient(135deg,#0b0d12,#b8c8d8 70%,#fff)', edit: true,
    p: { exposure: 0.5, contrast: 38, highlights: 25, shadows: -22, temperature: -12, shadowTint: '#707c90', highlightTint: '#b8c8d8', split: 20, fade: 28 },
    fx: [['hue_saturation', { saturation: -88 }, ['saturation'], { pre: true }], ['glow', { radius: 40, intensity: 0.6, threshold: 65, color: '#ffffff' }, ['intensity']], ['sharpen', { amount: 100, radius: 1 }, ['amount']]] },
  // the vibrant "main CC": punchy colour, bright highlights, crisp lines
  { name: 'Vivid Pop', css: 'linear-gradient(135deg,#ff3d77,#ffd23f 50%,#22d3ee)', edit: true,
    p: { exposure: 0.2, contrast: 18, saturation: 35, highlights: 10, shadows: 12, temperature: 4 },
    fx: [['vibrance', { vibrance: 30, saturation: 0 }, ['vibrance']], ['glow', { radius: 25, intensity: 0.35, threshold: 75, color: '#ffffff' }, ['intensity']], ['sharpen', { amount: 120, radius: 1 }, ['amount']]] },
  // dark, moody manga look: muted, teal shadows, heavy contrast and vignette, a little grain
  { name: 'Dark Manga', css: 'linear-gradient(135deg,#05080a,#2a4a5a 60%,#d8cfc0)', edit: true,
    p: { exposure: -0.1, contrast: 35, highlights: 15, shadows: -25, temperature: -10, shadowTint: '#2a4a5a', highlightTint: '#d8cfc0', split: 35, vignette: 45 },
    fx: [['hue_saturation', { saturation: -60 }, ['saturation'], { pre: true }], ['sharpen', { amount: 80, radius: 1 }, ['amount']], ['noise', { amount: 8, size: 1.5, mono: true, animated: true }, ['amount']]] },
  // warm vintage film: lifted blacks, warm highlights, blue shadows, soft bloom and grain
  { name: 'Warm Film', css: 'linear-gradient(135deg,#3c4a6a,#c89a6a 55%,#f2c890)', edit: true,
    p: { fade: 35, contrast: 10, saturation: -20, temperature: 30, tint: 5, shadowTint: '#3c4a6a', highlightTint: '#f2c890', split: 40, vignette: 25 },
    fx: [['glow', { radius: 60, intensity: 0.3, threshold: 55, color: '#ffe0b0' }, ['intensity']], ['noise', { amount: 14, size: 1.5, mono: true, animated: true }, ['amount']]] },
  // villain-edit red: drained colour pushed to deep red shadows and pale highlights, with a red glow
  { name: 'Crimson', css: 'linear-gradient(135deg,#1a0004,#b0101c 55%,#ffd0c8)', edit: true,
    p: { exposure: 0, contrast: 40, highlights: -10, shadows: -25, temperature: 15, shadowTint: '#3a0008', highlightTint: '#ffd0c8', split: 70 },
    fx: [['hue_saturation', { saturation: -70 }, ['saturation'], { pre: true }], ['glow', { radius: 35, intensity: 0.4, threshold: 75, color: '#ff9080' }, ['intensity']], ['sharpen', { amount: 80, radius: 1 }, ['amount']]] },
];

// ---------- in / out animations ----------
export const ANIMS = {
  none: 'None', fade: 'Fade', slideLeft: 'Slide left', slideRight: 'Slide right', slideUp: 'Slide up', slideDown: 'Slide down',
  zoomIn: 'Zoom in', zoomOut: 'Zoom out', pop: 'Pop', spin: 'Spin', bounce: 'Bounce', rise: 'Rise', drop: 'Drop',
  wipeLeft: 'Wipe left', wipeRight: 'Wipe right', wipeUp: 'Wipe up', wipeDown: 'Wipe down', blur: 'Blur', flipX: 'Flip (squash)',
  flip3dH: 'Flip 3D sideways', flip3dV: 'Flip 3D up', flipOver: 'Flip over',
  flash: 'Flash', expPunch: 'Exposure punch', lensWarp: 'Lens warp', zoomPunchHard: 'Zoom punch', zoomPunch: 'Zoom punch (fades in from nothing)', swing: 'Swing in', roll: 'Roll 180°',
  shake: 'Shake', shakeHit: 'Impact shake', springUp: 'Spring up', whipLeft: 'Whip left', whipRight: 'Whip right', glitch: 'Glitch',
  typewriter: 'Typewriter (text)',
};
// Effects an animation adds to the layer while it plays (drawn after the layer's own effects).
const fxp = (type, params) => ({ type, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, { v, k: [] }])) });

const easeOut = EASINGS.easeOut.f;
const backOut = EASINGS.backOut.f;
const bounce = EASINGS.bounce.f;

// Modifiers applied on top of the clip's transform for the current local time.
export function animState(clip, lt, project) {
  const st = { opacity: 1, dx: 0, dy: 0, scale: 1, sx: 1, sy: 1, rot: 0, crop: [0, 0, 0, 0], blur: 0, chars: null, fx: [] };
  const W = project.width; const H = project.height;
  const apply = (a, isIn) => {
    if (!a || a.type === 'none') return;
    const dur = Math.max(0.05, Math.min(a.dur || 0.5, clip.duration));
    const p = isIn ? clamp(lt / dur, 0, 1) : clamp((clip.duration - lt) / dur, 0, 1);
    if (p >= 1) return;
    const k = 1 - easeOut(p); // 1 at the clip edge, 0 when the animation is done
    const dirSign = isIn ? 1 : -1;
    switch (a.type) {
      case 'fade': st.opacity *= 1 - k; break;
      case 'slideLeft': st.dx += dirSign * k * W; break;
      case 'slideRight': st.dx -= dirSign * k * W; break;
      case 'slideUp': st.dy += dirSign * k * H; break;
      case 'slideDown': st.dy -= dirSign * k * H; break;
      case 'zoomIn': st.scale *= isIn ? 1 - 0.7 * k : 1 + 0.8 * k; st.opacity *= 1 - k; break;
      case 'zoomOut': st.scale *= isIn ? 1 + 0.8 * k : 1 - 0.7 * k; st.opacity *= 1 - k; break;
      case 'pop': st.scale *= Math.max(0, backOut(p)); st.opacity *= Math.min(1, p * 3); break;
      case 'spin': st.rot += dirSign * -k * 360; st.scale *= 1 - 0.6 * k; st.opacity *= 1 - k; break;
      case 'bounce': st.dy += -(1 - bounce(p)) * H * 0.5 * (isIn ? 1 : -1); break;
      case 'rise': st.dy += k * 120; st.opacity *= 1 - k; break;
      case 'drop': st.dy -= k * 120; st.opacity *= 1 - k; break;
      case 'wipeLeft': if (isIn) st.crop[0] += k * 100; else st.crop[2] += k * 100; break;
      case 'wipeRight': if (isIn) st.crop[2] += k * 100; else st.crop[0] += k * 100; break;
      case 'wipeUp': if (isIn) st.crop[1] += k * 100; else st.crop[3] += k * 100; break;
      case 'wipeDown': if (isIn) st.crop[3] += k * 100; else st.crop[1] += k * 100; break;
      case 'blur': st.blur += k * 60; st.opacity *= 1 - k * 0.6; break;
      case 'flipX': st.sx *= 1 - k; break;
      // real flips: the layer turns in perspective (Flip Layer), and past 90° you see its mirrored back
      case 'flip3dH': st.fx.push(fxp('flip_layer', { rx: 0, ry: dirSign * 90 * k, persp: 55, back: 0, shade: 35 })); break;
      case 'flip3dV': st.fx.push(fxp('flip_layer', { rx: dirSign * 90 * k, ry: 0, persp: 55, back: 0, shade: 35 })); break;
      case 'flipOver': st.fx.push(fxp('flip_layer', { rx: 0, ry: dirSign * 180 * k, persp: 45, back: 0, shade: 35 })); break;
      // white flash that fades off the layer
      case 'flash': st.fx.push(fxp('color_fill', { color: [1, 1, 1, 1], amount: 100 * k })); break;
      // overexposed and slightly zoomed, settling back
      case 'expPunch': st.fx.push(fxp('exposure', { exposure: 2.5 * k, offset: 0.15 * k, gamma: 1 })); st.scale *= 1 + 0.09 * k; break;
      // the picture bulges through a wide lens and relaxes
      case 'lensWarp': st.fx.push(fxp('wide_angle', { strength: -67 * k, radius: Math.max(W, H) * 0.6 })); st.scale *= 1 + 0.06 * k; break;
      case 'zoomPunch': st.scale *= 1 + 0.75 * k; st.blur += k * 25; st.opacity *= 1 - k; break;
      // for beat cuts: the same punch without the fade, so the cut never opens on a black frame
      case 'zoomPunchHard': st.scale *= 1 + 0.35 * k; st.blur += k * 18; break;
      // flies in from a corner, turning as it lands
      case 'swing': st.dx += dirSign * k * W * 0.47; st.dy -= dirSign * k * H * 0.8; st.rot += dirSign * k * 42; break;
      // half a turn: winds up a little the other way first on the way out
      case 'roll': st.rot += isIn ? -180 * k : 180 * k - 12 * Math.sin(Math.PI * Math.min(1, k * 1.6)); st.blur += k * 8; break;
      // a camera shake that dies away
      case 'shake': { const a = k * Math.min(W, H) * 0.035; st.dx += Math.sin(lt * 61) * a; st.dy += Math.cos(lt * 47) * a; st.rot += Math.sin(lt * 39) * 4 * k; break; }
      // a short, hard hit: small and fast, dying away (for cuts on a beat)
      case 'shakeHit': { const a = k * k * Math.min(W, H) * 0.02; st.dx += Math.sin(lt * 113) * a; st.dy += Math.cos(lt * 97) * a; st.rot += Math.sin(lt * 83) * 1.5 * k * k; break; }
      case 'springUp': st.dy += dirSign * (1 - backOut(p)) * H; break;
      // a fast slide with motion blur along it
      case 'whipLeft': st.dx += dirSign * k * W * 0.6; st.fx.push(fxp('directional_blur', { strength: 260 * k, angle: 0 })); st.opacity *= 1 - k * 0.4; break;
      case 'whipRight': st.dx -= dirSign * k * W * 0.6; st.fx.push(fxp('directional_blur', { strength: 260 * k, angle: 0 })); st.opacity *= 1 - k * 0.4; break;
      // colour channels split and the layer jumps between a few offsets
      case 'glitch': {
        const step = Math.floor(lt * 24); const r = (n) => { const x = Math.sin(step * 12.9898 + n * 78.233) * 43758.5453; return x - Math.floor(x) - 0.5; };
        st.fx.push(fxp('rgb_split', { amount: 45 * k, angle: r(1) * 360 })); st.dx += r(2) * W * 0.08 * k; st.dy += r(3) * H * 0.03 * k; st.opacity *= 1 - k * k * 0.5; break;
      }
      case 'typewriter': if (clip.kind === 'text') { const n = (clip.text.content || '').length; st.chars = Math.floor(n * (isIn ? p : p)); } else st.opacity *= 1 - k; break;
      default: break;
    }
  };
  apply(clip.animIn, true);
  apply(clip.animOut, false);
  return st;
}

// ---------- text ----------
export const DEFAULT_TEXT = {
  content: 'Your text', font: 'Segoe UI', size: 120, color: '#ffffff', bold: true, italic: false, align: 'center',
  letterSpacing: 0, lineHeight: 1.15, strokeWidth: 0, strokeColor: '#000000',
  shadow: false, shadowColor: '#000000', shadowBlur: 12, shadowX: 4, shadowY: 4,
  bg: false, bgColor: '#000000', bgOpacity: 0.6, bgPadding: 24, bgRadius: 16,
};
export const TEXT_PRESETS = [
  { name: 'Default', style: {} },
  { name: 'Title', style: { content: 'TITLE', font: 'Arial Black', size: 180 } },
  { name: 'Subtitle', style: { content: 'Subtitle text', size: 64, bold: false, bg: true, bgOpacity: 0.55 } },
  { name: 'Outline', style: { content: 'OUTLINE', font: 'Impact', size: 170, color: '#ffde00', strokeWidth: 10, strokeColor: '#000000' } },
  { name: 'Neon', style: { content: 'NEON', font: 'Segoe UI Black', size: 160, color: '#7df9ff' }, effects: [['glow', { radius: 25, intensity: 2.2, threshold: 0, color: '#00e5ff' }]] },
  { name: 'Shadow', style: { content: 'Shadow', size: 140, shadow: true, shadowBlur: 20, shadowX: 8, shadowY: 8, shadowColor: '#000000' } },
  { name: 'Caption', style: { content: 'Caption goes here', font: 'Segoe UI', size: 56, bold: true, bg: true, bgColor: '#000000', bgOpacity: 0.75, bgRadius: 8 } },
  { name: 'Script', style: { content: 'Handwritten', font: 'Segoe Script', size: 110, bold: false, color: '#ffe6f0' } },
  { name: 'Retro', style: { content: 'RETRO', font: 'Impact', size: 170, color: '#ff4fa3', strokeWidth: 6, strokeColor: '#2a0a3a' }, effects: [['long_shadow', { length: 40, color: '#2a0a3a', opacity: 100, fade: false }]] },
  { name: 'Glitch', style: { content: 'GLITCH', font: 'Consolas', size: 150, color: '#ffffff' }, effects: [['rgb_split', { amount: 8 }], ['digital_glitch', { amount: 30 }]] },
];
export const FONTS = ['Segoe UI', 'Segoe UI Black', 'Segoe UI Semibold', 'Arial', 'Arial Black', 'Bahnschrift', 'Calibri', 'Cambria', 'Candara',
  'Comic Sans MS', 'Consolas', 'Constantia', 'Corbel', 'Courier New', 'Franklin Gothic Medium', 'Gabriola', 'Georgia', 'Impact', 'Ink Free',
  'Lucida Console', 'Palatino Linotype', 'Segoe Print', 'Segoe Script', 'Sitka Text', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana'];

// ---------- shapes ----------
export const SHAPES = [
  { type: 'rect', name: 'Rectangle' }, { type: 'roundrect', name: 'Rounded' }, { type: 'ellipse', name: 'Ellipse' },
  { type: 'triangle', name: 'Triangle' }, { type: 'star', name: 'Star' }, { type: 'polygon', name: 'Polygon' },
  { type: 'heart', name: 'Heart' }, { type: 'line', name: 'Line' }, { type: 'ring', name: 'Ring' },
];
export const DEFAULT_SHAPE = { type: 'rect', w: 400, h: 400, fill: '#ff3b5c', fillOn: true, stroke: '#ffffff', strokeWidth: 0, radius: 40, points: 5, inner: 0.45 };

export const BLEND_MODES = ['normal', 'add', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'colorDodge', 'colorBurn', 'hardLight', 'softLight',
  'difference', 'exclusion', 'subtract', 'divide', 'hue', 'saturation', 'color', 'luminosity'];
export const BLEND_LABELS = {
  normal: 'Normal', add: 'Add', multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay', darken: 'Darken', lighten: 'Lighten',
  colorDodge: 'Color dodge', colorBurn: 'Color burn', hardLight: 'Hard light', softLight: 'Soft light', difference: 'Difference',
  exclusion: 'Exclusion', subtract: 'Subtract', divide: 'Divide', hue: 'Hue', saturation: 'Saturation', color: 'Color', luminosity: 'Luminosity',
};
