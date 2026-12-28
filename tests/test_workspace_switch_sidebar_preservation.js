'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const controllerCc = fs.readFileSync(
  path.join(ROOT, 'src/brave/browser/ui/omni_shell/omni_shell_controller.cc'),
  'utf8'
);
const appJs = fs.readFileSync(path.join(ROOT, 'app/src/renderer/app.js'), 'utf8');
const workspaceHtml = fs.readFileSync(
  path.join(ROOT, 'app/src/renderer/omni_workspace.html'),
  'utf8'
);
const privateHtml = fs.readFileSync(
  path.join(ROOT, 'app/src/renderer/omni_private.html'),
  'utf8'
);

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    console.error(`  FAIL: ${name}\n   `, err && err.stack ? err.stack : err);
    process.exitCode = 1;
  }
}

console.log('Running Workspace Switch Sidebar Preservation regression tests...');

function extractFunctionWithSignature(src, headerPattern) {
  const m = src.match(headerPattern);
  assert.ok(m, `Expected pattern not found: ${headerPattern}`);
  let parenDepth = 0;
  let start = -1;
  for (let i = src.indexOf('(', m.index); i < src.length; i += 1) {
    if (src[i] === '(') parenDepth += 1;
    else if (src[i] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        start = src.indexOf('{', i);
        break;
      }
    }
  }
  assert.ok(start !== -1, 'Opening brace not found');
  let depth = 0;
  for (let i = start; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(m.index, i + 1);
    }
  }
  throw new Error(`Unbalanced braces for ${headerPattern}`);
}

function extractInlineScript(html, label) {
  const matches = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(matches.length > 0, `${label} must contain inline <script>`);
  return matches.map((m) => m[1]).join('\n');
}

function simulateNotifySidebarHoverState(state, payload) {
  const hasHidden = Object.prototype.hasOwnProperty.call(payload, 'sidebarHidden');
  if (hasHidden) {
    state.sidebarHidden = Boolean(payload.sidebarHidden);
  }
  const hasState = typeof payload.sidebarState === 'string';
  const hasFloating = Object.prototype.hasOwnProperty.call(payload, 'floatingOpen');
  if (hasFloating || hasState) {
    state.floatingOpen =
      Boolean(hasFloating ? payload.floatingOpen : false) ||
      (hasState && payload.sidebarState === 'floating');
  } else if (hasHidden && !payload.sidebarHidden) {
    state.floatingOpen = false;
  }
  if (typeof payload.sidebarWidth === 'number') {
    const clamped = Math.min(420, Math.max(210, payload.sidebarWidth));
    state.sidebarWidth = clamped;
    state.auxiliarySidebarWidth = clamped;
  }
  if (hasHidden && state.shellMode !== 'main' && state.shellMode !== 'little-arc') {
    state.auxiliarySidebarCollapsed = state.sidebarHidden;
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'splitHover')) {
    state.splitChromeHover = Boolean(payload.splitHover);
    if (!state.splitChromeHover) {
      state.splitChromeZone = '';
      state.splitHoveredPaneTabId = '';
    } else if (typeof payload.hoveredPaneTabId === 'string') {
      state.splitHoveredPaneTabId = payload.hoveredPaneTabId;
      state.splitChromeZone = payload.hoveredPaneTabId === '' ? 'dock' : 'pane-header';
    }
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'splitDragging')) {
    state.splitDragging = Boolean(payload.splitDragging);
  }
  state.topOverlay = Boolean(
    state.overlayActive ||
      state.topPeekActive ||
      state.studioActive ||
      state.floatingOpen ||
      state.splitChromeHover ||
      state.splitDragging
  );
  return state;
}

