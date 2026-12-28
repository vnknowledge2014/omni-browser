#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const { VaultEngine } = require(path.join(ROOT, 'app/src/vault_engine.js'));

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const controllerH = read('src/brave/browser/ui/omni_shell/omni_shell_controller.h');
const controllerCc = read('src/brave/browser/ui/omni_shell/omni_shell_controller.cc');
const hostH = read('src/brave/browser/ui/omni_shell/omni_shell_host.h');
const handlerH = read('src/brave/browser/ui/webui/omni_shell/omni_shell_handler.h');
const handlerCc = read('src/brave/browser/ui/webui/omni_shell/omni_shell_handler.cc');
const tabHelperH = read('src/brave/browser/ui/webui/omni_shell/omni_tab_helper.h');
const tabHelperCc = read('src/brave/browser/ui/webui/omni_shell/omni_tab_helper.cc');
const stateStoreH = read('src/brave/browser/ui/webui/omni_shell/omni_state_store.h');
const stateStoreCc = read('src/brave/browser/ui/webui/omni_shell/omni_state_store.cc');
const bridgeJs = read('src/brave/components/omni_shell/resources/chrome_omni_bridge.js');
const preloadJs = read('app/src/preload.js');
const webPreloadJs = read('app/src/web_preload.js');
const mainJs = read('app/src/main.js');
const appJs = read('app/src/renderer/app.js');
const indexHtml = read('app/src/renderer/index.html');
const workspaceHtml = read('app/src/renderer/omni_workspace.html');
const stylesCss = read('app/src/renderer/styles.css');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

console.log('Running Split View, Input/Scroll Lock Recovery & Aster Parity Suite...\n');

