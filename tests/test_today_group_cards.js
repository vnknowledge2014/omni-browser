#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const appJs = read('app/src/renderer/app.js');
const stagedAppJs = read('src/brave/components/omni_shell/resources/staged/app.js');
const stylesCss = read('app/src/renderer/styles.css');
const stagedStylesCss = read('src/brave/components/omni_shell/resources/staged/styles.css');
const indexHtml = read('app/src/renderer/index.html');
const stagedIndexHtml = read('src/brave/components/omni_shell/resources/staged/index.html');

function extractFunction(src, name) {
  const marker = `function ${name}(`;
  const idx = src.indexOf(marker);
  assert.notStrictEqual(idx, -1, `Missing function ${name}`);
  const pStart = src.indexOf('(', idx);
  let pDepth = 0;
  let pEnd = -1;
  for (let i = pStart; i < src.length; i += 1) {
    if (src[i] === '(') pDepth += 1;
    else if (src[i] === ')') {
      pDepth -= 1;
      if (pDepth === 0) {
        pEnd = i;
        break;
      }
    }
  }
  const bStart = src.indexOf('{', pEnd + 1);
  let depth = 0;
  for (let i = bStart; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(idx, i + 1);
    }
  }
  throw new Error(`Unbalanced braces in ${name}`);
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test('Staged WebUI parity (app.js, styles.css) and staged index.html includes Group Card menu items', () => {
  assert.strictEqual(appJs, stagedAppJs);
  assert.strictEqual(stylesCss, stagedStylesCss);
  for (const id of ['ctx-group-new', 'ctx-group-add', 'ctx-group-remove']) {
    assert(stagedIndexHtml.includes(`id="${id}"`), `staged index.html missing #${id}`);
  }
});

test('Context menu & CSS define Dia/Comet Today Group Cards and collapsed preview parity', () => {
  for (const id of ['ctx-group-new', 'ctx-group-add', 'ctx-group-remove']) {
    assert(indexHtml.includes(`id="${id}"`), `index.html missing #${id}`);
  }
  for (const sel of [
    '.today-group-card',
    '.today-group-header',
    '.today-group-body',
    '.today-group-color-btn',
    '.group-collapsed-preview',
    '.folder-collapsed-preview',
    '[data-group-color="amber"]',
    '[data-group-color="violet"]',
    '[data-group-color="emerald"]',
  ]) {
    assert(stylesCss.includes(sel), `styles.css missing ${sel}`);
  }
  assert(appJs.includes('folderOutline:'), 'UI_ICONS missing folderOutline');
  assert(appJs.includes("case 'group-today-tabs':"), 'onCommand missing group-today-tabs');
  assert(appJs.includes('syncFolderCollapsedPreview();'), 'Pinned Folder missing collapsed favicon preview');
  assert(!appJs.includes("const g = t.tidyGroup || 'Other';\n        countsByGroup.set"), 'Standalone tabs must NOT be forced into Other');
});

test('VM: group helpers support standalone + group cards, rename, color cycle, remove, reorder, and immediate flush', () => {
  const sp = {
    id: 'sp1',
    today: [
      { id: 't1', title: 'Stripe', url: 'https://stripe.com' },
      { id: 't2', title: 'HN', url: 'https://news.ycombinator.com' },
      { id: 't3', title: 'Notion', url: 'https://notion.so', tidyGroup: 'Project Ask' },
      { id: 't4', title: 'Docs', url: 'https://docs.rs', tidyGroup: 'Project Ask' },
      { id: 't5', title: 'Spotify', url: 'https://open.spotify.com', tidyGroup: 'Daily' },
    ],
    collapsedTidyGroups: {},
    todayGroupMeta: { 'Project Ask': { color: 'neutral' }, Daily: { color: 'amber' } },
  };
  let saves = 0;
  let flushes = 0;
  let renders = 0;
  const ctx = {
    GROUP_CARD_COLORS: ['neutral', 'amber', 'rose', 'violet', 'blue', 'emerald'],
    pendingEditGroupCardName: '',
    getActiveSpace: () => sp,
    categorizeTodayTab: () => 'Web & Search',
    cleanHostname: (u) => u,
    renderSidebarLists: () => { renders += 1; },
    scheduleSave: () => { saves += 1; },
    flushPendingSave: () => { flushes += 1; },
    Set,
    Array,
    Object,
    String,
    Boolean,
  };
  const code = [
    extractFunction(appJs, 'getExistingTodayGroupNames'),
    extractFunction(appJs, 'setTodayGroupCollapsed'),
    extractFunction(appJs, 'cycleTodayGroupColor'),
    extractFunction(appJs, 'renameTodayGroup'),
    extractFunction(appJs, 'createTodayGroupFromTabs'),
    extractFunction(appJs, 'addTabsToTodayGroup'),
    extractFunction(appJs, 'removeTabsFromTodayGroup'),
    extractFunction(appJs, 'reorderTodayGroupByDrop'),
  ].join('\n');
  vm.runInNewContext(code, ctx);

  // Standalone tabs remain ungrouped
  assert.deepStrictEqual(Array.from(ctx.getExistingTodayGroupNames(sp)), ['Project Ask', 'Daily']);
  assert.strictEqual(sp.today[0].tidyGroup, undefined);

  // Color cycle
  assert.strictEqual(ctx.cycleTodayGroupColor(sp, 'Project Ask'), 'amber');
  assert.strictEqual(sp.todayGroupMeta['Project Ask'].color, 'amber');

  // Collapse persists
  ctx.setTodayGroupCollapsed(sp, 'Daily', true);
  assert.strictEqual(sp.collapsedTidyGroups.Daily, true);

  // Rename preserves collapsed state and color metadata
  assert.strictEqual(ctx.renameTodayGroup(sp, 'Daily', 'Reading list'), true);
  assert.strictEqual(sp.collapsedTidyGroups['Reading list'], true);
  assert.strictEqual(sp.collapsedTidyGroups.Daily, undefined);
  assert.strictEqual(sp.todayGroupMeta['Reading list'].color, 'amber');

  // Create group from selected tabs
  const created = ctx.createTodayGroupFromTabs(['t1', 't2'], 'Payments', 'violet');
  assert.strictEqual(created, 'Payments');
  assert.strictEqual(sp.today[0].tidyGroup, 'Payments');
  assert.strictEqual(sp.todayGroupMeta.Payments.color, 'violet');

  // Reorder Reading list before Project Ask
  assert.strictEqual(ctx.reorderTodayGroupByDrop(sp, 'Reading list', 'Project Ask', 'before'), true);
  assert.deepStrictEqual(Array.from(ctx.getExistingTodayGroupNames(sp)), ['Payments', 'Reading list', 'Project Ask']);

  // Remove tab from group returns it to standalone
  assert.strictEqual(ctx.removeTabsFromTodayGroup(['t1']), true);
  assert.strictEqual(sp.today.find((t) => t.id === 't1').tidyGroup, undefined);
  assert.strictEqual(sp.today.find((t) => t.id === 't2').tidyGroup, 'Payments');

  // Every mutation renders and flushes
  assert(renders >= 6, `expected >=6 renders, got ${renders}`);
  assert(saves >= 6, `expected >=6 saves, got ${saves}`);
  assert(flushes >= 6, `expected >=6 flushes, got ${flushes}`);
});

console.log(`ALL ${passed} TODAY GROUP CARD TESTS PASSED`);
