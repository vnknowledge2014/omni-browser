'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const mainJs = fs.readFileSync(path.join(ROOT, 'app/src/main.js'), 'utf8');
const stylesCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/styles.css'), 'utf8');
const spatialCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/spatial_shell.css'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'app/src/renderer/index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'app/src/renderer/app.js'), 'utf8');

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

console.log('Running Zero-Seam Floating Edge, Welcome Studio & Interactive Tour Redesign tests...');

test('Floating sidebar eliminates 0..6px transparent left slit & left box-shadow bleed across styles.css and spatial_shell.css', () => {
  for (const [label, css] of [
    ['styles.css', stylesCss],
    ['spatial_shell.css', spatialCss],
  ]) {
    const floatMatch = css.match(/\.arc-window\[data-sidebar-state="floating"\]\s+\.arc-sidebar\s*\{([\s\S]*?)\}/);
    assert.ok(floatMatch, `${label} must define floating .arc-sidebar rule`);
    const body = floatMatch[1];
    assert.ok(body.includes('left: 0;'), `${label} floating sidebar must dock flush left: 0 (zero left slit over video)`);
    assert.ok(body.includes('top: 0;') && body.includes('bottom: 0;'), `${label} floating sidebar must span full vertical edge`);
    assert.ok(body.includes('width: var(--sidebar-width);'), `${label} floating sidebar must fill clipW 1:1`);
    assert.ok(body.includes('border-radius: 0 13px 13px 0;'), `${label} floating sidebar must round only right inner corners`);
    assert.ok(body.includes('isolation: isolate;'), `${label} floating sidebar must isolate compositing`);
    assert.ok(!body.includes('0 3px 8px'), `${label} floating sidebar must NOT cast left-bleeding outer box-shadow`);

    const linuxFloatMatch = css.match(
      /html\[data-os-platform="linux"\]\s+\.arc-window\[data-sidebar-state="floating"\]:not\(\[data-sidebar-closing="true"\]\)\s+\.arc-sidebar\s*\{([\s\S]*?)\}/
    );
    assert.ok(linuxFloatMatch, `${label} must define Linux zero-seam floating rule`);
    assert.ok(
      linuxFloatMatch[1].includes('border-radius: 0;') &&
        linuxFloatMatch[1].includes('transition: none !important;'),
      `${label} Linux X11 floating sidebar must paint 100% opaque full-bleed with zero edge sweep`
    );
  }
});

test('main.js left-edge floating hysteresis tolerates relX >= -6 to prevent monitor-border oscillation', () => {
  assert.ok(mainJs.includes('const inLeftEdgeStrip = relX >= -2 && relX <= 12'), 'Trigger zone must accept edge-slam relX >= -2');
  assert.ok(
    mainJs.includes('relX >= -6 && relX <= maxFloatingX && relY >= -6 && relY <= winH + 6'),
    'Floating inside check must tolerate relX >= -6 on X11/multi-monitor edges'
  );
});

test('Welcome Studio uses 100% opaque sheet, OS-aware copy (no hardcoded Mac/Metal on Linux) & decluttered browser detection', () => {
  assert.ok(stylesCss.includes('.welcome-studio-sheet') && stylesCss.includes('background: #fcfaf6;'), 'Welcome sheet must use 100% opaque #fcfaf6');
  assert.ok(
    stylesCss.includes('.welcome-dialog :is(button, input, select, [tabindex]):focus:not(:focus-visible)'),
    'Welcome & Tour must suppress harsh default autofocus orange outline while preserving :focus-visible'
  );
  assert.ok(
    stylesCss.includes('html:not([data-motion-tier="lite"]):not([data-hw-tier="1"]) .welcome-bloom-a'),
    'Welcome aurora drift must be disabled on Tier 1 / lite motion'
  );
  assert.ok(indexHtml.includes('id="welcome-hero-lead"') && indexHtml.includes('id="welcome-holo-specs"'));
  assert.ok(indexHtml.includes('data-mac-kbd="⌘T" data-other-kbd="Ctrl+T"'), 'Welcome Step 04 must declare OS-aware kbd attributes');
  assert.ok(appJs.includes('function syncWelcomePlatformCopy()'), 'app.js must adapt Welcome copy per OS platform');
  assert.ok(appJs.includes('10 curated Omni + Zen palettes'), 'Step 03 preview must accurately list 10 curated palettes');
  assert.ok(appJs.includes('let shown = detected.slice(0, 4);'), 'Step 02 must surface detected browsers cleanly without 8-chip clutter');
});

test('Interactive Tour Guide uses 100% opaque Space-adaptive surface (zero X11 subpixel fringe) & YARC live Try-It checklist', () => {
  const tourCardMatch = stylesCss.match(/\.arc-tour-card\s*\{([\s\S]*?)\}/);
  assert.ok(tourCardMatch, '.arc-tour-card rule must exist');
  assert.ok(tourCardMatch[1].includes('background: #161a28;'), 'Tour card must use 100% opaque dark surface to prevent Skia X11 subpixel-AA corruption');
  assert.ok(tourCardMatch[1].includes('allow-discrete'), 'Tour popover must use transition-behavior: allow-discrete per Modern Web Guidance');
  assert.ok(stylesCss.includes('@starting-style'), 'Tour popover must define @starting-style entry per Modern Web Guidance');
  assert.ok(indexHtml.includes('id="arc-tour-try-bar"') && indexHtml.includes('id="btn-tour-try-now"'), 'Tour card must include YARC-style live Try-it bar');
  assert.ok(indexHtml.includes('id="arc-tour-done-count"'), 'Tour card must show live tried counter');
  assert.ok(appJs.includes('const tourCompletedSteps = new Set();'), 'app.js must track interactive tour step completions');
  assert.ok(appJs.includes('function markTourStepDone(stepId)'), 'app.js must auto-complete steps when tried');
  assert.ok(appJs.includes('function formatPlatformShortcut('), 'Tour shortcuts must be OS-aware');
});

if (process.exitCode) {
  process.exit(process.exitCode);
}
console.log(`\nALL_FLOATING_EDGE_WELCOME_TOUR_REDESIGN_TESTS_PASSED (${passed} assertions)`);
