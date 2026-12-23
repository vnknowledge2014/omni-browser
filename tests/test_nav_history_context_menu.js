'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('all shells declare Back/Forward history context popover markup and ARIA attributes', () => {
  const indexHtml = read('app/src/renderer/index.html');
  const privateHtml = read('app/src/renderer/omni_private.html');
  const workspaceHtml = read('app/src/renderer/omni_workspace.html');

  for (const [name, html, ids] of [
    ['index.html', indexHtml, ['btn-nav-back', 'btn-nav-forward', 'btn-little-back', 'la-forward', 'btn-peek-back', 'btn-peek-forward']],
    ['omni_private.html', privateHtml, ['btn-back', 'btn-forward']],
    ['omni_workspace.html', workspaceHtml, ['ws-back', 'ws-forward']],
  ]) {
    for (const id of ids) {
      const m = html.match(new RegExp(`<button[^>]*id="${id}"[^>]*>`));
      assert.ok(m, `${name} must have #${id}`);
      assert.match(m[0], /aria-haspopup="menu"/, `${name} #${id} must declare aria-haspopup="menu"`);
      assert.match(m[0], /aria-expanded="false"/, `${name} #${id} must declare aria-expanded="false"`);
    }
    assert.match(html, /id="nav-history-anchor"/, `${name} must include #nav-history-anchor`);
    assert.match(html, /<div id="nav-history-popover" popover="auto"[^>]*>/, `${name} must declare popover="auto" nav-history popover`);
    assert.match(html, /id="nav-history-list"[^>]*role="menu"[^>]*focusgroup="menu nomemory"/, `${name} must declare role="menu" and focusgroup="menu nomemory"`);
  }
});