test('C++ NotifySidebarHoverState preserves floating_open_, sidebar_hidden_, and auxiliary_sidebar_collapsed_ on partial payloads', () => {
  const fnBody = extractFunctionWithSignature(
    controllerCc,
    /void OmniShellController::NotifySidebarHoverState\(\s*const base::DictValue& payload\)/
  );
  assert.ok(
    fnBody.includes('const std::optional<bool> hidden_opt = payload.FindBool("sidebarHidden");'),
    'Must read sidebarHidden as optional before updating sidebar_hidden_'
  );
  assert.ok(
    fnBody.includes('if (floating_flag.has_value() || state != nullptr)'),
    'Must update floating_open_ only when floatingOpen or sidebarState is present'
  );
  assert.ok(
    fnBody.includes('else if (hidden_opt.has_value() && !*hidden_opt)'),
    'Must exit floating mode when sidebarHidden is explicitly set to false'
  );
  assert.ok(
    fnBody.includes('if (hidden_opt.has_value() && shell_mode_ != ShellMode::kMain'),
    'Must update auxiliary_sidebar_collapsed_ only when sidebarHidden is explicitly present'
  );
  assert.ok(
    !fnBody.includes('floating_open_ = state && *state == "floating";'),
    'Must never unconditionally clobber floating_open_ to false when sidebarState is omitted'
  );

  // Behavioral state-machine check matching C++ NotifySidebarHoverState transitions
  const sim = {
    shellMode: 'main',
    sidebarHidden: true,
    floatingOpen: false,
    sidebarWidth: 379,
    auxiliarySidebarWidth: 379,
    auxiliarySidebarCollapsed: false,
    overlayActive: false,
    topPeekActive: false,
    studioActive: false,
    splitChromeHover: true,
    splitChromeZone: 'dock',
    splitHoveredPaneTabId: 'tab_a',
    splitDragging: true,
    topOverlay: false,
  };

  // Reveal floating sidebar
  simulateNotifySidebarHoverState(sim, {
    sidebarHidden: true,
    sidebarState: 'floating',
    floatingOpen: true,
    sidebarWidth: 379,
  });
  assert.strictEqual(sim.floatingOpen, true);
  assert.strictEqual(sim.topOverlay, true);

  // Partial split-hover payload (e.g. switchSpace / unsplit / top-edge peek / gutter end)
  simulateNotifySidebarHoverState(sim, {
    splitHover: false,
    splitDragging: false,
    hoveredPaneTabId: null,
  });
  assert.strictEqual(sim.floatingOpen, true, 'Partial payload must NOT clobber floating_open_');
  assert.strictEqual(sim.sidebarHidden, true, 'Partial payload must NOT clobber sidebar_hidden_');
  assert.strictEqual(sim.splitChromeHover, false);
  assert.strictEqual(sim.splitDragging, false);
  assert.strictEqual(sim.topOverlay, true, 'Z-order must keep shell floating overlay on top');

  // Explicit edge-hover-leave retraction
  simulateNotifySidebarHoverState(sim, {
    sidebarHidden: true,
    sidebarState: 'hidden',
    floatingOpen: false,
  });
  assert.strictEqual(sim.floatingOpen, false);
  assert.strictEqual(sim.topOverlay, false);

  // Re-open floating sidebar then anchor it
  simulateNotifySidebarHoverState(sim, {
    sidebarHidden: true,
    sidebarState: 'floating',
    floatingOpen: true,
  });
  assert.strictEqual(sim.floatingOpen, true);
  simulateNotifySidebarHoverState(sim, { sidebarHidden: false });
  assert.strictEqual(sim.sidebarHidden, false);
  assert.strictEqual(sim.floatingOpen, false, 'Anchoring must exit floating mode');

  // Auxiliary workspace window preserves auxiliary_sidebar_collapsed_ on partial payload
  const aux = {
    shellMode: 'workspace',
    sidebarHidden: true,
    floatingOpen: true,
    sidebarWidth: 260,
    auxiliarySidebarWidth: 260,
    auxiliarySidebarCollapsed: true,
    overlayActive: false,
    topPeekActive: false,
    studioActive: false,
    splitChromeHover: false,
    splitChromeZone: '',
    splitHoveredPaneTabId: '',
    splitDragging: false,
    topOverlay: true,
  };
  simulateNotifySidebarHoverState(aux, { splitHover: false, splitDragging: false });
  assert.strictEqual(aux.auxiliarySidebarCollapsed, true);
  assert.strictEqual(aux.floatingOpen, true);
});

