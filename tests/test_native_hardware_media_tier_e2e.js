#!/usr/bin/env node
// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// End-to-End CDP Verification Suite for M25 Adaptive 3-Tier Hardware Video & Audio Engine
// on /Applications/Omni Browser Native.app:
// (a) Real macOS hardware tier probe via window.arc.getMediaHardwareTier()
// (b) Tier 1 Haswell, Tier 2 Mid-Gen, Tier 3 Modern & codec policy override simulations
// (c) Settings, Sidebar Audio Mini-Player & Site Control Center UI hydration + persistence
// (d) Live YouTube surface MSE codec routing, Ambient Mode guard, and zero-reload Audio-Only mode
// (e) Graceful Browser.close teardown, 0 new .ips crash reports & untouched real user profile

'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const APP_BUNDLE = '/Applications/Omni Browser Native.app';
const USER_REAL_STATE = path.join(
  os.homedir(),
  'Library',
  'Application Support',
  'Omni Browser',
  're_arc_state.json'
);
const DIAG_DIRS = [
  path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports'),
  path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports', 'Retired'),
];

function resolveAppBinary() {
  const plistPath = path.join(APP_BUNDLE, 'Contents', 'Info.plist');
  try {
    const exe = execFileSync(
      '/usr/libexec/PlistBuddy',
      ['-c', 'Print :CFBundleExecutable', plistPath],
      { encoding: 'utf8' }
    ).trim();
    if (exe) {
      const candidate = path.join(APP_BUNDLE, 'Contents', 'MacOS', exe);
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch {}
  for (const name of ['Brave Browser Development', 'Omni Browser', 'Brave Browser']) {
    const candidate = path.join(APP_BUNDLE, 'Contents', 'MacOS', name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(APP_BUNDLE, 'Contents', 'MacOS', 'Brave Browser Development');
}

function snapshotIpsFiles() {
  const out = new Set();
  for (const dir of DIAG_DIRS) {
    try {
      for (const name of fs.readdirSync(dir)) {
        if (
          name.endsWith('.ips') &&
          (name.startsWith('Brave Browser') || name.startsWith('Omni Browser'))
        ) {
          out.add(path.join(dir, name));
        }
      }
    } catch {}
  }
  return out;
}

function getFileFingerprint(p) {
  try {
    const st = fs.statSync(p);
    return `${st.size}:${Math.trunc(st.mtimeMs)}`;
  } catch {
    return null;
  }
}

function isDefaultProfileBrowserRunning() {
  try {
    const out = execFileSync('ps', ['-ax', '-o', 'command='], { encoding: 'utf8' });
    return out.split('\n').some(
      (line) =>
        (line.includes('/Contents/MacOS/Brave Browser Development') ||
          line.includes('/Contents/MacOS/Omni Browser')) &&
        !line.includes('--type=') &&
        !line.includes('--user-data-dir=')
    );
  } catch {
    return false;
  }
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(`${entry.method}: ${JSON.stringify(msg.error)}`));
        } else {
          entry.resolve(msg.result);
        }
      }
    };
  }

  async open() {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('CDP WebSocket open timeout')), 6000);
      this.ws.onopen = () => {
        clearTimeout(t);
        resolve();
      };
      this.ws.onerror = (e) => {
        clearTimeout(t);
        reject(new Error(`CDP WebSocket error: ${e.message || e}`));
      };
    });
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout (${timeoutMs}ms): ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      const msg = { id, method, params };
      if (sessionId) msg.sessionId = sessionId;
      this.ws.send(JSON.stringify(msg));
    });
  }

  async eval(sessionId, expression, awaitPromise = true, timeoutMs = 20000) {
    const res = await this.send(
      'Runtime.evaluate',
      { expression, awaitPromise, returnByValue: true },
      sessionId,
      timeoutMs
    );
    if (res.exceptionDetails) {
      throw new Error(`JS exception: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result ? res.result.value : undefined;
  }

  close() {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('CDP client closed'));
    }
    this.pending.clear();
    try {
      this.ws.close();
    } catch {}
  }
}

async function pollUntil(fn, timeoutMs = 6000, intervalMs = 120) {
  const deadline = Date.now() + timeoutMs;
  let lastVal = undefined;
  while (Date.now() < deadline) {
    lastVal = await fn();
    if (lastVal) return lastVal;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return lastVal;
}

async function main() {
  const APP_BIN = resolveAppBinary();
  assert(fs.existsSync(APP_BIN), `Missing native binary: ${APP_BIN}`);
  assert(
    !fs.existsSync('/Applications/Omni Browser.app'),
    'Legacy /Applications/Omni Browser.app must stay deleted'
  );

  let server = null;
  let child = null;
  let cdp = null;
  let exitInfo = null;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-hw-media-e2e-'));
  const browserLogPath = path.join(userDataDir, 'browser.log');
  const outFd = fs.openSync(browserLogPath, 'w');
  const dbgPort = 19760 + Math.floor(Math.random() * 200);

  const globalWatchdog = setTimeout(() => {
    console.error('[FATAL TIMEOUT] Hardware Media E2E runner exceeded 180s watchdog');
    try {
      if (cdp) cdp.close();
    } catch {}
    if (child && child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        try {
          process.kill(child.pid, 'SIGKILL');
        } catch {}
      }
    }
    try {
      server?.closeAllConnections?.();
      server?.close();
    } catch {}
    try {
      fs.closeSync(outFd);
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
    process.exit(1);
  }, 180000);
  globalWatchdog.unref?.();

  const baselineIps = snapshotIpsFiles();
  const realStateBefore = getFileFingerprint(USER_REAL_STATE);

  let watchHits = 0;

  try {
    server = http.createServer((req, res) => {
      const urlPath = req.url.split('?')[0];
      if (urlPath === '/watch') {
        watchHits++;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head>
  <title>Omni Mock YouTube Watch — Hardware Media Tier</title>
  <style>
    body { margin: 0; background: #0f0f0f; color: #fff; font-family: sans-serif; }
    #cinematics { display: block; width: 320px; height: 180px; background: #222; }
    #movie_player { position: relative; width: 640px; height: 360px; background: #000; }
    video.html5-main-video { width: 640px; height: 360px; display: block; }
    .ytp-chrome-bottom { position: absolute; bottom: 0; left: 0; right: 0; height: 48px; }
  </style>
</head>
<body>
  <ytd-watch-flexy>
    <div id="cinematics">
      <canvas id="cinematics-canvas" width="320" height="180"></canvas>
    </div>
    <div id="movie_player" class="html5-video-player">
      <div class="html5-video-container">
        <video class="html5-main-video" width="640" height="360"></video>
      </div>
      <div class="ytp-chrome-bottom">
        <div class="ytp-chrome-controls">Controls</div>
      </div>
    </div>
  </ytd-watch-flexy>
  <script>
    window.__omniQualityRangeCalls = [];
    window.__omniQualitySingleCalls = [];
    const mp = document.getElementById('movie_player');
    if (mp) {
      mp.setPlaybackQualityRange = function (minQ, maxQ) {
        window.__omniQualityRangeCalls.push([String(minQ), String(maxQ)]);
      };
      mp.setPlaybackQuality = function (q) {
        window.__omniQualitySingleCalls.push(String(q));
      };
    }
  </script>
</body>
</html>`);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body>OK</body></html>');
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;

    child = spawn(
      APP_BIN,
      [
        `--user-data-dir=${userDataDir}`,
        `--remote-debugging-port=${dbgPort}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--use-mock-keychain',
        '--disable-breakpad',
        '--disable-features=CalculateNativeWinOcclusion',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--host-resolver-rules=MAP yt.rearc-test.local 127.0.0.1',
      ],
      { stdio: ['ignore', outFd, outFd], detached: true }
    );
    const exitPromise = new Promise((resolve) => {
      child.on('exit', (code, signal) => {
        exitInfo = { code, signal };
        resolve(exitInfo);
      });
    });

    let wsUrl = null;
    for (let i = 0; i < 240; i++) {
      if (exitInfo !== null) {
        let logTail = '';
        try {
          logTail = fs.readFileSync(browserLogPath, 'utf8').split('\n').slice(-20).join('\n');
        } catch {}
        throw new Error(
          `Browser exited prematurely before CDP ready: ${JSON.stringify(exitInfo)}\n${logTail}`
        );
      }
      await new Promise((r) => setTimeout(r, 250));
      try {
        const resp = await fetch(`http://127.0.0.1:${dbgPort}/json/version`);
        if (resp.ok) {
          wsUrl = (await resp.json()).webSocketDebuggerUrl;
          break;
        }
      } catch {}
    }
    if (!wsUrl) {
      let logTail = '';
      try {
        logTail = fs.readFileSync(browserLogPath, 'utf8').split('\n').slice(-40).join('\n');
      } catch {}
      assert(wsUrl, `Failed to obtain CDP /json/version WebSocket URL.\n${logTail}`);
    }

    cdp = new CdpClient(wsUrl);
    await cdp.open();

    let targets = [];
    for (let i = 0; i < 50; i++) {
      targets = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json();
      if (
        targets.some((t) => t.url.startsWith('chrome://omni-shell')) &&
        targets.some((t) => t.url.startsWith('chrome://omni-start'))
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    const shellTarget = targets.find((t) => t.url.startsWith('chrome://omni-shell'));
    const startTarget = targets.find((t) => t.url.startsWith('chrome://omni-start'));
    assert(
      shellTarget && startTarget,
      `Expected omni-shell and omni-start targets, got: ${JSON.stringify(targets.map((t) => t.url))}`
    );

    const { sessionId: shSid } = await cdp.send('Target.attachToTarget', {
      targetId: shellTarget.id,
      flatten: true,
    });
    await cdp.send('Runtime.enable', {}, shSid);

    // Wait for Omni shell bridge + settings DOM readiness
    const shellReady = await pollUntil(
      () =>
        cdp
          .eval(
            shSid,
            'Boolean(window.arc && typeof window.arc.getMediaHardwareTier === "function" && document.getElementById("settings-hardware-media-card"))',
            false
          )
          .catch(() => false),
      10000,
      150
    );
    assert.strictEqual(shellReady, true, 'chrome://omni-shell bridge & hardware media card did not become ready');

    // (a) Real macOS hardware tier probe
    const liveTier = await cdp.eval(shSid, 'window.arc.getMediaHardwareTier()');
    assert.strictEqual(liveTier.ok, true, `getMediaHardwareTier failed: ${JSON.stringify(liveTier)}`);
    assert(
      [1, 2, 3].includes(liveTier.tier),
      `Expected tier in [1,2,3], got ${JSON.stringify(liveTier)}`
    );
    assert(
      typeof liveTier.gpuSummary === 'string' && liveTier.gpuSummary.length > 0,
      `Expected non-empty gpuSummary, got ${JSON.stringify(liveTier.gpuSummary)}`
    );
    assert(
      liveTier.audioSimd === 'neon' || liveTier.audioSimd === 'avx2',
      `Expected audioSimd neon or avx2 on macOS host, got ${JSON.stringify(liveTier.audioSimd)}`
    );
    const liveAudioCodecs = (liveTier.effective && liveTier.effective.audioCodecs) || [];
    for (const codec of ['opus', 'aac', 'flac']) {
      assert(
        liveAudioCodecs.includes(codec),
        `Expected effective.audioCodecs to include ${codec}, got ${JSON.stringify(liveAudioCodecs)}`
      );
    }
    console.log(
      `[PASS] Step 1 (a): Real macOS hardware tier detected (tier=${liveTier.tier}, tierId=${liveTier.tierId}, gpu="${liveTier.gpuSummary}", audioSimd=${liveTier.audioSimd}, audioCodecs=${liveAudioCodecs.join(',')})`
    );

    // (b) Simulation checks across Tiers 1/2/3 & Policy Overrides
    const simTier1 = await cdp.eval(
      shSid,
      `window.arc.getMediaHardwareTier({ simulate: { vendorId: 0x8086, deviceId: 0x0d26, gpuDriver: "i965", isLinux: true } })`
    );
    assert.strictEqual(simTier1.ok, true);
    assert.strictEqual(simTier1.tier, 1, `Haswell must classify as Tier 1: ${JSON.stringify(simTier1)}`);
    assert(
      simTier1.tierId === 'tier1_legacy_h264' || simTier1.tierId === 'legacy_h264',
      `Unexpected Tier 1 tierId: ${simTier1.tierId}`
    );
    assert(
      simTier1.effective.blockedMseVideoCodecs.includes('vp9') &&
        simTier1.effective.blockedMseVideoCodecs.includes('av1'),
      `Tier 1 must block vp9 & av1: ${JSON.stringify(simTier1.effective)}`
    );
    assert.strictEqual(simTier1.effective.disableYouTubeAmbient, true, 'Tier 1 must disable YouTube Ambient Mode');
    assert(simTier1.effective.audioCodecs.includes('opus'), 'Tier 1 must include opus audio');

    const simTier2 = await cdp.eval(
      shSid,
      `window.arc.getMediaHardwareTier({ simulate: { gpuRenderer: "Apple M1", isMac: true, hasHwVp9: true, hasHwHevc: true, hasHwH264: true } })`
    );
    assert.strictEqual(simTier2.ok, true);
    assert.strictEqual(simTier2.tier, 2, `Apple M1 must classify as Tier 2: ${JSON.stringify(simTier2)}`);
    assert(
      simTier2.tierId === 'tier2_midgen_vp9_hevc' || simTier2.tierId === 'midgen_vp9_hevc',
      `Unexpected Tier 2 tierId: ${simTier2.tierId}`
    );
    assert.deepStrictEqual(
      simTier2.effective.blockedMseVideoCodecs,
      ['av1'],
      `Tier 2 must block ONLY av1 (NOT vp9): ${JSON.stringify(simTier2.effective)}`
    );
    assert.strictEqual(simTier2.effective.disableYouTubeAmbient, false);

    const simTier3 = await cdp.eval(
      shSid,
      `window.arc.getMediaHardwareTier({ simulate: { gpuRenderer: "Apple M4", isMac: true, hasHwAv1: true, hasHwVp9: true, hasHwHevc: true, hasHwH264: true } })`
    );
    assert.strictEqual(simTier3.ok, true);
    assert.strictEqual(simTier3.tier, 3, `Apple M4 must classify as Tier 3: ${JSON.stringify(simTier3)}`);
    assert(
      simTier3.tierId === 'tier3_modern_av1' || simTier3.tierId === 'modern_av1',
      `Unexpected Tier 3 tierId: ${simTier3.tierId}`
    );
    assert.deepStrictEqual(
      simTier3.effective.blockedMseVideoCodecs,
      [],
      `Tier 3 must have empty blockedMseVideoCodecs: ${JSON.stringify(simTier3.effective)}`
    );

    const simTier1MaxRes = await cdp.eval(
      shSid,
      `window.arc.getMediaHardwareTier({ simulate: { vendorId: 0x8086, deviceId: 0x0d26, gpuDriver: "i965", isLinux: true, policy: "max_resolution" } })`
    );
    assert.strictEqual(simTier1MaxRes.tier, 1);
    assert.strictEqual(simTier1MaxRes.policy, 'max_resolution');
    assert.deepStrictEqual(
      simTier1MaxRes.effective.blockedMseVideoCodecs,
      [],
      `max_resolution must clear blocked codecs even on Tier 1: ${JSON.stringify(simTier1MaxRes.effective)}`
    );
    assert.strictEqual(simTier1MaxRes.effective.disableYouTubeAmbient, false);

    const simTier3Battery = await cdp.eval(
      shSid,
      `window.arc.getMediaHardwareTier({ simulate: { gpuRenderer: "Apple M4", isMac: true, hasHwAv1: true, hasHwVp9: true, hasHwHevc: true, hasHwH264: true, policy: "battery_music_saver" } })`
    );
    assert.strictEqual(simTier3Battery.tier, 3);
    assert.strictEqual(simTier3Battery.policy, 'battery_music_saver');
    assert(
      simTier3Battery.effective.blockedMseVideoCodecs.includes('vp9') &&
        simTier3Battery.effective.blockedMseVideoCodecs.includes('av1'),
      `battery_music_saver must force vp9+av1 blocked even on Tier 3: ${JSON.stringify(simTier3Battery.effective)}`
    );
    assert.strictEqual(
      simTier3Battery.effective.disableYouTubeAmbient,
      true,
      'battery_music_saver must force disableYouTubeAmbient=true even on Tier 3'
    );
    console.log(
      '[PASS] Step 2 (b): Tier 1 Haswell, Tier 2 Apple M1, Tier 3 Apple M4 & max_resolution/battery_music_saver simulations verified'
    );

    // (c) UI Settings hydration & persistence
    const initialUiHydrated = await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `(() => {
            const badge = document.getElementById('settings-hw-media-tier-badge');
            return Boolean(badge && ['1','2','3'].includes(badge.dataset.tier));
          })()`,
          false
        ),
      5000,
      100
    );
    assert.strictEqual(initialUiHydrated, true, '#settings-hw-media-tier-badge failed to hydrate tier 1|2|3');

    const policyRes = await cdp.eval(shSid, `window.arc.setMediaCodecPolicy('battery_music_saver')`);
    assert.strictEqual(policyRes.ok, true);
    assert.strictEqual(policyRes.policy, 'battery_music_saver');

    const syncedPolicy = await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `document.getElementById('settings-media-codec-policy')?.value === 'battery_music_saver'`,
          false
        ),
      4000,
      100
    );
    assert.strictEqual(syncedPolicy, true, '#settings-media-codec-policy did not sync to battery_music_saver');

    const aoOnRes = await cdp.eval(shSid, `window.arc.setYouTubeAudioOnly(true)`);
    assert.strictEqual(aoOnRes.ok, true);
    assert.strictEqual(aoOnRes.youtubeAudioOnly, true);

    const uiOnState = await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `(() => {
            const card = document.getElementById('settings-hardware-media-card');
            const badge = document.getElementById('settings-hw-media-tier-badge');
            const select = document.getElementById('settings-media-codec-policy');
            const sw = document.getElementById('settings-youtube-audio-only');
            const btn = document.getElementById('btn-audio-only-mode');
            const scc = document.getElementById('toggle-scc-youtube-audio-only');
            const ok = Boolean(
              card &&
              badge && ['1','2','3'].includes(badge.dataset.tier) &&
              select && select.value === 'battery_music_saver' &&
              sw && sw.checked === true &&
              btn && btn.getAttribute('aria-pressed') === 'true' &&
              scc && scc.checked === true
            );
            return ok ? {
              tier: badge.dataset.tier,
              badgeText: badge.textContent.trim(),
              policy: select.value,
              settingsAudioOnly: sw.checked,
              btnPressed: btn.getAttribute('aria-pressed'),
              sccAudioOnly: scc.checked
            } : false;
          })()`,
          false
        ),
      4000,
      100
    );
    assert(uiOnState, 'UI controls failed to sync for battery_music_saver + youtubeAudioOnly=true');

    const aoOffRes = await cdp.eval(shSid, `window.arc.setYouTubeAudioOnly(false)`);
    assert.strictEqual(aoOffRes.ok, true);
    assert.strictEqual(aoOffRes.youtubeAudioOnly, false);

    const uiOffSynced = await pollUntil(
      () =>
        cdp.eval(
          shSid,
          `(() => {
            const sw = document.getElementById('settings-youtube-audio-only');
            const btn = document.getElementById('btn-audio-only-mode');
            const scc = document.getElementById('toggle-scc-youtube-audio-only');
            return Boolean(
              sw && sw.checked === false &&
              btn && btn.getAttribute('aria-pressed') === 'false' &&
              scc && scc.checked === false
            );
          })()`,
          false
        ),
      4000,
      100
    );
    assert.strictEqual(uiOffSynced, true, 'UI controls failed to sync for youtubeAudioOnly=false');

    const persistedSnap = await cdp.eval(shSid, 'window.arc.getMediaHardwareTier()');
    assert.strictEqual(persistedSnap.policy, 'battery_music_saver');
    assert.strictEqual(persistedSnap.youtubeAudioOnly, false);
    console.log(
      `[PASS] Step 3 (c): UI Settings, Sidebar Mini-Player & SCC controls synced & persisted (badge="${uiOnState.badgeText}", policy=${persistedSnap.policy})`
    );

    // (d) Real YouTube surface tab under battery_music_saver + live zero-reload Audio-Only toggle
    const { sessionId: stSid } = await cdp.send('Target.attachToTarget', {
      targetId: startTarget.id,
      flatten: true,
    });
    await cdp.send('Page.enable', {}, stSid);
    await cdp.send('Runtime.enable', {}, stSid);

    const watchUrl = `http://yt.rearc-test.local:${port}/watch?v=omni_test_hw`;
    await cdp.send('Page.navigate', { url: watchUrl }, stSid, 25000);

    const ytLoaded = await pollUntil(
      () =>
        cdp
          .eval(
            stSid,
            'document.readyState === "complete" && location.href.includes("/watch") && Boolean(window.__omniMediaHardwareState)',
            false
          )
          .catch(() => false),
      10000,
      150
    );
    assert.strictEqual(ytLoaded, true, 'Mock YouTube watch page did not load with __omniMediaHardwareState');
    assert(watchHits >= 1, 'Expected local mock YouTube server /watch route to be hit');

    const ytProbe = await cdp.eval(
      stSid,
      `(async () => {
        const st = window.__omniMediaHardwareState;
        const av1Supported = MediaSource.isTypeSupported('video/mp4; codecs="av01.0.04M.08"');
        const vp9Supported = MediaSource.isTypeSupported('video/webm; codecs="vp09.00.10.08"');
        const h26460fpsSupported = MediaSource.isTypeSupported('video/mp4; codecs="avc1.64002a"');
        const h264Supported = MediaSource.isTypeSupported('video/mp4; codecs="avc1.640028"');
        const opusSupported = MediaSource.isTypeSupported('audio/webm; codecs="opus"');
        const probeVid = document.createElement('video');
        const canPlayVp9 = probeVid.canPlayType('video/webm; codecs="vp9"');
        const canPlayH26460 = probeVid.canPlayType('video/mp4; codecs="avc1.64002a"');
        const canPlayH26430 = probeVid.canPlayType('video/mp4; codecs="avc1.640028"');
        const ambientStylePresent = Boolean(document.getElementById('omni-yt-ambient-guard'));
        const cinematics = document.getElementById('cinematics');
        const cinematicsDisplay = cinematics ? getComputedStyle(cinematics).display : 'missing';
        let mcAv1 = null;
        let mcH26460 = null;
        let mcH264 = null;
        if (navigator.mediaCapabilities && typeof navigator.mediaCapabilities.decodingInfo === 'function') {
          mcAv1 = await navigator.mediaCapabilities.decodingInfo({
            type: 'media-source',
            video: {
              contentType: 'video/mp4; codecs="av01.0.04M.08"',
              width: 1920,
              height: 1080,
              bitrate: 2500000,
              framerate: 30,
            },
          });
          mcH26460 = await navigator.mediaCapabilities.decodingInfo({
            type: 'media-source',
            video: {
              contentType: 'video/mp4; codecs="avc1.640028"',
              width: 1920,
              height: 1080,
              bitrate: 4500000,
              framerate: 60,
            },
          });
          mcH264 = await navigator.mediaCapabilities.decodingInfo({
            type: 'media-source',
            video: {
              contentType: 'video/mp4; codecs="avc1.640028"',
              width: 1920,
              height: 1080,
              bitrate: 2500000,
              framerate: 30,
            },
          });
        }
        return {
          st,
          av1Supported,
          vp9Supported,
          h26460fpsSupported,
          h264Supported,
          opusSupported,
          canPlayVp9,
          canPlayH26460,
          canPlayH26430,
          ambientStylePresent,
          cinematicsDisplay,
          mcAv1Supported: mcAv1 ? Boolean(mcAv1.supported) : null,
          mcH26460Supported: mcH26460 ? Boolean(mcH26460.supported) : null,
          mcH264Supported: mcH264 ? Boolean(mcH264.supported) : null,
          mcH264PowerEfficient: mcH264 ? Boolean(mcH264.powerEfficient) : null,
        };
      })()`
    );

    assert(ytProbe.st && ytProbe.st.policy === 'battery_music_saver', `Unexpected __omniMediaHardwareState: ${JSON.stringify(ytProbe.st)}`);
    assert.strictEqual(ytProbe.st.preferMax30Fps, true, 'preferMax30Fps must be true under battery_music_saver');
    assert.strictEqual(ytProbe.av1Supported, false, 'AV1 MSE must be blocked under battery_music_saver');
    assert.strictEqual(ytProbe.vp9Supported, false, 'VP9 MSE must be blocked under battery_music_saver');
    assert.strictEqual(ytProbe.h26460fpsSupported, false, '60fps H.264 avc1.64002a must be blocked under battery_music_saver');
    assert.strictEqual(ytProbe.h264Supported, true, '30fps H.264 avc1.640028 MSE must remain allowed');
    assert.strictEqual(ytProbe.opusSupported, true, 'Opus audio MSE must remain allowed');
    assert.strictEqual(ytProbe.canPlayVp9, '', 'canPlayType must block VP9 under battery_music_saver');
    assert.strictEqual(ytProbe.canPlayH26460, '', 'canPlayType must block 60fps H.264 avc1.64002a under battery_music_saver');
    assert(ytProbe.canPlayH26430 !== '', 'canPlayType must allow 30fps H.264 avc1.640028');
    assert.strictEqual(ytProbe.ambientStylePresent, true, '#omni-yt-ambient-guard style must be injected');
    assert.strictEqual(
      ytProbe.cinematicsDisplay,
      'none',
      `#cinematics must be hidden by #omni-yt-ambient-guard, got ${ytProbe.cinematicsDisplay}`
    );
    assert.strictEqual(ytProbe.mcAv1Supported, false, 'mediaCapabilities.decodingInfo must reject AV1 under battery_music_saver');
    assert.strictEqual(ytProbe.mcH26460Supported, false, 'mediaCapabilities.decodingInfo must reject 60fps under battery_music_saver');
    assert.strictEqual(ytProbe.mcH264Supported, true, 'mediaCapabilities.decodingInfo must support 30fps H.264');
    assert.strictEqual(ytProbe.mcH264PowerEfficient, true, 'mediaCapabilities.decodingInfo must boost H.264 powerEfficient');

    // Zero-reload Audio-Only toggle ON from chrome://omni-shell
    const watchHitsBeforeToggle = watchHits;
    await cdp.eval(shSid, 'window.arc.setYouTubeAudioOnly(true)');

    const liveAudioOnlyOn = await pollUntil(
      () =>
        cdp.eval(
          stSid,
          `(() => {
            const attr = document.documentElement.getAttribute('data-omni-yt-audio-only');
            const banner = document.getElementById('omni-yt-audio-only-banner');
            const video = document.querySelector('video.html5-main-video');
            const calls = window.__omniQualityRangeCalls || [];
            if (attr !== '1' || !banner) return false;
            const bStyle = getComputedStyle(banner);
            const vStyle = video ? getComputedStyle(video) : null;
            return {
              attr,
              bannerVisible: bStyle.display !== 'none' && bStyle.visibility !== 'hidden',
              bannerText: banner.textContent.trim(),
              videoVisibility: vStyle ? vStyle.visibility : 'missing',
              qualityCalls: calls.slice(),
            };
          })()`,
          false
        ),
      5000,
      100
    );
    assert(liveAudioOnlyOn, 'Zero-reload Audio-Only ON did not apply to live YouTube tab');
    assert.strictEqual(watchHits, watchHitsBeforeToggle, 'YouTube tab must NOT have reloaded during Audio-Only ON');
    assert.strictEqual(liveAudioOnlyOn.attr, '1');
    assert.strictEqual(liveAudioOnlyOn.bannerVisible, true, '#omni-yt-audio-only-banner must be visible');
    assert(
      liveAudioOnlyOn.qualityCalls.some(([minQ, maxQ]) => minQ === 'tiny' && maxQ === 'tiny'),
      `Expected setPlaybackQualityRange('tiny','tiny'), got ${JSON.stringify(liveAudioOnlyOn.qualityCalls)}`
    );

    // Zero-reload Audio-Only toggle OFF from chrome://omni-shell
    await cdp.eval(shSid, 'window.arc.setYouTubeAudioOnly(false)');

    const liveAudioOnlyOff = await pollUntil(
      () =>
        cdp.eval(
          stSid,
          `(() => {
            const attr = document.documentElement.getAttribute('data-omni-yt-audio-only');
            const banner = document.getElementById('omni-yt-audio-only-banner');
            const calls = window.__omniQualityRangeCalls || [];
            if (attr !== null || banner !== null) return false;
            return {
              attr,
              bannerRemoved: banner === null,
              qualityCalls: calls.slice(),
            };
          })()`,
          false
        ),
      5000,
      100
    );
    assert(liveAudioOnlyOff, 'Zero-reload Audio-Only OFF did not clear live YouTube tab');
    assert.strictEqual(watchHits, watchHitsBeforeToggle, 'YouTube tab must NOT have reloaded during Audio-Only OFF');
    assert.strictEqual(liveAudioOnlyOff.attr, null);
    assert.strictEqual(liveAudioOnlyOff.bannerRemoved, true);
    assert(
      liveAudioOnlyOff.qualityCalls.some(([minQ, maxQ]) => minQ === 'default' && maxQ === 'highres'),
      `Expected setPlaybackQualityRange('default','highres'), got ${JSON.stringify(liveAudioOnlyOff.qualityCalls)}`
    );

    // Restore defaults cleanly before teardown
    const restoredPolicy = await cdp.eval(shSid, `window.arc.setMediaCodecPolicy('auto')`);
    const restoredAudioOnly = await cdp.eval(shSid, 'window.arc.setYouTubeAudioOnly(false)');
    assert.strictEqual(restoredPolicy.policy, 'auto');
    assert.strictEqual(restoredAudioOnly.youtubeAudioOnly, false);

    console.log(
      `[PASS] Step 4 (d): YouTube MSE guard (AV1=false, VP9=false, H264=true, Opus=true, Ambient=none) + zero-reload Audio-Only ON/OFF (qualityCalls=${JSON.stringify(liveAudioOnlyOff.qualityCalls)}) verified`
    );

    // (e) Graceful Browser.close teardown
    await cdp.send('Browser.close', {}, undefined, 10000);
    cdp.close();
    cdp = null;

    let exitWaitTimer = null;
    const closed = await Promise.race([
      exitPromise,
      new Promise((_, rej) => {
        exitWaitTimer = setTimeout(() => rej(new Error('Browser.close exit timeout (12s)')), 12000);
        exitWaitTimer.unref?.();
      }),
    ]).finally(() => {
      if (exitWaitTimer) clearTimeout(exitWaitTimer);
    });
    assert.strictEqual(
      closed.code,
      0,
      `Browser must exit cleanly with code 0, got code=${closed.code} signal=${closed.signal}`
    );
    assert.strictEqual(
      closed.signal,
      null,
      `Browser must NOT terminate via signal, got ${closed.signal}`
    );
    const browserLogText = fs.readFileSync(browserLogPath, 'utf8');
    assert.strictEqual(
      browserLogText.includes('Teardown watchdog expired'),
      false,
      `Teardown watchdog expired during shutdown:\n${browserLogText.slice(-800)}`
    );
    console.log('[PASS] Step 5 (e): Graceful Browser.close exited cleanly (code=0, signal=null)');
  } finally {
    clearTimeout(globalWatchdog);
    try {
      if (cdp) cdp.close();
    } catch {}
    if (child && child.pid && exitInfo === null) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        try {
          process.kill(child.pid, 'SIGKILL');
        } catch {}
      }
    }
    if (server) {
      try {
        server.closeAllConnections?.();
      } catch {}
      try {
        server.close();
      } catch {}
    }
    try {
      fs.closeSync(outFd);
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }

  // Assert ZERO new .ips crash reports & untouched real user profile
  const afterIps = snapshotIpsFiles();
  const newIps = [...afterIps].filter((p) => !baselineIps.has(p));
  assert.strictEqual(
    newIps.length,
    0,
    `New macOS crash report(s) detected: ${newIps.join(', ')}`
  );

  const realStateAfter = getFileFingerprint(USER_REAL_STATE);
  if (isDefaultProfileBrowserRunning()) {
    const realRaw = fs.existsSync(USER_REAL_STATE) ? fs.readFileSync(USER_REAL_STATE, 'utf8') : '';
    assert(
      !realRaw.includes('yt.rearc-test.local') && !realRaw.includes('omni_test_hw'),
      'E2E data must not leak into user real re_arc_state.json'
    );
  } else {
    assert.strictEqual(
      realStateAfter,
      realStateBefore,
      'User real re_arc_state.json must not be modified by isolated --user-data-dir run'
    );
  }

  console.log('\nHARDWARE_MEDIA_TIER_E2E_ALL_PASSED (5/5 steps, 0 new crash reports, isolated profile clean)');
}

main().catch((err) => {
  console.error('[HARDWARE_MEDIA_TIER_E2E_FAILED]', err && err.stack ? err.stack : err);
  process.exit(1);
});
