'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (fn) => {
  const handler = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('headroom', {
  platform: process.platform,
  state: () => ipcRenderer.invoke('state'),
  connect: (id, key, label) => ipcRenderer.invoke('connect', id, key, label),
  rename: (id, label) => ipcRenderer.invoke('rename', id, label),
  disconnect: (id) => ipcRenderer.invoke('disconnect', id),
  refresh: () => ipcRenderer.invoke('refresh'),
  setSetting: (key, value) => ipcRenderer.invoke('set-setting', key, value),
  finishOnboarding: () => ipcRenderer.invoke('finish-onboarding'),
  openExternal: (url) => ipcRenderer.send('open-external', url),
  showPanel: (view) => ipcRenderer.send('show-panel', view),
  hidePanel: () => ipcRenderer.send('hide-panel'),
  quit: () => ipcRenderer.send('quit'),
  widgetHeight: (h) => ipcRenderer.send('widget-height', h),
  widgetMenu: () => ipcRenderer.send('widget-menu'),
  onSnapshot: on('snapshot'),
  onState: on('state'),
  onNavigate: on('navigate'),
});
