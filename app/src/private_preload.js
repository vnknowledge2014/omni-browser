// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel) {
  return (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, ...args) => {
      try {
        callback(...args);
      } catch (_err) {}
    };
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  };
}

const api = Object.freeze({
  platform: process.platform,
  action: (payload) => ipcRenderer.invoke('omni-private:action', payload || {}),
  torGetStatus: () => ipcRenderer.invoke('arc:tor-get-status'),
  torInstallBundle: () => ipcRenderer.invoke('arc:tor-install-bundle'),
  torStart: (opts) => ipcRenderer.invoke('arc:tor-start', opts || {}),
  torNewCircuit: (windowId) => ipcRenderer.invoke('arc:tor-new-circuit', { windowId }),
  torInspectCircuit: () => ipcRenderer.invoke('arc:tor-circuit-info'),
  openWindow: (mode, initialUrl = '') =>
    ipcRenderer.invoke('omni-private:open-window', { mode, initialUrl }),
  suggestBangs: (query) => ipcRenderer.invoke('arc:suggest-bangs', query),
  onState: subscribe('omni-private:state'),
  onFocusUrl: subscribe('omni-private:focus-url'),
  onToast: subscribe('omni-private:toast'),
  onCommand: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, cmdOrObj, payload) => {
      try {
        if (cmdOrObj && typeof cmdOrObj === 'object' && typeof cmdOrObj.cmd === 'string') {
          callback(cmdOrObj.cmd, cmdOrObj.payload);
        } else {
          callback(cmdOrObj, payload);
        }
      } catch (_err) {}
    };
    ipcRenderer.on('arc:command', handler);
    return () => ipcRenderer.removeListener('arc:command', handler);
  },
});

const arcBridge = Object.freeze({
  platform: process.platform,
  windowControl: (action, opts = {}) =>
    ipcRenderer.invoke('arc:window-control', {
      action: String(action || ''),
      ...(opts && typeof opts === 'object' ? opts : {}),
    }),
  copyText: (text) => ipcRenderer.invoke('arc:copy-text', String(text || '')),
  getShieldsStats: (host) => ipcRenderer.invoke('arc:get-shields-stats', String(host || '')),
  setShieldsEnabled: (host, enabled) =>
    ipcRenderer.invoke('arc:set-shields-enabled', { host: String(host || ''), enabled: Boolean(enabled) }),
  getAdblockState: () => ipcRenderer.invoke('arc:adblock-get-state'),
  getAdblockAllowlist: () => ipcRenderer.invoke('arc:adblock-get-allowlist'),
  toggleAdblockSiteAllowlist: (host, enabled) =>
    ipcRenderer.invoke(
      'arc:adblock-toggle-site-allowlist',
      typeof enabled === 'boolean' ? { host: String(host || ''), enabled } : { host: String(host || '') }
    ),
  setYouTubeAdblockEnabled: (enabled) =>
    ipcRenderer.invoke('arc:adblock-set-youtube-enabled', Boolean(enabled)),
  openSettings: (opts) => ipcRenderer.invoke('arc:open-settings', opts || 'general'),
  resolvePermissionPrompt: (payload) =>
    ipcRenderer.invoke('arc:permission-prompt-resolve', payload || {}),
  setOverlayActive: (payload) =>
    ipcRenderer.invoke('arc:set-overlay-active', payload || {}),
  getMediaHardwareTier: (opts) => ipcRenderer.invoke('arc:get-media-hardware-tier', opts || {}),
  getOptimizerState: () => ipcRenderer.invoke('arc:get-optimizer-state'),
  notifySidebarHoverState: (payload) => ipcRenderer.send('arc:sidebar-hover-state', payload || {}),
  onWindowFocus: subscribe('arc:window-focus'),
  onFullscreenChanged: subscribe('arc:fullscreen-changed'),
  onTabEvent: subscribe('arc:tab-event'),
  onDevToolsState: subscribe('arc:devtools-state'),
  onMediaHardwareTierUpdated: subscribe('media:hardware-tier-updated'),
  onOptimizerUpdated: subscribe('arc:optimizer-updated'),
});

contextBridge.exposeInMainWorld('omniPrivate', api);
contextBridge.exposeInMainWorld('arc', arcBridge);
