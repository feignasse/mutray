const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  getLibrary: () => ipcRenderer.invoke('get-library'),
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  rescan: () => ipcRenderer.invoke('rescan'),
  cover: (f) => ipcRenderer.invoke('cover', f),
  audioData: (f) => ipcRenderer.invoke('audio-data', f),
  readTags: (f) => ipcRenderer.invoke('read-tags', f),
  writeTagsBatch: (files, changes, cover) => ipcRenderer.invoke('write-tags-batch', files, changes, cover),
  pickImage: () => ipcRenderer.invoke('pick-image'),
  minimize: () => ipcRenderer.send('win-min'),
  settings: (s) => ipcRenderer.send('settings', s),
  trackChanged: (d) => ipcRenderer.send('track-changed', d),
  onProgress: (cb) => ipcRenderer.on('progress', (_e, n) => cb(n)),
  onVis: (cb) => ipcRenderer.on('vis', (_e, v, fresh) => cb(v, fresh)),
  onToggle: (cb) => ipcRenderer.on('toggle', () => cb()),
  state: (s) => ipcRenderer.send('state', s),
  showWindow: () => ipcRenderer.send('show-window'),
  showInFolder: (f) => ipcRenderer.send('show-in-folder', f),
  openExternal: (url) => ipcRenderer.send('open-external', url),
  quit: () => ipcRenderer.send('quit')
});
