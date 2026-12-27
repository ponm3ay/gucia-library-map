'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const subscribe = (channel, callback) => {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('gucia', {
  getState: () => ipcRenderer.invoke('launcher:get-state'),
  start: () => ipcRenderer.invoke('launcher:start'),
  stop: () => ipcRenderer.invoke('launcher:stop'),
  openMap: () => ipcRenderer.invoke('launcher:open-map'),
  savePort: (port) => ipcRenderer.invoke('launcher:save-port', port),
  checkUpdates: () => ipcRenderer.invoke('launcher:check-updates'),
  installUpdate: () => ipcRenderer.invoke('launcher:install-update'),
  openDataFolder: () => ipcRenderer.invoke('launcher:open-data-folder'),
  openExternal: (kind) => ipcRenderer.invoke('launcher:open-external', kind),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  onState: (callback) => subscribe('launcher:state', callback),
  onMaximized: (callback) => subscribe('window:maximized', callback),
});
