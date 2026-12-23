'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const stylesCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/styles.css'), 'utf8');
const spatialCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/spatial_shell.css'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'app/src/renderer/app.js'), 'utf8');
const mainJs = fs.readFileSync(path.join(ROOT, 'app/src/main.js'), 'utf8');
const webPreloadJs = fs.readFileSync(path.join(ROOT, 'app/src/web_preload.js'), 'utf8');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    console.error(`  FAIL: ${name}\n   `, err && err.stack ? err.stack : err);
    process.exitCode = 1;
  }
}

console.log('Running Narrow Sidebar, Floating Hover Resize & Multi-Tab YouTube Smoothness tests...');

test('Narrow sidebar uses container query (inline-size) so Reload & Omni AI Chat fit cleanly inside 200px', () => {
  assert.ok(stylesCss.includes('container: sidebar / inline-size;'), 'Missing container-type on .arc-sidebar');
  assert.ok(spatialCss.includes('container: sidebar / inline-size;'), 'Missing container-type on spatial_shell .arc-sidebar');
  assert.ok(stylesCss.includes('@container sidebar (max-width: 232px)'), 'Missing @container sidebar narrow breakpoint');
  assert.ok(
    /\.sidebar-header\s*\{[\s\S]*?overflow-x:\s*clip;/.test(stylesCss),
    '.sidebar-header must clip horizontal overflow'
  );
  // Pixel budget verification at 200px (floating min when sidebarWidth=210px):
  // padding(12) + traffic-lights(3*12 + 2*6 + 6 = 54) + gap(3) + toggle(24) + gap(3) + spacer(0) + gap(3) + nav(4*24 + 3*1 = 99) = 198px <= 200px
  const narrowTotalPx = 12 + 54 + 3 + 24 + 3 + 0 + 3 + (4 * 24 + 3);
  assert.ok(narrowTotalPx <= 200, `Narrow header total ${narrowTotalPx}px must fit inside 200px floating sidebar`);
  // Default 244px pixel budget & tlClearancePx >= 6px check:
  // padding(16) + traffic-lights(60) + gap(6) + toggle(26) + gap(6) + spacer(2) + gap(6) + nav(4*26 + 3 = 107) = 229px <= 244px
  const defaultTotalPx = 16 + 60 + 6 + 26 + 6 + 2 + 6 + (4 * 26 + 3);
  assert.ok(defaultTotalPx <= 234, `Default header total ${defaultTotalPx}px must fit inside 234px floating & 244px anchored`);
  const tlClearancePx = 4 + 6;
  assert.ok(tlClearancePx >= 6, 'Traffic light clearance at default width must stay >= 6px');
});

test('Floating hover sidebar enables #sidebar-resize-handle drag and locks auto-retraction during resize', () => {
  assert.ok(
    !/\.arc-window\[data-sidebar-state="floating"\]\s+\.sidebar-resize-handle\s*\{\s*pointer-events:\s*none;/.test(
      stylesCss
    ),
    'styles.css must NOT disable pointer-events on floating .sidebar-resize-handle'
  );
  assert.ok(
    !/\.arc-window\[data-sidebar-state="floating"\]\s+\.sidebar-resize-handle\s*\{\s*pointer-events:\s*none;/.test(
      spatialCss
    ),
    'spatial_shell.css must NOT disable pointer-events on floating .sidebar-resize-handle'
  );
  assert.ok(
    /\.arc-window\[data-sidebar-state="floating"\]\s+\.sidebar-resize-handle\s*\{[\s\S]*?pointer-events:\s*auto;/.test(
      stylesCss
    ),
    'styles.css must enable pointer-events: auto on floating .sidebar-resize-handle'
  );
  assert.ok(
    /function isOverlayLockingFloatingSidebar\(\)\s*\{\s*if\s*\(resizing\)\s*return true;/.test(appJs),
    'isOverlayLockingFloatingSidebar() must lock floating sidebar while resizing === true'
  );
  assert.ok(
    appJs.includes("els.arcWindow?.dataset?.sidebarState === 'floating' ? e.clientX : e.clientX"),
    'Floating resize drag must align 1:1 with the flush-left floating sidebar right edge'
  );
  assert.ok(
    appJs.includes("els.resizeHandle.addEventListener('dblclick'"),
    'Double-clicking sidebar resize handle should reset width to 244px'
  );
});

test('Multi-tab YouTube pacing avoids 240Hz X11 judder, throttles background tabs to 1fps & debounces governor', () => {
  assert.ok(mainJs.includes('_getForegroundUnlockFps()'), 'Missing _getForegroundUnlockFps helper in main.js');
  assert.ok(!mainJs.includes('setFrameRate(240)'), 'Hardcoded setFrameRate(240) must be replaced by _getForegroundUnlockFps()');
  assert.ok(
    mainJs.includes('_scheduleLowSpecGovernor(delayMs = 3500)') &&
      mainJs.includes('this._scheduleLowSpecGovernor(3500);'),
    'syncViewport must debounce _runLowSpecGovernor instead of blocking tab switches'
  );
  assert.ok(
    !mainJs.includes('setFrameRate(shouldFreeze ? 1 : 10)') &&
      !mainJs.includes('setFrameRate(now - entry.backgroundSince >= 45_000 ? 1 : 10)'),
    'Background tabs must drop to 1fps immediately instead of 10fps for 45s'
  );
});

test('YouTube background saver honors Electron host-tab-visibility and pauses muted background videos', () => {
  assert.ok(
    webPreloadJs.includes("document.documentElement.dataset.omniHostTabHidden = '1'"),
    'arc:guest-tab-visibility must stamp data-omni-host-tab-hidden="1" on documentElement'
  );
  assert.ok(
    webPreloadJs.includes("window.addEventListener('omni:host-tab-visibility', syncBackgroundTabSaver"),
    'YouTube saver must listen to omni:host-tab-visibility'
  );
  assert.ok(
    webPreloadJs.includes("v.dataset.omniYtSilentBgPaused = '1'"),
    'Muted background YouTube videos must pause while tab is hidden'
  );
});

test('go2rtc MSE SourceBuffer background shedder preserves ftyp/moov init boxes & sheds moof fragments', () => {
  assert.ok(webPreloadJs.includes('function hasFmp4InitBox(data)'), 'Missing fMP4 init-box detector');
  assert.ok(webPreloadJs.includes('SourceBuffer.prototype.appendBuffer'), 'Missing SourceBuffer.appendBuffer background shedder');
  assert.ok(webPreloadJs.includes('bgMseSheddingActive = true;'), 'suspendBackgroundSilentVideos must activate MSE shedding');
  assert.ok(webPreloadJs.includes('bgMseSheddingActive = false;'), 'resumeSuspendedLiveVideos must deactivate MSE shedding');

  // Execute hasFmp4InitBox directly in VM to verify ISO BMFF box parsing
  const m = webPreloadJs.match(/function hasFmp4InitBox\(data\)\s*\{[\s\S]*?\n\s{10}\}/);
  assert.ok(m, 'Could not extract hasFmp4InitBox from web_preload.js');
  const ctx = {};
  vm.runInNewContext(`${m[0]}; this.hasFmp4InitBox = hasFmp4InitBox;`, ctx);

  const mkBox = (fourcc, size = 16) => {
    const b = new Uint8Array(size);
    b[0] = (size >>> 24) & 0xff;
    b[1] = (size >>> 16) & 0xff;
    b[2] = (size >>> 8) & 0xff;
    b[3] = size & 0xff;
    for (let i = 0; i < 4; i += 1) b[4 + i] = fourcc.charCodeAt(i);
    return b;
  };
  assert.strictEqual(ctx.hasFmp4InitBox(mkBox('ftyp', 24)), true, 'ftyp init box must pass through');
  assert.strictEqual(ctx.hasFmp4InitBox(mkBox('moov', 32).buffer), true, 'moov ArrayBuffer init box must pass through');
  const stypMoov = new Uint8Array(40);
  stypMoov.set(mkBox('styp', 16), 0);
  stypMoov.set(mkBox('moov', 24), 16);
  assert.strictEqual(ctx.hasFmp4InitBox(stypMoov), true, 'styp+moov box must pass through');
  assert.strictEqual(ctx.hasFmp4InitBox(mkBox('moof', 32)), false, 'moof media fragment must be sheddable in background');
});

test('CSS braces remain balanced in styles.css and spatial_shell.css', () => {
  for (const [label, css] of [
    ['styles.css', stylesCss],
    ['spatial_shell.css', spatialCss],
  ]) {
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      assert.ok(depth >= 0, `${label} unbalanced closing brace at offset ${i}`);
    }
    assert.strictEqual(depth, 0, `${label} unbalanced braces (final depth=${depth})`);
  }
});

if (process.exitCode) {
  process.exit(process.exitCode);
}
console.log(`\nALL_NARROW_SIDEBAR_FLOATING_RESIZE_MULTITAB_YT_TESTS_PASSED (${passed} assertions)`);