test('C++ SyncViewport explicitly reorders native views when active tab changes', () => {
  const fnBody = extractFunctionWithSignature(
    controllerCc,
    /void OmniShellController::SyncViewport\(\s*const base::DictValue& layout_spec\)/
  );
  assert.ok(
    fnBody.includes('const bool active_tab_changed ='),
    'SyncViewport must track active_tab_changed explicitly'
  );
  assert.ok(
    fnBody.includes('if (active_tab_changed && browser_view_->GetWidget() &&') &&
      fnBody.includes('browser_view_->GetWidget()->ReorderNativeViews();'),
    'SyncViewport must call ReorderNativeViews() when active tab changes so new WebContents cannot cover floating sidebar'
  );
});

test('app.js pushSidebarHoverMeta emits floatingOpen and edge-hover-enter passes forceResync: true', () => {
  const pushBody = extractFunctionWithSignature(appJs, /function pushSidebarHoverMeta\([^)]*\)/);
  assert.ok(
    pushBody.includes("floatingOpen: sidebarState === 'floating'"),
    'pushSidebarHoverMeta must emit explicit floatingOpen boolean'
  );

  const enterBody = extractFunctionWithSignature(appJs, /async function enterFloatingSidebarCleanly\(/);
  assert.ok(
    enterBody.includes('forceResync = false') && enterBody.includes('if (forceResync)'),
    'enterFloatingSidebarCleanly must support forceResync to heal desynced host state'
  );
  assert.ok(
    appJs.includes('await enterFloatingSidebarCleanly(relX, relY, { forceResync: true });'),
    'edge-hover-enter handler must request forceResync: true'
  );
});

test('app.js switchSpace includes sidebar state in notifySidebarHoverState and guards startViewTransition', () => {
  const switchBody = extractFunctionWithSignature(appJs, /async function switchSpace\(spaceId\)/);
  assert.ok(
    switchBody.includes('sidebarHidden: Boolean(appState?.sidebarHidden)') &&
      switchBody.includes('sidebarState: curSidebarState') &&
      switchBody.includes("floatingOpen: curSidebarState === 'floating'"),
    'switchSpace must include current sidebar state when clearing split hover'
  );
  assert.ok(
    switchBody.includes("'startViewTransition' in Element.prototype") &&
      switchBody.includes("motionTier !== 'lite'"),
    'switchSpace must retain element-scoped startViewTransition feature & motionTier guards'
  );
  assert.ok(
    switchBody.includes('let renderedInVt = false;') &&
      switchBody.includes('transition?.updateCallbackDone?.catch?.(') &&
      switchBody.includes('catch (_err)'),
    'switchSpace must guard startViewTransition with try/catch and updateCallbackDone fallback'
  );

  // Also ensure no bare split-hover-only call sites remain for splitHover+splitDragging+hoveredPaneTabId reset
  assert.ok(
    !appJs.includes(
      'api?.notifySidebarHoverState?.({ splitHover: false, splitDragging: false, hoveredPaneTabId: null });'
    ),
    'All split-hover reset sites in switchSpace/unsplit must carry sidebar state'
  );
});

test('omni_workspace.html and omni_private.html self-heal edge-hover-enter and parse cleanly', () => {
  for (const [label, html] of [
    ['omni_workspace.html', workspaceHtml],
    ['omni_private.html', privateHtml],
  ]) {
    assert.ok(
      html.includes("} else if (cmd === 'edge-hover-enter') {\n          if (state?.sidebarCollapsed) {\n            enterFloatingSidebar();"),
      `${label} edge-hover-enter must check state?.sidebarCollapsed so floating sidebar self-heals`
    );
    const scriptCode = extractInlineScript(html, label);
    new vm.Script(scriptCode, { filename: label });
  }
});

if (process.exitCode) {
  process.exit(process.exitCode);
}
console.log(`\nALL_WORKSPACE_SWITCH_SIDEBAR_PRESERVATION_TESTS_PASSED (${passed} assertions)`);
