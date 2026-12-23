'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const webPreloadJs = fs.readFileSync(path.join(ROOT, 'app/src/web_preload.js'), 'utf8');
const mainJs = fs.readFileSync(path.join(ROOT, 'app/src/main.js'), 'utf8');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}:`, err && err.stack ? err.stack : err);
    process.exitCode = 1;
  }
}

console.log('=== Realtime Camera MSE & LAN WebRTC Suite ===');

function writeU32(arr, off, val) {
  arr[off] = (val >>> 24) & 0xff;
  arr[off + 1] = (val >>> 16) & 0xff;
  arr[off + 2] = (val >>> 8) & 0xff;
  arr[off + 3] = val & 0xff;
}

function makeBox(fourcc, payloadBytes) {
  const total = 8 + payloadBytes.length;
  const out = new Uint8Array(total);
  writeU32(out, 0, total);
  for (let i = 0; i < 4; i += 1) out[4 + i] = fourcc.charCodeAt(i);
  out.set(payloadBytes, 8);
  return out;
}

function makeTrunWithFirstFlags(firstSampleFlags) {
  // FullBox (version=0, flags=0x000004 first_sample_flags_present) + sample_count(1) + first_sample_flags
  const p = new Uint8Array(12);
  p[3] = 0x04;
  writeU32(p, 4, 1);
  writeU32(p, 8, firstSampleFlags);
  return makeBox('trun', p);
}

function makeTrunWithPerSampleFlags(sample0Flags) {
  // flags = 0x000400 (sample_flags_present) + sample_count(1) + sample0_flags
  const p = new Uint8Array(12);
  p[2] = 0x04;
  writeU32(p, 4, 1);
  writeU32(p, 8, sample0Flags);
  return makeBox('trun', p);
}

function makeTfhdWithDefaultFlags(defaultSampleFlags) {
  // flags = 0x000020 (default_sample_flags_present) + track_id(1) + default_sample_flags
  const p = new Uint8Array(12);
  p[3] = 0x20;
  writeU32(p, 4, 1);
  writeU32(p, 8, defaultSampleFlags);
  return makeBox('tfhd', p);
}

function wrapInMoof(...children) {
  const sum = children.reduce((a, b) => a + b.length, 0);
  const trafPayload = new Uint8Array(sum);
  let off = 0;
  for (const c of children) {
    trafPayload.set(c, off);
    off += c.length;
  }
  const traf = makeBox('traf', trafPayload);
  return makeBox('moof', traf);
}

test('T1: isFmp4SyncMoof accurately distinguishes IDR keyframes from P-frames across trun/tfhd flags', () => {
  const m = webPreloadJs.match(/function isFmp4SyncMoof\(data\)\s*\{[\s\S]*?\n\s{10}\}/);
  assert.ok(m, 'Missing isFmp4SyncMoof in web_preload.js');
  const ctx = {};
  vm.runInNewContext(`${m[0]}; this.isFmp4SyncMoof = isFmp4SyncMoof;`, ctx);

  // IDR sync frame (bit 16 = 0): 0x02000000
  const idrFirst = wrapInMoof(makeTrunWithFirstFlags(0x02000000));
  assert.strictEqual(ctx.isFmp4SyncMoof(idrFirst), true, 'trun first_sample_flags IDR must be sync');

  // Non-sync P-frame (bit 16 = 1): 0x01010000
  const pFirst = wrapInMoof(makeTrunWithFirstFlags(0x01010000));
  assert.strictEqual(ctx.isFmp4SyncMoof(pFirst), false, 'trun first_sample_flags P-frame must be non-sync');

  // Per-sample flags (0x000400)
  assert.strictEqual(
    ctx.isFmp4SyncMoof(wrapInMoof(makeTrunWithPerSampleFlags(0x02000000))),
    true,
    'trun per-sample IDR must be sync'
  );
  assert.strictEqual(
    ctx.isFmp4SyncMoof(wrapInMoof(makeTrunWithPerSampleFlags(0x01010000))),
    false,
    'trun per-sample P-frame must be non-sync'
  );

  // tfhd default_sample_flags fallback
  assert.strictEqual(
    ctx.isFmp4SyncMoof(wrapInMoof(makeTfhdWithDefaultFlags(0x02000000))),
    true,
    'tfhd default IDR must be sync'
  );
  assert.strictEqual(
    ctx.isFmp4SyncMoof(wrapInMoof(makeTfhdWithDefaultFlags(0x01010000))),
    false,
    'tfhd default P-frame must be non-sync'
  );

  // Audio/unknown moof without flags fails open (true)
  const plainTrun = makeBox('trun', new Uint8Array(8));
  assert.strictEqual(ctx.isFmp4SyncMoof(wrapInMoof(plainTrun)), true, 'Flagless moof must fail-open');
});

test('T2: playbackRate guard allows smooth 0.75x-1.75x cushion/catch-up, rescues single-range GOP stranding, and prevents hard-seek loops', () => {
  assert.ok(
    webPreloadJs.includes('else if (rate > 1.75 || (rate > 0 && rate < 0.75))'),
    'Gentle live cushion (0.75x-1.0x) and catch-up (1.0x-1.75x) rates must pass through without starving the live buffer'
  );
  assert.ok(
    webPreloadJs.includes('const strandedBeforeFirst = Number.isFinite(firstStart) && v.currentTime < firstStart - 0.05;'),
    'Single-range GOP eviction stranding (currentTime < buffered.start(0)) must be rescued immediately'
  );
  assert.ok(
    webPreloadJs.includes('const hugeLag = Number.isFinite(liveEnd) && liveEnd - this.currentTime > 5.0;'),
    'Emergency hard-seek must only trigger on huge lag (>5s), not normal GOP jitter'
  );
  assert.ok(
    webPreloadJs.includes('now - prevSeek >= 6000'),
    'Hard-seek inside playbackRate must enforce a >=6s per-video cooldown to prevent 2s decoder flush loops'
  );
  assert.ok(
    webPreloadJs.includes('rate = Math.max(0.75, Math.min(1.6, rate));'),
    'Extreme playbackRate surges (>1.75x) must clamp to smooth 1.6x while keeping 0.75x cushion floor'
  );
});

test('T5: SourceBuffer.remove GOP protection and VideoRTC tab-switch keep-alive exist in both Omni web_preload.js and Helium omni_lan_camera_guard.js', () => {
  const extCamJs = fs.readFileSync(
    path.join(ROOT, 'app/extensions/omni-hw-media-ext/omni_lan_camera_guard.js'),
    'utf8'
  );
  for (const [label, src] of [
    ['web_preload.js', webPreloadJs],
    ['omni_lan_camera_guard.js', extCamJs],
  ]) {
    assert.ok(
      src.includes('SourceBuffer.prototype.remove') && src.includes('safeEnd'),
      `${label} must protect active H.264 GOPs from premature SourceBuffer.remove eviction`
    );
    assert.ok(
      src.includes('this.background = true;') && src.includes('this.visibilityCheck = false;'),
      `${label} must keep VideoRTC/VideoStream connected across tab switches (preventing 5s disconnect reloads)`
    );
    assert.ok(
      src.includes('strandedBeforeFirst'),
      `${label} must rescue single-range GOP eviction stranding (buffered.length === 1)`
    );
    assert.ok(
      src.includes("'currentTime'") && src.includes('setNativeCurrentTime'),
      `${label} must intercept HTMLMediaElement.prototype.currentTime to break VideoRTC's end-5s infinite seek livelock`
    );
  }
});

