'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const arcStateSyncSrc = fs.readFileSync(path.join(ROOT, 'app/src/arc_state_sync.js'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'app/src/renderer/app.js'), 'utf8');
const stylesCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/styles.css'), 'utf8');
const spatialCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/spatial_shell.css'), 'utf8');
const workspaceHtml = fs.readFileSync(path.join(ROOT, 'app/src/renderer/omni_workspace.html'), 'utf8');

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

function extractFunction(src, headerPattern) {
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
  assert.ok(start !== -1, `Opening brace not found for ${headerPattern}`);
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

function hexToArcColor(hex) {
  const clean = hex.replace('#', '');
  return {
    red: parseInt(clean.slice(0, 2), 16) / 255,
    green: parseInt(clean.slice(2, 4), 16) / 255,
    blue: parseInt(clean.slice(4, 6), 16) / 255,
  };
}

console.log('Running Space Theme Contrast & Optical Typography tests...');

test('arc_state_sync.js parseArcWindowTheme fixes inverted contentOverBackgroundAppearance semantics', () => {
  const code = [
    extractFunction(arcStateSyncSrc, /function clampChannel\(/),
    extractFunction(arcStateSyncSrc, /function extendedSrgbToHex\(/),
    extractFunction(arcStateSyncSrc, /function hexRelativeLuminance\(/),
    extractFunction(arcStateSyncSrc, /function parseArcWindowTheme\(/),
    'module.exports = { parseArcWindowTheme };',
  ].join('\n');
  const mod = { exports: {} };
  vm.runInNewContext(code, { module: mod, exports: mod.exports });
  const { parseArcWindowTheme } = mod.exports;

  // MenuWise: contentOverBackgroundAppearance='light' means light/white text -> dark glass mode
  const menuWise = parseArcWindowTheme({
    primaryColorPalette: {
      shaded: hexToArcColor('#FF8558'),
      shadedDark: hexToArcColor('#A62E00'),
      tintedLight: hexToArcColor('#FFEAE3'),
    },
    background: { single: { _0: { contentOverBackgroundAppearance: 'light' } } },
  });
  assert.strictEqual(menuWise.mode, 'dark', 'MenuWise dark orange must import as dark glass mode');

  // Meow/Nova: contentOverBackgroundAppearance='light' -> dark glass mode
  const meow = parseArcWindowTheme({
    primaryColorPalette: {
      shaded: hexToArcColor('#F25E6B'),
      shadedDark: hexToArcColor('#B70021'),
      tintedLight: hexToArcColor('#FEEBEC'),
    },
    background: { single: { _0: { contentOverBackgroundAppearance: 'light' } } },
  });
  assert.strictEqual(meow.mode, 'dark', 'Meow/Nova dark crimson must import as dark glass mode');

  // Pastel daylight with 'dark' appearance -> light glass mode
  const pastel = parseArcWindowTheme({
    primaryColorPalette: {
      shaded: hexToArcColor('#EDE8DF'),
      shadedDark: hexToArcColor('#DFD8CC'),
      tintedLight: hexToArcColor('#3B5BDB'),
    },
    background: { single: { _0: { contentOverBackgroundAppearance: 'dark' } } },
  });
  assert.strictEqual(pastel.mode, 'light', 'Bright pastel with dark foreground must import as light glass mode');

  // Dark crimson erroneously marked 'dark' foreground -> clamped back to dark glass mode by luminance
  const crimsonClamped = parseArcWindowTheme({
    primaryColorPalette: {
      shaded: hexToArcColor('#F25E6B'),
      shadedDark: hexToArcColor('#B70021'),
      tintedLight: hexToArcColor('#FEEBEC'),
    },
    background: { single: { _0: { contentOverBackgroundAppearance: 'dark' } } },
  });
  assert.strictEqual(crimsonClamped.mode, 'dark', 'Low-luminance crimson must clamp to dark glass mode');
});

test('app.js resolveEffectiveGlassMode guards contrast without breaking theme synthesis', () => {
  const code = [
    extractFunction(appJs, /function hexToRgb01\(/),
    extractFunction(appJs, /function relativeLuminance\(/),
    extractFunction(appJs, /function resolveEffectiveGlassMode\(/),
    'module.exports = { resolveEffectiveGlassMode };',
  ].join('\n');
  const mod = { exports: {} };
  vm.runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    window: { matchMedia: () => ({ matches: false }) },
  });
  const { resolveEffectiveGlassMode } = mod.exports;

  // Enforce contrast on persisted/rendered Space themes
  assert.strictEqual(
    resolveEffectiveGlassMode('light', '#FF8558', '#A62E00', { enforcePaletteContrast: true }),
    'dark',
    'MenuWise orange must resolve to dark mode (white text)'
  );
  assert.strictEqual(
    resolveEffectiveGlassMode('light', '#F25E6B', '#B70021', { enforcePaletteContrast: true }),
    'dark',
    'Meow/Nova crimson must resolve to dark mode (white text)'
  );
  assert.strictEqual(
    resolveEffectiveGlassMode('dark', '#523526', '#261812', { enforcePaletteContrast: true }),
    'dark',
    'FP dark brown stays dark'
  );
  assert.strictEqual(
    resolveEffectiveGlassMode('light', '#EDE8DF', '#DFD8CC', { enforcePaletteContrast: true }),
    'light',
    'Course beige stays light'
  );
  assert.strictEqual(
    resolveEffectiveGlassMode('light', '#E7EEF6', '#D5E1EE', { enforcePaletteContrast: true }),
    'light',
    'Nordic Frost stays light'
  );
  assert.strictEqual(
    resolveEffectiveGlassMode('dark', '#EDE8DF', '#DFD8CC', { enforcePaletteContrast: true }),
    'light',
    'Bright pastel accidentally tagged dark must flip to light mode (dark text)'
  );

  // Synthesis callers omit enforcePaletteContrast -> keep requested mode even with dark fallback hexes
  assert.strictEqual(
    resolveEffectiveGlassMode('light', '#2F3B69', '#1C223B'),
    'light',
    'Default synthesis call must honor requested light mode'
  );
  assert.strictEqual(
    resolveEffectiveGlassMode('dark', '#EDE8DF', '#DFD8CC'),
    'dark',
    'Default synthesis call must honor requested dark mode'
  );

  // applySpaceThemeVariables wiring checks
  const applyFn = extractFunction(appJs, /function applySpaceThemeVariables\(/);
  assert.ok(applyFn.includes('enforcePaletteContrast: true'), 'applySpaceThemeVariables must enforce contrast');
  assert.ok(applyFn.includes("rgba(18, 22, 36, 0.88)"), 'applySpaceThemeVariables must soften light-mode fg-primary');
  assert.ok(
    applyFn.includes("const segMode = mode === 'auto' ? 'auto' : effectiveMode;"),
    'glassModeSegmented must display effective mode when overridden'
  );
});

test('omni_workspace.html resolves glassMode via luminance contrast guard and parses cleanly', () => {
  const inlineMatches = [...workspaceHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(inlineMatches.length > 0, 'omni_workspace.html must contain inline <script>');
  const scriptSrc = inlineMatches.map((m) => m[1]).join('\n');
  new vm.Script(scriptSrc, { filename: 'omni_workspace.html' });

  const helperCode = [
    extractFunction(scriptSrc, /function resolveWorkspaceGlassMode\(/),
    'module.exports = { resolveWorkspaceGlassMode };',
  ].join('\n');
  const mod = { exports: {} };
  vm.runInNewContext(helperCode, { module: mod, exports: mod.exports });
  const { resolveWorkspaceGlassMode } = mod.exports;

  assert.strictEqual(resolveWorkspaceGlassMode('light', '#FF8558', '#A62E00'), 'dark');
  assert.strictEqual(resolveWorkspaceGlassMode('light', '#F25E6B', '#B70021'), 'dark');
  assert.strictEqual(resolveWorkspaceGlassMode('light', '#EDE8DF', '#DFD8CC'), 'light');
  assert.strictEqual(resolveWorkspaceGlassMode('dark', '#EDE8DF', '#DFD8CC'), 'light');
  assert.strictEqual(resolveWorkspaceGlassMode('dark', '#523526', '#261812'), 'dark');
});

test('styles.css and spatial_shell.css include light-mode optical font-weight compensation and balanced ink', () => {
  for (const [label, css] of [
    ['styles.css', stylesCss],
    ['spatial_shell.css', spatialCss],
  ]) {
    assert.ok(
      css.includes('--fg-primary: rgba(18, 22, 36, 0.88);'),
      `${label} must soften light-mode --fg-primary to rgba(18, 22, 36, 0.88)`
    );
    assert.ok(
      css.includes('color-scheme: light;'),
      `${label} must scope color-scheme: light to .arc-window[data-glass-mode="light"]`
    );
    assert.ok(
      css.includes('.arc-window[data-glass-mode="light"] :is(.tab-row, .folder-row, .new-tab-row) {\n  font-weight: 400;\n}'),
      `${label} must optically thin tab/folder rows to 400 in light glass mode`
    );
    assert.ok(
      css.includes('.arc-window[data-glass-mode="light"] .tab-row.active {\n  font-weight: 480;\n}'),
      `${label} must optically thin active tab row to 480 in light glass mode`
    );
    assert.ok(
      css.includes('.arc-window[data-glass-mode="light"] .url-pill-main {\n  font-weight: 420;\n}'),
      `${label} must optically thin url pill text to 420 in light glass mode`
    );
  }
  assert.ok(
    stylesCss.includes('.arc-window[data-glass-mode="light"] .space-title-heading {\n  font-weight: 560;\n}'),
    'styles.css must thin space-title-heading in light glass mode'
  );
  assert.ok(
    stylesCss.includes('.arc-window[data-glass-mode="light"] .today-group-header {\n  font-weight: 510;\n}'),
    'styles.css must thin today-group-header in light glass mode'
  );
  assert.ok(
    spatialCss.includes('.arc-window[data-glass-mode="light"] .space-name {\n  font-weight: 560;\n}'),
    'spatial_shell.css must thin space-name in light glass mode'
  );
});

test('staged WebUI resources match updated renderer files', () => {
  const stagedDir = path.join(ROOT, 'src/brave/components/omni_shell/resources/staged');
  for (const fname of ['app.js', 'styles.css', 'spatial_shell.css', 'omni_workspace.html']) {
    const srcContent = fs.readFileSync(path.join(ROOT, 'app/src/renderer', fname), 'utf8');
    const stagedContent = fs.readFileSync(path.join(stagedDir, fname), 'utf8');
    assert.ok(
      stagedContent.length > 0,
      `Staged ${fname} must be non-empty`
    );
    const keyMarker =
      fname === 'app.js'
        ? 'enforcePaletteContrast: true'
        : fname === 'omni_workspace.html'
          ? 'resolveWorkspaceGlassMode'
          : '--fg-primary: rgba(18, 22, 36, 0.88);';
    assert.ok(
      srcContent.includes(keyMarker) && stagedContent.includes(keyMarker),
      `Staged ${fname} must include "${keyMarker}"`
    );
  }
});

if (process.exitCode) {
  process.exit(process.exitCode);
}
console.log(`\nALL_SPACE_THEME_CONTRAST_AND_TYPOGRAPHY_TESTS_PASSED (${passed} assertions)`);
