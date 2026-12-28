// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

(function (globalScope) {
  'use strict';

  const DEFAULT_MIN_PERCENT = 15;
  const MIN_PANE_WIDTH = 220;
  const MIN_PANE_HEIGHT = 160;
  const SOFT_WARN_PANES = 8;
  const MAX_SPLIT_PANES = Infinity;
  const LAYOUT_PRESETS = [
    'vsep',
    'hsep',
    'grid',
    'master-stack',
    'stack-master',
    'center-focus',
    'top-stage',
    'bottom-stage',
  ];

  let splitSeq = 1;
  function nextSplitId() {
    splitSeq += 1;
    return `sp_${splitSeq}`;
  }

  function isSplitNode(node) {
    return Boolean(node && typeof node === 'object' && node.type === 'split' && Array.isArray(node.children));
  }

  function isLeafNode(node) {
    return Boolean(node && typeof node === 'object' && node.type === 'leaf' && typeof node.tabId === 'string' && node.tabId);
  }

  function normalizeSizes(sizes, count) {
    if (count <= 0) return [];
    const raw = Array.isArray(sizes) && sizes.length === count
      ? sizes.map((v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 100 / count))
      : Array(count).fill(100 / count);
    const total = raw.reduce((acc, v) => acc + v, 0) || 100;
    return raw.map((v) => Number(((v / total) * 100).toFixed(4)));
  }

  function cloneTree(tree) {
    if (!tree || typeof tree !== 'object') return null;
    if (isLeafNode(tree)) {
      return { type: 'leaf', tabId: tree.tabId };
    }
    if (isSplitNode(tree)) {
      const children = tree.children.map(cloneTree).filter(Boolean);
      if (children.length === 0) return null;
      const outNode = {
        type: 'split',
        id: String(tree.id || nextSplitId()),
        orient: tree.orient === 'horizontal' ? 'horizontal' : 'vertical',
        sizes: normalizeSizes(tree.sizes, children.length),
        children,
      };
      if (typeof tree.preset === 'string' && LAYOUT_PRESETS.includes(tree.preset)) {
        outNode.preset = tree.preset;
      }
      return outNode;
    }
    return null;
  }

  function collectLeafTabIds(tree, out = [], seen = new Set()) {
    if (!tree || typeof tree !== 'object' || (Number.isFinite(MAX_SPLIT_PANES) && out.length >= MAX_SPLIT_PANES)) {
      return out;
    }
    if (isLeafNode(tree)) {
      if (!seen.has(tree.tabId)) {
        seen.add(tree.tabId);
        out.push(tree.tabId);
      }
      return out;
    }
    if (isSplitNode(tree)) {
      for (const ch of tree.children) {
        if (Number.isFinite(MAX_SPLIT_PANES) && out.length >= MAX_SPLIT_PANES) break;
        collectLeafTabIds(ch, out, seen);
      }
    }
    return out;
  }

  function deserializeTree(raw, validIdSet = null) {
    const seen = new Set();
    const walk = (node, isRoot = false) => {
      if (!node || typeof node !== 'object') return null;
      if (isLeafNode(node)) {
        if (validIdSet && !validIdSet.has(node.tabId)) return null;
        if (seen.has(node.tabId) || (Number.isFinite(MAX_SPLIT_PANES) && seen.size >= MAX_SPLIT_PANES)) return null;
        seen.add(node.tabId);
        return { type: 'leaf', tabId: node.tabId };
      }
      if (isSplitNode(node)) {
        const nextChildren = [];
        const nextRawSizes = [];
        for (let i = 0; i < node.children.length; i += 1) {
          const ch = walk(node.children[i], false);
          if (ch) {
            nextChildren.push(ch);
            const s = Number(node.sizes?.[i]);
            nextRawSizes.push(Number.isFinite(s) && s > 0 ? s : 100 / Math.max(1, node.children.length));
          }
        }
        if (nextChildren.length === 0) return null;
        if (nextChildren.length === 1) return nextChildren[0];
        const outNode = {
          type: 'split',
          id: String(node.id || nextSplitId()),
          orient: node.orient === 'horizontal' ? 'horizontal' : 'vertical',
          sizes: normalizeSizes(nextRawSizes, nextChildren.length),
          children: nextChildren,
        };
        if (isRoot && typeof node.preset === 'string' && LAYOUT_PRESETS.includes(node.preset)) {
          outNode.preset = node.preset;
        }
        return outNode;
      }
      return null;
    };
    return walk(raw, true);
  }

  function serializeTree(tree) {
    return cloneTree(tree);
  }

  function makeSplit(orient, children, sizes = null, preset = null) {
    const node = {
      type: 'split',
      id: nextSplitId(),
      orient: orient === 'horizontal' ? 'horizontal' : 'vertical',
      sizes: normalizeSizes(sizes, children.length),
      children,
    };
    if (typeof preset === 'string' && LAYOUT_PRESETS.includes(preset)) {
      node.preset = preset;
    }
    return node;
  }

  function buildLayoutTree(tabIds, gridType = 'grid') {
    const clean = [];
    const seen = new Set();
    for (const tid of Array.isArray(tabIds) ? tabIds : []) {
      if (typeof tid === 'string' && tid && !seen.has(tid)) {
        seen.add(tid);
        clean.push(tid);
        if (Number.isFinite(MAX_SPLIT_PANES) && clean.length >= MAX_SPLIT_PANES) break;
      }
    }
    if (clean.length === 0) return null;
    if (clean.length === 1) return { type: 'leaf', tabId: clean[0] };

    const leaves = clean.map((tabId) => ({ type: 'leaf', tabId }));
    if (gridType === 'vsep') {
      return makeSplit('vertical', leaves, null, 'vsep');
    }
    if (gridType === 'hsep') {
      return makeSplit('horizontal', leaves, null, 'hsep');
    }
    if (gridType === 'master-stack') {
      if (leaves.length === 2) {
        return makeSplit('vertical', leaves, [60, 40], 'master-stack');
      }
      return makeSplit(
        'vertical',
        [leaves[0], makeSplit('horizontal', leaves.slice(1))],
        [60, 40],
        'master-stack'
      );
    }
    if (gridType === 'stack-master') {
      if (leaves.length === 2) {
        return makeSplit('vertical', leaves, [40, 60], 'stack-master');
      }
      return makeSplit(
        'vertical',
        [makeSplit('horizontal', leaves.slice(0, -1)), leaves[leaves.length - 1]],
        [40, 60],
        'stack-master'
      );
    }
    if (gridType === 'center-focus') {
      if (leaves.length === 2) {
        return makeSplit('vertical', leaves, [50, 50], 'center-focus');
      }
      const mainLeaf = leaves[0];
      const rest = leaves.slice(1);
      const leftLeaves = rest.filter((_leaf, idx) => idx % 2 === 0);
      const rightLeaves = rest.filter((_leaf, idx) => idx % 2 === 1);
      const leftNode = leftLeaves.length > 1 ? makeSplit('horizontal', leftLeaves) : leftLeaves[0];
      const rightNode = rightLeaves.length > 1 ? makeSplit('horizontal', rightLeaves) : rightLeaves[0];
      return makeSplit('vertical', [leftNode, mainLeaf, rightNode], [25, 50, 25], 'center-focus');
    }
    if (gridType === 'top-stage') {
      if (leaves.length === 2) {
        return makeSplit('horizontal', leaves, [62, 38], 'top-stage');
      }
      return makeSplit(
        'horizontal',
        [leaves[0], makeSplit('vertical', leaves.slice(1))],
        [62, 38],
        'top-stage'
      );
    }
    if (gridType === 'bottom-stage') {
      if (leaves.length === 2) {
        return makeSplit('horizontal', leaves, [42, 58], 'bottom-stage');
      }
      return makeSplit(
        'horizontal',
        [makeSplit('vertical', leaves.slice(0, -1)), leaves[leaves.length - 1]],
        [42, 58],
        'bottom-stage'
      );
    }

    // Generalized Auto Grid for any N panes
    if (leaves.length === 2) {
      return makeSplit('vertical', leaves, [50, 50], 'grid');
    }
    if (leaves.length === 3) {
      return makeSplit(
        'vertical',
        [leaves[0], makeSplit('horizontal', [leaves[1], leaves[2]], [50, 50])],
        [50, 50],
        'grid'
      );
    }
    if (leaves.length === 4) {
      return makeSplit(
        'horizontal',
        [
          makeSplit('vertical', [leaves[0], leaves[1]], [50, 50]),
          makeSplit('vertical', [leaves[2], leaves[3]], [50, 50]),
        ],
        [50, 50],
        'grid'
      );
    }
    const cols = Math.ceil(Math.sqrt(leaves.length));
    const rows = Math.ceil(leaves.length / cols);
    const base = Math.floor(leaves.length / rows);
    const rem = leaves.length % rows;
    const rowNodes = [];
    let cursor = 0;
    for (let r = 0; r < rows; r += 1) {
      const count = base + (r < rem ? 1 : 0);
      const slice = leaves.slice(cursor, cursor + count);
      cursor += count;
      rowNodes.push(slice.length > 1 ? makeSplit('vertical', slice) : slice[0]);
    }
    return makeSplit('horizontal', rowNodes, null, 'grid');
  }

  function fromLegacySplit(tabIds, legacyOrientation = 'horizontal', ratio = 0.5) {
    const clean = collectLeafTabIds(buildLayoutTree(tabIds, 'vsep'));
    if (clean.length <= 1) {
      return clean[0] ? { type: 'leaf', tabId: clean[0] } : null;
    }
    if (clean.length === 2) {
      const clamped = Math.min(0.85, Math.max(0.15, Number(ratio) || 0.5));
      const orient = legacyOrientation === 'vertical' ? 'horizontal' : 'vertical';
      return makeSplit(
        orient,
        [{ type: 'leaf', tabId: clean[0] }, { type: 'leaf', tabId: clean[1] }],
        [clamped * 100, (1 - clamped) * 100]
      );
    }
    return buildLayoutTree(clean, legacyOrientation === 'vertical' ? 'hsep' : 'grid');
  }

  function inferGridType(tree) {
    if (!isSplitNode(tree)) return 'grid';
    if (typeof tree.preset === 'string' && LAYOUT_PRESETS.includes(tree.preset)) {
      return tree.preset;
    }
    const allLeaves = tree.children.every((ch) => isLeafNode(ch));
    if (allLeaves) {
      return tree.orient === 'horizontal' ? 'hsep' : 'vsep';
    }
    return 'grid';
  }

  function getLegacyRatioAndOrientation(tree) {
    if (!isSplitNode(tree) || tree.children.length < 2) {
      return { orientation: 'horizontal', ratio: 0.5 };
    }
    const orientation = tree.orient === 'horizontal' ? 'vertical' : 'horizontal';
    const sizes = normalizeSizes(tree.sizes, tree.children.length);
    const ratio = Number(Math.min(0.85, Math.max(0.15, (sizes[0] || 50) / 100)).toFixed(4));
    return { orientation, ratio };
  }

  function computeLayoutRects(tree, bounds, gap = 6) {
    const panes = [];
    const gutters = [];
    if (!tree || !bounds) return { panes, gutters };

    const g = Math.max(0, Math.round(Number(gap) || 0));

    function walk(node, rect, path) {
      if (!node || rect.width <= 0 || rect.height <= 0) return;
      if (isLeafNode(node)) {
        panes.push({
          tabId: node.tabId,
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.max(1, Math.round(rect.width)),
          height: Math.max(1, Math.round(rect.height)),
        });
        return;
      }
      if (!isSplitNode(node) || node.children.length === 0) return;
      if (node.children.length === 1) {
        walk(node.children[0], rect, [...path, 0]);
        return;
      }

      const n = node.children.length;
      const orient = node.orient === 'horizontal' ? 'horizontal' : 'vertical';
      const sizes = normalizeSizes(node.sizes, n);
      const isHoriz = orient === 'horizontal';
      const totalGap = g * (n - 1);
      const totalSpan = Math.max(0, (isHoriz ? rect.height : rect.width) - totalGap);

      let offset = isHoriz ? rect.y : rect.x;
      let consumed = 0;

      for (let i = 0; i < n; i += 1) {
        const isLast = i === n - 1;
        const rawSpan = isLast ? Math.max(0, totalSpan - consumed) : Math.round((totalSpan * sizes[i]) / 100);
        const span = Math.max(0, rawSpan);
        consumed += span;

        const childRect = isHoriz
          ? { x: rect.x, y: offset, width: rect.width, height: span }
          : { x: offset, y: rect.y, width: span, height: rect.height };

        walk(node.children[i], childRect, [...path, i]);

        if (!isLast) {
          const gutterCoord = offset + span;
          gutters.push({
            id: `${node.id || 'sp'}_g${i}_${path.join('-') || 'r'}`,
            path: [...path],
            gridIdx: i,
            orient,
            x: Math.round(isHoriz ? rect.x : gutterCoord),
            y: Math.round(isHoriz ? gutterCoord : rect.y),
            width: Math.max(1, Math.round(isHoriz ? rect.width : g)),
            height: Math.max(1, Math.round(isHoriz ? g : rect.height)),
            nodeBounds: {
              x: Math.round(rect.x),
              y: Math.round(rect.y),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
          });
          offset += span + g;
        }
      }
    }

    walk(
      tree,
      {
        x: Math.round(Number(bounds.x) || 0),
        y: Math.round(Number(bounds.y) || 0),
        width: Math.max(0, Math.round(Number(bounds.width) || 0)),
        height: Math.max(0, Math.round(Number(bounds.height) || 0)),
      },
      []
    );
    return { panes, gutters };
  }

  function findSplitNodeAtPath(root, path) {
    let cur = root;
    for (const idx of Array.isArray(path) ? path : []) {
      if (!isSplitNode(cur) || idx < 0 || idx >= cur.children.length) return null;
      cur = cur.children[idx];
    }
    return isSplitNode(cur) ? cur : null;
  }

  function resizeSplitter(baseTree, path, gridIdx, deltaPercent, minPercent = DEFAULT_MIN_PERCENT) {
    const next = cloneTree(baseTree);
    const node = findSplitNodeAtPath(next, path);
    if (!node) return next;
    const idx = Number(gridIdx);
    if (!Number.isInteger(idx) || idx < 0 || idx + 1 >= node.children.length) return next;

    node.sizes = normalizeSizes(node.sizes, node.children.length);
    const a = node.sizes[idx];
    const b = node.sizes[idx + 1];
    const pairSum = a + b;
    const baseMin = Number(minPercent) || DEFAULT_MIN_PERCENT;
    const adaptiveMin =
      node.children.length >= 4
        ? Math.min(baseMin, Math.max(4, 100 / (node.children.length * 1.6)))
        : baseMin;
    const effMin = Math.min(Math.max(4, adaptiveMin), pairSum * 0.48);
    const nextA = Math.min(pairSum - effMin, Math.max(effMin, a + (Number(deltaPercent) || 0)));
    const nextB = pairSum - nextA;
    node.sizes[idx] = Number(nextA.toFixed(4));
    node.sizes[idx + 1] = Number(nextB.toFixed(4));
    return next;
  }

  function equalizeNode(tree, path) {
    const next = cloneTree(tree);
    const node = findSplitNodeAtPath(next, path);
    if (!node || node.children.length === 0) return next;
    node.sizes = normalizeSizes(null, node.children.length);
    return next;
  }

  function equalizeTree(tree) {
    const next = cloneTree(tree);
    function walk(node) {
      if (!isSplitNode(node)) return;
      node.sizes = normalizeSizes(null, node.children.length);
      for (const ch of node.children) walk(ch);
    }
    walk(next);
    return next;
  }

  function removeLeaf(tree, tabId) {
    if (!tree || !tabId) return cloneTree(tree);
    if (isLeafNode(tree)) {
      return tree.tabId === tabId ? null : { type: 'leaf', tabId: tree.tabId };
    }
    if (!isSplitNode(tree)) return null;

    const keptChildren = [];
    const keptSizes = [];
    const normSizes = normalizeSizes(tree.sizes, tree.children.length);
    for (let i = 0; i < tree.children.length; i += 1) {
      const pruned = removeLeaf(tree.children[i], tabId);
      if (pruned) {
        keptChildren.push(pruned);
        keptSizes.push(normSizes[i]);
      }
    }
    if (keptChildren.length === 0) return null;
    if (keptChildren.length === 1) return keptChildren[0];
    return {
      type: 'split',
      id: String(tree.id || nextSplitId()),
      orient: tree.orient === 'horizontal' ? 'horizontal' : 'vertical',
      sizes: normalizeSizes(keptSizes, keptChildren.length),
      children: keptChildren,
    };
  }

  function splitIntoLeaf(tree, targetTabId, newTabId, side = 'right', ratio = 0.5) {
    if (!newTabId) return cloneTree(tree);
    const pruned = targetTabId === newTabId ? cloneTree(tree) : removeLeaf(tree, newTabId);
    if (!pruned) return { type: 'leaf', tabId: newTabId };

    const curIds = collectLeafTabIds(pruned);
    if (Number.isFinite(MAX_SPLIT_PANES) && curIds.length >= MAX_SPLIT_PANES) {
      return pruned;
    }

    const cleanSide = ['left', 'right', 'top', 'bottom'].includes(side) ? side : 'right';
    const orient = cleanSide === 'top' || cleanSide === 'bottom' ? 'horizontal' : 'vertical';
    const newFirst = cleanSide === 'left' || cleanSide === 'top';
    const clamped = Math.min(0.85, Math.max(0.15, Number(ratio) || 0.5));
    const newLeaf = { type: 'leaf', tabId: newTabId };

    let inserted = false;
    function walk(node) {
      if (isLeafNode(node)) {
        if (targetTabId && node.tabId === targetTabId && node.tabId !== newTabId) {
          inserted = true;
          const children = newFirst ? [newLeaf, cloneTree(node)] : [cloneTree(node), newLeaf];
          const sizes = newFirst
            ? [clamped * 100, (1 - clamped) * 100]
            : [(1 - clamped) * 100, clamped * 100];
          return makeSplit(orient, children, sizes);
        }
        return cloneTree(node);
      }
      if (isSplitNode(node)) {
        const nextNode = {
          ...node,
          sizes: [...node.sizes],
          children: node.children.map(walk),
        };
        delete nextNode.preset;
        return nextNode;
      }
      return null;
    }

    const result = walk(pruned);
    if (inserted) return result;
    const fallbackChildren = newFirst ? [newLeaf, result] : [result, newLeaf];
    const fallbackSizes = newFirst ? [50, 50] : [50, 50];
    return makeSplit(orient, fallbackChildren, fallbackSizes);
  }

  function swapLeaves(tree, tabIdA, tabIdB) {
    if (!tree || !tabIdA || !tabIdB || tabIdA === tabIdB) return cloneTree(tree);
    function walk(node) {
      if (isLeafNode(node)) {
        if (node.tabId === tabIdA) return { type: 'leaf', tabId: tabIdB };
        if (node.tabId === tabIdB) return { type: 'leaf', tabId: tabIdA };
        return { type: 'leaf', tabId: node.tabId };
      }
      if (isSplitNode(node)) {
        return {
          type: 'split',
          id: String(node.id || nextSplitId()),
          orient: node.orient === 'horizontal' ? 'horizontal' : 'vertical',
          sizes: normalizeSizes(node.sizes, node.children.length),
          children: node.children.map(walk),
        };
      }
      return null;
    }
    return walk(tree);
  }

  function rearrangeLeaf(tree, srcTabId, targetTabId, side = 'center') {
    if (!tree || !srcTabId || !targetTabId || srcTabId === targetTabId) return cloneTree(tree);
    const cleanSide = ['left', 'right', 'top', 'bottom', 'center'].includes(side) ? side : 'center';
    if (cleanSide === 'center') {
      return swapLeaves(tree, srcTabId, targetTabId);
    }
    const withoutSrc = removeLeaf(tree, srcTabId);
    if (!withoutSrc) return { type: 'leaf', tabId: srcTabId };
    const nextTree = splitIntoLeaf(withoutSrc, targetTabId, srcTabId, cleanSide, 0.5);
    if (nextTree && typeof nextTree === 'object') delete nextTree.preset;
    return nextTree;
  }

  function canFitSplitLayout(
    tree,
    bounds,
    { minWidth = MIN_PANE_WIDTH, minHeight = MIN_PANE_HEIGHT, gap = 6 } = {}
  ) {
    const paneCount = collectLeafTabIds(tree).length;
    if (!tree || !bounds || !(bounds.width > 0) || !(bounds.height > 0)) {
      return {
        fits: true,
        minPaneWidth: bounds?.width || 0,
        minPaneHeight: bounds?.height || 0,
        paneCount,
      };
    }
    const { panes } = computeLayoutRects(tree, bounds, gap);
    if (!panes.length) {
      return { fits: true, minPaneWidth: 0, minPaneHeight: 0, paneCount };
    }
    const minPaneWidth = Math.min(...panes.map((p) => p.width));
    const minPaneHeight = Math.min(...panes.map((p) => p.height));
    return {
      fits: minPaneWidth >= minWidth && minPaneHeight >= minHeight,
      minPaneWidth,
      minPaneHeight,
      paneCount: panes.length,
    };
  }

  function computeMaxPanesForBounds(
    bounds,
    { minWidth = MIN_PANE_WIDTH, minHeight = MIN_PANE_HEIGHT, gap = 6 } = {}
  ) {
    if (!bounds || !(bounds.width > 0) || !(bounds.height > 0)) return Infinity;
    const maxCols = Math.max(1, Math.floor((bounds.width + gap) / (minWidth + gap)));
    const maxRows = Math.max(1, Math.floor((bounds.height + gap) / (minHeight + gap)));
    return Math.max(2, maxCols * maxRows);
  }

  function calculateHoverSide(clientX, clientY, rect, edgePercent = 24) {
    if (!rect || rect.width <= 0 || rect.height <= 0) return 'center';
    const rx = (clientX - rect.left) / rect.width;
    const ry = (clientY - rect.top) / rect.height;
    const t = Math.min(0.45, Math.max(0.08, (Number(edgePercent) || 24) / 100));
    const edges = [];
    if (rx <= t) edges.push({ side: 'left', dist: rx });
    if (1 - rx <= t) edges.push({ side: 'right', dist: 1 - rx });
    if (ry <= t) edges.push({ side: 'top', dist: ry });
    if (1 - ry <= t) edges.push({ side: 'bottom', dist: 1 - ry });
    if (edges.length === 0) return 'center';
    edges.sort((a, b) => a.dist - b.dist);
    return edges[0].side;
  }

  const api = {
    DEFAULT_MIN_PERCENT,
    MIN_PANE_WIDTH,
    MIN_PANE_HEIGHT,
    SOFT_WARN_PANES,
    MAX_SPLIT_PANES,
    LAYOUT_PRESETS,
    cloneTree,
    collectLeafTabIds,
    deserializeTree,
    serializeTree,
    fromLegacySplit,
    buildLayoutTree,
    inferGridType,
    getLegacyRatioAndOrientation,
    computeLayoutRects,
    resizeSplitter,
    equalizeNode,
    equalizeTree,
    splitIntoLeaf,
    removeLeaf,
    swapLeaves,
    rearrangeLeaf,
    calculateHoverSide,
    canFitSplitLayout,
    computeMaxPanesForBounds,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (globalScope && typeof globalScope === 'object') {
    globalScope.__omniSplitEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : this);
