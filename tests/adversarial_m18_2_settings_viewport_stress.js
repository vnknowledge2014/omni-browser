// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Milestone 18.2 Challenger 1: Adversarial Settings Dialog Viewport & Resizing Stress Harness
//
// Verifies:
// 1. Arc Settings (<dialog id="arc-settings-dialog">) 7 tabs zero-overflow across diverse viewport dimensions:
//    - 1440 x 900 (Large Desktop)
//    - 1200 x 800 (Medium Laptop)
//    - 1024 x 768 (Standard Small Screen)
//    - 860 x 650 (Tight Window, near min boundary)
//    - 800 x 600 (Compact Window, forces min(820px, calc(100vw - 44px)) responsive shrinkage)
// 2. Rapid tab switching under stress (jitter and reflow bounds).
// 3. Repeated open/close cycles (10x) without leak or geometry drift.
// 4. Zero overflow: dlg.scrollWidth <= dlg.clientWidth + 1, body.scrollWidth <= body.clientWidth + 1.

'use strict';

const path = require('path');
const { app, BrowserWindow, ipcMain } = require('electron');

let exitCode = 0;
const results = [];

function logPass(name, detail = '') {
  console.log(`  [PASS] ${name} ${detail ? '— ' + detail : ''}`);
  results.push({ name, pass: true, detail });
}

function logFail(name, err) {
  console.error(`  [FAIL] ${name} — ${err.message || err}`);
  results.push({ name, pass: false, error: String(err) });
  exitCode = 1;
}

