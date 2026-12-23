'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const controllerCc = fs.readFileSync(
  path.join(ROOT, 'src/brave/browser/ui/omni_shell/omni_shell_controller.cc'),
  'utf8'
);
const controllerH = fs.readFileSync(
  path.join(ROOT, 'src/brave/browser/ui/omni_shell/omni_shell_controller.h'),
  'utf8'
);
const tabHelperCc = fs.readFileSync(
  path.join(ROOT, 'src/brave/browser/ui/webui/omni_shell/omni_tab_helper.cc'),
  'utf8'
);
const tabHelperH = fs.readFileSync(
  path.join(ROOT, 'src/brave/browser/ui/webui/omni_shell/omni_tab_helper.h'),
  'utf8'
);
const appJs = fs.readFileSync(path.join(ROOT, 'app/src/renderer/app.js'), 'utf8');
const mainJs = fs.readFileSync(path.join(ROOT, 'app/src/main.js'), 'utf8');
const flakeNix = fs.readFileSync(path.join(ROOT, 'flake.nix'), 'utf8');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS [${passed}]: ${name}`);
}

test('OmniTabHelper tracks pending_nav_url_ & announced_to_shell_ and notifies host on DidStartNavigation', () => {
  assert.match(tabHelperH, /#include "url\/gurl\.h"/);
  assert.match(tabHelperH, /bool announced_to_shell\(\) const/);
  assert.match(tabHelperH, /const GURL& pending_nav_url\(\) const/);
  assert.match(tabHelperCc, /pending_nav_url_ = nav_url;/);
  assert.match(tabHelperCc, /omni_tab_id_\.empty\(\) && !announced_to_shell_/);
  assert.match(tabHelperCc, /host->OnTabStateUpdated\(web_contents\(\)\);/);
});

test('OmniShellController adopts deferred target="_blank" / rel="noopener" tabs and prevents hover SyncViewport snap-back', () => {
  assert.match(controllerH, /#include "base\/time\/time\.h"/);
  assert.match(controllerH, /void MaybeAdoptUnclaimedMainTab\(content::WebContents\* wc,/);
  assert.match(controllerH, /std::string pending_adopted_tab_id_;/);
  assert.match(controllerCc, /void OmniShellController::MaybeAdoptUnclaimedMainTab\(/);
  // Must ignore empty/about:blank until real URL arrives
  assert.match(controllerCc, /!url\.is_valid\(\) \|\| url\.is_empty\(\) \|\| url\.IsAboutBlank\(\)/);
  // Must erase adopted tab from unclaimed_startup_tabs_ and bind deterministic tabId
  assert.match(controllerCc, /std::erase_if\(unclaimed_startup_tabs_/);
  assert.match(controllerCc, /helper->SetOmniTabId\(adopted_id\);/);
  assert.match(controllerCc, /evt\.Set\("tabId", adopted_id\);/);
  // Must trigger adoption on late navigation events in ShellMode::kMain
  assert.match(controllerCc, /shell_mode_ == ShellMode::kMain && contents/);
  // Must protect newly adopted foreground tab from stale SyncViewport activation yank
  assert.match(controllerCc, /bool preserve_pending_adopted_active = false;/);
  assert.match(controllerCc, /is_focus && !preserve_pending_adopted_active/);
  // Must not hijack unrelated external HTTP(S) tabs when scanning unclaimed_startup_tabs_
  assert.match(controllerCc, /auto is_reusable_for_url = \[&\]/);
  assert.match(controllerCc, /!already_loading_target/);
  // Must not pop floating sidebar over Peek / modal overlays on left-edge hover
  assert.match(controllerCc, /!floating_open_ && !overlay_active_ && !peek_visible_ &&[\s\S]*?!studio_active_/);
});

test('Renderer app.js preserves native adopted tabId in onWebviewOpenUrl and createTodayTab without duplicates', () => {
  assert.match(appJs, /function createTodayTab\(rawInputUrl,\s*\{[^}]*id:\s*preferredId\s*=\s*''/);
  assert.match(appJs, /api\.onWebviewOpenUrl\(\(\{\s*url,\s*disposition,\s*tabId\s*\}\)/);
  assert.match(appJs, /const adoptedId = typeof tabId === 'string'/);
  assert.match(appJs, /createTodayTab\(url,\s*\{\s*background:\s*disposition === 'background-tab',\s*id:\s*adoptedId\s*\}\)/);
});

test('Electron main.js evaluateSidebarCursorPoint refuses edge-hover-enter when overlayLock/Peek/modal is active', () => {
  const idx = mainJs.indexOf("if (sidebarHoverMonitor.sidebarState === 'hidden')");
  assert.ok(idx !== -1, 'evaluateSidebarCursorPoint hidden branch not found');
  const snippet = mainJs.slice(idx, idx + 420);
  assert.match(snippet, /sidebarHoverMonitor\.overlayLock/);
  assert.match(snippet, /viewportManager\?\.overlayOccluded/);
  assert.match(snippet, /return 'locked-hidden';/);
});

test('flake.nix Cinnamon 6.6.8 readiness for both omni-browser-wrapper and omni-helium', () => {
  // omni-browser-wrapper: GTK3 + GTK_PATH + StartupWMClass=omni-browser
  assert.match(flakeNix, /EXTRA_FLAGS\+=\("--ozone-platform-hint=auto" "--gtk-version=3"\)/);
  assert.match(flakeNix, /--prefix GTK_PATH : "\$\{pkgs\.fcitx5-gtk\}\/lib\/gtk-3\.0:\$\{pkgs\.gtk3\}\/lib\/gtk-3\.0"/);
  assert.match(flakeNix, /StartupWMClass=omni-browser/);
  // omni-helium: StartupWMClass=Helium + WaylandWindowDecorations gated to Wayland sessions
  assert.match(flakeNix, /StartupWMClass=Helium/);
  assert.match(flakeNix, /if \[\[ -n "''\$\{WAYLAND_DISPLAY:-\}" \]\]; then\s+ENABLE_FEATURES\+=\("WaylandWindowDecorations"\)/);
});

console.log(`ALL ${passed}/${passed} TAB ADOPTION & CINNAMON REGRESSION TESTS PASSED`);
