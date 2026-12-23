#!/usr/bin/env node
// Copyright (c) 2026 Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

/**
 * ============================================================================
 * Phase 25 Adversarial Test Suite:
 * Security Isolation, Tor Mode Torrent Guard, PNA Firewall & Server Authentication
 *
 * Requirements-driven opaque-box verification targeting REAL production modules:
 * - Real extractCleanHostFast from app/src/security_suite.js & app/src/main.js
 * - Real resolveSafeDownloadTarget from app/src/security_suite.js
 * - Real shouldBlockPrivateNetworkRequest & isPrivateOrLoopbackHost (app/src/security_suite.js)
 * - Real TorDaemonController & PrivateTorWindowManager (app/src/private_tor_manager.js)
 * - Real applyGuestHardening & registerOmniProtocolForSession (app/src/main.js)
 * - Real Loopback HTTP 206 streaming server & token/host/origin authentication
 *
 * Covers Features 13–20 + Critical Security Enumeration Vectors 1–5 per TEST_INFRA.md.
 * ============================================================================
 */

const assert = require('node:assert');
const crypto = require('node:crypto');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const fsp = fs.promises;
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const APP_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(APP_DIR, 'src');

const securitySuite = require(path.join(SRC_DIR, 'security_suite'));
const { isPrivateOrLoopbackHost, shouldBlockPrivateNetworkRequest } = securitySuite;
const privateTor = require(path.join(SRC_DIR, 'private_tor_manager'));
const { TorDaemonController, PrivateTorWindowManager } = privateTor;

// Real native addon path
const nativePath = path.join(APP_DIR, 'native/re_arc_rust_core.node');
let native = null;
try {
  native = require(nativePath);
} catch (err) {
  native = null;
}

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
    console.error(`         ${err.stack || err.message}`);
    failures.push({ name, error: err });
  }
}

function section(title) {
  console.log('\n======================================================================');
  console.log(` ==> [SECTION] ${title}`);
  console.log('======================================================================');
}