test('C++ OmniShellHost & Controller eliminate top_overlay & top-edge peek input traps', () => {
  assert.match(hostH, /EnsureWebPaneInteractive\(/);
  assert.match(hostH, /OnWebContentsPaneFocused\(/);
  assert.match(handlerCc, /host->EnsureWebPaneInteractive\(/);
  assert.match(controllerH, /bool top_peek_input_focused_ = false;/);
  assert.match(controllerH, /shell_overlay_watchdog_timer_;/);
  assert.match(controllerCc, /if \(overlay_active_ \|\| top_peek_input_focused_\)/);
  assert.match(controllerCc, /!top_peek_input_focused_/);
  assert.doesNotMatch(
    controllerCc.slice(controllerCc.indexOf('void OmniShellController::CheckTopEdgeMousePosition'), controllerCc.indexOf('void OmniShellController::PushTorBootstrapPoll')),
    /IsShellWebViewFocused/
  );
  assert.match(controllerCc, /if \(split_pane_rects_\.size\(\) < 2 && split_chrome_hover_\)/);
  assert.match(controllerCc, /if \(leaving_top_overlay && !shell_modal_active && !peek_visible_\)/);
  assert.match(controllerCc, /void OmniShellController::CheckShellOverlayWatchdog\(\)/);
  assert.match(controllerCc, /res\.Set\("splitChromeHover", split_chrome_hover_\)/);
});

test('C++ tracks focused secondary split pane in GetActiveWebContents() and OmniTabHelper', () => {
  assert.match(controllerH, /std::string focused_split_tab_id_;/);
  assert.match(tabHelperH, /void OnWebContentsFocused\(/);
  assert.match(tabHelperCc, /host->OnWebContentsPaneFocused\(omni_tab_id_\)/);
  assert.match(controllerCc, /GetWebContentsForOmniTabId\(focused_split_tab_id_\)/);
  assert.match(controllerCc, /layout_spec\.FindString\("activeSplitFocusTabId"\)/);
});

test('WebUI prevents split hover leak, promotes sidebar drag-to-split, and removes 4-pane drop cap', () => {
  assert.match(appJs, /function pushSidebarHoverMeta\(extra = \{\}\)/);
  assert.match(appJs, /pushSidebarHoverMeta\(\{ splitDragging: true \}\)/);
  assert.match(appJs, /pushSidebarHoverMeta\(\{ splitDragging: false \}\)/);
  assert.match(appJs, /activeSplitFocusTabId:\s*splitTabIds\.length >= 2 \? focusedPaneTabId : null/);
  assert.match(appJs, /topPeekInputFocused:\s*Boolean\(topPeek && document\.activeElement === els\.topToolbarUrlInput\)/);
  assert.match(appJs, /splitHover:\s*Boolean\(splitTabIds\.length >= 2 && splitChromeHoverActive\)/);
  assert.match(appJs, /els\.webPanesGrid\?\.addEventListener\('mousedown'/);
  assert.doesNotMatch(appJs, /splitTabIds\.filter\(\(id\) => id !== droppedId\)\.slice\(0, 3\)/);
  assert.match(appJs, /api\.getMruSnapshots\(splitTabIds\)/);
  assert.match(stylesCss, /transition:\s*opacity 0\.1s ease-out, transform 0\.1s ease-out;/);
});

test('Aster Feature #1: Screenshot Tool supports Pick Element, Full Scrolling Page & Save PNG', () => {
  assert.match(indexHtml, /id="btn-capture-element"/);
  assert.match(indexHtml, /id="btn-capture-scrolling"/);
  assert.match(indexHtml, /id="btn-capture-save-png"/);
  assert.match(stylesCss, /\.capture-stage\[data-full-page="true"\]/);
  assert.match(hostH, /CaptureFullPageSnapshotAsync\(/);
  assert.match(hostH, /StartElementCapturePicker\(/);
  assert.match(hostH, /OnElementCapturePicked\(/);
  assert.match(tabHelperCc, /bridge:\s*'element-capture'/);
  assert.match(controllerCc, /struct FullPageCaptureSession/);
  assert.match(controllerCc, /element-capture-ready/);
  assert.match(handlerCc, /channel == "arc:start-element-capture"/);
  assert.match(handlerCc, /channel == "arc:capture-full-page"/);
  assert.match(handlerCc, /channel == "arc:save-capture-png"/);
  assert.match(handlerH, /HandleSaveCapturePng\(/);
  assert.match(bridgeJs, /startElementCapture:/);
  assert.match(bridgeJs, /captureFullPageSnapshot:/);
  assert.match(bridgeJs, /saveCapturePng:/);
  assert.match(preloadJs, /startElementCapture:/);
  assert.match(preloadJs, /captureFullPageSnapshot:/);
  assert.match(preloadJs, /saveCapturePng:/);
  assert.match(mainJs, /ipcMain\.handle\('arc:start-element-capture'/);
  assert.match(mainJs, /ipcMain\.handle\('arc:capture-full-page'/);
  assert.match(mainJs, /ipcMain\.handle\('arc:save-capture-png'/);
  assert.match(appJs, /evt\.type === 'element-capture-ready'/);
});

test('Aster Feature #2: Inertia-latched two-finger horizontal swipe in main and workspace windows', () => {
  assert.match(appJs, /const spaceSwipeState = \{ accX: 0, locked: false, lastWheelAt: 0, resetTimer: 0 \}/);
  assert.match(appJs, /translateX\(\$\{offset\.toFixed\(1\)\}px\)/);
  assert.match(workspaceHtml, /const wsSpaceSwipe = \{ accX: 0, locked: false, lastWheelAt: 0, resetTimer: 0 \}/);
  assert.match(workspaceHtml, /act\('switch-space', \{ spaceId: spaces\[nextIdx\]\.id \}\)/);
});

test('Aster Feature #3: Contact Autofill C++, IPC, Private/Tor guards, Shadow DOM & Settings UI', () => {
  assert.match(stateStoreH, /ListVaultContactsAsync\(/);
  assert.match(stateStoreH, /SaveVaultContactAsync\(/);
  assert.match(stateStoreH, /DeleteVaultContactAsync\(/);
  assert.match(stateStoreCc, /encryptedProfile/);
  assert.match(handlerCc, /channel == "arc:vault-list-contacts"/);
  assert.match(handlerCc, /channel == "arc:vault-save-contact"/);
  assert.match(handlerCc, /channel == "arc:vault-delete-contact"/);
  assert.match(handlerCc, /channel == "arc:vault-fill-contact-active-tab"/);
  assert.match(handlerCc, /Contact autofill is disabled in Private and Tor windows/);
  assert.match(tabHelperCc, /bridge:\s*'contact-autofill'/);
  assert.match(tabHelperCc, /\\\\b\(first\[_ -\]\?name/);
  assert.match(webPreloadJs, /guestPolicy\.isEphemeral \|\| guestPolicy\.isTor/);
  assert.match(webPreloadJs, /arc:guest-query-contacts/);
  assert.match(webPreloadJs, /arc:guest-fill-contact/);
  assert.match(mainJs, /ipcMain\.handle\('arc:guest-query-contacts'/);
  assert.match(mainJs, /ipcMain\.handle\('arc:guest-fill-contact'/);
  assert.match(indexHtml, /id="vault-add-contact-form"/);
  assert.match(indexHtml, /id="vault-contacts-list"/);
  assert.match(bridgeJs, /vaultListContacts:/);
  assert.match(bridgeJs, /vaultFillContactActiveTab:/);
  assert.match(preloadJs, /vaultListContacts:/);
  assert.match(preloadJs, /vaultFillContactActiveTab:/);
});

test('VaultEngine Contact CRUD encrypts PII at rest with AES-256-GCM and manages default flag', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-vault-contact-'));
  try {
    const engine = new VaultEngine({ userDataDir: tmpDir });
    const saved1 = engine.saveContact({
      label: 'Personal',
      fullName: 'Minh Nguyen',
      email: 'minh@example.com',
      phone: '+84 900 111 222',
      street: '123 Le Loi',
      city: 'Ho Chi Minh City',
      postalCode: '700000',
      country: 'Vietnam',
    });
    assert.equal(saved1.ok, true);
    assert.equal(saved1.contact.firstName, 'Minh');
    assert.equal(saved1.contact.lastName, 'Nguyen');
    assert.equal(saved1.contact.isDefault, true);

    const diskRaw = fs.readFileSync(path.join(tmpDir, 're_arc_vault.json'), 'utf8');
    assert.ok(!diskRaw.includes('minh@example.com'), 'Contact email must NOT be plaintext on disk');
    assert.ok(!diskRaw.includes('123 Le Loi'), 'Contact street must NOT be plaintext on disk');

    const saved2 = engine.saveContact({
      label: 'Work',
      fullName: 'Alex Tran',
      email: 'alex@company.test',
      isDefault: true,
    });
    assert.equal(saved2.ok, true);

    const reloaded = new VaultEngine({ userDataDir: tmpDir });
    const { ok, contacts } = reloaded.listContacts();
    assert.equal(ok, true);
    assert.equal(contacts.length, 2);
    const c1 = contacts.find((c) => c.id === saved1.contact.id);
    const c2 = contacts.find((c) => c.id === saved2.contact.id);
    assert.equal(c1.email, 'minh@example.com');
    assert.equal(c1.isDefault, false);
    assert.equal(c2.isDefault, true);
    assert.equal(reloaded.getSummary().counts.contacts, 2);

    assert.equal(reloaded.deleteContact(saved1.contact.id).ok, true);
    assert.equal(reloaded.listContacts().contacts.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Symmetrical Split Presets (bottom-stage & stack-master) compute exact pane geometry', () => {
  const SplitEngine = require(path.join(ROOT, 'app/src/split_layout_engine.js'));
  assert.ok(SplitEngine.LAYOUT_PRESETS.includes('bottom-stage'));
  assert.ok(SplitEngine.LAYOUT_PRESETS.includes('stack-master'));

  const bsTree = SplitEngine.buildLayoutTree(['a', 'b', 'c'], 'bottom-stage');
  assert.equal(SplitEngine.inferGridType(bsTree), 'bottom-stage');
  const bsRects = SplitEngine.computeLayoutRects(bsTree, { x: 0, y: 0, width: 1200, height: 800 }, 6);
  const bMap = new Map(bsRects.panes.map((p) => [p.tabId, p]));
  assert.equal(bsRects.panes.length, 3);
  assert.ok(bMap.get('a').y === bMap.get('b').y, 'a and b must sit side-by-side on top row');
  assert.ok(bMap.get('c').y > bMap.get('a').y, 'c must sit below top row');
  assert.ok(bMap.get('c').width > bMap.get('a').width + bMap.get('b').width, 'c must span full width at bottom');

  const smTree = SplitEngine.buildLayoutTree(['a', 'b', 'c'], 'stack-master');
  assert.equal(SplitEngine.inferGridType(smTree), 'stack-master');
  const smRects = SplitEngine.computeLayoutRects(smTree, { x: 0, y: 0, width: 1200, height: 800 }, 6);
  const sMap = new Map(smRects.panes.map((p) => [p.tabId, p]));
  assert.equal(smRects.panes.length, 3);
  assert.ok(sMap.get('a').x === sMap.get('b').x, 'a and b must stack vertically on left');
  assert.ok(sMap.get('c').x > sMap.get('a').x, 'c must sit on the right master column');
  assert.ok(sMap.get('c').height > sMap.get('a').height + sMap.get('b').height, 'c must span full height');

  assert.match(indexHtml, /data-split-preset="bottom-stage"/);
  assert.match(indexHtml, /data-split-preset="stack-master"/);
  assert.match(indexHtml, /id="btn-split-bar-dock"/);
  assert.match(stylesCss, /\.arc-web-stage\[data-split-bar-pinned="true"\]/);
  assert.match(stylesCss, /\.split-pane-bar\.split-bar-pinned/);
});

test('C++ Split Dock expands full bottom edge reveal, widens sticky zone to 380, and honors split_bar_pinned_', () => {
  assert.match(controllerH, /bool split_bar_pinned_ = false;/);
  assert.match(controllerCc, /if \(!split_bar_pinned_ && !union_rect\.IsEmpty\(\)\)/);
  assert.match(controllerCc, /const int half_w = std::min\(union_rect\.width\(\) \/ 2, 380\);/);
  assert.match(controllerCc, /pt\.x\(\) >= union_rect\.x\(\) \+ 12 &&\s*pt\.x\(\) <= union_rect\.right\(\) - 12/);
  assert.match(controllerCc, /layout_spec\.FindBool\("splitBarPinned"\)/);
  const clearFn = controllerCc.slice(
    controllerCc.indexOf('void OmniShellController::ClearSplitChromeHover'),
    controllerCc.indexOf('void OmniShellController::StartOrStopShellOverlayWatchdog')
  );
  assert.doesNotMatch(clearFn, /split_bar_pinned_ = false;/);
  const ensureFn = controllerCc.slice(
    controllerCc.indexOf('base::DictValue OmniShellController::EnsureWebPaneInteractive'),
    controllerCc.indexOf('void OmniShellController::NotifySidebarHoverState')
  );
  assert.doesNotMatch(ensureFn, /split_bar_pinned_ = false;/);
});

test('Tidy Group -> Un-tidy / Ungroup restores exact pre-tidy tab order (including newly opened tabs)', () => {
  const vm = require('node:vm');
  const start = appJs.indexOf('function snapshotPreTidyOrderIfNeeded(');
  const end = appJs.indexOf('function createTodayGroupFromTabs(');
  assert.ok(start > 0 && end > start, 'Missing pre-tidy order helpers in app.js');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(appJs.slice(start, end), ctx);

  // Full tidy + new tab opened after tidy + full un-tidy
  const sp = {
    today: [
      { id: 't1', title: 'Alpha' },
      { id: 't2', title: 'Beta' },
      { id: 't3', title: 'Gamma' },
      { id: 't4', title: 'Delta' },
    ],
  };
  ctx.snapshotPreTidyOrderIfNeeded(sp);
  // Simulate tidy grouping reordering
  sp.today[0].tidyGroup = 'Docs';
  sp.today[1].tidyGroup = 'Code';
  sp.today[2].tidyGroup = 'Docs';
  sp.today[3].tidyGroup = 'Code';
  sp.today = [sp.today[1], sp.today[3], sp.today[0], sp.today[2]];
  // Incremental tidy must NOT overwrite original snapshot
  ctx.snapshotPreTidyOrderIfNeeded(sp);
  // New tab opened after tidy (unshifted to top)
  sp.today.unshift({ id: 't_new', title: 'Newest' });
  // Ungroup all
  for (const t of sp.today) delete t.tidyGroup;
  assert.equal(ctx.restorePreTidyTodayOrder(sp), true);
  assert.deepEqual(sp.today.map((t) => t.id), ['t_new', 't1', 't2', 't3', 't4']);
  assert.equal(sp.preTidyTodayOrder, undefined);

  // Partial ungroup keeps remaining group intact while restoring relative order of ungrouped tabs
  const sp2 = {
    today: [
      { id: 'a' },
      { id: 'b' },
      { id: 'c' },
      { id: 'd' },
    ],
  };
  ctx.snapshotPreTidyOrderIfNeeded(sp2);
  sp2.today = [
    { id: 'c', tidyGroup: 'G1' },
    { id: 'a', tidyGroup: 'G1' },
    { id: 'd', tidyGroup: 'G2' },
    { id: 'b', tidyGroup: 'G2' },
  ];
  // Ungroup G1 only
  sp2.today[0] = { id: 'c' };
  sp2.today[1] = { id: 'a' };
  ctx.restorePreTidyTodayOrder(sp2);
  assert.deepEqual(sp2.today.map((t) => t.id), ['a', 'c', 'd', 'b']);
  assert.ok(Array.isArray(sp2.preTidyTodayOrder), 'preTidyTodayOrder must stay until last group ungroups');
  // Now ungroup G2
  sp2.today[2] = { id: 'd' };
  sp2.today[3] = { id: 'b' };
  ctx.restorePreTidyTodayOrder(sp2);
  assert.deepEqual(sp2.today.map((t) => t.id), ['a', 'b', 'c', 'd']);
  assert.equal(sp2.preTidyTodayOrder, undefined);

  assert.match(appJs, /snapshotPreTidyOrderIfNeeded\(sp\);/);
  assert.match(appJs, /restoredPreTidy = restorePreTidyTodayOrder\(sp\);/);
});

console.log(`\nSUMMARY: ${passed} passed, 0 failed.`);
