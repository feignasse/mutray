const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('lyr', {
  onData: (cb) => ipcRenderer.on('data', (_e, d) => cb(d)),
  onSync: (cb) => ipcRenderer.on('sync', (_e, s) => cb(s))
});
