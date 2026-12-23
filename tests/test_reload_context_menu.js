'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('main, private/tor, and workspace shells declare Arc-style reload context popover markup', () => {
  const indexHtml = read('app/src/renderer/index.html');
  const privateHtml = read('app/src/renderer/omni_private.html');
  const workspaceHtml = read('app/src/renderer/omni_workspace.html');

  for (const [name, html, triggerId] of [
    ['index.html (main)', indexHtml, 'btn-nav-reload'],
    ['index.html (little-arc)', indexHtml, 'btn-little-reload'],
    ['omni_private.html', privateHtml, 'btn-reload'],
    ['omni_workspace.html', workspaceHtml, 'ws-reload'],
  ]) {
    const triggerMatch = html.match(new RegExp(`<button[^>]*id="${triggerId}"[^>]*>`));
    assert.ok(triggerMatch, `${name} must have #${triggerId}`);
    assert.match(triggerMatch[0], /aria-haspopup="menu"/, `${name} trigger must expose aria-haspopup="menu"`);
    assert.match(triggerMatch[0], /aria-expanded="false"/, `${name} trigger must expose aria-expanded="false"`);

    assert.match(html, /id="reload-menu-anchor"/, `${name} must include #reload-menu-anchor`);
    assert.match(
      html,
      /<div id="reload-context-popover" popover="auto"[^>]*>/,
      `${name} must declare popover="auto" reload context menu`
    );
    assert.match(
      html,
      /role="menu"\s+focusgroup="menu nomemory"/,
      `${name} must use role="menu" and focusgroup="menu nomemory"`
    );
    for (const id of ['ctx-reload-normal', 'ctx-reload-hard', 'ctx-reload-empty-cache', 'ctx-reload-stop']) {
      assert.match(html, new RegExp(`id="${id}"`), `${name} must include #${id}`);
    }
    assert.match(html, /Empty Cache and Hard Reload/, `${name} must include Empty Cache and Hard Reload`);
  }

  assert.match(indexHtml, /id="ctx-reload-reset-pinned"/, 'main shell must include Reset to Pinned URL');
  assert.match(indexHtml, /id="ctx-reload-reset-pinned-sep"/, 'main shell must include pinned reset separator');
});

