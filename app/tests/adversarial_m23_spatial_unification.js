#!/usr/bin/env node
// Copyright (c) 2026 Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

/**
 * ============================================================================
 * Phase 23 Adversarial Spatial Unification Verification Suite (M23)
 * Verifies 100% spatial & aesthetic parity across Main, Workspace, Private,
 * Tor, Little Arc, HTTPS-Only Warning, and Start Fallback surfaces.
 * ============================================================================
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const APP_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(APP_DIR, 'src');

const layout = require(path.join(SRC_DIR, 'spatial_window_layout'));
const { WorkspaceWindowManager } = require(path.join(SRC_DIR, 'workspace_window_manager'));
const { PrivateTorWindowManager } = require(path.join(SRC_DIR, 'private_tor_manager'));
const securitySuite = require(path.join(SRC_DIR, 'security_suite'));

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

function readSrc(relPath) {
  return fs.readFileSync(path.join(SRC_DIR, relPath), 'utf8');
}

function rectsOverlap(a, b) {
  if (!a || !b) return false;
  return !(
    a.x + a.width <= b.x ||
    b.x + b.width <= a.x ||
    a.y + a.height <= b.y ||
    b.y + b.height <= a.y
  );
}

function createSpatialElectronDoubles() {
  let nextWcId = 700;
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
      this._dtOpened = false;
      this._canGoBack = false;
      this._canGoForward = false;
      this.sentMessages = [];
      this.findCalls = [];
      this.stopFindCalls = [];
    }
    isDestroyed() { return this._destroyed; }
    getURL() { return this._url; }
    getTitle() { return 'Spatial Page'; }
    setZoomFactor(z) { this._zoom = z; }
    getZoomFactor() { return this._zoom; }
    setDevToolsWebContents(dtWc) { this._devToolsTarget = dtWc; }
    openDevTools() { this._dtOpened = true; }
    closeDevTools() {
      const wasOpen = Boolean(this._dtOpened);
      this._devToolsTarget = null;
      this._dtOpened = false;
      if (wasOpen) this.emit('devtools-closed');
    }
    isDevToolsOpened() { return Boolean(this._dtOpened); }
    findInPage(q, opts) { this.findCalls.push({ q, opts }); }
    stopFindInPage(act) { this.stopFindCalls.push(act); }
    print(_opts, cb) { if (typeof cb === 'function') cb(true); }
    send(ch, ...args) { this.sentMessages.push({ ch, args }); }
    async loadURL(url) {
      this._url = url;
      this.emit('did-finish-load');
    }
    reload() {}
    reloadIgnoringCache() {}
    goBack() {}
    goForward() {}
    canGoBack() { return this._canGoBack; }
    canGoForward() { return this._canGoForward; }
    focus() {}
    setWindowOpenHandler() {}
    setAudioMuted() {}
  }

  class FakeWebContentsView {
    constructor(opts = {}) {
      this.opts = opts;
      this.webContents = new FakeWebContents();
      this.bounds = { x: 0, y: 0, width: 800, height: 600 };
      this.visible = true;
      this.bgColor = '';
      this.borderRadius = 0;
      createdViews.push(this);
    }
    setBounds(b) { this.bounds = { ...b }; }
    setVisible(v) { this.visible = Boolean(v); }
    setBackgroundColor(c) { this.bgColor = c; }
    setBorderRadius(r) { this.borderRadius = r; }
  }

  class FakeBrowserWindow extends EventEmitter {
    constructor(opts = {}) {
      super();
      this.opts = opts;
      this.webContents = new FakeWebContents();
      this._destroyed = false;
      this._fullscreen = false;
      this._size = [opts.width || 1200, opts.height || 800];
      this.children = [];
      this.bgColor = opts.backgroundColor || '';
      this.windowButtonVisibilityCalls = [];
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
    isFullScreen() { return this._fullscreen; }
    setFullScreen(flag) {
      this._fullscreen = Boolean(flag);
      this.emit(this._fullscreen ? 'enter-full-screen' : 'leave-full-screen');
    }
    setWindowButtonVisibility(visible) {
      this.windowButtonVisibilityCalls.push(Boolean(visible));
    }
    setBackgroundColor(c) { this.bgColor = c; }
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

function getLastSentState(win, channel) {
  const msgs = win.webContents.sentMessages.filter((m) => m.ch === channel);
  return msgs.length > 0 ? msgs[msgs.length - 1].args[0] : null;
}

function buildManagerSpaces() {
  return [
    {
      id: 'sp_work',
      name: 'Work',
      profileId: 'prof_work',
      partition: 'persist:prof_work',
      theme: { primary: '#1e3a8a', secondary: '#0f172a', accent: '#60a5fa' },
    },
    {
      id: 'sp_research',
      name: 'Research',
      profileId: 'prof_research',
      partition: 'persist:prof_research',
      theme: { primary: '#064e3b', secondary: '#022c22', accent: '#34d399' },
    },
  ];
}

function createStubSecurityController() {
  return {
    installOnSession() {},
    attachTabWebContents() {},
    evaluateNavigation() { return { allow: true }; },
    getOnionUpgradeForUrl() { return null; },
  };
}

function createStubTorManager() {
  return {
    getStatus() {
      return {
        state: 'idle',
        installed: false,
        bootstrapProgress: 0,
        error: 'Official Tor Expert Bundle v16.0.1 required',
        socksPort: null,
      };
    },
  };
}

async function run() {
  section('1. Spatial Geometry & Palette Engine (spatial_window_layout.js)');

  await test('computeSpatialViewportLayout matches Main 244px sidebar, 8px inset, 10px radius', () => {
    const expanded = layout.computeSpatialViewportLayout({
      contentWidth: 1200,
      contentHeight: 800,
      sidebarWidth: 244,
      sidebarCollapsed: false,
      isFullscreen: false,
    });
    assert.strictEqual(expanded.inset, 8);
    assert.strictEqual(expanded.leftEdge, 244);
    assert.strictEqual(expanded.radius, 10);
    assert.deepStrictEqual(expanded.paneBounds, {
      x: 244,
      y: 8,
      width: 1200 - 244 - 8,
      height: 800 - 16,
    });
    assert.strictEqual(expanded.dtBarRect, null);

    const collapsed = layout.computeSpatialViewportLayout({
      contentWidth: 1200,
      contentHeight: 800,
      sidebarCollapsed: true,
      isFullscreen: false,
    });
    assert.strictEqual(collapsed.leftEdge, 8);
    assert.strictEqual(collapsed.radius, 10);
    assert.deepStrictEqual(collapsed.paneBounds, {
      x: 8,
      y: 8,
      width: 1184,
      height: 784,
    });

    const fullscreenCollapsed = layout.computeSpatialViewportLayout({
      contentWidth: 1440,
      contentHeight: 900,
      sidebarCollapsed: true,
      isFullscreen: true,
    });
    assert.strictEqual(fullscreenCollapsed.inset, 0);
    assert.strictEqual(fullscreenCollapsed.radius, 0);
    assert.deepStrictEqual(fullscreenCollapsed.paneBounds, {
      x: 0,
      y: 0,
      width: 1440,
      height: 900,
    });
  });

  await test('computeSpatialViewportLayout clamps sidebar width & keeps dtBarRect disjoint in bottom/right dock', () => {
    assert.strictEqual(layout.clampSidebarWidth(90), 200);
    assert.strictEqual(layout.clampSidebarWidth(500), 360);
    assert.strictEqual(layout.clampSidebarWidth(260), 260);
    assert.strictEqual(layout.clampSidebarWidth(NaN), 244);

    const dtBottom = layout.computeSpatialViewportLayout({
      contentWidth: 1200,
      contentHeight: 800,
      sidebarWidth: 244,
      dtMode: 'bottom',
      dtTabMatches: true,
      dtSize: 270,
    });
    assert.strictEqual(dtBottom.dtBarRect.height, 26);
    assert.strictEqual(dtBottom.paneBounds.y + dtBottom.paneBounds.height + 6, dtBottom.dtBarRect.y);
    assert.strictEqual(dtBottom.dtBarRect.y + dtBottom.dtBarRect.height, dtBottom.dtBounds.y);
    assert.strictEqual(rectsOverlap(dtBottom.paneBounds, dtBottom.dtBarRect), false);
    assert.strictEqual(rectsOverlap(dtBottom.dtBarRect, dtBottom.dtBounds), false);

    const dtRight = layout.computeSpatialViewportLayout({
      contentWidth: 1200,
      contentHeight: 800,
      sidebarWidth: 244,
      dtMode: 'right',
      dtTabMatches: true,
      dtSize: 360,
    });
    assert.strictEqual(dtRight.dtBarRect.height, 26);
    assert.strictEqual(dtRight.paneBounds.x + dtRight.paneBounds.width + 6, dtRight.dtBarRect.x);
    assert.strictEqual(dtRight.dtBarRect.x, dtRight.dtBounds.x);
    assert.strictEqual(dtRight.dtBarRect.y + dtRight.dtBarRect.height, dtRight.dtBounds.y);
    assert.strictEqual(rectsOverlap(dtRight.paneBounds, dtRight.dtBarRect), false);
    assert.strictEqual(rectsOverlap(dtRight.dtBarRect, dtRight.dtBounds), false);
  });

  await test('deriveWindowPalette yields Obsidian Private, Deep Violet Tor, and Space-themed Workspace palettes', () => {
    const priv = layout.deriveWindowPalette({ mode: 'private' });
    assert.strictEqual(priv.secondary, '#151426');
    assert.strictEqual(priv.primary, '#242142');

    const tor = layout.deriveWindowPalette({ mode: 'tor' });
    assert.strictEqual(tor.secondary, '#170f23');
    assert.strictEqual(tor.primary, '#2c1947');

    const ws = layout.deriveWindowPalette({
      mode: 'workspace',
      space: { name: 'Research', theme: { primary: '#064e3b', secondary: '#022c22', accent: '#34d399' } },
    });
    assert.strictEqual(ws.primary, '#064e3b');
    assert.strictEqual(ws.secondary, '#022c22');
    assert.strictEqual(ws.accent, '#34d399');
    assert.strictEqual(ws.modeLabel, 'Research Workspace');
  });

  section('2. WorkspaceWindowManager Spatial Shell Lifecycle');

  await test('WorkspaceWindowManager: 244px sidebar, ⌘S toggle, fullscreen radius, ⌘L/⌘F uncollapse, Space palette & DevTools dtBarRect', async () => {
    const doubles = createSpatialElectronDoubles();
    const spaces = buildManagerSpaces();
    const mgr = new WorkspaceWindowManager({
      BrowserWindow: doubles.BrowserWindow,
      WebContentsView: doubles.WebContentsView,
      session: doubles.session,
      workspacePreloadPath: path.join(SRC_DIR, 'workspace_preload.js'),
      workspaceHtmlPath: path.join(SRC_DIR, 'renderer', 'omni_workspace.html'),
      getSpacesSummary: () => spaces,
    });

    const { windowId } = await mgr.openWindow({ spaceId: 'sp_work', initialUrl: 'https://work.example' });
    const win = doubles.createdWindows[0];
    const rec = mgr.windows.get(windowId);
    const tabView = rec.tabs[0].view;

    assert.strictEqual(tabView.borderRadius, 10, 'Initial guest view must have 10px rounded corners');
    assert.strictEqual(tabView.bounds.x, 244, 'Initial guest view starts at 244px left sidebar edge');

    let st = getLastSentState(win, 'omni-workspace:state');
    assert.strictEqual(st.sidebarWidth, 244);
    assert.strictEqual(st.sidebarCollapsed, false);
    assert.strictEqual(st.palette.accent, '#60a5fa');

    // Toggle sidebar collapsed via ⌘S before-input-event on tab webContents
    let prevented = false;
    tabView.webContents.emit(
      'before-input-event',
      { preventDefault: () => { prevented = true; } },
      { type: 'keyDown', key: 's', meta: true, shift: false, alt: false, control: false }
    );
    assert.strictEqual(prevented, true, '⌘S must be intercepted');
    st = getLastSentState(win, 'omni-workspace:state');
    assert.strictEqual(st.sidebarCollapsed, true);
    assert.strictEqual(tabView.bounds.x, 8, 'Collapsed sidebar shrinks left edge to 8px matte rail');
    assert.strictEqual(win.windowButtonVisibilityCalls.includes(false), true, 'Traffic lights hide when sidebar collapsed');

    // Auto-uncollapse when triggering ⌘L or ⌘F while collapsed
    tabView.webContents.emit(
      'before-input-event',
      { preventDefault: () => {} },
      { type: 'keyDown', key: 'l', meta: true, shift: false, alt: false, control: false }
    );
    st = getLastSentState(win, 'omni-workspace:state');
    assert.strictEqual(st.sidebarCollapsed, false, '⌘L must auto-uncollapse sidebar');
    assert.strictEqual(tabView.bounds.x, 244);
    assert.strictEqual(win.windowButtonVisibilityCalls[win.windowButtonVisibilityCalls.length - 1], true);

    await mgr.handleAction({ windowId, action: 'toggle-sidebar', collapsed: true });
    assert.strictEqual(mgr.windows.get(windowId).sidebarCollapsed, true);
    mgr.dispatchMenuCommand(windowId, 'find');
    st = getLastSentState(win, 'omni-workspace:state');
    assert.strictEqual(st.sidebarCollapsed, false, '⌘F menu command must auto-uncollapse sidebar');

    // Resize sidebar width clamps 200..360
    await mgr.handleAction({ windowId, action: 'set-sidebar-width', width: 310 });
    assert.strictEqual(tabView.bounds.x, 310);
    await mgr.handleAction({ windowId, action: 'set-sidebar-width', width: 999 });
    assert.strictEqual(tabView.bounds.x, 360);

    // Fullscreen zeroes corner radius and frame inset, then restores on leave
    win.setFullScreen(true);
    assert.strictEqual(tabView.borderRadius, 0);
    assert.strictEqual(tabView.bounds.y, 0);
    win.setFullScreen(false);
    assert.strictEqual(tabView.borderRadius, 10);
    assert.strictEqual(tabView.bounds.y, 8);

    // Space switch updates Space palette
    await mgr.handleAction({ windowId, action: 'switch-space', spaceId: 'sp_research' });
    st = getLastSentState(win, 'omni-workspace:state');
    assert.strictEqual(st.palette.accent, '#34d399');

    // Docked DevTools bottom exposes 26px dtBarRect and rounds dtView to 10px
    await mgr.handleAction({ windowId, action: 'devtools-mode', mode: 'bottom' });
    st = getLastSentState(win, 'omni-workspace:state');
    assert.strictEqual(st.devToolsOpen, true);
    assert.strictEqual(st.dtBarRect.height, 26);
    assert.strictEqual(rec.dtView.borderRadius, 10);
    assert.strictEqual(rectsOverlap(tabView.bounds, st.dtBarRect), false);
    assert.strictEqual(rectsOverlap(st.dtBarRect, rec.dtView.bounds), false);

    win.destroy();
  });

  section('3. PrivateTorWindowManager Spatial Shell Lifecycle (Private & Tor)');

  await test('Private & Tor windows share 244px spatial sidebar, ⌘S toggle, fullscreen radius, canGoBack/Forward, and dtBarRect', async () => {
    const doubles = createSpatialElectronDoubles();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-m23-tor-'));
    try {
      const mgr = new PrivateTorWindowManager({
        userDataDir: tmpDir,
        BrowserWindow: doubles.BrowserWindow,
        WebContentsView: doubles.WebContentsView,
        session: doubles.session,
        privatePreloadPath: path.join(SRC_DIR, 'private_preload.js'),
        privateHtmlPath: path.join(SRC_DIR, 'renderer', 'omni_private.html'),
        isHiddenTestMode: true,
      });

      const { windowId: torWinId } = await mgr.openWindow({ mode: 'tor', initialUrl: 'about:blank' });
      const torWin = doubles.createdWindows[0];
      const torRec = mgr.windows.get(torWinId);
      const torTabView = torRec.tabs[0].view;

      assert.strictEqual(torTabView.borderRadius, 10);
      assert.strictEqual(torTabView.bounds.x, 244);

      let state = getLastSentState(torWin, 'omni-private:state');
      assert.strictEqual(state.mode, 'tor');
      assert.strictEqual(state.sidebarWidth, 244);
      assert.strictEqual(state.sidebarCollapsed, false);
      assert.strictEqual(state.palette.secondary, '#170f23');
      assert.strictEqual(state.tabs[0].canGoBack, false);
      assert.strictEqual(state.tabs[0].canGoForward, false);

      torTabView.webContents._canGoBack = true;
      await mgr.handleExtraAction(torWinId, 'set-sidebar-width', { width: 280 });
      state = getLastSentState(torWin, 'omni-private:state');
      assert.strictEqual(state.sidebarWidth, 280);
      assert.strictEqual(state.tabs[0].canGoBack, true);
      assert.strictEqual(torTabView.bounds.x, 280);

      // ⌘S collapses sidebar via _handleExtraShortcutInput / dispatchMenuCommand
      await mgr.handleExtraAction(torWinId, 'toggle-sidebar', { collapsed: true });
      assert.strictEqual(torTabView.bounds.x, 8);
      assert.strictEqual(torWin.windowButtonVisibilityCalls.includes(false), true);

      // ⌘F / focus-omnibar auto-uncollapses sidebar
      assert.strictEqual(await mgr.dispatchMenuCommand(torWinId, 'focus-omnibar'), true);
      assert.strictEqual(mgr.windows.get(torWinId).sidebarCollapsed, false);
      assert.strictEqual(torTabView.bounds.x, 280);

      // Fullscreen radius toggle
      torWin.setFullScreen(true);
      assert.strictEqual(torTabView.borderRadius, 0);
      assert.strictEqual(torTabView.bounds.y, 0);
      torWin.setFullScreen(false);
      assert.strictEqual(torTabView.borderRadius, 10);
      assert.strictEqual(torTabView.bounds.y, 8);

      // Right-docked DevTools exposes dtBarRect
      await mgr.handleExtraAction(torWinId, 'devtools-mode', { mode: 'right' });
      state = getLastSentState(torWin, 'omni-private:state');
      assert.strictEqual(state.devToolsOpen, true);
      assert.strictEqual(state.dtBarRect.height, 26);
      assert.strictEqual(torRec.dtView.borderRadius, 10);
      assert.strictEqual(rectsOverlap(torTabView.bounds, state.dtBarRect), false);
      assert.strictEqual(rectsOverlap(state.dtBarRect, torRec.dtView.bounds), false);

      torWin.destroy();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  section('4. Renderer & Secondary Surface Spatial Consistency + Web Guidance Compliance');

  await test('spatial_shell.css enforces dark scheme, thin scrollbars, wrapping Tor copy & DevTools card backdrop', () => {
    const css = readSrc('renderer/spatial_shell.css');
    assert(css.includes('color-scheme: dark;'), 'spatial_shell.css must set color-scheme: dark in :root');
    assert(css.includes('--sidebar-width: 244px;'), 'spatial_shell.css must default sidebar to 244px');
    assert(css.includes('--frame-inset: 8px;'), 'spatial_shell.css must default frame inset to 8px');
    assert(css.includes('--web-radius: 10px;'), 'spatial_shell.css must default web corner radius to 10px');
    assert(css.includes('scrollbar-width: thin;'), 'spatial_shell.css must style scrollbars consistently');
    assert(css.includes('.tor-banner-text') && css.includes('overflow-wrap: anywhere;'), 'Tor notice text must wrap cleanly');
    assert(css.includes('min-inline-size: 0;'), 'Flex containers holding long strings must set min-inline-size: 0');
    assert(css.includes('.dt-strip::after'), 'Docked DevTools strip must fill corner backdrop under rounded dtView');
  });

  await test('omni_workspace.html & omni_private.html unify spatial chrome & preserve required hooks without regressions', () => {
    const wsHtml = readSrc('renderer/omni_workspace.html');
    const ptHtml = readSrc('renderer/omni_private.html');

    for (const [label, html] of [['omni_workspace.html', wsHtml], ['omni_private.html', ptHtml]]) {
      assert(html.includes('href="./spatial_shell.css"'), `${label} must link spatial_shell.css`);
      assert(html.includes('class="arc-sidebar"'), `${label} must use vertical .arc-sidebar`);
      assert(html.includes('class="arc-frame-perimeter"'), `${label} must include matte .arc-frame-perimeter`);
      assert(html.includes('class="sidebar-collapse-rail"'), `${label} must include collapsed expand rail`);
      assert(html.includes('class="sidebar-find-panel"'), `${label} must embed Find panel in sidebar`);
      assert(html.includes('class="dt-strip"'), `${label} must render .dt-strip over dtBarRect`);
      assert(html.includes('class="spatial-toast"'), `${label} must render separate floating .spatial-toast`);
      assert(html.includes('stroke-width="1.5"'), `${label} must use unified 1.5px SVG stroke icons`);
      assert(html.includes('aria-hidden="true"'), `${label} must mark decorative SVGs aria-hidden="true"`);
      assert(!html.includes('role="menu"'), `${label} must not misapply role="menu" on simple button popovers`);
    }

    assert(ptHtml.includes('#151426') && ptHtml.includes('#170f23'), 'omni_private.html must retain canonical obsidian/tor hexes');
    assert(ptHtml.includes('function syncChromeHeight()'), 'omni_private.html must keep syncChromeHeight() compatibility helper');
    assert(!ptHtml.includes('reportChromeHeight'), 'omni_private.html must never call deprecated reportChromeHeight');
    assert(
      !ptHtml.includes('modeBadge.textContent = msg') && !ptHtml.includes('modeBadge.textContent = text'),
      'Toast messages must never overwrite #mode-badge'
    );
  });

  await test('Secondary surfaces (HTTPS warning, Start fallback, Little Arc inset) match unified design system', () => {
    const warnUrl = securitySuite.buildHttpsWarningDataUrl({
      httpUrl: 'http://http-only.example/login',
      httpsUrl: 'https://http-only.example/login',
      reason: 'ERR_CONNECTION_REFUSED',
    });
    const warnHtml = decodeURIComponent(warnUrl.split(',')[1]);
    assert(warnHtml.includes('http-only.example'), 'HTTPS warning must render target hostname');
    assert(warnHtml.includes('color-scheme: dark;'), 'HTTPS warning must set color-scheme: dark');
    assert(
      warnHtml.includes('#161b30') && warnHtml.includes('#0b0e18') && warnHtml.includes('#7d9cff'),
      'HTTPS warning must match Obsidian-Indigo palette'
    );
    assert(warnHtml.includes(':focus-visible'), 'HTTPS warning buttons must define :focus-visible');
    assert(warnHtml.includes('<svg'), 'HTTPS warning must use unified crisp SVG shield');

    const mainJs = readSrc('main.js');
    assert(
      mainJs.includes('const inset = isFull ? 0 : 8;') &&
        mainJs.includes('const topBar = 46;') &&
        mainJs.includes('width: Math.max(100, w - inset * 2)'),
      'Little Arc must use 8px frame inset'
    );
    assert(mainJs.includes("theme?.primary") && mainJs.includes("theme?.accent"), 'Little Arc must receive active Space palette query params');
    assert(
      mainJs.includes('const OMNI_START_FALLBACK_HTML') &&
        mainJs.includes('#10162b') &&
        mainJs.includes('#080b14') &&
        mainJs.includes('#8b5cf6'),
      'Start Fallback HTML must use Obsidian-Indigo styling'
    );

    const stylesCss = readSrc('renderer/styles.css');
    assert(stylesCss.includes('height: 46px;'), 'Little Arc header bar should align at 46px');
  });

  section('5. Unified Edit-URL Priority, Floating Command Bar Overlay & Adblock Method Parity');

  await test('Main Command Bar Edit-URL places active URL first ahead of Favorites and forceNavigate reloads same URL', () => {
    const appJs = readSrc('renderer/app.js');
    const mainJs = readSrc('main.js');
    const stylesCss = readSrc('renderer/styles.css');

    assert(
      appJs.includes("renderCommandBarResults(els.cmdInput.value, { initialUrlPrefill: true })"),
      'openCommandBar("url") must pass initialUrlPrefill: true instead of empty query'
    );
    assert(
      appJs.includes('if (isInitialPrefill && trimmed)') &&
        appJs.includes('updateCommandBarDom([buildDirectNavigateItem(trimmed, true), ...candidateItems])'),
      'renderCommandBarResults must render active URL at index 0 before Favorites when prefilling Edit URL'
    );
    assert(
      appJs.includes('if (e.isComposing || e.keyCode === 229) return;'),
      'Main Command Bar, Toolbar URL bar, and Find bar must guard Enter against IME composition (keyCode 229)'
    );
    assert(
      mainJs.includes('if (pane.forceNavigate && pane.url) {') &&
        !mainJs.includes('if (pane.forceNavigate && pane.url && pane.url !== currentLoaded)'),
      'pane.forceNavigate must reload even when pane.url === currentLoaded'
    );
    assert(
      stylesCss.includes('dialog::backdrop') && stylesCss.includes('overscroll-behavior: contain'),
      'styles.css must contain modal backdrop overscroll-behavior: contain'
    );
  });

  await test('Workspace, Private & Tor share floating Command Bar dialog, IME guards, and valid script syntax', () => {
    const wsHtml = readSrc('renderer/omni_workspace.html');
    const ptHtml = readSrc('renderer/omni_private.html');
    const spatialCss = readSrc('renderer/spatial_shell.css');

    assert(
      spatialCss.includes('.spatial-cmd-dialog[open]') &&
        spatialCss.includes('dialog::backdrop') &&
        !/(?:^|\n)\.spatial-cmd-dialog\s*\{[^}]*\bdisplay\s*:/.test(spatialCss),
      'spatial_shell.css must scope display:flex strictly to .spatial-cmd-dialog[open]'
    );

    for (const [label, html] of [['omni_workspace.html', wsHtml], ['omni_private.html', ptHtml]]) {
      assert(html.includes('id="spatial-cmd-dialog"'), `${label} must embed #spatial-cmd-dialog`);
      assert(html.includes('closedby="any"'), `${label} Command Bar dialog must support closedby="any"`);
      assert(html.includes('e.keyCode === 229'), `${label} must guard Enter against IME keyCode 229`);
      assert(html.includes("set-overlay-open"), `${label} must toggle native view visibility around modal overlay`);
      assert(!html.includes('role="dialog"') && !html.includes('aria-modal') && !html.includes('role="menu"'), `${label} must keep native dialog semantics clean`);

      const scriptMatch = html.match(/<script>([\s\S]*)<\/script>/);
      assert(scriptMatch && scriptMatch[1], `${label} inline script must exist`);
      assert.doesNotThrow(() => new vm.Script(scriptMatch[1]), `${label} inline script must parse cleanly`);
    }

    assert(
      !ptHtml.includes('favoritesByProfile') && !ptHtml.includes('archivedTabs'),
      'Private/Tor floating Command Bar must strictly isolate RAM tabs and never read persistent history/favorites'
    );
  });

  await test('Workspace, Private & Tor managers hide/restore WebContentsView during set-overlay-open', async () => {
    const doubles = createSpatialElectronDoubles();
    const spaces = buildManagerSpaces();

    const wsMgr = new WorkspaceWindowManager({
      BrowserWindow: doubles.BrowserWindow,
      WebContentsView: doubles.WebContentsView,
      session: doubles.session,
      workspacePreloadPath: path.join(SRC_DIR, 'workspace_preload.js'),
      workspaceHtmlPath: path.join(SRC_DIR, 'renderer', 'omni_workspace.html'),
      getSpacesSummary: () => spaces,
    });
    const wsOpened = await wsMgr.openWindow({ spaceId: 'sp_work', initialUrl: 'https://example.com' });
    const wsRec = wsMgr.windows.get(wsOpened.windowId);
    const wsTabView = wsRec.tabs[0].view;
    assert.strictEqual(wsTabView.visible, true);

    await wsMgr.handleAction({ windowId: wsOpened.windowId, action: 'set-overlay-open', open: true });
    assert.strictEqual(wsTabView.visible, false, 'Workspace tab view must hide when overlay modal opens');
    await wsMgr.handleAction({ windowId: wsOpened.windowId, action: 'set-overlay-open', open: false });
    assert.strictEqual(wsTabView.visible, true, 'Workspace tab view must restore when overlay modal closes');
    await wsMgr.handleAction({ windowId: wsOpened.windowId, action: 'new-tab', input: '!w electron' });
    assert(wsRec.tabs[wsRec.tabs.length - 1].url.includes('wikipedia.org'), 'Workspace new-tab with input must normalize !bang URLs');
    wsRec.win.destroy();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-m23-overlay-'));
    try {
      const ptMgr = new PrivateTorWindowManager({
        userDataDir: tmpDir,
        BrowserWindow: doubles.BrowserWindow,
        WebContentsView: doubles.WebContentsView,
        session: doubles.session,
        privatePreloadPath: path.join(SRC_DIR, 'private_preload.js'),
        privateHtmlPath: path.join(SRC_DIR, 'renderer', 'omni_private.html'),
        isHiddenTestMode: true,
      });

      for (const mode of ['private', 'tor']) {
        const opened = await ptMgr.openWindow({ mode, initialUrl: 'https://example.org' });
        const rec = ptMgr.windows.get(opened.windowId);
        const tabView = rec.tabs[0].view;
        assert.strictEqual(tabView.visible, true);
        await ptMgr.handleExtraAction(opened.windowId, 'set-overlay-open', { open: true });
        assert.strictEqual(tabView.visible, false, `${mode} tab view must hide during set-overlay-open`);
        await ptMgr.handleExtraAction(opened.windowId, 'set-overlay-open', { open: false });
        assert.strictEqual(tabView.visible, true, `${mode} tab view must restore after set-overlay-open=false`);
        await ptMgr.burnSession(opened.windowId);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('Native re_arc_rust_core.node adblockCheckUrl honors 4th HTTP method arg (GET vs POST on $method=get)', () => {
    const native = require(path.join(APP_DIR, 'native', 're_arc_rust_core.node'));
    assert.strictEqual(typeof native.adblockCheckUrl, 'function');
    native.adblockInit([
      '/\\.googlevideo\\.com\\/videoplayback\\?expire=/$xhr,3p,method=get,domain=www.youtube.com',
    ]);
    const getRes = native.adblockCheckUrl(
      'https://rr1---sn-q4fl6nlz.googlevideo.com/videoplayback?expire=1700000000&id=1',
      'https://www.youtube.com/watch?v=test',
      'xmlhttprequest',
      'GET'
    );
    const postRes = native.adblockCheckUrl(
      'https://rr1---sn-q4fl6nlz.googlevideo.com/videoplayback?expire=1700000000&id=1',
      'https://www.youtube.com/watch?v=test',
      'xmlhttprequest',
      'POST'
    );
    assert.strictEqual(getRes.matched, true, 'GET request must match $method=get rule');
    assert.strictEqual(postRes.matched, false, 'POST SABR request must NOT match $method=get rule');
  });

  await test('M25.2 Floating Omni Vault bubble is non-blocking, uses sandboxed WebContentsView, and syncs Workspace layout', async () => {
    const appJs = readSrc('renderer/app.js');
    const stylesCss = readSrc('renderer/styles.css');
    const mainJs = readSrc('main.js');
    const preloadPath = path.join(SRC_DIR, 'credential_bubble_preload.js');
    const htmlPath = path.join(SRC_DIR, 'renderer', 'credential_bubble.html');

    assert(fs.existsSync(preloadPath), 'credential_bubble_preload.js must exist');
    assert(fs.existsSync(htmlPath), 'credential_bubble.html must exist');
    const preloadSrc = fs.readFileSync(preloadPath, 'utf8');
    const htmlSrc = fs.readFileSync(htmlPath, 'utf8');

    const fnLockStart = appJs.indexOf('function isOverlayLockingFloatingSidebar()');
    const fnLockEnd = appJs.indexOf('function pushSidebarHoverMeta()');
    const fnLockBody = appJs.slice(fnLockStart, fnLockEnd);
    assert(
      !fnLockBody.includes('credentialPromptBanner'),
      'isOverlayLockingFloatingSidebar must NOT lock webpage interaction when Omni Vault popup is open'
    );

    const fnShowStart = appJs.indexOf('function showCredentialPromptBanner(prompt)');
    const fnShowEnd = appJs.indexOf('async function resolveActiveCredentialPrompt(decision)');
    const fnShowBody = appJs.slice(fnShowStart, fnShowEnd);
    assert(
      !fnShowBody.includes('refreshOverlayState('),
      'showCredentialPromptBanner must NOT call refreshOverlayState() to promote full-window shellUiView'
    );
    assert(
      fnShowBody.includes("prompt.kind === 'passkey-empty'"),
      'showCredentialPromptBanner must handle passkey-empty prompt'
    );
    assert(
      stylesCss.includes('opacity: 0;') && stylesCss.includes('pointer-events: none;'),
      'Mirror .credential-prompt-banner must set opacity:0 and pointer-events:none'
    );

    assert(
      preloadSrc.includes("contextBridge.exposeInMainWorld") &&
        preloadSrc.includes("'arc:vault-resolve-prompt'") &&
        !preloadSrc.includes('nodeIntegration'),
      'credential_bubble_preload.js must expose minimal contextBridge API'
    );
    assert(
      htmlSrc.includes('id="btn-close"') &&
        htmlSrc.includes('e.keyCode === 229') &&
        htmlSrc.includes("currentPrompt.kind === 'passkey-empty'"),
      'credential_bubble.html must include visible close button, IME keyCode 229 guard, and passkey-empty UI'
    );
    const scriptMatch = htmlSrc.match(/<script>([\s\S]*)<\/script>/);
    assert(scriptMatch && scriptMatch[1], 'credential_bubble.html inline script must exist');
    assert.doesNotThrow(() => new vm.Script(scriptMatch[1]), 'credential_bubble.html inline script must parse cleanly');

    assert(
      mainJs.includes('CREDENTIAL_BUBBLE_PRELOAD_PATH') &&
        mainJs.includes('sandbox: true') &&
        mainJs.includes('syncMainCredentialBubbleState') &&
        mainJs.includes('syncWorkspaceCredentialBubble'),
      'main.js must host sandboxed per-window credentialBubbleView synced across Main and Workspace windows'
    );

    const doubles = createSpatialElectronDoubles();
    const spaces = buildManagerSpaces();
    let layoutCallbackCalls = 0;
    const wsMgr = new WorkspaceWindowManager({
      BrowserWindow: doubles.BrowserWindow,
      WebContentsView: doubles.WebContentsView,
      session: doubles.session,
      workspacePreloadPath: path.join(SRC_DIR, 'workspace_preload.js'),
      workspaceHtmlPath: path.join(SRC_DIR, 'renderer', 'omni_workspace.html'),
      getSpacesSummary: () => spaces,
      onLayoutUpdated: () => {
        layoutCallbackCalls += 1;
      },
    });
    const wsOpened = await wsMgr.openWindow({ spaceId: 'sp_work', initialUrl: 'https://example.com' });
    await wsMgr.handleAction({ windowId: wsOpened.windowId, action: 'set-overlay-open', open: true });
    assert(layoutCallbackCalls >= 2, 'WorkspaceWindowManager must notify onLayoutUpdated on layout & overlay changes');
    wsMgr.windows.get(wsOpened.windowId)?.win?.destroy();
  });

  await test('M25.2 VaultEngine.hasPasskeysForHost accurately gates WebAuthn platform availability without spoofing unstored sites', () => {
    const { VaultEngine } = require(path.join(SRC_DIR, 'vault_engine'));
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-m25-2-vault-'));
    try {
      const vault = new VaultEngine({ userDataDir: tmpDir });
      assert.strictEqual(
        vault.hasPasskeysForHost('facebook.com'),
        false,
        'Unstored site facebook.com must report false'
      );
      const created = vault.createPasskey({
        origin: 'https://account.example.org',
        rpId: 'example.org',
        rpName: 'Example Org',
        userIdB64Url: Buffer.from('user-1').toString('base64url'),
        userName: 'user@example.org',
        userDisplayName: 'Example User',
        challengeB64Url: Buffer.from('challenge-bytes-123').toString('base64url'),
      });
      assert.strictEqual(created.ok, true, 'createPasskey should succeed in test vault');
      assert.strictEqual(vault.hasPasskeysForHost('example.org'), true, 'Exact rpId host must match');
      assert.strictEqual(
        vault.hasPasskeysForHost('https://login.example.org/auth'),
        true,
        'Subdomain URL of stored rpId must match'
      );
      assert.strictEqual(vault.hasPasskeysForHost('badexample.org'), false, 'Non-suffix domain must not match');
      assert.strictEqual(vault.hasPasskeysForHost('facebook.com'), false, 'Unrelated host must still be false');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('M25.2 ensureCredentialBubbleRecord captures hostWinId safely and never accesses destroyed BaseWindow/WebContents .id getters on close', () => {
    const EventEmitter = require('node:events');
    const mainJs = readSrc('main.js');
    const fnStart = mainJs.indexOf('function safeGetWinId(');
    const fnEnd = mainJs.indexOf('const pendingPermissionPrompts =');
    const fnBlock = mainJs.slice(fnStart, fnEnd);

    const ensureStart = fnBlock.indexOf('function ensureCredentialBubbleRecord(');
    const ensureEnd = fnBlock.indexOf('function showCredentialBubbleForPrompt(');
    const ensureBody = fnBlock.slice(ensureStart, ensureEnd);
    assert(
      ensureBody.includes('const hostWinId = safeGetWinId(win);') &&
        !ensureBody.includes('win.id'),
      'ensureCredentialBubbleRecord must capture hostWinId up front via safeGetWinId(win) and never read win.id in close handlers'
    );

    // Execute real extracted helpers in VM against a strict BaseWindow double whose .id throws after destruction
    const winMap = new Map();
    const wcSet = new Set();
    let createdBubbleWc = null;
    class StrictBaseWindow extends EventEmitter {
      constructor(id) {
        super();
        this._id = id;
        this._destroyed = false;
        this.contentView = { addChildView: () => {} };
      }
      isDestroyed() {
        return this._destroyed;
      }
      get id() {
        if (this._destroyed) throw new TypeError('Object has been destroyed');
        return this._id;
      }
      destroyNow() {
        this._destroyed = true;
        this.emit('closed');
      }
    }
    class StrictWebContents extends EventEmitter {
      constructor(id) {
        super();
        this._id = id;
        this._destroyed = false;
      }
      isDestroyed() {
        return this._destroyed;
      }
      get id() {
        if (this._destroyed) throw new TypeError('Object has been destroyed');
        return this._id;
      }
      setWindowOpenHandler() {}
      loadFile() {
        return Promise.resolve();
      }
      close() {
        if (this._destroyed) throw new TypeError('Object has been destroyed');
        this._destroyed = true;
        this.emit('destroyed');
      }
    }
    class StrictWebContentsView {
      constructor() {
        this.webContents = new StrictWebContents(909);
        createdBubbleWc = this.webContents;
      }
      setBackgroundColor() {}
      setBorderRadius() {}
      setVisible() {}
    }

    const sandbox = {
      IS_SMOKE_TEST: false,
      CREDENTIAL_BUBBLE_PRELOAD_PATH: '/tmp/cred_preload.js',
      CREDENTIAL_BUBBLE_HTML_PATH: '/tmp/cred_bubble.html',
      WebContentsView: StrictWebContentsView,
      BrowserWindow: StrictBaseWindow,
      mainWindow: null,
      workspaceWindowManager: null,
      privateTorWindowManager: null,
      knownGuestWebContents: new Map(),
      littleArcEntries: new Map(),
      pendingCredentialPrompts: new Map(),
      viewportManager: null,
      sidebarHoverMonitor: null,
      sendToShell: () => {},
      wipeSecretBuffer: () => {},
      showNativeToastOverlay: () => {},
      require,
      crypto,
      Map,
      Set,
      Promise,
    };
    vm.createContext(sandbox);
    vm.runInContext(
      `${fnBlock}\nthis._exports = { ensureCredentialBubbleRecord, credentialBubbleRecords, credentialBubbleWcIds, destroyAllCredentialBubbles };`,
      sandbox
    );

    const mockWin = new StrictBaseWindow(4242);
    sandbox.mainWindow = mockWin;
    const rec = sandbox._exports.ensureCredentialBubbleRecord({
      win: mockWin,
      isLittle: false,
      workspaceWinId: null,
    });
    assert.strictEqual(rec.winId, 4242);
    assert.strictEqual(sandbox._exports.credentialBubbleRecords.has(4242), true);
    assert.strictEqual(sandbox._exports.credentialBubbleWcIds.has(909), true);

    // Destroy child webContents AFTER parent window has already been destroyed (exact Electron app.exit order)
    mockWin.destroyNow();
    assert.strictEqual(sandbox._exports.credentialBubbleRecords.has(4242), false);
    assert.strictEqual(sandbox._exports.credentialBubbleWcIds.has(909), false);
    assert.strictEqual(createdBubbleWc.isDestroyed(), true);

    // Also test reverse order: win destroyed -> external wc destroyed event firing afterward
    const mockWin2 = new StrictBaseWindow(5353);
    sandbox.mainWindow = mockWin2;
    sandbox._exports.ensureCredentialBubbleRecord({ win: mockWin2, isLittle: false, workspaceWinId: null });
    mockWin2._destroyed = true;
    createdBubbleWc.emit('destroyed');
    mockWin2.emit('closed');
    assert.strictEqual(sandbox._exports.credentialBubbleRecords.has(5353), false);
  });

  section('6. M25.3 Facebook WebAuthn Checkpoint Recovery & Unified Spatial Docked DevTools UI/UX');

  await test('M25.3 WebAuthn reports UVPAA=true while gating CMA, offers Try Another Way, and clicks Thử cách khác DOM control', async () => {
    const preloadSrc = readSrc('web_preload.js');
    const mainJs = readSrc('main.js');
    const bubbleHtml = readSrc('renderer/credential_bubble.html');
    const appJs = readSrc('renderer/app.js');

    assert(
      bubbleHtml.includes('Try Another Way') &&
        appJs.includes('Try Another Way') &&
        bubbleHtml.includes("mappedDecision = 'alternate'") &&
        appJs.includes("? 'alternate'") &&
        mainJs.includes('tryAlternateMethod: true') &&
        mainJs.includes("'arc:guest-reveal-alternate-auth'"),
      'M25.3 passkey-empty flow must expose Try Another Way -> alternate decision across bubble, app, main & preload'
    );

    // Execute real setupGuestPasskeyWebAuthnBridge inside VM with Facebook-like checkpoint DOM
    const fnStart = preloadSrc.indexOf('function setupGuestPasskeyWebAuthnBridge()');
    const fnEnd = preloadSrc.indexOf('// ============================================================================\n// 8. Dia Browser');
    assert(fnStart !== -1 && fnEnd > fnStart, 'setupGuestPasskeyWebAuthnBridge block must be extractable');
    const bridgeFnSrc = preloadSrc.slice(fnStart, fnEnd);

    let continueClicks = 0;
    let tryAnotherClicks = 0;
    let tryAnotherScrolls = 0;
    const makeDomNode = ({ label, hidden = false, disabled = false, onClick }) => ({
      disabled,
      textContent: label,
      value: '',
      contains: () => false,
      getAttribute: (k) => (k === 'aria-label' ? label : null),
      getBoundingClientRect: () => (hidden ? { width: 0, height: 0 } : { width: 180, height: 42 }),
      scrollIntoView: () => {
        if (onClick === 'tryAnother') tryAnotherScrolls += 1;
      },
      focus: () => {},
      click: () => {
        if (onClick === 'continue') continueClicks += 1;
        else if (onClick === 'tryAnother') tryAnotherClicks += 1;
      },
    });
    const domNodes = [
      makeDomNode({ label: 'Tiếp tục', onClick: 'continue' }),
      makeDomNode({ label: 'Thử cách khác (ẩn)', hidden: true, onClick: 'tryAnother' }),
      makeDomNode({ label: 'Thử cách khác', hidden: false, onClick: 'tryAnother' }),
    ];

    const ipcListeners = new Map();
    const ipcInvokeCalls = [];
    const windowListeners = new Map();
    const fakeCredProto = {
      create: async () => { throw new Error('native create unavailable'); },
      get: async () => { throw new Error('native get unavailable'); },
    };
    const fakeNavigator = { credentials: Object.create(fakeCredProto) };
    const fakePKC = class FakePublicKeyCredential {};
    fakePKC.isUserVerifyingPlatformAuthenticatorAvailable = async () => false;
    fakePKC.isConditionalMediationAvailable = async () => false;
    fakePKC.getClientCapabilities = async () => ({ hybridTransport: true });

    let executedMainWorldScript = '';
    const bridgeSandbox = {
      URL,
      Set,
      Map,
      Promise,
      DOMException,
      JSON,
      Array,
      Boolean,
      Number,
      String,
      Date,
      Math,
      Object,
      CustomEvent: class CustomEvent {
        constructor(type, init = {}) {
          this.type = type;
          this.detail = init.detail;
        }
        stopImmediatePropagation() {}
      },
      setTimeout,
      clearTimeout,
      crypto: {
        getRandomValues: (arr) => require('node:crypto').randomFillSync(arr),
      },
      location: {
        protocol: 'https:',
        hostname: 'www.facebook.com',
        href: 'https://www.facebook.com/checkpoint/',
      },
      isSecureContext: true,
      guestPolicy: { isEphemeral: false, isTor: false, hasVaultPasskeysForSite: false },
      isVerificationSurfaceUrl: () => false,
      isCloudflareInterstitialDom: () => false,
      document: {
        title: 'Facebook',
        querySelector: () => null,
        querySelectorAll: () => domNodes,
      },
      getComputedStyle: () => ({ visibility: 'visible', display: 'flex', opacity: '1' }),
      navigator: fakeNavigator,
      PublicKeyCredential: fakePKC,
      CredentialsContainer: { prototype: fakeCredProto },
      ipcRenderer: {
        on: (ch, cb) => ipcListeners.set(ch, cb),
        invoke: async (ch, payload) => {
          ipcInvokeCalls.push({ ch, payload });
          if (payload?.operation === 'capabilities') {
            return { ok: true, hasSitePasskey: false };
          }
          if (payload?.operation === 'get') {
            return {
              ok: false,
              tryAlternateMethod: true,
              errorName: 'NotAllowedError',
              message: 'Switched to alternate sign-in method',
            };
          }
          return { ok: false };
        },
      },
      webFrame: {
        executeJavaScript: async (code) => {
          executedMainWorldScript = code;
          vm.runInContext(code, bridgeSandbox);
          return undefined;
        },
      },
      btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
      atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    };
    bridgeSandbox.window = bridgeSandbox;
    bridgeSandbox.top = bridgeSandbox;
    bridgeSandbox.self = bridgeSandbox;
    bridgeSandbox.globalThis = bridgeSandbox;
    bridgeSandbox.addEventListener = (type, cb) => {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(cb);
    };
    bridgeSandbox.dispatchEvent = (ev) => {
      const list = windowListeners.get(ev.type) || [];
      for (const cb of list) cb(ev);
      return true;
    };

    vm.createContext(bridgeSandbox);
    vm.runInContext(`${bridgeFnSrc}\nsetupGuestPasskeyWebAuthnBridge();`, bridgeSandbox);
    assert(executedMainWorldScript.length > 200, 'WebAuthn bridge must inject main-world script');

    // Verify UVPAA is true (prevents Facebook dead-click) while conditional mediation stays false on unstored sites
    assert.strictEqual(await fakePKC.isUserVerifyingPlatformAuthenticatorAvailable(), true);
    assert.strictEqual(await fakePKC.isConditionalMediationAvailable(), false);
    const caps = await fakePKC.getClientCapabilities();
    assert.strictEqual(caps.passkeyPlatformAuthenticator, true);
    assert.strictEqual(caps.userVerifyingPlatformAuthenticator, true);
    assert.strictEqual(caps.conditionalCreate, true);
    assert.strictEqual(caps.conditionalGet, false);

    // Reveal IPC must scroll without clicking
    ipcListeners.get('arc:guest-reveal-alternate-auth')();
    assert.strictEqual(tryAnotherScrolls, 1);
    assert.strictEqual(tryAnotherClicks, 0);

    // credentials.get returning tryAlternateMethod must scroll & click visible "Thử cách khác", never "Tiếp tục"
    let caughtErr = null;
    try {
      await fakeNavigator.credentials.get({
        publicKey: {
          challenge: new Uint8Array([1, 2, 3]),
          rpId: 'facebook.com',
        },
      });
    } catch (err) {
      caughtErr = err;
    }
    assert(caughtErr && caughtErr.name === 'NotAllowedError');
    await new Promise((r) => setTimeout(r, 90));
    assert.strictEqual(tryAnotherClicks, 1, 'Visible Thử cách khác button must be clicked on tryAlternateMethod');
    assert.strictEqual(continueClicks, 0, 'Primary Continue CTA must never be auto-clicked');
  });

  await test('M25.3 Docked DevTools enforces z=28 below sidebar z=30, 6px gap, 10px radii, devtools-closed guard & toolbar accessibility across Main/Workspace/Private/Tor', async () => {
    const indexHtml = readSrc('renderer/index.html');
    const stylesCss = readSrc('renderer/styles.css');
    const spatialCss = readSrc('renderer/spatial_shell.css');
    const wsHtml = readSrc('renderer/omni_workspace.html');
    const ptHtml = readSrc('renderer/omni_private.html');
    const mainJs = readSrc('main.js');
    const appJs = readSrc('renderer/app.js');

    // 1. Floating sidebar collision & z-order checks in Main & secondary windows
    const arcWinStart = indexHtml.indexOf('<div id="arc-window"');
    const popStart = indexHtml.indexOf('<!-- TOP-LAYER POPOVERS');
    const dockBarIdx = indexHtml.indexOf('id="docked-devtools-bar"');
    assert(
      dockBarIdx > arcWinStart && dockBarIdx < popStart,
      '#docked-devtools-bar must sit inside #arc-window stacking context before top-layer popovers'
    );
    assert.strictEqual(
      indexHtml.indexOf('id="docked-devtools-bar"', dockBarIdx + 10),
      -1,
      'index.html must not have duplicate #docked-devtools-bar'
    );
    assert(
      /\.docked-devtools-bar\s*\{[^}]*z-index:\s*28;/.test(stylesCss) &&
        /\.arc-sidebar\s*\{[^}]*z-index:\s*30;/.test(stylesCss) &&
        stylesCss.includes('.docked-devtools-bar::after') &&
        stylesCss.includes('.arc-window[data-sidebar-state="floating"] .docked-devtools-bar'),
      'Main .docked-devtools-bar must sit at z-index 28 (< .arc-sidebar 30) with ::after underfill and pointer-events: none under Floating Sidebar'
    );

    // 2. Modern toolbar ARIA & 24x24px sizing compliance across ALL shells (Main, Workspace, Private/Tor)
    for (const [label, html] of [
      ['index.html', indexHtml],
      ['omni_workspace.html', wsHtml],
      ['omni_private.html', ptHtml],
    ]) {
      assert(html.includes('role="toolbar" focusgroup="toolbar wrap"'), `${label} DevTools strip must declare role="toolbar" focusgroup="toolbar wrap"`);
      assert(html.includes('role="group" aria-label="Dock position"'), `${label} DevTools dock mode buttons must be grouped`);
      assert(html.includes('role="separator" aria-orientation="vertical"'), `${label} DevTools toolbar must separate dock toggles from action buttons`);
      const toolbarSlice = html.slice(html.indexOf('role="toolbar" focusgroup="toolbar wrap"'), html.indexOf('role="toolbar" focusgroup="toolbar wrap"') + 2200);
      assert(
        /data-mode="bottom"[^>]*aria-pressed=|id="btn-dt-dock-bottom"[^>]*aria-pressed=/.test(toolbarSlice) &&
          !/id="(btn-dt-dock-detach|ws-dt-detach|dt-dock-detach)"[^>]*aria-pressed=/.test(toolbarSlice) &&
          !/id="(btn-dt-dock-close|ws-dt-close|dt-dock-close)"[^>]*aria-pressed=/.test(toolbarSlice),
        `${label} must place aria-pressed ONLY on toggle buttons (Bottom/Right), never on one-shot Undock/Close actions`
      );
    }
    assert(
      stylesCss.includes('min-inline-size: 24px;') &&
        stylesCss.includes('min-block-size: 24px;') &&
        spatialCss.includes('min-inline-size: 24px;') &&
        spatialCss.includes('min-block-size: 24px;'),
      'Toolbar buttons in styles.css and spatial_shell.css must enforce >= 24x24 CSS px via min-inline-size/min-block-size'
    );
    assert(
      appJs.includes("!('focusGroup' in HTMLElement.prototype)") &&
        wsHtml.includes("!('focusGroup' in HTMLElement.prototype)") &&
        ptHtml.includes("!('focusGroup' in HTMLElement.prototype)") &&
        appJs.includes('resizingDevTools'),
      'All shells must feature-detect focusGroup roving-tabindex fallback and support DevTools drag-resize'
    );

    // 3. Execute real Main _applyDockedDevToolsRect & verify 6px gap + dtView setBorderRadius(10 vs 0 fullscreen)
    const applyStart = mainJs.indexOf('_applyDockedDevToolsRect(tabId, fullPaneBounds, isVisible)');
    const applyEnd = mainJs.indexOf('_syncInactiveDevToolsAndPopups(', applyStart);
    const applyMethodSrc = mainJs.slice(applyStart, applyEnd);
    let fullscreenFlag = false;
    const dtRectSandbox = {
      mainWindow: {
        isDestroyed: () => false,
        isFullScreen: () => fullscreenFlag,
      },
      Math,
      Number,
      Boolean,
    };
    vm.createContext(dtRectSandbox);
    const fakeMainDtView = {
      bounds: null,
      visible: false,
      radius: -1,
      webContents: { isDestroyed: () => false },
      setBounds(b) { this.bounds = b; },
      setVisible(v) { this.visible = v; },
      setBorderRadius(r) { this.radius = r; },
    };
    const dtRecMap = new Map([['tab_1', { mode: 'bottom', size: 240, view: fakeMainDtView }]]);
    vm.runInContext(
      `class Harness { constructor(){ this.devToolsByTab = _dtMap; } ${applyMethodSrc} }; this._harness = new Harness();`,
      Object.assign(dtRectSandbox, { _dtMap: dtRecMap })
    );

    const winBottom = dtRectSandbox._harness._applyDockedDevToolsRect('tab_1', { x: 244, y: 8, width: 1000, height: 800 }, true);
    assert.strictEqual(fakeMainDtView.radius, 10, 'Main docked DevTools view must round corners to 10px in windowed mode');
    assert.strictEqual(winBottom.paneBounds.y + winBottom.paneBounds.height + 6, winBottom.barInfo.barRect.y, 'Main bottom DevTools must leave crisp 6px Space gap below webpage');
    assert.strictEqual(winBottom.barInfo.barRect.y + 26, fakeMainDtView.bounds.y);
    assert.strictEqual(rectsOverlap(winBottom.paneBounds, fakeMainDtView.bounds), false);

    fullscreenFlag = true;
    const fsBottom = dtRectSandbox._harness._applyDockedDevToolsRect('tab_1', { x: 0, y: 0, width: 1280, height: 800 }, true);
    assert.strictEqual(fakeMainDtView.radius, 0, 'Main docked DevTools must use 0px corner radius in fullscreen');
    assert.strictEqual(fsBottom.barInfo.isFullscreen, true);
    assert(mainJs.includes('this._applyDockedDevToolsRect(\n        tabId,\n        fullRect'), 'handleWindowResize must re-apply docked DevTools bounds');

    // 4. Execute WorkspaceWindowManager & PrivateTorWindowManager native devtools-closed & drag devtools-resize lifecycle
    const doubles = createSpatialElectronDoubles();
    const spaces = buildManagerSpaces();
    const wsMgr = new WorkspaceWindowManager({
      BrowserWindow: doubles.BrowserWindow,
      WebContentsView: doubles.WebContentsView,
      session: doubles.session,
      workspacePreloadPath: path.join(SRC_DIR, 'workspace_preload.js'),
      workspaceHtmlPath: path.join(SRC_DIR, 'renderer', 'omni_workspace.html'),
      getSpacesSummary: () => spaces,
    });
    const wsOpened = await wsMgr.openWindow({ spaceId: 'sp_work', initialUrl: 'https://facebook.com' });
    const wsRec = wsMgr.windows.get(wsOpened.windowId);
    const wsTabWc = wsRec.tabs[0].view.webContents;

    await wsMgr.handleAction({ windowId: wsOpened.windowId, action: 'devtools-mode', mode: 'bottom' });
    assert.strictEqual(wsRec.dtMode, 'bottom');
    assert.strictEqual(wsTabWc.isDevToolsOpened(), true);

    // Switching bottom -> right keeps DevTools open despite closeDevTools re-attach guard
    await wsMgr.handleAction({ windowId: wsOpened.windowId, action: 'devtools-mode', mode: 'right' });
    assert.strictEqual(wsRec.dtMode, 'right');

    // devtools-resize broadcasts updated dtSize & dtBarRect to renderer immediately
    const resized = await wsMgr.handleAction({ windowId: wsOpened.windowId, action: 'devtools-resize', size: 420 });
    assert.strictEqual(resized.dtSize, 420);
    assert(resized.dtBarRect.width >= 400, 'Right-docked dtBarRect must reflect resized DevTools width');

    // Simulate user clicking Chrome DevTools' own native × button (closeDevTools without _reattachingDt)
    wsTabWc.closeDevTools();
    assert.strictEqual(wsRec.dtMode, 'closed', 'Workspace must auto-clean dtStrip & expand pane when user clicks DevTools native ×');
    assert.strictEqual(wsRec.tabs[0].view.bounds.width, wsRec.lastLayout.stage.width);
    wsRec.win.destroy();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-m25-3-dt-'));
    try {
      const ptMgr = new PrivateTorWindowManager({
        userDataDir: tmpDir,
        BrowserWindow: doubles.BrowserWindow,
        WebContentsView: doubles.WebContentsView,
        session: doubles.session,
        privatePreloadPath: path.join(SRC_DIR, 'private_preload.js'),
        privateHtmlPath: path.join(SRC_DIR, 'renderer', 'omni_private.html'),
        isHiddenTestMode: true,
      });
      for (const mode of ['private', 'tor']) {
        const opened = await ptMgr.openWindow({ mode, initialUrl: 'https://example.org' });
        const rec = ptMgr.windows.get(opened.windowId);
        const tabWc = rec.tabs[0].view.webContents;
        await ptMgr.handleExtraAction(opened.windowId, 'devtools-mode', { mode: 'bottom' });
        const ptResized = await ptMgr.handleExtraAction(opened.windowId, 'devtools-resize', { size: 310 });
        assert.strictEqual(ptResized.dtSize, 310);
        assert.strictEqual(rec.dtView.bgColor, '#1b1d28ff');
        tabWc.closeDevTools();
        assert.strictEqual(rec.dtMode, 'closed', `${mode} window must auto-close DevTools strip when native × is clicked`);
        await ptMgr.burnSession(opened.windowId);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  section('8. M25.4 Track A & B — Clean SSO Compatibility, Safe Default Browser Handoff & Native Brave-Core Builder');

  await test('Honest Sec-CH-UA, strict first-party SSO exemption, Private/Workspace openExternal & Tor hard-block', async () => {
    const mainJs = readSrc('main.js');
    const webPreloadJs = readSrc('web_preload.js');
    const preloadJs = readSrc('preload.js');
    const indexHtml = readSrc('renderer/index.html');
    const wsHtml = readSrc('renderer/omni_workspace.html');

    assert(
      mainJs.includes('REDUCED_SEC_CH_UA = `"Not:A-Brand";v="8", "Chromium";v="${CHROME_MAJOR_VERSION}"`') &&
        !mainJs.includes('REDUCED_SEC_CH_UA = `"Not:A-Brand";v="8", "Chromium";v="${CHROME_MAJOR_VERSION}", "Google Chrome"'),
      'REDUCED_SEC_CH_UA must align honestly with Chromium without claiming Google Chrome brand'
    );
    assert(mainJs.includes("ipcMain.handle('arc:open-in-default-browser'"), 'main.js must expose arc:open-in-default-browser IPC');
    assert(preloadJs.includes('openInDefaultBrowser:'), 'preload.js must expose openInDefaultBrowser bridge');
    assert(indexHtml.includes('id="scc-btn-open-external"'), 'Main Site Control Center must expose #scc-btn-open-external');
    assert(wsHtml.includes('id="ws-open-ext"'), 'Workspace sidebar must expose #ws-open-ext');

    assert.strictEqual(layout.isFirstPartyAuthHost('accounts.google.com'), true);
    assert.strictEqual(layout.isFirstPartyAuthHost('login.microsoftonline.com'), true);
    assert.strictEqual(layout.isFirstPartyAuthHost('corp.okta.com'), true);
    assert.strictEqual(layout.isFirstPartyAuthHost('tenant.us.auth0.com'), true);
    assert.strictEqual(layout.isFirstPartyAuthHost('accounts.google.com.evil.example'), false);
    assert.strictEqual(layout.isFirstPartyAuthHost('fakeokta.com'), false);
    assert.strictEqual(layout.isFirstPartyAuthHost('null'), false);
    assert.strictEqual(layout.isFirstPartyAuthHost('auth.onion'), false);

    assert(
      webPreloadJs.includes('exemptStandardAuthFarbling') &&
        webPreloadJs.includes("Boolean(guestPolicy.isAuthSurface) &&") &&
        webPreloadJs.includes("guestPolicy.fingerprintProtection === 'standard' &&") &&
        webPreloadJs.includes('!guestPolicy.isTor &&') &&
        webPreloadJs.includes('!guestPolicy.isEphemeral'),
      'web_preload.js must exempt standard farbling on first-party non-ephemeral auth surfaces only'
    );

    assert.strictEqual(layout.validateSafeExternalHttpUrl('https://accounts.google.com/v3/signin').ok, true);
    assert.strictEqual(layout.validateSafeExternalHttpUrl('http://localhost:8080/callback').ok, true);
    assert.strictEqual(layout.validateSafeExternalHttpUrl('javascript:alert(1)').ok, false);
    assert.strictEqual(layout.validateSafeExternalHttpUrl('file:///etc/passwd').ok, false);
    assert.strictEqual(layout.validateSafeExternalHttpUrl('data:text/html,<h1>x</h1>').ok, false);
    assert.strictEqual(layout.validateSafeExternalHttpUrl('magnet:?xt=urn:btih:123').ok, false);
    assert.strictEqual(layout.validateSafeExternalHttpUrl('null').ok, false);
    assert.strictEqual(layout.validateSafeExternalHttpUrl('https://duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion/').ok, false);
    assert.strictEqual(layout.validateSafeExternalHttpUrl('https://accounts.google.com/', { isTor: true }).ok, false);

    const openedUrls = [];
    const doubles = createSpatialElectronDoubles();
    const wsMgr = new WorkspaceWindowManager({
      BrowserWindow: doubles.BrowserWindow,
      WebContentsView: doubles.WebContentsView,
      session: doubles.session,
      webPreloadPath: path.join(SRC_DIR, 'web_preload.js'),
      workspacePreloadPath: path.join(SRC_DIR, 'workspace_preload.js'),
      workspaceHtmlPath: path.join(SRC_DIR, 'renderer', 'omni_workspace.html'),
      getSpacesSummary: () => [{ id: 'sp_work', name: 'Work', profileId: 'work' }],
      onOpenExternalUrl: async (u, meta) => {
        openedUrls.push({ u, meta });
        return { ok: true, url: u };
      },
      isHiddenTestMode: true,
    });
    const wsOpened = await wsMgr.openWindow({
      spaceId: 'sp_work',
      initialUrl: 'https://accounts.google.com/v3/signin',
    });
    const wsOk = await wsMgr.handleAction({ windowId: wsOpened.windowId, action: 'open-external' });
    assert.strictEqual(wsOk.ok, true);
    assert.strictEqual(openedUrls.length, 1);
    assert.strictEqual(openedUrls[0].u, 'https://accounts.google.com/v3/signin');

    const wsBad = await wsMgr.openExternalUrl(wsOpened.windowId, 'javascript:alert(1)');
    assert.strictEqual(wsBad.ok, false);
    assert.strictEqual(openedUrls.length, 1);
    wsMgr.windows.get(wsOpened.windowId).win.destroy();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-m25-4-ext-'));
    try {
      const ptMgr = new PrivateTorWindowManager({
        userDataDir: tmpDir,
        BrowserWindow: doubles.BrowserWindow,
        WebContentsView: doubles.WebContentsView,
        session: doubles.session,
        webPreloadPath: path.join(SRC_DIR, 'web_preload.js'),
        privatePreloadPath: path.join(SRC_DIR, 'private_preload.js'),
        privateHtmlPath: path.join(SRC_DIR, 'renderer', 'omni_private.html'),
        onOpenExternalUrl: async (u, meta) => {
          openedUrls.push({ u, meta });
          return { ok: true, url: u };
        },
        isHiddenTestMode: true,
      });

      const privOpened = await ptMgr.openWindow({
        mode: 'private',
        initialUrl: 'https://accounts.google.com/',
      });
      const privRes = await ptMgr.openExternalUrl(privOpened.windowId);
      assert.strictEqual(privRes.ok, true);
      assert.strictEqual(openedUrls.length, 2);
      const privBad = await ptMgr.openExternalUrl(privOpened.windowId, 'file:///etc/hosts');
      assert.strictEqual(privBad.ok, false);
      assert.strictEqual(openedUrls.length, 2);
      await ptMgr.burnSession(privOpened.windowId);

      const torOpened = await ptMgr.openWindow({
        mode: 'tor',
        initialUrl: 'https://accounts.google.com/',
      });
      const torRes = await ptMgr.openExternalUrl(torOpened.windowId);
      assert.strictEqual(torRes.ok, false);
      assert(torRes.error.includes('Blocked in Tor mode'), 'Tor external handoff must fail closed');
      assert.strictEqual(await ptMgr.dispatchMenuCommand(torOpened.windowId, 'open-in-default-browser'), false);
      assert.strictEqual(openedUrls.length, 2, 'Tor mode must never invoke OS openExternal callback');
      await ptMgr.burnSession(torOpened.windowId);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('Native C++ brave-core macOS builder script (--dry-run, --validate-only, disk guard) & CI workflow are valid', () => {
    const repoRoot = path.resolve(APP_DIR, '..');
    const builderPath = path.join(repoRoot, 'scripts', 'build_native_brave_core_mac.sh');
    const workflowPath = path.join(repoRoot, '.github', 'workflows', 'build_native_brave_core_macos.yml');
    assert(fs.existsSync(builderPath), 'Missing scripts/build_native_brave_core_mac.sh');
    assert(fs.existsSync(workflowPath), 'Missing .github/workflows/build_native_brave_core_macos.yml');

    const dryOut = execFileSync(builderPath, ['--dry-run'], { cwd: repoRoot, encoding: 'utf8', timeout: 30000 });
    assert(dryOut.includes('[DRY-RUN] Complete (EXIT 0)'), 'Builder --dry-run must report EXIT 0');
    assert(dryOut.includes('libre_arc_rust_core.a'), 'Builder must reference libre_arc_rust_core.a');

    const valOut = execFileSync(builderPath, ['--validate-only'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
    assert(valOut.includes('VALIDATION PASSED (EXIT 0)'), 'Builder --validate-only must exit 0');

    let guardExit = 0;
    try {
      execFileSync(builderPath, ['--min-free-gb', '999999'], { cwd: repoRoot, encoding: 'utf8', timeout: 30000 });
    } catch (err) {
      guardExit = err.status || 1;
    }
    assert.strictEqual(guardExit, 2, 'Insufficient free disk space guard must exit with status 2');

    const wfText = fs.readFileSync(workflowPath, 'utf8');
    assert(wfText.includes('workflow_dispatch:'), 'CI workflow must expose workflow_dispatch');
    assert(wfText.includes('validate_native_overlay_and_rust_ffi:'), 'CI workflow must include validation job');
    assert(wfText.includes('compile_native_brave_core_dmg:'), 'CI workflow must include full native DMG compile job');
    assert(wfText.includes('Omni-Browser-1.0.0-macOS.dmg'), 'CI workflow must upload macOS DMG artifact');
  });

  console.log('\n======================================================================');
  console.log(` M23 Spatial Unification Summary: ${passedTests}/${totalTests} passed, ${failedTests} failed`);
  console.log('======================================================================');

  if (failedTests > 0) {
    process.exitCode = 1;
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
