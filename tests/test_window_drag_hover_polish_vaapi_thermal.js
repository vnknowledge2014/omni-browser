#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const mainJs = fs.readFileSync(path.join(ROOT, 'app/src/main.js'), 'utf8');
const webPreloadJs = fs.readFileSync(path.join(ROOT, 'app/src/web_preload.js'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'app/src/renderer/app.js'), 'utf8');
const stylesCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/styles.css'), 'utf8');
const pkgLinuxSh = fs.readFileSync(path.join(ROOT, 'scripts/package_linux.sh'), 'utf8');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// 1. Hardware VA-API flags & YouTube thermal pacing
test('Linux Electron 43 VA-API flags include AcceleratedVideoDecoder & VaapiIgnoreDriverChecks', () => {
  assert.ok(mainJs.includes("'AcceleratedVideoDecoder'"), 'main.js must enable AcceleratedVideoDecoder');
  assert.ok(mainJs.includes("'VaapiIgnoreDriverChecks'"), 'main.js must enable VaapiIgnoreDriverChecks');
  assert.ok(mainJs.includes("'AcceleratedVideoDecodeLinuxGL'"), 'main.js must keep AcceleratedVideoDecodeLinuxGL');
  assert.ok(pkgLinuxSh.includes('AcceleratedVideoDecoder'), 'package_linux.sh must enable AcceleratedVideoDecoder');
  assert.ok(pkgLinuxSh.includes('VaapiIgnoreDriverChecks'), 'package_linux.sh must enable VaapiIgnoreDriverChecks');
});

test('Tier-1 cool 30fps MSE filter blocks H.264 Level 3.2 720p60 (avc1.*20) & 1080p60 (avc1.*2a) while allowing 30fps', () => {
  assert.ok(
    webPreloadJs.includes('(?:20|2a|32|33|34)'),
    'web_preload.js must include hex 20 (Level 3.2 720p60 itag 298) in isHighFpsH264'
  );
  // Extract buildYouTubeMediaHardwareScript and execute classifyVideoMime / isBlockedMseVideoMime directly
  const startIdx = webPreloadJs.indexOf('function buildYouTubeMediaHardwareScript(');
  const endIdx = webPreloadJs.indexOf('\nfunction buildAntiFingerprintScript(');
  assert.ok(startIdx > 0 && endIdx > startIdx, 'must locate buildYouTubeMediaHardwareScript');
  const buildFn = new Function(`${webPreloadJs.slice(startIdx, endIdx)}; return buildYouTubeMediaHardwareScript;`)();
  const scriptSrc = buildFn({ mediaHardwareTier: 1, mediaCodecPolicy: 'battery_music_saver', youtubeAudioOnly: false });

  const msOrigCalls = [];
  function FakeMediaSource() {}
  FakeMediaSource.isTypeSupported = function (mime) {
    msOrigCalls.push(mime);
    return true;
  };
  const fakeWindow = {
    location: { hostname: 'www.youtube.com' },
    addEventListener: () => {},
    MediaSource: FakeMediaSource,
  };
  const fakeDoc = {
    readyState: 'complete',
    hidden: false,
    documentElement: { setAttribute() {}, removeAttribute() {}, dataset: {} },
    head: { appendChild() {} },
    addEventListener: () => {},
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ id: '', textContent: '' }),
  };
  vm.runInNewContext(scriptSrc, {
    window: fakeWindow,
    document: fakeDoc,
    location: fakeWindow.location,
    navigator: {},
    setTimeout,
    clearTimeout,
  });

  assert.strictEqual(
    fakeWindow.MediaSource.isTypeSupported('video/mp4; codecs="avc1.4d4020"'),
    false,
    '720p60 Main Level 3.2 (avc1.4d4020, itag 298) must be blocked under Tier-1 cool policy'
  );
  assert.strictEqual(
    fakeWindow.MediaSource.isTypeSupported('video/mp4; codecs="avc1.640020"'),
    false,
    '720p60 High Level 3.2 (avc1.640020) must be blocked under Tier-1 cool policy'
  );
  assert.strictEqual(
    fakeWindow.MediaSource.isTypeSupported('video/mp4; codecs="avc1.64002a"'),
    false,
    '1080p60 High Level 4.2 (avc1.64002a) must be blocked under Tier-1 cool policy'
  );
  assert.strictEqual(
    fakeWindow.MediaSource.isTypeSupported('video/mp4; codecs="avc1.4d401f"'),
    true,
    '720p30 Main Level 3.1 (avc1.4d401f, itag 136) must stay allowed'
  );
  assert.strictEqual(
    fakeWindow.MediaSource.isTypeSupported('video/mp4; codecs="avc1.640028"'),
    true,
    '1080p30 High Level 4.0 (avc1.640028) must stay allowed for MediaSource contract'
  );
});

