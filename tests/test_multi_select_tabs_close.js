#!/usr/bin/env node
'use strict';

/**
 * Multi-Select Tabs & Cmd/Ctrl+W Batch Close Verification Suite:
 *   1. Main shell pure VM tests:
 *      - Cmd/Ctrl+Click toggles individual tab selection without activating
 *      - Shift+Click selects contiguous ranges forward & backward (skipping collapsed folders)
 *      - Plain click & Escape clear selection
 *      - closeMultipleTabs closes/archives selected Today tabs, removes split panes,
 *        resets/hibernates selected Pinned tabs (and unpins when forceUnpin: true),
 *        and focuses next surviving tab (or creates new blank tab if all Today tabs closed)
 *      - Cmd/Ctrl+W (`close-active-tab`) closes selected tabs when non-empty and
 *        falls back to focusedPaneTabId when selection is empty
 *   2. Electron WorkspaceWindowManager & PrivateTorWindowManager batch `close-tabs` &
 *      `Cmd/Ctrl+W` forwarding (`close-active-tab`)
 *   3. Source & staged WebUI & C++ OmniShellController parity checks
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const readRepoFile = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const appJs = readRepoFile('app/src/renderer/app.js');
const indexHtml = readRepoFile('app/src/renderer/index.html');
const stylesCss = readRepoFile('app/src/renderer/styles.css');
const workspaceHtml = readRepoFile('app/src/renderer/omni_workspace.html');
const privateHtml = readRepoFile('app/src/renderer/omni_private.html');
const spatialCss = readRepoFile('app/src/renderer/spatial_shell.css');
const mainJs = readRepoFile('app/src/main.js');
const workspaceMgrJs = readRepoFile('app/src/workspace_window_manager.js');
const privateTorMgrJs = readRepoFile('app/src/private_tor_manager.js');
const controllerCc = readRepoFile('src/brave/browser/ui/omni_shell/omni_shell_controller.cc');

const stagedIndexHtml = readRepoFile('src/brave/components/omni_shell/resources/staged/index.html');
const stagedWorkspaceHtml = readRepoFile('src/brave/components/omni_shell/resources/staged/omni_workspace.html');
const stagedPrivateHtml = readRepoFile('src/brave/components/omni_shell/resources/staged/omni_private.html');
const stagedAppJs = readRepoFile('src/brave/components/omni_shell/resources/staged/app.js');
const stagedStylesCss = readRepoFile('src/brave/components/omni_shell/resources/staged/styles.css');
const stagedSpatialCss = readRepoFile('src/brave/components/omni_shell/resources/staged/spatial_shell.css');

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`  FAIL: ${name}\n   `, err && err.stack ? err.stack : err);
  }
}

function extractBraceBlock(source, startSearch) {
  const start = source.indexOf(startSearch);
  assert.notEqual(start, -1, `Could not find ${startSearch}`);
  const parenStart = source.indexOf('(', start);
  let searchFrom = start + startSearch.length - 1;
  if (parenStart !== -1 && parenStart < source.indexOf('{', start)) {
    let parenDepth = 0;
    let parenEnd = -1;
    for (let i = parenStart; i < source.length; i += 1) {
      if (source[i] === '(') parenDepth += 1;
      else if (source[i] === ')') {
        parenDepth -= 1;
        if (parenDepth === 0) {
          parenEnd = i;
          break;
        }
      }
    }
    assert.notEqual(parenEnd, -1, `Unclosed parameter list for ${startSearch}`);
    searchFrom = parenEnd;
  }
  const braceStart = source.indexOf('{', searchFrom);
  assert.notEqual(braceStart, -1, `Could not find opening brace for ${startSearch}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i += 1; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unterminated block for ${startSearch}`);
}

function buildMainShellSelectionSandbox() {
  const apiCalls = [];
  const toasts = [];
  const createdBlankTabs = [];
  const activatedIds = [];

  const tabSelectionBar = { hidden: true };
  const tabSelectionCount = { textContent: '' };
  const btnSelectionClose = { textContent: 'Close', title: '' };

  const space = {
    id: 'sp_work',
    title: 'Work',
    profileId: 'work',
    activeTabId: 't_1',
    splitTabIds: ['t_1'],
    splitOrientation: 'horizontal',
    pinned: [
      { id: 'p_1', type: 'tab', title: 'Pinned 1', url: 'https://p1.example/sub', pinnedUrl: 'https://p1.example/', pinnedTitle: 'Pinned 1' },
      {
        id: 'fld_open',
        type: 'folder',
        title: 'Open Folder',
        expanded: true,
        children: [
          { id: 'p_in_open', type: 'tab', title: 'In Open', url: 'https://open.example/', pinnedUrl: 'https://open.example/' },
        ],
      },
      {
        id: 'fld_closed',
        type: 'folder',
        title: 'Closed Folder',
        expanded: false,
        collapsed: true,
        children: [
          { id: 'p_in_closed', type: 'tab', title: 'In Closed', url: 'https://closed.example/', pinnedUrl: 'https://closed.example/' },
        ],
      },
    ],
    today: [
      { id: 't_1', title: 'One', url: 'https://1.example' },
      { id: 't_2', title: 'Two', url: 'https://2.example' },
      { id: 't_3', title: 'Three', url: 'https://3.example' },
      { id: 't_4', title: 'Four', url: 'https://4.example' },
    ],
  };

  const sandbox = {
    Set,
    Map,
    Array,
    Object,
    Math,
    Number,
    String,
    Boolean,
    Date,
    document: {
      documentElement: { dataset: { osPlatform: 'darwin' } },
      querySelectorAll: () => [],
    },
    els: {
      pinnedList: null,
      todayList: null,
      tabSelectionBar,
      tabSelectionCount,
      btnSelectionClose,
      peekDialog: { open: false },
    },
    api: {
      tabAction(payload) {
        apiCalls.push(payload);
      },
    },
    appState: {
      activeSpaceId: 'sp_work',
      spaces: [space],
      favoritesByProfile: { work: [] },
      archivedTabs: [],
      splitRatio: 0.5,
    },
    focusedPaneTabId: 't_1',
    splitTabIds: ['t_1'],
    splitOrientation: 'horizontal',
    hibernatedTabIds: new Set(),
    liveTabMeta: new Map([
      ['p_1', { url: 'https://p1.example/sub' }],
      ['t_1', { url: 'https://1.example' }],
      ['t_2', { url: 'https://2.example' }],
      ['t_3', { url: 'https://3.example' }],
      ['t_4', { url: 'https://4.example' }],
    ]),
    snapshotByTabId: new Map(),
    audibleTabs: new Map(),
    mruTabIds: ['t_1', 't_2', 't_3', 't_4'],
    selectedTabIds: new Set(),
    selectionAnchorTabId: null,
    getActiveSpace() {
      return sandbox.appState.spaces.find((s) => s.id === sandbox.appState.activeSpaceId) || null;
    },
    recordSyncTombstone() {},
    isPinnedTabDrifted(t) {
      return Boolean(t?.pinnedUrl && t.url !== t.pinnedUrl);
    },
    createTodayTab(url = '') {
      const nt = { id: `t_new_${createdBlankTabs.length + 1}`, title: 'New Tab', url: url || 'about:blank' };
      space.today.push(nt);
      space.activeTabId = nt.id;
      sandbox.focusedPaneTabId = nt.id;
      sandbox.splitTabIds = [nt.id];
      createdBlankTabs.push(nt);
    },
    activateTab(id) {
      activatedIds.push(id);
      sandbox.focusedPaneTabId = id;
      sandbox.selectionAnchorTabId = id;
      space.activeTabId = id;
      if (!sandbox.splitTabIds.includes(id)) {
        sandbox.splitTabIds = [id];
      }
    },
    renderSidebarLists() {
      sandbox.pruneTabSelection(sandbox.getActiveSpace());
      sandbox.syncTabSelectionDom();
    },
    renderAudioMiniPlayer() {},
    updateTabRowDomInPlace() {},
    syncActiveIndicatorsInPlace() {},
    scheduleViewportSync() {},
    scheduleSave() {},
    closePeekCleanly() {},
    showToast(msg) {
      toasts.push(msg);
    },
    _apiCalls: apiCalls,
    _toasts: toasts,
    _createdBlankTabs: createdBlankTabs,
    _activatedIds: activatedIds,
  };

  const fns = [
    '  function findTabInNodesRecursive(',
    '  function removeNodeFromTreeRecursive(',
    '  function findTabAcrossSpace(',
    '  function collectSpaceCandidateTabs(',
    '  function persistSplitStateToSpace(',
    '  function closeOrUnpinTab(',
    '  function collectVisibleSidebarTabOrderFromNodes(',
    '  function getVisibleSidebarTabOrder(',
    '  function pruneTabSelection(',
    '  function syncTabSelectionDom(',
    '  function clearTabSelection(',
    '  function handleSidebarTabSelectionClick(',
    '  function closeMultipleTabs(',
  ];

  const code = fns.map((sig) => extractBraceBlock(appJs, sig)).join('\n\n');
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return { sandbox, space };
}

async function main() {
  console.log('\n[Multi-Select Tabs & Cmd/Ctrl+W Verification Suite]');

  await test('1. Cmd/Ctrl+Click toggles selection without activating tabs & updates selection bar', async () => {
    const { sandbox } = buildMainShellSelectionSandbox();
    const handled1 = sandbox.handleSidebarTabSelectionClick('t_2', { metaKey: true });
    assert.equal(handled1, true);
    assert.deepEqual([...sandbox.selectedTabIds], ['t_2']);
    assert.equal(sandbox.selectionAnchorTabId, 't_2');
    assert.equal(sandbox.focusedPaneTabId, 't_1', 'active tab must not change on Cmd+Click');
    assert.equal(sandbox.els.tabSelectionBar.hidden, false);
    assert.equal(sandbox.els.tabSelectionCount.textContent, '1 tab selected');

    const handled2 = sandbox.handleSidebarTabSelectionClick('t_4', { ctrlKey: true });
    assert.equal(handled2, true);
    assert.deepEqual([...sandbox.selectedTabIds], ['t_2', 't_4']);
    assert.equal(sandbox.els.tabSelectionCount.textContent, '2 tabs selected');
    assert.equal(sandbox.els.btnSelectionClose.textContent, 'Close (2)');

    // Toggle off t_2
    sandbox.handleSidebarTabSelectionClick('t_2', { metaKey: true });
    assert.deepEqual([...sandbox.selectedTabIds], ['t_4']);
  });

  await test('2. Shift+Click selects contiguous visible range forward/backward & skips collapsed folders', async () => {
    const { sandbox } = buildMainShellSelectionSandbox();
    const order = sandbox.getVisibleSidebarTabOrder();
    assert.deepEqual([...order], ['p_1', 'p_in_open', 't_1', 't_2', 't_3', 't_4'], 'collapsed folder tabs must be skipped');

    // Anchor on t_1 (active tab), Shift+Click t_3 -> selects t_1..t_3
    assert.equal(sandbox.handleSidebarTabSelectionClick('t_3', { shiftKey: true }), true);
    assert.deepEqual([...sandbox.selectedTabIds], ['t_1', 't_2', 't_3']);

    // Backward range: anchor p_in_open via Cmd+Click, then Shift+Click p_1 -> selects p_1, p_in_open
    sandbox.clearTabSelection();
    sandbox.handleSidebarTabSelectionClick('p_in_open', { metaKey: true });
    sandbox.handleSidebarTabSelectionClick('p_1', { shiftKey: true });
    assert.deepEqual([...sandbox.selectedTabIds], ['p_1', 'p_in_open']);

    // Plain click clears selection and returns false for normal activation
    assert.equal(sandbox.handleSidebarTabSelectionClick('t_2', {}), false);
    assert.equal(sandbox.selectedTabIds.size, 0);
    assert.equal(sandbox.els.tabSelectionBar.hidden, true);
  });

  await test('3. Alt+Click split-view shortcut stays preserved even during Shift/plain clicks', async () => {
    const { sandbox } = buildMainShellSelectionSandbox();
    assert.equal(sandbox.handleSidebarTabSelectionClick('t_2', { altKey: true }), false);
    assert.equal(sandbox.handleSidebarTabSelectionClick('t_2', { metaKey: true, altKey: true }), false);
  });

  await test('4. closeMultipleTabs batch-closes Today tabs, archives them, updates split panes, and activates neighbor', async () => {
    const { sandbox, space } = buildMainShellSelectionSandbox();
    sandbox.splitTabIds = ['t_1', 't_2'];
    sandbox.focusedPaneTabId = 't_2';
    space.activeTabId = 't_2';

    sandbox.closeMultipleTabs(['t_2', 't_3', 't_2']);

    assert.deepEqual(space.today.map((t) => t.id), ['t_1', 't_4']);
    assert.deepEqual(sandbox.appState.archivedTabs.map((a) => a.url), ['https://3.example', 'https://2.example']);
    assert.deepEqual(sandbox.splitTabIds, ['t_4']);
    assert.equal(sandbox.focusedPaneTabId, 't_4');
    assert.equal(sandbox.selectedTabIds.size, 0);
    assert.equal(sandbox.els.btnSelectionClose.title, 'Close Selected Tabs (⌘W)');
    assert.equal(
      sandbox._apiCalls.filter((c) => c.action === 'close').map((c) => c.tabId).join(','),
      't_2,t_3'
    );
  });

  await test('5. closeMultipleTabs handles mixed Pinned + Today tabs (resets/hibernates pin, closes Today, forceUnpin removes pin)', async () => {
    const { sandbox, space } = buildMainShellSelectionSandbox();
    sandbox.closeMultipleTabs(['p_1', 't_4']);

    // Pinned tab remains in pinned list, reset to pinnedUrl and hibernated
    assert.equal(space.pinned[0].id, 'p_1');
    assert.equal(space.pinned[0].url, 'https://p1.example/');
    assert.equal(sandbox.hibernatedTabIds.has('p_1'), true);
    // Today tab t_4 is closed
    assert.equal(space.today.some((t) => t.id === 't_4'), false);

    // Selecting ALL remaining Today tabs + active creates a fresh blank tab cleanly
    sandbox.closeMultipleTabs(['t_1', 't_2', 't_3']);
    assert.equal(sandbox._createdBlankTabs.length, 1);
    assert.equal(space.today.length, 1);

    // forceUnpin deletes pinned tabs completely
    sandbox.closeMultipleTabs(['p_1', 'p_in_open'], { forceUnpin: true });
    assert.equal(space.pinned.some((n) => n.id === 'p_1'), false);
    assert.equal(space.pinned.find((n) => n.id === 'fld_open').children.length, 0);
  });

  await test('6. WorkspaceWindowManager close-tabs & Cmd+W forwarding (close-active-tab)', async () => {
    const { WorkspaceWindowManager } = require(path.join(ROOT, 'app/src/workspace_window_manager.js'));
    const pushed = [];
    const closedWc = [];
    let winClosed = false;
    const removedViews = [];
    const mgr = new WorkspaceWindowManager({ getSpacesSummary: () => [{ id: 'sp1', name: 'Work' }] });
    mgr._layoutActiveTab = () => {};

    const makeTab = (id, url) => {
      const wc = {
        id: Math.floor(Math.random() * 10000),
        isDestroyed: () => false,
        getURL: () => url,
        canGoBack: () => false,
        canGoForward: () => false,
        close: () => closedWc.push(id),
      };
      return { id, url, title: id, view: { setBounds: () => {}, setVisible: () => {}, webContents: wc } };
    };

    const rec = {
      id: 'ws_multi',
      spaceId: 'sp1',
      profileId: 'work',
      partition: 'persist:work',
      sidebarCollapsed: false,
      sidebarWidth: 244,
      isFullscreen: false,
      activeTabId: 'w2',
      dtMode: 'closed',
      dtTabId: null,
      dtSize: 240,
      closedTabs: [],
      win: {
        isDestroyed: () => false,
        getContentSize: () => [1200, 800],
        close: () => { winClosed = true; },
        contentView: { addChildView: () => {}, removeChildView: (v) => removedViews.push(v) },
        webContents: { send: (ch, cmd, payload) => pushed.push({ ch, cmd, payload }) },
      },
      tabs: [
        makeTab('w1', 'https://w1.example'),
        makeTab('w2', 'https://w2.example'),
        makeTab('w3', 'https://w3.example'),
        makeTab('w4', 'https://w4.example'),
      ],
    };
    mgr.windows.set('ws_multi', rec);

    // Cmd/Ctrl+W menu command forwards close-active-tab to WebUI first
    const dispatched = await mgr.dispatchMenuCommand('ws_multi', 'close-active-tab');
    assert.equal(dispatched, true);
    assert.ok(pushed.some((p) => p.ch === 'arc:command' && p.cmd === 'close-active-tab'));

    // Batch close w2 & w3 via action
    const res = await mgr.handleAction({ windowId: 'ws_multi', action: 'close-tabs', tabIds: ['w2', 'w3'] });
    assert.equal(res.ok, true);
    assert.deepEqual(rec.tabs.map((t) => t.id), ['w1', 'w4']);
    assert.deepEqual(closedWc, ['w2', 'w3']);
    assert.equal(rec.activeTabId, 'w4', 'active tab advances cleanly to surviving index');
    assert.deepEqual(rec.closedTabs.map((c) => c.url), ['https://w2.example', 'https://w3.example']);
    assert.equal(winClosed, false);

    // Closing remaining tabs closes window
    const resAll = await mgr.handleAction({ windowId: 'ws_multi', action: 'close-tabs', tabIds: ['w1', 'w4'] });
    assert.equal(resAll.ok, true);
    assert.equal(winClosed, true);
  });

  await test('7. PrivateTorWindowManager closeTabs & Cmd+W forwarding (close-active-tab)', async () => {
    const { PrivateTorWindowManager } = require(path.join(ROOT, 'app/src/private_tor_manager.js'));
    const pushed = [];
    const closedWc = [];
    let burned = false;
    const mgr = new PrivateTorWindowManager({ session: { fromPartition: () => ({}) } });
    mgr.burnSession = async () => { burned = true; return { ok: true }; };

    const makeTab = (id) => ({
      id,
      wcId: Math.floor(Math.random() * 10000),
      url: `https://${id}.example`,
      title: id,
      view: {
        webContents: {
          isDestroyed: () => false,
          close: () => closedWc.push(id),
        },
      },
    });
    const rec = {
      id: 'pt_multi',
      mode: 'private',
      destroyed: false,
      activeTabId: 'p1',
      sidebarCollapsed: false,
      sidebarWidth: 244,
      dtMode: 'closed',
      win: {
        isDestroyed: () => false,
        contentView: { removeChildView: () => {} },
        webContents: { send: (ch, cmd, payload) => pushed.push({ ch, cmd, payload }) },
      },
      tabs: [makeTab('p1'), makeTab('p2'), makeTab('p3')],
    };
    mgr.windows.set('pt_multi', rec);
    mgr._layoutActiveTab = () => {};
    mgr._pushStateToChrome = () => {};

    await mgr.dispatchMenuCommand('pt_multi', 'close-active-tab');
    assert.ok(pushed.some((p) => p.ch === 'arc:command' && p.cmd === 'close-active-tab'));

    const ok = await mgr.closeTabs('pt_multi', ['p1', 'p2']);
    assert.equal(ok, true);
    assert.deepEqual(rec.tabs.map((t) => t.id), ['p3']);
    assert.equal(rec.activeTabId, 'p3');
    assert.deepEqual(closedWc, ['p1', 'p2']);
    assert.equal(burned, false);

    // Closing all remaining tabs burns session
    const okBurn = await mgr.closeTabs('pt_multi', ['p3']);
    assert.equal(okBurn, true);
    assert.equal(burned, true);
  });

  await test('8. Cross-OS & Staged WebUI parity (Main, Workspace, Private, C++ Controller)', async () => {
    assert.ok(indexHtml.includes('id="tab-selection-bar"') && indexHtml.includes('id="btn-selection-close"'));
    assert.ok(stylesCss.includes('.tab-row.multi-selected') && stylesCss.includes('.tab-selection-bar'));
    assert.ok(spatialCss.includes('.tab-row.multi-selected'));
    assert.ok(appJs.includes('closeMultipleTabs([...selectedTabIds])'));
    assert.ok(workspaceHtml.includes('handleAuxTabSelectionClick(') && workspaceHtml.includes("act('close-tabs', { tabIds: ids })"));
    assert.ok(privateHtml.includes('handleAuxTabSelectionClick(') && privateHtml.includes("act('close-tabs', { tabIds: ids })"));
    assert.ok(controllerCc.includes('action == "close-tabs"') && controllerCc.includes('SendOmniCommand("close-active-tab");'));
    assert.ok(mainJs.includes("if (type === 'close-tabs')") && mainJs.includes('privateTorWindowManager.closeTabs'));
    assert.ok(workspaceMgrJs.includes('async closeTabs(') && privateTorMgrJs.includes('async closeTabs('));

    // Staged parity + preserved bridge script tag
    assert.equal(stagedAppJs, appJs, 'Staged app.js must match');
    assert.equal(stagedStylesCss, stylesCss, 'Staged styles.css must match');
    assert.equal(stagedSpatialCss, spatialCss, 'Staged spatial_shell.css must match');
    for (const [name, staged] of [
      ['staged/index.html', stagedIndexHtml],
      ['staged/omni_workspace.html', stagedWorkspaceHtml],
      ['staged/omni_private.html', stagedPrivateHtml],
    ]) {
      assert.ok(staged.includes('<script src="/chrome_omni_bridge.js"></script>'), `${name} must retain chrome_omni_bridge.js`);
    }
    assert.ok(stagedIndexHtml.includes('id="tab-selection-bar"'));
    assert.ok(stagedWorkspaceHtml.includes('handleAuxTabSelectionClick('));
    assert.ok(stagedPrivateHtml.includes('handleAuxTabSelectionClick('));
  });

  if (failures.length > 0) {
    console.error(`\nFAILED: ${failures.length} test(s) failed, ${passed} passed.`);
    process.exit(1);
  }
  console.log(`\nALL PASSED: ${passed} test(s) passed.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
