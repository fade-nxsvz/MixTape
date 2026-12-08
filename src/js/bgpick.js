// Project background: a colour, or 'transparent' (a checkerboard in the preview, real transparency in
// exports that can store it: MOV / MKV with ProRes 4444, WebM / MKV with VP9).
import { el } from './util.js';

export const BG_PRESETS = [['#000000', 'Black'], ['transparent', 'Transparent'], ['#00b140', 'Green screen'], ['#0047bb', 'Blue screen'], ['#ffffff', 'White']]; // content colour
const KEY = 'mixtape.defaultBg';
export const defaultBg = () => localStorage.getItem(KEY) || '#000000'; // content colour
export const setDefaultBg = (v) => localStorage.setItem(KEY, v);
export const isTransparentBg = (bg) => bg === 'transparent';
export const bgName = (bg) => (BG_PRESETS.find((p) => p[0] === bg) || [bg, `Colour ${bg}`])[1];

// A row of swatches plus a custom colour. onChange(value, final): final is false while a colour is being dragged.
export function bgPicker(value, onChange) {
  const row = el('div', { class: 'bg-pick' });
  let cur = value || '#000000'; // content colour
  const draw = () => {
    row.innerHTML = '';
    for (const [v, name] of BG_PRESETS) {
      row.appendChild(el('button', { class: `bg-sw ${cur === v ? 'active' : ''}`, title: name, onclick: () => { cur = v; onChange(v, true); draw(); } },
        el('span', { class: `sw ${v === 'transparent' ? 'checker' : ''}`, style: v === 'transparent' ? {} : { background: v } }), name));
    }
    const custom = !BG_PRESETS.some((p) => p[0] === cur);
    const inp = el('input', { type: 'color', value: custom ? cur : '#6b4cff' }); // content colour
    inp.addEventListener('input', () => { cur = inp.value; onChange(cur, false); });
    inp.addEventListener('change', () => { cur = inp.value; onChange(cur, true); draw(); });
    row.appendChild(el('label', { class: `bg-sw ${custom ? 'active' : ''}`, title: 'Pick any colour' }, inp, 'Custom'));
  };
  draw();
  return row;
}
