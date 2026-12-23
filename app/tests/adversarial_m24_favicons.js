#!/usr/bin/env node
// Copyright (c) 2026 Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

/**
 * ============================================================================
 * Phase 24 Adversarial Favicon & Brand Icon Engine Verification Suite (M24)
 * ============================================================================
 */

const assert = require('node:assert');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sqlite = require('node:sqlite');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const APP_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(APP_DIR, 'src');

const {
  FaviconEngine,
  ArcFaviconReader,
  walkStateTabNodes,
  normalizeFaviconBufferToDataUrl,
  parseIconLinksFromHtml,
  detectImageMimeFromBuffer,
  normalizeComparablePageUrl,
  isSafeFaviconUrl,
} = require(path.join(SRC_DIR, 'favicon_engine'));
const arcStateSync = require(path.join(SRC_DIR, 'arc_state_sync'));
const { WorkspaceWindowManager } = require(path.join(SRC_DIR, 'workspace_window_manager'));
const { PrivateTorWindowManager } = require(path.join(SRC_DIR, 'private_tor_manager'));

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

// Minimal valid 1x1 PNG binary fixture
const TINY_PNG_BUF = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

const TINY_ICO_BUF = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x20, 0x00, 0x30, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00]),
  Buffer.alloc(48, 0),
]);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createFakeArcProfile(tmpRoot) {
  const userDataDir = path.join(tmpRoot, 'User Data', 'Default');
  fs.mkdirSync(userDataDir, { recursive: true });
  const dbPath = path.join(userDataDir, 'Favicons');
  const db = new sqlite.DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE icon_mapping (id INTEGER PRIMARY KEY, page_url TEXT NOT NULL, icon_id INTEGER);
    CREATE TABLE favicons (id INTEGER PRIMARY KEY, url TEXT NOT NULL, icon_type INTEGER);
    CREATE TABLE favicon_bitmaps (id INTEGER PRIMARY KEY, icon_id INTEGER NOT NULL, last_updated INTEGER DEFAULT 0, image_data BLOB, width INTEGER DEFAULT 0, height INTEGER DEFAULT 0, last_requested INTEGER DEFAULT 0);
  `);
  db.prepare('INSERT INTO favicons (id, url, icon_type) VALUES (?, ?, ?)').run(1, 'https://daily.dev/favicon-32x32.png', 1);
  db.prepare('INSERT INTO favicon_bitmaps (id, icon_id, last_updated, image_data, width, height) VALUES (?, ?, ?, ?, ?, ?)').run(1, 1, 1000, TINY_PNG_BUF, 32, 32);
  db.prepare('INSERT INTO icon_mapping (id, page_url, icon_id) VALUES (?, ?, ?)').run(1, 'https://app.daily.dev/', 1);

  db.prepare('INSERT INTO favicons (id, url, icon_type) VALUES (?, ?, ?)').run(2, 'https://docs.google.com/favicon.ico', 1);
  db.prepare('INSERT INTO favicon_bitmaps (id, icon_id, last_updated, image_data, width, height) VALUES (?, ?, ?, ?, ?, ?)').run(2, 2, 1000, TINY_PNG_BUF, 32, 32);
  db.prepare('INSERT INTO icon_mapping (id, page_url, icon_id) VALUES (?, ?, ?)').run(2, 'https://docs.google.com/document/d/123', 2);

  db.prepare('INSERT INTO favicons (id, url, icon_type) VALUES (?, ?, ?)').run(3, 'https://acme-example.org/icon.png', 1);
  db.prepare('INSERT INTO favicon_bitmaps (id, icon_id, last_updated, image_data, width, height) VALUES (?, ?, ?, ?, ?, ?)').run(3, 3, 1000, TINY_PNG_BUF, 32, 32);
  db.prepare('INSERT INTO icon_mapping (id, page_url, icon_id) VALUES (?, ?, ?)').run(3, 'https://www.acme-example.org/', 3);
  db.close();
  return tmpRoot;
}

class MockWebContents extends EventEmitter {
  constructor(id) {
    super();
    this.id = id;
    this._url = '';
    this._title = '';
    this._destroyed = false;
    this._zoomFactor = 1;
    this.sentMessages = [];
    this.session = {
      fetchCalls: [],
      fetch: async (url) => {
        this.session.fetchCalls.push(url);
        return {
          ok: true,
          url,
          headers: new Map([['content-type', 'image/png']]),
          arrayBuffer: async () => TINY_PNG_BUF.buffer.slice(TINY_PNG_BUF.byteOffset, TINY_PNG_BUF.byteOffset + TINY_PNG_BUF.byteLength),
        };
      },
    };
    this.navigationHistory = { canGoBack: () => false, canGoForward: () => false };
  }
  isDestroyed() { return this._destroyed; }
  getURL() { return this._url; }
  getTitle() { return this._title; }
  setZoomFactor(z) { this._zoomFactor = z; }
  getZoomFactor() { return this._zoomFactor; }
  canGoBack() { return false; }
  canGoForward() { return false; }
  setDevToolsWebContents() {}
  openDevTools() {}
  closeDevTools() {}
  focus() {}
  setWindowOpenHandler() {}
  setBackgroundColor() {}
  send(ch, payload) { this.sentMessages.push({ ch, payload }); }
  async executeJavaScript() { return null; }
  async loadURL(u) { this._url = u; }
  destroy() { this._destroyed = true; }
}

class MockWebContentsView {
  constructor() {
    MockWebContentsView.seq = (MockWebContentsView.seq || 100) + 1;
    this.webContents = new MockWebContents(MockWebContentsView.seq);
  }
  setBackgroundColor() {}
  setBounds() {}
  setBorderRadius() {}
  setVisible() {}
}

class MockBrowserWindow extends EventEmitter {
  constructor() {
    super();
    MockBrowserWindow.winSeq = (MockBrowserWindow.winSeq || 1) + 1;
    this.id = MockBrowserWindow.winSeq;
    this._destroyed = false;
    this.webContents = new MockWebContents(9000 + this.id);
    this.contentView = {
      addChildView: () => {},
      removeChildView: () => {},
    };
  }
  isDestroyed() { return this._destroyed; }
  isFullScreen() { return false; }
  getContentSize() { return [1200, 800]; }
  getContentBounds() { return { x: 0, y: 0, width: 1200, height: 800 }; }
  setBackgroundColor() {}
  setWindowButtonVisibility() {}
  async loadFile() {}
  show() {}
  focus() {}
  close() { this._destroyed = true; this.emit('closed'); }
  destroy() { this._destroyed = true; }
}

function createMockSessionFromPartition() {
  return () => ({
    setProxy: async () => {},
    clearStorageData: async () => {},
    clearCache: async () => {},
    setPermissionRequestHandler: () => {},
    webRequest: {
      onBeforeRequest: () => {},
      onBeforeSendHeaders: () => {},
      onHeadersReceived: () => {},
    },
  });
}

function loadRendererIconHelpers() {
  const src = readSrc('renderer/app.js');
  const start = src.indexOf('const BRAND_ICONS = {');
  const end = src.indexOf('function escapeHtml(str)') > 0 ? src.indexOf('// ==========================================================================\n  // 4. PURE HELPERS') : -1;
  const favEnd = src.indexOf('function renderFavoritesGrid()');
  assert(start > 0 && favEnd > start, 'Failed to slice icon helpers from renderer/app.js');
  const slice = src.slice(start, favEnd);
  const listeners = [];
  const sandbox = {
    URL,
    localStorage: { getItem: () => null, setItem: () => {} },
    document: {
      addEventListener: (ev, fn, cap) => listeners.push({ ev, fn, cap }),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    HTMLImageElement: function HTMLImageElement() {},
  };
  const wrapped = `
    ${slice}
    this.BRAND_ICONS = BRAND_ICONS;
    this.resolveBrandKey = resolveBrandKey;
    this.buildIconMarkup = buildIconMarkup;
    this.isSafeRenderableFaviconUrl = isSafeRenderableFaviconUrl;
    this.buildFallbackIconMarkupFromImg = buildFallbackIconMarkupFromImg;
  `;
  vm.runInNewContext(wrapped, sandbox);
  return { ...sandbox, listeners };
}

(async function main() {
  section('1. Buffer Normalization, Resize & SVG XSS Sanitization');

  await test('Detects PNG, ICO, SVG and rejects corrupted HTML buffers', async () => {
    assert.strictEqual(detectImageMimeFromBuffer(TINY_PNG_BUF), 'image/png');
    assert.strictEqual(detectImageMimeFromBuffer(TINY_ICO_BUF), 'image/x-icon');
    assert.strictEqual(
      detectImageMimeFromBuffer(Buffer.from('<html><body>404</body></html>')),
      ''
    );
    assert.strictEqual(
      normalizeFaviconBufferToDataUrl(Buffer.from('<html><body>Not an icon</body></html>'), 'text/html'),
      ''
    );
  });

  await test('Normalizes PNG and resizes oversized icons via nativeImage to 32x32 PNG', async () => {
    let resizedOpts = null;
    const fakeNativeImage = {
      createFromBuffer: () => ({
        isEmpty: () => false,
        getSize: () => ({ width: 128, height: 128 }),
        resize: (opts) => {
          resizedOpts = opts;
          return { toPNG: () => TINY_PNG_BUF };
        },
        toPNG: () => TINY_PNG_BUF,
      }),
    };
    const out = normalizeFaviconBufferToDataUrl(TINY_PNG_BUF, 'image/png', fakeNativeImage);
    assert.ok(out.startsWith('data:image/png;base64,'));
    assert.deepStrictEqual(resizedOpts, { width: 32, height: 32, quality: 'good' });
  });

  await test('Sanitizes SVG favicons by stripping scripts, foreignObject, and event handlers', async () => {
    const dirtySvg =
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>evil()</script><foreignObject>bad</foreignObject><a href="javascript:alert(2)"><circle cx="8" cy="8" r="6"/></a></svg>';
    const out = normalizeFaviconBufferToDataUrl(Buffer.from(dirtySvg, 'utf8'), 'image/svg+xml');
    assert.ok(out.startsWith('data:image/svg+xml;base64,'));
    const decoded = Buffer.from(out.split(',')[1], 'base64').toString('utf8');
    assert.ok(!decoded.includes('<script'), 'script must be stripped');
    assert.ok(!decoded.includes('foreignObject'), 'foreignObject must be stripped');
    assert.ok(!decoded.includes('onload='), 'onload must be stripped');
    assert.ok(!decoded.includes('javascript:'), 'javascript: URI must be stripped');
    assert.ok(decoded.includes('<circle'));
  });

  section('2. HTML <head> <link rel="icon"> Parser & <base> Support');

  await test('Extracts prioritized icons with <base href>, sizes scoring, and origin fallbacks', async () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <base href="https://static.example.com/v2/">
          <link rel="apple-touch-icon" sizes="180x180" href="apple.png">
          <link rel="icon" sizes="16x16" href="icon-16.ico">
          <link rel="icon" type="image/png" sizes="32x32" href="icon-32.png">
          <link rel="icon" type="image/svg+xml" href="/mark.svg">
        </head>
      </html>
    `;
    const urls = parseIconLinksFromHtml(html, 'https://example.com/dashboard');
    assert.strictEqual(urls[0], 'https://static.example.com/v2/icon-32.png');
    assert.ok(urls.includes('https://static.example.com/mark.svg'));
    assert.ok(urls.includes('https://example.com/favicon.ico'));
  });

  section('3. Arc Chromium SQLite Reader & Multi-Tenant Origin Isolation');

  await test('ArcFaviconReader reads read-only DB and enforces multi-service domain isolation', async () => {
    const tmpArc = makeTempDir('m24_arc_db_');
    try {
      createFakeArcProfile(tmpArc);
      const reader = new ArcFaviconReader(tmpArc, null);
      try {
        const daily = reader.lookupUrl('https://app.daily.dev/popular');
        assert.ok(daily && daily.dataUrl.startsWith('data:image/png;base64,'), 'daily.dev exact/prefix hit');

        const acme = reader.lookupUrl('https://acme-example.org/pricing');
        assert.ok(acme && acme.dataUrl.startsWith('data:image/png;base64,'), 'www toggle / host hit on single-tenant domain');

        // Security/correctness invariant: gemini.google.com MUST NEVER borrow docs.google.com!
        const gemini = reader.lookupUrl('https://gemini.google.com/app');
        assert.strictEqual(gemini, null, 'gemini.google.com must not borrow docs.google.com icon');
      } finally {
        reader.close();
      }
    } finally {
      fs.rmSync(tmpArc, { recursive: true, force: true });
    }
  });

  await test('readArcState hydrates favicons automatically during Arc import', async () => {
    const tmpArc = makeTempDir('m24_arc_import_');
    try {
      createFakeArcProfile(tmpArc);
      fs.writeFileSync(
        path.join(tmpArc, 'StorableSidebar.json'),
        JSON.stringify({
          sidebar: {
            containers: [
              {},
              {
                spaces: [
                  'sp1',
                  {
                    id: 'sp1',
                    title: 'Work',
                    customInfo: { profile: { default: true } },
                    newContainerIDs: [{ pinned: {} }, 'pins1', { unpinned: {} }, 'today1'],
                  },
                ],
                topAppsContainerIDs: [{ default: true }, 'topapps1'],
                items: [
                  'topapps1',
                  { id: 'topapps1', childrenIds: ['fav1'] },
                  'fav1',
                  { id: 'fav1', title: 'Daily', data: { tab: { savedURL: 'https://app.daily.dev/', savedTitle: 'Daily.dev' } } },
                  'pins1',
                  { id: 'pins1', childrenIds: ['p1'] },
                  'p1',
                  { id: 'p1', title: 'Docs', data: { tab: { savedURL: 'https://docs.google.com/document/d/123', savedTitle: 'Doc' } } },
                  'today1',
                  { id: 'today1', childrenIds: [] },
                ],
              },
            ],
          },
        })
      );
      const parsed = await arcStateSync.readArcState(tmpArc, { nativeImage: null });
      const fav = parsed.favoritesByProfile?.work?.[0];
      const pin = parsed.spaces?.[0]?.pinned?.[0];
      assert.ok(fav?.favicon?.startsWith('data:image/png;base64,'), 'Imported Favorite has Arc favicon');
      assert.ok(pin?.favicon?.startsWith('data:image/png;base64,'), 'Imported Pinned tab has Arc favicon');
    } finally {
      fs.rmSync(tmpArc, { recursive: true, force: true });
    }
  });

  section('4. FaviconEngine SQLite Persistence, Network Fallback & Ephemeral Privacy');

  await test('FaviconEngine persists icons to SQLite favicon_cache across instances', async () => {
    const tmpDir = makeTempDir('m24_cache_db_');
    const sqlitePath = path.join(tmpDir, 're_arc.sqlite');
    const db1 = new sqlite.DatabaseSync(sqlitePath);
    try {
      const eng1 = new FaviconEngine({ sqliteDb: db1 });
      const sesCalls = [];
      const mockSession = {
        fetch: async (url) => {
          sesCalls.push(url);
          if (url === 'https://unvisited.example.com/page') {
            return {
              ok: true,
              url,
              headers: new Map([['content-type', 'text/html']]),
              arrayBuffer: async () => Buffer.from('<link rel="icon" href="/brand.png">').buffer,
            };
          }
          if (url === 'https://unvisited.example.com/brand.png') {
            return {
              ok: true,
              url,
              headers: new Map([['content-type', 'image/png']]),
              arrayBuffer: async () => TINY_PNG_BUF.buffer.slice(TINY_PNG_BUF.byteOffset, TINY_PNG_BUF.byteOffset + TINY_PNG_BUF.byteLength),
            };
          }
          return { ok: false, status: 404 };
        },
      };
      const resolved = await eng1.resolveFaviconForUrl('https://unvisited.example.com/page', {
        ses: mockSession,
        isEphemeral: false,
        allowNetwork: true,
      });
      assert.ok(resolved.startsWith('data:image/png;base64,'));
      assert.ok(sesCalls.some((u) => u.includes('brand.png')));
      assert.ok(!sesCalls.some((u) => u.includes('google.com/s2/favicons')), 'Never leak URLs to third-party icon proxy');
      db1.close();

      // Reopen fresh instance and verify SQLite hit
      const db2 = new sqlite.DatabaseSync(sqlitePath);
      const eng2 = new FaviconEngine({ sqliteDb: db2 });
      const cached = eng2.getCachedFavicon('https://unvisited.example.com/other-route');
      assert.strictEqual(cached, resolved);
      db2.close();
    } finally {
      try { db1.close(); } catch (_e) {}
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('Private/Tor ephemeral resolution NEVER reads or writes persistent SQLite favicon_cache', async () => {
    const tmpDir = makeTempDir('m24_ephemeral_');
    const sqlitePath = path.join(tmpDir, 're_arc.sqlite');
    const db = new sqlite.DatabaseSync(sqlitePath);
    try {
      const eng = new FaviconEngine({ sqliteDb: db });
      eng.saveCachedFavicon('https://leaked-check.example/page', `data:image/png;base64,${TINY_PNG_BUF.toString('base64')}`, 'host');

      const onionBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="16" height="16"/></svg>');
      let torFetchCount = 0;
      const torSession = {
        fetch: async (url) => {
          torFetchCount++;
          return {
            ok: true,
            url,
            headers: new Map([['content-type', 'image/svg+xml']]),
            arrayBuffer: async () => onionBuf.buffer.slice(onionBuf.byteOffset, onionBuf.byteOffset + onionBuf.byteLength),
          };
        },
      };

      // Must NOT return cached host data when isEphemeral=true & allowNetwork=false
      const leakCheck = await eng.resolveFaviconForUrl('https://leaked-check.example/page', {
        ses: torSession,
        isEphemeral: true,
        allowNetwork: false,
      });
      assert.strictEqual(leakCheck, '');

      // .onion site via Tor session with isEphemeral=true succeeds in-memory and writes ZERO rows to favicon_cache
      const torRes = await eng.resolveIconCandidates({
        candidates: ['http://duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion/favicon.ico'],
        pageUrl: 'http://duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion/',
        ses: torSession,
        isEphemeral: true,
      });
      assert.ok(torRes && torRes.dataUrl.startsWith('data:image/svg+xml;base64,'));
      assert.strictEqual(torFetchCount, 1);

      const rows = db.prepare('SELECT cache_key FROM favicon_cache WHERE cache_key LIKE ?').all('%onion%');
      assert.strictEqual(rows.length, 0, '.onion favicon must never be written to disk SQLite');
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('Backfill prioritizes Favorites & Active Space and broadcasts batches', async () => {
    const tmpArc = makeTempDir('m24_backfill_');
    try {
      createFakeArcProfile(tmpArc);
      const mockState = {
        activeSpaceId: 'sp_active',
        favoritesByProfile: {
          work: [
            { id: 'fav_arc', title: 'Daily', url: 'https://app.daily.dev/' },
            { id: 'fav_missing', title: 'RemoteFav', url: 'https://remote-fav.test/home' },
          ],
        },
        spaces: [
          {
            id: 'sp_inactive',
            profileId: 'work',
            pinned: [{ id: 'pin_inactive', title: 'Inactive', url: 'https://inactive.test/' }],
            today: [],
          },
          {
            id: 'sp_active',
            profileId: 'work',
            pinned: [
              {
                id: 'f1',
                type: 'folder',
                children: [{ id: 'pin_split', type: 'split', panes: [{ id: 'pane1', url: 'https://docs.google.com/document/d/123' }] }],
              },
            ],
            today: [{ id: 't_active', title: 'ActiveToday', url: 'https://active-today.test/' }],
          },
        ],
      };

      const fetchOrder = [];
      const eng = new FaviconEngine({
        arcDir: tmpArc,
        fetchFn: async (u) => {
          fetchOrder.push(u);
          if (u.includes('.ico') || u.includes('favicon.png')) {
            return {
              ok: true,
              url: u,
              headers: new Map([['content-type', 'image/png']]),
              arrayBuffer: async () => TINY_PNG_BUF.buffer.slice(TINY_PNG_BUF.byteOffset, TINY_PNG_BUF.byteOffset + TINY_PNG_BUF.byteLength),
            };
          }
          return { ok: false, status: 404 };
        },
      });

      const local = eng.backfillStateFromLocalSources(mockState, { includeArcDb: true });
      assert.strictEqual(local.updated.length, 2, 'Arc DB should immediately fill Favorite + Split pane');
      assert.ok(mockState.favoritesByProfile.work[0].favicon.startsWith('data:image/png;base64,'));
      assert.ok(mockState.spaces[1].pinned[0].children[0].panes[0].favicon.startsWith('data:image/png;base64,'));

      const batches = [];
      await eng.resolveUnresolvedInBackground(local.unresolved, {
        state: mockState,
        concurrency: 1,
        onBatch: (b) => batches.push(...b),
      });
      assert.strictEqual(fetchOrder[0], 'https://remote-fav.test/home', 'Favorite fetched first');
      assert.strictEqual(batches.length, 3);
      assert.ok(mockState.favoritesByProfile.work[1].favicon.startsWith('data:image/png;base64,'));
      assert.ok(mockState.spaces[0].pinned[0].favicon.startsWith('data:image/png;base64,'));
    } finally {
      fs.rmSync(tmpArc, { recursive: true, force: true });
    }
  });

  section('5. Secondary Window Managers (Workspace, Private & Tor) Parity & Isolation');

  await test('WorkspaceWindowManager seeds cached favicons and handles live page-favicon-updated', async () => {
    MockBrowserWindow.winSeq = 1;
    MockWebContentsView.seq = 100;
    const eng = new FaviconEngine({});
    const seedPng = `data:image/png;base64,${TINY_PNG_BUF.toString('base64')}`;
    eng.saveCachedFavicon('https://seeded.example/home', seedPng, 'seed');

    const mgr = new WorkspaceWindowManager({
      BrowserWindow: MockBrowserWindow,
      WebContentsView: MockWebContentsView,
      session: { fromPartition: createMockSessionFromPartition() },
      faviconEngine: eng,
      webPreloadPath: '/tmp/web.js',
      workspacePreloadPath: '/tmp/ws.js',
      workspaceHtmlPath: '/tmp/ws.html',
      isHiddenTestMode: true,
    });
    const opened = await mgr.openWindow({ initialUrl: 'https://seeded.example/home' });
    assert.strictEqual(opened.tabs[0].favicon, seedPng);

    // Trigger live page-favicon-updated on a second tab
    const winId = opened.windowId;
    const tab2Id = await mgr.createTab(winId, 'https://live-ws.example/');
    const rec = mgr.windows.get(winId);
    const tab2 = rec.tabs.find((t) => t.id === tab2Id);
    tab2.view.webContents.emit('page-favicon-updated', {}, ['https://live-ws.example/icon.png']);
    await new Promise((r) => setTimeout(r, 25));
    const payload = mgr._buildStatePayload(rec);
    assert.ok(payload.tabs.find((t) => t.id === tab2Id)?.favicon.startsWith('data:image/png;base64,'));
    assert.ok(tab2.view.webContents.session.fetchCalls.includes('https://live-ws.example/icon.png'));
  });

  await test('PrivateTorWindowManager keeps favicons in RAM-only over session & never leaks SQLite cache', async () => {
    const tmpDir = makeTempDir('m24_priv_mgr_');
    const sqlitePath = path.join(tmpDir, 're_arc.sqlite');
    const db = new sqlite.DatabaseSync(sqlitePath);
    try {
      const eng = new FaviconEngine({ sqliteDb: db });
      const leakedPng = `data:image/png;base64,${TINY_PNG_BUF.toString('base64')}`;
      eng.saveCachedFavicon('https://host-visited.example/', leakedPng, 'host');

      const mgr = new PrivateTorWindowManager({
        userDataDir: tmpDir,
        BrowserWindow: MockBrowserWindow,
        WebContentsView: MockWebContentsView,
        session: {
          fromPartition: createMockSessionFromPartition(),
        },
        webPreloadPath: '/tmp/web.js',
        privatePreloadPath: '/tmp/priv.js',
        privateHtmlPath: '/tmp/priv.html',
        faviconEngine: eng,
        isHiddenTestMode: true,
      });

      const opened = await mgr.openWindow({ mode: 'private', initialUrl: 'https://host-visited.example/' });
      assert.strictEqual(opened.tabs[0].favicon, '', 'Private tab must NEVER prefill host cached favicon');

      const rec = mgr.windows.get(opened.windowId);
      const tabRec = rec.tabs[0];
      tabRec.view.webContents._url = 'https://ephemeral-site.example/doc';
      tabRec.view.webContents.emit('page-favicon-updated', {}, ['https://ephemeral-site.example/logo.png']);
      await new Promise((r) => setTimeout(r, 25));

      const afterPayload = mgr._buildStatePayload(rec);
      assert.ok(afterPayload.tabs[0].favicon.startsWith('data:image/png;base64,'));
      assert.ok(tabRec.view.webContents.session.fetchCalls.includes('https://ephemeral-site.example/logo.png'));

      const rows = db.prepare('SELECT cache_key FROM favicon_cache WHERE cache_key LIKE ?').all('%ephemeral-site%');
      assert.strictEqual(rows.length, 0, 'Private/Tor live favicon must never touch disk SQLite');
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  section('6. Main Shell UI Icon Precedence, Google Subdomain Fix & DOM Contracts');

  await test('resolveBrandKey preserves E2E brands without hijacking Gemini or Google Docs', async () => {
    const ui = loadRendererIconHelpers();
    assert.strictEqual(
      ui.resolveBrandKey('https://workspace.google.com/intl/en-US/products/gmail/', 'google', {
        id: 'fav_mail',
        title: 'Gmail',
        pinnedUrl: 'https://mail.google.com',
      }),
      'gmail'
    );
    assert.strictEqual(
      ui.resolveBrandKey('https://accounts.google.com/v3/signin/identifier', 'google', {
        id: 'fav_cal',
        title: 'Calendar',
        pinnedUrl: 'https://calendar.google.com',
      }),
      'gcalendar'
    );
    assert.strictEqual(
      ui.resolveBrandKey('https://www.google.com', 'google', { id: 'fav_search', title: 'Google Search' }),
      'google'
    );
    assert.strictEqual(
      ui.resolveBrandKey('https://gemini.google.com/app', 'google', { id: 'fav_gem', title: 'Gemini' }),
      '',
      'gemini.google.com must NOT resolve to Google Search G icon'
    );
    assert.strictEqual(
      ui.resolveBrandKey('https://accounts.google.com/ServiceLogin', 'google', {
        id: 'pin_doc',
        title: 'Spec Doc',
        pinnedUrl: 'https://docs.google.com/document/d/1',
      }),
      '',
      'Google Docs pinned tab drifting to accounts.google.com must NOT resolve to Google Search G'
    );
  });

  await test('buildIconMarkup prioritizes real favicon over BRAND_ICONS for Favorites and Tabs', async () => {
    const ui = loadRendererIconHelpers();
    const realFavPng = `data:image/png;base64,${TINY_PNG_BUF.toString('base64')}`;

    const favHtml = ui.buildIconMarkup(
      { id: 'fav_gh', url: 'https://github.com/org/repo', icon: 'github', favicon: realFavPng },
      true
    );
    assert.ok(favHtml.startsWith('<img '), 'Favorite with real favicon must render <img>');
    assert.ok(favHtml.includes('width="20" height="20"'));
    assert.ok(favHtml.includes('loading="eager"'));
    assert.ok(favHtml.includes('decoding="async"'));
    assert.ok(favHtml.includes('data-fallback-brand="github"'));

    const missingFavHtml = ui.buildIconMarkup(
      { id: 'fav_gh', url: 'https://github.com', icon: 'github' },
      true
    );
    assert.ok(missingFavHtml.startsWith('<svg '), 'Fallback uses BRAND_ICONS SVG when no real favicon');

    // Capture-phase error listener must be registered on document
    assert.ok(ui.listeners.some((l) => l.ev === 'error' && l.cap === true));

    // Reject javascript: or non-image data: URIs
    assert.strictEqual(ui.isSafeRenderableFaviconUrl('javascript:alert(1)'), false);
    assert.strictEqual(ui.isSafeRenderableFaviconUrl('data:text/html,<script>1</script>'), false);
    assert.strictEqual(ui.isSafeRenderableFaviconUrl(realFavPng), true);
  });

  await test('Main shell, CSS, Secondary HTML, and IPC source contracts are complete', async () => {
    const appJs = readSrc('renderer/app.js');
    const stylesCss = readSrc('renderer/styles.css');
    const spatialCss = readSrc('renderer/spatial_shell.css');
    const wsHtml = readSrc('renderer/omni_workspace.html');
    const privHtml = readSrc('renderer/omni_private.html');
    const mainJs = readSrc('main.js');
    const preloadJs = readSrc('preload.js');

    assert.ok(appJs.includes('syncIconContainerInPlace(tile, found.tab, true)'), 'updateTabRowDomInPlace updates .favorite-tile icons');
    assert.ok(appJs.includes("evt.type === 'favicon-batch'"), 'app.js handles favicon-batch updates');
    assert.ok(stylesCss.includes('.favorite-tile img {\n  object-fit: contain;\n}'));
    assert.ok(stylesCss.includes('.tab-favicon img {\n  object-fit: contain;\n}'));
    assert.ok(spatialCss.includes('.tab-favicon-img') && spatialCss.includes('object-fit: contain;'));
    assert.ok(wsHtml.includes('tab-favicon-img') && wsHtml.includes("addEventListener('error'"));
    assert.ok(privHtml.includes('tab-favicon-img') && privHtml.includes("addEventListener('error'"));
    assert.ok(mainJs.includes("ipcMain.handle('arc:refresh-favicons'"));
    assert.ok(mainJs.includes('if (!IS_SMOKE_TEST && !IS_E2E_TEST && !IS_BENCHMARK)'));
    assert.ok(preloadJs.includes("refreshFavicons: (opts) => ipcRenderer.invoke('arc:refresh-favicons'"));
  });

  console.log('\n======================================================================');
  console.log(` M24 Summary: ${passedTests}/${totalTests} passed, ${failedTests} failed`);
  console.log('======================================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  }
})();
