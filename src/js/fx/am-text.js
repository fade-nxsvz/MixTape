// Alight Motion controls for Text. See am.js for how ADAPT / AM_FX work. The code is MixTape's own.
import { BOOL, SEL } from './core.js';
import { ADAPT, AM_FX, N } from './am.js';

const TX = 'Text';
const fx = (id, replaces, name, params, text) => AM_FX.push({ id, replaces, name, cat: TX, only: 'text', params, text });

// Counter: the number in the text, times Multiply, plus Add (keeps the text's decimal places)
fx('am_counter', 'count_up_down', 'Counter', [N('add', 'Add', 0, -100000, 100000, 1), N('multiply', 'Multiply', 1, -2, 2, 0.001)], (P, t) => {
  const s = String(t.content ?? ''); const m = s.match(/-?\d+(?:\.\d+)?/);
  if (!m) return t;
  const dec = (m[0].split('.')[1] || '').length; const v = parseFloat(m[0]) * P.multiply + P.add;
  return { ...t, content: s.slice(0, m.index) + v.toFixed(dec) + s.slice(m.index + m[0].length) };
});

// Text Progress: shows the characters from Start to End (shares of the text), with an optional typing cursor
const CURSORS = ['None', '_', '|', '▌', '█', '▏', '-', '•', '◆'];
fx('am_text_progress', 'text_progress', 'Text Progress',
  [N('start', 'Start', 0, 0, 1, 0.001), N('end', 'End', 1, 0, 1, 0.001), SEL('cursor', 'Cursor', CURSORS), BOOL('blinkCursor', 'Blink cursor')], (P, t, c) => {
    const s = String(t.content ?? ''); const a = Math.round(s.length * Math.min(P.start, P.end)); const b = Math.round(s.length * Math.max(P.start, P.end));
    const k = Math.round(P.cursor); const on = !P.blinkCursor || ((c && c.lt) || 0) % 1 < 0.5;
    return { ...t, content: s.slice(a, b) + (k > 0 && on ? CURSORS[k] : '') };
  });

// Text Spacing: Letter spacing in tenths of the font size, Line spacing as a multiple of the line height
fx('am_text_spacing', 'text_spacing', 'Text Spacing', [N('letterspace', 'Letter spacing', 0, -10, 10), N('linespace', 'Line spacing', 1, 0, 9.999)], (P, t) => ({
  ...t, letterSpacing: (t.letterSpacing || 0) + P.letterspace * (t.size || 100) * 0.1, lineHeight: Math.max(0.05, (t.lineHeight || 1.15) * P.linespace),
}));

ADAPT.timecode = { ui: [BOOL('rel', 'Relative to layer'), BOOL('frames', 'Show frames', true)], to: (P) => ({ source: P.rel ? 1 : 0, format: P.frames ? 0 : 1 }) };
