const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  getLibrary: () => ipcRenderer.invoke('get-library'),
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  rescan: () => ipcRenderer.invoke('rescan'),
  cover: (f) => ipcRenderer.invoke('cover', f),
  onProgress: (cb) => ipcRenderer.on('progress', (_e, n) => cb(n))
});
