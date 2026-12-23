#!/usr/bin/env node
'use strict';

/**
 * Unit & Cross-Platform Integration Tests for Zen Browser-Style Split View:
 *   1. SplitEngine tree building (`vsep`, `hsep`, `grid` for 2, 3, 4 panes).
 *   2. Exact pixel layout (`computeLayoutRects`) with zero pane overlap and 6px gutters.
 *   3. Multi-gutter drag resizing (`resizeSplitter`) + min-percent clamp + `equalizeNode`/`equalizeTree`.
 *   4. Interactive `splitIntoLeaf` (left/right/top/bottom, capped at 4 panes), `removeLeaf` (4->3->2->1),
 *      `swapLeaves`, `rearrangeLeaf` (center swap + edge sub-split), and `calculateHoverSide`.
 *   5. `serializeTree` / `deserializeTree` round-trip and `fromLegacySplit` migration.
 *   6. Source wiring across Renderer (`index.html`, `styles.css`, `app.js`), Electron (`main.js`),
 *      macOS Native C++ (`omni_shell_controller.{h,cc}`), and WebUI resource table.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const SplitEngine = require('../app/src/split_layout_engine');

const ROOT = path.resolve(__dirname, '..');

function rectsOverlap(a, b) {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

// 1. 2-pane vsep & hsep layouts
{
  const tCol = SplitEngine.buildLayoutTree(['t1', 't2'], 'vsep');
  assert.equal(tCol.orient, 'vertical');
  assert.deepEqual(SplitEngine.collectLeafTabIds(tCol), ['t1', 't2']);
  assert.equal(SplitEngine.inferGridType(tCol), 'vsep');
  const legCol = SplitEngine.getLegacyRatioAndOrientation(tCol);
  assert.equal(legCol.orientation, 'horizontal');
  assert.equal(Math.round(legCol.ratio * 100), 50);

  const bounds = { x: 0, y: 0, width: 1006, height: 600 };
  const layoutCol = SplitEngine.computeLayoutRects(tCol, bounds, 6);
  assert.equal(layoutCol.panes.length, 2);
  assert.equal(layoutCol.gutters.length, 1);
  assert.equal(layoutCol.panes[0].width, 500);
  assert.equal(layoutCol.panes[1].x, 506);
  assert.equal(layoutCol.panes[1].width, 500);
  assert.equal(rectsOverlap(layoutCol.panes[0], layoutCol.panes[1]), false);

  const tRow = SplitEngine.buildLayoutTree(['t1', 't2'], 'hsep');
  assert.equal(tRow.orient, 'horizontal');
  assert.equal(SplitEngine.inferGridType(tRow), 'hsep');
  assert.equal(SplitEngine.getLegacyRatioAndOrientation(tRow).orientation, 'vertical');
  const layoutRow = SplitEngine.computeLayoutRects(tRow, { x: 0, y: 0, width: 1000, height: 606 }, 6);
  assert.equal(layoutRow.panes[0].height, 300);
  assert.equal(layoutRow.panes[1].y, 306);
  assert.equal(layoutRow.panes[1].height, 300);
}

// 2. 3-pane & 4-pane Zen Grid layouts (zero overlap, all panes fit bounds)
{
  const bounds = { x: 20, y: 10, width: 1200, height: 800 };
  const t3 = SplitEngine.buildLayoutTree(['a', 'b', 'c'], 'grid');
  assert.deepEqual(SplitEngine.collectLeafTabIds(t3), ['a', 'b', 'c']);
  assert.equal(SplitEngine.inferGridType(t3), 'grid');
  const r3 = SplitEngine.computeLayoutRects(t3, bounds, 6);
  assert.equal(r3.panes.length, 3);
  assert.equal(r3.gutters.length, 2);
  for (let i = 0; i < r3.panes.length; i += 1) {
    for (let j = i + 1; j < r3.panes.length; j += 1) {
      assert.equal(rectsOverlap(r3.panes[i], r3.panes[j]), false, `panes ${i} and ${j} overlap`);
    }
  }
  const pa = r3.panes.find((p) => p.tabId === 'a');
  const pb = r3.panes.find((p) => p.tabId === 'b');
  const pc = r3.panes.find((p) => p.tabId === 'c');
  assert.equal(pa.height, 800);
  assert.ok(pb.x > pa.x + pa.width);
  assert.ok(pc.y > pb.y + pb.height);

  const t4 = SplitEngine.buildLayoutTree(['a', 'b', 'c', 'd', 'e'], 'grid');
  assert.deepEqual(SplitEngine.collectLeafTabIds(t4), ['a', 'b', 'c', 'd', 'e']);
  const r4 = SplitEngine.computeLayoutRects(t4, bounds, 6);
  assert.equal(r4.panes.length, 5);
  assert.equal(r4.gutters.length, 4);
  for (let i = 0; i < r4.panes.length; i += 1) {
    for (let j = i + 1; j < r4.panes.length; j += 1) {
      assert.equal(rectsOverlap(r4.panes[i], r4.panes[j]), false, `5-pane ${i} and ${j} overlap`);
    }
  }
}

// 3. Resize splitter, min-percent clamp, equalizeNode, equalizeTree
{
  const t2 = SplitEngine.buildLayoutTree(['t1', 't2'], 'vsep');
  const resized = SplitEngine.resizeSplitter(t2, [], 0, 20, SplitEngine.DEFAULT_MIN_PERCENT);
  assert.equal(Math.round(resized.sizes[0]), 70);
  assert.equal(Math.round(resized.sizes[1]), 30);

  const clampedMax = SplitEngine.resizeSplitter(t2, [], 0, 90, 15);
  assert.equal(Math.round(clampedMax.sizes[0]), 85);
  assert.equal(Math.round(clampedMax.sizes[1]), 15);

  const eq = SplitEngine.equalizeNode(clampedMax, []);
  assert.equal(Math.round(eq.sizes[0]), 50);
  assert.equal(Math.round(eq.sizes[1]), 50);

  const t3 = SplitEngine.buildLayoutTree(['a', 'b', 'c'], 'grid');
  const nestedResized = SplitEngine.resizeSplitter(t3, [1], 0, -15, 15);
  assert.equal(Math.round(nestedResized.children[1].sizes[0]), 35);
  const fullEq = SplitEngine.equalizeTree(nestedResized);
  assert.equal(Math.round(fullEq.children[1].sizes[0]), 50);
  assert.equal(Math.round(fullEq.children[1].sizes[1]), 50);
}

// 4. splitIntoLeaf (unlimited panes), removeLeaf, swapLeaves, rearrangeLeaf, calculateHoverSide
{
  let tree = SplitEngine.buildLayoutTree(['t1', 't2'], 'vsep');
  tree = SplitEngine.splitIntoLeaf(tree, 't2', 't3', 'bottom', 0.5);
  assert.deepEqual(SplitEngine.collectLeafTabIds(tree), ['t1', 't2', 't3']);
  tree = SplitEngine.splitIntoLeaf(tree, 't1', 't4', 'top', 0.5);
  assert.deepEqual(SplitEngine.collectLeafTabIds(tree), ['t4', 't1', 't2', 't3']);
  // No hard 4-pane cap: 5th and 6th panes split cleanly
  tree = SplitEngine.splitIntoLeaf(tree, 't4', 't5', 'right', 0.5);
  assert.equal(SplitEngine.collectLeafTabIds(tree).length, 5);
  tree = SplitEngine.splitIntoLeaf(tree, 't3', 't6', 'left', 0.5);
  assert.equal(SplitEngine.collectLeafTabIds(tree).length, 6);
  tree = SplitEngine.removeLeaf(tree, 't6');
  tree = SplitEngine.removeLeaf(tree, 't5');
  assert.deepEqual(SplitEngine.collectLeafTabIds(tree), ['t4', 't1', 't2', 't3']);

  const swapped = SplitEngine.swapLeaves(tree, 't1', 't3');
  assert.deepEqual(SplitEngine.collectLeafTabIds(swapped), ['t4', 't3', 't2', 't1']);

  const rearrangedCenter = SplitEngine.rearrangeLeaf(swapped, 't4', 't2', 'center');
  assert.deepEqual(SplitEngine.collectLeafTabIds(rearrangedCenter), ['t2', 't3', 't4', 't1']);

  const rearrangedEdge = SplitEngine.rearrangeLeaf(rearrangedCenter, 't4', 't1', 'left');
  const idsAfterEdge = SplitEngine.collectLeafTabIds(rearrangedEdge);
  assert.equal(idsAfterEdge.length, 4);
  assert.ok(idsAfterEdge.indexOf('t4') < idsAfterEdge.indexOf('t1'));

  const pruned3 = SplitEngine.removeLeaf(tree, 't4');
  assert.deepEqual(SplitEngine.collectLeafTabIds(pruned3), ['t1', 't2', 't3']);
  const pruned2 = SplitEngine.removeLeaf(pruned3, 't2');
  assert.deepEqual(SplitEngine.collectLeafTabIds(pruned2), ['t1', 't3']);
  const pruned1 = SplitEngine.removeLeaf(pruned2, 't3');
  assert.equal(pruned1.type, 'leaf');
  assert.equal(pruned1.tabId, 't1');

  const cardRect = { left: 100, top: 100, width: 400, height: 300 };
  assert.equal(SplitEngine.calculateHoverSide(300, 250, cardRect, 24), 'center');
  assert.equal(SplitEngine.calculateHoverSide(110, 250, cardRect, 24), 'left');
  assert.equal(SplitEngine.calculateHoverSide(490, 250, cardRect, 24), 'right');
  assert.equal(SplitEngine.calculateHoverSide(300, 110, cardRect, 24), 'top');
  assert.equal(SplitEngine.calculateHoverSide(300, 390, cardRect, 24), 'bottom');
}

// 4b. Unlimited Auto Grid (5, 6, 8, 9, 12 panes), all 6 presets, adaptive resize & soft bounds
{
  const ultraBounds = { x: 0, y: 0, width: 3840, height: 1440 };
  for (const count of [2, 3, 4, 5, 6, 8, 9, 12]) {
    const ids = Array.from({ length: count }, (_, i) => `u${i + 1}`);
    const t = SplitEngine.buildLayoutTree(ids, 'grid');
    assert.equal(SplitEngine.collectLeafTabIds(t).length, count, `grid must keep all ${count} panes`);
    const layout = SplitEngine.computeLayoutRects(t, ultraBounds, 6);
    assert.equal(layout.panes.length, count);
    for (let i = 0; i < layout.panes.length; i += 1) {
      for (let j = i + 1; j < layout.panes.length; j += 1) {
        assert.equal(rectsOverlap(layout.panes[i], layout.panes[j]), false, `N=${count} overlap`);
      }
    }
    const fit = SplitEngine.canFitSplitLayout(t, ultraBounds);
    assert.equal(fit.fits, true, `N=${count} must fit ultrawide 3840x1440`);
  }

  for (const preset of ['vsep', 'hsep', 'grid', 'master-stack', 'center-focus', 'top-stage']) {
    const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
    const t = SplitEngine.buildLayoutTree(ids, preset);
    assert.equal(SplitEngine.inferGridType(t), preset, `inferGridType must preserve ${preset}`);
    assert.deepEqual([...SplitEngine.collectLeafTabIds(t)].sort(), [...ids].sort());
    if (preset === 'center-focus') {
      assert.equal(t.children[1].type, 'leaf');
      assert.equal(t.children[1].tabId, 'p1', 'center-focus must place first pane in center column');
    }
    const rt = SplitEngine.deserializeTree(JSON.parse(JSON.stringify(SplitEngine.serializeTree(t))));
    assert.equal(SplitEngine.inferGridType(rt), preset, `deserialize must preserve ${preset}`);
    const layout = SplitEngine.computeLayoutRects(t, ultraBounds, 6);
    assert.equal(layout.panes.length, 6);
  }

  // Adaptive resize min-percent works on 6 columns (100/6 ~ 16.67%, adaptiveMin ~ 10.4%)
  const t6Col = SplitEngine.buildLayoutTree(['c1', 'c2', 'c3', 'c4', 'c5', 'c6'], 'vsep');
  const resized6 = SplitEngine.resizeSplitter(t6Col, [], 0, -5, 15);
  assert.ok(resized6.sizes[0] < 16 && resized6.sizes[0] >= 10, `adaptive resize failed: ${resized6.sizes[0]}`);

  // Soft bounds: narrow window (640x480 cannot fit 3x3 at min 220x160px) vs ultrawide
  const narrow = { x: 0, y: 0, width: 640, height: 480 };
  const t9 = SplitEngine.buildLayoutTree(['1', '2', '3', '4', '5', '6', '7', '8', '9'], 'grid');
  assert.equal(SplitEngine.canFitSplitLayout(t9, narrow).fits, false);
  const t16 = SplitEngine.buildLayoutTree(Array.from({ length: 16 }, (_, i) => `k${i}`), 'grid');
  assert.equal(SplitEngine.canFitSplitLayout(t16, { x: 0, y: 0, width: 800, height: 600 }).fits, false);
  assert.ok(SplitEngine.computeMaxPanesForBounds(ultraBounds) > SplitEngine.computeMaxPanesForBounds(narrow));
  assert.equal(SplitEngine.MAX_SPLIT_PANES, Infinity);
}

// 5. Serialize/Deserialize round-trip & fromLegacySplit
{
  const legacyVert = SplitEngine.fromLegacySplit(['a', 'b'], 'vertical', 0.35);
  assert.equal(legacyVert.orient, 'horizontal');
  assert.equal(Math.round(legacyVert.sizes[0]), 35);
  const serialized = JSON.parse(JSON.stringify(SplitEngine.serializeTree(legacyVert)));
  const restored = SplitEngine.deserializeTree(serialized, new Set(['a', 'b']));
  assert.deepEqual(SplitEngine.collectLeafTabIds(restored), ['a', 'b']);
  const prunedBySet = SplitEngine.deserializeTree(serialized, new Set(['b']));
  assert.equal(prunedBySet.type, 'leaf');
  assert.equal(prunedBySet.tabId, 'b');
}

// 6. Cross-platform wiring checks
{
  const html = fs.readFileSync(path.join(ROOT, 'app/src/renderer/index.html'), 'utf8');
  for (const id of [
    'btn-split-layout-cols',
    'btn-split-layout-rows',
    'btn-split-layout-grid',
    'btn-split-layout-more',
    'split-layout-popover',
    'split-layout-anchor',
    'btn-split-rearrange',
    'split-gutters-layer',
    'zen-split-dropzone-preview',
    'split-live-status',
    'ctx-add-empty-split',
    'ctx-unsplit-group',
    '../split_layout_engine.js',
  ]) {
    assert.ok(html.includes(id), `index.html missing ${id}`);
  }

  const css = fs.readFileSync(path.join(ROOT, 'app/src/renderer/styles.css'), 'utf8');
  for (const cls of [
    '.web-panes-grid[data-zen-tree="true"]',
    '.split-gutters-layer',
    '.zen-pane-header-container',
    '.zen-split-dropzone-preview',
    '.pane-rearrange-badge',
  ]) {
    assert.ok(css.includes(cls), `styles.css missing ${cls}`);
  }

  const appJs = fs.readFileSync(path.join(ROOT, 'app/src/renderer/app.js'), 'utf8');
  assert.ok(appJs.includes('e.ctrlKey && e.altKey && !e.metaKey && !e.shiftKey'), 'Zen Ctrl+Alt chord missing');
  assert.ok(appJs.includes("case 'focus-split-pane':"), 'focus-split-pane missing in app.js');
  assert.ok(appJs.includes("case 'split-shortcut':"), 'split-shortcut missing in app.js');
  assert.ok(appJs.includes('els.splitLayoutPopover'), 'splitLayoutPopover missing in app.js ALL_POPOVERS');

  const mainJs = fs.readFileSync(path.join(ROOT, 'app/src/main.js'), 'utf8');
  assert.ok(mainJs.includes("require('./split_layout_engine')"), 'SplitEngine missing in main.js');
  assert.ok(mainJs.includes('input.control && input.alt && !input.meta && !input.shift'), 'Ctrl+Alt forwarding missing in main.js');

  const ctrlCc = fs.readFileSync(path.join(ROOT, 'src/brave/browser/ui/omni_shell/omni_shell_controller.cc'), 'utf8');
  assert.ok(ctrlCc.includes('class OmniSplitPaneWebView'), 'OmniSplitPaneWebView missing in C++ controller');
  assert.ok(ctrlCc.includes('DetachWebContentsFromSplitPaneViews'), 'WebContents mutual exclusion helper missing');
  assert.ok(ctrlCc.includes('SetNativeViewCornerRadii'), 'Rounded corner API missing in OmniSplitPaneWebView');
  assert.ok(ctrlCc.includes('kMaxIdleSplitPanePool'), 'kMaxIdleSplitPanePool missing in C++ controller');
  assert.ok(!ctrlCc.includes('active_panes.size() >= 4'), 'hardcoded 4-pane cap must be removed from C++ controller');

  const grd = fs.readFileSync(path.join(ROOT, 'src/brave/components/omni_shell/resources/omni_shell_resources.grd'), 'utf8');
  assert.ok(grd.includes('IDR_OMNI_SPLIT_ENGINE_JS'), 'IDR_OMNI_SPLIT_ENGINE_JS missing in grd');

  const uiCc = fs.readFileSync(path.join(ROOT, 'src/brave/browser/ui/webui/omni_shell/omni_shell_ui.cc'), 'utf8');
  assert.ok(uiCc.includes('split_layout_engine.js'), 'split_layout_engine.js missing in omni_shell_ui.cc');
}

console.log('ALL Zen Split Engine & Cross-Platform Wiring Tests PASSED');
