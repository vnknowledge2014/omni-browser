// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('reArcPip', {
  sendAction: (payload) => ipcRenderer.send('arc:pip-hud-action', payload || {}),
  onState: (callback) => {
    const handler = (_event, state) => callback(state || {});
    ipcRenderer.on('arc:pip-hud-state', handler);
    return () => ipcRenderer.removeListener('arc:pip-hud-state', handler);
  },
});