test('styles.css and spatial_shell.css define anchor positioning for nav-history popover', () => {
  for (const rel of ['app/src/renderer/styles.css', 'app/src/renderer/spatial_shell.css']) {
    const css = read(rel);
    assert.match(css, /\.nav-history-anchor\s*\{[^}]*anchor-name:\s*--nav-history-anchor;/s, `${rel} defines --nav-history-anchor`);
    assert.match(css, /\.nav-history-popover\s*\{/, `${rel} defines .nav-history-popover`);
    assert.match(css, /@supports\s*\(position-anchor:\s*--nav-history-anchor\)/, `${rel} guards anchor positioning with @supports`);
  }
});

test('app.js wires ALL_POPOVERS, all 6 Back/Forward triggers, safe DOM rendering, and Show Full History', () => {
  const appJs = read('app/src/renderer/app.js');
  const allPopoversMatch = appJs.match(/const ALL_POPOVERS = \[([\s\S]*?)\]\.filter\(Boolean\);/);
  assert.ok(allPopoversMatch, 'ALL_POPOVERS array must exist');
  assert.match(allPopoversMatch[1], /els\.navHistoryPopover/, 'ALL_POPOVERS must include els.navHistoryPopover');

  for (const expr of [
    /bindNavHistoryTrigger\(els\.btnNavBack,\s*\{\s*mode:\s*'main',\s*direction:\s*'back'/,
    /bindNavHistoryTrigger\(els\.btnNavForward,\s*\{\s*mode:\s*'main',\s*direction:\s*'forward'/,
    /bindNavHistoryTrigger\(els\.btnLittleBack,\s*\{\s*mode:\s*'little-arc',\s*direction:\s*'back'/,
    /bindNavHistoryTrigger\(els\.btnLittleForward,\s*\{\s*mode:\s*'little-arc',\s*direction:\s*'forward'/,
    /bindNavHistoryTrigger\(els\.btnPeekBack,\s*\{\s*mode:\s*'peek',\s*direction:\s*'back'/,
    /bindNavHistoryTrigger\(els\.btnPeekForward,\s*\{\s*mode:\s*'peek',\s*direction:\s*'forward'/,
  ]) {
    assert.match(appJs, expr);
  }
  assert.match(appJs, /action:\s*'get-nav-history'/);
  assert.match(appJs, /action:\s*'go-to-index'/);
  assert.match(appJs, /Show Full History/);
  assert.match(appJs, /420\)/);
  assert.match(appJs, /const CMD_SECTION_BADGES = \{/);

  const openFnMatch = appJs.match(/async function openNavHistoryMenu\([\s\S]*?\n  \}/);
  assert.ok(openFnMatch, 'openNavHistoryMenu must exist');
  assert.doesNotMatch(openFnMatch[0], /innerHTML/, 'openNavHistoryMenu must not use innerHTML');
});

test('private/tor and workspace shells keep nav-history popover above native views and locked open', () => {
  for (const rel of ['app/src/renderer/omni_private.html', 'app/src/renderer/omni_workspace.html']) {
    const html = read(rel);
    const syncMatch = html.match(/function syncOverlayOpen\(\) \{([\s\S]*?)\n      \}/);
    const lockMatch = html.match(/function isSidebarHoverLocked\(\) \{([\s\S]*?)\n      \}/);
    assert.ok(syncMatch, `${rel} must define syncOverlayOpen()`);
    assert.ok(lockMatch, `${rel} must define isSidebarHoverLocked()`);
    assert.match(syncMatch[1], /isPopoverOpen\(navHistoryPopover\)/);
    assert.match(lockMatch[1], /isPopoverOpen\(navHistoryPopover\)/);
    assert.match(html, /act\('get-nav-history'/);
    assert.match(html, /act\('go-to-index'/);
  }
});

test('Native Brave C++ and Electron implement get-nav-history and go-to-index without windowId leakage', () => {
  const hostH = read('src/brave/browser/ui/omni_shell/omni_shell_host.h');
  const ctrlH = read('src/brave/browser/ui/omni_shell/omni_shell_controller.h');
  const ctrlCc = read('src/brave/browser/ui/omni_shell/omni_shell_controller.cc');
  const handlerCc = read('src/brave/browser/ui/webui/omni_shell/omni_shell_handler.cc');
  const mainJs = read('app/src/main.js');
  const wsMgr = read('app/src/workspace_window_manager.js');

  assert.match(hostH, /virtual base::DictValue SyncLittleArc\(/);
  assert.match(ctrlH, /base::DictValue SyncLittleArc\(/);
  assert.match(handlerCc, /res = host->SyncLittleArc\(\*dict\);/);

  assert.match(ctrlCc, /base::DictValue BuildOmniNavHistoryDict\(/);
  assert.match(ctrlCc, /bool ExecuteOmniGoToNavIndex\(/);
  const helperBlock = ctrlCc.slice(
    ctrlCc.indexOf('base::DictValue BuildOmniNavHistoryDict('),
    ctrlCc.indexOf('struct PendingShellLaunch')
  );
  assert.doesNotMatch(helperBlock, /"windowId"/, 'BuildOmniNavHistoryDict must not include windowId');
  assert.equal((ctrlCc.match(/"get-nav-history"/g) || []).length, 5, 'all 5 C++ dispatchers must handle get-nav-history');
  assert.equal((ctrlCc.match(/"go-to-index"/g) || []).length, 5, 'all 5 C++ dispatchers must handle go-to-index');

  assert.match(mainJs, /function buildWebContentsNavHistory\(/);
  assert.match(mainJs, /function goToWebContentsNavIndex\(/);
  assert.doesNotMatch(
    mainJs.slice(mainJs.indexOf('function buildWebContentsNavHistory('), mainJs.indexOf('function goToWebContentsNavIndex(')),
    /windowId/,
    'buildWebContentsNavHistory must not include windowId'
  );
  assert.match(wsMgr, /case 'get-nav-history':/);
  assert.match(wsMgr, /case 'go-to-index':/);
});

test('staged WebUI resources contain the updated nav-history popover', () => {
  for (const rel of [
    'src/brave/components/omni_shell/resources/staged/index.html',
    'src/brave/components/omni_shell/resources/staged/omni_private.html',
    'src/brave/components/omni_shell/resources/staged/omni_workspace.html',
  ]) {
    const content = read(rel);
    assert.match(content, /id="nav-history-popover"/, `${rel} must be re-staged with nav-history popover`);
  }
});
