#!/usr/bin/env node
'use strict';

/**
 * Comprehensive Split View Lifecycle, Pin/Unpin, Unsplit, Hover-Overlay & Space-Switching E2E Tests.
 *
 * Extracts the real implementation functions from `app/src/renderer/app.js` alongside the real
 * `SplitLayoutEngine` (`app/src/split_layout_engine.js`) into a clean Node VM context, plus
 * validates HTML/CSS/C++/Electron hit-testing & non-collision invariants.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const SplitEngine = require(path.join(ROOT, 'app/src/split_layout_engine'));

function extractBraceBlock(source, signature) {
  const start = source.indexOf(signature);
  if (start === -1) {
    throw new Error(`Signature not found in app.js: ${signature}`);
  }
  const paramOpen = source.indexOf('(', start);
  let paramDepth = 0;
  let paramEnd = paramOpen;
  if (paramOpen !== -1) {
    for (let i = paramOpen; i < source.length; i += 1) {
      if (source[i] === '(') paramDepth += 1;
      else if (source[i] === ')') {
        paramDepth -= 1;
        if (paramDepth === 0) {
          paramEnd = i + 1;
          break;
        }
      }
    }
  }
  const openBrace = source.indexOf('{', paramEnd);
  if (openBrace === -1) {
    throw new Error(`Opening brace not found for: ${signature}`);
  }
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;

  for (let i = openBrace; i < source.length; i += 1) {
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
    if (escaped) {
      escaped = false;
      continue;
    }
    if ((inSingle || inDouble || inTemplate) && ch === '\\') {
      escaped = true;
      continue;
    }
    if (inSingle) {
      if (ch === '\'') inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '`') inTemplate = false;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === '\'') {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      continue;
    }

    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  throw new Error(`Unbalanced braces for: ${signature}`);
}

function makeFakeElement(tagName = 'div', id = '') {
  const classes = new Set();
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: tagName.toUpperCase(),
    id,
    hidden: false,
    disabled: false,
    open: false,
    textContent: '',
    innerHTML: '',
    dataset: {},
    style: {
      setProperty(k, v) {
        this[k] = v;
      },
      removeProperty(k) {
        delete this[k];
      },
    },
    children,
    _gutterMeta: null,
    classList: {
      add(...names) {
        names.forEach((n) => classes.add(n));
      },
      remove(...names) {
        names.forEach((n) => classes.delete(n));
      },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
        return classes.has(name);
      },
      contains(name) {
        return classes.has(name);
      },
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(type, ev = {}) {
      for (const fn of listeners.get(type) || []) {
        fn(ev);
      }
    },
    append(...nodes) {
      children.push(...nodes);
    },
    appendChild(node) {
      children.push(node);
      return node;
    },
    replaceChildren(...nodes) {
      children.length = 0;
      children.push(...nodes);
    },
    querySelectorAll() {
      return [];
    },
    querySelector() {
      return null;
    },
    matches() {
      return false;
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 1200, height: 800 };
    },
  };
  return el;
}

function buildSplitLifecycleHarness() {
  const appJs = fs.readFileSync(path.join(ROOT, 'app/src/renderer/app.js'), 'utf8');

  const apiCalls = [];
  const toasts = [];
  const overlayCalls = [];
  const hoverCalls = [];
  let viewportSyncCount = 0;
  let sidebarRenderCount = 0;

  const spaceA = {
    id: 'sp_a',
    title: 'Work',
    profileId: 'work',
    theme: {},
    pinned: [
      {
        id: 'pin_1',
        type: 'tab',
        title: 'Pinned One',
        pinnedTitle: 'Pinned One',
        url: 'https://pinned1.example/sub',
        pinnedUrl: 'https://pinned1.example/',
      },
    ],
    today: [
      { id: 't_1', title: 'One', url: 'https://1.example' },
      { id: 't_2', title: 'Two', url: 'https://2.example' },
      { id: 't_3', title: 'Three', url: 'https://3.example' },
      { id: 't_4', title: 'Four', url: 'https://4.example' },
    ],
    activeTabId: 't_1',
    splitRatio: 0.5,
  };

  const spaceB = {
    id: 'sp_b',
    title: 'Personal',
    profileId: 'personal',
    theme: {},
    pinned: [],
    today: [
      { id: 'b_1', title: 'Personal One', url: 'https://b1.example' },
      { id: 'b_2', title: 'Personal Two', url: 'https://b2.example' },
    ],
    activeTabId: 'b_1',
    splitRatio: 0.5,
  };

  const splitGutterHandle = makeFakeElement('div', 'split-gutter-handle');
  const splitGuttersLayer = makeFakeElement('div', 'split-gutters-layer');
  splitGuttersLayer.querySelectorAll = () => [...splitGuttersLayer.children];
  const splitPaneBar = makeFakeElement('div', 'split-pane-bar');
  const splitPaneSummary = makeFakeElement('span', 'split-pane-summary');
  const btnSplitLayoutCols = makeFakeElement('button', 'btn-split-layout-cols');
  const btnSplitLayoutRows = makeFakeElement('button', 'btn-split-layout-rows');
  const btnSplitLayoutGrid = makeFakeElement('button', 'btn-split-layout-grid');
  const btnSplitPin = makeFakeElement('button', 'btn-split-pin');
  const splitPinLabel = makeFakeElement('span', 'split-pin-label');
  const btnSplitResetRatio = makeFakeElement('button', 'btn-split-reset-ratio');
  const btnSplitAdd = makeFakeElement('button', 'btn-split-add');
  const btnSplitRearrange = makeFakeElement('button', 'btn-split-rearrange');

  const studioSurface = makeFakeElement('div', 'studio-surface');
  studioSurface.hidden = true;
  const splitDropZones = makeFakeElement('div', 'split-drop-zones');
  splitDropZones.hidden = true;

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
    setTimeout,
    clearTimeout,
    SplitEngine,
    IS_LITTLE_ARC: false,
    IS_TEST_MODE: true,
    splitChromeHoverActive: false,
    rearrangeSplitMode: false,
    rearrangeDraggingTabId: null,
    rearrangeHoverTarget: null,
    hoveredSplitPaneTabId: null,
    hoveredSplitGutterId: null,
    splitStatusTimer: 0,
    activeGutterDragState: null,
    resizing: false,
    resizingDia: false,
    resizingDevTools: false,
    topEdgePeekOpen: false,
    topEdgeLeaveTimer: 0,
    overlaySyncSeq: 0,
    wasModalOccluded: false,
    wasPaneOccluded: false,
    wasOverlayLockingFloatingSidebar: false,
    lastShellPointerX: 999,
    hasShellPointer: false,
    floatingHideTimer: 0,
    spaceTransitionSeq: 0,
    unlockedSpacesCache: new Set(),
    document: {
      hidden: true,
      activeElement: null,
      documentElement: { dataset: { osPlatform: 'darwin' } },
      createElement(tag) {
        return makeFakeElement(tag);
      },
      getElementById() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
    },
    els: {
      arcWindow: makeFakeElement('div', 'arc-window'),
      sidebar: makeFakeElement('aside', 'arc-sidebar'),
      sidebarScrollArea: makeFakeElement('div', 'sidebar-scroll-area'),
      studioSurface,
      splitDropZones,
      splitGutterHandle,
      splitGuttersLayer,
      splitPaneBar,
      splitPaneSummary,
      btnSplitLayoutCols,
      btnSplitLayoutRows,
      btnSplitLayoutGrid,
      btnSplitPin,
      splitPinLabel,
      btnSplitResetRatio,
      btnSplitAdd,
      btnSplitRearrange,
      zenSplitDropzonePreview: makeFakeElement('div', 'zen-split-dropzone-preview'),
      webPanesGrid: makeFakeElement('div', 'web-panes-grid'),
      splitLiveStatus: makeFakeElement('div', 'split-live-status'),
      omniZoomBadge: null,
      omniSwipeHud: null,
      peekDialog: { open: false },
      cmdDialog: { open: false },
      topToolbarUrlInput: null,
      topEdgeRevealPill: null,
      pinnedList: makeFakeElement('div', 'pinned-tabs-list'),
      todayList: makeFakeElement('div', 'today-tabs-list'),
      spacesDockSwitcher: makeFakeElement('div', 'spaces-dock-switcher'),
    },
    api: {
      tabAction(payload) {
        apiCalls.push(payload);
      },
      notifySidebarHoverState(payload) {
        hoverCalls.push(payload);
      },
      async setOverlayActive(payload) {
        overlayCalls.push(payload);
        return { ok: true, snapshots: {} };
      },
    },
    appState: {
      activeSpaceId: 'sp_a',
      spaces: [spaceA, spaceB],
      favoritesByProfile: { work: [], personal: [] },
      archivedTabs: [],
      splitRatio: 0.5,
      sidebarHidden: false,
      topToolbarVisible: false,
      sidebarWidth: 244,
    },
    activeSplitGroupId: null,
    splitTree: null,
    splitGridType: 'grid',
    splitOrientation: 'horizontal',
    splitTabIds: ['t_1'],
    VALID_SPLIT_LAYOUTS: ['vsep', 'hsep', 'grid', 'master-stack', 'center-focus', 'top-stage'],
    SPLIT_LAYOUT_LABELS: {
      vsep: 'Columns',
      hsep: 'Rows',
      grid: 'Auto Grid',
      'master-stack': 'Master + Stack',
      'center-focus': 'Center Focus',
      'top-stage': 'Top Stage + Strip',
    },
    lastWarnedSplitPaneCount: 0,
    focusedPaneTabId: 't_1',
    selectionAnchorTabId: 't_1',
    hibernatedTabIds: new Set(),
    liveTabMeta: new Map(),
    snapshotByTabId: new Map(),
    audibleTabs: new Map(),
    mruTabIds: ['t_1'],
    selectedTabIds: new Set(),
    getActiveSpace() {
      return sandbox.appState.spaces.find((s) => s.id === sandbox.appState.activeSpaceId) || null;
    },
    cleanHostname(url) {
      try {
        return new URL(url).hostname;
      } catch (_e) {
        return String(url || '');
      }
    },
    sanitizeArcTabTitle(t) {
      return String(t || '');
    },
    isArcMaxFeatureActive() {
      return false;
    },
    maybeTidyPinnedTabTitle() {},
    recordMruTab(id) {
      if (!id) return;
      sandbox.mruTabIds = [id, ...sandbox.mruTabIds.filter((x) => x !== id)];
    },
    recordSyncTombstone() {},
    isPinnedTabDrifted(t) {
      return Boolean(t?.pinnedUrl && t.url !== t.pinnedUrl);
    },
    isTabInsideCollapsedFolder() {
      return false;
    },
    isOverlayLockingFloatingSidebar() {
      return false;
    },
    isAnyPopoverOpen() {
      return false;
    },
    pushSidebarHoverMeta() {},
    applySpaceThemeVariables() {},
    getEffectiveMotionTier() {
      return 'lite';
    },
    prefersReducedMotion() {
      return true;
    },
    clearTabSelection() {
      sandbox.selectedTabIds.clear();
    },
    pruneTabSelection() {},
    syncTabSelectionDom() {},
    renderFavoritesGrid() {},
    renderSidebarLists() {
      sidebarRenderCount += 1;
    },
    syncActiveIndicatorsInPlace() {},
    updateTabRowDomInPlace() {},
    renderAudioMiniPlayer() {},
    updateMediaGrabberButtonForCurrentTab() {},
    updateGapDiscoveryButtonForCurrentTab() {},
    refreshToolbarExtensions() {},
    scheduleViewportSync() {
      viewportSyncCount += 1;
    },
    syncNativeViewportNow() {
      viewportSyncCount += 1;
    },
    scheduleSave() {},
    createTodayTab(url = '') {
      const sp = sandbox.getActiveSpace();
      const nt = { id: `t_blank_${Date.now()}`, title: 'New Tab', url: url || 'https://www.google.com' };
      sp.today.push(nt);
      sp.activeTabId = nt.id;
      sandbox.focusedPaneTabId = nt.id;
      sandbox.splitTabIds = [nt.id];
      return nt.id;
    },
    showToast(msg) {
      toasts.push(msg);
    },
    _apiCalls: apiCalls,
    _toasts: toasts,
    _overlayCalls: overlayCalls,
    _hoverCalls: hoverCalls,
    getCounters: () => ({ viewportSyncCount, sidebarRenderCount }),
  };

  sandbox.els.arcWindow.dataset = { sidebarState: 'anchored', sidebarAnimating: 'false' };

  const fns = [
    '  function findTabInNodesRecursive(',
    '  function findFolderInNodesRecursive(',
    '  function removeNodeFromTreeRecursive(',
    '  function findPinnedSplitNodeRecursive(',
    '  function findPinnedSplitByPaneIdRecursive(',
    '  function unpinPinnedSplitNode(',
    '  function dissolvePinnedSplitIntoTabs(',
    '  function extractPaneFromPinnedSplit(',
    '  function syncPinnedSplitMetadata(',
    '  function findTabAcrossSpace(',
    '  function collectSpaceCandidateTabs(',
    '  function announceSplitStatus(',
    '  function isSameIdSet(',
    '  function normalizeSplitLayoutType(',
    '  function getAvailableSplitStageBounds(',
    '  function canFitSplitTreeInViewport(',
    '  function maybeWarnHighSplitPaneCount(',
    '  function getSpaceSplitGroups(',
    '  function findSplitGroupForTab(',
    '  function ensureActiveSplitTree(',
    '  function persistSplitStateToSpace(',
    '  function removeTabFromSplitGroups(',
    '  function restoreSpaceActiveSplit(',
    '  function activateSplitGroup(',
    '  function splitTabsIntoGroup(',
    '  function unsplitSinglePane(',
    '  function unsplitActiveGroup(',
    '  function setActiveSplitGridType(',
    '  function swapActiveSplitPanes(',
    '  function resetActiveSplitRatios(',
    '  function hideSplitDropPreview(',
    '  function exitSplitRearrangeMode(',
    '  function syncShellOnTopDataset(',
    '  function isModalOverlayActive(',
    '  function wireSplitGutterElement(',
    '  function applyGutterElementRect(',
    '  function renderDynamicSplitGutters(',
    '  function activateTab(',
    '  async function switchSpace(',
    '  function togglePinCurrentSplitView(',
    '  function pinCurrentSplitView(',
    '  function closeOrUnpinTab(',
    '  function closeMultipleTabs(',
  ];

  // Provide stub for refreshOverlayState in VM using synchronous logic
  sandbox.refreshOverlayState = async () => {
    sandbox.syncShellOnTopDataset();
  };

  const code = fns.map((sig) => extractBraceBlock(appJs, sig)).join('\n\n');
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  return { sandbox, spaceA, spaceB };
}

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    console.log(`  PASS: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  FAIL: ${name}\n   `, err);
    failures.push({ name, err });
  }
}

async function main() {
  console.log('\n[Split View Lifecycle, Pin/Unpin, Unsplit & Anti-Collision E2E Suite]');

  await test('1. No Zombie Re-Split: unsplitActiveGroup clears groups & splitTabIds so clicking freshly unsplit tab stays single', async () => {
    const { sandbox, spaceA } = buildSplitLifecycleHarness();
    assert.equal(sandbox.splitTabsIntoGroup(['t_1', 't_2'], 'vsep', { focusTabId: 't_1' }), true);
    assert.equal(spaceA.splitGroups.length, 1);
    assert.deepEqual([...sandbox.splitTabIds], ['t_1', 't_2']);

    assert.equal(sandbox.unsplitActiveGroup(), true);
    assert.equal(spaceA.splitGroups.length, 0, 'splitGroups must be empty after unsplitActiveGroup');
    assert.deepEqual([...spaceA.splitTabIds], ['t_1']);
    assert.deepEqual([...sandbox.splitTabIds], ['t_1']);
    assert.equal(spaceA.splitTree, null);

    // Regression check: clicking the previously split partner tab MUST NOT resurrect the old split!
    sandbox.activateTab('t_2');
    assert.deepEqual([...sandbox.splitTabIds], ['t_2'], 'activating freshly unsplit t_2 must open single tab, NOT re-split');
    assert.equal(spaceA.splitGroups.length, 0);

    sandbox.activateTab('t_1');
    assert.deepEqual([...sandbox.splitTabIds], ['t_1'], 'activating t_1 must remain single tab');
    assert.equal(spaceA.splitGroups.length, 0);
  });

  await test('2. Unsplit Single Pane (- button): 3->2 keeps split, 2->1 focuses remaining (Shift keeps removed) & zero zombie re-split', async () => {
    const { sandbox, spaceA } = buildSplitLifecycleHarness();
    sandbox.splitTabsIntoGroup(['t_1', 't_2', 't_3'], 'grid', { focusTabId: 't_2' });
    assert.deepEqual([...sandbox.splitTabIds], ['t_1', 't_2', 't_3']);

    // Drop t_2 (3 -> 2)
    assert.equal(sandbox.unsplitSinglePane('t_2'), true);
    assert.deepEqual([...sandbox.splitTabIds], ['t_1', 't_3']);
    assert.equal(sandbox.focusedPaneTabId, 't_1');

    // Drop t_3 (2 -> 1 without Shift): remaining t_1 becomes focused single tab
    assert.equal(sandbox.unsplitSinglePane('t_3'), true);
    assert.deepEqual([...sandbox.splitTabIds], ['t_1']);
    assert.equal(sandbox.focusedPaneTabId, 't_1');
    assert.equal(spaceA.splitGroups.length, 0);

    // Activating t_3 afterward stays single tab
    sandbox.activateTab('t_3');
    assert.deepEqual([...sandbox.splitTabIds], ['t_3']);

    // Shift+Click - unsplit on t_3 keeps focus on separated t_3
    sandbox.splitTabsIntoGroup(['t_1', 't_3'], 'vsep', { focusTabId: 't_1' });
    assert.equal(sandbox.unsplitSinglePane('t_3', { shiftKey: true }), true);
    assert.deepEqual([...sandbox.splitTabIds], ['t_3']);
    assert.equal(sandbox.focusedPaneTabId, 't_3');
    assert.equal(spaceA.splitGroups.length, 0);
  });

  await test('3. Pin & Unpin Toggle via Split Bar Pin button', async () => {
    const { sandbox, spaceA } = buildSplitLifecycleHarness();
    sandbox.splitTabsIntoGroup(['t_1', 't_2'], 'vsep', { focusTabId: 't_1' });

    const pinnedNow = sandbox.togglePinCurrentSplitView();
    assert.equal(pinnedNow, true);
    const pinItem = spaceA.pinned.find((p) => p.type === 'split');
    assert.ok(pinItem, 'split item added to space.pinned');
    assert.equal(pinItem.gridType, 'vsep');
    assert.ok(pinItem.layoutTree, 'layoutTree saved on pinned split');
    assert.equal(spaceA.today.some((t) => t.id === 't_1' || t.id === 't_2'), false, 'panes moved out of Today');

    // Clicking Pin button again must UNPIN cleanly back to Today!
    const afterToggle = sandbox.togglePinCurrentSplitView();
    assert.equal(afterToggle, false);
    assert.equal(spaceA.pinned.some((p) => p.type === 'split'), false, 'pinned split removed on second toggle');
    assert.equal(spaceA.today.some((t) => t.id === 't_1'), true);
    assert.equal(spaceA.today.some((t) => t.id === 't_2'), true);
    assert.equal(spaceA.today.filter((t) => t.id === 't_1').length, 1, 'no duplicate Today tabs');
  });

  await test('4. Unpin Split inside Nested Folder & Context Menu Move to Today (closeOrUnpinTab forceUnpin)', async () => {
    const { sandbox, spaceA } = buildSplitLifecycleHarness();
    sandbox.splitTabsIntoGroup(['t_1', 't_2'], 'hsep', { focusTabId: 't_1' });
    sandbox.togglePinCurrentSplitView();
    const splitNode = spaceA.pinned.splice(spaceA.pinned.findIndex((p) => p.type === 'split'), 1)[0];
    spaceA.pinned.push({
      id: 'fld_nested',
      type: 'folder',
      title: 'Workspace Folder',
      expanded: true,
      children: [splitNode],
    });

    // Context menu "Move to Today" or Cmd+D on t_1 while split is ACTIVE must unpin from nested folder!
    sandbox.closeOrUnpinTab('t_1', { forceUnpin: true });
    assert.equal(spaceA.pinned.find((f) => f.id === 'fld_nested').children.length, 0, 'nested folder child removed');
    assert.equal(spaceA.today.some((t) => t.id === 't_1'), true);
    assert.equal(spaceA.today.some((t) => t.id === 't_2'), true);
  });

  await test('5. Swap Panes preserves single Pin identity (no duplicates, toggles cleanly, metadata updates)', async () => {
    const { sandbox, spaceA } = buildSplitLifecycleHarness();
    sandbox.splitTabsIntoGroup(['t_1', 't_2'], 'vsep', { focusTabId: 't_1' });
    sandbox.togglePinCurrentSplitView();
    assert.equal(spaceA.pinned.filter((p) => p.type === 'split').length, 1);

    sandbox.swapActiveSplitPanes();
    assert.deepEqual([...sandbox.splitTabIds], ['t_2', 't_1']);
    const matchAfterSwap = sandbox.findPinnedSplitNodeRecursive(spaceA.pinned, sandbox.splitTabIds);
    assert.ok(matchAfterSwap, 'order-independent match must still find the same pinned split after Swap');
    assert.deepEqual(matchAfterSwap.item.panes.map((p) => p.id), ['t_2', 't_1'], 'pinned panes synced to swapped order');

    // Toggle Pin after swap unpins cleanly rather than creating a 2nd duplicate pin!
    assert.equal(sandbox.togglePinCurrentSplitView(), false);
    assert.equal(spaceA.pinned.filter((p) => p.type === 'split').length, 0);
  });

  await test('6. Unsplitting a Pinned Split dissolves into standalone Pinned tabs (and clicking one does NOT re-split)', async () => {
    const { sandbox, spaceA } = buildSplitLifecycleHarness();
    sandbox.splitTabsIntoGroup(['t_1', 't_2'], 'vsep', { focusTabId: 't_1' });
    sandbox.togglePinCurrentSplitView();

    assert.equal(sandbox.unsplitActiveGroup(), true);
    assert.equal(spaceA.pinned.some((p) => p.type === 'split'), false, 'pinned split dissolved');
    const dissolved1 = spaceA.pinned.find((p) => p.id === 't_1');
    const dissolved2 = spaceA.pinned.find((p) => p.id === 't_2');
    assert.ok(dissolved1 && dissolved1.type === 'tab' && dissolved1.pinnedUrl, 't_1 remains pinned individually');
    assert.ok(dissolved2 && dissolved2.type === 'tab' && dissolved2.pinnedUrl, 't_2 remains pinned individually');

    sandbox.activateTab('t_2');
    assert.deepEqual([...sandbox.splitTabIds], ['t_2'], 'clicking dissolved pinned tab opens single tab');
  });

  await test('7. Closing (x) Today pane or Pinned pane inside Split separates & closes/hibernates properly', async () => {
    const { sandbox, spaceA } = buildSplitLifecycleHarness();
    // Split Today tabs [t_1, t_2] -> close t_2
    sandbox.splitTabsIntoGroup(['t_1', 't_2'], 'vsep', { focusTabId: 't_2' });
    sandbox.closeOrUnpinTab('t_2');
    assert.equal(spaceA.today.some((t) => t.id === 't_2'), false, 'closed Today pane archived & removed');
    assert.deepEqual([...sandbox.splitTabIds], ['t_1'], 'remaining pane t_1 stays active single tab');
    assert.equal(sandbox.focusedPaneTabId, 't_1');

    // Split [pin_1, t_1] -> close pin_1 -> separates & hibernates/resets pin_1 without deleting pin!
    sandbox.splitTabsIntoGroup(['pin_1', 't_1'], 'vsep', { focusTabId: 'pin_1' });
    sandbox.closeOrUnpinTab('pin_1');
    assert.equal(sandbox.hibernatedTabIds.has('pin_1'), true, 'pinned pane hibernated on close');
    assert.equal(spaceA.pinned[0].url, 'https://pinned1.example/', 'drifted pinned pane reset to pinnedUrl');
    assert.deepEqual([...sandbox.splitTabIds], ['t_1'], 'remaining today pane stays focused');
  });

  await test('8. Hover/Overlay Deadlock Guard: splitChromeHoverActive does NOT trigger modal overlay or hide gutters', async () => {
    const { sandbox } = buildSplitLifecycleHarness();
    sandbox.splitTabsIntoGroup(['t_1', 't_3', 't_4'], 'grid', { focusTabId: 't_1' });
    sandbox.splitChromeHoverActive = true;
    assert.equal(sandbox.isModalOverlayActive(), false, 'hovering split chrome must NEVER set modal overlay_active_');

    const gutters = [
      { id: 'g0', orient: 'vertical', x: 500, y: 10, width: 6, height: 780, path: [], gridIdx: 0 },
      { id: 'g1', orient: 'horizontal', x: 510, y: 400, width: 680, height: 6, path: [1], gridIdx: 0 },
    ];
    sandbox.renderDynamicSplitGutters(gutters, false, sandbox.isModalOverlayActive());
    assert.equal(sandbox.els.splitGutterHandle.hidden, false, 'primary gutter must remain visible while hovered');
    assert.equal(sandbox.els.splitGuttersLayer.hidden, false, 'extra gutters layer must remain visible while hovered');

    // Genuine rearrangeSplitMode IS modal
    sandbox.rearrangeSplitMode = true;
    assert.equal(sandbox.isModalOverlayActive(), true);
  });

  await test('9. switchSpace preserves & restores full splitTree, splitGridType and custom ratios across Spaces', async () => {
    const { sandbox, spaceA } = buildSplitLifecycleHarness();
    sandbox.splitTabsIntoGroup(['t_1', 't_3', 't_4'], 'grid', { focusTabId: 't_3' });
    sandbox.splitTree = SplitEngine.resizeSplitter(sandbox.splitTree, [], 0, 15, 15);
    sandbox.persistSplitStateToSpace(spaceA);
    const savedRootSizes = [...sandbox.splitTree.sizes];

    await sandbox.switchSpace('sp_b');
    assert.equal(sandbox.appState.activeSpaceId, 'sp_b');
    assert.equal(sandbox.splitTabIds.length, 1);
    assert.equal(sandbox.splitTree, null);

    await sandbox.switchSpace('sp_a');
    assert.equal(sandbox.appState.activeSpaceId, 'sp_a');
    assert.equal(sandbox.splitGridType, 'grid');
    assert.equal(sandbox.splitTabIds.length, 3);
    assert.deepEqual(sandbox.splitTree.sizes, savedRootSizes, 'custom split ratio restored cleanly across space switch');
  });

  await test('10. closeMultipleTabs cleans splitGroups & splitTree cleanly with zero stale groups', async () => {
    const { sandbox, spaceA } = buildSplitLifecycleHarness();
    sandbox.splitTabsIntoGroup(['t_1', 't_3', 't_4'], 'grid', { focusTabId: 't_1' });
    assert.equal(spaceA.splitGroups.length, 1);

    sandbox.closeMultipleTabs(['t_3', 't_4']);
    assert.equal(spaceA.splitGroups.length, 0, 'all splitGroups pruned when < 2 tabs survive');
    assert.equal(sandbox.splitTree, null);
    assert.deepEqual([...sandbox.splitTabIds], ['t_1']);
  });

  await test('11. UI/UX Anti-Collision Contracts across index.html, styles.css, C++ & Electron', async () => {
    const indexHtml = fs.readFileSync(path.join(ROOT, 'app/src/renderer/index.html'), 'utf8');
    const stylesCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/styles.css'), 'utf8');
    const mainJs = fs.readFileSync(path.join(ROOT, 'app/src/main.js'), 'utf8');
    const controllerCc = fs.readFileSync(path.join(ROOT, 'src/brave/browser/ui/omni_shell/omni_shell_controller.cc'), 'utf8');

    // No redundant orientation button & no unstyled shortcut string crowding Inspect
    assert.equal(indexHtml.includes('id="btn-split-orientation"'), false, 'redundant #btn-split-orientation must be deleted');
    assert.equal(indexHtml.includes('>Inspect ⌥⌘I<'), false, 'shortcut text must not crowd #btn-top-devtools');
    assert.ok(indexHtml.includes('id="split-pin-label"'), 'Pin button must have dynamic label span');
    assert.ok(indexHtml.includes('id="btn-split-layout-cols"') && indexHtml.includes('id="btn-split-unsplit"'));

    // Bottom-center dock & top-right pane corner & peek exclusion in styles.css
    const barCssStart = stylesCss.indexOf('.split-pane-bar {');
    assert.ok(barCssStart !== -1);
    const barCssBlock = stylesCss.slice(barCssStart, barCssStart + 700);
    assert.ok(barCssBlock.includes('bottom: calc(var(--frame-inset) + 14px);'), '.split-pane-bar must be bottom-docked');
    assert.equal(barCssBlock.includes('top: calc(var(--frame-inset)'), false, '.split-pane-bar must not sit at top edge');

    assert.ok(stylesCss.includes('.arc-window[data-top-edge-peek="true"] .zen-pane-header-container'), 'pane header must hide during top-edge peek');
    const hdrCssStart = stylesCss.indexOf('.zen-pane-header-container {');
    const hdrCssBlock = stylesCss.slice(hdrCssStart, hdrCssStart + 350);
    assert.ok(hdrCssBlock.includes('right: 8px;') && !hdrCssBlock.includes('left: 14%'), '.zen-pane-header-container must sit in top-right corner');

    // C++ & Electron anti-deadlock & bottom-center dock checks
    assert.ok(controllerCc.includes('if (overlay_active_ || top_peek_active_ || studio_active_)'), 'C++ SetOverlayActive must keep split_chrome_hover_ clean');
    assert.ok(controllerCc.includes('const int dock_top = union_rect.bottom() - (sticky ? 62 : 34);'), 'C++ hit-test must match bottom-center dock');
    assert.ok(mainJs.includes("return { hit: true, zone: 'dock', hoveredPaneTabId: null };"), 'Electron hit-test must match bottom-center dock');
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
