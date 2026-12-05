'use strict';
// Pont sécurisé : le renderer n'a PAS accès à Node. Il ne dispose que de ces fonctions.
const { contextBridge, ipcRenderer, webFrame } = require('electron');

contextBridge.exposeInMainWorld('immoDB', {
  // — Données —
  loadAll: () => ipcRenderer.invoke('db:loadAll'),
  apply: (changes, by) => ipcRenderer.invoke('db:apply', changes, by),
  // — Cycle de vie : le processus principal demande d'enregistrer avant fermeture/rechargement —
  onFlushRequest: (cb) => {
    ipcRenderer.on('app:flush', async () => {
      try { await cb(); } catch (e) { console.error('flush', e); }
      ipcRenderer.send('app:flushDone');
    });
  },
  appInfo: () => ipcRenderer.invoke('app:info'),
  openSetup: () => ipcRenderer.invoke('app:openSetup'),
  // — Écran de configuration SQL Server —
  setup: {
    state: () => ipcRenderer.invoke('setup:state'),
    test: (cfg) => ipcRenderer.invoke('setup:test', cfg),
    save: (cfg) => ipcRenderer.invoke('setup:save', cfg),
  },
  // — Affichage et Zoom —
  zoom: {
    setFactor: (f) => ipcRenderer.invoke('app:setZoom', f),
    getFactor: () => ipcRenderer.invoke('app:getZoom'),
    zoomIn: () => ipcRenderer.invoke('app:zoomIn'),
    zoomOut: () => ipcRenderer.invoke('app:zoomOut'),
    resetZoom: () => ipcRenderer.invoke('app:resetZoom'),
    onZoomChanged: (cb) => ipcRenderer.on('app:zoomChanged', (_e, z) => cb(z)),
  },
  zoomIn: () => ipcRenderer.invoke('app:zoomIn'),
  zoomOut: () => ipcRenderer.invoke('app:zoomOut'),
  resetZoom: () => ipcRenderer.invoke('app:resetZoom'),
  onZoomChanged: (cb) => ipcRenderer.on('app:zoomChanged', (_e, z) => cb(z)),
});
