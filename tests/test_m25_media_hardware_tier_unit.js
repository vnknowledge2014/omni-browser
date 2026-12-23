#!/usr/bin/env node
'use strict';

/**
 * M25 Adaptive 3-Tier Hardware Video & Audio Engine — Renderer UI Unit Suite
 *
 * Verifies:
 *  1. index.html contains all required Settings, Sidebar Audio Mini-Player,
 *     and Site Control Center IDs, option values, labels, and ARIA attributes.
 *  2. styles.css contains responsive narrow-sidebar rules, tier badges
 *     (data-tier="1"|"2"|"3"), Audio-Only active dark/light styles, and
 *     modern-web-guidance patterns (base-select, switch accent-color, focus-visible).
 *  3. app.js passes `node --check`, binds all new DOM refs, invokes the
 *     window.arc hardware media tier bridge methods, and passes behavioral
 *     synchronization tests for Tier 1/2/3 snapshots, codec policy switches,
 *     YouTube Audio-Only toggles, and push updates.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const HTML_PATH = path.join(ROOT, 'app', 'src', 'renderer', 'index.html');
const CSS_PATH = path.join(ROOT, 'app', 'src', 'renderer', 'styles.css');
const JS_PATH = path.join(ROOT, 'app', 'src', 'renderer', 'app.js');

const html = fs.readFileSync(HTML_PATH, 'utf8');
const css = fs.readFileSync(CSS_PATH, 'utf8');
const js = fs.readFileSync(JS_PATH, 'utf8');

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`  FAIL  ${name}\n        ${err && err.message ? err.message : err}`);
  }
}

function assertRegex(haystack, regex, msg) {
  assert.ok(regex.test(haystack), msg || `Expected match for ${regex}`);
}

/**
 * Extracts a function block from app.js by exact declaration signature for
 * direct isolated behavioral unit testing inside a clean VM context.
 */
function extractFunctionSource(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `Could not find ${signature} in app.js`);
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

function makeMockEl(id) {
  const attrs = new Map();
  const classes = new Set();
  return {
    id,
    value: '',
    checked: false,
    textContent: '',
    title: '',
    hidden: false,
    dataset: {},
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    classList: {
      toggle(cls, force) {
        if (force === undefined) {
          if (classes.has(cls)) { classes.delete(cls); return false; }
          classes.add(cls); return true;
        }
        if (force) classes.add(cls);
        else classes.delete(cls);
        return Boolean(force);
      },
      contains(cls) { return classes.has(cls); },
    },
  };
}