test('T3: post-background MSE shedding waits cleanly for IDR keyframe and resyncs live MSE videos even with 0 paused videos', () => {
  assert.ok(
    webPreloadJs.includes('sbWaitKeyframeUntil.set(thisArg, 1);') &&
      webPreloadJs.includes('if (!isFmp4SyncMoof(chunk) && now < deadline)'),
    'Post-shedding appendBuffer must drop orphan mid-GOP P-frames until next IDR keyframe (with 3s fallback)'
  );
  assert.ok(
    webPreloadJs.includes('function resyncLiveMseVideosToEdge()') &&
      webPreloadJs.includes('if (wasShedding) {') &&
      webPreloadJs.includes('resyncLiveMseVideosToEdge();'),
    'resumeSuspendedLiveVideos must resync MSE videos across gaps even when bgSuspendedVideos.size === 0'
  );
});

test('T4: main.js relaxes WebRTC IP policy to default on private LAN tabs (non-Private/non-Tor) while keeping public/Private/Tor hardened', () => {
  assert.ok(
    mainJs.includes('const syncWebRtcPolicyForUrl = (navUrl) => {') &&
      mainJs.includes("wc.setWebRTCIPHandlingPolicy(isPrivateLan ? 'default' : configured);"),
    'main.js must enable direct LAN WebRTC on private RFC1918/loopback hosts for regular tabs'
  );
  assert.ok(
    mainJs.includes("if (meta?.isTor || meta?.isEphemeral) {\n      wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');"),
    'Private and Tor tabs must always enforce disable_non_proxied_udp even on LAN'
  );
  assert.ok(
    mainJs.includes("wc.on('did-start-navigation'") && mainJs.includes('syncWebRtcPolicyForUrl(navUrl)'),
    'WebRTC policy must update dynamically when navigating between LAN and public internet'
  );
});

if (process.exitCode) {
  console.error('\nREALTIME_CAMERA_MSE_WEBRTC_SUITE_FAILED');
} else {
  console.log(`\nResult: ${passed} passed, 0 failed.`);
}
