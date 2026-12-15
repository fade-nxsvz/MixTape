// The renderer and the exporter reach 3D scenes through here, so three.js loads only when a project has one.
// S3D.render(clip, lt, project, quality) → { canvas } | null · S3D.ready(clip) → Promise (models, pictures, text loaded)
import { emit, state } from './state.js';
import { prop } from './keyframes.js';

export const S3D = { render: null, ready: () => Promise.resolve() };
// A 3D scene layer that looks through the timeline's 3D camera: it is placed by its own 3D settings, so its 2D
// position, scale and rotation are not applied on top (that would move the picture twice).
// Where a scene sits in the timeline's 3D space (timeline camera mode). One scene unit is `scale` px: at the default
// 4.5 units per frame height a 2-unit model is a bit under half the frame tall, seen through the default 3D camera.
export function makePlace(project) { return { x: prop(0), y: prop(Math.round(project.height * 0.12)), z: prop(0), scale: prop(Math.round(project.height / 4.5)) }; }
export const followsTimelineCam = (c) => !!(c && c.kind === 'scene3d' && c.scene && c.scene.camMode === 'timeline');
let loading = null;
export function loadS3D() {
  if (!loading) loading = import('./scene3d.js').then((m) => m.install(S3D)).then(() => emit('time', state.time))
    .catch((e) => { console.error('3D failed to load', e); loading = null; });
  return loading;
}
