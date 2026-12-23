'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const ROOT = path.resolve(__dirname, '..');
const mainJs = fs.readFileSync(path.join(ROOT, 'app/src/main.js'), 'utf8');
const privateTorJs = fs.readFileSync(path.join(ROOT, 'app/src/private_tor_manager.js'), 'utf8');
const workspaceJs = fs.readFileSync(path.join(ROOT, 'app/src/workspace_window_manager.js'), 'utf8');
const privatePreloadJs = fs.readFileSync(path.join(ROOT, 'app/src/private_preload.js'), 'utf8');
const workspacePreloadJs = fs.readFileSync(path.join(ROOT, 'app/src/workspace_preload.js'), 'utf8');
const webPreloadJs = fs.readFileSync(path.join(ROOT, 'app/src/web_preload.js'), 'utf8');
const spatialCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/spatial_shell.css'), 'utf8');
const privateHtml = fs.readFileSync(path.join(ROOT, 'app/src/renderer/omni_private.html'), 'utf8');
const workspaceHtml = fs.readFileSync(path.join(ROOT, 'app/src/renderer/omni_workspace.html'), 'utf8');
const startHtml = fs.readFileSync(path.join(ROOT, 'app/src/renderer/omni_start.html'), 'utf8');
const flakeNix = fs.readFileSync(path.join(ROOT, 'flake.nix'), 'utf8');
const packageLinuxSh = fs.readFileSync(path.join(ROOT, 'scripts/package_linux.sh'), 'utf8');

