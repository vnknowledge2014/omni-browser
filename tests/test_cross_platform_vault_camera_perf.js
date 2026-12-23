'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const mainJs = fs.readFileSync(path.join(ROOT, 'app/src/main.js'), 'utf8');
const webPreloadJs = fs.readFileSync(path.join(ROOT, 'app/src/web_preload.js'), 'utf8');
const mediaSnifferJs = fs.readFileSync(path.join(ROOT, 'app/src/media_sniffer.js'), 'utf8');
const stylesCss = fs.readFileSync(path.join(ROOT, 'app/src/renderer/styles.css'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'app/src/renderer/index.html'), 'utf8');
const credBubbleHtml = fs.readFileSync(path.join(ROOT, 'app/src/renderer/credential_bubble.html'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'app/src/renderer/app.js'), 'utf8');
const bridgeJs = fs.readFileSync(
  path.join(ROOT, 'src/brave/components/omni_shell/resources/chrome_omni_bridge.js'),
  'utf8'
);
const rustCargo = fs.readFileSync(path.join(ROOT, 're_arc_rust_core/Cargo.toml'), 'utf8');
const rustSystem = fs.readFileSync(path.join(ROOT, 're_arc_rust_core/src/system.rs'), 'utf8');
const MediaSniffer = require(path.join(ROOT, 'app/src/media_sniffer.js'));

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  PASS  ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  FAIL  ${name}\n        ${err.message}`);
    failed += 1;
  }
}

console.log('Running Cross-Platform Vault UI, Live Camera & Zero-Jank Perf tests...\n');

test('Save Password single-surface contract: invisible mirror in Electron, visible only in Native WebUI', () => {
  const bannerRuleMatch = stylesCss.match(/\.credential-prompt-banner\s*\{[\s\S]*?\}/);
  assert(bannerRuleMatch, 'Missing .credential-prompt-banner rule');
  assert(bannerRuleMatch[0].includes('opacity: 0;'), 'Mirror banner must set opacity: 0');
  assert(bannerRuleMatch[0].includes('pointer-events: none;'), 'Mirror banner must set pointer-events: none');
  assert(bannerRuleMatch[0].includes('overflow: hidden;'), 'Mirror banner must set overflow: hidden');
  assert(
    stylesCss.includes('html[data-omni-native-webui="1"] .credential-prompt-banner'),
    'Native WebUI must unhide .credential-prompt-banner'
  );
  assert(
    bridgeJs.includes("document.documentElement.dataset.omniNativeWebui = '1'"),
    'chrome_omni_bridge.js must stamp data-omni-native-webui="1"'
  );
  assert(
    mainJs.includes('topToolbarInset = isMain && !isFull && persistedState?.topToolbarVisible ? 46 : 0'),
    'positionCredentialBubbleRecord must anchor below top toolbar'
  );
});

test('Save Password overflow guards: .cred-prompt-mask, input, and title-group clamp long strings', () => {
  assert(indexHtml.includes('class="cred-prompt-title-group"'), 'index.html missing .cred-prompt-title-group');
  for (const [label, src] of [
    ['credential_bubble.html', credBubbleHtml],
    ['styles.css', stylesCss],
  ]) {
    const maskBlock = src.match(/\.cred-prompt-mask\s*\{[\s\S]*?\}/);
    assert(maskBlock, `${label} missing .cred-prompt-mask`);
    assert(maskBlock[0].includes('min-width: 0;'), `${label} .cred-prompt-mask missing min-width: 0`);
    assert(maskBlock[0].includes('overflow: hidden;'), `${label} .cred-prompt-mask missing overflow: hidden`);
    assert(
      maskBlock[0].includes('text-overflow: ellipsis;'),
      `${label} .cred-prompt-mask missing text-overflow: ellipsis`
    );
    assert(
      maskBlock[0].includes('white-space: nowrap;'),
      `${label} .cred-prompt-mask missing white-space: nowrap`
    );
  }
  assert(credBubbleHtml.includes('Math.min(12,'), 'credential_bubble.html should cap password bullet count');
  assert(appJs.includes('Math.min(12,'), 'app.js should cap password bullet count');
});

test('In-page Shadow-DOM autofill popup uses border-box, truncates long usernames, and flips above input', () => {
  assert(
    webPreloadJs.includes('*, *::before, *::after { box-sizing: border-box; }'),
    'Autofill shadow DOM missing box-sizing: border-box'
  );
  assert(
    webPreloadJs.includes('const placeBelow = spaceBelow >= estMenuH || spaceBelow >= spaceAbove;'),
    'Autofill popup must flip cleanly above input instead of overlapping input'
  );
  assert(
    webPreloadJs.includes('.u { flex: 1 1 0%; min-width: 0;'),
    'Autofill username .u missing flex truncation'
  );
});

test('Multi-camera live dashboard guardian: Shadow-DOM tracking, discard exemption & background yield', () => {
  assert(
    webPreloadJs.includes('function installGuestLiveStreamGuardian()'),
    'Missing installGuestLiveStreamGuardian in web_preload.js'
  );
  assert(
    webPreloadJs.includes('Element.prototype.attachShadow'),
    'Must track open ShadowRoot custom elements like go2rtc <video-rtc>'
  );
  assert(
    webPreloadJs.includes('suspendBackgroundSilentVideos') &&
      webPreloadJs.includes('resumeSuspendedLiveVideos'),
    'Must yield silent background live decoders and resume at live edge'
  );
  assert(
    webPreloadJs.includes('hasActiveLiveStream: Boolean(hasActiveLiveStream)'),
    'collect-discard-state must report hasActiveLiveStream'
  );
  assert(
    mainJs.includes("payload.type === 'live-stream-state'") &&
      mainJs.includes('Boolean(entry.hasActiveLiveStream)'),
    'main.js must persist and exempt entry.hasActiveLiveStream from auto-discard'
  );
});

test('Private LAN fast-path & MediaSniffer deduplication prevent main/UI thread storms on 192.168.1.20:1984', () => {
  assert(
    mainJs.includes('!isEphemeral && !isTor && isPrivateReqHost && reqHost === topHost'),
    'onBeforeRequest must fast-path same-origin private LAN traffic after PNA check'
  );
  assert(
    mainJs.includes('_lastMediaDetectedEmitByTab'),
    'onHeadersReceived must rate-limit media-detected shell IPC'
  );
  const sniffer = new MediaSniffer();
  const first = sniffer.sniff('tab_cam', {
    url: 'http://192.168.1.20:1984/api/stream.mp4?src=cam1',
    responseHeaders: { 'content-type': ['video/mp4'] },
  });
  assert(first && first.url.includes('cam1'), 'First live video URL should be recorded');
  const dup = sniffer.sniff('tab_cam', {
    url: 'http://192.168.1.20:1984/api/stream.mp4?src=cam1',
    responseHeaders: { 'content-type': ['video/mp4'] },
  });
  assert.strictEqual(dup, null, 'Duplicate stream URL must return null to avoid IPC storm');
  const m4s = sniffer.sniff('tab_cam', {
    url: 'http://192.168.1.20:1984/chunk_0042.m4s',
    responseHeaders: { 'content-type': ['video/iso.segment'] },
  });
  assert.strictEqual(m4s, null, '.m4s segments must be ignored by MediaSniffer');
});

test('Cross-platform OS parity (Linux Mint/Debian/Ubuntu/Arch/NixOS, Windows, macOS) & Tier-1 zero-jank CSS', () => {
  assert(
    mainJs.includes('/usr/lib/x86_64-linux-gnu/dri') &&
      mainJs.includes('/usr/lib/aarch64-linux-gnu/dri') &&
      mainJs.includes('/usr/lib64/dri') &&
      mainJs.includes('WaylandWindowDecorations'),
    'Linux multi-distro VA-API & Wayland flags missing in main.js'
  );
  assert(
    mainJs.includes('D3D11VideoDecoder') &&
      mainJs.includes('CalculateNativeWinOcclusion') &&
      mainJs.includes('re_arc_rust_core.dll'),
    'Windows D3D11 / occlusion / Rust DLL parity missing in main.js'
  );
  assert(
    rustCargo.includes('[target.\'cfg(unix)\'.dependencies]') &&
      rustSystem.includes('#[cfg(target_os = "windows")]') &&
      rustSystem.includes('GlobalMemoryStatusEx'),
    're_arc_rust_core must support macOS, Linux, and Windows natively'
  );
  assert(
    stylesCss.includes('html[data-hw-tier="1"] .arc-sidebar') &&
      stylesCss.includes('backdrop-filter: none !important;') &&
      stylesCss.includes('contain: layout style paint;'),
    'Tier-1 zero-jank compositing & CSS containment rules missing in styles.css'
  );
  assert(
    appJs.includes('document.documentElement.dataset.hwTier = tierAttr') &&
      appJs.includes('document.documentElement.dataset.optimizerProfile'),
    'app.js must stamp data-hw-tier & data-optimizer-profile on <html>'
  );
});

test('web_preload.js live-stream guardian has no Temporal Dead Zone and hooks ShadowRoot media events', () => {
  const chanDeclIdx = webPreloadJs.indexOf('const LIVE_STREAM_CHANNEL =');
  const flagDeclIdx = webPreloadJs.indexOf('let liveStreamGuardianInjected = false;');
  const fnDeclIdx = webPreloadJs.indexOf('function installGuestLiveStreamGuardian()');
  // Find every invocation of installGuestLiveStreamGuardian() (excluding the function declaration itself)
  const callRegex = /(?<!function\s)installGuestLiveStreamGuardian\s*\(\)/g;
  const callIndices = [];
  let m;
  while ((m = callRegex.exec(webPreloadJs)) !== null) {
    callIndices.push(m.index);
  }
  assert(chanDeclIdx > 0 && flagDeclIdx > 0 && fnDeclIdx > 0, 'Live-stream declarations must exist');
  assert(callIndices.length >= 1, 'installGuestLiveStreamGuardian() must be invoked');
  for (const idx of callIndices) {
    assert(
      idx > chanDeclIdx && idx > flagDeclIdx,
      `TDZ violation: installGuestLiveStreamGuardian() called at ${idx} before declarations (${chanDeclIdx}, ${flagDeclIdx})`
    );
  }
  assert(
    webPreloadJs.includes('function registerShadowRoot(sr)') &&
      webPreloadJs.includes("sr.addEventListener('play'") &&
      webPreloadJs.includes("'arc:guest-tab-visibility'") &&
      mainJs.includes("'arc:guest-tab-visibility'"),
    'ShadowRoot media listeners and arc:guest-tab-visibility IPC must be wired in main.js & web_preload.js'
  );
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
process.exit(failed === 0 ? 0 : 1);