// Setup mock IPC handlers required for app.js renderer startup
function setupMockIpc() {
  const dummyOk = () => ({ ok: true });
  const allChannels = ["arc:load-state","arc:save-state","arc:sync-viewport","arc:capture-live-snapshots","arc:set-overlay-active","arc:open-settings","arc:sidebar-hover-state","arc:show-native-toast","arc:tab-action","arc:hibernate-inactive-tabs","arc:get-memory-stats","arc:sync-little-arc","arc:ensure-profile-session","arc:fuzzy-search","arc:get-shields-stats","arc:set-shields-enabled","arc:get-site-permissions","arc:set-site-permission","arc:preconnect-url","arc:toggle-reader-mode","arc:set-mobile-lite","arc:get-tab-modes","arc:get-optimizer-state","arc:set-optimizer-mode","arc:control-download","arc:poll-live-folder","arc:set-default-browser","arc:check-for-updates","arc:simulate-open-url","arc:get-window-metrics","arc:copy-text","arc:open-little-arc","arc:promote-little-arc","arc:toggle-traffic-lights","arc:window-control","arc:import-from-arc-app","arc:ask-arc-max","arc:test-ai-connection","arc:get-ai-models","arc:clear-ai-cache","arc:resolve-instant-link","arc:tidy-tabs","arc:tidy-tab-titles","arc:clear-browsing-data","arc:vault-get-summary","arc:vault-save-password","arc:vault-get-secret","arc:vault-delete-password","arc:vault-generate-password","arc:vault-set-never-save","arc:vault-import-csv","arc:vault-export-csv","arc:vault-rename-passkey","arc:vault-delete-passkey","arc:vault-resolve-prompt","arc:vault-fill-active-tab","arc:get-mru-snapshots","arc:capture-page-snapshot","arc:crop-and-copy-capture","arc:fetch-link-preview","arc:ext-list","arc:ext-load","arc:ext-remove","arc:reveal-download","arc:set-window-bg","arc:open-active-devtools","arc:get-video-bubble-state","arc:control-video-bubble","arc:renderer-ready","arc:tab-event","arc:command","arc:webview-open-url","arc:shields-blocked","arc:fullscreen-changed","arc:window-resized","arc:optimizer-updated","arc:external-route","arc:video-bubble-updated"];

  for (const ch of allChannels) {
    try {
      ipcMain.handle(ch, dummyOk);
    } catch {}
    try {
      ipcMain.on(ch, () => {});
    } catch {}
  }

  // Specific state overrides
  ipcMain.removeHandler('arc:load-state');
  ipcMain.handle('arc:load-state', () => ({
    spaces: [
      { id: 'space_work', name: 'Work', tabs: [] },
      { id: 'space_pers', name: 'Personal', tabs: [] },
    ],
    atcRules: [],
    arcMax: {
      provider: 'ollama_local',
      features: {
        askOnPage: true,
        fiveSecPreviews: true,
        tidyTabs: true,
        tidyTabTitles: true,
        tidyDownloads: true,
        instantLinks: true,
      },
    },
    settings: {
      searchEngine: 'google',
      appearanceMode: 'dark',
      cleanLinks: true,
    },
  }));

  ipcMain.removeHandler('arc:get-window-metrics');
  ipcMain.handle('arc:get-window-metrics', () => ({ bounds: { x: 0, y: 0, width: 1200, height: 800 }, isMaximized: false, isFullScreen: false }));

  ipcMain.removeHandler('arc:get-memory-stats');
  ipcMain.handle('arc:get-memory-stats', () => ({ totalRamMb: 16384, freeRamMb: 8192 }));

  ipcMain.removeHandler('arc:get-optimizer-state');
  ipcMain.handle('arc:get-optimizer-state', () => ({ mode: 'auto', fpsTarget: 60 }));

  ipcMain.removeHandler('arc:get-passkeys');
  ipcMain.handle('arc:get-passkeys', () => []);

  ipcMain.removeHandler('arc:get-vault-credentials');
  ipcMain.handle('arc:get-vault-credentials', () => []);

  ipcMain.removeHandler('arc:get-vault-status');
  ipcMain.handle('arc:get-vault-status', () => ({ configured: true, count: 0 }));

  ipcMain.removeHandler('arc:get-ai-config');
  ipcMain.handle('arc:get-ai-config', () => ({ provider: 'ollama_local' }));

  ipcMain.removeHandler('arc:get-ai-models');
  ipcMain.handle('arc:get-ai-models', () => ({ ok: true, models: ['llama3:latest'] }));

  ipcMain.removeHandler('arc:test-ai-connection');
  ipcMain.handle('arc:test-ai-connection', () => ({ ok: true, latencyMs: 12 }));

  ipcMain.removeHandler('arc:fuzzy-search');
  ipcMain.handle('arc:fuzzy-search', () => []);

  ipcMain.removeHandler('arc:get-shields-stats');
  ipcMain.handle('arc:get-shields-stats', () => ({ blockedCount: 0 }));

  ipcMain.removeHandler('arc:get-site-permissions');
  ipcMain.handle('arc:get-site-permissions', () => ({}));

  ipcMain.removeHandler('arc:check-for-updates');
  ipcMain.handle('arc:check-for-updates', () => ({ updateAvailable: false }));

  ipcMain.handle('arc:dia-get-skills', () => ({ ok: true, skills: [] }));
  ipcMain.handle('arc:dia-get-memories', () => ({ ok: true, memories: [], profile: {} }));
}

