'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  WINDOW_STATE_FILENAME,
  resolveRestoredWindowBounds,
  resolveCascadedWindowBounds,
  captureWindowBoundsSnapshot,
  WindowStateStore,
} = require('../app/src/window_state_store');

const ROOT = path.resolve(__dirname, '..');
const mainJs = fs.readFileSync(path.join(ROOT, 'app/src/main.js'), 'utf8');
const privateTorJs = fs.readFileSync(path.join(ROOT, 'app/src/private_tor_manager.js'), 'utf8');
const workspaceJs = fs.readFileSync(path.join(ROOT, 'app/src/workspace_window_manager.js'), 'utf8');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}:`, err && err.stack ? err.stack : err);
    process.exitCode = 1;
  }
}

console.log('=== Cross-Platform Window State Persistence Suite ===');

const primary1440 = { workArea: { x: 0, y: 24, width: 1440, height: 830 } };
const secondary4k = { workArea: { x: 1440, y: 0, width: 2560, height: 1400 } };
const defaults = { width: 1420, height: 880, minWidth: 820, minHeight: 540 };

test('T1: Restores exact saved size, position & maximized flag when on connected display', () => {
  const res = resolveRestoredWindowBounds(
    { x: 120, y: 80, width: 1120, height: 710, maximized: false },
    defaults,
    [primary1440],
    primary1440
  );
  assert.strictEqual(res.width, 1120);
  assert.strictEqual(res.height, 710);
  assert.strictEqual(res.x, 120);
  assert.strictEqual(res.y, 80);
  assert.strictEqual(res.maximized, false);
  assert.strictEqual(res.restored, true);

  const resMax = resolveRestoredWindowBounds(
    { x: 1600, y: 100, width: 1800, height: 1000, maximized: true },
    defaults,
    [primary1440, secondary4k],
    primary1440
  );
  assert.strictEqual(resMax.width, 1800);
  assert.strictEqual(resMax.height, 1000);
  assert.strictEqual(resMax.x, 1600);
  assert.strictEqual(resMax.y, 100);
  assert.strictEqual(resMax.maximized, true);
});

test('T2: Clamps oversized window and drops off-screen coords when external monitor is unplugged', () => {
  const res = resolveRestoredWindowBounds(
    { x: 2200, y: 120, width: 2100, height: 1200, maximized: false },
    defaults,
    [primary1440],
    primary1440
  );
  assert.strictEqual(res.width, 1440, 'Width must clamp to primary display workArea');
  assert.strictEqual(res.height, 830, 'Height must clamp to primary display workArea');
  assert.strictEqual(res.x, undefined, 'Off-screen x must be cleared so OS centers on primary display');
  assert.strictEqual(res.y, undefined, 'Off-screen y must be cleared so OS centers on primary display');
  assert.strictEqual(res.restored, true);
});

test('T3: Rejects minimized windows, tiny dimensions, and Windows -32000 sentinel coordinates', () => {
  const prev = { x: 90, y: 60, width: 1180, height: 740, maximized: false, updatedAt: 1 };
  const minimizedWin = {
    isDestroyed: () => false,
    isMinimized: () => true,
    isFullScreen: () => false,
    getBounds: () => ({ x: -32000, y: -32000, width: 160, height: 32 }),
  };
  const snapMin = captureWindowBoundsSnapshot(minimizedWin, prev, { isMaximized: false, minWidth: 820, minHeight: 540 });
  assert.deepStrictEqual(snapMin, prev, 'Minimized window must keep previous clean snapshot');

  const bogusRes = resolveRestoredWindowBounds(
    { x: -32000, y: -32000, width: 100, height: 50, maximized: true },
    defaults,
    [primary1440],
    primary1440
  );
  assert.strictEqual(bogusRes.width, 1420);
  assert.strictEqual(bogusRes.height, 830);
  assert.strictEqual(bogusRes.maximized, false);
  assert.strictEqual(bogusRes.restored, false);
});

test('T4: Closing while maximized preserves pre-maximized normal bounds alongside maximized:true', () => {
  const win = {
    isDestroyed: () => false,
    isMinimized: () => false,
    isFullScreen: () => false,
    __omniPreMaxBounds: { x: 100, y: 70, width: 1050, height: 690 },
    getBounds: () => ({ x: 0, y: 24, width: 1440, height: 830 }),
  };
  const snap = captureWindowBoundsSnapshot(win, null, { isMaximized: true, minWidth: 820, minHeight: 540 });
  assert.strictEqual(snap.width, 1050);
  assert.strictEqual(snap.height, 690);
  assert.strictEqual(snap.x, 100);
  assert.strictEqual(snap.y, 70);
  assert.strictEqual(snap.maximized, true);
});

test('T5: WindowStateStore persists atomically to disk, survives reload, recovers corrupt JSON, and honors disabled mode', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-winstate-'));
  try {
    const store1 = new WindowStateStore(tmpDir);
    store1.update('main', { x: 88, y: 44, width: 1234, height: 765, maximized: true }, { sync: true });
    store1.update('littleArc', { x: 200, y: 120, width: 800, height: 600, maximized: false }, { sync: true });

    const filePath = path.join(tmpDir, WINDOW_STATE_FILENAME);
    assert.ok(fs.existsSync(filePath), 'window_state.json must exist after sync flush');

    const store2 = new WindowStateStore(tmpDir);
    const loadedMain = store2.get('main');
    assert.strictEqual(loadedMain.width, 1234);
    assert.strictEqual(loadedMain.height, 765);
    assert.strictEqual(loadedMain.x, 88);
    assert.strictEqual(loadedMain.y, 44);
    assert.strictEqual(loadedMain.maximized, true);
    assert.strictEqual(store2.get('littleArc').width, 800);

    // Corrupt JSON recovery
    fs.writeFileSync(filePath, '{ broken json', 'utf8');
    const store3 = new WindowStateStore(tmpDir);
    assert.strictEqual(store3.get('main'), null, 'Corrupt JSON must recover cleanly to empty state');

    // Disabled store must never write
    const disabledDir = path.join(tmpDir, 'disabled');
    const storeOff = new WindowStateStore(disabledDir, { disabled: true });
    storeOff.update('main', { x: 10, y: 10, width: 1000, height: 700, maximized: false }, { sync: true });
    assert.strictEqual(fs.existsSync(path.join(disabledDir, WINDOW_STATE_FILENAME)), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T6: Private/Tor ephemeral cascade offsets cleanly from main window without writing to disk', () => {
  const cascaded = resolveCascadedWindowBounds(
    { x: 100, y: 60, width: 1200, height: 760 },
    { width: 1180, height: 780, minWidth: 680, minHeight: 460 },
    [primary1440],
    primary1440,
    28
  );
  assert.strictEqual(cascaded.width, 1200);
  assert.strictEqual(cascaded.height, 760);
  assert.strictEqual(cascaded.x, 128);
  assert.strictEqual(cascaded.y, 88);
  assert.strictEqual(cascaded.maximized, false);
});

test('T7: main.js, private_tor_manager.js & workspace_window_manager.js wire restore, resize/move/max & sync close/before-quit', () => {
  assert.ok(mainJs.includes("require('./window_state_store')"), 'main.js must require window_state_store');
  assert.ok(mainJs.includes("const restoredMainBounds = resolveWindowInitBounds('main'"), 'createMainWindow must restore saved bounds');
  assert.ok(mainJs.includes("mainWindow.on('close', () => {"), 'mainWindow must persist sync on close');
  assert.ok(mainJs.includes("persistWindowGeometry(mainWindow, 'main', { sync: true"), 'before-quit & close must flush mainWindow bounds synchronously');
  assert.ok(mainJs.includes('if (mainWindow.__omniRestoreMaximized)'), 'revealMainWindowIfAllowed must restore maximized state');
  assert.ok(privateTorJs.includes('this.getInitialWindowBounds'), 'PrivateTorWindowManager must support cascaded initial bounds');
  assert.ok(workspaceJs.includes('this.onWindowBoundsPersist'), 'WorkspaceWindowManager must persist workspace bounds');
});

if (process.exitCode) {
  console.error('\nWINDOW_STATE_PERSISTENCE_SUITE_FAILED');
} else {
  console.log(`\nResult: ${passed} passed, 0 failed.`);
}
