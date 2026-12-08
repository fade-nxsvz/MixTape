// The renderer and the exporter reach 3D scenes through here, so three.js loads only when a project has one.
// S3D.render(clip, lt, project, quality) → { canvas } | null · S3D.ready(clip) → Promise (models, pictures, text loaded)
import { emit, state } from './state.js';

export const S3D = { render: null, ready: () => Promise.resolve() };
let loading = null;
export function loadS3D() {
  if (!loading) loading = import('./scene3d.js').then((m) => m.install(S3D)).then(() => emit('time', state.time))
    .catch((e) => { console.error('3D failed to load', e); loading = null; });
  return loading;
}
