// Copyright (c) 2026 Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const { contextBridge, ipcRenderer } = require('electron');

let renderListener = null;

ipcRenderer.on('arc:cred-bubble-render', (_ev, payload) => {
  if (typeof renderListener === 'function') {
    try {
      renderListener(payload || null);
    } catch (_err) {}
  }
});

contextBridge.exposeInMainWorld(
  'omniCredentialBubble',
  Object.freeze({
    onRender: (cb) => {
      renderListener = typeof cb === 'function' ? cb : null;
    },
    resolvePrompt: (payload) => ipcRenderer.invoke('arc:vault-resolve-prompt', payload || {}),
    reportHeight: (height) => ipcRenderer.send('arc:cred-bubble-height', { height: Number(height) || 0 }),
    notifyReady: () => ipcRenderer.send('arc:cred-bubble-ready'),
  })
);
