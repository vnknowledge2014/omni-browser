#!/usr/bin/env node
'use strict';

/**
 * Regression & E2E-in-VM Test Suite for Favorite Tabs Drag-and-Drop Reordering & Moving:
 *   1. pointercancel from Blink HTML5 drag initiation (Chromium 148+/157) must NOT wipe
 *      draggingSidebarTabId / draggingFavoriteTabId in releaseStaleShellDragLocks().
 *   2. reorderFavoriteTab() handles before/after in both directions, tail drops, and no-ops.
 *   3. renderFavoritesGrid() + wireSidebarDragSource() create draggable div[role="button"] tiles,
 *      emit DataTransfer payloads, survive pointercancel, show directional drop classes,
 *      reorder on tile drop or empty-grid drop, and promote+place sidebar tabs.
 *   4. moveSidebarTabByDrop() & moveSidebarItemToSpace() allow dragging Favorites into
 *      Pinned, Folders, Today, and across Spaces/Profiles cleanly.
 *   5. Workspace window (omni_workspace.html), C++ OmniShellController (reorder-favorites),
 *      WorkspaceWindowManager, CSS styles, and staged WebUI resources stay in sync.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const appJs = fs.readFileSync(path.join(ROOT, 'app/src/renderer/app.js'), 'utf8');
const stylesCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/styles.css'), 'utf8');
const spatialCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/spatial_shell.css'), 'utf8');
const workspaceHtml = fs.readFileSync(path.join(ROOT, 'app/src/renderer/omni_workspace.html'), 'utf8');
const workspaceMgrJs = fs.readFileSync(path.join(ROOT, 'app/src/workspace_window_manager.js'), 'utf8');
const mainJs = fs.readFileSync(path.join(ROOT, 'app/src/main.js'), 'utf8');
const controllerCc = fs.readFileSync(
  path.join(ROOT, 'src/brave/browser/ui/omni_shell/omni_shell_controller.cc'),
  'utf8'
);
const stagedAppJs = fs.readFileSync(
  path.join(ROOT, 'src/brave/components/omni_shell/resources/staged/app.js'),
  'utf8'
);
const stagedStylesCss = fs.readFileSync(
  path.join(ROOT, 'src/brave/components/omni_shell/resources/staged/styles.css'),
  'utf8'
);
const stagedSpatialCss = fs.readFileSync(
  path.join(ROOT, 'src/brave/components/omni_shell/resources/staged/spatial_shell.css'),
  'utf8'
);
const stagedWorkspaceHtml = fs.readFileSync(
  path.join(ROOT, 'src/brave/components/omni_shell/resources/staged/omni_workspace.html'),
  'utf8'
);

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
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  throw new Error(`Unbalanced braces for ${startSearch}`);
}

function createMockElement(tagName = 'div') {
  const classes = new Set();
  const listeners = new Map();
  const children = [];
  const attributes = new Map();
  let rect = { left: 0, top: 0, width: 48, height: 44 };

  const el = {
    tagName: tagName.toUpperCase(),
    dataset: {},
    hidden: false,
    draggable: false,
    tabIndex: -1,
    title: '',
    textContent: '',
    _innerHTML: '',
    style: {},
    isContentEditable: false,
    get innerHTML() {
      return this._innerHTML;
    },
    set innerHTML(v) {
      this._innerHTML = String(v);
      if (v === '') children.length = 0;
    },
    children,
    classList: {
      add(...names) {
        for (const n of names) if (n) classes.add(n);
      },
      remove(...names) {
        for (const n of names) classes.delete(n);
      },
      contains(n) {
        return classes.has(n);
      },
    },
    set className(val) {
      classes.clear();
      for (const n of String(val || '').split(/\s+/)) {
        if (n) classes.add(n);
      }
    },
    get className() {
      return Array.from(classes).join(' ');
    },
    setAttribute(k, v) {
      attributes.set(k, String(v));
    },
    getAttribute(k) {
      return attributes.get(k) ?? null;
    },
    removeAttribute(k) {
      attributes.delete(k);
    },
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === 'object') el.appendChild(n);
      }
    },
    appendChild(child) {
      child.parentNode = el;
      children.push(child);
      return child;
    },
    replaceChildren(...nodes) {
      children.length = 0;
      for (const n of nodes) el.appendChild(n);
    },
    querySelectorAll(selector) {
      const wantClasses = selector
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const out = [];
      const walk = (node) => {
        for (const c of node.children || []) {
          const matched = wantClasses.some((sel) => {
            if (sel.startsWith('.')) {
              return sel
                .slice(1)
                .split('.')
                .every((cls) => c.classList.contains(cls));
            }
            return false;
          });
          if (matched) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(evt) {
      evt.target = evt.target || el;
      evt.currentTarget = el;
      if (evt.defaultPrevented === undefined) evt.defaultPrevented = false;
      if (!evt.preventDefault) {
        evt.preventDefault = () => {
          evt.defaultPrevented = true;
        };
      }
      if (!evt.stopPropagation) {
        evt._stopped = false;
        evt.stopPropagation = () => {
          evt._stopped = true;
        };
      }
      for (const fn of listeners.get(evt.type) || []) {
        fn(evt);
      }
      if (!evt._stopped && el.parentNode && typeof el.parentNode.dispatchEvent === 'function') {
        el.parentNode.dispatchEvent(evt);
      }
    },
    setRect(nextRect) {
      rect = Object.assign({}, rect, nextRect);
    },
    getBoundingClientRect() {
      return rect;
    },
    blur() {},
  };
  return el;
}

function createDataTransferMock() {
  const store = new Map();
  return {
    effectAllowed: 'uninitialized',
    dropEffect: 'none',
    get types() {
      return Array.from(store.keys());
    },
    setData(type, val) {
      store.set(String(type), String(val));
    },
    getData(type) {
      return store.get(String(type)) || '';
    },
  };
}

async function main() {
  console.log('\n[Favorite Tabs Drag & Reorder Verification Suite]');

  await test('1. releaseStaleShellDragLocks ignores pointercancel for HTML5 drag state while still releasing pointer resizes and non-cancel locks', async () => {
    const lockSrc = extractBraceBlock(appJs, 'const releaseStaleShellDragLocks = (e) =>');
    const sandbox = {
      resizing: true,
      resizingDia: true,
      draggingSidebarTabId: 'fav_1',
      draggingFavoriteTabId: 'fav_1',
      lastSidebarDragActivityAt: 0,
      diaState: { width: 340 },
      localStorage: { setItem: () => {} },
      document: { body: { classList: { remove: () => {} } } },
      els: {
        diaResizeHandle: createMockElement('div'),
        splitDropZones: createMockElement('div'),
        splitGutterHandle: createMockElement('div'),
      },
      api: { notifySidebarHoverState: () => {} },
      pushSidebarHoverMeta: () => {},
      scheduleViewportSync: () => {},
      scheduleSave: () => {},
      syncNativeViewportNow: () => {},
      clearSidebarDropClasses: () => {},
      persistSplitStateToSpace: () => {},
      refreshOverlayState: () => {},
    };
    sandbox.els.splitDropZones.hidden = false;
    vm.createContext(sandbox);
    vm.runInContext(`${lockSrc}; this.releaseStaleShellDragLocks = releaseStaleShellDragLocks;`, sandbox);

    // Trusted pointercancel with buttons: 0 (fired by Blink at dragstart) must NOT clear HTML5 drag state
    const canceled = sandbox.releaseStaleShellDragLocks({
      type: 'pointercancel',
      isTrusted: true,
      buttons: 0,
    });
    assert.equal(canceled, true, 'resizing/resizingDia should still be released on pointercancel');
    assert.equal(sandbox.resizing, false);
    assert.equal(sandbox.resizingDia, false);
    assert.equal(sandbox.draggingSidebarTabId, 'fav_1', 'draggingSidebarTabId must survive pointercancel');
    assert.equal(sandbox.draggingFavoriteTabId, 'fav_1', 'draggingFavoriteTabId must survive pointercancel');
    assert.equal(sandbox.els.splitDropZones.hidden, false);

    // Active pointer press (buttons & 1) must be a no-op
    assert.equal(
      sandbox.releaseStaleShellDragLocks({ type: 'pointermove', isTrusted: true, buttons: 1 }),
      false
    );
    assert.equal(sandbox.draggingSidebarTabId, 'fav_1');

    // pointermove / mouseup with buttons === 0 still clears stale HTML5 drag locks
    const released = sandbox.releaseStaleShellDragLocks({
      type: 'pointermove',
      isTrusted: true,
      buttons: 0,
    });
    assert.equal(released, true);
    assert.equal(sandbox.draggingSidebarTabId, null);
    assert.equal(sandbox.draggingFavoriteTabId, null);
    assert.equal(sandbox.els.splitDropZones.hidden, true);
  });

  await test('2. reorderFavoriteTab reorders left/right, before/after, tail drop, and skips no-ops', async () => {
    const reorderSrc = extractBraceBlock(appJs, 'function reorderFavoriteTab(');
    const appState = {
      activeSpaceId: 'sp_work',
      spaces: [{ id: 'sp_work', profileId: 'work' }],
      favoritesByProfile: {
        work: [
          { id: 'fav_a', title: 'A', url: 'https://a.example' },
          { id: 'fav_b', title: 'B', url: 'https://b.example' },
          { id: 'fav_c', title: 'C', url: 'https://c.example' },
          { id: 'fav_d', title: 'D', url: 'https://d.example' },
        ],
      },
    };
    const sandbox = {
      appState,
      getActiveSpace: () => appState.spaces[0],
    };
    vm.createContext(sandbox);
    vm.runInContext(reorderSrc, sandbox);
    const ids = () => appState.favoritesByProfile.work.map((f) => f.id);

    assert.equal(sandbox.reorderFavoriteTab('fav_a', 'fav_a', 'before'), false);
    assert.equal(sandbox.reorderFavoriteTab('fav_a', 'fav_b', 'before'), false);
    assert.equal(sandbox.reorderFavoriteTab('fav_b', 'fav_a', 'after'), false);
    assert.deepEqual(ids(), ['fav_a', 'fav_b', 'fav_c', 'fav_d']);

    assert.equal(sandbox.reorderFavoriteTab('fav_a', 'fav_c', 'after'), true);
    assert.deepEqual(ids(), ['fav_b', 'fav_c', 'fav_a', 'fav_d']);

    assert.equal(sandbox.reorderFavoriteTab('fav_d', 'fav_b', 'before'), true);
    assert.deepEqual(ids(), ['fav_d', 'fav_b', 'fav_c', 'fav_a']);

    assert.equal(sandbox.reorderFavoriteTab('fav_a', null, 'after'), false, 'already at tail');
    assert.equal(sandbox.reorderFavoriteTab('fav_d', null, 'after'), true);
    assert.deepEqual(ids(), ['fav_b', 'fav_c', 'fav_a', 'fav_d']);
  });

  await test('3. renderFavoritesGrid + wireSidebarDragSource full DND sequence survives pointercancel and reorders + promotes', async () => {
    const code = [
      extractBraceBlock(appJs, 'function clearSidebarDropClasses('),
      extractBraceBlock(appJs, 'function findTabInNodesRecursive('),
      extractBraceBlock(appJs, 'function removeNodeFromTreeRecursive('),
      extractBraceBlock(appJs, 'function findTabAcrossSpace('),
      extractBraceBlock(appJs, 'function isOmniSidebarDragEvent('),
      extractBraceBlock(appJs, 'function resolveDraggedSidebarTabId('),
      extractBraceBlock(appJs, 'function wireSidebarDragSource('),
      extractBraceBlock(appJs, 'function toggleFavoriteTab('),
      extractBraceBlock(appJs, 'function reorderFavoriteTab('),
      extractBraceBlock(appJs, 'function renderFavoritesGrid('),
      extractBraceBlock(appJs, 'const releaseStaleShellDragLocks = (e) =>'),
    ].join('\n\n');

    const sidebarEl = createMockElement('aside');
    const favoritesGridEl = createMockElement('section');
    sidebarEl.appendChild(favoritesGridEl);

    const appState = {
      activeSpaceId: 'sp_work',
      spaces: [
        {
          id: 'sp_work',
          profileId: 'work',
          pinned: [{ id: 'pin_1', type: 'tab', title: 'Pinned 1', url: 'https://pin1.example' }],
          today: [],
        },
      ],
      favoritesByProfile: {
        work: [
          { id: 'fav_1', title: 'Gmail', url: 'https://mail.google.com' },
          { id: 'fav_2', title: 'GitHub', url: 'https://github.com' },
          { id: 'fav_3', title: 'YouTube', url: 'https://youtube.com' },
        ],
      },
    };

    let saveCount = 0;
    const rafQueue = [];
    const sandbox = {
      appState,
      draggingSidebarTabId: null,
      draggingFavoriteTabId: null,
      lastSidebarDragActivityAt: 0,
      focusedPaneTabId: 'fav_1',
      hibernatedTabIds: new Set(),
      audibleTabs: new Map(),
      liveTabMeta: new Map(),
      resizing: false,
      resizingDia: false,
      diaState: { width: 320 },
      localStorage: { setItem: () => {} },
      document: {
        createElement: (tag) => createMockElement(tag),
        body: { classList: { remove: () => {} } },
      },
      requestAnimationFrame: (cb) => rafQueue.push(cb),
      els: {
        sidebar: sidebarEl,
        favoritesGrid: favoritesGridEl,
        diaResizeHandle: createMockElement('div'),
        splitDropZones: createMockElement('div'),
        splitGutterHandle: createMockElement('div'),
      },
      api: { notifySidebarHoverState: () => {} },
      getActiveSpace: () => appState.spaces[0],
      cleanHostname: (u) => {
        try { return new URL(u).hostname; } catch { return ''; }
      },
      buildIconMarkup: () => '<span>icon</span>',
      applyFaviconPlatesIn: () => {},
      syncFavoriteBadgeInPlace: () => {},
      scheduleSpeculativePreconnect: () => {},
      activateTab: () => {},
      openTabContextMenu: () => {},
      pushSidebarHoverMeta: () => {},
      refreshOverlayState: () => {},
      renderSidebarLists: () => {},
      syncActiveIndicatorsInPlace: () => {},
      scheduleViewportSync: () => {},
      syncNativeViewportNow: () => {},
      persistSplitStateToSpace: () => {},
      scheduleSave: () => { saveCount += 1; },
      showToast: () => {},
    };
    sandbox.els.splitDropZones.hidden = true;
    vm.createContext(sandbox);
    vm.runInContext(`${code}; this.releaseStaleShellDragLocks = releaseStaleShellDragLocks;`, sandbox);

    sandbox.renderFavoritesGrid();
    assert.equal(favoritesGridEl.children.length, 3);
    favoritesGridEl.children.forEach((tile, i) => {
      assert.equal(tile.tagName, 'DIV', 'Favorite tiles use div[role="button"] for reliable HTML5 drag');
      assert.equal(tile.getAttribute('role'), 'button');
      assert.equal(tile.draggable, true);
      tile.setRect({ left: i * 55, top: 0, width: 48, height: 44 });
    });

    // Simulate Chromium dragstart + pointercancel + dragover (right half of tile 2) + drop + dragend
    const dt = createDataTransferMock();
    favoritesGridEl.children[0].dispatchEvent({ type: 'dragstart', dataTransfer: dt });
    while (rafQueue.length) rafQueue.shift()();
    assert.equal(favoritesGridEl.children[0].classList.contains('dragging'), true);
    assert.equal(dt.getData('application/x-omni-tab-id'), 'fav_1');
    assert.equal(dt.getData('application/x-omni-tab-kind'), 'favorite');

    sandbox.releaseStaleShellDragLocks({ type: 'pointercancel', isTrusted: true, buttons: 0 });
    assert.equal(sandbox.draggingSidebarTabId, 'fav_1');
    assert.equal(sandbox.draggingFavoriteTabId, 'fav_1');

    favoritesGridEl.children[2].dispatchEvent({
      type: 'dragover',
      clientX: 2 * 55 + 40, // right half -> 'after'
      dataTransfer: dt,
    });
    assert.equal(favoritesGridEl.children[2].classList.contains('drag-over'), true);
    assert.equal(favoritesGridEl.children[2].classList.contains('drop-after'), true);

    favoritesGridEl.children[2].dispatchEvent({
      type: 'drop',
      clientX: 2 * 55 + 40,
      dataTransfer: dt,
    });
    favoritesGridEl.children[0].dispatchEvent({ type: 'dragend' });

    assert.deepEqual(
      appState.favoritesByProfile.work.map((f) => f.id),
      ['fav_2', 'fav_3', 'fav_1'],
      'fav_1 should move after fav_3'
    );
    assert.equal(saveCount >= 1, true);

    // Drag fav_2 onto empty container area -> moves to end
    const dtEmpty = createDataTransferMock();
    favoritesGridEl.children[0].dispatchEvent({ type: 'dragstart', dataTransfer: dtEmpty });
    sandbox.releaseStaleShellDragLocks({ type: 'pointercancel', isTrusted: true, buttons: 0 });
    favoritesGridEl.dispatchEvent({ type: 'dragover', dataTransfer: dtEmpty });
    assert.equal(favoritesGridEl.classList.contains('drop-target-empty'), true);
    favoritesGridEl.dispatchEvent({ type: 'drop', dataTransfer: dtEmpty });
    assert.deepEqual(
      appState.favoritesByProfile.work.map((f) => f.id),
      ['fav_3', 'fav_1', 'fav_2'],
      'Dropping a favorite onto empty grid moves it to the end'
    );

    // Drag a Pinned tab onto left half of fav_1 -> promotes & inserts before fav_1
    const dtPin = createDataTransferMock();
    dtPin.setData('application/x-omni-tab-id', 'pin_1');
    dtPin.setData('application/x-omni-tab-kind', 'sidebar');
    dtPin.setData('text/plain', 'pin_1');
    sandbox.draggingSidebarTabId = 'pin_1';
    sandbox.draggingFavoriteTabId = null;
    favoritesGridEl.children[1].setRect({ left: 55, top: 0, width: 48, height: 44 });
    favoritesGridEl.children[1].dispatchEvent({
      type: 'drop',
      clientX: 60, // left half of fav_1 -> 'before'
      dataTransfer: dtPin,
    });
    assert.deepEqual(
      appState.favoritesByProfile.work.map((f) => f.id),
      ['fav_3', 'pin_1', 'fav_1', 'fav_2'],
      'Pinned tab dropped on left half of fav_1 promotes and inserts right before fav_1'
    );
    assert.equal(appState.spaces[0].pinned.length, 0);
  });

  await test('4. moveSidebarTabByDrop and moveSidebarItemToSpace allow moving Favorites to Pinned, Folder, Today, and other Spaces', async () => {
    const code = [
      extractBraceBlock(appJs, 'function findFolderInNodesRecursive('),
      extractBraceBlock(appJs, 'function findContainerOrTabInNodesRecursive('),
      extractBraceBlock(appJs, 'function isNodeInsideSubtree('),
      extractBraceBlock(appJs, 'function removeNodeFromTreeRecursive('),
      extractBraceBlock(appJs, 'function collectLeafTabIdsFromNode('),
      extractBraceBlock(appJs, 'function moveSidebarItemToSpace('),
      extractBraceBlock(appJs, 'function moveSidebarTabByDrop('),
    ].join('\n\n');

    const closedTabs = [];
    const toasts = [];
    let favGridRenders = 0;
    const appState = {
      activeSpaceId: 'sp_work',
      lockedSpaces: ['sp_locked'],
      favoritesByProfile: {
        work: [
          { id: 'fav_1', title: 'One', url: 'https://one.example' },
          { id: 'fav_2', title: 'Two', url: 'https://two.example' },
          { id: 'fav_3', title: 'Three', url: 'https://three.example' },
          { id: 'fav_4', title: 'Four', url: 'https://four.example' },
          { id: 'fav_5', title: 'Five', url: 'https://five.example' },
        ],
        personal: [],
      },
      spaces: [
        {
          id: 'sp_work',
          title: 'Work',
          profileId: 'work',
          activeTabId: 'fav_4',
          splitTabIds: ['fav_4'],
          pinned: [
            { id: 'pin_a', type: 'tab', title: 'Pin A', url: 'https://pina.example' },
            { id: 'fld_a', type: 'folder', title: 'Folder A', expanded: false, children: [] },
          ],
          today: [],
        },
        { id: 'sp_work_2', title: 'Work 2', profileId: 'work', pinned: [], today: [] },
        { id: 'sp_personal', title: 'Personal', profileId: 'personal', pinned: [], today: [] },
        { id: 'sp_locked', title: 'Locked', profileId: 'locked', pinned: [], today: [] },
      ],
    };

    const sandbox = {
      appState,
      focusedPaneTabId: 'fav_4',
      splitTabIds: ['fav_4'],
      unlockedSpacesCache: new Set(),
      liveTabMeta: new Map([['fav_4', {}]]),
      hibernatedTabIds: new Set(),
      api: { tabAction: (p) => closedTabs.push(p) },
      cleanHostname: (u) => {
        try { return new URL(u).hostname; } catch { return ''; }
      },
      getActiveSpace: () => appState.spaces.find((s) => s.id === appState.activeSpaceId),
      persistSplitStateToSpace: (sp) => { sp.splitTabIds = [...sandbox.splitTabIds]; },
      renderFavoritesGrid: () => { favGridRenders += 1; },
      renderSidebarLists: () => {},
      syncActiveIndicatorsInPlace: () => {},
      scheduleViewportSync: () => {},
      scheduleSave: () => {},
      showToast: (m) => toasts.push(m),
      isArcMaxFeatureActive: () => false,
      sanitizeArcTabTitle: (t) => t,
      maybeTidyPinnedTabTitle: () => {},
    };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);

    // Demote fav_1 to Pinned after pin_a
    sandbox.moveSidebarTabByDrop('fav_1', { section: 'pinned', id: 'pin_a', pos: 'after' });
    assert.equal(appState.favoritesByProfile.work.some((f) => f.id === 'fav_1'), false);
    assert.equal(appState.spaces[0].pinned[1].id, 'fav_1');
    assert.equal(appState.spaces[0].pinned[1].type, 'tab');

    // Demote fav_2 into folder fld_a
    sandbox.moveSidebarTabByDrop('fav_2', { zone: 'folder-inside', id: 'fld_a' });
    assert.equal(appState.favoritesByProfile.work.some((f) => f.id === 'fav_2'), false);
    assert.equal(appState.spaces[0].pinned[2].expanded, true);
    assert.equal(appState.spaces[0].pinned[2].children[0].id, 'fav_2');

    // Demote fav_3 to Today
    sandbox.moveSidebarTabByDrop('fav_3', { zone: 'today-tail' });
    assert.equal(appState.favoritesByProfile.work.some((f) => f.id === 'fav_3'), false);
    assert.equal(appState.spaces[0].today[0].id, 'fav_3');

    // Move fav_4 cross-profile to Personal Space
    sandbox.moveSidebarItemToSpace('fav_4', 'sp_personal');
    assert.equal(appState.favoritesByProfile.work.some((f) => f.id === 'fav_4'), false);
    assert.equal(appState.favoritesByProfile.personal.some((f) => f.id === 'fav_4'), true);
    assert.equal(closedTabs.some((c) => c.tabId === 'fav_4' && c.action === 'close'), true);

    // Move fav_5 same-profile to Work 2 Space -> pins in target Space
    sandbox.moveSidebarItemToSpace('fav_5', 'sp_work_2');
    assert.equal(appState.favoritesByProfile.work.some((f) => f.id === 'fav_5'), false);
    assert.equal(appState.spaces[1].pinned.some((p) => p.id === 'fav_5'), true);

    // Locked target Space blocks move
    appState.favoritesByProfile.work.push({ id: 'fav_6', title: 'Six', url: 'https://six.example' });
    sandbox.moveSidebarItemToSpace('fav_6', 'sp_locked');
    assert.equal(appState.favoritesByProfile.work.some((f) => f.id === 'fav_6'), true);
    assert.equal(favGridRenders >= 5, true);
  });

  await test('5. Workspace omni_workspace.html reorderWsFavorites, C++ OmniShellController, CSS, and staged assets are wired & synced', async () => {
    // Test reorderWsFavorites from omni_workspace.html in VM
    const wsReorderSrc = extractBraceBlock(workspaceHtml, 'function reorderWsFavorites(');
    const actionsSent = [];
    let wsRenderCount = 0;
    const wsState = {
      spaceId: 'sp_work',
      favorites: [
        { id: 'f1', title: 'One', url: 'https://one.example' },
        { id: 'f2', title: 'Two', url: 'https://two.example' },
        { id: 'f3', title: 'Three', url: 'https://three.example' },
      ],
    };
    const wsSandbox = {
      state: wsState,
      getActiveTab: () => null,
      renderFavorites: () => { wsRenderCount += 1; },
      act: (action, payload) => actionsSent.push({ action, payload }),
    };
    vm.createContext(wsSandbox);
    vm.runInContext(wsReorderSrc, wsSandbox);

    assert.equal(wsSandbox.reorderWsFavorites(0, 2, 'after'), true);
    assert.deepEqual(wsState.favorites.map((f) => f.id), ['f2', 'f3', 'f1']);
    assert.equal(wsRenderCount, 1);
    assert.equal(actionsSent[0].action, 'reorder-favorites');
    assert.equal(actionsSent[0].payload.fromId, 'f1');
    assert.equal(actionsSent[0].payload.toId, 'f3');
    assert.equal(actionsSent[0].payload.pos, 'after');

    assert.equal(wsSandbox.reorderWsFavorites(0, -1, 'after'), true);
    assert.deepEqual(wsState.favorites.map((f) => f.id), ['f3', 'f1', 'f2']);

    // Check CSS classes & preserved assertions
    for (const css of [stylesCss, spatialCss]) {
      assert.ok(css.includes('-webkit-user-drag: element;'), 'CSS must enable -webkit-user-drag: element on .favorite-tile');
      assert.ok(css.includes('.favorite-tile.dragging'), 'CSS must style .favorite-tile.dragging');
      assert.ok(css.includes('.favorite-tile.drop-before::before'), 'CSS must render left drop indicator');
      assert.ok(css.includes('.favorite-tile.drop-after::after'), 'CSS must render right drop indicator');
      assert.ok(css.includes('.favorites-grid.drop-target-empty'), 'CSS must style empty grid drop zone');
    }
    assert.ok(stylesCss.includes('.favorite-tile img {\n  object-fit: contain;\n}'));
    assert.ok(stylesCss.includes('.favorite-tile.is-hibernated'));

    // Check C++ OmniShellController & Electron WorkspaceWindowManager
    assert.ok(controllerCc.includes('action == "reorder-favorites"'), 'OmniShellController must handle reorder-favorites');
    assert.ok(controllerCc.includes('target_favs->Insert('), 'OmniShellController must use base::ListValue::Insert');
    assert.ok(workspaceMgrJs.includes("case 'reorder-favorites':"), 'WorkspaceWindowManager must handle reorder-favorites');

    // Check staged assets match source assets 1:1
    assert.equal(stagedAppJs, appJs, 'Staged app.js must match app/src/renderer/app.js');
    assert.equal(stagedStylesCss, stylesCss, 'Staged styles.css must match app/src/renderer/styles.css');
    assert.equal(stagedSpatialCss, spatialCss, 'Staged spatial_shell.css must match app/src/renderer/spatial_shell.css');
    assert.ok(stagedWorkspaceHtml.includes('reorderWsFavorites'), 'Staged omni_workspace.html must include reorderWsFavorites');
  });

  await test('6. Today tabs reorder (before/after, head/tail), sync tidyGroup on grouped/ungrouped drops, and drop onto tidy-group header', async () => {
    const code = [
      extractBraceBlock(appJs, 'function findFolderInNodesRecursive('),
      extractBraceBlock(appJs, 'function findContainerOrTabInNodesRecursive('),
      extractBraceBlock(appJs, 'function isNodeInsideSubtree('),
      extractBraceBlock(appJs, 'function removeNodeFromTreeRecursive('),
      extractBraceBlock(appJs, 'function moveSidebarTabByDrop('),
    ].join('\n\n');

    const toasts = [];
    const appState = {
      activeSpaceId: 'sp_work',
      favoritesByProfile: { work: [] },
      spaces: [
        {
          id: 'sp_work',
          title: 'Work',
          profileId: 'work',
          pinned: [{ id: 'fld_p', type: 'folder', title: 'P', expanded: true, children: [] }],
          today: [
            { id: 't1', title: 'Alpha', url: 'https://a.example', tidyGroup: 'Work' },
            { id: 't2', title: 'Beta', url: 'https://b.example', tidyGroup: 'Work' },
            { id: 't3', title: 'Gamma', url: 'https://c.example', tidyGroup: 'Docs' },
            { id: 't4', title: 'Delta', url: 'https://d.example' },
          ],
        },
      ],
    };

    const sandbox = {
      appState,
      cleanHostname: (u) => {
        try { return new URL(u).hostname; } catch { return ''; }
      },
      getActiveSpace: () => appState.spaces[0],
      renderFavoritesGrid: () => {},
      renderSidebarLists: () => {},
      syncActiveIndicatorsInPlace: () => {},
      scheduleSave: () => {},
      showToast: (m) => toasts.push(m),
      isArcMaxFeatureActive: () => false,
      sanitizeArcTabTitle: (t) => t,
      maybeTidyPinnedTabTitle: () => {},
    };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);

    // Move ungrouped t4 into 'Work' group by dropping after t1
    sandbox.moveSidebarTabByDrop('t4', { section: 'today', id: 't1', pos: 'after' });
    assert.deepEqual(
      appState.spaces[0].today.map((t) => t.id),
      ['t1', 't4', 't2', 't3']
    );
    assert.equal(appState.spaces[0].today[1].tidyGroup, 'Work', 'dropping onto grouped tab inherits tidyGroup');

    // Move t4 to 'today-tail' clears tidyGroup
    sandbox.moveSidebarTabByDrop('t4', { zone: 'today-tail' });
    assert.deepEqual(
      appState.spaces[0].today.map((t) => t.id),
      ['t1', 't2', 't3', 't4']
    );
    assert.equal(appState.spaces[0].today[3].tidyGroup, undefined, 'today-tail clears tidyGroup');

    // Move t3 to 'today-head' moves to top of Today and clears tidyGroup
    sandbox.moveSidebarTabByDrop('t3', { zone: 'today-head' });
    assert.deepEqual(
      appState.spaces[0].today.map((t) => t.id),
      ['t3', 't1', 't2', 't4']
    );
    assert.equal(appState.spaces[0].today[0].tidyGroup, undefined);

    // Drop t3 onto tidy-group header 'Work' appends at end of Work group with tidyGroup='Work'
    sandbox.moveSidebarTabByDrop('t3', { zone: 'tidy-group', tidyGroup: 'Work' });
    assert.deepEqual(
      appState.spaces[0].today.map((t) => t.id),
      ['t1', 't2', 't3', 't4']
    );
    assert.equal(appState.spaces[0].today[2].tidyGroup, 'Work');

    // Containers cannot be moved into today-head or today
    sandbox.moveSidebarTabByDrop('fld_p', { zone: 'today-head' });
    assert.equal(appState.spaces[0].pinned[0].id, 'fld_p');
    assert.ok(toasts.some((t) => t.includes('Folders and split groups stay in Pinned area')));
  });

  await test('7. Pinned tabs, Folders, Nested Folders, Live Folders, and Pinned Split rows reorder & enforce cycle guard', async () => {
    const code = [
      extractBraceBlock(appJs, 'function clearSidebarDropClasses('),
      extractBraceBlock(appJs, 'function findFolderInNodesRecursive('),
      extractBraceBlock(appJs, 'function findContainerOrTabInNodesRecursive('),
      extractBraceBlock(appJs, 'function isNodeInsideSubtree('),
      extractBraceBlock(appJs, 'function removeNodeFromTreeRecursive('),
      extractBraceBlock(appJs, 'function isOmniSidebarDragEvent('),
      extractBraceBlock(appJs, 'function resolveDraggedSidebarTabId('),
      extractBraceBlock(appJs, 'function wireSidebarDragSource('),
      extractBraceBlock(appJs, 'function moveSidebarTabByDrop('),
      extractBraceBlock(appJs, 'function createPinnedSplitRowElement('),
    ].join('\n\n');

    const appState = {
      activeSpaceId: 'sp_work',
      favoritesByProfile: { work: [] },
      spaces: [
        {
          id: 'sp_work',
          profileId: 'work',
          pinned: [
            {
              id: 'fld_outer',
              type: 'folder',
              title: 'Outer',
              expanded: true,
              children: [
                { id: 'fld_inner', type: 'folder', title: 'Inner', expanded: true, children: [] },
                { id: 'pin_in', type: 'tab', title: 'Inside', url: 'https://inside.example' },
              ],
            },
            {
              id: 'split_1',
              type: 'split',
              panes: [
                { id: 'sp_a', title: 'A', url: 'https://a.example' },
                { id: 'sp_b', title: 'B', url: 'https://b.example' },
              ],
            },
            { id: 'live_1', type: 'live_folder', title: 'Live', children: [] },
            { id: 'pin_top', type: 'tab', title: 'Top Pin', url: 'https://top.example' },
          ],
          today: [],
        },
      ],
    };

    const sidebarEl = createMockElement('aside');
    const rafQueue = [];
    const sandbox = {
      appState,
      splitTabIds: [],
      focusedPaneTabId: null,
      draggingSidebarTabId: null,
      draggingFavoriteTabId: null,
      lastSidebarDragActivityAt: 0,
      els: {
        sidebar: sidebarEl,
        studioSurface: createMockElement('div'),
        splitDropZones: createMockElement('div'),
      },
      UI_ICONS: { close: '<svg/>' },
      cleanHostname: (u) => {
        try { return new URL(u).hostname; } catch { return ''; }
      },
      buildIconMarkup: () => '<span/>',
      getActiveSpace: () => appState.spaces[0],
      openTabContextMenu: () => {},
      recordMruTab: () => {},
      persistSplitStateToSpace: () => {},
      renderFavoritesGrid: () => {},
      renderSidebarLists: () => {},
      syncActiveIndicatorsInPlace: () => {},
      scheduleViewportSync: () => {},
      pushSidebarHoverMeta: () => {},
      refreshOverlayState: () => {},
      scheduleSave: () => {},
      showToast: () => {},
      isArcMaxFeatureActive: () => false,
      sanitizeArcTabTitle: (t) => t,
      maybeTidyPinnedTabTitle: () => {},
      requestAnimationFrame: (cb) => rafQueue.push(cb),
      document: { createElement: (tag) => createMockElement(tag) },
    };
    sandbox.els.splitDropZones.hidden = true;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);

    // Pinned Split row element uses div[role="button"] segments, is draggable, and drops reorder
    const splitEl = sandbox.createPinnedSplitRowElement(appState.spaces[0].pinned[1], appState.spaces[0], null);
    sidebarEl.appendChild(splitEl);
    assert.equal(splitEl.draggable, true);
    assert.equal(splitEl.dataset.tabId, 'split_1');
    assert.equal(splitEl.children[0].tagName, 'DIV', 'split segment uses div[role="button"] for clean dragstart');
    assert.equal(splitEl.children[0].getAttribute('role'), 'button');

    const dtSplit = createDataTransferMock();
    splitEl.dispatchEvent({ type: 'dragstart', dataTransfer: dtSplit });
    while (rafQueue.length) rafQueue.shift()();
    assert.equal(splitEl.classList.contains('dragging'), true);
    assert.equal(dtSplit.getData('application/x-omni-tab-id'), 'split_1');
    splitEl.dispatchEvent({ type: 'dragend' });

    // Drop pin_top before split_1 via splitEl drop handler
    const dtPin = createDataTransferMock();
    dtPin.setData('application/x-omni-tab-id', 'pin_top');
    sandbox.draggingSidebarTabId = 'pin_top';
    splitEl.setRect({ left: 0, top: 40, width: 200, height: 32 });
    splitEl.dispatchEvent({ type: 'dragover', clientY: 44, dataTransfer: dtPin });
    assert.equal(splitEl.classList.contains('drop-before'), true);
    splitEl.dispatchEvent({ type: 'drop', clientY: 44, dataTransfer: dtPin });
    assert.deepEqual(
      appState.spaces[0].pinned.map((n) => n.id),
      ['fld_outer', 'pin_top', 'split_1', 'live_1']
    );

    // Move folder fld_inner out after live_1, then move split_1 inside fld_outer
    sandbox.moveSidebarTabByDrop('fld_inner', { section: 'pinned', id: 'live_1', pos: 'after' });
    assert.deepEqual(
      appState.spaces[0].pinned.map((n) => n.id),
      ['fld_outer', 'pin_top', 'split_1', 'live_1', 'fld_inner']
    );
    sandbox.moveSidebarTabByDrop('split_1', { zone: 'folder-inside', id: 'fld_outer' });
    assert.equal(appState.spaces[0].pinned[0].children.some((c) => c.id === 'split_1'), true);

    // Cycle guard blocks dropping fld_outer into its own child pin_in
    const beforePinned = JSON.stringify(appState.spaces[0].pinned);
    sandbox.moveSidebarTabByDrop('fld_outer', { section: 'pinned', id: 'pin_in', folderId: 'fld_outer', pos: 'after' });
    assert.equal(JSON.stringify(appState.spaces[0].pinned), beforePinned);
  });

  await test('8. isOmniSidebarDragEvent DataTransfer fallback + 650ms active-drag grace window against X11/GTK3 pointermove', async () => {
    const lockSrc = extractBraceBlock(appJs, 'const releaseStaleShellDragLocks = (e) =>');
    const helperSrc = extractBraceBlock(appJs, 'function isOmniSidebarDragEvent(');
    const sandbox = {
      resizing: false,
      resizingDia: false,
      draggingSidebarTabId: 'tab_today_1',
      draggingFavoriteTabId: null,
      lastSidebarDragActivityAt: Date.now(),
      diaState: { width: 320 },
      localStorage: { setItem: () => {} },
      document: { body: { classList: { remove: () => {} } } },
      els: {
        diaResizeHandle: createMockElement('div'),
        splitDropZones: createMockElement('div'),
        splitGutterHandle: createMockElement('div'),
      },
      api: { notifySidebarHoverState: () => {} },
      pushSidebarHoverMeta: () => {},
      scheduleViewportSync: () => {},
      scheduleSave: () => {},
      syncNativeViewportNow: () => {},
      clearSidebarDropClasses: () => {},
      persistSplitStateToSpace: () => {},
      refreshOverlayState: () => {},
    };
    sandbox.els.splitDropZones.hidden = true;
    vm.createContext(sandbox);
    vm.runInContext(`${helperSrc}\n${lockSrc}; this.releaseStaleShellDragLocks = releaseStaleShellDragLocks;`, sandbox);

    // Stray pointermove/mousemove within 650ms active-drag window must NOT wipe drag state
    assert.equal(
      sandbox.releaseStaleShellDragLocks({ type: 'pointermove', isTrusted: true, buttons: 0 }),
      false
    );
    assert.equal(sandbox.draggingSidebarTabId, 'tab_today_1');
    assert.equal(
      sandbox.releaseStaleShellDragLocks({ type: 'mousemove', isTrusted: true, buttons: 0 }),
      false
    );
    assert.equal(sandbox.draggingSidebarTabId, 'tab_today_1');

    // DataTransfer types fallback recognizes active Omni drag even if in-memory var was cleared
    const dt = createDataTransferMock();
    dt.setData('application/x-omni-tab-id', 'tab_today_1');
    sandbox.draggingSidebarTabId = null;
    assert.equal(sandbox.isOmniSidebarDragEvent({ dataTransfer: dt }), true);
    assert.equal(sandbox.isOmniSidebarDragEvent({ dataTransfer: createDataTransferMock() }), false);

    // Stale lock after >650ms idle IS released on pointermove(buttons: 0)
    sandbox.draggingSidebarTabId = 'tab_today_1';
    sandbox.lastSidebarDragActivityAt = Date.now() - 800;
    assert.equal(
      sandbox.releaseStaleShellDragLocks({ type: 'pointermove', isTrusted: true, buttons: 0 }),
      true
    );
    assert.equal(sandbox.draggingSidebarTabId, null);
    assert.equal(sandbox.lastSidebarDragActivityAt, 0);
  });

  await test('9. Main sidebar CSS layout (empty pinned/today hit targets, -webkit-user-drag) and divider/New Tab drop wiring', async () => {
    assert.ok(appJs.includes("els.sidebar?.querySelector?.('.sidebar-divider-row')"), 'divider drop zone must be wired');
    assert.ok(appJs.includes("zone: 'pinned-tail'") && appJs.includes("zone: 'today-head'"), 'divider pinned-tail and New Tab today-head zones must exist');
    assert.ok(appJs.includes("isNodeInsideSubtree(sp?.pinned, draggingSidebarTabId, item.id)"), 'folderRow dragover must guard subtree cycles');
    assert.ok(stylesCss.includes('.pinned-list {\n  flex: 0 0 auto;\n  min-height: 10px;\n}'), 'pinned-list needs non-zero drop height and must not shrink inside sidebar-scroll-area');
    assert.ok(stylesCss.includes('.today-list {\n  flex: 1 0 auto;\n  min-height: 44px;\n}'), 'today-list must flex-grow for empty space drops');
    assert.ok(
      /\.sidebar-divider-row\s*\{[^}]*flex-shrink:\s*0;/.test(stylesCss) &&
        /\.tab-row,\s*\.folder-row,\s*\.new-tab-row\s*\{[^}]*flex-shrink:\s*0;/.test(stylesCss) &&
        /\.folder-wrap\s*\{[^}]*flex-shrink:\s*0;/.test(stylesCss) &&
        /\.folder-children-shell\s*\{[^}]*flex-shrink:\s*0;/.test(stylesCss) &&
        /\.folder-collapsed-peek-list\s*\{[^}]*flex-shrink:\s*0;/.test(stylesCss),
      'sidebar rows, divider, and folder accordions must set flex-shrink: 0 to prevent overlap over Today Tabs'
    );
    assert.ok(
      /\.pinned-list\s*\{[^}]*flex:\s*0\s+0\s+auto;/.test(spatialCss) &&
        /\.sidebar-divider-row\s*\{[^}]*flex-shrink:\s*0;/.test(spatialCss) &&
        /\.folder-children\s*\{[^}]*flex-shrink:\s*0;/.test(spatialCss),
      'spatial_shell.css pinned-list, divider, and folder-children must not shrink'
    );
    assert.ok(stylesCss.includes('.tab-row[draggable="true"],\n.folder-row[draggable="true"],\n.joined-split-row[draggable="true"]'), 'all sidebar draggable rows must set -webkit-user-drag: element');
    assert.ok(stylesCss.includes('.joined-split-row.drop-before::before') && stylesCss.includes('.sidebar-divider-row.drop-after::after'), 'split row and divider drop indicators must be styled');
    assert.ok(stylesCss.includes('overflow: visible;') && stylesCss.includes('position: relative;'), '.joined-split-row must allow drop indicator pseudo-elements');
  });

  await test('10. Workspace window (live tabs + pinned/folders + space today) C++, Electron WorkspaceWindowManager, CSS & staged parity', async () => {
    const {
      WorkspaceWindowManager,
      reorderListByIdsOrIndices,
      reorderSpaceItemInSpace,
    } = require(path.join(ROOT, 'app/src/workspace_window_manager.js'));

    // Live WorkspaceWindowManager handleAction reorder-tabs test
    const pushed = [];
    const mgr = new WorkspaceWindowManager({ getSpacesSummary: () => [{ id: 'sp1', name: 'Work' }] });
    const rec = {
      id: 'ws_1',
      spaceId: 'sp1',
      profileId: 'work',
      partition: 'persist:work',
      sidebarCollapsed: false,
      sidebarWidth: 244,
      isFullscreen: false,
      activeTabId: 'wt_1',
      dtMode: 'closed',
      dtSize: 240,
      win: {
        isDestroyed: () => false,
        webContents: { send: (ch, p) => pushed.push({ ch, p }) },
      },
      tabs: [
        { id: 'wt_1', title: 'One', url: 'https://one.example' },
        { id: 'wt_2', title: 'Two', url: 'https://two.example' },
        { id: 'wt_3', title: 'Three', url: 'https://three.example' },
      ],
    };
    mgr.windows.set('ws_1', rec);
    const res = await mgr.handleAction({
      windowId: 'ws_1',
      action: 'reorder-tabs',
      fromId: 'wt_1',
      toId: 'wt_3',
      pos: 'after',
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.tabs.map((t) => t.id), ['wt_2', 'wt_3', 'wt_1']);
    assert.equal(pushed.length, 1);

    // Pure reorderSpaceItemInSpace test (including folder-inside & cycle guard)
    const spaceObj = {
      id: 'sp1',
      pinned: [
        { id: 'wf_1', type: 'folder', title: 'F1', expanded: false, children: [{ id: 'wp_in', type: 'tab', title: 'In', url: 'https://in.example' }] },
        { id: 'wp_1', type: 'tab', title: 'P1', url: 'https://p1.example' },
      ],
      today: [{ id: 'wtod_1', title: 'T1', url: 'https://t1.example' }],
    };
    assert.equal(reorderSpaceItemInSpace(spaceObj, { draggedId: 'wp_1', targetId: 'wf_1', zone: 'folder-inside' }), true);
    assert.deepEqual(spaceObj.pinned[0].children.map((c) => c.id), ['wp_in', 'wp_1']);
    assert.equal(reorderSpaceItemInSpace(spaceObj, { draggedId: 'wf_1', targetId: 'wp_1', zone: 'folder-inside' }), false, 'cycle blocked');
    assert.equal(reorderSpaceItemInSpace(spaceObj, { draggedId: 'wtod_1', targetId: 'wf_1', pos: 'before' }), true);
    assert.equal(spaceObj.pinned[0].id, 'wtod_1');

    // Check HTML / C++ / CSS / main.js / staged parity
    assert.ok(workspaceHtml.includes('reorderWsTabs(') && workspaceHtml.includes("act('reorder-space-item'"));
    assert.ok(spatialCss.includes('.tab-row[draggable="true"]') && spatialCss.includes('.folder-row.drop-inside'));
    assert.ok(controllerCc.includes('action == "reorder-tabs"') && controllerCc.includes('MoveWebContentsAt('));
    assert.ok(controllerCc.includes('action == "reorder-space-item"') && controllerCc.includes('SendOmniCommand("sync-space-state")'));
    assert.ok(mainJs.includes('onReorderFavorites:') && mainJs.includes('onReorderSpaceItem:'));
    assert.equal(stagedAppJs, appJs, 'Staged app.js must match app/src/renderer/app.js');
    assert.equal(stagedStylesCss, stylesCss, 'Staged styles.css must match app/src/renderer/styles.css');
    assert.equal(stagedSpatialCss, spatialCss, 'Staged spatial_shell.css must match app/src/renderer/spatial_shell.css');
    assert.ok(
      stagedWorkspaceHtml.includes('reorderWsTabs(') &&
        stagedWorkspaceHtml.includes("act('reorder-space-item'") &&
        stagedWorkspaceHtml.includes('isWsNodeInsideSubtree('),
      'Staged omni_workspace.html must include Workspace tab & space-item DND handlers'
    );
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