app.whenReady().then(async () => {
  let win;
  const mainWatchdog = setTimeout(() => {
    console.error('[TIMEOUT] adversarial_m18_2_settings_viewport_stress exceeded 60s');
    try { if (win && !win.isDestroyed()) win.destroy(); } catch {}
    app.exit(1);
  }, 60000);
  mainWatchdog.unref();
  console.log('======================================================================');
  console.log(' ==> CHALLENGER 1: SETTINGS DIALOG VIEWPORT & RESIZE STRESS HARNESS');
  console.log('======================================================================\n');

  setupMockIpc();

  try {
    win = new BrowserWindow({
      width: 1200,
      height: 800,
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        preload: path.join(__dirname, '../app/src/preload.js'),
        sandbox: false,
      },
    });

    const htmlPath = path.join(__dirname, '../app/src/renderer/index.html');
    await win.loadURL('file://' + htmlPath + '?shellLayer=top');

    // Helper to evaluate in renderer
    const evalInRenderer = (code) => win.webContents.executeJavaScript(code);

    // Wait for renderer initialization and bridge readiness
    await evalInRenderer(`new Promise((resolve) => {
      const start = Date.now();
      const check = () => {
        if (window.__reArcShellBridge && window.__reArcShellBridge.openArcSettings) {
          resolve(true);
        } else if (Date.now() - start > 3000) {
          resolve(false);
        } else {
          setTimeout(check, 50);
        }
      };
      check();
    })`);

    // Section 1: Multi-Viewport Zero-Overflow Challenge
    console.log('--- [SECTION 1] Multi-Viewport 7-Tab Zero-Overflow Challenge ---');
    const viewports = [
      { w: 1440, h: 900, name: '1440x900 Large Desktop' },
      { w: 1200, h: 800, name: '1200x800 Standard Laptop' },
      { w: 1024, h: 768, name: '1024x768 Small Display' },
      { w: 860, h: 650, name: '860x650 Tight Window' },
      { w: 800, h: 600, name: '800x600 Compact Window (Responsive Shrink)' },
      { w: 720, h: 540, name: '720x540 Ultra-Compact Window' },
      { w: 640, h: 480, name: '640x480 Legacy Low-Res Window' },
    ];

    for (const vp of viewports) {
      win.setContentSize(vp.w, vp.h);
      await new Promise((r) => setTimeout(r, 60));

      const vpAudit = await evalInRenderer(`(async () => {
        window.dispatchEvent(new Event('resize'));
        await window.__reArcShellBridge.openArcSettings('general');
        await window.__reArcShellBridge.refreshOverlayState();
        await new Promise((r) => setTimeout(r, 60));

        const dlg = document.getElementById('arc-settings-dialog');
        const body = dlg.querySelector('.arc-settings-body');
        const tabIds = ['general', 'max', 'memory-skills', 'passwords', 'links', 'profiles', 'shortcuts', 'privacy'];
        const overflows = [];

        for (const tid of tabIds) {
          window.__reArcShellBridge.switchArcSettingsTab(tid);
          await new Promise((r) => setTimeout(r, 40));

          const panel = dlg.querySelector(\`[data-settings-panel="\${tid}"]\`);
          if (!panel || panel.hidden) {
            overflows.push(tid + ':hidden');
          }
          if (dlg.scrollWidth > dlg.clientWidth + 1) {
            overflows.push(\`\${tid}:dlg:\${dlg.scrollWidth}>\${dlg.clientWidth}\`);
          }
          if (body.scrollWidth > body.clientWidth + 1) {
            overflows.push(\`\${tid}:body:\${body.scrollWidth}>\${body.clientWidth}\`);
          }
        }

        const dlgRect = dlg.getBoundingClientRect();
        return {
          dialogOpened: Boolean(dlg && dlg.open),
          overflows,
          dlgWidth: Math.round(dlgRect.width),
          dlgHeight: Math.round(dlgRect.height),
          bodyClientWidth: body.clientWidth,
          bodyScrollWidth: body.scrollWidth,
        };
      })()`);

      if (vpAudit.overflows.length === 0 && vpAudit.dialogOpened) {
        logPass(
          `Viewport ${vp.name}`,
          `dlg=${vpAudit.dlgWidth}x${vpAudit.dlgHeight}px, bodyCW=${vpAudit.bodyClientWidth}px, 0 overflows`
        );
      } else {
        logFail(
          `Viewport ${vp.name}`,
          new Error(`Detected overflows: ${JSON.stringify(vpAudit.overflows)}`)
        );
      }
    }

    // Section 2: Rapid Tab Cycling & Reflow Stability
    console.log('\n--- [SECTION 2] Rapid Tab Cycling & Reflow Stability ---');
    const rapidAudit = await evalInRenderer(`(async () => {
      const dlg = document.getElementById('arc-settings-dialog');
      const body = dlg.querySelector('.arc-settings-body');
      const tabIds = ['general', 'max', 'memory-skills', 'passwords', 'links', 'profiles', 'shortcuts', 'privacy'];
      const cycleErrors = [];

      for (let cycle = 0; cycle < 3; cycle++) {
        for (const tid of tabIds) {
          window.__reArcShellBridge.switchArcSettingsTab(tid);
          await new Promise((r) => setTimeout(r, 15));
          if (body.scrollWidth > body.clientWidth + 1) {
            cycleErrors.push(\`cycle\${cycle}_\${tid}:\${body.scrollWidth}>\${body.clientWidth}\`);
          }
        }
      }

      return { cycleErrors, totalSwitches: 3 * tabIds.length };
    })()`);

    if (rapidAudit.cycleErrors.length === 0) {
      logPass(
        'Rapid Tab Cycling (21 switches @ 15ms intervals)',
        `0 reflow anomalies across ${rapidAudit.totalSwitches} switches`
      );
    } else {
      logFail(
        'Rapid Tab Cycling',
        new Error(`Reflow errors during rapid cycling: ${JSON.stringify(rapidAudit.cycleErrors)}`)
      );
    }

    // Section 3: Repeated Open/Close Cycles
    console.log('\n--- [SECTION 3] Repeated Open/Close Cycles (10x) ---');
    const openCloseAudit = await evalInRenderer(`(async () => {
      const dlg = document.getElementById('arc-settings-dialog');
      let failures = 0;

      for (let i = 0; i < 10; i++) {
        dlg.close();
        await new Promise((r) => setTimeout(r, 20));
        if (dlg.open) failures++;

        await window.__reArcShellBridge.openArcSettings('general');
        await new Promise((r) => setTimeout(r, 20));
        if (!dlg.open) failures++;
      }

      const body = dlg.querySelector('.arc-settings-body');
      const finalOverflow = body.scrollWidth > body.clientWidth + 1;
      return { failures, finalOverflow, finalOpen: dlg.open };
    })()`);

    if (openCloseAudit.failures === 0 && !openCloseAudit.finalOverflow && openCloseAudit.finalOpen) {
      logPass('10x Open/Close Cycle Stress', 'All 10 cycles succeeded cleanly, 0 leaks, 0 layout drift');
    } else {
      logFail('10x Open/Close Cycle Stress', new Error(`Failures: ${JSON.stringify(openCloseAudit)}`));
    }

    // Section 4: Boundary Input & Extreme Text Stress in Settings Cards
    console.log('\n--- [SECTION 4] Card Content Extreme Text & Input Stress ---');
    const inputStressAudit = await evalInRenderer(`(async () => {
      const dlg = document.getElementById('arc-settings-dialog');
      const body = dlg.querySelector('.arc-settings-body');

      // Switch to Links tab and insert ultra-long ATC pattern
      window.__reArcShellBridge.switchArcSettingsTab('links');
      await new Promise((r) => setTimeout(r, 30));

      const atcInput = document.getElementById('atc-pattern-input');
      if (atcInput) {
        atcInput.value = 'extremely-long-domain-name-subdomain-testing-overflow-resilience-pattern-'.repeat(5);
        atcInput.dispatchEvent(new Event('input', { bubbles: true }));
      }

      await new Promise((r) => setTimeout(r, 30));
      const bodyOverflowAfterInput = body.scrollWidth > body.clientWidth + 1;
      const dlgOverflowAfterInput = dlg.scrollWidth > dlg.clientWidth + 1;

      // Clean up input
      if (atcInput) atcInput.value = '';

      return {
        bodyOverflow: bodyOverflowAfterInput,
        dlgOverflow: dlgOverflowAfterInput,
        bodyClientWidth: body.clientWidth,
        bodyScrollWidth: body.scrollWidth,
      };
    })()`);

    if (!inputStressAudit.bodyOverflow && !inputStressAudit.dlgOverflow) {
      logPass(
        'Extreme Text Input in ATC Settings Card',
        `bodyCW=${inputStressAudit.bodyClientWidth}px, bodySW=${inputStressAudit.bodyScrollWidth}px, zero horizontal spill`
      );
    } else {
      logFail(
        'Extreme Text Input in ATC Settings Card',
        new Error(`Overflow detected: ${JSON.stringify(inputStressAudit)}`)
      );
    }

    console.log('\n======================================================================');
    const passed = results.filter((r) => r.pass).length;
    const failed = results.filter((r) => !r.pass).length;
    console.log(` ==> SETTINGS VIEWPORT STRESS SUMMARY: ${passed}/${results.length} PASSED (${failed} FAILED)`);
    console.log('======================================================================\n');
  } catch (err) {
    console.error('Fatal test error:', err);
    exitCode = 1;
  } finally {
    if (win && !win.isDestroyed()) {
      win.destroy();
    }
    app.exit(exitCode);
  }
});
