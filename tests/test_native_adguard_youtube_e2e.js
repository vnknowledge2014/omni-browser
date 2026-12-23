#!/usr/bin/env node
// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// End-to-End CDP Verification Suite for /Applications/Omni Browser Native.app:
// - AdGuard filter catalog provisioning & SimpleURLLoader cold-boot sync
// - Custom filters & subscription CRUD + AdGuard/Shields UI controls
// - YouTube document-start Ad-Pruner (inline, JSON.parse, fetch, endpoints, bait, toggle)
// - Network adblocking, Brave Shields counters & Google login exemption
// - Auxiliary Private/Workspace window creation/close + crash-free graceful shutdown

'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const APP_BIN = '/Applications/Omni Browser Native.app/Contents/MacOS/Brave Browser Development';
const USER_REAL_STATE = path.join(os.homedir(), 'Library', 'Application Support', 'Omni Browser', 're_arc_state.json');
const DIAG_DIRS = [
  path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports'),
  path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports', 'Retired'),
];

function snapshotIpsFiles() {
  const out = new Set();
  for (const dir of DIAG_DIRS) {
    try {
      for (const name of fs.readdirSync(dir)) {
        if (name.startsWith('Brave Browser Development') && name.endsWith('.ips')) {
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
    return out
      .split('\n')
      .some(
        (line) =>
          line.includes('/Contents/MacOS/Brave Browser Development') &&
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
    try { this.ws.close(); } catch {}
  }
}

async function main() {
  assert(fs.existsSync(APP_BIN), `Missing native binary: ${APP_BIN}`);
  assert(!fs.existsSync('/Applications/Omni Browser.app'), 'Legacy /Applications/Omni Browser.app must stay deleted');

  let server = null;
  let child = null;
  let cdp = null;
  let exitInfo = null;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-native-e2e-'));
  const browserLogPath = path.join(userDataDir, 'browser.log');
  const outFd = fs.openSync(browserLogPath, 'w');
  const dbgPort = 19350 + Math.floor(Math.random() * 400);

  const globalWatchdog = setTimeout(() => {
    console.error('[FATAL TIMEOUT] E2E runner exceeded 150s watchdog');
    try { if (cdp) cdp.close(); } catch {}
    if (child && child.pid) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch {
        try { process.kill(child.pid, 'SIGKILL'); } catch {}
      }
    }
    try { server?.closeAllConnections?.(); server?.close(); } catch {}
    try { fs.closeSync(outFd); } catch {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    process.exit(1);
  }, 240000);
  globalWatchdog.unref?.();

  const baselineIps = snapshotIpsFiles();
  const realStateBefore = getFileFingerprint(USER_REAL_STATE);

  const hits = {
    customList: 0,
    watch: 0,
    ytPlayer: 0,
    ytAdStats: 0,
    ytAdBreak: 0,
    ytMidroll: 0,
    ytAtr: 0,
    ytVideoPlayback: 0,
    adsTest: 0,
    customBlocked: 0,
    adsLocal: 0,
    adsbygoogle: 0,
    allowed: 0,
  };

  try {
    server = http.createServer((req, res) => {
      const host = String(req.headers.host || '').split(':')[0].toLowerCase();
      const urlPath = req.url.split('?')[0];

      if (urlPath === '/custom-list.txt') {
        hits.customList++;
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('! Title: Omni Custom E2E\n||ads.rearc-test.local/custom-sub-blocked.js^\n');
        return;
      }
      if (urlPath === '/watch') {
        hits.watch++;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head><title>Mock YouTube Watch</title></head>
<body>
<script>
var ytInitialPlayerResponse = {
  videoDetails: { videoId: "test123", title: "Clean Native Video" },
  adPlacements: [{ adPlacementRenderer: { slot: "top" } }],
  playerAds: [{ playerAdRenderer: { id: "ad1" } }],
  adSlots: [{ adSlotRenderer: { id: "slot1" } }],
  adBreakHeartbeatParams: "heartbeat_ad"
};
var ytInitialData = {
  playerOverlays: { playerOverlayRenderer: { decoratedPlayerBarRenderer: {} } },
  onResponseReceivedEndpoints: [{ showEngagementPanelEndpoint: { panelIdentifier: "engagement-panel-ads" } }],
  adSlots: [{ id: "d_slot" }]
};
</script>
<div id="player-ads" style="width:10px;height:10px;display:block">bait</div>
<ytd-ad-slot-renderer id="mock-ad-slot">AD SLOT</ytd-ad-slot-renderer>
<ytd-enforcement-message-view-model id="mock-enf">Block popup</ytd-enforcement-message-view-model>
<ytd-app inert><video id="movie_player"></video></ytd-app>
</body>
</html>`);
        return;
      }
      if (urlPath === '/youtubei/v1/player') {
        hits.ytPlayer++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          videoDetails: { videoId: 'test123', title: 'Fetched Clean' },
          adPlacements: [{ adPlacementRenderer: {} }],
          playerAds: [{ playerAdRenderer: {} }],
          adSlots: [{ adSlotRenderer: {} }],
        }));
        return;
      }
      if (urlPath === '/api/stats/ads') {
        hits.ytAdStats++;
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ok');
        return;
      }
      if (urlPath === '/youtubei/v1/player/ad_break') {
        hits.ytAdBreak++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"server":"hit"}');
        return;
      }
      if (urlPath === '/get_midroll_info') {
        hits.ytMidroll++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"server":"hit"}');
        return;
      }
      if (urlPath === '/api/stats/atr') {
        hits.ytAtr++;
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('atr_ok');
        return;
      }
      if (urlPath === '/videoplayback') {
        hits.ytVideoPlayback++;
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end('MEDIA_STREAM_OK');
        return;
      }
      if (urlPath === '/ads-test') {
        hits.adsTest++;
        const port = server.address().port;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head><title>Ads Network Filter Test</title></head>
<body>
<script>window.__allowedLoaded = false;</script>
<script src="http://ads.rearc-test.local:${port}/custom-blocked.js"></script>
<script src="http://yt.rearc-test.local:${port}/ads-local.js"></script>
<script src="http://pagead2.googlesyndication.com:${port}/pagead/js/adsbygoogle.js"></script>
<script src="http://yt.rearc-test.local:${port}/allowed.js"></script>
<div id="done">ADS_TEST_READY</div>
</body>
</html>`);
        return;
      }
      if (urlPath === '/custom-blocked.js') {
        hits.customBlocked++;
        res.writeHead(200, { 'Content-Type': 'application/javascript' });
        res.end('window.__customBlockedLoaded = true;');
        return;
      }
      if (urlPath === '/ads-local.js') {
        hits.adsLocal++;
        res.writeHead(200, { 'Content-Type': 'application/javascript' });
        res.end('window.__adsLocalLoaded = true;');
        return;
      }
      if (urlPath === '/pagead/js/adsbygoogle.js' || host.includes('googlesyndication')) {
        hits.adsbygoogle++;
        res.writeHead(200, { 'Content-Type': 'application/javascript' });
        res.end('window.__adsbyGoogleLoaded = true;');
        return;
      }
      if (urlPath === '/allowed.js') {
        hits.allowed++;
        res.writeHead(200, { 'Content-Type': 'application/javascript' });
        res.end('window.__allowedLoaded = true;');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body>OK</body></html>');
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;

    const hostRules = [
      'MAP yt.rearc-test.local 127.0.0.1',
      'MAP embed.rearc-test.local 127.0.0.1',
      'MAP ads.rearc-test.local 127.0.0.1',
      'MAP pagead2.googlesyndication.com 127.0.0.1',
    ].join(',');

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
        `--host-resolver-rules=${hostRules}`,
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
        try { logTail = fs.readFileSync(browserLogPath, 'utf8').split('\n').slice(-20).join('\n'); } catch {}
        throw new Error(`Browser exited prematurely before CDP ready: ${JSON.stringify(exitInfo)}\n${logTail}`);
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
      try { logTail = fs.readFileSync(browserLogPath, 'utf8').split('\n').slice(-20).join('\n'); } catch {}
      assert(wsUrl, `Failed to obtain CDP /json/version WebSocket URL.\n${logTail}`);
    }

    cdp = new CdpClient(wsUrl);
    await cdp.open();

    let targets = [];
    for (let i = 0; i < 40; i++) {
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
    assert(shellTarget && startTarget, `Expected omni-shell and omni-start targets, got: ${JSON.stringify(targets.map((t) => t.url))}`);

    const { sessionId: shSid } = await cdp.send('Target.attachToTarget', { targetId: shellTarget.id, flatten: true });
    await cdp.send('Runtime.enable', {}, shSid);

    // Wait for Omni shell renderer bridge readiness
    for (let i = 0; i < 30; i++) {
      const ready = await cdp.eval(shSid, 'Boolean(window.arc && typeof window.arc.getAdblockState === "function" && document.getElementById("btn-site-controls"))', false);
      if (ready) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    // STEP 1: Initial AdGuard & Seed State
    const initState = await cdp.eval(shSid, 'window.arc.getAdblockState()');
    assert.strictEqual(initState.ok, true, 'getAdblockState must succeed');
    assert.strictEqual(initState.youtubeAdblockEnabled, true, 'YouTube adblock must default enabled');
    assert(initState.seedRuleCount >= 35, `Expected seedRuleCount >= 35, got ${initState.seedRuleCount}`);
    assert(initState.adguardActiveCount >= 6, `Expected >= 6 built-in AdGuard lists active, got ${initState.adguardActiveCount}`);
    console.log(`[PASS] Step 1: Initial AdGuard state (active=${initState.adguardActiveCount}, seed=${initState.seedRuleCount}, yt=${initState.youtubeAdblockEnabled})`);

    // STEP 2: Custom Subscription + Refresh (SimpleURLLoader)
    const customUrl = `http://127.0.0.1:${port}/custom-list.txt`;
    const added = await cdp.eval(shSid, `window.arc.addAdblockSubscription(${JSON.stringify(customUrl)})`);
    assert.strictEqual(added.ok, true);
    let refreshed = await cdp.eval(shSid, 'window.arc.refreshAdblockFilters()', true, 40000);
    if (refreshed && refreshed.ok && refreshed.succeededSubscriptions < 7) {
      const enabledSubs = (refreshed.subscriptions || []).filter((s) => s.enabled);
      let seqSucceeded = 0;
      let lastSingle = refreshed;
      for (const s of enabledSubs) {
        const single = await cdp.eval(
          shSid,
          `window.arc.refreshAdblockFilters(${JSON.stringify(s.url)})`,
          true,
          30000
        );
        if (single && single.ok && single.succeededSubscriptions === 1) {
          seqSucceeded++;
          lastSingle = single;
        }
      }
      refreshed = {
        ...lastSingle,
        refreshedSubscriptions: enabledSubs.length,
        succeededSubscriptions: seqSucceeded,
      };
    }
    assert.strictEqual(refreshed.ok, true);
    assert.strictEqual(refreshed.refreshedSubscriptions, 7, `Expected 7 refreshed, got ${refreshed.refreshedSubscriptions}`);
    assert.strictEqual(refreshed.succeededSubscriptions, 7, `Expected 7 succeeded, got ${refreshed.succeededSubscriptions}`);
    assert(hits.customList >= 1, 'Custom subscription server route must have been fetched');
    assert(refreshed.compiledNetworkRules >= 450000, `Expected compiledNetworkRules >= 450000, got ${refreshed.compiledNetworkRules}`);
    console.log(`[PASS] Step 2: Refreshed 7/7 AdGuard+Custom lists (net=${refreshed.compiledNetworkRules}, cos=${refreshed.compiledCosmeticRules})`);

    // STEP 3: Toggle Subscription, Save Custom Rules (Seed Intact), Delete Custom Sub
    const toggledOff = await cdp.eval(shSid, `window.arc.toggleAdblockSubscription(${JSON.stringify(customUrl)}, false)`);
    assert(toggledOff.subscriptions.some((s) => s.url === customUrl && !s.enabled), 'Custom subscription should disable');
    const toggledOn = await cdp.eval(shSid, `window.arc.toggleAdblockSubscription(${JSON.stringify(customUrl)}, true)`);
    assert(toggledOn.subscriptions.some((s) => s.url === customUrl && s.enabled), 'Custom subscription should re-enable');

    const customRulesText = '||ads.rearc-test.local/custom-blocked.js^\n||ads.rearc-test.local^*/custom-blocked.js^\n/ads-local.js^';
    const savedCustom = await cdp.eval(shSid, `window.arc.saveCustomAdblockFilters(${JSON.stringify(customRulesText)})`);
    assert.strictEqual(savedCustom.ok, true);
    assert(savedCustom.seedRuleCount >= 35, 'Saving custom rules must preserve managed seed rules');
    assert.strictEqual(savedCustom.userCustomFilters.trim(), customRulesText);

    const afterDelete = await cdp.eval(shSid, `window.arc.deleteAdblockSubscription(${JSON.stringify(customUrl)})`);
    assert.strictEqual(afterDelete.adguardTotalCount, 6, `Expected 6 subscriptions after delete, got ${afterDelete.adguardTotalCount}`);
    console.log('[PASS] Step 3: Toggle subscription, custom filters preserve seeds, and subscription delete');

    // STEP 4: Site Control Popover & Settings Privacy UI Controls
    const uiCheck = await cdp.eval(shSid, `(async () => {
      document.getElementById('btn-site-controls')?.click();
      await new Promise((r) => setTimeout(r, 150));
      const pop = document.getElementById('site-control-popover');
      const popVisible = Boolean(pop && !pop.classList.contains('hidden'));
      const badgeText = document.getElementById('scc-adguard-engine-badge')?.textContent?.trim() || '';
      const ytChecked = Boolean(document.getElementById('toggle-scc-youtube-adblock')?.checked);
      document.getElementById('scc-btn-adguard-settings')?.click();
      for (let i = 0; i < 45; i++) {
        await new Promise((r) => setTimeout(r, 200));
        if (document.querySelectorAll('#settings-adguard-lists .adguard-list-row').length >= 6 &&
            (document.getElementById('settings-adguard-status-pill')?.textContent || '').includes('Active')) {
          break;
        }
      }
      const adguardBtn = document.querySelector('#arc-settings-dialog [data-settings-tab="adguard"]');
      const adguardActive = Boolean(adguardBtn && adguardBtn.classList.contains('active'));
      const listRows = document.querySelectorAll('#settings-adguard-lists .adguard-list-row').length;
      const customBoxVal = document.getElementById('settings-adblock-custom-filters')?.value || '';
      const statusPill = document.getElementById('settings-adguard-status-pill')?.textContent?.trim() || '';
      const settingsYtChecked = Boolean(document.getElementById('settings-youtube-adblock')?.checked);
      const dlg = document.getElementById('arc-settings-dialog');
      const dlgOpen = Boolean(dlg && dlg.open);
      const closeBtn = document.getElementById('btn-close-arc-settings');
      if (closeBtn) closeBtn.click();
      if (dlg && dlg.open) dlg.close();
      return { popVisible, badgeText, ytChecked, privacyActive: adguardActive, dlgOpen, listRows, customBoxVal, statusPill, settingsYtChecked, apiCheck: typeof window.arc?.getAdblockState };
    })()`);
    console.log('[DEBUG Step 4]', JSON.stringify(uiCheck));
    assert.strictEqual(uiCheck.popVisible, true, 'Site Control Popover must open');
    assert(uiCheck.badgeText.includes('AdGuard') && uiCheck.badgeText.includes('YouTube'), `Unexpected badge: ${uiCheck.badgeText}`);
    assert.strictEqual(uiCheck.ytChecked, true);
    assert.strictEqual(uiCheck.privacyActive, true);
    assert(uiCheck.listRows >= 6, `Expected >= 6 AdGuard rows in settings UI, got ${uiCheck.listRows}`);
    assert(uiCheck.customBoxVal.includes('||ads.rearc-test.local/custom-blocked.js^'));
    assert(uiCheck.statusPill.length > 0);
    assert.strictEqual(uiCheck.settingsYtChecked, true);
    console.log(`[PASS] Step 4: Site Control Popover & Privacy Settings UI verified (${uiCheck.badgeText} | ${uiCheck.statusPill})`);

    // STEP 5: YouTube Ad-Pruner Execution on Mock Watch Page
    const { sessionId: stSid } = await cdp.send('Target.attachToTarget', { targetId: startTarget.id, flatten: true });
    await cdp.send('Page.enable', {}, stSid);
    await cdp.send('Runtime.enable', {}, stSid);
    await cdp.send('Network.enable', {}, stSid);

    const watchUrl = `http://yt.rearc-test.local:${port}/watch?v=test123`;
    console.log(`[DEBUG Step 5] Navigating stSid to ${watchUrl} (hits=${JSON.stringify(hits)})`);
    try {
      await cdp.send('Page.navigate', { url: watchUrl }, stSid, 25000);
    } catch (navErr) {
      const listNow = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json().catch(() => []);
      let bTail = '';
      try { bTail = fs.readFileSync(browserLogPath, 'utf8').split('\n').slice(-20).join('\n'); } catch {}
      throw new Error(`${navErr.message} | hits=${JSON.stringify(hits)} | targets=${JSON.stringify(listNow.map(t => t.url))} | bLog:\n${bTail}`);
    }
    for (let i = 0; i < 30; i++) {
      const ready = await cdp.eval(stSid, 'document.readyState === "complete" && location.href.includes("/watch")', false).catch(() => false);
      if (ready) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    const ytProbe = await cdp.eval(stSid, `(async () => {
      const marker = Boolean(window[Symbol.for('__omni_yt_adblock_v1')]);
      const inlinePlayer = window.ytInitialPlayerResponse || {};
      const inlineData = window.ytInitialData || {};
      const parsed = JSON.parse('{"videoDetails":{"id":"ok"},"adPlacements":[{"x":1}],"playerAds":[{"y":2}],"adSlots":[{"z":3}]}');
      const playerRes = await (await fetch('/youtubei/v1/player?key=test')).json();
      const rStats = await fetch('/api/stats/ads?v=1');
      const rAdBreak = await fetch('/youtubei/v1/player/ad_break');
      const rMidroll = await fetch('/get_midroll_info');
      const rAtr = await fetch('/api/stats/atr?ns=yt');
      const rVideo = await fetch('/videoplayback?id=123&mime=video/mp4');
      await new Promise((r) => setTimeout(r, 250));
      const bait = document.getElementById('player-ads');
      const adSlot = document.getElementById('mock-ad-slot');
      const enf = document.getElementById('mock-enf');
      const ytdApp = document.querySelector('ytd-app');
      return {
        marker,
        inlineVideoId: inlinePlayer?.videoDetails?.videoId || '',
        inlineAdsLen: (inlinePlayer?.adPlacements || []).length + (inlinePlayer?.playerAds || []).length + (inlinePlayer?.adSlots || []).length,
        hasAdBreakHeartbeat: 'adBreakHeartbeatParams' in inlinePlayer,
        inlineDataAdsLen: (inlineData?.adSlots || []).length,
        parsedVideoId: parsed?.videoDetails?.id || '',
        parsedAdsLen: (parsed?.adPlacements || []).length + (parsed?.playerAds || []).length + (parsed?.adSlots || []).length,
        fetchPlayerTitle: playerRes?.videoDetails?.title || '',
        fetchPlayerAdsLen: (playerRes?.adPlacements || []).length + (playerRes?.playerAds || []).length + (playerRes?.adSlots || []).length,
        shimStatuses: [rStats.status, rAdBreak.status, rMidroll.status],
        atrText: await rAtr.text(),
        videoText: await rVideo.text(),
        baitDisplay: bait ? getComputedStyle(bait).display : 'missing',
        adSlotDisplay: adSlot ? getComputedStyle(adSlot).display : 'removed',
        enfPresentAndVisible: Boolean(enf && getComputedStyle(enf).display !== 'none'),
        ytdAppInert: Boolean(ytdApp && ytdApp.hasAttribute('inert')),
      };
    })()`);
    assert.strictEqual(ytProbe.marker, true, 'Document-start YouTube Ad-Pruner Symbol marker missing');
    assert.strictEqual(ytProbe.inlineVideoId, 'test123');
    assert.strictEqual(ytProbe.inlineAdsLen, 0, 'Inline ytInitialPlayerResponse ads must be pruned');
    assert.strictEqual(ytProbe.inlineDataAdsLen, 0, 'Inline ytInitialData ads must be pruned');
    assert.strictEqual(ytProbe.parsedVideoId, 'ok');
    assert.strictEqual(ytProbe.parsedAdsLen, 0, 'JSON.parse must prune ad keys');
    assert.strictEqual(ytProbe.fetchPlayerTitle, 'Fetched Clean');
    assert.strictEqual(ytProbe.fetchPlayerAdsLen, 0, 'fetch(/youtubei/v1/player) must prune ad keys');
    assert.deepStrictEqual(ytProbe.shimStatuses, [200, 200, 200], 'Blocked YT ad endpoints must resolve locally with 200');
    assert.strictEqual(hits.ytAdStats + hits.ytAdBreak + hits.ytMidroll, 0, 'Blocked YT ad endpoints must NOT hit server');
    assert.strictEqual(ytProbe.atrText, 'atr_ok');
    assert.strictEqual(ytProbe.videoText, 'MEDIA_STREAM_OK');
    assert(hits.ytAtr >= 1 && hits.ytVideoPlayback >= 1, 'Essential /api/stats/atr and /videoplayback must NOT be blocked');
    assert(ytProbe.baitDisplay !== 'none' && ytProbe.baitDisplay !== 'missing', `#player-ads bait must be preserved, got ${ytProbe.baitDisplay}`);
    assert.strictEqual(ytProbe.adSlotDisplay, 'none', 'ytd-ad-slot-renderer must be hidden');
    assert.strictEqual(ytProbe.enfPresentAndVisible, false, 'Enforcement popup must be dismissed/hidden');
    assert.strictEqual(ytProbe.ytdAppInert, false, 'ytd-app[inert] must be cleared');
    console.log('[PASS] Step 5: Document-start YouTube Ad-Pruner, fetch shims, bait preservation & anti-adblock dismissal verified');

    // STEP 6: Toggle YouTube Adblock OFF -> Verify Pruner Disabled -> Toggle Back ON
    await cdp.eval(shSid, 'window.arc.setYouTubeAdblockEnabled(false)');
    await cdp.send('Page.reload', { ignoreCache: true }, stSid);
    for (let i = 0; i < 30; i++) {
      const ready = await cdp.eval(stSid, 'document.readyState === "complete"', false).catch(() => false);
      if (ready) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    const disabledCheck = await cdp.eval(stSid, `({
      marker: Boolean(window[Symbol.for('__omni_yt_adblock_v1')]),
      inlineAdsLen: (window.ytInitialPlayerResponse?.adPlacements || []).length
    })`, false);
    assert.strictEqual(disabledCheck.marker, false, 'Ad-Pruner must NOT execute when YouTube adblock is disabled');
    assert.strictEqual(disabledCheck.inlineAdsLen, 1, 'Inline adPlacements should remain untouched when disabled');

    await cdp.eval(shSid, 'window.arc.setYouTubeAdblockEnabled(true)');
    await cdp.send('Page.reload', { ignoreCache: true }, stSid);
    for (let i = 0; i < 30; i++) {
      const ready = await cdp.eval(stSid, 'document.readyState === "complete"', false).catch(() => false);
      if (ready) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    const reenabledCheck = await cdp.eval(stSid, `({
      marker: Boolean(window[Symbol.for('__omni_yt_adblock_v1')]),
      inlineAdsLen: (window.ytInitialPlayerResponse?.adPlacements || []).length
    })`, false);
    assert.strictEqual(reenabledCheck.marker, true, 'Ad-Pruner must re-enable');
    assert.strictEqual(reenabledCheck.inlineAdsLen, 0, 'Inline adPlacements must be pruned after re-enable');
    console.log('[PASS] Step 6: Live YouTube adblock toggle OFF/ON verified');

    // STEP 7: Network Filter Blocking & Brave Shields Stats + Event Emission
    await cdp.eval(shSid, `(() => {
      window.__omniBlockedEvents = [];
      window.arc.onShieldsBlocked((evt) => window.__omniBlockedEvents.push(evt));
    })()`, false);
    await cdp.send('Page.navigate', { url: `http://yt.rearc-test.local:${port}/ads-test` }, stSid);
    for (let i = 0; i < 100; i++) {
      const ready = await cdp
        .eval(
          stSid,
          'document.readyState === "complete" && location.href.includes("/ads-test") && Boolean(window.__allowedLoaded)',
          false
        )
        .catch(() => false);
      if (ready) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    await new Promise((r) => setTimeout(r, 400));
    const adsDom = await cdp.eval(stSid, `({
      customBlocked: Boolean(window.__customBlockedLoaded),
      adsLocal: Boolean(window.__adsLocalLoaded),
      adsbyGoogle: Boolean(window.__adsbyGoogleLoaded),
      allowed: Boolean(window.__allowedLoaded),
    })`, false);
    assert.strictEqual(adsDom.customBlocked, false);
    assert.strictEqual(adsDom.adsLocal, false);
    assert.strictEqual(adsDom.adsbyGoogle, false);
    assert.strictEqual(adsDom.allowed, true, 'allowed.js must execute cleanly');
    assert.strictEqual(hits.customBlocked, 0, 'custom-blocked.js must be blocked before hitting server');
    assert.strictEqual(hits.adsLocal, 0, 'ads-local.js must be blocked before hitting server');
    assert.strictEqual(hits.adsbygoogle, 0, 'adsbygoogle.js must be blocked by AdGuard before hitting server');
    assert(hits.allowed >= 1);

    const shieldsCheck = await cdp.eval(shSid, `(async () => {
      const stats = await window.arc.getShieldsStats('yt.rearc-test.local');
      return { stats, eventsCount: (window.__omniBlockedEvents || []).length };
    })()`);
    assert(shieldsCheck.stats.blockedCount >= 2 || shieldsCheck.stats.totalBlocked >= 2, `Expected blocked count >= 2, got ${JSON.stringify(shieldsCheck)}`);
    assert(shieldsCheck.eventsCount >= 1, 'Expected at least 1 arc:shields-blocked event');
    console.log(`[PASS] Step 7: Network adblocking & Shields stats verified (stats=${JSON.stringify(shieldsCheck.stats)}, events=${shieldsCheck.eventsCount})`);

    // STEP 8: Real https://accounts.google.com Exemption & Render
    await cdp.send('Page.navigate', { url: 'https://accounts.google.com' }, stSid, 25000);
    for (let i = 0; i < 40; i++) {
      const ready = await cdp.eval(stSid, 'document.readyState === "complete" && location.hostname.includes("google")', false).catch(() => false);
      if (ready) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    const googleCheck = await cdp.eval(stSid, `({
      href: location.href,
      marker: Boolean(window[Symbol.for('__omni_yt_adblock_v1')]),
      textLen: (document.body && document.body.innerText ? document.body.innerText.trim().length : 0)
    })`, false);
    assert(googleCheck.href.startsWith('https://accounts.google.com'), `Unexpected Google login URL: ${googleCheck.href}`);
    assert.strictEqual(googleCheck.marker, false, 'YouTube Ad-Pruner MUST be disabled on accounts.google.com');
    assert(googleCheck.textLen > 20, `Google Sign-In rendered empty body (${googleCheck.textLen})`);
    console.log(`[PASS] Step 8: accounts.google.com exemption & native login page verified (${googleCheck.href}, chars=${googleCheck.textLen})`);

    // STEP 9: Individual Tab Close + Open & Truly Close Private, Tor, Workspace & Little Arc Windows
    const tabCloseCheck = await cdp.eval(shSid, `(async () => {
      const before = await window.arc.loadState();
      const spBefore = (before?.spaces || []).find((s) => s.id === before?.activeSpaceId);
      const beforeIds = new Set((spBefore?.today || []).map((t) => t.id));
      document.getElementById('create-new-tab')?.click();
      let newTab = null;
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const mid = await window.arc.loadState();
        const spMid = (mid?.spaces || []).find((s) => s.id === mid?.activeSpaceId);
        newTab = (spMid?.today || []).find((t) => !beforeIds.has(t.id)) || null;
        if (newTab) break;
      }
      if (!newTab) return { created: false };
      const closeRes = await window.arc.tabAction({ tabId: newTab.id, action: 'close' });
      return { created: true, newTabId: newTab.id, closeRes };
    })()`);
    assert.strictEqual(tabCloseCheck.created, true, 'Must create individual today tab in main shell');
    assert.strictEqual(tabCloseCheck.closeRes?.ok, true, `Individual tabAction close must succeed: ${JSON.stringify(tabCloseCheck)}`);

    const auxSpecs = async () => {
      await cdp.eval(shSid, `(async () => {
        await window.arc.openPrivateWindow('chrome://omni-start/');
        await window.arc.openTorWindow('chrome://omni-start/');
        await window.arc.openNewWindow({ url: 'chrome://omni-start/' });
        await window.arc.openLittleArc(${JSON.stringify(`http://yt.rearc-test.local:${port}/watch?v=little1`)});
      })()`);
      let auxShells = [];
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 150));
        const list = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json();
        auxShells = list.filter(
          (t) =>
            t.id !== shellTarget.id &&
            (t.url.startsWith('chrome://omni-private') ||
             t.url.startsWith('chrome://omni-workspace') ||
             (t.url.startsWith('chrome://omni-shell') && t.url.includes('mode=little-arc')))
        );
        const hasPriv = auxShells.some((t) => t.url.startsWith('chrome://omni-private') && t.url.includes('mode=private'));
        const hasTor = auxShells.some((t) => t.url.startsWith('chrome://omni-private') && t.url.includes('mode=tor'));
        const hasWs = auxShells.some((t) => t.url.startsWith('chrome://omni-workspace'));
        const hasMini = auxShells.some((t) => t.url.includes('mode=little-arc'));
        if (hasPriv && hasTor && hasWs && hasMini) break;
      }
      return auxShells;
    };

    const auxShells = await auxSpecs();
    assert.strictEqual(auxShells.some((t) => t.url.startsWith('chrome://omni-private') && t.url.includes('mode=private')), true, 'Private window must open');
    assert.strictEqual(auxShells.some((t) => t.url.startsWith('chrome://omni-private') && t.url.includes('mode=tor')), true, 'Tor window must open');
    assert.strictEqual(auxShells.some((t) => t.url.startsWith('chrome://omni-workspace')), true, 'Workspace window must open');
    assert.strictEqual(auxShells.some((t) => t.url.includes('mode=little-arc')), true, 'Little Arc window must open');

    for (const aux of auxShells) {
      const { sessionId: auxSid } = await cdp.send('Target.attachToTarget', { targetId: aux.id, flatten: true });
      await cdp.send('Runtime.enable', {}, auxSid);
      await cdp.eval(auxSid, 'setTimeout(() => { void window.arc.windowControl("close"); }, 10); true;', false);
      let gone = false;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const cur = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json();
        if (!cur.some((t) => t.id === aux.id)) {
          gone = true;
          break;
        }
      }
      assert.strictEqual(gone, true, `Auxiliary window failed to close: ${aux.url}`);
    }

    const afterAuxCloseList = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json();
    const leftoverAux = afterAuxCloseList.filter(
      (t) =>
        t.id !== shellTarget.id &&
        (t.url.startsWith('chrome://omni-private') ||
         t.url.startsWith('chrome://omni-workspace') ||
         (t.url.startsWith('chrome://omni-shell') && t.url.includes('mode=little-arc')))
    );
    assert.strictEqual(leftoverAux.length, 0, `Auxiliary windows lingered after close: ${JSON.stringify(leftoverAux.map((t) => t.url))}`);
    const mainAlive = await cdp.eval(shSid, 'window.arc.getAdblockState()');
    assert.strictEqual(mainAlive.ok, true, 'Main shell must stay healthy after closing auxiliary windows');
    console.log(`[PASS] Step 9: Tab close + Private, Tor, Workspace & Little Arc windows opened & individually closed (remaining=0)`);

    // Re-open all 4 auxiliary window types simultaneously to stress concurrent Browser.close teardown
    const simultaneousAux = await auxSpecs();
    assert(simultaneousAux.length >= 4, `Expected >= 4 concurrent aux windows for shutdown stress, got ${simultaneousAux.length}`);

    // GRACEFUL SHUTDOWN ASSERTION (never swallow crash signals or Teardown watchdog timeouts!)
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
    assert.strictEqual(closed.code, 0, `Browser must exit cleanly with code 0, got code=${closed.code} signal=${closed.signal}`);
    assert.strictEqual(closed.signal, null, `Browser must NOT terminate via signal, got ${closed.signal}`);
    const browserLogText = fs.readFileSync(browserLogPath, 'utf8');
    assert.strictEqual(browserLogText.includes('Teardown watchdog expired'), false, `Teardown watchdog expired during shutdown:\n${browserLogText.slice(-800)}`);
    console.log(`[PASS] Step 10: Simultaneous ${simultaneousAux.length + 1}-window Browser.close exited cleanly (code=0, signal=null, watchdog=false)`);
  } finally {
    clearTimeout(globalWatchdog);
    try { if (cdp) cdp.close(); } catch {}
    if (child && child.pid && exitInfo === null) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch {
        try { process.kill(child.pid, 'SIGKILL'); } catch {}
      }
    }
    if (server) {
      try { server.closeAllConnections?.(); } catch {}
      try { server.close(); } catch {}
    }
    try { fs.closeSync(outFd); } catch {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }

  // Assert ZERO new .ips crash reports & untouched real user profile
  const afterIps = snapshotIpsFiles();
  const newIps = [...afterIps].filter((p) => !baselineIps.has(p));
  assert.strictEqual(newIps.length, 0, `New macOS crash report(s) detected: ${newIps.join(', ')}`);

  const realStateAfter = getFileFingerprint(USER_REAL_STATE);
  if (isDefaultProfileBrowserRunning()) {
    const realRaw = fs.existsSync(USER_REAL_STATE) ? fs.readFileSync(USER_REAL_STATE, 'utf8') : '';
    assert(
      !realRaw.includes('yt.rearc-test.local') &&
        !realRaw.includes('embed.rearc-test.local') &&
        !realRaw.includes('custom-list.txt'),
      'E2E data must not leak into user real re_arc_state.json'
    );
  } else {
    assert.strictEqual(realStateAfter, realStateBefore, 'User real re_arc_state.json must not be modified by isolated --user-data-dir run');
  }

  console.log('\nCDP_E2E_ALL_PASSED (0 new crash reports, isolated profile clean)');
}

main().catch((err) => {
  console.error('\n[E2E_FAILED]', err);
  process.exit(1);
});
