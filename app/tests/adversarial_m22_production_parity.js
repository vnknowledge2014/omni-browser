#!/usr/bin/env node
// Copyright (c) 2026 Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

/**
 * ============================================================================
 * Phase 22 Adversarial & Production Parity Verification Suite (Packages A + B)
 * A1: Unified Arc Sync + Import (sanitized state + shields + extensions)
 * A2: Single #arc-settings-dialog Gateway (zero duplicate #max-settings-dialog)
 * A3: Private / Tor Window Parity (dark surface, DevTools, Find, Zoom, Print, !bangs)
 * A4: De-duplicated Popovers (#site-control-popover, #space-menu-popover, Omni Hub)
 * A5: Folder & Cross-Space Drag-and-Drop + Cycle Guard + Container Type Preservation
 * A6: Native Menus (New Window ⌘N, Save Page ⌥⌘S, View Source ⌥⌘U, Spaces Ctrl+1..9) & Zero Legacy Brand Prompts
 * B1: Non-blocking Site Permission Request Card (popover="manual", fail-closed 25s timer)
 * B2: Multi-window Normal WorkspaceWindowManager Lifecycle
 * B3: Docked DevTools Strip & Floating-Sidebar Layering
 * B4: Chrome Extensions (.crx / .zip Zip-Slip guard, metadata, enable/disable, popup)
 * B5: Helium !bangs Router (prefix, suffix, internal !ai, DDG fallback, URL bypass)
 * ============================================================================
 */

const assert = require('node:assert');
const crypto = require('node:crypto');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const { performance } = require('node:perf_hooks');

const APP_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(APP_DIR, 'src');

const bangRouter = require(path.join(SRC_DIR, 'bang_router'));
const crxUnpacker = require(path.join(SRC_DIR, 'crx_unpacker'));
const { PrivateTorWindowManager } = require(path.join(SRC_DIR, 'private_tor_manager'));
const { WorkspaceWindowManager } = require(path.join(SRC_DIR, 'workspace_window_manager'));

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;
const failures = [];

async function test(name, fn) {
  totalTests++;
  const t0 = performance.now();
  try {
    await fn();
    passedTests++;
    const dt = (performance.now() - t0).toFixed(1);
    console.log(`  [PASS] #${totalTests}: ${name} (${dt}ms)`);
  } catch (err) {
    failedTests++;
    const dt = (performance.now() - t0).toFixed(1);
    console.error(`  [FAIL] #${totalTests}: ${name} (${dt}ms)`);
    console.error(`         ${err.message}`);
    failures.push({ name, error: err });
  }
}

function section(title) {
  console.log('\n======================================================================');
  console.log(` ==> [SECTION] ${title}`);
  console.log('======================================================================');
}

function readSrc(relPath) {
  return fs.readFileSync(path.join(SRC_DIR, relPath), 'utf8');
}

/**
 * Extract balanced top-level function source starting from its signature marker.
 */
function extractFunctionSource(source, marker) {
  const start = source.indexOf(marker);
  if (start === -1) {
    throw new Error(`Function marker not found: ${marker}`);
  }
  let openBrace = -1;
  let parenDepth = 0;
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;

  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inSingle) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '`') inTemplate = false;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }

    if (openBrace === -1) {
      if (ch === '(') parenDepth++;
      else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
      else if (ch === '{' && parenDepth === 0) {
        openBrace = i;
        depth = 1;
      }
      continue;
    }

    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  if (openBrace === -1) {
    throw new Error(`Opening brace not found for: ${marker}`);
  }
  throw new Error(`Unbalanced braces for: ${marker}`);
}

/**
 * Build a minimal valid uncompressed ZIP buffer in-memory for testing CRX2/CRX3/ZIP unpacking.
 */
function buildStoredZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data || ''), 'utf8');
    const crc = zlib.crc32 ? zlib.crc32(dataBuf) >>> 0 : 0;

    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(0, 8); // store method 0
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(dataBuf.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    nameBuf.copy(lfh, 30);

    localParts.push(lfh, dataBuf);

    const cdh = Buffer.alloc(46 + nameBuf.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(0, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(dataBuf.length, 20);
    cdh.writeUInt32LE(dataBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);
    nameBuf.copy(cdh, 46);
    centralParts.push(cdh);

    offset += lfh.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function wrapZipAsCrx3(zipBuf, headerBytes = 32) {
  const prefix = Buffer.alloc(12 + headerBytes);
  prefix.write('Cr24', 0, 'ascii');
  prefix.writeUInt32LE(3, 4);
  prefix.writeUInt32LE(headerBytes, 8);
  return Buffer.concat([prefix, zipBuf]);
}

function wrapZipAsCrx2(zipBuf, keyLen = 16, sigLen = 16) {
  const prefix = Buffer.alloc(16 + keyLen + sigLen);
  prefix.write('Cr24', 0, 'ascii');
  prefix.writeUInt32LE(2, 4);
  prefix.writeUInt32LE(keyLen, 8);
  prefix.writeUInt32LE(sigLen, 12);
  return Buffer.concat([prefix, zipBuf]);
}

function createElectronWindowDoubles() {
  let nextWcId = 500;
  const createdWindows = [];
  const createdViews = [];

  class FakeWebContents extends EventEmitter {
    constructor() {
      super();
      this.id = nextWcId++;
      this._destroyed = false;
      this._url = 'about:blank';
      this._zoom = 1;
      this._devToolsTarget = null;
      this.sentMessages = [];
      this.printed = false;
      this.findCalls = [];
      this.stopFindCalls = [];
    }
    isDestroyed() { return this._destroyed; }
    getURL() { return this._url; }
    setZoomFactor(z) { this._zoom = z; }
    getZoomFactor() { return this._zoom; }
    setDevToolsWebContents(dtWc) { this._devToolsTarget = dtWc; }
    openDevTools() {}
    closeDevTools() { this._devToolsTarget = null; }
    findInPage(q, opts) { this.findCalls.push({ q, opts }); }
    stopFindInPage(act) { this.stopFindCalls.push(act); }
    print(_opts, cb) { this.printed = true; if (typeof cb === 'function') cb(true); }
    send(ch, ...args) { this.sentMessages.push({ ch, args }); }
    async loadURL(url) {
      this._url = url;
      this.emit('did-finish-load');
    }
    reload() {}
    reloadIgnoringCache() {}
    goBack() {}
    goForward() {}
    canGoBack() { return false; }
    canGoForward() { return false; }
    focus() {}
    setWindowOpenHandler() {}
    setAudioMuted() {}
    getTitle() { return 'Test Page'; }
  }

  class FakeWebContentsView {
    constructor(opts = {}) {
      this.opts = opts;
      this.webContents = new FakeWebContents();
      this.bounds = { x: 0, y: 0, width: 800, height: 600 };
      this.visible = true;
      this.bgColor = '';
      createdViews.push(this);
    }
    setBounds(b) { this.bounds = b; }
    setVisible(v) { this.visible = Boolean(v); }
    setBackgroundColor(c) { this.bgColor = c; }
  }

  class FakeBrowserWindow extends EventEmitter {
    constructor(opts = {}) {
      super();
      this.opts = opts;
      this.webContents = new FakeWebContents();
      this._destroyed = false;
      this._size = [opts.width || 1200, opts.height || 800];
      this.children = [];
      this.contentView = {
        addChildView: (v) => {
          this.children.push(v);
        },
        removeChildView: (v) => {
          this.children = this.children.filter((c) => c !== v);
        },
      };
      createdWindows.push(this);
    }
    isDestroyed() { return this._destroyed; }
    getContentSize() { return [...this._size]; }
    focus() {}
    async loadFile(filePath, opts = {}) {
      this.loadedFile = { filePath, opts };
    }
    close() {
      this.destroy();
    }
    destroy() {
      if (this._destroyed) return;
      this._destroyed = true;
      this.webContents._destroyed = true;
      for (const c of this.children) {
        if (c?.webContents) c.webContents._destroyed = true;
      }
      this.emit('closed');
    }
  }

  const sessions = new Map();
  const fakeSession = {
    fromPartition(part) {
      if (!sessions.has(part)) {
        sessions.set(part, {
          partition: part,
          proxy: null,
          cleared: false,
          webRequest: {
            onHeadersReceived() {},
            onBeforeRequest() {},
          },
          async setProxy(cfg) { this.proxy = cfg; },
          async clearStorageData() { this.cleared = true; },
          async clearCache() {},
        });
      }
      return sessions.get(part);
    },
  };

  return {
    BrowserWindow: FakeBrowserWindow,
    WebContentsView: FakeWebContentsView,
    session: fakeSession,
    createdWindows,
    createdViews,
    sessions,
  };
}

(async () => {
  const indexHtml = readSrc('renderer/index.html');
  const appJs = readSrc('renderer/app.js');
  const mainJs = readSrc('main.js');
  const privHtml = readSrc('renderer/omni_private.html');
  const wsHtml = readSrc('renderer/omni_workspace.html');

  // =========================================================================
  section('1. Package A (A1, A2, A4, A6): Unified UI, Sync Sanitization, Native Menus & Copy Hygiene');
  // =========================================================================

  await test('A2: Duplicate #max-settings-dialog and #btn-open-max-settings removed; #btn-space-options avoids commandfor+popovertarget clash', async () => {
    assert(!indexHtml.includes('id="max-settings-dialog"'), 'Duplicate #max-settings-dialog must not exist');
    assert(!indexHtml.includes('id="btn-open-max-settings"'), 'Duplicate #btn-open-max-settings must not exist');
    assert(!appJs.includes('btnOpenMaxSettings'), 'Dead btnOpenMaxSettings ref must not exist in app.js');
    assert(!appJs.includes('maxSettingsDialog'), 'Dead maxSettingsDialog ref must not exist in app.js');

    const spaceBtnMatch = indexHtml.match(/<button[^>]*id="btn-space-options"[^>]*>/);
    assert(spaceBtnMatch, '#btn-space-options button must exist');
    assert(spaceBtnMatch[0].includes('popovertarget="space-menu-popover"'), '#btn-space-options must declare popovertarget');
    assert(!spaceBtnMatch[0].includes('commandfor='), '#btn-space-options must not double-bind commandfor with popovertarget');
  });

  await test('A4: Site Control Popover, Space Menu Popover, and Omni Hub are cleanly de-duplicated', async () => {
    const sccBlock = indexHtml.slice(
      indexHtml.indexOf('id="site-control-popover"'),
      indexHtml.indexOf('id="boosts-popover"')
    );
    assert(sccBlock.includes('id="scc-memory-label"'), 'Site Control Popover must keep memory label');
    assert(
      sccBlock.includes('class="scc-disclosures-group"') && sccBlock.includes('name="scc-accordion"'),
      'Site Control Popover must keep advanced shields accordion'
    );
    for (const removedId of ['scc-btn-split', 'scc-btn-capture', 'scc-btn-ask-ai', 'scc-btn-peek', 'scc-btn-extensions']) {
      assert(!sccBlock.includes(removedId), `Duplicate action ${removedId} must be pruned from Site Control Popover`);
    }

    const spaceMenuBlock = indexHtml.slice(
      indexHtml.indexOf('id="space-menu-popover"'),
      indexHtml.indexOf('id="library-popover"')
    );
    assert(spaceMenuBlock.includes('id="btn-open-arc-settings-space"'), 'Space menu must keep single Settings entry');
    assert(!spaceMenuBlock.includes('btn-open-extensions-from-space'), 'Duplicate Extensions button must be removed from Space menu');
    assert(indexHtml.includes('id="omni-hub-new-win"'), 'Omni Hub must include New Workspace Window trigger');
  });

  await test('A1: arc:sync-from-arc-app and arc:import-from-arc-app unify through commitImportedArcSpaces + buildRendererSafeStateClone', async () => {
    const commitFn = extractFunctionSource(mainJs, 'const commitImportedArcSpaces =');
    assert(commitFn.includes('buildRendererSafeStateClone('), 'commitImportedArcSpaces must return buildRendererSafeStateClone');
    assert(commitFn.includes('attachToProfileSession'), 'commitImportedArcSpaces must attach shields per imported profile');
    assert(
      commitFn.includes('importedExtDirs') && commitFn.includes('loadExtension('),
      'commitImportedArcSpaces must load imported extensions cleanly'
    );

    const syncHandlerStart = mainJs.indexOf("ipcMain.handle('arc:sync-from-arc-app'");
    const importHandlerStart = mainJs.indexOf("ipcMain.handle('arc:import-from-arc-app'");
    assert(syncHandlerStart !== -1 && importHandlerStart !== -1, 'Both Arc sync & import IPC handlers must exist');
    const syncSlice = mainJs.slice(syncHandlerStart, importHandlerStart + 700);
    const callCount = (syncSlice.match(/commitImportedArcSpaces\(/g) || []).length;
    assert.strictEqual(callCount, 2, 'Both arc:sync-from-arc-app and arc:import-from-arc-app must invoke commitImportedArcSpaces');
  });

  await test('A6: Native Application Menu shortcuts & zero stale Re-Arc / Arc Max user-facing prompts', async () => {
    assert(mainJs.includes("label: 'New Window'") && mainJs.includes("accelerator: 'CmdOrCtrl+N'"), 'File -> New Window (CmdOrCtrl+N) missing');
    assert(mainJs.includes("label: 'Save Page As…'") && mainJs.includes("accelerator: 'CmdOrCtrl+Alt+S'"), 'File -> Save Page As (CmdOrCtrl+Alt+S) missing');
    assert(mainJs.includes("label: 'View Page Source'") && mainJs.includes("accelerator: 'CmdOrCtrl+Alt+U'"), 'Developer -> View Page Source missing');
    assert(mainJs.includes("label: 'Cycle Docked DevTools Position'") && mainJs.includes("accelerator: 'CmdOrCtrl+Alt+J'"), 'Cycle Docked DevTools Position missing');
    assert(
      mainJs.includes('`Ctrl+${i + 1}`') || mainJs.includes('`Ctrl+${n}`'),
      'Explicit Ctrl+1..9 Space menu accelerators missing'
    );

    assert(!mainJs.includes('You are Arc Max'), 'AI system prompt must not say "You are Arc Max"');
    assert(!mainJs.includes('Welcome to Re-Arc'), 'Must not contain user-facing Re-Arc welcome strings');
    assert(
      !appJs.includes('"Re-Arc"') && !appJs.includes("'Re-Arc'") && !appJs.includes('"Arc Max"') && !appJs.includes("'Arc Max'"),
      'app.js runtime UI literals must use Omni Browser / Omni AI branding'
    );
  });

  // =========================================================================
  section('2. Package A3: Private & Tor Window Parity (Dark BG, DevTools, Zoom, Find, Print, !Bangs)');
  // =========================================================================

  await test('A3: omni_private.html has Find Bar, DevTools controls, and !bang placeholder + PrivateTorWindowManager parity actions', async () => {
    assert(privHtml.includes('#151426') && privHtml.includes('#170f23'), 'Private/Tor CSS dark canvas colors missing');
    assert(privHtml.includes('id="find-row"') && privHtml.includes('id="btn-devtools"'), 'Private window Find Bar / DevTools button missing');
    assert(privHtml.includes('!bang'), 'Private window omnibox placeholder should advertise !bang shortcuts');
    assert(
      !privHtml.includes('reportChromeHeight') && privHtml.includes('syncChromeHeight()'),
      'Private window Find Bar toggle must call defined syncChromeHeight()'
    );

    const { BrowserWindow, WebContentsView, session } = createElectronWindowDoubles();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-priv-m22-'));
    try {
      const mgr = new PrivateTorWindowManager({
        userDataDir: tmpDir,
        BrowserWindow,
        WebContentsView,
        session,
        webPreloadPath: path.join(SRC_DIR, 'web_preload.js'),
        privatePreloadPath: path.join(SRC_DIR, 'private_preload.js'),
        privateHtmlPath: path.join(SRC_DIR, 'renderer/omni_private.html'),
        isHiddenTestMode: true,
      });

      const state = await mgr.openWindow({ mode: 'private', initialUrl: 'https://example.org' });
      assert(state.windowId && state.partition.startsWith('private-mem-'), 'Private window must spawn ephemeral RAM partition');
      const rec = mgr.windows.get(state.windowId);
      const wc = rec.tabs[0].view.webContents;

      const zIn = await mgr.handleExtraAction(state.windowId, 'zoom', { zoomAction: 'zoom-in' });
      assert.strictEqual(zIn.ok, true, 'zoom-in action must succeed');
      assert.strictEqual(mgr._buildStatePayload(rec).zoomPercent, 110, 'zoom-in must increment zoom to 110%');
      const zReset = await mgr.handleExtraAction(state.windowId, 'zoom', { zoomAction: 'zoom-reset' });
      assert.strictEqual(zReset.ok, true, 'zoom-reset action must succeed');
      assert.strictEqual(mgr._buildStatePayload(rec).zoomPercent, 100, 'zoom-reset must restore 100%');

      await mgr.handleExtraAction(state.windowId, 'find-in-page', { text: 'privacy' });
      assert.strictEqual(wc.findCalls[0].q, 'privacy', 'find action must drive wc.findInPage');
      await mgr.handleExtraAction(state.windowId, 'stop-find');
      assert.strictEqual(wc.stopFindCalls[0], 'clearSelection', 'stop-find must clear selection');

      await mgr.handleExtraAction(state.windowId, 'devtools-mode', { mode: 'right' });
      assert.strictEqual(rec.dtMode, 'right', 'DevTools must dock to right in Private window');
      await mgr.handleExtraAction(state.windowId, 'devtools-mode', { mode: 'bottom' });
      assert.strictEqual(rec.dtMode, 'bottom', 'DevTools must switch dock to bottom in Private window');

      await mgr.handleExtraAction(state.windowId, 'print-page');
      assert.strictEqual(wc.printed, true, 'print-page must trigger wc.print');

      assert.strictEqual(await mgr.dispatchMenuCommand(state.windowId, 'find-in-page'), true);
      assert(rec.win.webContents.sentMessages.some((m) => m.ch === 'arc:command' && m.args[0] === 'find'));
      assert.strictEqual(await mgr.dispatchMenuCommand(state.windowId, 'toggle-docked-devtools'), true);
      assert.strictEqual(rec.dtMode, 'right', 'toggle-docked-devtools must cycle bottom -> right in Private window');
      assert.strictEqual(await mgr.dispatchMenuCommand(state.windowId, 'reload-page'), true);

      const navigated = mgr._normalizeNavigateInput('!w onion routing', 'private');
      assert.strictEqual(navigated, 'https://en.wikipedia.org/wiki/Special:Search?search=onion%20routing');

      await mgr.shutdownAll();
      assert.strictEqual(mgr.windows.size, 0, 'shutdownAll must burn and destroy all ephemeral windows');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // =========================================================================
  section('3. Package A5: Folder DND Preservation, Cycle Guard & Cross-Space Drop');
  // =========================================================================

  await test('A5: Real app.js DND logic prevents folder cycles, preserves folder/live_folder/split types, and moves items cross-Space', async () => {
    const helperCode = [
      extractFunctionSource(appJs, 'function findFolderInNodesRecursive('),
      extractFunctionSource(appJs, 'function findContainerOrTabInNodesRecursive('),
      extractFunctionSource(appJs, 'function isNodeInsideSubtree('),
      extractFunctionSource(appJs, 'function removeNodeFromTreeRecursive('),
      extractFunctionSource(appJs, 'function collectLeafTabIdsFromNode('),
      extractFunctionSource(appJs, 'function moveSidebarItemToSpace('),
      extractFunctionSource(appJs, 'function moveSidebarTabByDrop('),
    ].join('\n\n');

    const closedTabs = [];
    const toasts = [];
    let saveCount = 0;

    const appState = {
      activeSpaceId: 'sp_work',
      lockedSpaces: ['sp_locked'],
      favoritesByProfile: { work: [{ id: 'fav_1', title: 'Fav', url: 'https://fav.example' }] },
      spaces: [
        {
          id: 'sp_work',
          title: 'Work',
          profileId: 'work',
          activeTabId: 'tab_today_1',
          splitTabIds: ['tab_today_1'],
          pinned: [
            {
              id: 'fld_parent',
              type: 'folder',
              title: 'Parent Folder',
              expanded: true,
              children: [
                {
                  id: 'fld_child',
                  type: 'folder',
                  title: 'Nested Child',
                  expanded: true,
                  children: [{ id: 'pin_inside', type: 'tab', title: 'Inside', url: 'https://in.example' }],
                },
              ],
            },
            { id: 'live_hn', type: 'live_folder', title: 'HN Live', feedUrl: 'https://hnrss.org/frontpage', children: [] },
            { id: 'split_pair', type: 'split', title: 'Pair', panes: [{ id: 'sp1', url: 'https://a.com' }, { id: 'sp2', url: 'https://b.com' }] },
          ],
          today: [
            { id: 'tab_today_1', title: 'Tab 1', url: 'https://one.example' },
            { id: 'tab_today_2', title: 'Tab 2', url: 'https://two.example' },
          ],
        },
        {
          id: 'sp_personal',
          title: 'Personal',
          profileId: 'personal',
          pinned: [],
          today: [],
        },
        {
          id: 'sp_locked',
          title: 'Vault',
          profileId: 'vault',
          pinned: [],
          today: [],
        },
      ],
    };

    const sandbox = {
      appState,
      focusedPaneTabId: 'tab_today_1',
      splitTabIds: ['tab_today_1'],
      unlockedSpacesCache: new Set(),
      liveTabMeta: new Map([['tab_today_1', {}], ['pin_inside', {}]]),
      hibernatedTabIds: new Set(),
      api: { tabAction: (payload) => closedTabs.push(payload) },
      cleanHostname: (u) => { try { return new URL(u).hostname; } catch { return ''; } },
      getActiveSpace: () => appState.spaces.find((s) => s.id === appState.activeSpaceId),
      persistSplitStateToSpace: (sp) => { sp.splitTabIds = [...sandbox.splitTabIds]; },
      renderSidebarLists: () => {},
      syncActiveIndicatorsInPlace: () => {},
      scheduleViewportSync: () => {},
      scheduleSave: () => { saveCount++; },
      showToast: (m) => toasts.push(m),
    };
    vm.createContext(sandbox);
    vm.runInContext(helperCode, sandbox);

    // 1. Cycle guard: dragging parent folder into nested child folder MUST be ignored cleanly
    sandbox.moveSidebarTabByDrop('fld_parent', { zone: 'folder-inside', id: 'fld_child' });
    assert.strictEqual(appState.spaces[0].pinned[0].id, 'fld_parent', 'Parent folder must remain intact after blocked cycle drop');
    assert.strictEqual(appState.spaces[0].pinned[0].children[0].id, 'fld_child', 'Nested child must remain inside parent');

    // 2. Folder moved to pinned-tail preserves type='folder' & children (never flattens to type='tab')
    sandbox.moveSidebarTabByDrop('fld_parent', { zone: 'pinned-tail' });
    const movedFolder = appState.spaces[0].pinned.find((n) => n.id === 'fld_parent');
    assert(movedFolder && movedFolder.type === 'folder' && movedFolder.children.length === 1, 'Folder must preserve type and children');

    // 3. Reordering live_folder & split preserves their types
    sandbox.moveSidebarTabByDrop('live_hn', { section: 'pinned', id: 'split_pair', pos: 'after' });
    const movedLive = appState.spaces[0].pinned.find((n) => n.id === 'live_hn');
    assert(movedLive && movedLive.type === 'live_folder', 'live_folder must preserve type');

    // 4. Attempting to drop folder onto Today is refused safely without losing the folder
    sandbox.moveSidebarTabByDrop('fld_parent', { zone: 'today-tail' });
    assert(appState.spaces[0].pinned.some((n) => n.id === 'fld_parent'), 'Folder must stay in pinned when dropped onto today');

    // 5. Cross-Space move into locked Space is blocked
    sandbox.moveSidebarItemToSpace('tab_today_1', 'sp_locked');
    assert(appState.spaces[0].today.some((t) => t.id === 'tab_today_1'), 'Must not move into locked Space');

    // 6. Cross-Space move of today tab into different profile closes source view & switches fallback focus
    sandbox.moveSidebarItemToSpace('tab_today_1', 'sp_personal');
    assert(!appState.spaces[0].today.some((t) => t.id === 'tab_today_1'), 'Moved tab removed from Work space');
    assert(appState.spaces[1].today.some((t) => t.id === 'tab_today_1'), 'Moved tab added to Personal space');
    assert(closedTabs.some((c) => c.tabId === 'tab_today_1' && c.action === 'close'), 'Cross-profile move must close old session WebContentsView');

    // 7. Cross-Space move of entire folder closes child WebContentsViews cleanly
    sandbox.moveSidebarItemToSpace('fld_parent', 'sp_personal');
    assert(appState.spaces[1].pinned.some((p) => p.id === 'fld_parent' && p.type === 'folder'), 'Folder moved cross-Space preserving structure');
    assert(closedTabs.some((c) => c.tabId === 'pin_inside'), 'Cross-profile folder move must close child tab views');
    assert(saveCount >= 3, 'Must persist state after valid DND operations');
  });

  // =========================================================================
  section('4. Package B1: Non-Blocking Site Permission Request Prompt (popover="manual" + 25s Fail-Closed)');
  // =========================================================================

  await test('B1: Non-blocking permission card uses popover="manual" + alertdialog + 25s fail-closed pause/timeout', async () => {
    const permMatch = indexHtml.match(/<div[^>]*id="site-permission-popover"[^>]*>/);
    assert(permMatch, '#site-permission-popover must exist');
    assert(permMatch[0].includes('popover="manual"'), 'Permission card must use popover="manual"');
    assert(permMatch[0].includes('role="alertdialog"'), 'Permission card must declare role="alertdialog"');
    assert(indexHtml.includes('id="btn-site-perm-block"'), 'Block button required');
    assert(indexHtml.includes('id="btn-site-perm-once"'), 'Allow Once button required');
    assert(indexHtml.includes('id="btn-site-perm-always"'), 'Always Allow button required');

    // Verify real showSitePermissionPrompt countdown + pause + fail-closed auto-block in VM
    const permCode = [
      extractFunctionSource(appJs, 'function formatPermissionCapabilityLabel('),
      extractFunctionSource(appJs, 'function updateSitePermissionTimerDom('),
      extractFunctionSource(appJs, 'function dismissSitePermissionPrompt('),
      extractFunctionSource(appJs, 'async function resolveActiveSitePermission('),
      extractFunctionSource(appJs, 'function setSitePermissionPaused('),
      extractFunctionSource(appJs, 'function showSitePermissionPrompt('),
    ].join('\n\n');

    const timerCallbacks = [];
    const domNodes = {
      'site-perm-origin': { textContent: '' },
      'site-perm-body': { textContent: '' },
      'site-perm-timer': { textContent: '' },
      'site-permission-popover': {
        open: false,
        classList: { add() {}, remove() {} },
        dataset: {},
        matches: (sel) => sel === ':popover-open' && domNodes['site-permission-popover'].open,
        showPopover() { this.open = true; },
        hidePopover() { this.open = false; },
        removeAttribute() { delete this.dataset.fallbackOpen; },
      },
    };
    const resolvedPayloads = [];
    const sb = {
      activeSitePermissionPrompt: null,
      sitePermCountdownTimer: null,
      sitePermRemainingSec: 25,
      sitePermPaused: false,
      document: { getElementById: (id) => domNodes[id] || null },
      api: { resolvePermissionPrompt: async (p) => resolvedPayloads.push(p) },
      refreshOverlayState: () => {},
      setInterval: (fn) => {
        timerCallbacks.push(fn);
        return timerCallbacks.length;
      },
      clearInterval: () => {},
    };
    vm.createContext(sb);
    vm.runInContext(permCode, sb);

    sb.showSitePermissionPrompt({
      id: 'perm_test_1',
      origin: 'https://meet.example',
      host: 'meet.example',
      permission: 'media',
    });
    assert.strictEqual(domNodes['site-permission-popover'].open, true);
    assert.strictEqual(domNodes['site-perm-timer'].textContent, '25s');

    // Hover/focus pauses countdown
    sb.setSitePermissionPaused(true);
    timerCallbacks[0]();
    timerCallbacks[0]();
    assert.strictEqual(sb.sitePermRemainingSec, 25, 'Timer must pause while hovered/focused');
    assert.strictEqual(domNodes['site-perm-timer'].textContent, '25s (paused)');

    // Resume and drain to 0 -> fail-closed 'block'
    sb.setSitePermissionPaused(false);
    for (let i = 0; i < 25; i++) timerCallbacks[0]();
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(resolvedPayloads.length, 1);
    assert.deepStrictEqual({ ...resolvedPayloads[0] }, { id: 'perm_test_1', decision: 'block' });
    assert.strictEqual(domNodes['site-permission-popover'].open, false);
  });

  // =========================================================================
  section('5. Package B2: Multi-Window WorkspaceWindowManager Lifecycle');
  // =========================================================================

  await test('B2: WorkspaceWindowManager spawns isolated workspace window, creates/switches tabs, runs !bangs, toggles DevTools & forwards tab to main', async () => {
    const { BrowserWindow, WebContentsView, session, createdWindows } = createElectronWindowDoubles();
    const sentToMain = [];
    const openedSplitQueries = [];

    const mgr = new WorkspaceWindowManager({
      BrowserWindow,
      WebContentsView,
      session,
      webPreloadPath: path.join(SRC_DIR, 'web_preload.js'),
      workspacePreloadPath: path.join(SRC_DIR, 'workspace_preload.js'),
      workspaceHtmlPath: path.join(SRC_DIR, 'renderer/omni_workspace.html'),
      getSpacesSummary: () => [
        { id: 'sp_work', name: 'Work', profileId: 'work', accent: '#6b82d6' },
        { id: 'sp_dev', name: 'Dev', profileId: 'dev', accent: '#10b981' },
      ],
      onSendTabToMain: (tabSpec) => sentToMain.push(tabSpec),
      onOpenMainSplit: (q) => openedSplitQueries.push(q),
      isHiddenTestMode: true,
    });

    assert(wsHtml.includes('id="ws-url-input"') && wsHtml.includes('id="ws-find-row"'), 'Workspace HTML UI chrome incomplete');

    const winState = await mgr.openWindow({ spaceId: 'sp_work', initialUrl: 'https://omni.test' });
    assert.strictEqual(winState.spaceId, 'sp_work');
    assert.strictEqual(winState.tabs.length, 1);

    await mgr.createTab(winState.windowId, 'https://docs.example');
    assert.strictEqual(mgr.windows.get(winState.windowId).tabs.length, 2);

    const bangNav = await mgr.navigateTab(winState.windowId, '!gh electron');
    assert.strictEqual(bangNav.ok, true);
    assert.strictEqual(bangNav.url, 'https://github.com/search?q=electron');

    const aiNav = await mgr.navigateTab(winState.windowId, '!ai summarize');
    assert.strictEqual(aiNav.ok, true);
    assert.deepStrictEqual(openedSplitQueries, ['summarize']);

    await mgr.switchSpace(winState.windowId, 'sp_dev');
    assert.strictEqual(mgr.windows.get(winState.windowId).profileId, 'dev');

    await mgr.toggleDevTools(winState.windowId, 'bottom');
    assert.strictEqual(mgr.windows.get(winState.windowId).dtMode, 'bottom');
    await mgr.toggleDevTools(winState.windowId, 'right');
    assert.strictEqual(mgr.windows.get(winState.windowId).dtMode, 'right');
    await mgr.closeDevTools(winState.windowId);
    assert.strictEqual(mgr.windows.get(winState.windowId).dtMode, 'closed');

    // Menu command alias parity (Cmd+Alt+I / Cmd+Alt+J / Cmd+F / Cmd+R / Cmd+T)
    assert.strictEqual(await mgr.dispatchMenuCommand(winState.windowId, 'inspect-webpage'), true);
    assert.strictEqual(mgr.windows.get(winState.windowId).dtMode, 'bottom');
    assert.strictEqual(await mgr.dispatchMenuCommand(winState.windowId, 'toggle-docked-devtools'), true);
    assert.strictEqual(mgr.windows.get(winState.windowId).dtMode, 'right');
    await mgr.closeDevTools(winState.windowId);
    assert.strictEqual(await mgr.dispatchMenuCommand(winState.windowId, 'find-in-page'), true);
    assert(mgr.windows.get(winState.windowId).win.webContents.sentMessages.some((m) => m.ch === 'arc:command' && m.args[0] === 'find'));
    assert.strictEqual(await mgr.dispatchMenuCommand(winState.windowId, 'reload-page'), true);

    mgr.zoomActiveTab(winState.windowId, 'zoom-in');
    assert.strictEqual(mgr.getActiveWebContents(winState.windowId).getZoomFactor(), 1.1);

    await mgr.sendActiveTabToMain(winState.windowId);
    assert.strictEqual(sentToMain.length, 1);
    assert.strictEqual(sentToMain[0].url, 'https://github.com/search?q=electron');

    mgr.shutdownAll();
    assert.strictEqual(mgr.windows.size, 0, 'shutdownAll must close and clean all workspace windows');
    assert(createdWindows.every((w) => w.isDestroyed()), 'All fake BrowserWindows must be destroyed');
  });

  // =========================================================================
  section('6. Package B3 & B4: Docked DevTools Layering + CRX/ZIP Unpack, Zip-Slip Guard & Manifest Metadata');
  // =========================================================================

  await test('B3: syncShellUiLayerOrder guards floating sidebar clip against hasDockedDevTools and orders docked DevTools & extension popup views', async () => {
    const syncLayerSrc = extractFunctionSource(mainJs, 'function syncShellUiLayerOrder(');
    assert(syncLayerSrc.includes('hasDockedDevTools'), 'syncShellUiLayerOrder must check hasDockedDevTools before clipping shellUiView');
    assert(syncLayerSrc.includes('!hasDockedDevTools'), 'clip condition must include !hasDockedDevTools');
    assert(syncLayerSrc.includes('addDockedDtForPane'), 'syncShellUiLayerOrder must layer docked DevTools views with panes');
    assert(syncLayerSrc.includes('extensionPopupView'), 'syncShellUiLayerOrder must keep extensionPopupView above panes');
    assert(indexHtml.includes('id="docked-devtools-bar"') && indexHtml.includes('id="dt-bar-resize-handle"'), 'Docked DevTools strip markup required');
  });

  await test('B4: crxUnpacker unpacks valid ZIP, CRX2, CRX3, extracts manifest popup/icon metadata & rejects Zip-Slip traversal', async () => {
    const manifestJson = JSON.stringify({
      manifest_version: 3,
      name: 'Omni Test Extension',
      version: '2.1.0',
      description: 'Verifies unpacked CRX metadata',
      action: {
        default_title: 'Open Omni Test Popup',
        default_popup: 'popup.html',
        default_icon: { '16': 'icon16.png' },
      },
    });
    const pngStub = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    const validZip = buildStoredZipBuffer([
      { name: 'manifest.json', data: manifestJson },
      { name: 'popup.html', data: '<!doctype html><h1>Popup</h1>' },
      { name: 'icon16.png', data: pngStub },
    ]);
    const crx2Buf = wrapZipAsCrx2(validZip);
    const crx3Buf = wrapZipAsCrx3(validZip);

    assert.strictEqual(crxUnpacker.findCrxZipOffset(validZip), 0);
    assert(crxUnpacker.findCrxZipOffset(crx2Buf) > 16);
    assert(crxUnpacker.findCrxZipOffset(crx3Buf) > 12);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-crx-m22-'));
    try {
      const crxFile = path.join(tmpRoot, 'valid.crx');
      const unpackDest = path.join(tmpRoot, 'unpacked');
      fs.writeFileSync(crxFile, crx3Buf);

      const extDir = crxUnpacker.unpackCrxArchive(crxFile, unpackDest);
      assert(fs.existsSync(path.join(extDir, 'manifest.json')), 'manifest.json must be extracted');
      assert(fs.existsSync(path.join(extDir, 'popup.html')), 'popup.html must be extracted');

      const meta = crxUnpacker.readExtensionManifestMetadata(extDir, { id: 'testext1234', enabled: true });
      assert.strictEqual(meta.name, 'Omni Test Extension');
      assert.strictEqual(meta.version, '2.1.0');
      assert.strictEqual(meta.popupPath, 'popup.html');
      assert.strictEqual(meta.popupUrl, 'chrome-extension://testext1234/popup.html');
      assert(meta.iconDataUrl.startsWith('data:image/png;base64,'), 'Must base64-encode local PNG extension icon');

      // Adversarial Zip-Slip attack MUST throw before touching parent filesystem
      const escapeMarker = path.join(tmpRoot, 'pwned.txt');
      const zipSlipBuf = buildStoredZipBuffer([
        { name: '../../pwned.txt', data: 'malicious' },
      ]);
      const slipCrx = path.join(tmpRoot, 'evil_slip.crx');
      fs.writeFileSync(slipCrx, wrapZipAsCrx3(zipSlipBuf));
      assert.throws(
        () => crxUnpacker.unpackCrxArchive(slipCrx, unpackDest),
        /unsafe archive path|Zip-Slip/i,
        'Zip-Slip path traversal must be rejected'
      );
      assert(!fs.existsSync(escapeMarker), 'Zip-Slip payload must never write outside target root');

      // Adversarial invalid magic header MUST throw
      const badFile = path.join(tmpRoot, 'not_a_crx.crx');
      fs.writeFileSync(badFile, Buffer.from('NOT_A_VALID_ARCHIVE_BYTES'));
      assert.throws(() => crxUnpacker.unpackCrxArchive(badFile, unpackDest), /Invalid|Not a valid CRX/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  // =========================================================================
  section('7. Package B5: Helium !Bangs Router (Prefix, Suffix, Internal !ai, DDG Fallback)');
  // =========================================================================

  await test('B5: bang_router parses prefix/suffix bangs, internal !ai, unknown DDG fallback & ignores URLs', async () => {
    const prefix = bangRouter.parseBangQuery('!yt Synthwave Mix');
    assert.strictEqual(prefix.matched, true);
    assert.strictEqual(prefix.bang, 'yt');
    assert.strictEqual(prefix.url, 'https://www.youtube.com/results?search_query=Synthwave%20Mix');

    const suffix = bangRouter.parseBangQuery('webgpu canvas !mdn');
    assert.strictEqual(suffix.matched, true);
    assert.strictEqual(suffix.bang, 'mdn');
    assert.strictEqual(suffix.url, 'https://developer.mozilla.org/en-US/search?q=webgpu%20canvas');

    const aiBang = bangRouter.parseBangQuery('!ai explain zero knowledge encryption');
    assert.strictEqual(aiBang.internalAction, 'ask-ai-split');
    assert.strictEqual(aiBang.query, 'explain zero knowledge encryption');

    const fallback = bangRouter.parseBangQuery('!kagi rust traits');
    assert.strictEqual(fallback.fallback, true);
    assert.strictEqual(fallback.url, 'https://duckduckgo.com/?q=!kagi%20rust%20traits');

    const urlBypass = bangRouter.parseBangQuery('https://example.com/!bang');
    assert.strictEqual(urlBypass, null, 'Full URLs must never be misclassified as !bangs');

    const suggs = bangRouter.suggestBangs('!m');
    assert(suggs.some((s) => s.bang === 'mdn') && suggs.some((s) => s.bang === 'maps'), 'suggestBangs must return matching prefixes');
  });

  // =========================================================================
  section('8. Crash Regression: Destroyed-Window Closed Lifecycle & Sync before-quit shutdownAll');
  // =========================================================================

  await test('C1: main.js before-quit safely wraps synchronous shutdownAll() without calling .catch on undefined', async () => {
    const beforeQuitBlock = mainJs.slice(mainJs.indexOf("app.on('before-quit'"));
    assert(
      beforeQuitBlock.includes('Promise.resolve(workspaceWindowManager.shutdownAll()).catch'),
      'before-quit must wrap workspaceWindowManager.shutdownAll() in Promise.resolve'
    );
    assert(
      beforeQuitBlock.includes('Promise.resolve(privateTorWindowManager.shutdownAll()).catch'),
      'before-quit must wrap privateTorWindowManager.shutdownAll() in Promise.resolve'
    );
    assert(
      !/shutdownAll\(\)\.catch/.test(mainJs),
      'main.js must never call .catch directly on potentially synchronous shutdownAll()'
    );
    assert(
      mainJs.includes('const littleArcWinId = win.id;'),
      'createLittleArcWindow must cache win.id before registering closed listener'
    );
  });

  await test('C2: PrivateTorWindowManager & WorkspaceWindowManager never access destroyed win.webContents on closed and clear all maps', async () => {
    const base = createElectronWindowDoubles();
    let seqId = 900;

    class StrictView extends base.WebContentsView {
      constructor(opts) {
        super(opts);
        const realWc = this.webContents;
        this._rawWc = realWc;
        Object.defineProperty(this, 'webContents', {
          get() {
            if (realWc.isDestroyed()) throw new TypeError('Object has been destroyed');
            return realWc;
          },
        });
      }
    }

    class StrictWin extends base.BrowserWindow {
      constructor(opts) {
        super(opts);
        this._rawId = seqId++;
        this._rawWc = this.webContents;
        this._rawWc.close = () => { this._rawWc._destroyed = true; };
        Object.defineProperty(this, 'id', {
          get() {
            if (this._destroyed) throw new TypeError('Object has been destroyed');
            return this._rawId;
          },
        });
        Object.defineProperty(this, 'webContents', {
          get() {
            if (this._destroyed) throw new TypeError('Object has been destroyed');
            return this._rawWc;
          },
        });
      }
      destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        this._rawWc._destroyed = true;
        for (const c of this.children) {
          if (c?._rawWc) c._rawWc._destroyed = true;
        }
        this.emit('closed');
      }
    }

    const ptTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-pt-close-'));
    try {
      const ptMgr = new PrivateTorWindowManager({
        userDataDir: ptTmp,
        BrowserWindow: StrictWin,
        WebContentsView: StrictView,
        session: base.session,
        webPreloadPath: path.join(SRC_DIR, 'web_preload.js'),
        privatePreloadPath: path.join(SRC_DIR, 'private_preload.js'),
        privateHtmlPath: path.join(SRC_DIR, 'renderer/omni_private.html'),
        isHiddenTestMode: true,
      });

      const ptState = await ptMgr.openWindow('private', 'https://duckduckgo.com');
      await ptMgr.toggleDevTools(ptState.windowId, 'right');
      assert.strictEqual(ptMgr.chromeWcToWindow.size, 1);
      assert.strictEqual(ptMgr.wcToWindow.size, 1);

      const ptRec = ptMgr.windows.get(ptState.windowId);
      // Simulates Cocoa/Electron native close where win & webContents are already destroyed BEFORE 'closed' fires
      ptRec.win.destroy();
      assert.strictEqual(ptMgr.windows.size, 0, 'Private window record must be removed on closed');
      assert.strictEqual(ptMgr.chromeWcToWindow.size, 0, 'chromeWcToWindow must be cleared without reading destroyed webContents');
      assert.strictEqual(ptMgr.wcToWindow.size, 0, 'wcToWindow must be cleared without reading destroyed tab webContents');

      const wsMgr = new WorkspaceWindowManager({
        BrowserWindow: StrictWin,
        WebContentsView: StrictView,
        session: base.session,
        webPreloadPath: path.join(SRC_DIR, 'web_preload.js'),
        workspacePreloadPath: path.join(SRC_DIR, 'workspace_preload.js'),
        workspaceHtmlPath: path.join(SRC_DIR, 'renderer/omni_workspace.html'),
        getSpacesSummary: () => [{ id: 'sp_work', name: 'Work', profileId: 'work', accent: '#6b82d6' }],
        isHiddenTestMode: true,
      });

      const wsState = await wsMgr.openWindow({ spaceId: 'sp_work', initialUrl: 'https://example.com' });
      await wsMgr.createTab(wsState.windowId, 'https://example.org');
      await wsMgr.toggleDevTools(wsState.windowId, 'bottom');
      assert.strictEqual(wsMgr._chromeWcToWindowId.size, 1);
      assert.strictEqual(wsMgr._wcToWindowId.size, 2);

      const wsRec = wsMgr.windows.get(wsState.windowId);
      wsRec.win.destroy();
      assert.strictEqual(wsMgr.windows.size, 0, 'Workspace window record must be removed on closed');
      assert.strictEqual(wsMgr._chromeWcToWindowId.size, 0, '_chromeWcToWindowId must be cleared cleanly');
      assert.strictEqual(wsMgr._wcToWindowId.size, 0, '_wcToWindowId must be cleared cleanly');

      // Also verify Promise.resolve(wsMgr.shutdownAll()).catch(...) handles empty sync return cleanly
      await Promise.resolve(wsMgr.shutdownAll()).catch((err) => {
        throw new Error(`shutdownAll wrapper threw: ${err.message}`);
      });
    } finally {
      fs.rmSync(ptTmp, { recursive: true, force: true });
    }
  });

  // =========================================================================
  console.log('\n======================================================================');
  console.log(` M22 Adversarial & Production Parity Summary: ${passedTests}/${totalTests} PASSED, ${failedTests} FAILED`);
  console.log('======================================================================');
  if (failedTests > 0) {
    process.exitCode = 1;
  }
})();
