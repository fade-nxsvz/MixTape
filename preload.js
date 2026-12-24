const { contextBridge, ipcRenderer, webUtils, webFrame } = require('electron');

const inv = (ch, ...a) => ipcRenderer.invoke(ch, ...a);

contextBridge.exposeInMainWorld('api', {
  info: () => inv('app:info'),
  setThemeBg: (t) => inv('app:theme', t),
  setZoom: (f) => webFrame.setZoomFactor(Math.min(1.5, Math.max(0.75, Number(f) || 1))),
  relaunch: () => inv('app:relaunch'),
  setFfmpeg: () => inv('app:setFfmpeg'),
  reveal: (p) => inv('shell:reveal', p),
  pathForFile: (f) => webUtils.getPathForFile(f),

  openMedia: (kind) => inv('media:open', kind),
  probe: (p) => inv('media:probe', p),
  makeProxy: (p) => inv('media:proxy', p),
  makeScrubCopy: (p, short) => inv('media:scrubcopy', p, short),
  scrubCacheInfo: () => inv('media:scrubinfo'),
  clearScrubCache: () => inv('media:scrubclear'),
  setScrubCacheCap: (gb) => inv('media:scrubcap', gb),

  newProjectPath: (name) => inv('project:newPath', name),
  writeProject: (p, json) => inv('project:write', p, json),
  writeProjectClosing: (p, json) => ipcRenderer.sendSync('project:writeClosing', p, json),
  readProject: (p) => inv('project:read', p),
  openProjectDialog: () => inv('project:openDialog'),
  saveAsDialog: (name) => inv('project:saveAsDialog', name),
  listProjects: () => inv('project:list'),
  trashProject: (p) => inv('project:trash', p),

  // plugins (plugins.js): a plugin's page code can only reach "plugin:" channels
  listPlugins: () => inv('plugins:list'),
  pluginPick: (kind) => inv('plugins:pick', kind),
  pluginInstall: (token) => inv('plugins:install', token),
  pluginRemove: (id) => inv('plugins:remove', id),
  pluginFolder: () => inv('plugins:folder'),
  pluginInvoke: (ch, ...a) => (typeof ch === 'string' && ch.startsWith('plugin:') ? inv(ch, ...a) : Promise.reject(new Error('Plugins can only use plugin: channels'))),
  onPlugin: (ch, cb) => {
    if (typeof ch !== 'string' || !ch.startsWith('plugin:')) throw new Error('Plugins can only use plugin: channels');
    const f = (e, ...a) => cb(...a); ipcRenderer.on(ch, f); return () => ipcRenderer.removeListener(ch, f);
  },

  listFonts: () => inv('fonts:list'),
  addFonts: (files) => inv('fonts:add', files),
  pickFonts: () => inv('fonts:pick'),
  openFontsFolder: () => inv('fonts:folder'),

  listSfx: () => inv('sfx:list'),
  saveSfx: (name, data) => inv('sfx:save', name, data),

  listPresets: () => inv('presets:list'),
  savePreset: (p) => inv('presets:save', p),
  deletePreset: (id) => inv('presets:delete', id),
  transitionSample: (name, data) => inv('transitions:sample', name, data),

  sessionLogStart: () => inv('sessionlog:start'),
  sessionLogAppend: (file, lines) => inv('sessionlog:append', file, lines),
  sessionLogFolder: () => inv('sessionlog:folder'),

  encoders: () => inv('export:encoders'),
  pickExportPath: (name, ext) => inv('export:pickPath', name, ext),
  defaultExportPath: (name, ext) => inv('export:defaultPath', name, ext),
  exportStart: (o) => inv('export:start', o),
  exportFrame: (id, data) => inv('export:frame', id, data),
  exportFinish: (id) => inv('export:finish', id),
  exportCancel: (id) => inv('export:cancel', id),

  engineStatus: () => inv('engines:status'),
  engineGpus: () => inv('engines:gpus'),
  bgStatus: () => inv('bg:status'),
  bgInstall: (id) => inv('bg:install', id),
  bgRun: (model, input, quality) => inv('bg:run', { model, input, quality }),
  bgPickImage: () => inv('bg:pickImage'),
  pickLut: () => inv('lut:pick'),
  bgSave: (base, data, suffix) => inv('bg:save', base, data, suffix),
  bgWarm: (id) => inv('bg:warm', id),
  samInstall: () => inv('sam:install'),
  samEncode: (key, input) => inv('sam:encode', { key, input }),
  samDecode: (key, points, box) => inv('sam:decode', { key, points, box }),
  previewRead: (name) => inv('previews:read', name),
  previewWrite: (name, data) => inv('previews:write', name, data),
  previewPrune: (suffix) => inv('previews:prune', suffix),
  setEngineGpu: (v) => inv('engines:setGpu', v),
  gpuInfo: () => inv('app:gpuInfo'),
  locateEngine: (name) => inv('engines:locate', name),
  installEngine: (name) => inv('engines:install', name),
  onEngineProgress: (cb) => { const f = (e, name, p) => cb(name, p); ipcRenderer.on('engines:progress', f); return () => ipcRenderer.removeListener('engines:progress', f); },
  runTool: (id, spec) => inv('tools:run', id, spec),
  cancelTool: (id) => inv('tools:cancel', id),
  plannedTool: (spec) => inv('tools:planned', spec),
  onToolProgress: (cb) => { const f = (e, id, p) => cb(id, p); ipcRenderer.on('tools:progress', f); return () => ipcRenderer.removeListener('tools:progress', f); },
  pickVideo: () => inv('tools:pickVideo'),
  pickOutput: (s) => inv('tools:pickOutput', s),
  openGenerated: () => inv('tools:openGenerated'),
  exists: (p) => inv('fs:exists', p),
  // packs (packs.js): projects and presets shared without their media
  packSaveDialog: (name) => inv('pack:saveDialog', name),
  packOpenDialog: () => inv('pack:openDialog'),
  packWrite: (file, json) => inv('pack:write', file, json),
  packRead: (file) => inv('pack:read', file),
  findMedia: (items, dirs) => inv('media:find', items, dirs),
  locateMedia: (name, type) => inv('media:locate', name, type),

  // Blender files as 3D models (blend.js)
  blendStatus: () => inv('blend:status'),
  blendLocate: () => inv('blend:locate'),
  blendConvert: (file) => inv('blend:convert', file),

  // collaboration (collab.js): media a friend sends goes to Documents\MixTape\Shared media
  collabFileFind: (name, size) => inv('collab:fileFind', name, size),
  collabFileOpen: (name, size) => inv('collab:fileOpen', name, size),
  collabFileWrite: (token, data) => inv('collab:fileWrite', token, data),
  collabFileDone: (token) => inv('collab:fileDone', token),
  collabFileAbort: (token) => inv('collab:fileAbort', token),
  collabSharedFolder: () => inv('collab:sharedFolder'),

  // updates (updater.js)
  updateCheck: (opts) => inv('update:check', opts),
  updateDownload: () => inv('update:download'),
  updateCancel: () => inv('update:cancel'),
  updateInstall: () => inv('update:install'),
  updatePage: () => inv('update:page'),
  updatePrefs: (patch) => inv('update:prefs', patch),
  onUpdateProgress: (fn) => { const h = (e, p) => fn(p); ipcRenderer.on('update:progress', h); return () => ipcRenderer.removeListener('update:progress', h); },

  selftestReport: (r) => inv('selftest:report', r),
  selftestShot: (name) => inv('selftest:shot', name),
  selftestResize: (w, h) => inv('selftest:resize', w, h),
  selftestColour: (f, w, h, matrix, tag) => inv('selftest:colour', f, w, h, matrix, tag),
  selftestSave: (name, data) => inv('selftest:save', name, data),
  selftestAlpha: (file) => inv('selftest:alpha', file),
  beatModelStatus: () => inv('beats:status'),
  beatModelInstall: () => inv('beats:install'),
  beatModelRun: (spect, frames) => inv('beats:run', { spect, frames }),
});