test('styles.css and spatial_shell.css configure anchor positioning and fallback styles', () => {
  for (const rel of ['app/src/renderer/styles.css', 'app/src/renderer/spatial_shell.css']) {
    const css = read(rel);
    assert.match(css, /\.menu-anchor\s*\{[^}]*anchor-name:\s*--reload-menu-anchor;/s, `${rel} defines anchor-name`);
    assert.match(css, /\.reload-context-popover\s*\{/, `${rel} defines .reload-context-popover`);
    assert.match(
      css,
      /@supports\s*\(position-anchor:\s*--reload-menu-anchor\)/,
      `${rel} guards anchor positioning with @supports`
    );
    assert.match(css, /position-try:\s*flip-inline,\s*flip-block,\s*flip-start;/, `${rel} includes position-try flipping`);
  }
});

test('app.js wires ALL_POPOVERS, contextmenu, long-press, focusgroup hiding, and reload commands', () => {
  const appJs = read('app/src/renderer/app.js');
  const allPopoversMatch = appJs.match(/const ALL_POPOVERS = \[([\s\S]*?)\]\.filter\(Boolean\);/);
  assert.ok(allPopoversMatch, 'ALL_POPOVERS array must exist');
  assert.match(allPopoversMatch[1], /els\.reloadContextPopover/, 'ALL_POPOVERS must include els.reloadContextPopover');

  assert.match(appJs, /bindReloadMenuTrigger\(els\.btnNavReload,\s*'main'\)/);
  assert.match(appJs, /bindReloadMenuTrigger\(els\.btnLittleReload,\s*'little-arc'\)/);
  assert.match(appJs, /addEventListener\('contextmenu'/);
  assert.match(appJs, /450\)/);
  assert.match(appJs, /setAttribute\('focusgroup',\s*'none'\)/);
  assert.match(appJs, /case 'hard-reload-page':/);
  assert.match(appJs, /case 'empty-cache-hard-reload-page':/);
  assert.match(appJs, /action:\s*'reload',\s*value:\s*'force'/);
  assert.match(appJs, /isLoading \? 'stop' : 'reload'/);
  assert.doesNotMatch(appJs, /\beval\s*\(|new Function\s*\(/);
});

test('private/tor and workspace shells keep reload popover above native views and locked open', () => {
  for (const rel of ['app/src/renderer/omni_private.html', 'app/src/renderer/omni_workspace.html']) {
    const html = read(rel);
    const syncMatch = html.match(/function syncOverlayOpen\(\) \{([\s\S]*?)\n      \}/);
    const lockMatch = html.match(/function isSidebarHoverLocked\(\) \{([\s\S]*?)\n      \}/);
    assert.ok(syncMatch, `${rel} must define syncOverlayOpen()`);
    assert.ok(lockMatch, `${rel} must define isSidebarHoverLocked()`);
    assert.match(syncMatch[1], /isPopoverOpen\(reloadContextPopover\)/, `${rel} syncOverlayOpen must include reloadContextPopover`);
    assert.match(lockMatch[1], /isPopoverOpen\(reloadContextPopover\)/, `${rel} isSidebarHoverLocked must include reloadContextPopover`);
  }
});

test('Electron and Native Brave C++ implement reload, hard-reload, empty-cache-hard-reload, stop, and Shift+Cmd+R', () => {
  const mainJs = read('app/src/main.js');
  const privateMgr = read('app/src/private_tor_manager.js');
  const wsMgr = read('app/src/workspace_window_manager.js');
  const cpp = read('src/brave/browser/ui/omni_shell/omni_shell_controller.cc');

  assert.match(mainJs, /async function executeWebContentsReloadAction\(wc, action, value\)/);
  assert.match(mainJs, /wc\.reloadIgnoringCache\(\)/);
  assert.match(mainJs, /wc\.session\.clearCache\(\)/);
  assert.match(mainJs, /accelerator:\s*'CmdOrCtrl\+Shift\+R'/);
  assert.match(mainJs, /sendMenuCommand\('hard-reload-page'\)/);

  for (const [name, src] of [
    ['private_tor_manager.js', privateMgr],
    ['workspace_window_manager.js', wsMgr],
  ]) {
    assert.match(src, /case 'hard-reload':/, `${name} must handle hard-reload`);
    assert.match(src, /case 'empty-cache-hard-reload':/, `${name} must handle empty-cache-hard-reload`);
    assert.match(src, /case 'stop':/, `${name} must handle stop`);
    assert.match(src, /reloadIgnoringCache\(\)/, `${name} must call reloadIgnoringCache()`);
    assert.match(src, /clearCache\(\)/, `${name} must clear cache only`);
  }

  assert.match(cpp, /bool ExecuteOmniReloadAction\(/);
  assert.match(cpp, /case IDC_RELOAD_BYPASSING_CACHE:/);
  assert.match(cpp, /case IDC_RELOAD_CLEARING_CACHE:/);
  assert.match(cpp, /content::ReloadType::BYPASSING_CACHE/);
  assert.match(cpp, /content::BrowsingDataRemover::DATA_TYPE_CACHE/);
  assert.match(cpp, /case ui::VKEY_R:\s*SendOmniCommand\("hard-reload-page"\);/);
  assert.doesNotMatch(
    cpp.slice(cpp.indexOf('bool ExecuteOmniReloadAction('), cpp.indexOf('struct PendingShellLaunch')),
    /DATA_TYPE_COOKIES|DATA_TYPE_DOM_STORAGE/,
    'Empty Cache and Hard Reload must NOT clear cookies or DOM storage'
  );
});

test('staged WebUI resources contain the updated reload context menu', () => {
  for (const rel of [
    'src/brave/components/omni_shell/resources/staged/index.html',
    'src/brave/components/omni_shell/resources/staged/omni_private.html',
    'src/brave/components/omni_shell/resources/staged/omni_workspace.html',
  ]) {
    const content = read(rel);
    assert.match(content, /id="reload-context-popover"/, `${rel} must be re-staged with reload context popover`);
  }
});
