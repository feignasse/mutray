const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('popup', { onData: (cb) => ipcRenderer.on('popup-data', (_e, d) => cb(d)) });