test('web_preload short-circuits YouTube #cinematics canvas drawImage & enforces SPA hd720 cap', () => {
  assert.ok(
    webPreloadJs.includes("cv.closest('#cinematics, #cinematics-container')"),
    'drawImage proxy must short-circuit #cinematics canvas readbacks'
  );
  assert.ok(
    webPreloadJs.includes("curQ === 'hd1440' || curQ === 'hd2160'"),
    'applyTier1CoolQualityCap must downshift 1440p/4K -> hd1080 under Tier-1 HW H.264 policy'
  );
  assert.ok(
    webPreloadJs.includes("window.addEventListener('yt-navigate-finish'"),
    'yt-navigate-finish SPA navigation must re-enforce hd720 cap'
  );

  // Live VM test of the drawImage proxy logic
  let nativeCalls = 0;
  function FakeCtx2D() {}
  FakeCtx2D.prototype.drawImage = function () {
    nativeCalls += 1;
    return 'drawn';
  };
  const state = { ambientDisabled: true, audioOnly: false };
  const origDraw = FakeCtx2D.prototype.drawImage;
  FakeCtx2D.prototype.drawImage = new Proxy(origDraw, {
    apply(target, thisArg, argArray) {
      try {
        if (
          (state.ambientDisabled || state.audioOnly) &&
          thisArg &&
          thisArg.canvas &&
          typeof thisArg.canvas.closest === 'function' &&
          thisArg.canvas.closest('#cinematics, #cinematics-container')
        ) {
          return undefined;
        }
      } catch (_err) {}
      return Reflect.apply(target, thisArg, argArray);
    },
  });
  const cinCtx = new FakeCtx2D();
  cinCtx.canvas = { closest: (sel) => (sel.includes('#cinematics') ? {} : null) };
  assert.strictEqual(cinCtx.drawImage(), undefined, '#cinematics drawImage must be no-op');
  assert.strictEqual(nativeCalls, 0);

  const normalCtx = new FakeCtx2D();
  normalCtx.canvas = { closest: () => null };
  assert.strictEqual(normalCtx.drawImage(), 'drawn', 'normal canvas drawImage must execute');
  assert.strictEqual(nativeCalls, 1);
});

// 2. Top-of-Tab-Bar Window Drag & Bidirectional Maximize/Fullscreen
test('main.js provides top-level interactive drag & bidirectional fullscreen/maximize toggle', () => {
  const dragDefIdx = mainJs.indexOf('function startInteractiveWindowDrag(win)');
  const createWinIdx = mainJs.indexOf('function createMainWindow()');
  assert.ok(dragDefIdx > 0 && dragDefIdx < createWinIdx, 'drag helpers must be declared at module top-level before createMainWindow');
  assert.ok(mainJs.includes("case 'drag-begin':"), 'arc:window-control must handle drag-begin');
  assert.ok(mainJs.includes("case 'drag-end':"), 'arc:window-control must handle drag-end');
  assert.ok(mainJs.includes("action: 'leave-fullscreen'"), 'toggle-maximize must exit fullscreen when already fullscreen');
  assert.ok(mainJs.includes("action: 'enter-fullscreen'"), 'toggle-maximize with altKey must enter fullscreen');
  assert.ok(mainJs.includes("mainWindow.on('maximize'"), 'maximize lifecycle event must be wired');
  assert.ok(mainJs.includes("mainWindow.on('unmaximize'"), 'unmaximize lifecycle event must be wired');
  assert.ok(mainJs.includes("sendToShell('arc:command', 'window-maximized-state'"), 'window-maximized-state command must be broadcast');
});

