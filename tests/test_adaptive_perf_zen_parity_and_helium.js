#!/usr/bin/env node
'use strict';

/**
 * Comprehensive Verification Suite:
 *   1. Adaptive 3-Tier Performance Engine (uiTier/motionTier, 4GB/8GB/16GB+ RAM,
 *      CPU cores, GPU tier, eco/thermal demotion, manual override, real Linux
 *      /proc/meminfo pressure parsing, dynamic --num-raster-threads).
 *   2. Tier 1 Auto 1080p30 & 1080p60 HW H.264 unlock (avc1.64002a, decodingInfo
 *      1920x1080@60 smooth & powerEfficient) + VP9/AV1 blocking + battery_music_saver
 *      1080p30 cap across web_preload.js, omni_media_hardware_tier.cc, and
 *      app/extensions/omni-hw-media-ext/omni_yt_hw_media.js.
 *   3. Modern Web Guidance & Zero-Blur Tier-1 CSS/JS compliance across styles.css,
 *      spatial_shell.css, app.js, omni_private.html, and omni_workspace.html.
 *   4. Zen Stable (v1.25b) UX Parity: 3-dot Space Gradient + Texture in
 *      #space-menu-popover, Tab Sleep Settings + Favorites/Pinned protection +
 *      Never-Sleep allowlist in _runLowSpecGovernor, LAN WebRTC policy order,
 *      Peek Cmd/Ctrl+Enter + Split-from-Peek + Back/Fwd/Copy-URL + Alt+Click
 *      Split View, and Collapsed-Folder active/audible child tab peek.
 *   5. NixOS omni-helium derivation in flake.nix & canonical MV3 extension in
 *      app/extensions/omni-hw-media-ext/ (manifest, yt media, LAN camera guard,
 *      and background.js autoDiscardable: false).
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

const mainJs = fs.readFileSync(path.join(ROOT, 'app/src/main.js'), 'utf8');
const preloadJs = fs.readFileSync(path.join(ROOT, 'app/src/preload.js'), 'utf8');
const privatePreloadJs = fs.readFileSync(path.join(ROOT, 'app/src/private_preload.js'), 'utf8');
const workspacePreloadJs = fs.readFileSync(path.join(ROOT, 'app/src/workspace_preload.js'), 'utf8');
const webPreloadJs = fs.readFileSync(path.join(ROOT, 'app/src/web_preload.js'), 'utf8');
const mediaTierCc = fs.readFileSync(
  path.join(ROOT, 'src/brave/components/omni_shell/common/omni_media_hardware_tier.cc'),
  'utf8'
);
const stylesCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/styles.css'), 'utf8');
const spatialCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/spatial_shell.css'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'app/src/renderer/index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'app/src/renderer/app.js'), 'utf8');
const privateHtml = fs.readFileSync(path.join(ROOT, 'app/src/renderer/omni_private.html'), 'utf8');
const workspaceHtml = fs.readFileSync(path.join(ROOT, 'app/src/renderer/omni_workspace.html'), 'utf8');
const flakeNix = fs.readFileSync(path.join(ROOT, 'flake.nix'), 'utf8');

const extDir = path.join(ROOT, 'app/extensions/omni-hw-media-ext');
const extManifestRaw = fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8');
const extManifest = JSON.parse(extManifestRaw);
const extYtJs = fs.readFileSync(path.join(extDir, 'omni_yt_hw_media.js'), 'utf8');
const extCamJs = fs.readFileSync(path.join(extDir, 'omni_lan_camera_guard.js'), 'utf8');
const extBgJs = fs.readFileSync(path.join(extDir, 'background.js'), 'utf8');

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`  FAIL: ${name}\n   `, err && err.stack ? err.stack : err);
  }
}

function extractFunctionSource(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `Could not find ${signature}`);
  const parenStart = source.indexOf('(', start);
  assert.notEqual(parenStart, -1, `Could not find parameter list for ${signature}`);
  let parenDepth = 0;
  let parenEnd = -1;
  for (let i = parenStart; i < source.length; i += 1) {
    if (source[i] === '(') parenDepth += 1;
    else if (source[i] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        parenEnd = i;
        break;
      }
    }
  }
  assert.notEqual(parenEnd, -1, `Unclosed parameter list for ${signature}`);
  const braceStart = source.indexOf('{', parenEnd);
  assert.notEqual(braceStart, -1, `Could not find opening brace for ${signature}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i += 1; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  throw new Error(`Unclosed function body for ${signature}`);
}

function extractTopLevelFunction(source, signature) {
  const start = source.indexOf(`\n${signature}`);
  const idx = start !== -1 ? start + 1 : source.indexOf(signature);
  assert.notEqual(idx, -1, `Could not find top-level ${signature}`);
  const end = source.indexOf('\n}\n', idx);
  assert.notEqual(end, -1, `Could not find closing brace for ${signature}`);
  return source.slice(idx, end + 2);
}

function loadMainHelpers(overrides = {}) {
  const fns = [
    'function computeNumRasterThreads(',
    'function normalizeMotionTierMode(',
    'function computeRamTierLabel(',
    'function parseLinuxProcMeminfoPressure(',
    'function normalizeNeverSleepHostEntry(',
    'function normalizePerformancePrefs(',
    'function getPerformancePrefs(',
    'function isPrivateRfc1918Host(',
    'function isLanCameraUrl(',
    'function isHostProtectedFromSleep(',
    'function isTabPinnedOrFavorite(',
    'function computeUnifiedUiMotionTier(',
  ].map((sig) => extractTopLevelFunction(mainJs, sig));

  const ctx = {
    TOTAL_RAM_GB: overrides.TOTAL_RAM_GB ?? 16,
    LOGICAL_CPU_CORES: overrides.LOGICAL_CPU_CORES ?? 8,
    persistedState: overrides.persistedState ?? { settings: {}, favoritesByProfile: {}, spaces: [] },
    URL,
    Number,
    String,
    Boolean,
    Array,
    Set,
    Math,
    Object,
  };
  vm.createContext(ctx);
  vm.runInContext(fns.join('\n\n'), ctx);
  return ctx;
}

function plain(val) {
  return JSON.parse(JSON.stringify(val));
}

function runYouTubeMediaScriptInVm(scriptSource, { hostname = 'www.youtube.com', tierGlobal = undefined } = {}) {
  const listeners = {};
  const addedStyles = [];
  const docEl = {
    attributes: {},
    setAttribute(k, v) { this.attributes[k] = String(v); },
    removeAttribute(k) { delete this.attributes[k]; },
    appendChild(el) { addedStyles.push(el); return el; },
  };
  const fakeDocument = {
    hidden: false,
    documentElement: docEl,
    head: docEl,
    getElementById(id) { return addedStyles.find((s) => s.id === id) || null; },
    createElement(tag) {
      return { tagName: tag.toUpperCase(), id: '', textContent: '', attributes: {}, setAttribute(k, v) { this.attributes[k] = String(v); } };
    },
    querySelector() { return null; },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
  };
  function FakeMediaSource() {}
  FakeMediaSource.isTypeSupported = () => true;
  function FakeHTMLMediaElement() {}
  FakeHTMLMediaElement.prototype.canPlayType = () => 'probably';

  const fakeNavigator = {
    mediaCapabilities: {
      decodingInfo: async (cfg) => ({
        supported: true,
        smooth: false,
        powerEfficient: false,
        configuration: cfg,
      }),
    },
  };

  const sandbox = {
    window: null,
    self: null,
    location: { hostname, port: '', href: `https://${hostname}/watch?v=test` },
    document: fakeDocument,
    navigator: fakeNavigator,
    MediaSource: FakeMediaSource,
    ManagedMediaSource: undefined,
    HTMLMediaElement: FakeHTMLMediaElement,
    MutationObserver: class { observe() {} disconnect() {} },
    Proxy,
    Reflect,
    Promise,
    Object,
    Symbol,
    Number,
    String,
    Boolean,
    Array,
    Math,
    Date,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    removeEventListener() {},
    console,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  if (tierGlobal !== undefined) {
    sandbox.OMNI_HW_TIER = tierGlobal;
  }
  vm.createContext(sandbox);
  vm.runInContext(scriptSource, sandbox);
  return sandbox;
}

async function main() {
  console.log('Running Adaptive Performance, Zen Parity & Omni-Helium Comprehensive Suite...\n');

  // -------------------------------------------------------------------------
  // 1. Adaptive 3-Tier Engine (uiTier, motionTier, RAM, /proc/meminfo, raster)
  // -------------------------------------------------------------------------
  await test('3-tier uiTier/motionTier classification: 4GB/8GB/16GB+, CPU cores, GPU tier, eco/thermal demotion & manual override', () => {
    const h = loadMainHelpers();

    // Strong machine: Tier 3 GPU, 16GB RAM, 8 cores -> fluid (3)
    assert.deepEqual(
      plain(h.computeUnifiedUiMotionTier({ gpuTier: 3, totalRamGb: 16, cpuCores: 8, optimizerProfile: 'balanced', thermalState: 'nominal', motionTierMode: 'auto' })),
      { motionTierMode: 'auto', motionTier: 'fluid', uiTier: 3 }
    );

    // Mid-gen 60Hz: Tier 2 GPU or 8GB RAM or 4 cores -> standard (2)
    assert.deepEqual(
      plain(h.computeUnifiedUiMotionTier({ gpuTier: 2, totalRamGb: 16, cpuCores: 8 })),
      { motionTierMode: 'auto', motionTier: 'standard', uiTier: 2 }
    );
    assert.deepEqual(
      plain(h.computeUnifiedUiMotionTier({ gpuTier: 3, totalRamGb: 8, cpuCores: 8 })),
      { motionTierMode: 'auto', motionTier: 'standard', uiTier: 2 }
    );
    assert.deepEqual(
      plain(h.computeUnifiedUiMotionTier({ gpuTier: 3, totalRamGb: 16, cpuCores: 4 })),
      { motionTierMode: 'auto', motionTier: 'standard', uiTier: 2 }
    );

    // Weak / Legacy / 4GB / <=2 cores / eco / serious thermal -> lite (1)
    assert.deepEqual(
      plain(h.computeUnifiedUiMotionTier({ gpuTier: 1, totalRamGb: 16, cpuCores: 8 })),
      { motionTierMode: 'auto', motionTier: 'lite', uiTier: 1 }
    );
    assert.deepEqual(
      plain(h.computeUnifiedUiMotionTier({ gpuTier: 3, totalRamGb: 4, cpuCores: 8 })),
      { motionTierMode: 'auto', motionTier: 'lite', uiTier: 1 }
    );
    assert.deepEqual(
      plain(h.computeUnifiedUiMotionTier({ gpuTier: 3, totalRamGb: 16, cpuCores: 2 })),
      { motionTierMode: 'auto', motionTier: 'lite', uiTier: 1 }
    );
    assert.deepEqual(
      plain(h.computeUnifiedUiMotionTier({ gpuTier: 3, totalRamGb: 16, cpuCores: 8, optimizerProfile: 'eco' })),
      { motionTierMode: 'auto', motionTier: 'lite', uiTier: 1 }
    );
    assert.deepEqual(
      plain(h.computeUnifiedUiMotionTier({ gpuTier: 3, totalRamGb: 16, cpuCores: 8, thermalState: 'serious' })),
      { motionTierMode: 'auto', motionTier: 'lite', uiTier: 1 }
    );

    // Manual overrides always take precedence
    assert.deepEqual(
      plain(h.computeUnifiedUiMotionTier({ gpuTier: 1, totalRamGb: 4, cpuCores: 2, motionTierMode: 'fluid' })),
      { motionTierMode: 'fluid', motionTier: 'fluid', uiTier: 3 }
    );
    assert.deepEqual(
      plain(h.computeUnifiedUiMotionTier({ gpuTier: 3, totalRamGb: 32, cpuCores: 12, motionTierMode: 'lite' })),
      { motionTierMode: 'lite', motionTier: 'lite', uiTier: 1 }
    );
    assert.deepEqual(
      plain(h.computeUnifiedUiMotionTier({ gpuTier: 3, totalRamGb: 32, cpuCores: 12, motionTierMode: 'standard' })),
      { motionTierMode: 'standard', motionTier: 'standard', uiTier: 2 }
    );

    // RAM tier labels & 4GB ultra-low-spec constants in main.js
    assert.equal(h.computeRamTierLabel(4), 'ultra-low-4gb');
    assert.equal(h.computeRamTierLabel(8), 'low-8gb');
    assert.equal(h.computeRamTierLabel(16), 'standard-16gb');
    assert.equal(h.computeRamTierLabel(32), 'high');
    assert.ok(mainJs.includes('TOTAL_RAM_GB <= 4 ? 4 : TOTAL_RAM_GB <= 8 ? 6'));
    assert.ok(mainJs.includes('TOTAL_RAM_GB <= 4 ? 2 : TOTAL_RAM_GB <= 8 ? 4'));
    assert.ok(mainJs.includes('TOTAL_RAM_GB <= 4 ? 60_000 : TOTAL_RAM_GB <= 8 ? 120_000'));
    assert.ok(mainJs.includes('TOTAL_RAM_GB <= 4 ? 720 : TOTAL_RAM_GB <= 8 ? 1126'));
    assert.ok(mainJs.includes('TOTAL_RAM_GB <= 4 ? 128 * 1024 * 1024 : 256 * 1024 * 1024'));
  });

  await test('Real Linux /proc/meminfo pressure parsing & dynamic --num-raster-threads calculation', () => {
    const h = loadMainHelpers();

    // Critical (<12% available -> 3)
    assert.equal(h.parseLinuxProcMeminfoPressure('MemTotal:       16000000 kB\nMemAvailable:    1500000 kB\n'), 3);
    // High (<22% available -> 2)
    assert.equal(h.parseLinuxProcMeminfoPressure('MemTotal:       16000000 kB\nMemAvailable:    3000000 kB\n'), 2);
    // Moderate (<35% available -> 1)
    assert.equal(h.parseLinuxProcMeminfoPressure('MemTotal:       16000000 kB\nMemAvailable:    4800000 kB\n'), 1);
    // Nominal (>=35% available -> 0)
    assert.equal(h.parseLinuxProcMeminfoPressure('MemTotal:       16000000 kB\nMemAvailable:    8000000 kB\n'), 0);
    // Malformed / missing -> fallback 1
    assert.equal(h.parseLinuxProcMeminfoPressure('garbage'), 1);

    // Dynamic --num-raster-threads
    assert.equal(h.computeNumRasterThreads({ gpuTier: 1, cpuCores: 8, totalRamGb: 16 }), 2);
    assert.equal(h.computeNumRasterThreads({ gpuTier: 3, cpuCores: 4, totalRamGb: 16 }), 2);
    assert.equal(h.computeNumRasterThreads({ gpuTier: 3, cpuCores: 8, totalRamGb: 8 }), 2);
    assert.equal(h.computeNumRasterThreads({ gpuTier: 2, cpuCores: 8, totalRamGb: 16 }), 4);
    assert.equal(h.computeNumRasterThreads({ gpuTier: 3, cpuCores: 12, totalRamGb: 32 }), 4);
    assert.ok(mainJs.includes("app.commandLine.appendSwitch('num-raster-threads', String(ADAPTIVE_NUM_RASTER_THREADS))"));
    assert.ok(mainJs.includes('readLinuxMemPressureLevel()'));
  });

  // -------------------------------------------------------------------------
  // 2. Tier 1 Auto 1080p60 HW H.264 & battery_music_saver 1080p30 across 3 targets
  // -------------------------------------------------------------------------
  await test('web_preload.js Tier 1 Auto unlocks 1080p30 & 1080p60 HW H.264, blocks VP9/AV1, and battery_music_saver caps to 1080p30', async () => {
    const builderFnSrc = extractFunctionSource(webPreloadJs, 'function buildYouTubeMediaHardwareScript(');
    const builderCtx = { Math, Number, String, Boolean, JSON };
    vm.createContext(builderCtx);
    vm.runInContext(builderFnSrc, builderCtx);

    // Tier 1 Auto: 1080p60 H.264 allowed + smooth/powerEfficient, VP9/AV1 blocked
    const autoScript = builderCtx.buildYouTubeMediaHardwareScript({
      mediaHardwareTier: 1,
      mediaCodecPolicy: 'auto',
      youtubeAudioOnly: false,
    });
    const sbAuto = runYouTubeMediaScriptInVm(autoScript);
    assert.equal(sbAuto.__omniMediaHardwareState.tier, 1);
    assert.equal(sbAuto.__omniMediaHardwareState.preferMax30Fps, false);
    assert.equal(sbAuto.MediaSource.isTypeSupported('video/mp4; codecs="avc1.64002a"'), true);
    assert.equal(sbAuto.MediaSource.isTypeSupported('video/mp4; codecs="avc1.4d4028"'), true);
    assert.equal(sbAuto.MediaSource.isTypeSupported('video/webm; codecs="vp9"'), false);
    assert.equal(sbAuto.MediaSource.isTypeSupported('video/mp4; codecs="av01.0.08M.08"'), false);
    assert.equal(sbAuto.MediaSource.isTypeSupported('audio/webm; codecs="opus"'), true);

    const dec1080p60 = await sbAuto.navigator.mediaCapabilities.decodingInfo({
      type: 'media-source',
      video: { contentType: 'video/mp4; codecs="avc1.64002a"', width: 1920, height: 1080, bitrate: 4500000, framerate: 60 },
    });
    assert.equal(dec1080p60.supported, true);
    assert.equal(dec1080p60.smooth, true);
    assert.equal(dec1080p60.powerEfficient, true);

    const decVp9 = await sbAuto.navigator.mediaCapabilities.decodingInfo({
      type: 'media-source',
      video: { contentType: 'video/webm; codecs="vp09.00.41.08"', width: 1920, height: 1080, bitrate: 3000000, framerate: 60 },
    });
    assert.equal(decVp9.supported, false);

    // battery_music_saver: 1080p30 allowed, 1080p60 / avc1.64002a blocked
    const saverScript = builderCtx.buildYouTubeMediaHardwareScript({
      mediaHardwareTier: 1,
      mediaCodecPolicy: 'battery_music_saver',
      youtubeAudioOnly: false,
    });
    const sbSaver = runYouTubeMediaScriptInVm(saverScript);
    assert.equal(sbSaver.__omniMediaHardwareState.preferMax30Fps, true);
    assert.equal(sbSaver.MediaSource.isTypeSupported('video/mp4; codecs="avc1.640028"'), true);
    assert.equal(sbSaver.MediaSource.isTypeSupported('video/mp4; codecs="avc1.64002a"'), false);

    const decSaver30 = await sbSaver.navigator.mediaCapabilities.decodingInfo({
      type: 'media-source',
      video: { contentType: 'video/mp4; codecs="avc1.640028"', width: 1920, height: 1080, bitrate: 2500000, framerate: 30 },
    });
    assert.equal(decSaver30.supported, true);
    assert.equal(decSaver30.smooth, true);
    assert.equal(decSaver30.powerEfficient, true);

    const decSaver60 = await sbSaver.navigator.mediaCapabilities.decodingInfo({
      type: 'media-source',
      video: { contentType: 'video/mp4; codecs="avc1.640028"', width: 1920, height: 1080, bitrate: 4500000, framerate: 60 },
    });
    assert.equal(decSaver60.supported, false);
  });

  await test('Brave-Core C++ omni_media_hardware_tier.cc mirrors Tier 1 Auto 1080p60 & battery_music_saver 1080p30 contract', () => {
    assert.ok(
      /if\s*\(tier\s*<=\s*1\)\s*\{[\s\S]{0,160}preferMax30Fps:\s*false/.test(mediaTierCc),
      'C++ computeRules for tier <= 1 auto must set preferMax30Fps: false'
    );
    assert.ok(
      /if\s*\(policy\s*===\s*'battery_music_saver'\)\s*\{[\s\S]{0,160}preferMax30Fps:\s*true/.test(mediaTierCc),
      'C++ computeRules for battery_music_saver must set preferMax30Fps: true'
    );
    assert.ok(mediaTierCc.includes('const maxCoolHeight = 1080;'));
    assert.ok(mediaTierCc.includes('const maxAllowedFps = state.preferMax30Fps ? 30.5 : 60.5;'));
    assert.ok(mediaTierCc.includes('if (state.tier <= 1 && !info.isAudio && (info.hasVp9OrVp8 || info.hasAv1))'));
    assert.ok(mediaTierCc.includes('const withinAvcHwBudget ='));
  });

  await test('Extension omni_yt_hw_media.js unlocks 1080p60 HW H.264, blocks VP9/AV1, keeps Opus, and exposes frozen marker', async () => {
    const sb = runYouTubeMediaScriptInVm(extYtJs, { hostname: 'www.youtube.com', tierGlobal: 1 });
    assert.deepEqual(plain(sb.__OMNI_HW_MEDIA_EXT__), {
      version: '2.0.0',
      maxH264Height: 1080,
      maxH264Fps: 60,
      blocksVp9Av1: true,
    });
    assert.equal(Object.isFrozen(sb.__OMNI_HW_MEDIA_EXT__), true);
    assert.equal(sb.MediaSource.isTypeSupported('video/mp4; codecs="avc1.64002a"'), true);
    assert.equal(sb.MediaSource.isTypeSupported('video/mp4; codecs="avc1.4d4028"'), true);
    assert.equal(sb.MediaSource.isTypeSupported('video/webm; codecs="vp9"'), false);
    assert.equal(sb.MediaSource.isTypeSupported('video/mp4; codecs="av01.0.08M.08"'), false);
    assert.equal(sb.MediaSource.isTypeSupported('audio/webm; codecs="opus"'), true);

    const d60 = await sb.navigator.mediaCapabilities.decodingInfo({
      type: 'media-source',
      video: { contentType: 'video/mp4; codecs="avc1.64002a"', width: 1920, height: 1080, bitrate: 4500000, framerate: 60 },
    });
    assert.equal(d60.supported, true);
    assert.equal(d60.smooth, true);
    assert.equal(d60.powerEfficient, true);

    const d4k = await sb.navigator.mediaCapabilities.decodingInfo({
      type: 'media-source',
      video: { contentType: 'video/mp4; codecs="avc1.640033"', width: 3840, height: 2160, bitrate: 15000000, framerate: 60 },
    });
    assert.equal(d4k.supported, false);

    const dVp9 = await sb.navigator.mediaCapabilities.decodingInfo({
      type: 'media-source',
      video: { contentType: 'video/webm; codecs="vp9"', width: 1920, height: 1080, bitrate: 3000000, framerate: 30 },
    });
    assert.equal(dVp9.supported, false);
  });

  // -------------------------------------------------------------------------
  // 3. Modern Web Guidance, Zero-Blur Tier-1 Leaks & All-Window Stamping
  // -------------------------------------------------------------------------
  await test('Zero unguarded backdrop-filter: blur(...) leaks on Tier 1/Lite/Eco across styles.css & spatial_shell.css', () => {
    for (const [label, css] of [['styles.css', stylesCss], ['spatial_shell.css', spatialCss]]) {
      const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
      const re = /([^{}@;]+)\{([^{}]+)\}/g;
      const blurAtoms = new Set();
      let tier1KillChunk = '';
      let m;
      while ((m = re.exec(clean)) !== null) {
        const sel = m[1].trim().replace(/\s+/g, ' ');
        const body = m[2];
        if (/backdrop-filter\s*:\s*blur\(/i.test(body)) {
          if (/data-hw-tier="2"|data-motion-tier="standard"|data-hw-tier="3"|data-motion-tier="fluid"/i.test(sel)) {
            continue; // Already scoped exclusively to Tier 2/3
          }
          for (const part of sel.split(',')) {
            const trimmed = part.trim();
            if (trimmed) blurAtoms.add(trimmed);
          }
        }
        if (
          /backdrop-filter\s*:\s*none\s*!important/i.test(body) &&
          /data-hw-tier="1"/.test(sel) &&
          /data-motion-tier="lite"/.test(sel) &&
          /data-optimizer-profile="eco"/.test(sel)
        ) {
          tier1KillChunk += '\n' + sel;
        }
      }
      assert.ok(blurAtoms.size > 0, `${label} expected blurred selectors to audit`);
      assert.ok(tier1KillChunk.length > 0, `${label} missing Tier 1/Lite/Eco backdrop-filter: none !important block`);
      for (const atom of blurAtoms) {
        assert.ok(
          tier1KillChunk.includes(atom),
          `${label} blurred selector "${atom}" is NOT overridden to backdrop-filter: none !important on Tier 1/Lite/Eco!`
        );
      }
      // Verify ::backdrop pseudo-elements are NOT placed inside :is(...)
      assert.ok(
        !/:is\([^)]*::backdrop/.test(clean),
        `${label} must NEVER place ::backdrop inside :is(...) (invalid in CSS Selectors 4)`
      );
    }
  });

  await test('MWG compliance: separate allow-discrete, zero transition: all, zero layout transitions, below-fold content-visibility, zero forced reflow, guarded startViewTransition', () => {
    for (const [label, css] of [['styles.css', stylesCss], ['spatial_shell.css', spatialCss]]) {
      const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
      assert.ok(!/transition\s*:\s*all\b/i.test(clean), `${label} must have zero "transition: all"`);
      assert.ok(
        !/transition\s*:[^;]*allow-discrete/i.test(clean),
        `${label} must declare transition-behavior: allow-discrete separately (never inside transition: shorthand)`
      );
      assert.ok(clean.includes('transition-behavior: allow-discrete;'), `${label} must use separate transition-behavior: allow-discrete`);
      assert.ok(
        clean.includes('.tabs-list > .tab-row:nth-child(n+20)') &&
          clean.includes('content-visibility: auto;') &&
          clean.includes('contain-intrinsic-block-size: auto 32px;'),
        `${label} must apply below-fold content-visibility: auto to .tabs-list > .tab-row:nth-child(n+20)`
      );
      // Verify zero layout property transitions (using negative lookbehind/lookahead so border-bottom-color is not falsely matched)
      const transLines = clean.match(/transition(?:-property)?\s*:[^;]+;/gi) || [];
      for (const line of transLines) {
        assert.ok(
          !/(?<![\w-])(?:width|height|max-width|max-height|min-width|min-height|block-size|inline-size|left|top|right|bottom|padding|margin)(?![\w-])/i.test(line),
          `${label} contains non-composited layout transition: ${line}`
        );
      }
    }

    // Above-the-fold .sidebar-scroll-area must NOT use content-visibility: auto
    const sidebarScrollBlock = stylesCss.match(/\.sidebar-scroll-area\s*\{[^}]*\}/);
    assert.ok(sidebarScrollBlock, 'Missing .sidebar-scroll-area block in styles.css');
    assert.ok(
      !sidebarScrollBlock[0].includes('content-visibility: auto'),
      'Above-the-fold .sidebar-scroll-area must not set content-visibility: auto'
    );
    assert.ok(sidebarScrollBlock[0].includes('contain: layout style paint;'));

    // Zero forced offsetWidth reflow in app.js space switching
    assert.ok(!appJs.includes('void els.sidebarScrollArea.offsetWidth'), 'app.js must not trigger forced offsetWidth reflow');
    assert.ok(appJs.includes("motionTier !== 'lite'"), 'startViewTransition must be gated to motionTier !== lite');
    assert.ok(appJs.includes("'startViewTransition' in Element.prototype"), 'app.js must prefer element-scoped startViewTransition');
    assert.match(appJs, /transition\??\.ready\??\.catch\??\.\(\(\) => \{\}\)/, 'app.js must attach .ready.catch(() => {}) to View Transitions');
  });

  await test('All 3 shell windows (app.js, omni_private.html, omni_workspace.html) stamp all 4 data-* tier attributes & subscribe live', () => {
    const requiredDatasetKeys = ['hwTier', 'motionTier', 'optimizerProfile', 'osPlatform'];
    for (const [label, src] of [
      ['app.js', appJs],
      ['omni_private.html', privateHtml],
      ['omni_workspace.html', workspaceHtml],
    ]) {
      for (const key of requiredDatasetKeys) {
        assert.ok(
          src.includes(`dataset.${key}`) || src.includes(`setAttribute('data-${key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}'`),
          `${label} must stamp ${key} on documentElement`
        );
      }
      assert.ok(src.includes('getMediaHardwareTier'), `${label} must fetch initial hardware tier`);
      assert.ok(src.includes('onMediaHardwareTierUpdated'), `${label} must live-subscribe to hardware tier updates`);
      assert.ok(src.includes('onOptimizerUpdated'), `${label} must live-subscribe to optimizer updates`);
    }
    for (const [label, src] of [
      ['preload.js', preloadJs],
      ['private_preload.js', privatePreloadJs],
      ['workspace_preload.js', workspacePreloadJs],
    ]) {
      assert.ok(src.includes('getMediaHardwareTier'), `${label} must expose getMediaHardwareTier`);
      assert.ok(src.includes('onMediaHardwareTierUpdated'), `${label} must expose onMediaHardwareTierUpdated`);
      assert.ok(src.includes('onOptimizerUpdated'), `${label} must expose onOptimizerUpdated`);
    }
    assert.ok(preloadJs.includes('getPerformancePrefs') && preloadJs.includes('setPerformancePrefs') && preloadJs.includes('peekNavAction'));
  });

  // -------------------------------------------------------------------------
  // 4. Zen Stable (v1.25b) Parity Upgrades
  // -------------------------------------------------------------------------
  await test('Zen Parity: 3-dot Space Gradient + Texture in #space-menu-popover', () => {
    const popoverIdx = indexHtml.indexOf('id="space-menu-popover"');
    assert.ok(popoverIdx !== -1, 'Missing #space-menu-popover in index.html');
    const popoverChunk = indexHtml.slice(popoverIdx, popoverIdx + 4500);
    assert.ok(popoverChunk.includes('id="color-wheel-stage"'), '#space-menu-popover must preserve #color-wheel-stage');
    assert.ok(popoverChunk.includes('id="color-wheel-puck"'), '#space-menu-popover must preserve #color-wheel-puck');
    assert.ok(popoverChunk.includes('id="space-zen-dots-layer"'), '#space-menu-popover must have #space-zen-dots-layer');
    assert.ok(popoverChunk.includes('data-texture="clean"'), '#space-menu-popover must have Clean texture option');
    assert.ok(popoverChunk.includes('data-texture="grain"'), '#space-menu-popover must have Grain texture option');
    assert.ok(popoverChunk.includes('data-texture="aurora"'), '#space-menu-popover must have Aurora texture option');
    assert.ok(appJs.includes('space-zen-dots-layer') && appJs.includes('themeTexture'));
  });

  await test('Zen Parity: Tab Sleep Settings + Favorites/Pinned protection + Never-Sleep allowlist in _runLowSpecGovernor', () => {
    // UI controls in index.html
    for (const id of [
      'settings-performance-sleep-card',
      'settings-motion-tier-mode',
      'settings-tab-sleep-idle-ms',
      'settings-max-live-tabs-override',
      'settings-protect-pinned-favorites-sleep',
      'settings-never-sleep-hosts',
    ]) {
      assert.ok(indexHtml.includes(`id="${id}"`), `Missing Settings control #${id} in index.html`);
    }

    // Behavioral tests for protection helpers
    const h = loadMainHelpers({
      persistedState: {
        settings: {
          protectPinnedAndFavoritesFromSleep: true,
          neverSleepHosts: ['https://ha.local:8123/lovelace', 'grafana.internal', '192.168.1.50:3000'],
        },
        favoritesByProfile: {
          work: [{ id: 'fav_1', url: 'https://mail.example.com' }],
        },
        spaces: [
          {
            id: 'sp_1',
            pinned: [
              { id: 'pin_1', url: 'https://docs.example.com' },
              { id: 'fld_1', type: 'folder', children: [{ id: 'pin_nested', url: 'https://nested.example.com' }] },
            ],
          },
        ],
      },
    });
    const prefs = h.getPerformancePrefs();
    assert.equal(prefs.protectPinnedAndFavoritesFromSleep, true);
    assert.equal(h.isLanCameraUrl('http://192.168.1.20:1984/stream.html'), true);
    assert.equal(h.isLanCameraUrl('http://127.0.0.1:1984/'), true);
    assert.equal(h.isLanCameraUrl('https://youtube.com:1984/'), false);
    assert.equal(h.isHostProtectedFromSleep('http://192.168.1.20:1984/'), true);
    assert.equal(h.isHostProtectedFromSleep('https://ha.local:8123/dash', prefs), true);
    assert.equal(h.isHostProtectedFromSleep('https://sub.grafana.internal/d/1', prefs), true);
    assert.equal(h.isHostProtectedFromSleep('http://192.168.1.50:3000/app', prefs), true);
    assert.equal(h.isHostProtectedFromSleep('https://example.com/', prefs), false);
    assert.equal(h.isTabPinnedOrFavorite('fav_1'), true);
    assert.equal(h.isTabPinnedOrFavorite('pin_1'), true);
    assert.equal(h.isTabPinnedOrFavorite('pin_nested'), true);
    assert.equal(h.isTabPinnedOrFavorite('today_1'), false);

    // Governor source contract
    const govSrc = extractFunctionSource(mainJs, 'async _runLowSpecGovernor(');
    assert.ok(govSrc.includes('isHostProtectedFromSleep(tabUrl, prefs)'));
    assert.ok(govSrc.includes('prefs.protectPinnedAndFavoritesFromSleep && isTabPinnedOrFavorite(tabId, entry)'));
    assert.ok(govSrc.includes('const idleDisabled = prefs.tabSleepIdleMs === 0;'));
    assert.ok(govSrc.includes('idleDisabled\n          ? isCriticalPressure'));
  });

  await test('Zen Parity: LAN WebRTC isPrivateLan-before-configured order in syncWebRtcPolicyForUrl', () => {
    const idx = mainJs.indexOf('const syncWebRtcPolicyForUrl = (navUrl) => {');
    assert.ok(idx !== -1, 'Missing syncWebRtcPolicyForUrl in main.js');
    const fnBody = mainJs.slice(idx, idx + 850);
    assert.ok(fnBody.includes("if (meta?.isTor || meta?.isEphemeral)"));
    assert.ok(fnBody.includes("wc.setWebRTCIPHandlingPolicy(isPrivateLan ? 'default' : configured);"));
    // Verify it does NOT early-return on disable_non_proxied_udp before checking isPrivateLan
    const lanPos = fnBody.indexOf('const isPrivateLan');
    const applyPos = fnBody.indexOf("wc.setWebRTCIPHandlingPolicy(isPrivateLan ? 'default' : configured)");
    assert.ok(lanPos > 0 && applyPos > lanPos, 'isPrivateLan must be evaluated before setting WebRTC IP policy');
  });

  await test('Zen Parity: Peek Cmd/Ctrl+Enter + Split-from-Peek + Back/Fwd/Copy-URL + Alt+Click Split View + Collapsed-Folder Active Peek', () => {
    for (const id of ['btn-peek-back', 'btn-peek-forward', 'btn-peek-copy', 'btn-peek-split', 'btn-peek-expand']) {
      assert.ok(indexHtml.includes(`id="${id}"`), `Missing Peek button #${id} in index.html`);
    }
    assert.ok(mainJs.includes("ipcMain.handle('arc:peek-nav-action'"), 'main.js must register arc:peek-nav-action');
    assert.ok(mainJs.includes("'peek-expand-tab'") && mainJs.includes("'peek-close'"), 'main.js must handle Peek keyboard shortcuts');
    assert.ok(webPreloadJs.includes('function setupAltClickSplitViewLinks('), 'web_preload.js must wire Alt+Click Split View links');
    assert.ok(webPreloadJs.includes("disposition: 'split-view'"), 'web_preload.js must emit disposition: split-view');
    assert.ok(appJs.includes("payload.disposition === 'split-view'") || appJs.includes("disposition === 'split-view'"), 'app.js must handle split-view open-url disposition');
    assert.ok(appJs.includes('btn-peek-split') || appJs.includes('btnPeekSplit'), 'app.js must wire Split-from-Peek');
    assert.ok(appJs.includes('folder-collapsed-peek-list'), 'app.js must render .folder-collapsed-peek-list for collapsed folders');
    assert.ok(stylesCss.includes('.folder-collapsed-peek-list'), 'styles.css must style .folder-collapsed-peek-list');
    assert.ok(stylesCss.includes('.favorite-tile.is-hibernated'), 'styles.css must style sleeping Favorite tile badge');
  });

  // -------------------------------------------------------------------------
  // 5. NixOS omni-helium Derivation & Canonical MV3 Extension
  // -------------------------------------------------------------------------
  await test('flake.nix omni-helium derivation: pinned Helium rev, single merged flags, Haswell bridge, dynamic raster, tmpfs cache, single helium.desktop', () => {
    assert.ok(flakeNix.includes('449c7ce94f72f551faa9ed7f6ccb350a8f4d1487'), 'flake.nix must pin exact cached Helium rev');
    assert.ok(!/helium-browser-nix-flake\.inputs\.nixpkgs\.follows/.test(flakeNix), 'Must NOT add nixpkgs.follows so cached Helium store path is reused');
    assert.ok(flakeNix.includes('omni-helium-hw-media-ext = omniHeliumExt;'));
    assert.ok(flakeNix.includes('omni-helium = omniHelium;'));
    assert.ok(flakeNix.includes('src = ./app/extensions/omni-hw-media-ext;'));
    assert.ok(flakeNix.includes('HELIUM_BIN="${heliumPkg}/opt/helium/helium"'));
    assert.ok(flakeNix.includes('upstream-env.sh'));
    assert.ok(flakeNix.includes('libomni_i965_vaapi_bridge.so'));
    assert.ok(flakeNix.includes('50_mesa.json'));
    assert.ok(flakeNix.includes('--render-node-override='));
    assert.ok(flakeNix.includes('--num-raster-threads=2'));
    assert.ok(flakeNix.includes('--num-raster-threads=4'));
    assert.ok(flakeNix.includes('WebRtcHideLocalIpsWithMdns'));
    assert.ok(flakeNix.includes('helium-cache'));
    assert.ok(flakeNix.includes('ln -s helium "$out/bin/omni-helium"'));
    assert.ok(flakeNix.includes('$out/share/applications/helium.desktop'));
  });

  await test('app/extensions/omni-hw-media-ext manifest, LAN camera guard & background.js autoDiscardable: false behavioral check', () => {
    // Manifest schema & valid Chromium URLPattern matches
    assert.equal(extManifest.manifest_version, 3);
    assert.ok(Array.isArray(extManifest.permissions) && extManifest.permissions.includes('tabs'));
    assert.equal(extManifest.background && extManifest.background.service_worker, 'background.js');
    assert.equal(extManifest.content_scripts.length, 2);
    for (const cs of extManifest.content_scripts) {
      assert.equal(cs.world, 'MAIN');
      assert.equal(cs.run_at, 'document_start');
      for (const pat of cs.matches) {
        assert.ok(!/\d+\.\*/.test(pat), `Invalid Chromium URLPattern partial IP wildcard in matches: ${pat}`);
      }
    }

    // Syntax check all 3 extension scripts
    for (const f of ['omni_yt_hw_media.js', 'omni_lan_camera_guard.js', 'background.js']) {
      const res = spawnSync(process.execPath, ['--check', path.join(extDir, f)], { encoding: 'utf8' });
      assert.equal(res.status, 0, `node --check failed for ${f}: ${res.stderr}`);
    }

    // Behavioral check: background.js sets autoDiscardable: false on LAN :1984 and /go2rtc tabs, NOT public sites
    const updatedCalls = [];
    let onUpdatedCb = null;
    const bgCtx = {
      URL,
      Number,
      String,
      Boolean,
      Array,
      chrome: {
        runtime: {
          lastError: null,
          onStartup: { addListener() {} },
          onInstalled: { addListener() {} },
        },
        tabs: {
          query(_q, cb) {
            cb([
              { id: 10, url: 'http://192.168.1.20:1984/stream.html', autoDiscardable: true },
              { id: 11, url: 'https://news.ycombinator.com/', autoDiscardable: true },
              { id: 12, url: 'http://127.0.0.1:8080/go2rtc', autoDiscardable: true },
              { id: 13, url: 'http://192.168.1.20:1984/already-protected', autoDiscardable: false },
            ]);
          },
          update(tabId, props) {
            updatedCalls.push({ tabId, props });
            return Promise.resolve();
          },
          onUpdated: { addListener(fn) { onUpdatedCb = fn; } },
          onCreated: { addListener() {} },
        },
      },
    };
    vm.createContext(bgCtx);
    vm.runInContext(extBgJs, bgCtx);
    assert.deepEqual(plain(updatedCalls), [
      { tabId: 10, props: { autoDiscardable: false } },
      { tabId: 12, props: { autoDiscardable: false } },
    ]);
    assert.equal(typeof onUpdatedCb, 'function');
    onUpdatedCb(22, { url: 'http://10.0.0.5:1984/live' }, { id: 22, url: 'http://10.0.0.5:1984/live', autoDiscardable: true });
    assert.deepEqual(plain(updatedCalls[2]), { tabId: 22, props: { autoDiscardable: false } });

    // Behavioral check: omni_lan_camera_guard.js activates on :1984 and injects contain: layout paint + BG yield
    const camStyles = [];
    const camDocEl = {
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = String(v); },
      removeAttribute(k) { delete this.attrs[k]; },
      appendChild(el) { camStyles.push(el); return el; },
    };
    const camListeners = {};
    const camDoc = {
      hidden: false,
      documentElement: camDocEl,
      head: camDocEl,
      getElementById(id) { return camStyles.find((s) => s.id === id) || null; },
      createElement(tag) { return { tagName: tag.toUpperCase(), id: '', textContent: '', setAttribute() {} }; },
      querySelectorAll() { return []; },
      addEventListener(ev, fn) { (camListeners[ev] = camListeners[ev] || []).push(fn); },
    };
    function FakeHME() {}
    Object.defineProperty(FakeHME.prototype, 'playbackRate', {
      configurable: true,
      enumerable: true,
      get() { return this._rate ?? 1; },
      set(v) { this._rate = v; },
    });
    const camCtx = {
      window: null,
      location: { hostname: '192.168.1.20', port: '1984' },
      document: camDoc,
      HTMLMediaElement: FakeHME,
      MutationObserver: class { observe() {} disconnect() {} },
      WeakMap,
      WeakSet,
      Set,
      Object,
      Symbol,
      Number,
      String,
      Boolean,
      Math,
      Date,
      setTimeout,
      clearTimeout,
      setInterval: () => 1,
      clearInterval() {},
      addEventListener() {},
    };
    camCtx.window = camCtx;
    vm.createContext(camCtx);
    vm.runInContext(extCamJs, camCtx);
    assert.equal(camCtx.__OMNI_LAN_CAMERA_GUARD__.active, true);
    assert.equal(camCtx.__OMNI_LAN_CAMERA_GUARD__.reason, 'port-1984');
    assert.ok(camStyles.some((s) => s.textContent.includes('contain: layout paint')));
    // Trigger hidden visibilitychange -> paint-only yield attribute stamped
    camDoc.hidden = true;
    for (const fn of camListeners.visibilitychange || []) fn();
    assert.equal(camDocEl.attrs['data-omni-camera-bg-yield'], '1');
  });

  console.log(`\nSUMMARY: ${passed} passed, ${failures.length} failed.`);
  if (failures.length > 0) {
    process.exit(1);
  }
  console.log(`ALL_ADAPTIVE_PERF_ZEN_PARITY_AND_HELIUM_TESTS_PASSED (${passed}/${passed})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