async function main() {
  console.log('Running M25 Hardware Video & Audio Engine UI unit tests...\n');

  // -------------------------------------------------------------------------
  // 1. HTML Markup & Accessibility Verification (index.html)
  // -------------------------------------------------------------------------
  await test('HTML: General settings panel contains #settings-hardware-media-card after second .settings-card', () => {
    const generalPanelMatch = html.match(
      /<section\b[^>]*data-settings-panel="general"[^>]*>([\s\S]*?)<\/section>/
    );
    assert.ok(generalPanelMatch, 'Expected general settings panel section');
    const panelHtml = generalPanelMatch[1];
    const defaultBtnIdx = panelHtml.indexOf('id="settings-btn-default-browser"');
    const hwCardIdx = panelHtml.indexOf('id="settings-hardware-media-card"');
    assert.ok(defaultBtnIdx !== -1, 'Expected existing settings-btn-default-browser row');
    assert.ok(hwCardIdx !== -1, 'Expected #settings-hardware-media-card in general panel');
    assert.ok(
      hwCardIdx > defaultBtnIdx,
      '#settings-hardware-media-card must be placed right after the second .settings-card'
    );
    assertRegex(
      panelHtml,
      /<div[^>]*id="settings-hardware-media-card"[^>]*class="[^"]*\bsettings-card\b[^"]*"/,
      '#settings-hardware-media-card must have class settings-card'
    );
  });

  await test('HTML: Settings Hardware Media card header, tier badge, GPU desc, and codecs pill', () => {
    assertRegex(html, /Hardware Video &amp; Audio Engine/, 'Missing card header title');
    assertRegex(
      html,
      /<span[^>]*id="settings-hw-media-tier-badge"[^>]*class="[^"]*\bstatus-chip\b[^"]*"[^>]*data-tier="auto"[^>]*>Detecting…<\/span>/,
      'Missing #settings-hw-media-tier-badge with class="status-chip" and data-tier="auto"'
    );
    assertRegex(html, /Detected Silicon &amp; Audio SIMD/, 'Missing Row 1 title');
    assertRegex(
      html,
      /<div[^>]*id="settings-hw-media-gpu-desc"[^>]*class="[^"]*\bsettings-row-desc\b[^"]*"[^>]*>Probing GPU hardware decoder &amp; CPU SIMD audio…<\/div>/,
      'Missing #settings-hw-media-gpu-desc'
    );
    assertRegex(
      html,
      /<span[^>]*id="settings-hw-media-codecs-pill"[^>]*class="[^"]*\bstatus-chip\b[^"]*"[^>]*>H\.264 • Opus<\/span>/,
      'Missing #settings-hw-media-codecs-pill'
    );
  });

  await test('HTML: Codec policy <select> has accessible label, ARIA attrs, and all 3 required option values', () => {
    assertRegex(
      html,
      /<label[^>]*for="settings-media-codec-policy"[^>]*>Video Codec Optimization Policy<\/label>/,
      'Expected explicit <label for="settings-media-codec-policy">'
    );
    const selectMatch = html.match(
      /<select\b[^>]*id="settings-media-codec-policy"[^>]*>([\s\S]*?)<\/select>/
    );
    assert.ok(selectMatch, 'Missing <select id="settings-media-codec-policy">');
    const selectOpenTag = selectMatch[0].slice(0, selectMatch[0].indexOf('>') + 1);
    const selectBody = selectMatch[1];

    assertRegex(selectOpenTag, /class="[^"]*\bsettings-select\b[^"]*"/, 'Select must have class settings-select');
    assertRegex(selectOpenTag, /aria-label="Video Codec Optimization Policy"/, 'Select missing aria-label');
    assertRegex(selectOpenTag, /aria-describedby="settings-hw-media-policy-desc"/, 'Select missing aria-describedby');

    assertRegex(
      selectBody,
      /<option\s+value="auto">Auto \(Hardware-Matched — Recommended\)<\/option>/,
      'Missing auto option'
    );
    assertRegex(
      selectBody,
      /<option\s+value="max_resolution">Max Resolution \(Allow Software VP9\/AV1 4K\)<\/option>/,
      'Missing max_resolution option'
    );
    assertRegex(
      selectBody,
      /<option\s+value="battery_music_saver">Battery &amp; Music Saver \(Force HW H\.264 \+ Ambient Off\)<\/option>/,
      'Missing battery_music_saver option'
    );
  });

  await test('HTML: Settings YouTube Audio-Only switch has native switch/role="switch" and ARIA attributes', () => {
    assertRegex(
      html,
      /<label[^>]*for="settings-youtube-audio-only"[^>]*>YouTube Audio-Only Music Mode<\/label>/,
      'Missing explicit label for #settings-youtube-audio-only'
    );
    assertRegex(
      html,
      /Stream Opus 251 audio with video rendering off \(~2–4% CPU\)/,
      'Missing YouTube Audio-Only description'
    );
    assertRegex(
      html,
      /<label class="arc-switch">\s*<input[^>]*id="settings-youtube-audio-only"[^>]*type="checkbox"[^>]*switch[^>]*role="switch"[^>]*aria-label="YouTube Audio-Only Music Mode"[^>]*>\s*<span class="arc-slider"><\/span>\s*<\/label>/,
      'Missing accessible .arc-switch for #settings-youtube-audio-only'
    );
  });

  await test('HTML: Sidebar #audio-mini-player includes #btn-audio-only-mode beside #btn-audio-mute', () => {
    const miniPlayerMatch = html.match(
      /<div\b[^>]*id="audio-mini-player"[^>]*>([\s\S]*?)<\/div>\s*\n\s*<!-- Row 6C:/
    );
    assert.ok(miniPlayerMatch, 'Missing #audio-mini-player block');
    const block = miniPlayerMatch[1];
    assertRegex(
      block,
      /<button[^>]*id="btn-audio-only-mode"[^>]*class="[^"]*\bpill-mini-btn\b[^"]*"[^>]*type="button"[^>]*aria-pressed="false"[^>]*title="Toggle YouTube Audio-Only Music Mode \(Opus 251, Video Off\)"[^>]*>Audio Only<\/button>/,
      'Missing #btn-audio-only-mode with aria-pressed="false" inside #audio-mini-player'
    );
    assert.ok(block.includes('id="btn-audio-mute"'), 'Expected #btn-audio-mute beside #btn-audio-only-mode');
  });

  await test('HTML: Site Control Popover includes #scc-youtube-audio-only-row right below #scc-youtube-adblock-row', () => {
    const adblockIdx = html.indexOf('id="scc-youtube-adblock-row"');
    const audioOnlyIdx = html.indexOf('id="scc-youtube-audio-only-row"');
    const footerIdx = html.indexOf('class="scc-shields-footer"');
    assert.ok(adblockIdx !== -1, 'Missing #scc-youtube-adblock-row');
    assert.ok(audioOnlyIdx !== -1, 'Missing #scc-youtube-audio-only-row');
    assert.ok(
      audioOnlyIdx > adblockIdx && audioOnlyIdx < footerIdx,
      '#scc-youtube-audio-only-row must sit right below #scc-youtube-adblock-row and above .scc-shields-footer'
    );
    const slice = html.slice(audioOnlyIdx, footerIdx);
    assertRegex(slice, /class="shields-row scc-shields-subrow"/, 'Row missing shields-row scc-shields-subrow classes');
    assertRegex(slice, /YouTube Audio-Only Mode/, 'Missing SCC row heading');
    assertRegex(
      slice,
      /<div[^>]*id="scc-youtube-audio-only-meta"[^>]*class="shields-meta"[^>]*>Opus 251 audio • Video off \(~2–4% CPU\)<\/div>/,
      'Missing #scc-youtube-audio-only-meta'
    );
    assertRegex(
      slice,
      /<input[^>]*id="toggle-scc-youtube-audio-only"[^>]*type="checkbox"[^>]*switch[^>]*role="switch"[^>]*aria-label="Enable YouTube Audio-Only Music Mode"/,
      'Missing #toggle-scc-youtube-audio-only accessible switch input'
    );
  });

  // -------------------------------------------------------------------------
  // 2. CSS Rules & Modern Web Guidance Compliance (styles.css)
  // -------------------------------------------------------------------------
  await test('CSS: Balanced braces across entire styles.css', () => {
    let depth = 0;
    let inComment = false;
    for (let i = 0; i < css.length; i += 1) {
      if (inComment) {
        if (css[i] === '*' && css[i + 1] === '/') { inComment = false; i += 1; }
        continue;
      }
      if (css[i] === '/' && css[i + 1] === '*') { inComment = true; i += 1; continue; }
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      assert.ok(depth >= 0, `Unmatched closing brace near index ${i}`);
    }
    assert.equal(depth, 0, `Unclosed CSS blocks remaining: ${depth}`);
  });

  await test('CSS: Active Audio-Only pill, narrow sidebar overflow protection, and light theme override', () => {
    assertRegex(css, /#btn-audio-only-mode\[aria-pressed="true"\]/, 'Missing #btn-audio-only-mode[aria-pressed="true"]');
    assertRegex(
      css,
      /\.arc-window\[data-glass-mode="light"\]\s+#btn-audio-only-mode\[aria-pressed="true"\]/,
      'Missing light theme override for #btn-audio-only-mode[aria-pressed="true"]'
    );
    assertRegex(css, /\.audio-mini-actions\s*\{[\s\S]*?flex-shrink:\s*0;/, 'Missing non-shrinking .audio-mini-actions');
    assertRegex(
      css,
      /\.audio-mini-player\s+\.pill-mini-btn\s*\{[\s\S]*?white-space:\s*nowrap;/,
      'Missing white-space: nowrap on .audio-mini-player .pill-mini-btn'
    );
  });

  await test('CSS: Hardware tier badge data-tier="1"|"2"|"3"|"auto" and codecs pill rules', () => {
    assertRegex(css, /#settings-hw-media-tier-badge\[data-tier="auto"\]/, 'Missing data-tier="auto" rule');
    assertRegex(css, /#settings-hw-media-tier-badge\[data-tier="1"\]/, 'Missing data-tier="1" rule');
    assertRegex(css, /#settings-hw-media-tier-badge\[data-tier="2"\]/, 'Missing data-tier="2" rule');
    assertRegex(css, /#settings-hw-media-tier-badge\[data-tier="3"\]/, 'Missing data-tier="3" rule');
    assertRegex(css, /#settings-hw-media-codecs-pill\s*\{/, 'Missing #settings-hw-media-codecs-pill rule');
  });

  await test('CSS: modern-web-guidance branded-select-styling, switch accent-color, focus-visible, and forced-colors', () => {
    assertRegex(css, /@supports\s*\(appearance:\s*base-select\)/, 'Missing @supports (appearance: base-select) guard');
    assertRegex(css, /#settings-media-codec-policy::picker\(select\)/, 'Missing ::picker(select) rule');
    assertRegex(css, /#settings-media-codec-policy::picker-icon/, 'Missing ::picker-icon rule');
    assertRegex(css, /#settings-media-codec-policy\s+option::checkmark/, 'Missing option::checkmark rule');
    assertRegex(css, /\.arc-switch\s+input\[type="checkbox"\]\[switch\][\s\S]*?accent-color:/, 'Missing switch accent-color rule');
    assertRegex(css, /#settings-media-codec-policy:focus-visible/, 'Missing :focus-visible outline for codec policy select');
    assertRegex(css, /@media\s*\(forced-colors:\s*active\)/, 'Missing forced-colors high-contrast fallback');
  });

  // -------------------------------------------------------------------------
  // 3. JavaScript Syntax Check & Contract Wiring (app.js)
  // -------------------------------------------------------------------------
  await test('JS: `node --check app/src/renderer/app.js` passes with zero syntax errors', () => {
    const res = spawnSync(process.execPath, ['--check', JS_PATH], { encoding: 'utf8' });
    assert.equal(res.status, 0, `node --check failed: ${res.stderr || res.stdout}`);
  });

  await test('JS: app.js binds all new DOM IDs and references full window.arc bridge contract', () => {
    const requiredIds = [
      'btn-audio-only-mode',
      'scc-youtube-audio-only-row',
      'scc-youtube-audio-only-meta',
      'toggle-scc-youtube-audio-only',
      'settings-hardware-media-card',
      'settings-hw-media-tier-badge',
      'settings-hw-media-gpu-desc',
      'settings-hw-media-codecs-pill',
      'settings-media-codec-policy',
      'settings-youtube-audio-only',
    ];
    for (const id of requiredIds) {
      assert.ok(
        js.includes(`document.getElementById('${id}')`),
        `Expected els binding for '${id}' in app.js`
      );
    }

    const requiredBridgeSymbols = [
      'getMediaHardwareTier',
      'setMediaCodecPolicy',
      'setYouTubeAudioOnly',
      'onMediaHardwareTierUpdated',
      'applyMediaHardwareTierSnapshot',
      'hydrateMediaHardwareTier',
    ];
    for (const sym of requiredBridgeSymbols) {
      assert.ok(js.includes(sym), `Expected bridge/helper symbol '${sym}' in app.js`);
    }
  });

  // -------------------------------------------------------------------------
  // 4. Behavioral Synchronization Tests (VM Harness over real app.js functions)
  // -------------------------------------------------------------------------
  await test('Behavior: applyMediaHardwareTierSnapshot, policy updates, Audio-Only sync, and push events', async () => {
    const fnSources = [
      extractFunctionSource(js, 'function normalizeMediaCodecPolicy('),
      extractFunctionSource(js, 'function isYouTubeOriginHost('),
      extractFunctionSource(js, 'function syncMediaAudioOnlyControls('),
      extractFunctionSource(js, 'function applyMediaHardwareTierSnapshot('),
      extractFunctionSource(js, 'async function hydrateMediaHardwareTier('),
      extractFunctionSource(js, 'async function updateMediaCodecPolicy('),
      extractFunctionSource(js, 'async function updateYouTubeAudioOnly('),
    ].join('\n\n');

    const mockEls = {
      settingsHwMediaTierBadge: makeMockEl('settings-hw-media-tier-badge'),
      settingsHwMediaGpuDesc: makeMockEl('settings-hw-media-gpu-desc'),
      settingsHwMediaCodecsPill: makeMockEl('settings-hw-media-codecs-pill'),
      settingsMediaCodecPolicy: makeMockEl('settings-media-codec-policy'),
      settingsYoutubeAudioOnly: makeMockEl('settings-youtube-audio-only'),
      toggleSccYoutubeAudioOnly: makeMockEl('toggle-scc-youtube-audio-only'),
      btnAudioOnlyMode: makeMockEl('btn-audio-only-mode'),
      sccYoutubeAudioOnlyRow: makeMockEl('scc-youtube-audio-only-row'),
      sccYoutubeAudioOnlyMeta: makeMockEl('scc-youtube-audio-only-meta'),
    };

    const calls = { get: 0, setPolicy: [], setAudioOnly: [], toasts: [], saves: 0 };
    let liveSnap = {
      ok: true,
      tier: 1,
      tierId: 'tier1_legacy_h264',
      tierLabel: 'Tier 1 • H.264 HW',
      gpuSummary: 'Intel Iris Pro P5200 (i965 VA-API)',
      cpuSummary: 'Intel Core i7-4980HQ',
      audioSimd: 'AVX2 + FMA',
      policy: 'auto',
      youtubeAudioOnly: false,
      effective: {
        videoCodecs: ['H.264'],
        blockedMseVideoCodecs: ['AV1', 'VP9'],
        audioCodecs: ['Opus 251', 'AAC'],
        disableYouTubeAmbient: true,
      },
    };

    const sandbox = {
      URL,
      Set,
      Object,
      Array,
      Boolean,
      Number,
      String,
      VALID_MEDIA_CODEC_POLICIES: new Set(['auto', 'max_resolution', 'battery_music_saver']),
      MEDIA_CODEC_POLICY_LABELS: {
        auto: 'Auto (Hardware-Matched)',
        max_resolution: 'Max Resolution (VP9/AV1 4K)',
        battery_music_saver: 'Battery & Music Saver (H.264)',
      },
      mediaHardwareTierSnapshot: null,
      focusedPaneTabId: 'tab-yt-1',
      els: mockEls,
      appState: { settings: {} },
      ensureSettingsAndMaxObjects() {
        if (!sandbox.appState.settings) sandbox.appState.settings = {};
      },
      scheduleSave() { calls.saves += 1; },
      flushPendingSave() {},
      showToast(msg) { calls.toasts.push(msg); },
      detectClientOsPlatform(p) { return String(p || 'linux').toLowerCase(); },
      syncMotionTierDomAttributes() {},
      api: null,
      window: {
        arc: {
          async getMediaHardwareTier() {
            calls.get += 1;
            return { ...liveSnap };
          },
          async setMediaCodecPolicy(policy) {
            calls.setPolicy.push(policy);
            liveSnap = {
              ...liveSnap,
              policy,
              effective:
                policy === 'max_resolution'
                  ? {
                      videoCodecs: ['H.264', 'VP9', 'AV1'],
                      blockedMseVideoCodecs: [],
                      audioCodecs: ['Opus 251'],
                      disableYouTubeAmbient: false,
                    }
                  : liveSnap.effective,
            };
            return { ...liveSnap };
          },
          async setYouTubeAudioOnly(enabled, tabId) {
            calls.setAudioOnly.push({ enabled, tabId });
            liveSnap = { ...liveSnap, youtubeAudioOnly: Boolean(enabled) };
            return { ...liveSnap };
          },
        },
      },
    };

    vm.createContext(sandbox);
    vm.runInContext(fnSources, sandbox);

    // 1) Initial hydration — Tier 1 Haswell snapshot
    await sandbox.hydrateMediaHardwareTier();
    assert.equal(calls.get, 1);
    assert.equal(mockEls.settingsHwMediaTierBadge.dataset.tier, '1');
    assert.equal(mockEls.settingsHwMediaTierBadge.textContent, 'Tier 1 • H.264 HW');
    assert.match(mockEls.settingsHwMediaGpuDesc.textContent, /Iris Pro P5200/);
    assert.match(mockEls.settingsHwMediaGpuDesc.textContent, /Audio SIMD: AVX2 \+ FMA/);
    assert.equal(mockEls.settingsHwMediaCodecsPill.textContent, 'H.264 • Opus 251');
    assert.equal(mockEls.settingsMediaCodecPolicy.value, 'auto');
    assert.equal(mockEls.settingsYoutubeAudioOnly.checked, false);
    assert.equal(mockEls.toggleSccYoutubeAudioOnly.checked, false);
    assert.equal(mockEls.btnAudioOnlyMode.getAttribute('aria-pressed'), 'false');
    assert.equal(mockEls.btnAudioOnlyMode.textContent, 'Audio Only');

    // 2) Toggle Audio-Only ON -> all 4 controls & state.settings synchronize
    await sandbox.updateYouTubeAudioOnly(true, 'tab-yt-1');
    assert.deepEqual(calls.setAudioOnly[0], { enabled: true, tabId: 'tab-yt-1' });
    assert.equal(sandbox.appState.settings.youtubeAudioOnly, true);
    assert.equal(mockEls.settingsYoutubeAudioOnly.checked, true);
    assert.equal(mockEls.toggleSccYoutubeAudioOnly.checked, true);
    assert.equal(mockEls.btnAudioOnlyMode.getAttribute('aria-pressed'), 'true');
    assert.equal(mockEls.btnAudioOnlyMode.classList.contains('is-active'), true);
    assert.equal(mockEls.btnAudioOnlyMode.textContent, 'Audio Only ✓');
    assert.equal(mockEls.settingsHwMediaCodecsPill.textContent, 'Video Off • Opus 251');
    assert.equal(mockEls.sccYoutubeAudioOnlyRow.dataset.audioOnlyActive, 'true');
    assert.match(calls.toasts[calls.toasts.length - 1], /Audio-Only Mode Enabled/);

    // 3) Policy change to max_resolution -> updates bridge, state, and toast
    await sandbox.updateMediaCodecPolicy('max_resolution');
    assert.equal(calls.setPolicy[0], 'max_resolution');
    assert.equal(sandbox.appState.settings.mediaCodecPolicy, 'max_resolution');
    assert.equal(mockEls.settingsMediaCodecPolicy.value, 'max_resolution');
    assert.match(calls.toasts[calls.toasts.length - 1], /Max Resolution/);

    // 4) Tier 3 Modern AV1 snapshot + Audio-Only OFF push update
    sandbox.applyMediaHardwareTierSnapshot(
      {
        ok: true,
        tier: 3,
        tierId: 'tier3_modern_av1',
        tierLabel: 'Tier 3 • AV1 HW',
        gpuSummary: 'Apple M3 / Intel Arc AV1',
        cpuSummary: 'ARM64',
        audioSimd: 'NEON',
        policy: 'auto',
        youtubeAudioOnly: false,
        effective: {
          videoCodecs: ['AV1', 'VP9', 'H.264'],
          blockedMseVideoCodecs: [],
          audioCodecs: ['Opus 251'],
          disableYouTubeAmbient: false,
        },
      },
      { persist: true }
    );
    assert.equal(mockEls.settingsHwMediaTierBadge.dataset.tier, '3');
    assert.equal(mockEls.settingsHwMediaTierBadge.textContent, 'Tier 3 • AV1 HW');
    assert.equal(mockEls.settingsHwMediaCodecsPill.textContent, 'AV1 / VP9 / H.264 • Opus 251');
    assert.equal(mockEls.settingsMediaCodecPolicy.value, 'auto');
    assert.equal(mockEls.settingsYoutubeAudioOnly.checked, false);
    assert.equal(mockEls.toggleSccYoutubeAudioOnly.checked, false);
    assert.equal(mockEls.btnAudioOnlyMode.getAttribute('aria-pressed'), 'false');
    assert.equal(mockEls.btnAudioOnlyMode.classList.contains('is-active'), false);
    assert.equal(mockEls.btnAudioOnlyMode.textContent, 'Audio Only');

    // 5) YouTube host matching precision
    assert.equal(sandbox.isYouTubeOriginHost('www.youtube.com'), true);
    assert.equal(sandbox.isYouTubeOriginHost('music.youtube.com'), true);
    assert.equal(sandbox.isYouTubeOriginHost('youtu.be'), true);
    assert.equal(sandbox.isYouTubeOriginHost('https://m.youtube.com/watch?v=123'), true);
    assert.equal(sandbox.isYouTubeOriginHost('notyoutube.com'), false);
    assert.equal(sandbox.isYouTubeOriginHost('example.com'), false);
  });

  console.log(`\nSummary: ${passed} passed, ${failures.length} failed.`);
  if (failures.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