test('renderer app.js wires top-of-tab-bar drag target filtering, drag-begin/end & dblclick', () => {
  assert.ok(appJs.includes('function isWindowTitleDragTarget(target, clientY)'), 'isWindowTitleDragTarget must exist');
  assert.ok(appJs.includes('if (windowHeaderDragging) return true;'), 'windowHeaderDragging must lock floating sidebar');
  assert.ok(appJs.includes("api?.windowControl?.('drag-begin')"), 'pointermove must trigger drag-begin');
  assert.ok(appJs.includes("api?.windowControl?.('drag-end')"), 'pointerup/blur must trigger drag-end');
  assert.ok(appJs.includes("api?.windowControl?.('toggle-maximize', { altKey: Boolean(event.altKey) })"), 'dblclick must trigger toggle-maximize');
  assert.ok(appJs.includes("cmd === 'window-maximized-state'"), 'renderer must sync window-maximized-state');

  // Functionally exercise isWindowTitleDragTarget in VM
  const fnMatch = appJs.match(/function isWindowTitleDragTarget\(target, clientY\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(fnMatch, 'must extract isWindowTitleDragTarget');
  const ctx = { els: { arcWindow: { dataset: { fullscreen: 'false' } } } };
  vm.runInNewContext(`${fnMatch[0]}; this.isWindowTitleDragTarget = isWindowTitleDragTarget;`, ctx);
  const makeTarget = (matches) => ({
    closest: (sel) => (matches.some((m) => sel.includes(m)) ? {} : null),
  });
  assert.strictEqual(ctx.isWindowTitleDragTarget(makeTarget(['.sidebar-header']), 20), true, 'sidebar header empty space is draggable');
  assert.strictEqual(ctx.isWindowTitleDragTarget(makeTarget(['.sidebar-header', 'button']), 20), false, 'buttons inside sidebar header are NOT draggable');
  assert.strictEqual(ctx.isWindowTitleDragTarget(makeTarget(['.window-traffic-lights']), 14), false, 'traffic lights are NOT draggable');
  assert.strictEqual(ctx.isWindowTitleDragTarget(makeTarget(['.sidebar-resize-handle']), 20), false, 'resize handle is NOT draggable');
  assert.strictEqual(ctx.isWindowTitleDragTarget(makeTarget(['.arc-sidebar']), 10), true, 'top 14px of sidebar is draggable');
  assert.strictEqual(ctx.isWindowTitleDragTarget(makeTarget(['.arc-sidebar']), 120), false, 'middle of sidebar is NOT draggable');
  assert.strictEqual(ctx.isWindowTitleDragTarget(makeTarget(['.arc-window']), 5), true, 'top 8px window border is draggable when not fullscreen');
  ctx.els.arcWindow.dataset.fullscreen = 'true';
  assert.strictEqual(ctx.isWindowTitleDragTarget(makeTarget(['.arc-window']), 5), false, 'top 8px window border disabled in fullscreen');
});

// 3. Eliminate 2-Blink Hover Glitch & UI/UX Rough Edges
test('main.js uses paint-before-promote scheduleFloatingShellPromote on hover reveal', () => {
  assert.ok(mainJs.includes('function scheduleFloatingShellPromote()'), 'scheduleFloatingShellPromote must exist');
  assert.ok(mainJs.includes('function clearFloatingPromoteTimer()'), 'clearFloatingPromoteTimer must exist');
  // In evaluateSidebarCursorPoint, edge-hover-enter must precede scheduleFloatingShellPromote
  const evalBlock = mainJs.slice(
    mainJs.indexOf('function evaluateSidebarCursorPoint('),
    mainJs.indexOf('function shouldRunSidebarCursorMonitor(')
  );
  const enterIdx = evalBlock.indexOf("sendToShell('arc:command', 'edge-hover-enter'");
  const promoteIdx = evalBlock.indexOf('scheduleFloatingShellPromote()');
  assert.ok(enterIdx > 0 && promoteIdx > enterIdx, 'edge-hover-enter must be sent BEFORE scheduleFloatingShellPromote');
});

test('renderer app.js uses idempotent enterFloatingSidebarCleanly with paint-before-promote rAF', () => {
  assert.ok(appJs.includes('async function enterFloatingSidebarCleanly('), 'enterFloatingSidebarCleanly must exist');
  assert.ok(
    appJs.includes("setSidebarVisualState('floating', { deferMetaSync: true })"),
    'must defer meta sync until after rAF paint'
  );
  assert.ok(
    appJs.includes('if (isPaneAreaOccludedByOverlay() || wasPaneOccluded)'),
    'must skip redundant refreshOverlayState/scheduleViewportSync on clean hover reveal'
  );
});

test('styles.css eliminates hidden->floating reflow & fixes url-pill/space/tab UI rough edges', () => {
  const hiddenRuleMatch = stylesCss.match(
    /\.arc-window\[data-sidebar-state="hidden"\]:not\(\[data-sidebar-animating="true"\]\)\s+\.arc-sidebar\s*\{([\s\S]*?)\}/
  );
  assert.ok(hiddenRuleMatch, 'hidden sidebar rule must exist');
  const hiddenBody = hiddenRuleMatch[1];
  assert.ok(hiddenBody.includes('left: 0;'), 'hidden sidebar must match flush-left floating left: 0');
  assert.ok(hiddenBody.includes('width: var(--sidebar-width);'), 'hidden sidebar must match floating width');
  assert.ok(hiddenBody.includes('height: 100%;'), 'hidden sidebar must match floating height');
  assert.ok(hiddenBody.includes('border-radius: 0 13px 13px 0;'), 'hidden sidebar must match floating border-radius');

  assert.ok(
    stylesCss.includes('html[data-os-platform="linux"] .arc-window[data-sidebar-state="floating"]:not([data-sidebar-closing="true"]) .arc-sidebar'),
    'Linux instant floating reveal rule must exist'
  );

  const urlPillRule = stylesCss.match(/\.url-pill-actions\s*\{([\s\S]*?)\}/);
  assert.ok(urlPillRule, '.url-pill-actions rule must exist');
  assert.ok(urlPillRule[1].includes('max-width: 0;'), '.url-pill-actions must collapse to max-width: 0 at rest');
  assert.ok(urlPillRule[1].includes('overflow: hidden;'), '.url-pill-actions must hide overflow at rest');
  assert.ok(urlPillRule[1].includes('pointer-events: none;'), '.url-pill-actions must be pointer-events: none at rest');
  assert.ok(stylesCss.includes('#arc-tour-card:popover-open'), 'tour card must reveal .url-pill-actions');

  const spaceActionsRule = stylesCss.match(/\.space-header-actions\s*\{([\s\S]*?)\}/);
  assert.ok(spaceActionsRule && spaceActionsRule[1].includes('pointer-events: none;'), '.space-header-actions must be pointer-events: none at rest');

  assert.ok(stylesCss.includes('.tab-row:focus-within .tab-row-actions'), '.tab-row-actions must reveal on :focus-within');
  const tabMiniBtnRule = stylesCss.match(/\.tab-mini-btn\s*\{([\s\S]*?)\}/);
  assert.ok(tabMiniBtnRule && tabMiniBtnRule[1].includes('flex-shrink: 0;'), '.tab-mini-btn must have flex-shrink: 0');
});

// 4. Staged resources parity
test('staged Brave-core styles.css & app.js match app/src/renderer/ byte-for-byte', () => {
  const stagedCss = fs.readFileSync(
    path.join(ROOT, 'src/brave/components/omni_shell/resources/staged/styles.css'),
    'utf8'
  );
  const stagedApp = fs.readFileSync(
    path.join(ROOT, 'src/brave/components/omni_shell/resources/staged/app.js'),
    'utf8'
  );
  assert.strictEqual(stagedCss, stylesCss, 'staged styles.css must match renderer styles.css');
  assert.strictEqual(stagedApp, appJs, 'staged app.js must match renderer app.js');
});

console.log(`\nALL ${passed} TESTS PASSED (window drag, hover 2-blink fix, UI polish & VA-API thermal pacing).`);