const privateTorMod = require(path.join(ROOT, 'app/src/private_tor_manager.js'));

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name}: ${err.message}`);
  }
}

(async () => {
  console.log('=== Private/Tor/Workspace NixOS Parity & Page-Load Resilience Suite ===');

  await test('T1: Private, Tor & Workspace windows use frameless frame:false (no Linux double titlebar) + icon + focus/max events', () => {
    assert.ok(!privateTorJs.includes("titleBarStyle: 'hiddenInset'"), 'private_tor_manager must not use macOS-only hiddenInset');
    assert.ok(!workspaceJs.includes("titleBarStyle: 'hiddenInset'"), 'workspace_window_manager must not use macOS-only hiddenInset');
    assert.ok(privateTorJs.includes('frame: false,'), 'private_tor_manager must use frame: false');
    assert.ok(workspaceJs.includes('frame: false,'), 'workspace_window_manager must use frame: false');
    assert.ok(privateTorJs.includes('winOpts.icon = this.windowIconPath'), 'private_tor_manager must wire Linux icon');
    assert.ok(workspaceJs.includes('winOpts.icon = this.windowIconPath'), 'workspace_window_manager must wire Linux icon');
    assert.ok(privateTorJs.includes("win.on('maximize'"), 'private_tor_manager must emit maximize state');
    assert.ok(workspaceJs.includes("win.on('maximize'"), 'workspace_window_manager must emit maximize state');
    assert.ok(privateTorJs.includes('`omni://start?mode=${winMode}&windowId=${encodeURIComponent(winId)}`'), 'Private/Tor must default to omni://start hero page');
    assert.ok(workspaceJs.includes("initialUrl || 'omni://start'"), 'Workspace must default to omni://start');
  });

  await test('T2: private_preload & workspace_preload expose scoped window.arc bridge & main.js authorizes aux chrome safely', () => {
    for (const [label, src] of [['private_preload', privatePreloadJs], ['workspace_preload', workspacePreloadJs]]) {
      assert.ok(src.includes("contextBridge.exposeInMainWorld('arc', arcBridge)"), `${label} must expose window.arc`);
      assert.ok(src.includes("ipcRenderer.invoke('arc:window-control'"), `${label} must wire arc:window-control`);
      assert.ok(src.includes("ipcRenderer.invoke('arc:copy-text'"), `${label} must wire arc:copy-text`);
      assert.ok(src.includes("ipcRenderer.invoke('arc:get-shields-stats'"), `${label} must wire arc:get-shields-stats`);
      assert.ok(src.includes("ipcRenderer.invoke('arc:adblock-get-state'"), `${label} must wire arc:adblock-get-state`);
      assert.ok(src.includes("ipcRenderer.invoke('arc:open-settings'"), `${label} must wire arc:open-settings`);
    }
    assert.ok(mainJs.includes('function isAuxWindowChromeSender(event)'), 'main.js must define isAuxWindowChromeSender');
    assert.ok(mainJs.includes('if (knownGuestWebContents.has(sender.id)) return false;'), 'aux guard must reject guest webContents');
    assert.ok(mainJs.includes('privateTorWindowManager?.chromeWcToWindow?.has(event.sender.id)'), 'resolveTrustedSenderWindow must resolve Private/Tor chrome');
    assert.ok(mainJs.includes('workspaceWindowManager?._chromeWcToWindowId?.has(event.sender.id)'), 'resolveTrustedSenderWindow must resolve Workspace chrome');
  });

  await test('T3: Tor manifest supports linux-x64, linux-arm64 & win32-x64 with 64-hex SHA-256 + PATH/NixOS discovery & LD_LIBRARY_PATH', () => {
    const manifest = privateTorMod.TOR_BUNDLE_MANIFEST;
    for (const key of ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64']) {
      assert.ok(manifest[key], `Missing TOR_BUNDLE_MANIFEST entry for ${key}`);
      assert.match(manifest[key].sha256, /^[0-9a-f]{64}$/, `Invalid sha256 for ${key}`);
    }
    assert.notStrictEqual(manifest['linux-x64'].sha256, manifest['darwin-arm64'].sha256, 'linux-x64 hash must not duplicate macOS hash');
    assert.ok(privateTorJs.includes('/run/current-system/sw/bin/tor'), 'findTorBinaries must check NixOS system tor');
    assert.ok(privateTorJs.includes('torEnv.LD_LIBRARY_PATH'), 'TorDaemonController must set LD_LIBRARY_PATH on Linux');
    assert.ok(privateTorJs.includes("child.on('error'"), 'TorDaemonController must handle spawn ENOENT errors without crashing');

    // Live PATH discovery check using a temporary executable fake tor binary
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-tor-path-'));
    const fakeTor = path.join(tmpDir, 'tor');
    fs.writeFileSync(fakeTor, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const prevPath = process.env.PATH;
    const prevEnvBin = process.env.OMNI_TOR_BINARY_PATH;
    try {
      delete process.env.OMNI_TOR_BINARY_PATH;
      process.env.PATH = `${tmpDir}${path.delimiter}${prevPath || ''}`;
      const found = privateTorMod.findTorBinaries(path.join(tmpDir, 'empty-userdata'));
      assert.strictEqual(found.installed, true, 'findTorBinaries must detect tor from PATH');
      assert.strictEqual(found.torPath, fakeTor);
    } finally {
      process.env.PATH = prevPath;
      if (prevEnvBin !== undefined) process.env.OMNI_TOR_BINARY_PATH = prevEnvBin;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('T4: TorDaemonController spawn error handler catches ENOENT cleanly without unhandled exception', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-tor-err-'));
    const fakeBin = path.join(tmpDir, 'tor');
    fs.writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const prevEnvBin = process.env.OMNI_TOR_BINARY_PATH;
    try {
      process.env.OMNI_TOR_BINARY_PATH = fakeBin;
      const ctrl = new privateTorMod.TorDaemonController({
        userDataDir: tmpDir,
        spawnImpl: () => {
          const fakeChild = new EventEmitter();
          fakeChild.stdout = new EventEmitter();
          fakeChild.stderr = new EventEmitter();
          fakeChild.killed = false;
          setImmediate(() => {
            const err = new Error('spawn tor ENOENT');
            err.code = 'ENOENT';
            fakeChild.emit('error', err);
          });
          return fakeChild;
        },
        hasActiveDemand: () => true,
      });
      await ctrl.start();
      await new Promise((r) => setTimeout(r, 30));
      assert.strictEqual(ctrl.state, 'error', 'Spawn ENOENT must transition state to error cleanly');
      assert.ok(ctrl.lastError.includes('ENOENT'), 'lastError must report spawn failure');
    } finally {
      if (prevEnvBin !== undefined) process.env.OMNI_TOR_BINARY_PATH = prevEnvBin;
      else delete process.env.OMNI_TOR_BINARY_PATH;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('T5: spatial_shell.css + omni_private.html + omni_workspace.html match Main browser UI/UX', () => {
    assert.ok(spatialCss.includes('html[data-os-platform="linux"] .arc-window[data-sidebar-state="floating"]:not([data-sidebar-closing="true"]) .arc-sidebar'), 'spatial_shell.css must disable Linux floating transition');
    assert.ok(spatialCss.includes('.arc-window[data-sidebar-state="floating"] .arc-frame-perimeter'), 'floating mode must hide frame perimeter');
    assert.ok(spatialCss.includes('max-width: 0;') && spatialCss.includes('body:has(#shields-popover:popover-open) .url-pill-actions'), 'url-pill-actions must collapse cleanly at rest');
    assert.ok(spatialCss.includes('html[data-os-platform="darwin"] .arc-window[data-sidebar-state="anchored"] .sidebar-header'), 'macOS native drag region must be scoped to darwin');
    for (const [label, html] of [['omni_private.html', privateHtml], ['omni_workspace.html', workspaceHtml]]) {
      assert.ok(html.includes('document.documentElement.dataset.osPlatform = detectedOsPlatform;'), `${label} must set data-os-platform`);
      assert.ok(html.includes('isAuxWindowTitleDragTarget'), `${label} must support top-bar window drag`);
      assert.ok(html.includes("window.arc?.windowControl?.('drag-begin')"), `${label} must call drag-begin`);
      assert.ok(html.includes("window.arc?.windowControl?.('toggle-maximize', { altKey: Boolean(e.altKey) })"), `${label} must support bidirectional alt+dblclick fullscreen/maximize`);
    }
  });

  await test('T6: main.js hardens webRequest callbacks, aligns User-Agent OS with Sec-CH-UA-Platform & recovers from failed loads', () => {
    assert.ok(mainJs.includes("process.platform === 'darwin'\n    ? 'Macintosh; Intel Mac OS X 10_15_7'"), 'UA OS token must match host platform');
    assert.ok(mainJs.includes("'X11; Linux x86_64'"), 'Linux UA must report X11; Linux x86_64 matching Sec-CH-UA-Platform');
    assert.ok(mainJs.includes("process.env.SSL_CERT_FILE = caPath;"), 'Linux startup must export SSL_CERT_FILE fallback');
    assert.ok(mainJs.includes('const safeCallback = (resp) => {'), 'webRequest handlers must use idempotent safeCallback');
    assert.ok(mainJs.includes('} catch (_blockerErr) {\n          safeCallback({ cancel: false });'), 'fallback ElectronBlocker exceptions must never hang requests');
    assert.ok(mainJs.includes("wc.on('render-process-gone'"), 'guest views must handle render-process-gone');
    assert.ok(mainJs.includes("app.on('child-process-gone'"), 'main must log child-process-gone diagnostics');
  });

  await test('T7: flake.nix & package_linux.sh include VA-API Electron 43 flags, TLS fallback, NULL-safe dlsym & NixOS pkgs.tor', () => {
    assert.ok(flakeNix.includes('AcceleratedVideoDecoder') && flakeNix.includes('VaapiIgnoreDriverChecks'), 'flake.nix must pass Electron 43/Chromium 134+ VA-API flags');
    assert.ok(flakeNix.includes('!sym || !symbol || handle == RTLD_NEXT || symbol[0] != \'v\' || symbol[1] != \'a\''), 'flake.nix dlsym must guard NULL symbol & fast-path non-va symbols');
    assert.ok(flakeNix.includes('pkgs.tor'), 'flake.nix must include pkgs.tor for NixOS Tor windows');
    assert.ok(flakeNix.includes('SSL_CERT_FILE'), 'flake.nix wrapper must set SSL_CERT_FILE fallback');
    assert.ok(packageLinuxSh.includes('SSL_CERT_FILE'), 'package_linux.sh launcher must set SSL_CERT_FILE fallback');
    // Haswell Gen6-8 blocks must not include --enable-zero-copy
    const flakeHaswellBlock = flakeNix.slice(flakeNix.indexOf('if [[ "$IS_GEN6_TO_8" -eq 1 ]]; then'), flakeNix.indexOf('export LIBVA_DRIVER_NAME="\'\'${LIBVA_DRIVER_NAME:-iHD}"'));
    assert.ok(!flakeHaswellBlock.includes('--enable-zero-copy'), 'flake.nix Haswell block must not pass --enable-zero-copy');
  });

  await test('T8: omni://start in Private/Tor exposes Tor controls only on omni://start & leaks zero persistent spaces/favorites', () => {
    assert.ok(webPreloadJs.includes("torGetStatus: () => ipcRenderer.invoke('arc:tor-get-status')"), 'web_preload omniStart must expose torGetStatus inside omni://start gate');
    assert.ok(startHtml.includes('window.omniStart?.torGetStatus'), 'omni_start.html must use window.omniStart.torGetStatus');
    assert.ok(mainJs.includes('const assertTrustedTorControlSender = (event) => {'), 'main.js must scope Tor start-page IPC auth');
    assert.ok(mainJs.includes('favorites: [],\n        pinnedTabs: [],\n        spaces: [],'), 'arc:omni-start-bootstrap must return zero persistent data for Private/Tor');
  });

  console.log(`\nResult: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
})();
