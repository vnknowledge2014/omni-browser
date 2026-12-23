'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { describe, it } = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const stylesCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/styles.css'), 'utf8');
const spatialCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/spatial_shell.css'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'app/src/renderer/app.js'), 'utf8');
const mainJs = fs.readFileSync(path.join(ROOT, 'app/src/main.js'), 'utf8');
const workspaceMgrJs = fs.readFileSync(path.join(ROOT, 'app/src/workspace_window_manager.js'), 'utf8');
const privateTorMgrJs = fs.readFileSync(path.join(ROOT, 'app/src/private_tor_manager.js'), 'utf8');
const privateHtml = fs.readFileSync(path.join(ROOT, 'app/src/renderer/omni_private.html'), 'utf8');
const workspaceHtml = fs.readFileSync(path.join(ROOT, 'app/src/renderer/omni_workspace.html'), 'utf8');
const controllerH = fs.readFileSync(
  path.join(ROOT, 'src/brave/browser/ui/omni_shell/omni_shell_controller.h'),
  'utf8'
);
const controllerCc = fs.readFileSync(
  path.join(ROOT, 'src/brave/browser/ui/omni_shell/omni_shell_controller.cc'),
  'utf8'
);

describe('Top-Edge Hover & Overlay Webpage Flicker Elimination Across All OS Builds', () => {
  it('1. styles.css permanently keeps data-shell-layer="top" transparent without data-shell-on-top race', () => {
    assert.ok(
      !stylesCss.includes(':not([data-shell-on-top="false"])'),
      'styles.css must NOT gate shell transparency on :not([data-shell-on-top="false"])'
    );
    assert.ok(
      stylesCss.includes('html[data-shell-layer="top"] .arc-window {\n  background: transparent !important;\n}'),
      'styles.css must keep .arc-window permanently transparent on top layer'
    );
    assert.ok(
      stylesCss.includes('html[data-shell-layer="top"] .web-pane-card[data-live="true"] {\n  background: transparent !important;\n  box-shadow: none !important;\n}'),
      'styles.css must keep live pane cards permanently transparent on top layer'
    );
    assert.ok(
      stylesCss.includes('.arc-window[data-glass-mode="light"] .top-dev-toolbar'),
      'docked .top-dev-toolbar must define explicit Light mode surface over transparent stage'
    );
  });

  it('2. styles.css and spatial_shell.css hide 420px perimeter ring and remove cross-WebView backdrop-filter on top-edge pills', () => {
    assert.ok(
      stylesCss.includes('.arc-window[data-top-edge-peek="true"] .arc-frame-perimeter'),
      'styles.css must hide .arc-frame-perimeter during top-edge peek'
    );
    assert.ok(
      spatialCss.includes('.arc-window[data-top-edge-reveal="true"] .arc-frame-perimeter'),
      'spatial_shell.css must hide .arc-frame-perimeter during top-edge reveal'
    );
    const pillRule = stylesCss.match(/\.top-edge-reveal-pill\s*\{([\s\S]*?)\}/);
    assert.ok(pillRule, '.top-edge-reveal-pill rule must exist');
    assert.ok(
      pillRule[1].includes('backdrop-filter: none;'),
      '.top-edge-reveal-pill must disable cross-WebView backdrop-filter readback'
    );
    const peekToolbarRule = stylesCss.match(
      /\.arc-window\[data-sidebar-state="hidden"\]\[data-top-edge-peek="true"\]\s+\.top-dev-toolbar\[hidden\]\s*\{([\s\S]*?)\}/
    );
    assert.ok(peekToolbarRule, 'top-edge peek .top-dev-toolbar rule must exist');
    assert.ok(
      peekToolbarRule[1].includes('backdrop-filter: none;'),
      'floating top-edge .top-dev-toolbar must disable backdrop-filter readback'
    );
    const tier2Rule = stylesCss.match(
      /:is\(html\[data-hw-tier="2"\],\s*html\[data-motion-tier="standard"\]\)\s*:is\(([\s\S]*?)\)\s*\{/
    );
    assert.ok(tier2Rule, 'Tier 2 backdrop-filter block must exist');
    assert.ok(
      !tier2Rule[1].includes('.top-edge-reveal-pill') && !tier2Rule[1].includes('.top-dev-toolbar[hidden]'),
      'Tier 2 block must NOT re-enable backdrop-filter on top-edge hover pills'
    );
    const auxPillRule = spatialCss.match(/\.floating-traffic-pill\s*\{([\s\S]*?)\}/);
    assert.ok(auxPillRule, 'spatial_shell.css .floating-traffic-pill rule must exist');
    assert.ok(
      auxPillRule[1].includes('backdrop-filter: none;'),
      '.floating-traffic-pill must disable cross-WebView backdrop-filter readback'
    );
  });

  it('3. app.js separates modal occlusion from lightweight topPeek, unifies 72px leave threshold & skips redundant sync', () => {
    assert.ok(appJs.includes('function isModalOverlayActive()'), 'Missing isModalOverlayActive()');
    assert.ok(appJs.includes('topPeek,') && appJs.includes('topPeekActive: topPeekNow,'), 'app.js must forward topPeek separately');
    assert.ok(appJs.includes('let wasModalOccluded = false;') && appJs.includes('if (hadModal) {\n        scheduleViewportSync({ focusActive: shouldRefocus });\n      }'), 'Closing lightweight topEdgePeekOpen must NOT trigger redundant scheduleViewportSync');
    assert.ok(appJs.includes('e.clientY > 72') && appJs.includes('e.clientY <= 68'), 'app.js must use unified 72px top-edge leave hysteresis');
    assert.ok(!appJs.includes('e.clientY > 56') && !appJs.includes('e.clientY > 58'), 'Stale 56/58px thresholds must be replaced with 72px');
    assert.ok(
      appJs.includes("IS_SHELL_TOP_LAYER &&\n          (topEdgePeekOpen || els.arcWindow?.dataset?.sidebarState === 'floating')"),
      'app.js must guard clip-induced window.resize during top-peek/floating states'
    );
  });

  it('4. Electron main.js avoids webContents.invalidate(), clips top-edge peek to 68px, orders IPC before addChildView & adds 72px top-edge monitor', () => {
    assert.ok(
      !mainJs.includes('shellUiView.webContents.invalidate()'),
      'main.js setOverlayActive must NOT call shellUiView.webContents.invalidate()'
    );
    assert.ok(
      mainJs.includes('this.topPeekActive = Boolean(topPeek);') &&
        mainJs.includes('targetShellBounds = { x: 0, y: 0, width: winW, height: Math.min(winH, 68) };'),
      'main.js must separate topPeekActive and clip top-peek-only shellUiView to 68px strip'
    );
    const ipcIdx = mainJs.indexOf("sendToShell('arc:command', 'shell-layer-order', { onTop: shellOnTopInContentView });");
    const reorderIdx = mainJs.indexOf('mainWindow.contentView.addChildView(v);', mainJs.indexOf('function syncShellUiLayerOrder()'));
    assert.ok(ipcIdx > 0 && reorderIdx > 0 && ipcIdx < reorderIdx, 'main.js must send shell-layer-order before addChildView reorder');
    assert.ok(
      mainJs.includes('const minY = isFullScreen ? -120 : -40;') &&
        mainJs.includes('relY > 72 || relY < minY') &&
        mainJs.includes('sidebarHoverMonitor.topEdgeOutsideTicks >= 2'),
      'main.js must implement top-edge hover with macOS/fullscreen overshoot tolerance and 2-tick debounce'
    );
  });

  it('5. Electron Workspace/Private/Tor windows keep webpages visible instead of calling tab.view.setVisible(false) on top pill hover', () => {
    for (const [label, html] of [
      ['omni_private.html', privateHtml],
      ['omni_workspace.html', workspaceHtml],
    ]) {
      assert.ok(
        html.includes("act('set-overlay-open', { open: modalActive, topPeek: anyTopPill });") &&
          html.includes('window.arc?.setOverlayActive?.({ active: modalActive, topPeek: anyTopPill });'),
        `${label} must separate modalActive from topPeek`
      );
    }
    for (const [label, mgr] of [
      ['workspace_window_manager.js', workspaceMgrJs],
      ['private_tor_manager.js', privateTorMgrJs],
    ]) {
      assert.ok(
        mgr.includes('nextTopPeekOpen = Boolean(payload.topPeek);') &&
          mgr.includes('rec.topPeekOpen = nextTopPeekOpen;') &&
          mgr.includes('showNativeViews && rec.topPeekOpen && rec.sidebarCollapsed') &&
          mgr.includes('46 - layout.paneBounds.y'),
        `${label} must offset paneBounds on topPeekOpen instead of hiding tab.view`
      );
    }
  });

  it('6. C++ OmniShellController guards layout/z-order swaps, avoids focus steal on top-peek, and stabilizes top-edge watchdog', () => {
    assert.ok(
      controllerH.includes('bool top_peek_active_ = false;') &&
        controllerH.includes('int top_edge_outside_ticks_ = 0;') &&
        controllerH.includes('std::optional<gfx::RoundedCornersF> last_mcv_radii_;'),
      'omni_shell_controller.h must declare top_peek_active_, top_edge_outside_ticks_, and last_mcv_radii_'
    );
    assert.ok(
      controllerCc.includes('if (omni_shell_web_view_->bounds() != local)') &&
        controllerCc.includes('if (state_key != last_z_state_ || order_mismatch) {\n    if (top_overlay) {'),
      'OmniShellController must guard LayoutViews and ReorderChildView against redundant calls'
    );
    assert.ok(
      controllerCc.includes('const bool shell_modal_active =\n      (overlay_active_ && (!peek_visible_ || command_above_peek_)) ||\n      studio_active_;') &&
        controllerCc.includes('top_peek_active_ = payload.FindBool("topPeek").value_or(false);'),
      'OmniShellController must exclude top_peek_active_ from shell_modal_active so hover never steals focus'
    );
    assert.ok(
      controllerCc.includes('if (layout_changed) {\n    browser_view_->InvalidateLayout();\n    browser_view_->DeprecatedLayoutImmediately();\n  } else {\n    UpdateZOrder();\n  }'),
      'SyncViewport must skip InvalidateLayout/DeprecatedLayoutImmediately when geometry/split/active-tab did not change'
    );
    assert.ok(
      controllerCc.includes('const int min_y = fullscreen_ ? -120 : -40;') &&
        controllerCc.includes('if (top_edge_outside_ticks_ < 2)') &&
        controllerCc.includes('!top_edge_hover_ && sidebar_hidden_ && !floating_open_'),
      'OnWindowMouseMoved & CheckTopEdgeMousePosition must enforce gated entry, min_y bezel tolerance, 72px hysteresis & 2-tick debounce'
    );
  });
});