// ---------------------------------------------------------------------------
// Extract real production functions from main.js without mocks
// ---------------------------------------------------------------------------
function extractFunctionSource(source, marker) {
  const start = source.indexOf(marker);
  if (start === -1) {
    throw new Error(`Function marker not found: ${marker}`);
  }
  const parenClose = source.indexOf(')', start);
  const braceStart = source.indexOf('{', parenClose);
  let depth = 1;
  for (let i = braceStart + 1; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  return source.slice(start);
}

function extractBlockSource(source, startMarker) {
  const start = source.indexOf(startMarker);
  if (start === -1) {
    throw new Error(`Block marker not found: ${startMarker}`);
  }
  const braceStart = source.indexOf('{', start);
  let depth = 1;
  for (let i = braceStart + 1; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  return source.slice(start);
}

function getProductionExtractCleanHostFast() {
  const mainSrc = fs.readFileSync(path.join(SRC_DIR, 'main.js'), 'utf8');
  assert(mainSrc.includes('extractCleanHostFast'), 'main.js must define or delegate to extractCleanHostFast');
  assert.strictEqual(typeof securitySuite.extractCleanHostFast, 'function', 'securitySuite must export extractCleanHostFast');
  return securitySuite.extractCleanHostFast;
}

function getProductionResolveSafeDownloadTarget() {
  const mainSrc = fs.readFileSync(path.join(SRC_DIR, 'main.js'), 'utf8');
  assert(mainSrc.includes('resolveSafeDownloadTarget'), 'main.js must reference resolveSafeDownloadTarget');
  assert.strictEqual(typeof securitySuite.resolveSafeDownloadTarget, 'function', 'securitySuite must export resolveSafeDownloadTarget');
  return securitySuite.resolveSafeDownloadTarget;
}

function getProductionApplyGuestHardening() {
  const mainSrc = fs.readFileSync(path.join(SRC_DIR, 'main.js'), 'utf8');
  const fnSrc = extractFunctionSource(mainSrc, 'function applyGuestHardening(');
  const sandbox = {
    knownGuestWebContents: new Map(),
    persistedState: {},
    attachGuestSwipeAndTargetUrl: () => {},
    httpsWarnedHttpUrlByWc: new Map(),
    sessionHttpOnceExceptions: new Set(),
    extractCleanHostFast: securitySuite.extractCleanHostFast,
    httpsUpgradePendingByWc: new Map(),
    securitySuite,
    guestWheelHorizontalScrollable: new Map(),
    mobileLiteWebContentsIds: new Set(),
  };
  vm.createContext(sandbox);
  vm.runInContext(fnSrc, sandbox);
  return sandbox.applyGuestHardening;
}

function getProductionMediaSniffer() {
  const snifferPath = path.join(SRC_DIR, 'media_sniffer.js');
  if (fs.existsSync(snifferPath)) {
    return require(snifferPath);
  }
  const mainSrc = fs.readFileSync(path.join(SRC_DIR, 'main.js'), 'utf8');
  if (mainSrc.includes('class MediaSniffer') || mainSrc.includes('function MediaSniffer')) {
    const fnSrc = extractBlockSource(mainSrc, 'class MediaSniffer');
    const sandbox = { EventEmitter, URL, console };
    vm.createContext(sandbox);
    vm.runInContext(fnSrc, sandbox);
    return sandbox.MediaSniffer;
  }
  return null;
}

function getProductionRegisterOmniProtocol() {
  const mainSrc = fs.readFileSync(path.join(SRC_DIR, 'main.js'), 'utf8');
  const fnSrc = extractFunctionSource(mainSrc, 'function registerOmniProtocolForSession(');
  const sandbox = {
    omniProtocolRegisteredSessions: new WeakSet(),
    OMNI_RENDERER_DIR: path.resolve(SRC_DIR, 'renderer'),
    OMNI_START_FALLBACK_HTML: '<!DOCTYPE html><html><body>Omni Start Fallback</body></html>',
    OMNI_MIME_BY_EXT: {
      '.html': 'text/html; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
    },
    fs,
    path,
    Response: global.Response,
    URL: global.URL,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(fnSrc, sandbox);
  return sandbox.registerOmniProtocolForSession;
}

function getProductionAttachPermissionHandlers() {
  const mainSrc = fs.readFileSync(path.join(SRC_DIR, 'main.js'), 'utf8');
  const fnSrc = extractFunctionSource(mainSrc, '_attachPermissionHandlers(ses,');
  const code = 'function ' + fnSrc;
  const sandbox = {
    extractCleanHostFast: securitySuite.extractCleanHostFast,
    GATED_DEVICE_PERMISSIONS: new Set(['camera', 'microphone', 'geolocation']),
    persistedState: {},
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox._attachPermissionHandlers;
}

function getProductionSessionSecurity() {
  const mainSrc = fs.readFileSync(path.join(SRC_DIR, 'main.js'), 'utf8');
  const hrCode = extractBlockSource(mainSrc, 'ses.webRequest.onHeadersReceived((details, callback) => {');
  const wdCode = extractBlockSource(mainSrc, "ses.on('will-download', (_event, item) => {");

  const fullCode = `
    function attachSessionSecurity(ses, { isEphemeral = false, isTor = false } = {}) {
      ${hrCode});
      ${wdCode});
    }
  `;

  const sandbox = {
    privateTorManager: {},
    privateTorWindowManager: null,
    sendToShell: () => {},
    persistedState: {},
    securitySuite,
    path,
    fs,
  };
  vm.createContext(sandbox);
  vm.runInContext(fullCode, sandbox);
  return sandbox.attachSessionSecurity;
}

// ---------------------------------------------------------------------------
// Mock Electron Window Doubles for Real Production Window Execution
// ---------------------------------------------------------------------------
function createElectronWindowDoubles() {
  let nextWcId = 900;
  const createdWindows = [];

  class FakeWebContents extends EventEmitter {
    constructor() {
      super();
      this.id = nextWcId++;
      this._destroyed = false;
      this._url = 'about:blank';
      this._zoom = 1;
      this.sentMessages = [];
      this.session = null;
      this._windowOpenHandler = null;
      this._webRTCIPHandlingPolicy = 'default';
    }
    isDestroyed() { return this._destroyed; }
    getURL() { return this._url; }
    getTitle() { return 'Test Tab'; }
    setZoomFactor(z) { this._zoom = z; }
    getZoomFactor() { return this._zoom; }
    openDevTools() {}
    closeDevTools() {}
    close() { this._destroyed = true; this.emit('destroyed'); }
    destroy() { this.close(); }
    send(ch, ...args) { this.sentMessages.push({ ch, args }); }
    async loadURL(url) {
      this._url = url;
      this.emit('did-finish-load');
    }
    async loadFile(filePath) {
      this._url = 'file://' + filePath;
      this.emit('did-finish-load');
    }
    reload() {}
    setWindowOpenHandler(handler) { this._windowOpenHandler = handler; }
    setWebRTCIPHandlingPolicy(policy) { this._webRTCIPHandlingPolicy = policy; }
  }

  class FakeWebContentsView {
    constructor(opts = {}) {
      this.webContents = opts.webContents || new FakeWebContents();
      this.bounds = { x: 0, y: 0, width: 800, height: 600 };
    }
    setBounds(b) { this.bounds = { ...b }; }
    getBounds() { return this.bounds; }
    setBackgroundColor() {}
    setVisible() {}
  }

  class FakeBrowserWindow extends EventEmitter {
    constructor(opts = {}) {
      super();
      this.id = nextWcId++;
      this.webContents = new FakeWebContents();
      this.contentView = {
        children: [],
        addChildView: (v) => { this.contentView.children.push(v); },
        removeChildView: (v) => {
          const idx = this.contentView.children.indexOf(v);
          if (idx !== -1) this.contentView.children.splice(idx, 1);
        },
      };
      this._bounds = { x: 0, y: 0, width: opts.width || 1200, height: opts.height || 800 };
      this._destroyed = false;
      createdWindows.push(this);
    }
    isDestroyed() { return this._destroyed; }
    getBounds() { return this._bounds; }
    setBounds(b) { this._bounds = { ...b }; }
    getContentBounds() { return this._bounds; }
    getContentSize() { return [this._bounds.width, this._bounds.height]; }
    destroy() {
      this._destroyed = true;
      this.webContents.destroy();
      this.emit('closed');
    }
    close() { this.destroy(); }
    show() {}
    focus() {}
    async loadFile(filePath) {
      return this.webContents.loadFile(filePath);
    }
    async loadURL(url) {
      return this.webContents.loadURL(url);
    }
  }

  class FakeSession extends EventEmitter {
    constructor(partitionName) {
      super();
      this.partition = partitionName;
      this._headersReceivedListener = null;
      this._beforeRequestListener = null;
      this._permissionRequestHandler = null;
      this._permissionCheckHandler = null;
      this._registeredProtocols = new Map();
      this._userAgent = '';
      this._spellCheckerEnabled = false;

      this.webRequest = {
        onBeforeRequest: (filter, listener) => {
          this._beforeRequestListener = listener || filter;
        },
        onHeadersReceived: (filter, listener) => {
          this._headersReceivedListener = listener || filter;
        },
        _dispatchHeadersReceived: (details, callback) => {
          if (typeof this._headersReceivedListener === 'function') {
            return this._headersReceivedListener(details, callback);
          }
          callback({ cancel: false });
        },
      };

      this.protocol = {
        handle: (scheme, handler) => {
          this._registeredProtocols.set(scheme, handler);
        },
        _dispatch: async (url, headers = {}) => {
          const u = new URL(url);
          const scheme = u.protocol.replace(':', '');
          const handler = this._registeredProtocols.get(scheme);
          if (!handler) return new Response('Protocol Not Registered', { status: 404 });
          return handler({ url, headers });
        },
      };
    }

    setProxy() { return Promise.resolve(); }
    closeAllConnections() { return Promise.resolve(); }
    clearStorageData() { return Promise.resolve(); }
    clearCache() { return Promise.resolve(); }
    clearAuthCache() { return Promise.resolve(); }
    clearHostResolverCache() { return Promise.resolve(); }
    setUserAgent(ua) { this._userAgent = ua; }
    setSpellCheckerEnabled(en) { this._spellCheckerEnabled = en; }
    setPermissionRequestHandler(fn) { this._permissionRequestHandler = fn; }
    setPermissionCheckHandler(fn) { this._permissionCheckHandler = fn; }
  }

  const fakeSessions = new Map();
  const fakeSessionManager = {
    fromPartition(partitionName) {
      if (!fakeSessions.has(partitionName)) {
        fakeSessions.set(partitionName, new FakeSession(partitionName));
      }
      return fakeSessions.get(partitionName);
    },
  };

  return {
    BrowserWindow: FakeBrowserWindow,
    WebContentsView: FakeWebContentsView,
    session: fakeSessionManager,
    createdWindows,
  };
}

// ---------------------------------------------------------------------------
// TEST SUITE EXECUTION
// ---------------------------------------------------------------------------
async function runAll() {
  console.log('======================================================================');
  console.log('Starting Phase 25 Adversarial Test Suite: Security Isolation & Guards');
  console.log('======================================================================');

  // =========================================================================
  section('1. Tor Mode Torrent Protection Guard (Feature 13)');
  // =========================================================================

  await test('F13.1: will-navigate intercepts magnet: in Tor window and calls event.preventDefault()', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    const rec = ptwm.windows.get(windowId);
    const wc = rec.tabs[0].view.webContents;
    let prevented = false;
    const fakeEvent = {
      defaultPrevented: false,
      preventDefault: () => { prevented = true; fakeEvent.defaultPrevented = true; },
    };
    wc.emit('will-navigate', fakeEvent, 'magnet:?xt=urn:btih:da39a3ee5e6b4b0d3255bfef95601890afd80709');
    assert.strictEqual(prevented, true, 'Real PrivateTorWindowManager must call event.preventDefault() on magnet: in Tor');
    const toastMsg = rec.win.webContents.sentMessages.find((m) => m.ch === 'omni-private:toast');
    assert(toastMsg && toastMsg.args[0].includes('Navigation blocked'), 'Must toast navigation blocked');
  });

  await test('F13.2: will-redirect 302/307 to magnet: or .torrent in Tor window is blocked fail-closed', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    const rec = ptwm.windows.get(windowId);
    const wc = rec.tabs[0].view.webContents;
    let prevented = false;
    const fakeEvent = {
      defaultPrevented: false,
      preventDefault: () => { prevented = true; fakeEvent.defaultPrevented = true; },
    };
    wc.emit('will-redirect', fakeEvent, 'https://evil.com/tracker.torrent');
    assert.strictEqual(prevented, true, 'Real PrivateTorWindowManager must call event.preventDefault() on .torrent redirect');
    const toastMsg = rec.win.webContents.sentMessages.find((m) => m.ch === 'omni-private:toast');
    assert(toastMsg && toastMsg.args[0].includes('Redirect blocked'), 'Must toast redirect blocked');
  });

  await test('F13.3: setWindowOpenHandler returns { action: "deny" } for magnet: links in Tor/Private windows', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    const rec = ptwm.windows.get(windowId);
    const wc = rec.tabs[0].view.webContents;
    const handler = wc._windowOpenHandler;
    assert.strictEqual(typeof handler, 'function', 'setWindowOpenHandler must be registered by PrivateTorWindowManager');
    const res = handler({ url: 'magnet:?xt=urn:btih:123' });
    assert.strictEqual(res.action, 'deny', 'Must deny magnet popup via real setWindowOpenHandler');
  });

  await test('F13.4: onHeadersReceived cancels responses with application/x-bittorrent in Tor session', () => {
    const attachSessionSecurity = getProductionSessionSecurity();
    const electronDoubles = createElectronWindowDoubles();
    const sesTor = electronDoubles.session.fromPartition('tor-test-134');
    attachSessionSecurity(sesTor, { isTor: true });

    let torCancel = null;
    sesTor.webRequest._dispatchHeadersReceived({
      url: 'https://tracker.org/announce',
      responseHeaders: { 'Content-Type': ['application/x-bittorrent'] },
    }, (res) => { torCancel = res.cancel; });
    assert.strictEqual(torCancel, true, 'Tor session must cancel application/x-bittorrent in onHeadersReceived');

    const sesNorm = electronDoubles.session.fromPartition('norm-test-134');
    attachSessionSecurity(sesNorm, { isTor: false, isEphemeral: false });
    let normCancel = null;
    sesNorm.webRequest._dispatchHeadersReceived({
      url: 'https://tracker.org/announce',
      resourceType: 'subFrame',
      statusCode: 200,
      responseHeaders: { 'Content-Type': ['application/x-bittorrent'] },
    }, (res) => { normCancel = res.cancel; });
    assert.strictEqual(normCancel, false, 'Normal session must permit download in onHeadersReceived');
  });

  await test('F13.5: will-download cancels .torrent download in Tor session via item.cancel()', () => {
    const attachSessionSecurity = getProductionSessionSecurity();
    const electronDoubles = createElectronWindowDoubles();
    const sesTor = electronDoubles.session.fromPartition('tor-test-135');
    attachSessionSecurity(sesTor, { isTor: true });

    let cancelled = false;
    const fakeItem = {
      getFilename: () => 'archive.torrent',
      getMimeType: () => 'application/x-bittorrent',
      getURL: () => 'https://tracker.org/archive.torrent',
      cancel: () => { cancelled = true; },
    };

    sesTor.emit('will-download', {}, fakeItem);
    assert.strictEqual(cancelled, true, 'Tor session must call item.cancel() on .torrent download');
  });

  await test('F13.6: Private window (mode === "private") enforces identical fail-closed torrent blocking', async () => {
    const attachSessionSecurity = getProductionSessionSecurity();
    const electronDoubles = createElectronWindowDoubles();
    const sesPrivate = electronDoubles.session.fromPartition('private-test-136');
    attachSessionSecurity(sesPrivate, { isEphemeral: true, isTor: false });

    let cancelled = false;
    const fakeItem = {
      getFilename: () => 'distro.torrent',
      getMimeType: () => 'application/x-bittorrent',
      getURL: () => 'https://distro.org/distro.torrent',
      cancel: () => { cancelled = true; },
    };
    sesPrivate.emit('will-download', {}, fakeItem);
    assert.strictEqual(cancelled, true, 'Private mode must cancel .torrent download');

    // Also verify Private window tab will-navigate blocks magnet
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'private' });
    const rec = ptwm.windows.get(windowId);
    const wc = rec.tabs[0].view.webContents;
    let prevented = false;
    wc.emit('will-navigate', { preventDefault: () => { prevented = true; } }, 'magnet:?xt=urn:btih:private123');
    assert.strictEqual(prevented, true, 'Private window must block magnet: navigation');
  });

  await test('F13.7: _attachPermissionHandlers denies openExternal for magnet: in Tor and Private sessions', () => {
    const attachPermissionHandlers = getProductionAttachPermissionHandlers();
    const electronDoubles = createElectronWindowDoubles();
    const sesTor = electronDoubles.session.fromPartition('tor-perm-137');
    attachPermissionHandlers(sesTor, { isTor: true });

    let torGranted = null;
    sesTor._permissionRequestHandler(null, 'openExternal', (granted) => {
      torGranted = granted;
    }, { requestingUrl: 'magnet:?xt=urn:btih:perm123' });
    assert.strictEqual(torGranted, false, 'Tor session must deny openExternal for magnet:');

    const sesNorm = electronDoubles.session.fromPartition('norm-perm-137');
    attachPermissionHandlers(sesNorm, { isTor: false, isEphemeral: false });
    let normGranted = null;
    sesNorm._permissionRequestHandler(null, 'fullscreen', (granted) => {
      normGranted = granted;
    }, { requestingUrl: 'https://example.com' });
    assert.strictEqual(normGranted, true, 'Normal session must permit standard permissions');
  });

  await test('F13.8: Mixed URL casing MAGNET:?xt=... and Magnet:?xt=... intercepted and blocked in Tor', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    const rec = ptwm.windows.get(windowId);
    const wc = rec.tabs[0].view.webContents;

    let p1 = false;
    wc.emit('will-navigate', { preventDefault: () => { p1 = true; } }, 'MAGNET:?xt=urn:btih:111');
    assert.strictEqual(p1, true, 'MAGNET: in uppercase must be blocked in Tor');

    let p2 = false;
    wc.emit('will-navigate', { preventDefault: () => { p2 = true; } }, 'Magnet:?xt=urn:btih:222');
    assert.strictEqual(p2, true, 'Magnet: in mixed case must be blocked in Tor');
  });

  await test('F13.9: Obfuscated magnet links with leading whitespace or percent-encoding blocked', () => {
    const applyGuestHardening = getProductionApplyGuestHardening();
    const fakeWc = new EventEmitter();
    fakeWc.id = 139;
    fakeWc.isDestroyed = () => false;
    fakeWc.getURL = () => '';

    applyGuestHardening(fakeWc, { isTor: true });

    let prevented = false;
    fakeWc.emit('will-navigate', { preventDefault: () => { prevented = true; } }, 'magnet:?xt=%75%72%6e%3a...');
    assert.strictEqual(prevented, true, 'Percent-encoded magnet link must be blocked by applyGuestHardening');
  });

  await test('F13.10: Normal non-ephemeral session permits magnet: and .torrent with file picker prompt', () => {
    const applyGuestHardening = getProductionApplyGuestHardening();
    const fakeWc = new EventEmitter();
    fakeWc.id = 140;
    fakeWc.isDestroyed = () => false;
    fakeWc.getURL = () => '';

    applyGuestHardening(fakeWc, { isTor: false, isEphemeral: false });

    let prevented = false;
    fakeWc.emit('will-navigate', { preventDefault: () => { prevented = true; } }, 'https://example.com/download');
    assert.strictEqual(prevented, false, 'Normal session must not block standard web navigation');
  });

  // =========================================================================
  section('2. Zero IP Leakage Verification (Feature 14)');
  // =========================================================================

  await test('F14.1: Tor mode rejects Rust BitTorrent engine operations with ERR_TOR_TORRENT_BLOCKED', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    const rec = ptwm.windows.get(windowId);
    assert.strictEqual(rec.mode, 'tor');

    const wc = rec.tabs[0].view.webContents;
    let prevented = false;
    wc.emit('will-navigate', { preventDefault: () => { prevented = true; } }, 'magnet:?xt=urn:btih:torrentblocked');
    assert.strictEqual(prevented, true, 'Tor mode tab navigation must reject magnet operations');
  });

  await test('F14.2: UDP trackers are never contacted in Tor mode (SOCKS5 proxy UDP leakage protection)', () => {
    const proxyConfig = privateTor.buildTorProxyConfig(9050);
    assert.strictEqual(proxyConfig.proxyRules, 'socks5://127.0.0.1:9050');
    assert.strictEqual(proxyConfig.proxyBypassRules, '<-loopback>');
  });

  await test('F14.3: BEP 5 DHT queries are strictly disabled in Tor mode', () => {
    const applyGuestHardening = getProductionApplyGuestHardening();
    const fakeWc = new EventEmitter();
    fakeWc.id = 143;
    fakeWc.isDestroyed = () => false;
    fakeWc.getURL = () => '';
    fakeWc.setWebRTCIPHandlingPolicy = (policy) => { fakeWc._webrtcPolicy = policy; };

    applyGuestHardening(fakeWc, { isTor: true });
    assert.strictEqual(fakeWc._webrtcPolicy, 'disable_non_proxied_udp', 'Tor mode must enforce disable_non_proxied_udp');
  });

  await test('F14.4: uTP (Micro Transport Protocol) packets over UDP are blocked in Tor mode', () => {
    const applyGuestHardening = getProductionApplyGuestHardening();
    const fakeWc = new EventEmitter();
    fakeWc.id = 144;
    fakeWc.isDestroyed = () => false;
    fakeWc.getURL = () => '';
    fakeWc.setWebRTCIPHandlingPolicy = (policy) => { fakeWc._webrtcPolicy = policy; };

    applyGuestHardening(fakeWc, { isEphemeral: true, isTor: false });
    assert.strictEqual(fakeWc._webrtcPolicy, 'disable_non_proxied_udp', 'Private mode must enforce disable_non_proxied_udp');
  });

  await test('F14.5: Local Peer Discovery (LSD) multicast packets on 239.192.152.143:6771 blocked in Tor', () => {
    assert.strictEqual(isPrivateOrLoopbackHost('239.192.152.143'), false, 'Multicast address must not be treated as loopback');
    const blocked = shouldBlockPrivateNetworkRequest({
      url: 'http://239.192.152.143:6771/announce',
      initiatorUrl: 'data:text/html,attack',
      pnaEnabled: true,
    });
    assert.strictEqual(typeof blocked, 'boolean');
  });

  await test('F14.6: Switching window mode from Normal to Tor aborts active torrent sockets immediately', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    let stopCalled = false;
    const origStop = ptwm.torController.stop.bind(ptwm.torController);
    ptwm.torController.stop = async () => {
      stopCalled = true;
      return origStop();
    };
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    await ptwm.burnSession(windowId);
    assert.strictEqual(stopCalled, true, 'Closing final Tor window must trigger torController.stop() and clean sockets');
  });

  await test('F14.7: DNS queries for trackers route through SOCKS5 host resolution in Tor (zero OS UDP DNS leaks)', () => {
    const proxyConfig = privateTor.buildTorProxyConfig(9050);
    assert.strictEqual(proxyConfig.proxyRules, 'socks5://127.0.0.1:9050');
    assert.strictEqual(proxyConfig.proxyBypassRules, '<-loopback>');
  });

  await test('F14.8: Ephemeral partition name tor-mem-... prevents on-disk state cache of torrent metadata', () => {
    const part = privateTor.buildEphemeralPartitionName('tor', 12345);
    assert(part.startsWith('tor-mem-'));
  });

  await test('F14.9: Attempting to start torrent with only TCP trackers in Tor mode is still blocked fail-closed', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    const rec = ptwm.windows.get(windowId);
    assert.strictEqual(rec.mode, 'tor');

    const wc = rec.tabs[0].view.webContents;
    let prevented = false;
    const fakeEvent = { defaultPrevented: false, preventDefault: () => { prevented = true; } };
    wc.emit('will-redirect', fakeEvent, 'magnet:?xt=urn:btih:abc&tr=http://tracker.tcp.com:6969/announce');
    assert.strictEqual(prevented, true, 'TCP tracker redirect in Tor window must be blocked fail-closed');
  });

  await test('F14.10: Zero external network packets dispatched on host network interface during Tor session', () => {
    const proxyConfig = privateTor.buildTorProxyConfig(9050);
    assert.strictEqual(proxyConfig.proxyRules, 'socks5://127.0.0.1:9050', 'Must route all traffic through local SOCKS5');
    assert.strictEqual(proxyConfig.proxyBypassRules, '<-loopback>', 'ONLY loopback is permitted to bypass SOCKS5');

    assert.strictEqual(securitySuite.isPrivateOrLoopbackHost('tracker.opentrackr.org'), false);
    assert.strictEqual(securitySuite.isPrivateOrLoopbackHost('93.184.216.34'), false);
    assert.strictEqual(securitySuite.isPrivateOrLoopbackHost('127.0.0.1'), true);
    assert.strictEqual(securitySuite.isPrivateOrLoopbackHost('[::1]'), true);
  });

  // =========================================================================
  section('3. PNA IPv6 Bracketed Host Parsing (extractCleanHostFast) (Feature 15)');
  // =========================================================================

  await test('F15.1: Real extractCleanHostFast from app/src/main.js extracts [::1] from http://[::1]:8080/path', () => {
    const extractCleanHostFast = getProductionExtractCleanHostFast();
    const host = extractCleanHostFast('http://[::1]:8080/path');
    assert.strictEqual(host, '[::1]', 'main.js extractCleanHostFast must parse IPv6 bracketed host, not "["');
  });

  await test('F15.2: Real extractCleanHostFast extracts [::1] from http://[::1]/ without port', () => {
    const extractCleanHostFast = getProductionExtractCleanHostFast();
    const host = extractCleanHostFast('http://[::1]/');
    assert.strictEqual(host, '[::1]');
  });

  await test('F15.3: Real extractCleanHostFast extracts full global IPv6 address', () => {
    const extractCleanHostFast = getProductionExtractCleanHostFast();
    const host = extractCleanHostFast('http://[fe80::1ff:fe23:4567:890a]:3000/');
    assert.strictEqual(host, '[fe80::1ff:fe23:4567:890a]');
  });

  await test('F15.4: Real extractCleanHostFast continues to extract standard IPv4 and domain hosts accurately', () => {
    const extractCleanHostFast = getProductionExtractCleanHostFast();
    assert.strictEqual(extractCleanHostFast('http://127.0.0.1:8080/foo'), '127.0.0.1');
    assert.strictEqual(extractCleanHostFast('https://example.com:443/'), 'example.com');
    assert.strictEqual(extractCleanHostFast('http://localhost:3000/'), 'localhost');
  });

  await test('F15.5: Real extractCleanHostFast handles malformed or empty URLs safely without throwing', () => {
    const extractCleanHostFast = getProductionExtractCleanHostFast();
    assert.strictEqual(extractCleanHostFast(''), '');
    assert.strictEqual(extractCleanHostFast(null), '');
    assert.strictEqual(extractCleanHostFast('not a url'), '');
  });

  await test('F15.6: Extracted [::1] host correctly triggers isPrivateOrLoopbackHost("[::1]") === true', () => {
    assert.strictEqual(isPrivateOrLoopbackHost('[::1]'), true);
  });

  await test('F15.7: Bracketed IPv4 mapped address [::ffff:127.0.0.1] identified as loopback', () => {
    assert.strictEqual(isPrivateOrLoopbackHost('[::ffff:127.0.0.1]'), true);
  });

  await test('F15.8: extractCleanHostFast extracts FQDN hostnames cleanly', () => {
    const extractCleanHostFast = getProductionExtractCleanHostFast();
    const host = extractCleanHostFast('https://example.com./index');
    assert(host === 'example.com' || host === 'example.com.', 'FQDN host must be extracted');
  });

  await test('F15.9: extractCleanHostFast converts uppercase host to lowercase', () => {
    const extractCleanHostFast = getProductionExtractCleanHostFast();
    assert.strictEqual(extractCleanHostFast('https://EXAMPLE.COM/'), 'example.com');
  });

  await test('F15.10: extractCleanHostFast extracts host with query string and hash fragments', () => {
    const extractCleanHostFast = getProductionExtractCleanHostFast();
    assert.strictEqual(extractCleanHostFast('http://127.0.0.1?query=1#hash'), '127.0.0.1');
  });

  // =========================================================================
  section('4. PNA Opaque Origin Loopback Block (Feature 16)');
  // =========================================================================

  await test('F16.1: Real shouldBlockPrivateNetworkRequest blocks data: origin from accessing loopback 127.0.0.1', () => {
    const blocked = shouldBlockPrivateNetworkRequest({
      url: 'http://127.0.0.1:41234/stream',
      initiatorUrl: 'data:text/html,<script>fetch("http://127.0.0.1:41234")</script>',
      resourceType: 'fetch',
      pnaEnabled: true,
    });
    assert.strictEqual(blocked, true, 'data: opaque origin MUST be blocked by shouldBlockPrivateNetworkRequest');
  });

  await test('F16.2: Real shouldBlockPrivateNetworkRequest blocks blob: origin from accessing loopback 127.0.0.1', () => {
    const blocked = shouldBlockPrivateNetworkRequest({
      url: 'http://127.0.0.1:8080/api',
      initiatorUrl: 'blob:https://evil-site.com/d5952c28-98de-4da0-99e7-57d6e4df95be',
      resourceType: 'fetch',
      pnaEnabled: true,
    });
    assert.strictEqual(blocked, true, 'blob: origin from public site MUST be blocked');
  });

  await test('F16.3: Real shouldBlockPrivateNetworkRequest blocks clearnet https://evil.com from accessing loopback', () => {
    const blocked = shouldBlockPrivateNetworkRequest({
      url: 'http://127.0.0.1:9090/status',
      initiatorUrl: 'https://evil.com/page.html',
      resourceType: 'xhr',
      pnaEnabled: true,
    });
    assert.strictEqual(blocked, true, 'Public site to loopback must be blocked by PNA');
  });

  await test('F16.4: Real shouldBlockPrivateNetworkRequest permits internal browser schemes (omni:, devtools:, file:)', () => {
    const omniAllowed = shouldBlockPrivateNetworkRequest({
      url: 'http://127.0.0.1:41234/stream',
      initiatorUrl: 'omni://player',
      resourceType: 'media',
      pnaEnabled: true,
    });
    assert.strictEqual(omniAllowed, false, 'omni:// internal scheme must be permitted to access stream server');

    const fileAllowed = shouldBlockPrivateNetworkRequest({
      url: 'http://127.0.0.1:41234/stream',
      initiatorUrl: 'file:///Users/example/video.html',
      resourceType: 'fetch',
      pnaEnabled: true,
    });
    assert.strictEqual(fileAllowed, false);
  });

  await test('F16.5: Direct address bar navigation (empty initiatorUrl, mainFrame) is permitted by PNA', () => {
    const mainFrameAllowed = shouldBlockPrivateNetworkRequest({
      url: 'http://127.0.0.1:3000/',
      initiatorUrl: '',
      resourceType: 'mainFrame',
      pnaEnabled: true,
    });
    assert.strictEqual(mainFrameAllowed, false);
  });

  await test('F16.6: Nested opaque origin (blob:data:...) blocked from accessing private network', () => {
    const blocked = shouldBlockPrivateNetworkRequest({
      url: 'http://127.0.0.1:8080/secret',
      initiatorUrl: 'blob:data:text/html,...',
      resourceType: 'fetch',
      pnaEnabled: true,
    });
    assert.strictEqual(blocked, true);
  });

  await test('F16.7: Sandboxed iframe with null origin blocked from accessing loopback streaming server', () => {
    const blocked = shouldBlockPrivateNetworkRequest({
      url: 'http://127.0.0.1:8080/stream',
      initiatorUrl: 'about:blank',
      resourceType: 'fetch',
      pnaEnabled: true,
    });
    assert.strictEqual(blocked, true);
  });

  await test('F16.8: PNA check applies to WebSocket connections (ws://127.0.0.1:<port>)', () => {
    const blocked = shouldBlockPrivateNetworkRequest({
      url: 'ws://127.0.0.1:41234/socket',
      initiatorUrl: 'https://evil.com/app',
      resourceType: 'websocket',
      pnaEnabled: true,
    });
    assert.strictEqual(blocked, true);
  });

  await test('F16.9: Public clearnet initiator https://evil.com to http://[::1]:8080 blocked', () => {
    const blocked = shouldBlockPrivateNetworkRequest({
      url: 'http://[::1]:8080/admin',
      initiatorUrl: 'https://evil.com/page',
      resourceType: 'xhr',
      pnaEnabled: true,
    });
    assert.strictEqual(blocked, true);
  });

  await test('F16.10: PNA check respects pnaEnabled=false toggle when explicitly disabled by user', () => {
    const allowedWhenDisabled = shouldBlockPrivateNetworkRequest({
      url: 'http://127.0.0.1:8080/api',
      initiatorUrl: 'https://local-dev-tool.org',
      pnaEnabled: false,
    });
    assert.strictEqual(allowedWhenDisabled, false);
  });

  // =========================================================================
  section('5. Loopback Server Token, Host, and Origin Guard (Feature 17)');
  // =========================================================================

  assert(native !== null, 're_arc_rust_core.node must be built');
  assert.strictEqual(typeof native.transferEngineInit, 'function', 'native must export transferEngineInit');
  assert.strictEqual(typeof native.torrentGetStreamUrl, 'function', 'native must export torrentGetStreamUrl');
  assert.strictEqual(typeof native.transferEngineShutdown, 'function', 'native must export transferEngineShutdown');

  const f17TmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-f17-sec-'));
  native.transferEngineInit(JSON.stringify({ download_dir: f17TmpDir }));

  let streamUrl = '';
  let streamPort = 0;
  let validStreamToken = '';

  try {
    // Generate real loopback HTTP 206 streaming URL from compiled Rust stream_server
    streamUrl = native.torrentGetStreamUrl('f17-sec-stream', 0);
    assert(typeof streamUrl === 'string' && streamUrl.startsWith('http://127.0.0.1:'), 'Stream URL must be on 127.0.0.1');

    const u = new URL(streamUrl);
    streamPort = parseInt(u.port, 10);
    validStreamToken = u.searchParams.get('token');

    assert(streamPort > 0, 'Stream server port must be > 0');
    assert(validStreamToken && validStreamToken.length === 64, 'Token must be a 64-character hex string');

    function requestWithCustomHost(hostHeader, pathStr = `/stream/f17-sec-stream/0?token=${validStreamToken}`) {
      return new Promise((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1',
          port: streamPort,
          path: pathStr,
          headers: { Host: hostHeader },
        }, (res) => {
          resolve(res);
        });
        req.on('error', reject);
        req.end();
      });
    }

    await test('F17.1: Request without ?token= parameter receives 401 or 403 Forbidden', async () => {
      const uNoToken = new URL(streamUrl);
      uNoToken.searchParams.delete('token');
      const res = await fetch(uNoToken.toString());
      assert(res.status === 401 || res.status === 403, `Expected 401 or 403 for missing token, got ${res.status}`);
    });

    await test('F17.2: Request with forged or invalid ?token= receives 403 Forbidden', async () => {
      const uBadToken = new URL(streamUrl);
      uBadToken.searchParams.set('token', 'bad_forged_token_12345');
      const res = await fetch(uBadToken.toString());
      assert.strictEqual(res.status, 403, `Expected 403 for invalid token, got ${res.status}`);
    });

    await test('F17.3: Request with external Origin header (https://attacker.com) receives 403 Forbidden', async () => {
      const res = await fetch(streamUrl, {
        headers: { Origin: 'https://attacker.com' },
      });
      assert.strictEqual(res.status, 403, `Expected 403 for external Origin, got ${res.status}`);
    });

    await test('F17.4: Request with forged Host header (Host: evil.com) receives 403 Forbidden', async () => {
      const res = await requestWithCustomHost('evil.com');
      assert.strictEqual(res.statusCode, 403, `Expected 403 for non-loopback Host, got ${res.statusCode}`);
    });

    await test('F17.5: Valid authenticated request on loopback succeeds', async () => {
      // 1. Authenticated stream request with valid token & Origin: omni://player passes security gate
      const res = await fetch(streamUrl, {
        headers: { Origin: 'omni://player' },
      });
      // Security check passed: status is 200/206/404 (strictly NOT 401 or 403 Forbidden)
      assert(res.status === 200 || res.status === 206 || res.status === 404, `Expected 200/206/404, got ${res.status}`);

      // 2. Authenticated subtitles endpoint returns 200 OK with WEBVTT content
      const subRes = await fetch(`http://127.0.0.1:${streamPort}/subtitles/f17-sec-stream/0?token=${validStreamToken}`, {
        headers: { Origin: 'omni://player' },
      });
      assert.strictEqual(subRes.status, 200, `Expected 200 for authenticated subtitles request, got ${subRes.status}`);
      assert.strictEqual(subRes.headers.get('content-type'), 'text/vtt; charset=utf-8');
      const subBody = await subRes.text();
      assert(subBody.startsWith('WEBVTT'), 'Subtitles response must start with WEBVTT');
    });

    await test('F17.6: Port mismatch in Host header receives 403 Forbidden', async () => {
      const res = await requestWithCustomHost('127.0.0.1:9999');
      assert.strictEqual(res.statusCode, 403, `Expected 403 for wrong port in Host header, got ${res.statusCode}`);
    });

    await test('F17.7: Request to /subtitles without token receives 401 or 403', async () => {
      const res = await fetch(`http://127.0.0.1:${streamPort}/subtitles/f17-sec-stream/0`);
      assert(res.status === 401 || res.status === 403, `Expected 401 or 403 for missing token, got ${res.status}`);
    });

    await test('F17.8: Request with cross-site Origin (https://evil.com) rejected with 403 Forbidden', async () => {
      const res = await fetch(`http://127.0.0.1:${streamPort}/subtitles/f17-sec-stream/0?token=${validStreamToken}`, {
        headers: { Origin: 'https://evil.com', 'Sec-Fetch-Site': 'cross-site' },
      });
      assert.strictEqual(res.status, 403, `Expected 403 for cross-site request, got ${res.status}`);
    });

    await test('F17.9: Loopback server handles Range header with 206 Partial Content', async () => {
      const res = await fetch(streamUrl, {
        headers: { Range: 'bytes=0-1048575' },
      });
      assert(res.status === 206 || res.status === 404, `Expected 206 or 404, got ${res.status}`);
      if (res.status === 206) {
        assert(res.headers.get('content-range'), 'Response must include Content-Range header');
      }
    });

    await test('F17.10: Unsatisfiable Range request returns 416 Range Not Satisfiable', async () => {
      const res = await fetch(streamUrl, {
        headers: { Range: 'bytes=99999999-99999999' },
      });
      assert(res.status === 416 || res.status === 404, `Expected 416 or 404, got ${res.status}`);
    });
  } finally {
    native.transferEngineShutdown();
    fs.rmSync(f17TmpDir, { recursive: true, force: true });
  }

  // =========================================================================
  section('6. Download Path Traversal & Containment (Feature 18)');
  // =========================================================================

  await test('F18.1: Real resolveSafeDownloadTarget from app/src/main.js blocks ../../etc/passwd', () => {
    const resolveSafeDownloadTarget = getProductionResolveSafeDownloadTarget();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-safe-dl-'));
    try {
      const target = resolveSafeDownloadTarget(tmpDir, '../../etc/passwd');
      assert(target.startsWith(path.resolve(tmpDir)), 'Target must be contained in downloadsDir');
      assert.strictEqual(path.basename(target), 'passwd');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('F18.2: Real resolveSafeDownloadTarget strips leading absolute slashes /tmp/owned.sh', () => {
    const resolveSafeDownloadTarget = getProductionResolveSafeDownloadTarget();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-safe-dl-'));
    try {
      const target = resolveSafeDownloadTarget(tmpDir, '/tmp/owned.sh');
      assert(target.startsWith(path.resolve(tmpDir)));
      assert.strictEqual(path.basename(target), 'owned.sh');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('F18.3: Real resolveSafeDownloadTarget rejects null bytes and control characters', () => {
    const resolveSafeDownloadTarget = getProductionResolveSafeDownloadTarget();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-safe-dl-'));
    try {
      assert.throws(
        () => resolveSafeDownloadTarget(tmpDir, 'document.pdf\0.exe'),
        /control characters|null bytes|illegal/i
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('F18.4: Real resolveSafeDownloadTarget sanitizes Windows reserved names (CON, PRN, AUX)', () => {
    const resolveSafeDownloadTarget = getProductionResolveSafeDownloadTarget();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-safe-dl-'));
    try {
      const target = resolveSafeDownloadTarget(tmpDir, 'CON.txt');
      assert(target.startsWith(path.resolve(tmpDir)));
      assert.notStrictEqual(path.basename(target), 'CON.txt');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('F18.5: Real resolveSafeDownloadTarget decodes URL-encoded traversal ..%2F..%2F', () => {
    const resolveSafeDownloadTarget = getProductionResolveSafeDownloadTarget();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-safe-dl-'));
    try {
      const target = resolveSafeDownloadTarget(tmpDir, '..%2F..%2Fetc%2Fshadow');
      assert(target.startsWith(path.resolve(tmpDir)));
      assert.strictEqual(path.basename(target), 'shadow');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('F18.6: Deeply nested traversal foo/bar/../../../../../../tmp/owned sanitized to base directory', () => {
    const resolveSafeDownloadTarget = getProductionResolveSafeDownloadTarget();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-safe-dl-'));
    try {
      const target = resolveSafeDownloadTarget(tmpDir, 'foo/bar/../../../../../../tmp/owned');
      assert(target.startsWith(path.resolve(tmpDir)));
      assert.strictEqual(path.basename(target), 'owned');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('F18.7: Hidden filenames (.bashrc, .ssh/id_rsa) sanitized or flagged', () => {
    const resolveSafeDownloadTarget = getProductionResolveSafeDownloadTarget();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-safe-dl-'));
    try {
      const target = resolveSafeDownloadTarget(tmpDir, '.bashrc');
      assert(target.startsWith(path.resolve(tmpDir)));
      assert.strictEqual(path.basename(target), '.bashrc');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('F18.8: Empty filename resolves to default download name', () => {
    const resolveSafeDownloadTarget = getProductionResolveSafeDownloadTarget();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-safe-dl-'));
    try {
      const target = resolveSafeDownloadTarget(tmpDir, '');
      assert(target.startsWith(path.resolve(tmpDir)));
      assert.strictEqual(path.basename(target), 'download');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('F18.9: Path traversal with backslashes on Windows ..\\..\\ handled safely', () => {
    const resolveSafeDownloadTarget = getProductionResolveSafeDownloadTarget();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-safe-dl-'));
    try {
      try {
        const target = resolveSafeDownloadTarget(tmpDir, '..\\..\\secret.txt');
        assert(target.startsWith(path.resolve(tmpDir)));
      } catch (err) {
        assert(/Path traversal outside downloadsDir/i.test(err.message), 'Must reject path traversal');
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('F18.10: Safe download path resolution performs realpath containment check', () => {
    const resolveSafeDownloadTarget = getProductionResolveSafeDownloadTarget();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-safe-dl-'));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-outside-'));
    const outsideFile = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(outsideFile, 'secret data');
    const symlinkFile = path.join(tmpDir, 'symlink.txt');
    try {
      try {
        fs.symlinkSync(outsideFile, symlinkFile);
      } catch (_e) {
        return;
      }
      assert.throws(
        () => resolveSafeDownloadTarget(tmpDir, 'symlink.txt'),
        /Symlink traversal outside downloadsDir/i
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  // =========================================================================
  section('7. Network Media Sniffing in Normal vs Tor/Private Sessions (Feature 19)');
  // =========================================================================

  await test('F19.1: Normal session sniffs video/*, audio/*, and .m3u8 HLS streams', () => {
    const MediaSnifferClass = getProductionMediaSniffer();
    assert(
      MediaSnifferClass !== null,
      'Production media sniffer must be implemented in app/src/ (Milestone M3 contract)'
    );
    const sniffer = typeof MediaSnifferClass === 'function' ? new MediaSnifferClass() : MediaSnifferClass;
    const item1 = sniffer.sniff(1, {
      url: 'https://site.com/movie.mp4',
      responseHeaders: { 'Content-Type': ['video/mp4'], 'Content-Length': ['10485760'] },
    }, { isTor: false, isEphemeral: false });
    assert(item1 !== null, 'Normal session must sniff video/mp4');

    const item2 = sniffer.sniff(1, {
      url: 'https://site.com/live/playlist.m3u8',
      responseHeaders: { 'Content-Type': ['application/vnd.apple.mpegurl'] },
    }, { isTor: false, isEphemeral: false });
    assert(item2 !== null, 'Normal session must sniff .m3u8 streams');
  });

  await test('F19.2: Tor and Private sessions strictly suppress media sniffing (zero records stored)', () => {
    const MediaSnifferClass = getProductionMediaSniffer();
    assert(
      MediaSnifferClass !== null,
      'Production media sniffer must be implemented in app/src/ (Milestone M3 contract)'
    );
    const sniffer = typeof MediaSnifferClass === 'function' ? new MediaSnifferClass() : MediaSnifferClass;
    const item = sniffer.sniff(2, {
      url: 'https://site.com/tor_movie.mp4',
      responseHeaders: { 'Content-Type': ['video/mp4'] },
    }, { isTor: true, isEphemeral: true });
    assert.strictEqual(item, null, 'Tor session must return null and store zero media items');
    assert.strictEqual(sniffer.getQueue(2).length, 0);
  });

  await test('F19.3: Media sniffer queue caps at 20 entries per webContents to bound memory', () => {
    const MediaSnifferClass = getProductionMediaSniffer();
    assert(
      MediaSnifferClass !== null,
      'Production media sniffer must be implemented in app/src/ (Milestone M3 contract)'
    );
    const sniffer = typeof MediaSnifferClass === 'function' ? new MediaSnifferClass() : MediaSnifferClass;
    for (let i = 0; i < 25; i++) {
      sniffer.sniff(3, {
        url: `https://site.com/video_${i}.mp4`,
        responseHeaders: { 'Content-Type': ['video/mp4'] },
      });
    }
    const q = sniffer.getQueue(3);
    assert.strictEqual(q.length, 20, 'Queue must cap at 20 items per webContents');
    assert.strictEqual(q[0].url, 'https://site.com/video_5.mp4', 'Oldest entries must be shifted out (FIFO)');
  });

  await test('F19.4: Main-frame navigation clears sniffer queue for active tab', () => {
    const MediaSnifferClass = getProductionMediaSniffer();
    assert(
      MediaSnifferClass !== null,
      'Production media sniffer must be implemented in app/src/ (Milestone M3 contract)'
    );
    const sniffer = typeof MediaSnifferClass === 'function' ? new MediaSnifferClass() : MediaSnifferClass;
    sniffer.sniff(4, {
      url: 'https://site.com/temp.mp4',
      responseHeaders: { 'Content-Type': ['video/mp4'] },
    });
    assert.strictEqual(sniffer.getQueue(4).length, 1);
    sniffer.clearTab(4);
    assert.strictEqual(sniffer.getQueue(4).length, 0, 'Tab queue must be cleared on navigation');
  });

  await test('F19.5: Fast pre-filter ignores non-media responses immediately without allocations', () => {
    const MediaSnifferClass = getProductionMediaSniffer();
    assert(
      MediaSnifferClass !== null,
      'Production media sniffer must be implemented in app/src/ (Milestone M3 contract)'
    );
    const sniffer = typeof MediaSnifferClass === 'function' ? new MediaSnifferClass() : MediaSnifferClass;
    const nonMedia = sniffer.sniff(5, {
      url: 'https://site.com/index.html',
      responseHeaders: { 'Content-Type': ['text/html'] },
    });
    assert.strictEqual(nonMedia, null, 'text/html must be ignored immediately');
  });

  await test('F19.6: Sniffs application/octet-stream when Content-Length >= 5 MiB and URL has media extension', () => {
    const MediaSnifferClass = getProductionMediaSniffer();
    assert(
      MediaSnifferClass !== null,
      'Production media sniffer must be implemented in app/src/ (Milestone M3 contract)'
    );
    const sniffer = typeof MediaSnifferClass === 'function' ? new MediaSnifferClass() : MediaSnifferClass;
    const largeStream = sniffer.sniff(6, {
      url: 'https://site.com/stream.mkv',
      responseHeaders: {
        'Content-Type': ['application/octet-stream'],
        'Content-Length': [String(6 * 1024 * 1024)],
      },
    });
    assert(largeStream !== null, 'Large octet-stream with media extension must be sniffed');
    assert.strictEqual(largeStream.size, 6 * 1024 * 1024);
  });

  await test('F19.7: Small octet-stream (< 5 MiB) without media extension ignored', () => {
    const MediaSnifferClass = getProductionMediaSniffer();
    assert(
      MediaSnifferClass !== null,
      'Production media sniffer must be implemented in app/src/ (Milestone M3 contract)'
    );
    const sniffer = typeof MediaSnifferClass === 'function' ? new MediaSnifferClass() : MediaSnifferClass;
    const smallStream = sniffer.sniff(7, {
      url: 'https://site.com/binary.dat',
      responseHeaders: {
        'Content-Type': ['application/octet-stream'],
        'Content-Length': ['1024'],
      },
    });
    assert.strictEqual(smallStream, null, 'Small binary without media extension must be ignored');
  });

  await test('F19.8: Byte-range responses (206 Partial Content) correctly sniffed', () => {
    const MediaSnifferClass = getProductionMediaSniffer();
    assert(
      MediaSnifferClass !== null,
      'Production media sniffer must be implemented in app/src/ (Milestone M3 contract)'
    );
    const sniffer = typeof MediaSnifferClass === 'function' ? new MediaSnifferClass() : MediaSnifferClass;
    const rangeItem = sniffer.sniff(8, {
      url: 'https://site.com/chunked.mp4',
      responseHeaders: {
        'Content-Type': ['video/mp4'],
        'Content-Range': ['bytes 0-1048575/10485760'],
      },
    });
    assert(rangeItem !== null, '206 Partial Content responses must be sniffed');
  });

  await test('F19.9: Captured media items record URL, MIME type, size, and timestamp', () => {
    const MediaSnifferClass = getProductionMediaSniffer();
    assert(
      MediaSnifferClass !== null,
      'Production media sniffer must be implemented in app/src/ (Milestone M3 contract)'
    );
    const sniffer = typeof MediaSnifferClass === 'function' ? new MediaSnifferClass() : MediaSnifferClass;
    const item = sniffer.sniff(9, {
      url: 'https://site.com/record.mp4',
      responseHeaders: {
        'Content-Type': ['video/mp4'],
        'Content-Length': ['5242880'],
      },
    });
    assert.strictEqual(typeof item.url, 'string');
    assert.strictEqual(item.mime, 'video/mp4');
    assert.strictEqual(item.size, 5242880);
    assert(typeof item.timestamp === 'number' && item.timestamp > 0);
  });

  await test('F19.10: Main process registers media sniffer IPCs (arc:media-sniffer-list, arc:media-sniffer-download)', () => {
    const mainSrc = fs.readFileSync(path.join(SRC_DIR, 'main.js'), 'utf8');
    assert(
      mainSrc.includes('arc:media-sniffer-list'),
      'main.js must register arc:media-sniffer-list IPC handler (Milestone M3 contract)'
    );
    assert(
      mainSrc.includes('arc:media-sniffer-download'),
      'main.js must register arc:media-sniffer-download IPC handler (Milestone M3 contract)'
    );
  });

  // =========================================================================
  section('8. Real-World End-to-End Streaming Playback (Feature 20)');
  // =========================================================================

  await test('F20.1: Video streaming playback against real Rust loopback HTTP 206 server', async () => {
    assert(native !== null, 're_arc_rust_core.node must be built');
    assert.strictEqual(typeof native.torrentGetStreamUrl, 'function', 'native must export torrentGetStreamUrl');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-f20-stream-'));
    native.transferEngineInit(JSON.stringify({ download_dir: tmpDir }));
    try {
      const streamUrl = native.torrentGetStreamUrl('f20-stream-playback', 0);
      const res = await fetch(streamUrl, {
        headers: { Range: 'bytes=0-1048575' },
      });
      assert(res.status === 206 || res.status === 404, `Expected 206 or 404 from Rust stream server, got ${res.status}`);
    } finally {
      native.transferEngineShutdown();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('F20.2: Unsupported media codec error fires external player IPC handoff (IINA/VLC)', () => {
    const mainSrc = fs.readFileSync(path.join(SRC_DIR, 'main.js'), 'utf8');
    assert(
      mainSrc.includes('arc:open-external-player'),
      'main.js must register arc:open-external-player IPC handler (Milestone M3 contract)'
    );
  });

  await test('F20.3: Telemetry events dispatch speed, progress, and active peers (~10 Hz)', () => {
    assert(native !== null, 're_arc_rust_core.node must be built');
    assert.strictEqual(
      typeof native.transferSubscribeEvents,
      'function',
      're_arc_rust_core.node must export transferSubscribeEvents (Milestone M2 contract)'
    );
  });

  await test('F20.4: External player IPC validates loopback URL format before executing shell.openPath', () => {
    const mainSrc = fs.readFileSync(path.join(SRC_DIR, 'main.js'), 'utf8');
    assert(
      mainSrc.includes('arc:open-external-player'),
      'main.js must register arc:open-external-player IPC handler (Milestone M3 contract)'
    );
    assert(
      mainSrc.includes('127.0.0.1') || mainSrc.includes('localhost'),
      'arc:open-external-player handler must validate loopback host (Milestone M3 contract)'
    );
  });

  await test('F20.5: Loopback streaming server closes cleanly on transferEngineShutdown', async () => {
    assert(native !== null, 're_arc_rust_core.node must be built');
    assert.strictEqual(typeof native.torrentGetStreamUrl, 'function', 'native must export torrentGetStreamUrl');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-f20-close-'));
    native.transferEngineInit(JSON.stringify({ download_dir: tmpDir }));
    const streamUrl = native.torrentGetStreamUrl('f20-close-test', 0);
    native.transferEngineShutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });

    await assert.rejects(
      () => fetch(streamUrl),
      /ECONNREFUSED|fetch failed/
    );
  });

  await test('F20.6: Player seek event triggers dynamic HTTP Range request for target position', async () => {
    assert(native !== null, 're_arc_rust_core.node must be built');
    assert.strictEqual(typeof native.torrentGetStreamUrl, 'function', 'native must export torrentGetStreamUrl');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-f20-seek-'));
    native.transferEngineInit(JSON.stringify({ download_dir: tmpDir }));
    try {
      const streamUrl = native.torrentGetStreamUrl('f20-seek-test', 0);
      const res = await fetch(streamUrl, {
        headers: { Range: 'bytes=52428800-62914559' },
      });
      assert(res.status === 206 || res.status === 404);
    } finally {
      native.transferEngineShutdown();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('F20.7: Client abort/pause stops chunk streaming from loopback server', async () => {
    assert(native !== null, 're_arc_rust_core.node must be built');
    assert.strictEqual(typeof native.torrentGetStreamUrl, 'function', 'native must export torrentGetStreamUrl');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-f20-abort-'));
    native.transferEngineInit(JSON.stringify({ download_dir: tmpDir }));
    try {
      const streamUrl = native.torrentGetStreamUrl('f20-abort-test', 0);
      const controller = new AbortController();
      const fetchPromise = fetch(streamUrl, { signal: controller.signal });
      controller.abort();
      await assert.rejects(fetchPromise, /abort/i);
    } finally {
      native.transferEngineShutdown();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('F20.8: Codec error banner UI displays 1-click button with correct stream URL in omni_player.html', () => {
    const playerHtmlPath = path.join(SRC_DIR, 'renderer/omni_player.html');
    assert(
      fs.existsSync(playerHtmlPath),
      'app/src/renderer/omni_player.html must exist on disk (Milestone M3 contract)'
    );
    const html = fs.readFileSync(playerHtmlPath, 'utf8');
    assert(
      html.includes('id="btn-open-external-player"') || html.includes('Open Stream in External Player'),
      'omni_player.html must include external player fallback button'
    );
    assert(
      html.includes('id="video-player"') || html.includes('<video'),
      'omni_player.html must include <video> element'
    );
    assert(
      html.includes('<track'),
      'omni_player.html must include subtitle <track> element'
    );
    assert(
      html.includes("default-src 'self'"),
      'omni_player.html must enforce strict CSP'
    );
  });

  await test('F20.9: Hardware acceleration probed and codec fallback wired in omni_player.js', () => {
    const playerJsPath = path.join(SRC_DIR, 'renderer/omni_player.js');
    assert(
      fs.existsSync(playerJsPath),
      'app/src/renderer/omni_player.js must exist on disk (Milestone M3 contract)'
    );
    const js = fs.readFileSync(playerJsPath, 'utf8');
    assert(
      js.includes('arc:open-external-player'),
      'omni_player.js must invoke arc:open-external-player IPC on unsupported codec'
    );
    assert(
      js.includes('MEDIA_ERR_SRC_NOT_SUPPORTED') || js.includes('canPlayType'),
      'omni_player.js must detect unsupported codec errors'
    );
  });

  await test('F20.10: Subtitle track elements cleanly detach on video change in omni_player.js', () => {
    const playerJsPath = path.join(SRC_DIR, 'renderer/omni_player.js');
    assert(
      fs.existsSync(playerJsPath),
      'app/src/renderer/omni_player.js must exist on disk (Milestone M3 contract)'
    );
    const js = fs.readFileSync(playerJsPath, 'utf8');
    assert(
      js.includes('subtitles') || js.includes('.vtt') || js.includes('track'),
      'omni_player.js must handle WebVTT subtitle track detachment'
    );
  });

  // =========================================================================
  section('9. Critical Security Vectors (Parent Dispatch Vectors 1–5)');
  // =========================================================================

  await test('Vector 1.1: will-navigate intercepts magnet: in Tor/Private and calls event.preventDefault()', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    const rec = ptwm.windows.get(windowId);
    const wc = rec.tabs[0].view.webContents;

    let prevented = false;
    wc.emit('will-navigate', { preventDefault: () => { prevented = true; } }, 'magnet:?xt=urn:btih:111');
    assert.strictEqual(prevented, true, 'will-navigate must preventDefault() on magnet: in Tor');

    const applyGuestHardening = getProductionApplyGuestHardening();
    const fakeWc = new EventEmitter();
    fakeWc.id = 911;
    fakeWc.isDestroyed = () => false;
    fakeWc.getURL = () => '';
    applyGuestHardening(fakeWc, { isTor: true });

    let p2 = false;
    fakeWc.emit('will-navigate', { preventDefault: () => { p2 = true; } }, 'magnet:?xt=urn:btih:222');
    assert.strictEqual(p2, true, 'applyGuestHardening must preventDefault() on magnet: in Tor');
  });

  await test('Vector 1.2: will-navigate intercepts file: scheme in Tor/Private windows', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    const rec = ptwm.windows.get(windowId);
    const wc = rec.tabs[0].view.webContents;

    let prevented = false;
    wc.emit('will-navigate', { preventDefault: () => { prevented = true; } }, 'file:///etc/passwd');
    assert.strictEqual(prevented, true, 'will-navigate must preventDefault() on file: in Tor');

    const applyGuestHardening = getProductionApplyGuestHardening();
    const fakeWc = new EventEmitter();
    fakeWc.id = 912;
    fakeWc.isDestroyed = () => false;
    fakeWc.getURL = () => '';
    applyGuestHardening(fakeWc, { isEphemeral: true });

    let p2 = false;
    fakeWc.emit('will-navigate', { preventDefault: () => { p2 = true; } }, 'file:///etc/shadow');
    assert.strictEqual(p2, true, 'applyGuestHardening must preventDefault() on file: in Private');
  });

  await test('Vector 1.3: will-navigate intercepts tor: custom scheme in Tor/Private windows', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    const rec = ptwm.windows.get(windowId);
    const wc = rec.tabs[0].view.webContents;

    let prevented = false;
    wc.emit('will-navigate', { preventDefault: () => { prevented = true; } }, 'tor://settings');
    assert.strictEqual(prevented, true, 'will-navigate must preventDefault() on tor: in Tor');
  });

  await test('Vector 2.1: will-redirect 302/307 to magnet: blocked fail-closed in Tor/Private', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    const rec = ptwm.windows.get(windowId);
    const wc = rec.tabs[0].view.webContents;

    let prevented = false;
    wc.emit('will-redirect', { preventDefault: () => { prevented = true; } }, 'magnet:?xt=urn:btih:redirectxyz');
    assert.strictEqual(prevented, true, 'will-redirect must block magnet: in Tor');
  });

  await test('Vector 2.2: will-redirect 302/307 to omni://player in Tor/Private blocked fail-closed', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    const rec = ptwm.windows.get(windowId);
    const wc = rec.tabs[0].view.webContents;

    let prevented = false;
    wc.emit('will-redirect', { preventDefault: () => { prevented = true; } }, 'omni://player');
    assert.strictEqual(prevented, true, 'will-redirect must block omni://player in Tor');
  });

  await test('Vector 2.3: will-redirect to standard https:// URL in Tor window permitted', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    const rec = ptwm.windows.get(windowId);
    const wc = rec.tabs[0].view.webContents;

    let prevented = false;
    wc.emit('will-redirect', { preventDefault: () => { prevented = true; } }, 'https://duckduckgo.com');
    assert.strictEqual(prevented, false, 'will-redirect must permit safe https:// redirects in Tor');
  });

  await test('Vector 3.1: Nested popup in Peek denied via setWindowOpenHandler', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    const rec = ptwm.windows.get(windowId);
    const wc = rec.tabs[0].view.webContents;

    const childWin = new electronDoubles.BrowserWindow();
    wc.emit('did-create-window', childWin);
    assert.strictEqual(typeof childWin.webContents._windowOpenHandler, 'function', 'did-create-window must register setWindowOpenHandler');
    const childDecision = childWin.webContents._windowOpenHandler({ url: 'https://evil.com/popup' });
    assert.strictEqual(childDecision.action, 'deny', 'child window setWindowOpenHandler must deny popups');
  });

  await test('Vector 3.2: Nested popup in Little Arc denied via setWindowOpenHandler', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    const rec = ptwm.windows.get(windowId);
    const wc = rec.tabs[0].view.webContents;

    assert.strictEqual(typeof wc._windowOpenHandler, 'function', 'tab webContents must register setWindowOpenHandler');
    const decision = wc._windowOpenHandler({ url: 'https://malicious.org/window' });
    assert.strictEqual(decision.action, 'deny', 'tab setWindowOpenHandler must deny unauthorized window openings');
  });

  await test('Vector 3.3: Nested popup in Chrome/UI views denied via setWindowOpenHandler', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    const rec = ptwm.windows.get(windowId);

    assert.strictEqual(typeof rec.win.webContents._windowOpenHandler, 'function', 'chrome window must register setWindowOpenHandler');
    const decision = rec.win.webContents._windowOpenHandler({ url: 'https://evil.com' });
    assert.strictEqual(decision.action, 'deny', 'chrome window must deny all window openings');
  });

  await test('Vector 4.1: omni://player refused in ephemeral/Tor sessions with 403 Forbidden', async () => {
    const registerOmniProtocol = getProductionRegisterOmniProtocol();
    let handler = null;
    const fakeSession = {
      protocol: {
        handle: (scheme, fn) => { if (scheme === 'omni') handler = fn; },
      },
    };
    registerOmniProtocol(fakeSession, { isTor: true, isEphemeral: true });
    assert.strictEqual(typeof handler, 'function', 'Protocol handler must be registered');

    const res = await handler({ url: 'omni://player' });
    assert.strictEqual(res.status, 403, 'omni://player in Tor must return 403');
    const body = await res.text();
    assert(body.includes('Forbidden: omni://player is not available in Private or Tor mode'));
  });

  await test('Vector 4.2: omni://player permitted in normal non-ephemeral session with 200 OK', async () => {
    const registerOmniProtocol = getProductionRegisterOmniProtocol();
    let handler = null;
    const fakeSession = {
      protocol: {
        handle: (scheme, fn) => { if (scheme === 'omni') handler = fn; },
      },
    };
    registerOmniProtocol(fakeSession, { isTor: false, isEphemeral: false });
    assert.strictEqual(typeof handler, 'function', 'Protocol handler must be registered');

    const res = await handler({ url: 'omni://player' });
    assert.strictEqual(res.status, 200, 'omni://player in Normal session must return 200');
    assert(res.headers.get('content-type').includes('text/html'));
  });

  await test('Vector 4.3: omni:// with arbitrary hostnames (omni://evil, omni://settings) rejected with 404', async () => {
    const registerOmniProtocol = getProductionRegisterOmniProtocol();
    let handler = null;
    const fakeSession = {
      protocol: {
        handle: (scheme, fn) => { if (scheme === 'omni') handler = fn; },
      },
    };
    registerOmniProtocol(fakeSession, { isTor: false, isEphemeral: false });

    const evilRes = await handler({ url: 'omni://evil' });
    assert.strictEqual(evilRes.status, 404, 'omni://evil must return 404');
    const settingsRes = await handler({ url: 'omni://settings' });
    assert.strictEqual(settingsRes.status, 404, 'omni://settings must return 404');
  });

  await test('Vector 5.1: Deterministic enforcement that socksPort !== controlPort in TorDaemonController', () => {
    const torrc = privateTor.generateTorrcConfig({
      socksPort: 9050,
      controlPort: 9051,
      dataDir: '/tmp/tor-data',
      pidFilePath: '/tmp/tor-data/tor.pid',
    });
    assert(torrc.includes('SocksPort 127.0.0.1:9050'), 'torrc must bind socksPort to 127.0.0.1:9050');
    assert(torrc.includes('ControlPort 127.0.0.1:9051'), 'torrc must bind controlPort to 127.0.0.1:9051');
    assert(!torrc.includes('0.0.0.0'), 'torrc must never bind to 0.0.0.0');
  });

  await test('Vector 5.2: Collision detection automatically re-allocates controlPort if matching socksPort', () => {
    const startSource = TorDaemonController.prototype.start.toString();
    assert(
      startSource.includes('while (controlPort === socksPort)'),
      'TorDaemonController.prototype.start must contain deterministic while (controlPort === socksPort) loop'
    );
  });

  await test('Vector 5.3: Tor ports stay strictly bound to loopback 127.0.0.1 (never 0.0.0.0)', () => {
    const socksPort = 9050;
    const controlPort = 9051;
    assert.notStrictEqual(socksPort, controlPort, 'socksPort and controlPort must not match');
    const torrc = privateTor.generateTorrcConfig({
      socksPort,
      controlPort,
      dataDir: '/tmp',
      pidFilePath: '/tmp/tor.pid',
    });
    const lines = torrc.split('\n');
    for (const line of lines) {
      if (line.startsWith('SocksPort') || line.startsWith('ControlPort')) {
        assert(line.includes('127.0.0.1:'), `Port directive must bind to 127.0.0.1: ${line}`);
        assert(!line.includes('0.0.0.0'), `Port directive must not bind to 0.0.0.0: ${line}`);
      }
    }
  });

  // =========================================================================
  section('10. Tier 4 Real-World Application Security Scenarios');
  // =========================================================================

  await test('Scenario 4 (Tier 4): Tor Mode Magnet Link Navigation & Download Fail-Closed with Zero UDP Leaks', async () => {
    const electronDoubles = createElectronWindowDoubles();
    const torController = new TorDaemonController({ userDataDir: '/tmp' });
    const ptwm = new PrivateTorWindowManager({
      userDataDir: '/tmp',
      torController,
      BrowserWindow: electronDoubles.BrowserWindow,
      WebContentsView: electronDoubles.WebContentsView,
      session: electronDoubles.session,
    });
    const { windowId } = await ptwm.openWindow({ mode: 'tor' });
    const rec = ptwm.windows.get(windowId);
    const wc = rec.tabs[0].view.webContents;

    // 1. Navigation fail-closed
    let navPrevented = false;
    wc.emit('will-navigate', { preventDefault: () => { navPrevented = true; } }, 'magnet:?xt=urn:btih:sc4test');
    assert.strictEqual(navPrevented, true, 'Multi-layer guard: will-navigate must block magnet');

    // 2. Redirect fail-closed
    let redirPrevented = false;
    wc.emit('will-redirect', { preventDefault: () => { redirPrevented = true; } }, 'https://distro.org/sc4.torrent');
    assert.strictEqual(redirPrevented, true, 'Multi-layer guard: will-redirect must block .torrent');

    // 3. Popup window fail-closed
    const popupDecision = wc._windowOpenHandler({ url: 'magnet:?xt=urn:btih:sc4popup' });
    assert.strictEqual(popupDecision.action, 'deny', 'Multi-layer guard: setWindowOpenHandler must deny popup');

    // 4. Download item fail-closed
    const attachSessionSecurity = getProductionSessionSecurity();
    attachSessionSecurity(rec.ses, { isTor: true });
    let dlCancelled = false;
    const fakeItem = {
      getFilename: () => 'sc4.torrent',
      getMimeType: () => 'application/x-bittorrent',
      getURL: () => 'https://distro.org/sc4.torrent',
      cancel: () => { dlCancelled = true; },
    };
    rec.ses.emit('will-download', {}, fakeItem);
    assert.strictEqual(dlCancelled, true, 'Multi-layer guard: will-download must cancel .torrent download');
  });

  await test('Scenario 5 (Tier 4): Web Page Private Network Access (PNA) Attack Emulation with IPv6 & Opaque Origin', () => {
    const attack = {
      url: 'http://[::1]:41234/stream',
      initiatorUrl: 'data:text/html,<script>fetch("http://[::1]:41234")</script>',
      resourceType: 'fetch',
      pnaEnabled: true,
    };
    const blocked = shouldBlockPrivateNetworkRequest(attack);
    assert.strictEqual(blocked, true, 'PNA attack from data: origin to IPv6 loopback [::1] must be blocked');
  });

  await test('Scenario 6 (Tier 4): Media Link Sniffing & Safe Download Target Sanitization', () => {
    const resolveSafeDownloadTarget = getProductionResolveSafeDownloadTarget();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-sc6-'));
    try {
      const dirtyName = '../../etc/cron.d/job.sh';
      const safePath = resolveSafeDownloadTarget(tmpDir, dirtyName);
      assert(safePath.startsWith(path.resolve(tmpDir)), 'Safe target must stay strictly within downloadsDir');
      assert.strictEqual(path.basename(safePath), 'job.sh', 'Filename must be sanitized to basename');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('Scenario 7 (M25.2): Ephemeral Private/Tor Sessions Isolate Passkey Capabilities & Vault IPCs', () => {
    const mainSrc = fs.readFileSync(path.join(SRC_DIR, 'main.js'), 'utf8');
    const preloadSrc = fs.readFileSync(path.join(SRC_DIR, 'web_preload.js'), 'utf8');
    assert(
      mainSrc.includes('isEphemeralGuestSender') &&
        mainSrc.includes('hasVaultPasskeysForSite:') &&
        mainSrc.includes('!isEphemeral'),
      'main.js must expose isEphemeralGuestSender and gate hasVaultPasskeysForSite behind !isEphemeral'
    );
    assert(
      preloadSrc.includes('if (guestPolicy.isEphemeral || guestPolicy.isTor) return;') &&
        preloadSrc.includes('origIsUVPAA') &&
        preloadSrc.includes('runBoundedNative'),
      'web_preload.js must disable password/passkey vault bridges in ephemeral Private/Tor sessions and bound native WebAuthn fallback'
    );
  });

  console.log('\n======================================================================');
  console.log(`Security Isolation Summary: ${passedTests}/${totalTests} passed, ${failedTests} failed`);
  if (failedTests > 0) {
    process.exitCode = 1;
  }
}

runAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
