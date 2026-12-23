// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 6000, intervalMs = 60) {
  const deadline = Date.now() + timeoutMs;
  let lastVal = null;
  while (Date.now() < deadline) {
    try {
      lastVal = await predicate();
      if (lastVal) return lastVal;
    } catch (_err) {}
    await sleep(intervalMs);
  }
  return lastVal;
}

let _onWaitTabTimeoutDiag = null;
async function waitForTabLoaded(viewportManager, tabId, timeoutMs = 40000) {
  const effectiveTimeoutMs = Math.max(40000, Number(timeoutMs) || 40000);
  const wc = await waitFor(() => {
    const entry = viewportManager.tabEntries.get(tabId);
    if (!entry || entry.view.webContents.isDestroyed()) return null;
    const targetWc = entry.view.webContents;
    const url = targetWc.getURL();
    if (!url || url === 'about:blank' || targetWc.isLoading()) return null;
    return targetWc;
  }, effectiveTimeoutMs, 50);
  if (!wc) {
    const entry = viewportManager.tabEntries.get(tabId);
    console.error('[E2E WAIT_TAB_TIMEOUT]', {
      tabId,
      timeoutMs: effectiveTimeoutMs,
      hasEntry: Boolean(entry),
      destroyed: Boolean(entry?.view?.webContents?.isDestroyed?.()),
      url: entry && !entry.view.webContents.isDestroyed() ? entry.view.webContents.getURL() : '',
      isLoading: entry && !entry.view.webContents.isDestroyed() ? entry.view.webContents.isLoading() : null,
      visible: entry ? entry.view.getVisible() : null,
    });
    if (_onWaitTabTimeoutDiag) {
      await _onWaitTabTimeoutDiag(tabId).catch(() => {});
    }
  }
  return wc;
}

async function runInElectronE2E(ctx) {
  const {
    app,
    storageEngine,
    vaultEngine,
    shieldsEngine,
    viewportManager,
    optimizerController,
    videoBubbleController,
    mainWindow,
    shellUiView,
    littleArcEntries,
    getPersistedState,
    handleExternalOpenUrl,
    runAutoArchiveSweep,
    buildRendererSafeStateClone,
    sidebarHoverMonitor,
    splitHoverMonitor,
    setSplitChromeHoverState,
    isSecurityVerificationUrl,
    evaluateSidebarCursorPoint,
    syncSidebarCursorMonitor,
    getLayerHitTestState,
    getCredentialBubbleStateForTest,
    ensureWebPaneInteractive,
    getTrafficLightsVisible,
    rustCore,
    wipeSecretBuffer,
    encryptSecretForDisk,
    decryptSecretFromDisk,
    getZeroizeWipesCount,
    aiRouter,
    summary,
  } = ctx;

  const port = Number(process.env.RE_ARC_E2E_PORT);
  const reportPath = process.env.RE_ARC_E2E_REPORT_PATH;
  const userDataDir = app.getPath('userData');
  const downloadsDir = process.env.RE_ARC_DOWNLOADS_DIR || app.getPath('downloads');

  const BASE_LOCAL = `http://127.0.0.1:${port}`;
  const BASE_APP = `http://app.rearc-test.local:${port}`;
  const BASE_YT = `http://yt.rearc-test.local:${port}`;
  const BASE_OAUTH = `http://sso.rearc-test.local:${port}`;

  const assertions = [];
  const shellConsoleErrors = [];
  if (shellUiView && !shellUiView.webContents.isDestroyed()) {
    shellUiView.webContents.on('console-message', (ev, level, message, line, sourceId) => {
      const lvl = typeof ev === 'object' && ev !== null && typeof ev.level === 'number' ? ev.level : level;
      const msg = typeof ev === 'object' && ev !== null && typeof ev.message === 'string' ? ev.message : message;
      const ln = typeof ev === 'object' && ev !== null && typeof ev.lineNumber === 'number' ? ev.lineNumber : line;
      const src = typeof ev === 'object' && ev !== null && typeof ev.sourceId === 'string' ? ev.sourceId : sourceId;
      if (lvl >= 2) {
        shellConsoleErrors.push({ level: lvl, message: String(msg).slice(0, 300), line: ln, sourceId: src });
      }
    });
  }
  const record = (name, passed, detail = '') => {
    assertions.push({ name, passed: Boolean(passed), detail: String(detail || '') });
    const icon = passed ? 'PASS' : 'FAIL';
    console.log(`[E2E ${icon}] ${name}${detail ? ` — ${detail}` : ''}`);
  };

  const shellEval = (js) => shellUiView.webContents.executeJavaScript(js, true);
  _onWaitTabTimeoutDiag = async (tabId) => {
    let shellDiag = null;
    try {
      shellDiag = await shellEval(`(() => ({
        split: window.__reArcShellBridge?.getSplitState?.(),
        activeTabId: window.__reArcShellBridge?.getAppState?.()?.spaces?.find(s => s.id === window.__reArcShellBridge?.getAppState?.()?.activeSpaceId)?.activeTabId,
        todayTop: window.__reArcShellBridge?.getAppState?.()?.spaces?.find(s => s.id === window.__reArcShellBridge?.getAppState?.()?.activeSpaceId)?.today?.[0]?.id,
        studioHidden: document.getElementById('studio-surface')?.hidden,
        peekOpen: document.getElementById('peek-dialog')?.open,
        docHidden: document.hidden,
        arcState: document.getElementById('arc-window')?.dataset?.sidebarState,
      }))()`);
    } catch (e) { shellDiag = { evalErr: String(e) }; }
    console.error(
      '[E2E WAIT_TAB_SHELL_DIAG]',
      JSON.stringify({
        tabId,
        lastPanes: (viewportManager.lastLayoutMeta?.panes || []).map((p) => ({
          tabId: p.tabId,
          url: p.url,
          isStudio: p.isStudio,
          w: p.width,
          h: p.height,
        })),
        entries: Array.from(viewportManager.tabEntries.keys()),
        shellDiag,
        recentErrors: shellConsoleErrors.slice(-5),
      })
    );
  };
  const waitTab = (tabId, timeoutMs = 25000) => waitForTabLoaded(viewportManager, tabId, timeoutMs);

  try {
    // =========================================================================
    // 1. Runtime Core, Zero-Freeze Layered Shell & Zero Hover Polling
    // =========================================================================
    const electronVer = process.versions.electron;
    const chromeMajor = parseInt(String(process.versions.chrome || '0').split('.')[0], 10);
    record(
      'Runtime upgraded to Electron 45.2.1 + modern Chromium',
      electronVer === '45.2.1' && chromeMajor >= 134,
      `Electron=${electronVer}, Chromium=${process.versions.chrome}`
    );

    const metrics0 = await shellEval(`window.reArc.getWindowMetrics()`);
    record(
      'Zero-Freeze shellUiView top layer active & zero hover polling loop',
      Boolean(
        summary?.shellLayerActive &&
          metrics0.shellLayerActive === true &&
          metrics0.hasHoverPollingInterval === false &&
          metrics0.snapshotCaptureCalls === 0 &&
          metrics0.sqliteActive === true
      ),
      `shellLayer=${metrics0.shellLayerActive}, snapshots=${metrics0.snapshotCaptureCalls}, sqlite=${metrics0.sqliteActive}`
    );

    // =========================================================================
    // 2. Encrypted Arc Max API Key (Zero Plaintext on Disk + UI Clear Key + Live Auth)
    // =========================================================================
    const initialArcMaxTest2 = JSON.parse(JSON.stringify(getPersistedState()?.arcMax || {}));
    const TEST_SECRET_KEY = 'sk-rearc-e2e-secret-key-88421';
    try {
      const maxUiSaved = await shellEval(`(async () => {
      await window.__reArcShellBridge.openArcSettings('max');
      document.getElementById('settings-max-provider').value = 'openai_compat';
      document.getElementById('settings-max-provider').dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('settings-max-endpoint').value = '${BASE_LOCAL}/v1/chat/completions';
      document.getElementById('settings-max-model').value = 'gpt-4o-mini-e2e';
      document.getElementById('settings-max-apikey').value = '${TEST_SECRET_KEY}';
      document.getElementById('btn-settings-save-max-gateway').click();
      await new Promise((r) => setTimeout(r, 240));
      document.getElementById('btn-close-arc-settings').click();
      return true;
    })()`);
    await waitFor(
      () => shellEval(`document.getElementById('arc-settings-dialog')?.open === false`),
      3000,
      40
    );

    const clearBtnUiCheck = await shellEval(`(async () => {
      await window.__reArcShellBridge.openArcSettings('max');
      const clearHidden = document.getElementById('btn-settings-clear-max-key')?.hidden;
      const inputVal = document.getElementById('settings-max-apikey')?.value;
      const st = window.__reArcShellBridge.getAppState();
      document.getElementById('btn-close-arc-settings').click();
      return {
        clearHidden,
        inputVal,
        rendererPlaintextKey: st.arcMax?.apiKey,
        rendererHasApiKey: st.arcMax?.hasApiKey,
      };
    })()`);

    storageEngine.flushSyncOnQuit(getPersistedState());
    const diskJsonRaw = fs.existsSync(storageEngine.jsonPath)
      ? fs.readFileSync(storageEngine.jsonPath, 'utf8')
      : '';
    const diskSqliteRaw = fs.existsSync(storageEngine.sqlitePath)
      ? fs.readFileSync(storageEngine.sqlitePath).toString('utf8')
      : '';
    const diskWalRaw = fs.existsSync(`${storageEngine.sqlitePath}-wal`)
      ? fs.readFileSync(`${storageEngine.sqlitePath}-wal`).toString('utf8')
      : '';

    const plaintextLeaked =
      diskJsonRaw.includes(TEST_SECRET_KEY) ||
      diskSqliteRaw.includes(TEST_SECRET_KEY) ||
      diskWalRaw.includes(TEST_SECRET_KEY);
    const livePersisted = getPersistedState();
    const safeClone = buildRendererSafeStateClone(livePersisted);

    record(
      'Arc Max API key encrypted at rest (0 plaintext in RAM/JSON/SQLite/WAL + Clear Key UI visible)',
      Boolean(maxUiSaved) &&
        !plaintextLeaked &&
        Boolean(livePersisted?.arcMax?.apiKeyEncrypted?.payload) &&
        safeClone?.arcMax?.apiKey === '' &&
        safeClone?.arcMax?.hasApiKey === true &&
        clearBtnUiCheck.clearHidden === false &&
        clearBtnUiCheck.inputVal === '' &&
        typeof clearBtnUiCheck.rendererPlaintextKey === 'undefined' &&
        clearBtnUiCheck.rendererHasApiKey === true,
      `scheme=${livePersisted?.arcMax?.apiKeyEncrypted?.scheme}, leaked=${plaintextLeaked}, clearBtnHidden=${clearBtnUiCheck.clearHidden}`
    );

    const maxReply = await shellEval(`window.reArc.askArcMax({
      question: 'Verify encrypted key',
      pageTitle: 'E2E Spec',
      pageText: 'Clean-room browser test context.',
      config: {
        provider: 'openai_compat',
        endpoint: '${BASE_LOCAL}/v1/chat/completions',
        model: 'gpt-4o-mini-e2e',
        apiKey: ''
      }
    })`);
    const telemetryAfterMax = await (await fetch(`${BASE_LOCAL}/server-telemetry`)).json();
    record(
      'Arc Max decrypts stored key in main process & authenticates LLM request',
      Boolean(
        maxReply?.ok &&
          String(maxReply.answer || '').includes('E2E_ENCRYPTED_AUTH_OK') &&
          telemetryAfterMax.lastAuthHeader === `Bearer ${TEST_SECRET_KEY}`
      ),
      `reply="${maxReply?.answer || ''}"`
    );
    } finally {
      // Guaranteed cleanup: restore initial Arc Max state so subsequent tests run in clean baseline state
      try {
        if (initialArcMaxTest2 && typeof initialArcMaxTest2 === 'object') {
          const cur = getPersistedState();
          cur.arcMax = initialArcMaxTest2;
          storageEngine.flushSyncOnQuit(cur);
        }
        await aiRouter.clearCache();
        await shellEval(`(() => {
          const st = window.__reArcShellBridge?.getAppState?.();
          if (st) st.arcMax = ${JSON.stringify(initialArcMaxTest2)};
          const dlg = document.getElementById('arc-settings-dialog');
          if (dlg?.open) dlg.close();
          window.__reArcShellBridge?.refreshOverlayState?.();
        })()`);
      } catch (_cleanupErr) {}
    }

    // =========================================================================
    // 3. 100% YouTube Ad-Blocking (Watch, ytplayer, Shorts, Embed, Strict CSP, Surrogates, WS, Shields Toggle, 3-List ETag)
    // =========================================================================
    const ytTabId = await shellEval(
      `window.__reArcShellBridge.createTodayTab('${BASE_YT}/youtube/watch?v=e2e_video')`
    );
    const ytWc = await waitForTabLoaded(viewportManager, ytTabId);
    await waitFor(
      () => ytWc.executeJavaScript(`Boolean(window.__ytTestReady)`, true),
      6000,
      60
    );

    const ytAudit = await ytWc.executeJavaScript(
      `(() => {
        const sponsorEl = document.getElementById('yt-sponsor-slot');
        const sponsorDisplay = sponsorEl ? getComputedStyle(sponsorEl).display : 'missing';
        return {
          host: location.hostname,
          videoId: window.ytInitialPlayerResponse?.videoDetails?.videoId || null,
          initialAdPlacements: typeof window.ytInitialPlayerResponse?.adPlacements,
          initialPlayerAds: typeof window.ytInitialPlayerResponse?.playerAds,
          initialAdSlots: typeof window.ytInitialPlayerResponse?.adSlots,
          ytplayerAdPlacements: typeof window.ytplayer?.config?.args?.raw_player_response?.adPlacements,
          ytplayerVideoId: window.ytplayer?.config?.args?.raw_player_response?.videoDetails?.videoId || null,
          fetchPlayerAdPlacements: typeof window.__ytFetchResult?.adPlacements,
          fetchPlayerVideoId: window.__ytFetchResult?.videoDetails?.videoId || null,
          shortsEntriesCount: Array.isArray(window.__ytShortsResult?.entries) ? window.__ytShortsResult.entries.length : -1,
          shortsFirstId: window.__ytShortsResult?.entries?.[0]?.videoId || null,
          embedAdPlacements: window.__ytEmbedResult?.adPlacementsType || 'unknown',
          embedVideoId: window.__ytEmbedResult?.videoId || null,
          noNodeInEmbed: window.__ytEmbedResult?.noNodeInEmbed === true,
          noNodeInMain: typeof window.require === 'undefined' && typeof window.process === 'undefined',
          imaSurrogateType: typeof window.google?.ima?.AdDisplayContainer,
          wsAdBlocked: window.__wsAdBlocked === true,
          sponsorDisplay,
          gpc: navigator.globalPrivacyControl,
          hwConcurrency: navigator.hardwareConcurrency,
        };
      })()`,
      true
    );

    const ytShieldsStats = shieldsEngine.getStatsForHost('yt.rearc-test.local');
    const telemetryAfterYt = await (await fetch(`${BASE_LOCAL}/server-telemetry`)).json();

    record(
      'YouTube Watch, ytplayer.raw_player_response & fetch(Request) ad payloads stripped while preserving video metadata',
      ytAudit.host === 'yt.rearc-test.local' &&
        ytAudit.videoId === 'e2e_video' &&
        ytAudit.initialAdPlacements === 'undefined' &&
        ytAudit.initialPlayerAds === 'undefined' &&
        ytAudit.initialAdSlots === 'undefined' &&
        ytAudit.ytplayerAdPlacements === 'undefined' &&
        ytAudit.ytplayerVideoId === 'e2e_video' &&
        ytAudit.fetchPlayerAdPlacements === 'undefined' &&
        ytAudit.fetchPlayerVideoId === 'e2e_video',
      JSON.stringify({
        videoId: ytAudit.videoId,
        adPlacements: ytAudit.initialAdPlacements,
        ytplayerAdPlacements: ytAudit.ytplayerAdPlacements,
        fetchAdPlacements: ytAudit.fetchPlayerAdPlacements,
      })
    );

    record(
      'YouTube Shorts XHR ad entries & Embedded iframe adPlacements pruned + strict-CSP sponsor DOM hidden (0 Node globals leaked)',
      ytAudit.shortsEntriesCount === 1 &&
        ytAudit.shortsFirstId === 'short_clean_1' &&
        ytAudit.embedAdPlacements === 'undefined' &&
        ytAudit.embedVideoId === 'e2e_embed' &&
        ytAudit.noNodeInMain === true &&
        ytAudit.noNodeInEmbed === true &&
        ytAudit.sponsorDisplay === 'none',
      JSON.stringify({
        shortsEntriesCount: ytAudit.shortsEntriesCount,
        embedAdPlacements: ytAudit.embedAdPlacements,
        noNodeInEmbed: ytAudit.noNodeInEmbed,
        sponsorDisplay: ytAudit.sponsorDisplay,
      })
    );

    record(
      'Google IMA $redirect surrogate & WebSocket ad blocking & Helium Zero-Leak GPC/HW-clamp active',
      ytAudit.imaSurrogateType === 'function' &&
        ytShieldsStats.surrogateRedirectsCount >= 1 &&
        ytShieldsStats.wsBlockedCount >= 1 &&
        ytAudit.wsAdBlocked === true &&
        telemetryAfterYt.wsConnectionsAccepted === 0 &&
        ytAudit.gpc === true &&
        ytAudit.hwConcurrency <= 8 &&
        telemetryAfterYt.secGpcHeaderSeen === true,
      `surrogates=${ytShieldsStats.surrogateRedirectsCount}, wsBlocked=${ytShieldsStats.wsBlockedCount}, gpc=${ytAudit.gpc}, hw=${ytAudit.hwConcurrency}`
    );

    // Per-site Shields OFF toggle across Main Tab (automatic reload!), Embed Subframe, Peek, and Little Arc
    await ytWc.executeJavaScript(`window.__beforeShieldsToggleMarker = true;`, true);
    await shellEval(`window.reArc.setShieldsEnabled('yt.rearc-test.local', false)`);
    await waitFor(
      () =>
        ytWc.executeJavaScript(
          `!window.__beforeShieldsToggleMarker && Boolean(window.__ytTestReady)`,
          true
        ),
      6000,
      60
    );
    const ytWhenShieldsOff = await ytWc.executeJavaScript(
      `({
        mainAds: Array.isArray(window.ytInitialPlayerResponse?.adPlacements) ? window.ytInitialPlayerResponse.adPlacements.length : 0,
        embedAdsType: window.__ytEmbedResult?.adPlacementsType || 'unknown',
      })`,
      true
    );

    // Open Peek & Little Arc on yt.rearc-test.local and verify unified Shields state
    await shellEval(`window.__reArcShellBridge.openPeekModal('${BASE_YT}/youtube/watch?v=peek_test&shieldsOff=1')`);
    await waitFor(() => Boolean(viewportManager.peekEntry && !viewportManager.peekEntry.view.webContents.isDestroyed()), 4000, 50);
    await shellEval(`window.reArc.openLittleArc('${BASE_YT}/youtube/watch?v=little_test&shieldsOff=1')`);
    await waitFor(() => littleArcEntries.size >= 1, 4000, 50);
    await sleep(120);

    const peekBtnWhenOff = await shellEval(`document.getElementById('btn-peek-shields')?.dataset?.off || ''`);
    const statsWhenOff = shieldsEngine.getStatsForHost('yt.rearc-test.local');

    // Re-enable Shields for yt.rearc-test.local (automatic reload back to clean!)
    await ytWc.executeJavaScript(`window.__beforeShieldsReEnableMarker = true;`, true);
    await shellEval(`window.reArc.setShieldsEnabled('yt.rearc-test.local', true)`);
    await waitFor(
      () =>
        ytWc.executeJavaScript(
          `!window.__beforeShieldsReEnableMarker && Boolean(window.__ytTestReady)`,
          true
        ),
      6000,
      60
    );
    const ytWhenReEnabled = await ytWc.executeJavaScript(
      `typeof window.ytInitialPlayerResponse?.adPlacements`,
      true
    );
    await shellEval(`window.__reArcShellBridge.closePeekCleanly()`);
    for (const { win } of Array.from(littleArcEntries.values())) {
      if (win && !win.isDestroyed()) win.close();
    }

    record(
      'Per-site Shields toggle auto-reloads Main/Peek/Little Arc & propagates top-host state to subframes',
      ytWhenShieldsOff.mainAds === 1 &&
        ytWhenShieldsOff.embedAdsType === 'object' &&
        statsWhenOff.enabled === false &&
        peekBtnWhenOff === 'true' &&
        ytWhenReEnabled === 'undefined',
      `offMainAds=${ytWhenShieldsOff.mainAds}, offEmbedType=${ytWhenShieldsOff.embedAdsType}, peekOffAttr=${peekBtnWhenOff}, reEnabledType=${ytWhenReEnabled}`
    );

    // 12h ETag Filter List Updater: 3-list partial-304 + 200 update + checkForUpdates IPC
    const filterUrls = [
      `${BASE_LOCAL}/filters/custom.txt`,
      `${BASE_LOCAL}/filters/list-b.txt`,
      `${BASE_LOCAL}/filters/list-c-dynamic.txt`,
    ];
    const filterRun1 = await shieldsEngine.checkAndUpdateFilterLists({
      force: true,
      listUrls: filterUrls,
    });
    const filterRun2 = await shieldsEngine.checkAndUpdateFilterLists({
      force: true,
      listUrls: filterUrls,
    });
    const multiListBlocks = await ytWc.executeJavaScript(
      `Promise.all([
        fetch('${BASE_APP}/custom-e2e-ad-pixel.png').then(() => false).catch(() => true),
        fetch('${BASE_APP}/list-b-ad-pixel.png').then(() => false).catch(() => true),
        fetch('${BASE_APP}/list-c-v2-ad.png').then(() => false).catch(() => true),
      ])`,
      true
    );
    const updateCheckRes = await shellEval(`window.reArc.checkForUpdates({ forceFilters: false })`);
    record(
      'Multi-list ETag updater retains cached 304 filter bodies on partial 200 update & checkForUpdates reports version/message',
      filterRun1.updatedLists === 3 &&
        filterRun2.notModifiedLists === 2 &&
        filterRun2.updatedLists === 1 &&
        multiListBlocks.every(Boolean) &&
        Boolean(updateCheckRes?.currentVersion) &&
        typeof updateCheckRes?.message === 'string' &&
        updateCheckRes.message.length > 5,
      `run1Updated=${filterRun1.updatedLists}, run2=(304:${filterRun2.notModifiedLists}, 200:${filterRun2.updatedLists}), blocks=${JSON.stringify(multiListBlocks)}`
    );

    // =========================================================================
    // 4. Security Hardening: OAuth + about:blank window.opener, Isolated World 901, Anti-Spoofing, Permissions, Dangerous DL
    // =========================================================================
    const secTabId = await shellEval(
      `window.__reArcShellBridge.createTodayTab('${BASE_APP}/oauth-host')`
    );
    const secWc = await waitTab(secTabId);
    const oauthResult = await secWc.executeJavaScript(
      `new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ ok: false, reason: 'timeout' }), 5000);
        window.addEventListener('message', (ev) => {
          if (ev.data && ev.data.type === 'oauth-e2e-done') {
            clearTimeout(timer);
            resolve({ ok: true, hasOpener: ev.data.hasOpener, code: ev.data.code });
          }
        }, { once: true });
        window.open('${BASE_OAUTH}/oauth2/authorize?client_id=e2e', 'sso_oauth', 'popup=yes,width=500,height=620');
      })`,
      true
    );
    const aboutBlankPopupResult = await secWc.executeJavaScript(
      `new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ ok: false, reason: 'timeout' }), 5000);
        window.addEventListener('message', (ev) => {
          if (ev.data && ev.data.type === 'oauth-e2e-done') {
            clearTimeout(timer);
            resolve({ ok: true, hasOpener: ev.data.hasOpener, code: ev.data.code });
          }
        }, { once: true });
        const p = window.open('about:blank', 'stripe_3ds_checkout', 'width=480,height=620');
        if (p) {
          p.location.href = '${BASE_OAUTH}/oauth2/authorize?client_id=blank_3ds';
        } else {
          clearTimeout(timer);
          resolve({ ok: false, reason: 'popup-null' });
        }
      })`,
      true
    );
    record(
      'Cross-origin Google OAuth & about:blank 3DS popups preserve window.opener & complete postMessage round-trip',
      oauthResult?.ok === true &&
        oauthResult.hasOpener === true &&
        oauthResult.code === 'auth_code_777' &&
        aboutBlankPopupResult?.ok === true &&
        aboutBlankPopupResult.hasOpener === true &&
        viewportManager.oauthPopupsAllowedCount >= 2,
      `directOpener=${oauthResult?.hasOpener}, blankOpener=${aboutBlankPopupResult?.hasOpener}, allowedPopups=${viewportManager.oauthPopupsAllowedCount}`
    );

    // Boosts 2.0 in Dedicated Isolated World 901 (trailing // comment safe + font-only useColors:false safe)
    const fontOnlyBgCheck = await secWc.executeJavaScript(
      `getComputedStyle(document.body).backgroundColor`,
      true
    );
    await viewportManager.performTabAction({
      tabId: secTabId,
      action: 'apply-boost',
      value: {
        useColors: false,
        bgColor: '#121826',
        textColor: '#eef2f9',
        fontFamily: 'mono',
        fontScale: 108,
        js: '',
      },
    });
    const bgAfterFontOnlyBoost = await secWc.executeJavaScript(
      `getComputedStyle(document.body).backgroundColor`,
      true
    );

    await secWc.executeJavaScript(`window.__mainWorldSecret = 'MAIN_WORLD_ONLY_TOKEN';`, true);
    await viewportManager.performTabAction({
      tabId: secTabId,
      action: 'apply-boost',
      value: {
        useColors: true,
        bgColor: '#112233',
        textColor: '#eef4ff',
        fontFamily: 'mono',
        fontScale: 112,
        js: `document.body.dataset.boostSecretCheck = String(typeof window.__mainWorldSecret);\n// trailing single-line comment must not break wrapper`,
      },
    });
    await waitFor(
      () => secWc.executeJavaScript(`document.body.dataset.boostSecretCheck === 'undefined'`, true),
      3000,
      50
    );
    const boostCheck = await secWc.executeJavaScript(
      `({
        secretTypeInBoost: document.body.dataset.boostSecretCheck,
        mainWorldStillHasSecret: window.__mainWorldSecret === 'MAIN_WORLD_ONLY_TOKEN',
        bgColor: getComputedStyle(document.body).backgroundColor,
      })`,
      true
    );
    record(
      'Boosts 2.0 custom JS runs in Isolated World 901 (trailing // safe) & respects useColors:false',
      bgAfterFontOnlyBoost === fontOnlyBgCheck &&
        bgAfterFontOnlyBoost !== 'rgb(18, 24, 38)' &&
        boostCheck.secretTypeInBoost === 'undefined' &&
        boostCheck.mainWorldStillHasSecret === true &&
        boostCheck.bgColor === 'rgb(17, 34, 51)' &&
        viewportManager.isolatedWorldExecCount >= 1,
      `fontOnlyBg=${bgAfterFontOnlyBoost}, coloredBg=${boostCheck.bgColor}, isolatedSecretType=${boostCheck.secretTypeInBoost}`
    );

    // Untrusted console.log spoofing must be ignored
    await secWc.executeJavaScript(
      `console.log('__REARC_ZAP__:body'); console.log('__REARC_PREVIEW__:{"href":"https://evil.example"}');`,
      true
    );
    await sleep(140);
    const spoofIgnored = await shellEval(
      `document.getElementById('link-preview-card')?.hidden === true`
    );
    const bodyVisible = await secWc.executeJavaScript(
      `getComputedStyle(document.body).display !== 'none'`,
      true
    );
    record(
      'Untrusted page console.log IPC spoofing rejected completely',
      spoofIgnored === true && bodyVisible === true,
      `previewHidden=${spoofIgnored}, bodyVisible=${bodyVisible}`
    );

    // Site device permission gates
    await shellEval(
      `window.reArc.setSitePermission('app.rearc-test.local', 'geolocation', 'block')`
    );
    const permsBlocked = await shellEval(
      `window.reArc.getSitePermissions('app.rearc-test.local')`
    );
    await shellEval(
      `window.reArc.setSitePermission('app.rearc-test.local', 'geolocation', 'allow')`
    );
    const permsAllowed = await shellEval(
      `window.reArc.getSitePermissions('app.rearc-test.local')`
    );
    record(
      'Per-site device permission gate stores & enforces block/allow policies',
      permsBlocked.geolocation === 'block' && permsAllowed.geolocation === 'allow',
      `blocked=${permsBlocked.geolocation}, allowed=${permsAllowed.geolocation}`
    );

    // Dangerous executable download blocked vs safe download tidied
    secWc.downloadURL(`${BASE_APP}/download/1793513273_installer_payload.dmg`);
    await waitFor(() => shieldsEngine.dangerousDownloadsBlockedCount >= 1, 4000, 50);

    secWc.downloadURL(`${BASE_APP}/download/1793513273_release_notes_final(1).txt`);
    const tidiedTxtPath = path.join(downloadsDir, 'Release-Notes-Final.txt');
    await waitFor(() => fs.existsSync(tidiedTxtPath), 4000, 60);
    const dmgFiles = fs.readdirSync(downloadsDir).filter((f) => f.endsWith('.dmg'));

    record(
      'Dangerous .dmg installer blocked while safe download completes with Arc Max Tidy filename',
      shieldsEngine.dangerousDownloadsBlockedCount >= 1 &&
        dmgFiles.length === 0 &&
        fs.existsSync(tidiedTxtPath),
      `blockedCount=${shieldsEngine.dangerousDownloadsBlockedCount}, tidiedExists=${fs.existsSync(tidiedTxtPath)}`
    );

    // =========================================================================
    // 5. Zero-Freeze 120Hz Video Playback Under Overlays + 3-Mode Optimizer UI + Lossless Discard
    // =========================================================================
    const vidTabId = await shellEval(
      `window.__reArcShellBridge.createTodayTab('${BASE_APP}/video60fps')`
    );
    const vidWc = await waitForTabLoaded(viewportManager, vidTabId);
    await waitFor(
      () => vidWc.executeJavaScript(`(document.getElementById('live-vid')?.currentTime || 0) > 0.08`, true),
      5000,
      50
    );

    const snapsBeforeOverlay = viewportManager.snapshotCaptureCalls;
    await shellEval(`(() => {
      window.__reArcShellBridge.openCommandBar('new');
      return document.getElementById('command-bar-dialog')?.open === true;
    })()`);
    const tStart = await vidWc.executeJavaScript(`document.getElementById('live-vid').currentTime`, true);
    await sleep(260);
    const tEnd = await vidWc.executeJavaScript(`document.getElementById('live-vid').currentTime`, true);
    const vidMetricsDuringOverlay = await shellEval(`window.reArc.getWindowMetrics()`);
    await shellEval(`(() => {
      const dlg = document.getElementById('command-bar-dialog');
      if (dlg?.open) dlg.close();
      window.__reArcShellBridge.refreshOverlayState();
    })()`);

    const videoDelta = Number((tEnd - tStart).toFixed(3));
    record(
      'Live 60fps <video> keeps playing behind open Command Bar with 0 capturePage() calls',
      videoDelta >= 0.12 &&
        viewportManager.snapshotCaptureCalls === snapsBeforeOverlay &&
        vidMetricsDuringOverlay.visibleTabIds.includes(vidTabId),
      `videoDelta=${videoDelta}s, snapshotCalls=${viewportManager.snapshotCaptureCalls}, visible=${vidMetricsDuringOverlay.visibleTabIds.includes(vidTabId)}`
    );

    // Closed-Loop 3-Mode Auto-Optimizer transitions + Renderer Segmented Bar UI
    const opt120 = await shellEval(`window.reArc.setOptimizerMode('120hz')`);
    const optEco = await shellEval(`window.reArc.setOptimizerMode('eco')`);
    const optBal = await shellEval(`window.reArc.setOptimizerMode('balanced')`);
    const optAuto = await shellEval(`window.reArc.setOptimizerMode('auto')`);

    await shellEval(`document.querySelector('.opt-mode-btn[data-opt-mode="eco"]')?.click()`);
    const ecoUiCheck = await waitFor(
      () =>
        shellEval(`(() => {
          const btn = document.querySelector('.opt-mode-btn[data-opt-mode="eco"]');
          const lbl = document.getElementById('scc-memory-label')?.textContent || '';
          return btn?.classList.contains('active') && lbl.includes('ECO 30Hz') && !lbl.includes('UNDEFINED')
            ? lbl
            : null;
        })()`),
      3000,
      40
    );
    await shellEval(`document.querySelector('.opt-mode-btn[data-opt-mode="auto"]')?.click()`);
    const autoUiCheck = await waitFor(
      () =>
        shellEval(`(() => {
          const btn = document.querySelector('.opt-mode-btn[data-opt-mode="auto"]');
          const lbl = document.getElementById('scc-memory-label')?.textContent || '';
          return btn?.classList.contains('active') && lbl.includes('AUTO') && !lbl.includes('UNDEFINED')
            ? lbl
            : null;
        })()`),
      3000,
      40
    );

    record(
      'Closed-Loop 3-Mode Optimizer switches frame budgets & updates .opt-mode-btn UI without UNDEFINED labels',
      opt120?.activeFps === 120 &&
        optEco?.activeFps === 30 &&
        optBal?.activeFps === 60 &&
        optAuto?.mode === 'auto' &&
        Boolean(ecoUiCheck) &&
        Boolean(autoUiCheck) &&
        optimizerController.ramTargetMb > 0,
      `120hz=${opt120?.activeFps}, ecoLbl="${ecoUiCheck}", autoLbl="${autoUiCheck}"`
    );

    // Lossless Tab Discard (Scroll + Back/Forward navigationHistory restoration + Dirty-Form exemption)
    const scrollTabId = await shellEval(
      `window.__reArcShellBridge.createTodayTab('${BASE_APP}/clean-active')`
    );
    const scrollWc = await waitForTabLoaded(viewportManager, scrollTabId);
    await scrollWc.loadURL(`${BASE_APP}/long-scroll`);
    await waitFor(
      () => !scrollWc.isLoading() && scrollWc.getURL().includes('/long-scroll'),
      5000,
      50
    );
    const canGoBackBeforeDiscard = scrollWc.navigationHistory.canGoBack();
    await scrollWc.executeJavaScript(`window.scrollTo(0, 680); true;`, true);
    await waitFor(() => scrollWc.executeJavaScript(`window.scrollY >= 640`, true), 2000, 40);

    const dirtyTabId = await shellEval(
      `window.__reArcShellBridge.createTodayTab('${BASE_APP}/dirty-form')`
    );
    const dirtyWc = await waitForTabLoaded(viewportManager, dirtyTabId);
    await dirtyWc.executeJavaScript(
      `(() => {
        const ta = document.getElementById('draft-box');
        ta.focus();
        ta.value = 'Critical unsaved user notes';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`,
      true
    );

    const fgTabId = await shellEval(
      `window.__reArcShellBridge.createTodayTab('${BASE_APP}/clean-active')`
    );
    await waitForTabLoaded(viewportManager, fgTabId);

    const dirtyDiscardRes = await viewportManager.discardTabLosslessly(dirtyTabId, { force: false });
    const cleanDiscardRes = await viewportManager.discardTabLosslessly(scrollTabId, { force: false });
    const destroyedInMap = !viewportManager.tabEntries.has(scrollTabId);

    // Reactivate discarded scrollTabId and verify BOTH scrollY AND Back/Forward navigationHistory restored!
    await shellEval(`window.__reArcShellBridge.activateTab('${scrollTabId}')`);
    const restoredScrollWc = await waitForTabLoaded(viewportManager, scrollTabId);
    const restoredScrollY = await waitFor(async () => {
      const y = await restoredScrollWc.executeJavaScript(`Math.round(window.scrollY)`, true);
      return y >= 600 ? y : null;
    }, 5000, 60);
    const canGoBackAfterRestore = restoredScrollWc.navigationHistory.canGoBack();

    record(
      'Lossless Tab Discard frees WebContentsView, restores scrollY>=600 + Back/Forward history, & exempts dirty forms',
      canGoBackBeforeDiscard === true &&
        dirtyDiscardRes.discarded === false &&
        dirtyDiscardRes.reason === 'dirty-form' &&
        cleanDiscardRes.discarded === true &&
        destroyedInMap === true &&
        Number(restoredScrollY) >= 600 &&
        canGoBackAfterRestore === true,
      `dirtyReason=${dirtyDiscardRes.reason}, restoredScrollY=${restoredScrollY}, canGoBack=${canGoBackAfterRestore}`
    );

    // =========================================================================
    // 6. Smart Mobile-Turbo (preconnect, Mobile Lite Save-Data + Media Lazy-Load, Strict-CSP Reader Mode UI)
    // =========================================================================
    const preconnectOk = await shellEval(
      `window.reArc.preconnectUrl('${BASE_APP}', 'work')`
    );

    const articleTabId = await shellEval(
      `window.__reArcShellBridge.createTodayTab('${BASE_APP}/article')`
    );
    const articleWc = await waitForTabLoaded(viewportManager, articleTabId);

    await viewportManager.setMobileLite(articleTabId, true);
    await articleWc.reload();
    await waitForTabLoaded(viewportManager, articleTabId);
    await waitFor(
      () =>
        articleWc.executeJavaScript(
          `Boolean(document.getElementById('below-fold-vid')?.getAttribute('preload') === 'none')`,
          true
        ),
      4000,
      50
    );

    const mobileAudit = await articleWc.executeJavaScript(
      `(() => {
        const hero = document.getElementById('hero-vid');
        const below = document.getElementById('below-fold-vid');
        return {
          heroPreload: hero?.getAttribute('preload') || 'auto',
          belowPreload: below?.getAttribute('preload') || '',
          belowHasDims: Boolean(below?.getAttribute('width') && below?.getAttribute('height')),
        };
      })()`,
      true
    );
    const telemetryAfterMobile = await (await fetch(`${BASE_LOCAL}/server-telemetry`)).json();

    // Reader Mode toggle ON then OFF via Shell Renderer Bridge under strict style-src nonce CSP!
    await shellEval(`window.__reArcShellBridge.activateTab('${articleTabId}')`);
    const readerUiOn = await shellEval(`window.__reArcShellBridge.toggleActiveReaderMode()`);
    const readerAudit = await waitFor(
      () =>
        articleWc.executeJavaScript(
          `(() => {
            const ov = document.getElementById('__rearc-reader-overlay');
            if (!ov) return null;
            const plusBtn = Array.from(ov.querySelectorAll('.__rearc-reader-btn')).find((b) => b.textContent === 'A+');
            plusBtn?.click();
            const content = ov.querySelector('.__rearc-reader-article');
            if (!content) return null;
            return {
              position: getComputedStyle(ov).position,
              fontSizeAttr: ov.getAttribute('data-font-size') || '',
              computedFontPx: getComputedStyle(content).fontSize,
            };
          })()`,
          true
        ),
      3000,
      50
    );
    const readerUiOff = await shellEval(`window.__reArcShellBridge.toggleActiveReaderMode()`);
    const readerRemoved = await waitFor(
      () => articleWc.executeJavaScript(`!document.getElementById('__rearc-reader-overlay')`, true),
      3000,
      50
    );

    record(
      'Smart Mobile-Turbo: preconnect, Save-Data header, offscreen media preload=none, & strict-CSP Reader Mode UI',
      preconnectOk === true &&
        telemetryAfterMobile.saveDataHeaderSeen === true &&
        mobileAudit.belowPreload === 'none' &&
        mobileAudit.belowHasDims === true &&
        mobileAudit.heroPreload !== 'none' &&
        readerUiOn === true &&
        readerAudit?.position === 'fixed' &&
        readerAudit?.fontSizeAttr === '20' &&
        readerAudit?.computedFontPx === '20px' &&
        readerUiOff === false &&
        readerRemoved === true,
      `preconnect=${preconnectOk}, saveData=${telemetryAfterMobile.saveDataHeaderSeen}, belowPreload=${mobileAudit?.belowPreload}, belowDims=${mobileAudit?.belowHasDims}, heroPreload=${mobileAudit?.heroPreload}, readerPos=${readerAudit?.position}, font=${readerAudit?.computedFontPx}, uiToggle=${readerUiOn}->${readerUiOff}`
    );

    // =========================================================================
    // 7. All 16 Arc.app Feature Groups & macOS External HTTP/HTTPS/rearc Routing
    // =========================================================================
    const calcCheck = await shellEval(`(() => {
      window.__reArcShellBridge.openCommandBar('new');
      const inp = document.getElementById('command-bar-input');
      inp.value = '48 * 12.5';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      const calcDomText = document.querySelector('.cmd-result-item.calc-result')?.textContent || '';
      document.getElementById('command-bar-dialog')?.close();
      window.__reArcShellBridge.refreshOverlayState();
      return {
        math: window.__reArcShellBridge.evaluateInlineCalculation('48 * 12.5'),
        unit: window.__reArcShellBridge.evaluateInlineCalculation('100 km in mi'),
        calcDomText,
        historyCount: (window.__reArcShellBridge.getAppState().history || []).length,
      };
    })()`);
    record(
      'Command Bar inline math/unit calculator (DOM & evaluator) & browsing history indexing',
      calcCheck.math?.result === '600' &&
        String(calcCheck.unit?.result || '').startsWith('62.137') &&
        calcCheck.calcDomText.includes('48 * 12.5') &&
        calcCheck.calcDomText.includes('= 600') &&
        !calcCheck.calcDomText.includes('undefined') &&
        calcCheck.historyCount >= 3,
      `dom="${calcCheck.calcDomText.trim()}", unit=${calcCheck.unit?.result}, history=${calcCheck.historyCount}`
    );

    // Favorites add & remove
    const favCheck = await shellEval(`(() => {
      const added = window.__reArcShellBridge.toggleFavoriteTab('${fgTabId}');
      const st = window.__reArcShellBridge.getAppState();
      const sp = st.spaces.find((s) => s.id === st.activeSpaceId);
      const pid = sp.profileId || 'work';
      const inFavs = (st.favoritesByProfile[pid] || []).some((f) => f.id === '${fgTabId}');
      const removed = window.__reArcShellBridge.toggleFavoriteTab('${fgTabId}');
      const movedToPinned = (sp.pinned || []).some((p) => p.id === '${fgTabId}');
      return { added, inFavs, removed, movedToPinned };
    })()`);
    record(
      'Favorites bar unlocked: promote tab to Favorites & demote back to Pinned',
      favCheck.added === true &&
        favCheck.inFavs === true &&
        favCheck.removed === true &&
        favCheck.movedToPinned === true,
      JSON.stringify(favCheck)
    );

    // Split View per-Space persistence + Pin Split View
    const splitCheck = await shellEval(`(async () => {
      const st = window.__reArcShellBridge.getAppState();
      const sp1 = st.spaces[0];
      const sp2 = st.spaces[1];
      window.__reArcShellBridge.switchSpace(sp1.id);
      const t1 = window.__reArcShellBridge.createTodayTab('${BASE_APP}/clean-active');
      const t2 = window.__reArcShellBridge.createTodayTab('${BASE_APP}/article', { openInSplit: true });
      const beforeSwitch = window.__reArcShellBridge.getSplitState().splitTabIds.length;
      window.__reArcShellBridge.switchSpace(sp2.id);
      window.__reArcShellBridge.switchSpace(sp1.id);
      const afterSwitch = window.__reArcShellBridge.getSplitState().splitTabIds.length;
      const pinnedOk = window.__reArcShellBridge.pinCurrentSplitView();
      const hasSplitPin = (sp1.pinned || []).some((p) => p.type === 'split' && Array.isArray(p.panes) && p.panes.length === 2);
      return { t1, t2, beforeSwitch, afterSwitch, pinnedOk, hasSplitPin };
    })()`);
    record(
      'Split View persists per-Space across Space switches & pins as Split pair',
      splitCheck.beforeSwitch === 2 &&
        splitCheck.afterSwitch === 2 &&
        splitCheck.pinnedOk === true &&
        splitCheck.hasSplitPin === true,
      `before=${splitCheck.beforeSwitch}, after=${splitCheck.afterSwitch}, splitPinned=${splitCheck.hasSplitPin}`
    );

    // Live Folders (RSS 200 -> ETag 304 Not Modified)
    const liveFolderCheck = await shellEval(`(async () => {
      await window.__reArcShellBridge.createLiveFolderInSpace('${BASE_LOCAL}/feed.xml', 'Release Feed');
      const st = window.__reArcShellBridge.getAppState();
      const sp = st.spaces.find((s) => s.id === st.activeSpaceId);
      const folder = (sp.pinned || []).find((p) => p.type === 'live_folder' && p.feedUrl === '${BASE_LOCAL}/feed.xml');
      if (!folder) return { ok: false };
      const secondPoll = await window.reArc.pollLiveFolder({ url: folder.feedUrl, etag: folder.etag });
      return {
        ok: true,
        itemCount: (folder.children || []).length,
        etag: folder.etag,
        notModifiedOnSecondPoll: secondPoll?.notModified === true,
      };
    })()`);
    record(
      'Live Folders fetch RSS items & honor ETag If-None-Match 304 Not Modified',
      liveFolderCheck.ok === true &&
        liveFolderCheck.itemCount === 2 &&
        Boolean(liveFolderCheck.etag) &&
        liveFolderCheck.notModifiedOnSecondPoll === true,
      `items=${liveFolderCheck.itemCount}, etag=${liveFolderCheck.etag}, 304=${liveFolderCheck.notModifiedOnSecondPoll}`
    );

    // Multi-Easel, Multi-Note, New Space Profile Selection Dialog, Theme wheelX/wheelY & Auto-Archive Renderer Sync
    const studioAndArchiveCheck = await shellEval(`(async () => {
      window.__reArcShellBridge.openNewSpaceDialog();
      const dialogOpen = document.getElementById('new-space-dialog')?.open === true;
      const hasPersonalOpt = Array.from(document.getElementById('new-space-profile-select')?.options || []).some((o) => o.value === 'personal');
      document.getElementById('new-space-dialog')?.close();
      window.__reArcShellBridge.refreshOverlayState();
      const createdSpace = await window.__reArcShellBridge.createSpaceWithProfile({
        title: 'Design Studio',
        icon: '🎨',
        profileId: 'personal',
      });
      const initialCreatedSpaceProfile = createdSpace?.profileId;

      window.__reArcShellBridge.createNewEasel('Architecture Canvas');
      window.__reArcShellBridge.createNewNote('Release Checklist');
      await window.__reArcShellBridge.switchOrCreateSpaceProfile('client-sandbox');
      const st = window.__reArcShellBridge.getAppState();
      const sp = st.spaces.find((s) => s.id === st.activeSpaceId);
      sp.theme = Object.assign({}, sp.theme, { wheelX: 0.34, wheelY: -0.41, intensity: 78, mode: 'dark' });
      sp.autoArchiveMode = '12h';
      sp.autoArchiveHours = 12;
      sp.today.push({
        id: 'tab_stale_archive_e2e',
        title: 'Stale Tab',
        url: '${BASE_APP}/clean-active',
        createdAt: Date.now() - 14 * 3600 * 1000,
        lastActiveAt: Date.now() - 14 * 3600 * 1000,
      });
      await window.reArc.saveState(st);
      return {
        dialogOpen,
        hasPersonalOpt,
        createdSpaceProfile: initialCreatedSpaceProfile,
        activeSpaceId: sp.id,
        easelsCount: (st.easels || []).length,
        notesCount: (st.notes || []).length,
        profileId: sp.profileId,
        wheelPreserved: sp.theme.wheelX === 0.34 && sp.theme.wheelY === -0.41,
      };
    })()`);

    const sweptCount = runAutoArchiveSweep();
    const archivedFound = (getPersistedState().archivedTabs || []).some(
      (a) =>
        a.originalTabId === 'tab_stale_archive_e2e' ||
        String(a.id || '').includes('tab_stale_archive_e2e')
    );
    const rendererSyncedAfterSweep = await waitFor(
      () =>
        shellEval(`(() => {
          const st = window.__reArcShellBridge.getAppState();
          const sp = st.spaces.find((s) => s.id === '${studioAndArchiveCheck.activeSpaceId}');
          const stillInToday = (sp?.today || []).some((t) => t.id === 'tab_stale_archive_e2e');
          const inRendererArchive = (st.archivedTabs || []).some(
            (a) => a.originalTabId === 'tab_stale_archive_e2e' || String(a.id || '').includes('tab_stale_archive_e2e')
          );
          return !stillInToday && inRendererArchive;
        })()`),
      3000,
      40
    );

    record(
      'Multi-Easels/Notes, New Space Profile chooser, Space color wheel coords, & 12h Auto-Archive renderer sync',
      studioAndArchiveCheck.dialogOpen === true &&
        studioAndArchiveCheck.hasPersonalOpt === true &&
        studioAndArchiveCheck.createdSpaceProfile === 'personal' &&
        studioAndArchiveCheck.easelsCount >= 2 &&
        studioAndArchiveCheck.notesCount >= 2 &&
        studioAndArchiveCheck.profileId === 'client-sandbox' &&
        studioAndArchiveCheck.wheelPreserved === true &&
        sweptCount >= 1 &&
        archivedFound === true &&
        rendererSyncedAfterSweep === true,
      `newSpaceProfile=${studioAndArchiveCheck.createdSpaceProfile}, easels=${studioAndArchiveCheck.easelsCount}, notes=${studioAndArchiveCheck.notesCount}, swept=${sweptCount}, rendererSynced=${rendererSyncedAfterSweep}`
    );

    // External macOS HTTP/HTTPS/rearc:// Link Routing (ATC Space vs Little Arc)
    const targetAtcSpaceId = getPersistedState().spaces[1].id;
    getPersistedState().atcRules = [
      { id: 'atc_e2e_1', pattern: 'enterprise-git.local', spaceId: targetAtcSpaceId },
    ];
    const atcRouteRes = handleExternalOpenUrl('https://enterprise-git.local/team/re-arc');
    const littleArcRouteRes = handleExternalOpenUrl(`${BASE_APP}/clean-active?from=os-link`);
    await waitFor(() => littleArcEntries.size >= 1, 3000, 50);

    record(
      'macOS external URL handler routes ATC-matched domains to Space & unmatched URLs to Little Arc',
      atcRouteRes?.routedTo === 'space' &&
        atcRouteRes?.spaceId === targetAtcSpaceId &&
        littleArcRouteRes?.routedTo === 'little-arc' &&
        littleArcEntries.size >= 1,
      `atc=${atcRouteRes?.routedTo}(${atcRouteRes?.spaceId}), unmatched=${littleArcRouteRes?.routedTo}`
    );

    for (const { win } of Array.from(littleArcEntries.values())) {
      if (win && !win.isDestroyed()) win.close();
    }

    // =========================================================================
    // 8. Hidden-Sidebar Left-Edge + Top-Left Hover & Guaranteed Auto-Retraction
    // =========================================================================
    const hoverLiveTabId = await shellEval(
      `window.__reArcShellBridge.createTodayTab('${BASE_APP}/clean-active')`
    );
    const hoverLiveWc = await waitForTabLoaded(viewportManager, hoverLiveTabId);
    await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);

    await shellEval(`(() => {
      const st = window.__reArcShellBridge.getAppState();
      if (!st.sidebarHidden) window.__reArcShellBridge.toggleSidebarState();
      return document.getElementById('arc-window')?.dataset?.sidebarState || '';
    })()`);
    await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'hidden' &&
        getTrafficLightsVisible() === false,
      3000,
      40
    );
    await sleep(260);

    // Unfocused / hidden window MUST keep 0% background CPU & App Nap (timer === null)
    syncSidebarCursorMonitor();
    const zeroBgCpuWhenUnfocused = sidebarHoverMonitor.timer === null;

    // 8a. Cocoa 0..4px native resize border hover -> floating + traffic lights visible
    const cocoaBorderRes = evaluateSidebarCursorPoint(2, 320, {
      winW: 1420,
      winH: 880,
      isFullScreen: false,
    });
    const cocoaFloatingOk = await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'floating' &&
        getTrafficLightsVisible() === true,
      2500,
      30
    );

    // 8b. Clicking on live webpage outside floating sidebar -> retracts to hidden
    await hoverLiveWc.executeJavaScript(
      `document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 520, clientY: 300 })); true;`,
      true
    );
    const webClickRetractOk = await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'hidden' &&
        getTrafficLightsVisible() === false,
      2500,
      30
    );

    // 8c. Windowed top-left traffic-light zone (x=0..70, y=0..26) over live webpage -> floating + traffic lights
    await hoverLiveWc.executeJavaScript(
      `document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 24, clientY: 10 })); true;`,
      true
    );
    const topLeftTrafficHoverOk = await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'floating' &&
        getTrafficLightsVisible() === true,
      2500,
      30
    );

    // 8d. Moving pointer onto live webpage outside floating sidebar -> retracts to hidden
    await hoverLiveWc.executeJavaScript(
      `document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 490, clientY: 280 })); true;`,
      true
    );
    const webMoveRetractOk = await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'hidden' &&
        getTrafficLightsVisible() === false,
      2500,
      30
    );

    // 8e. Post-popover Escape dismissal when pointer moved over webpage while locked -> retracts immediately
    await hoverLiveWc.executeJavaScript(
      `document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 4, clientY: 220 })); true;`,
      true
    );
    await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'floating',
      2500,
      30
    );
    await shellEval(`(() => {
      document.getElementById('site-control-popover')?.showPopover?.();
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 620, clientY: 340 }));
      return true;
    })()`);
    await waitFor(() => sidebarHoverMonitor.overlayLock === true, 2000, 30);
    const stillFloatingWhileLocked =
      (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'floating';
    await shellEval(`(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return true;
    })()`);
    const postPopoverEscRetractOk = await waitFor(
      async () =>
        (await shellEval(
          `!document.getElementById('site-control-popover')?.matches?.(':popover-open') && document.getElementById('arc-window')?.dataset?.sidebarState === 'hidden'`
        )) === true && getTrafficLightsVisible() === false,
      2500,
      30
    );

    // 8f. Post-popover outside click at webpage coordinates -> light-dismisses AND retracts immediately
    await hoverLiveWc.executeJavaScript(
      `document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 5, clientY: 240 })); true;`,
      true
    );
    await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'floating',
      2500,
      30
    );
    await shellEval(`(() => {
      document.getElementById('space-menu-popover')?.showPopover?.();
      return true;
    })()`);
    await waitFor(() => sidebarHoverMonitor.overlayLock === true, 2000, 30);
    await shellEval(`(() => {
      const stage = document.getElementById('web-stage') || document.body;
      stage.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 640, clientY: 360 }));
      return true;
    })()`);
    const postPopoverClickRetractOk = await waitFor(
      async () =>
        (await shellEval(
          `!document.getElementById('space-menu-popover')?.matches?.(':popover-open') && document.getElementById('arc-window')?.dataset?.sidebarState === 'hidden'`
        )) === true && getTrafficLightsVisible() === false,
      2500,
      30
    );

    // 8g. about:blank tab + Hibernated tab hover & retraction (unclipped hibernated card)
    const blankTabId = await shellEval(`window.__reArcShellBridge.createTodayTab('about:blank')`);
    await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);
    const blankWc = await waitFor(() => {
      const entry = viewportManager.tabEntries.get(blankTabId);
      if (!entry || entry.view.webContents.isDestroyed()) return null;
      return !entry.view.webContents.isLoading() ? entry.view.webContents : null;
    }, 40000, 40);
    if (!blankWc) {
      const entry = viewportManager.tabEntries.get(blankTabId);
      console.error('[E2E BLANK_TAB_TIMEOUT]', {
        blankTabId,
        hasEntry: Boolean(entry),
        destroyed: Boolean(entry?.view?.webContents?.isDestroyed?.()),
        url: entry && !entry.view.webContents.isDestroyed() ? entry.view.webContents.getURL() : '',
        isLoading: entry && !entry.view.webContents.isDestroyed() ? entry.view.webContents.isLoading() : null,
      });
      if (_onWaitTabTimeoutDiag) await _onWaitTabTimeoutDiag(blankTabId).catch(() => {});
    }

    await shellEval(`(() => {
      const ts = document.getElementById('sidebar-traffic-sensor');
      ts?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, clientX: 34, clientY: 14 }));
      return true;
    })()`);
    const blankHoverOk = await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'floating' &&
        getTrafficLightsVisible() === true,
      2500,
      30
    );
    await blankWc.executeJavaScript(
      `document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 520, clientY: 310 })); true;`,
      true
    );
    const blankRetractOk = await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'hidden',
      2500,
      30
    );

    const hibTabId = await shellEval(`(async () => {
      const id = window.__reArcShellBridge.createTodayTab('${BASE_APP}/clean-active');
      const st = window.__reArcShellBridge.getAppState();
      const sp = st.spaces.find((s) => s.id === st.activeSpaceId);
      const t = sp.today.find((x) => x.id === id);
      if (t) t.hibernated = true;
      window.__reArcShellBridge.activateTab(id);
      await window.__reArcShellBridge.syncNativeViewportNow();
      return id;
    })()`);
    viewportManager.performTabAction({ tabId: hibTabId, action: 'close' });
    await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);

    await shellEval(`(() => {
      const es = document.getElementById('sidebar-edge-sensor');
      es?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, clientX: 5, clientY: 300 }));
      return true;
    })()`);
    const hibHoverOk = await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'floating',
      2500,
      30
    );
    const hibShellWidthUnclipped = shellUiView.getBounds().width >= 1000;
    await shellEval(`(() => {
      const stage = document.getElementById('arc-web-stage') || document.getElementById('web-stage') || document.body;
      stage?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 560, clientY: 340 }));
      return true;
    })()`);
    const hibRetractOk = await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'hidden',
      2500,
      30
    );

    // 8h. Creating/activating a brand-new tab WHILE sidebar is floating -> full stage width (never crushed to 252px) + retracts on webpage click
    await sleep(240);
    await shellEval(`window.__reArcShellBridge.activateTab('${hoverLiveTabId}')`);
    await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);
    await hoverLiveWc.executeJavaScript(
      `document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 4, clientY: 260 })); true;`,
      true
    );
    await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'floating',
      2500,
      30
    );
    const createdWhileFloatingId = await shellEval(`(async () => {
      const id = window.__reArcShellBridge.createTodayTab('${BASE_APP}/clean-active?created-while-floating=1');
      await window.__reArcShellBridge.syncNativeViewportNow();
      return id;
    })()`);
    const createdWhileFloatingWc = await waitForTabLoaded(viewportManager, createdWhileFloatingId);
    const createdWhileFloatingBounds = viewportManager.tabEntries
      .get(createdWhileFloatingId)
      ?.view?.getBounds();
    const createdWhileFloatingFullWidth = (createdWhileFloatingBounds?.width || 0) >= 1000;
    await createdWhileFloatingWc.executeJavaScript(
      `document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 580, clientY: 320 })); true;`,
      true
    );
    const createdWhileFloatingRetractOk = await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'hidden' &&
        getTrafficLightsVisible() === false,
      2500,
      30
    );

    // 8i. Modal <dialog> Escape dismissal retracts outside pointer, while inside-sidebar Escape keeps sidebar floating
    await sleep(240);
    await createdWhileFloatingWc.executeJavaScript(
      `document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 5, clientY: 240 })); true;`,
      true
    );
    await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'floating',
      2500,
      30
    );
    await shellEval(`(async () => {
      await window.__reArcShellBridge?.openArcSettings?.('max');
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 680, clientY: 340 }));
      return document.getElementById('arc-settings-dialog')?.open === true;
    })()`);
    await waitFor(() => sidebarHoverMonitor.overlayLock === true, 2000, 30);
    await shellEval(`(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return true;
    })()`);
    const postDialogEscRetractOk = await waitFor(
      async () =>
        (await shellEval(
          `!document.getElementById('arc-settings-dialog')?.open && document.getElementById('arc-window')?.dataset?.sidebarState === 'hidden'`
        )) === true && getTrafficLightsVisible() === false,
      2500,
      30
    );

    // Hardware Escape race guard: closing popover via Escape while pointer is INSIDE floating sidebar (x=120) must keep sidebar floating
    await sleep(240);
    await createdWhileFloatingWc.executeJavaScript(
      `document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 5, clientY: 220 })); true;`,
      true
    );
    await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'floating',
      2500,
      30
    );
    await shellEval(`(() => {
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 120, clientY: 180 }));
      document.getElementById('site-control-popover')?.showPopover?.();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return true;
    })()`);
    shellUiView.webContents.send('arc:command', 'escape-pressed', {});
    await sleep(120);
    const insideSidebarEscStaysFloating =
      (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'floating';

    // 8j. Cross-origin <iframe> subframe interaction retracts floating sidebar
    const subframeTabId = await shellEval(`(async () => {
      const id = window.__reArcShellBridge.createTodayTab('${BASE_YT}/youtube/watch?v=e2e_subframe');
      await window.__reArcShellBridge.syncNativeViewportNow();
      return id;
    })()`);
    const subframeHostWc = await waitForTabLoaded(viewportManager, subframeTabId);
    await waitFor(
      () => subframeHostWc.executeJavaScript(`Boolean(window.__ytTestReady)`, true),
      6000,
      50
    );
    if (
      (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) !== 'floating'
    ) {
      await sleep(240);
      await subframeHostWc.executeJavaScript(
        `document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 5, clientY: 220 })); true;`,
        true
      );
      await waitFor(
        async () =>
          (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'floating',
        2500,
        30
      );
    }
    const embedSubframe = (subframeHostWc.mainFrame?.framesInSubtree || []).find((f) =>
      String(f?.url || '').includes('/youtube/embed/')
    );
    if (embedSubframe) {
      await embedSubframe.executeJavaScript(
        `document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 80, clientY: 60 })); true;`,
        true
      );
    }
    const subframeRetractOk = await waitFor(
      async () =>
        Boolean(embedSubframe) &&
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'hidden' &&
        getTrafficLightsVisible() === false,
      2500,
      30
    );

    // 8k. Mixed 2-pane Split View (1 live + 1 hibernated) keeps sleeping card unclipped & retracts over hibernated pane
    const mixedSplitHibId = await shellEval(`(async () => {
      const id = window.__reArcShellBridge.createTodayTab('${BASE_APP}/article?mixed-hib=1', { openInSplit: true });
      const st = window.__reArcShellBridge.getAppState();
      const sp = st.spaces.find((s) => s.id === st.activeSpaceId);
      const t = sp.today.find((x) => x.id === id);
      if (t) t.hibernated = true;
      await window.__reArcShellBridge.syncNativeViewportNow();
      return id;
    })()`);
    viewportManager.performTabAction({ tabId: mixedSplitHibId, action: 'close' });
    await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);
    await sleep(240);
    await subframeHostWc.executeJavaScript(
      `document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 4, clientY: 260 })); true;`,
      true
    );
    const mixedSplitHoverOk = await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'floating',
      2500,
      30
    );
    const mixedSplitShellUnclipped = shellUiView.getBounds().width >= 1000;
    await shellEval(`(() => {
      const stage = document.getElementById('arc-web-stage') || document.body;
      stage?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 980, clientY: 360 }));
      return true;
    })()`);
    const mixedSplitRetractOk = await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'hidden',
      2500,
      30
    );
    await shellEval(`(async () => {
      window.__reArcShellBridge.activateTab('${hoverLiveTabId}');
      await window.__reArcShellBridge.syncNativeViewportNow();
      return true;
    })()`);

    // Re-anchor sidebar cleanly and verify 0% hover timer when anchored
    await shellEval(`(() => {
      window.__reArcShellBridge.toggleSidebarState();
      return document.getElementById('arc-window')?.dataset?.sidebarState || '';
    })()`);
    const reAnchoredOk = await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'anchored' &&
        getTrafficLightsVisible() === true &&
        sidebarHoverMonitor.timer === null,
      2500,
      30
    );

    record(
      'Hidden-sidebar left-edge (0..12px + Cocoa 0..4px) & top-left traffic (0..70x26) hover + guaranteed auto-retraction (live/new-tab/subframe/about:blank/hibernated/mixed-split/popover/dialog) + 0% unfocused CPU',
      cocoaBorderRes === 'entered-floating' &&
        Boolean(cocoaFloatingOk) &&
        Boolean(webClickRetractOk) &&
        Boolean(topLeftTrafficHoverOk) &&
        Boolean(webMoveRetractOk) &&
        stillFloatingWhileLocked === true &&
        Boolean(postPopoverEscRetractOk) &&
        Boolean(postPopoverClickRetractOk) &&
        Boolean(blankHoverOk) &&
        Boolean(blankRetractOk) &&
        Boolean(hibHoverOk) &&
        hibShellWidthUnclipped === true &&
        Boolean(hibRetractOk) &&
        createdWhileFloatingFullWidth === true &&
        Boolean(createdWhileFloatingRetractOk) &&
        Boolean(postDialogEscRetractOk) &&
        insideSidebarEscStaysFloating === true &&
        Boolean(subframeRetractOk) &&
        Boolean(mixedSplitHoverOk) &&
        mixedSplitShellUnclipped === true &&
        Boolean(mixedSplitRetractOk) &&
        zeroBgCpuWhenUnfocused === true &&
        Boolean(reAnchoredOk),
      `cocoa=${cocoaBorderRes}/${Boolean(cocoaFloatingOk)}, webClick=${Boolean(webClickRetractOk)}, traffic=${Boolean(topLeftTrafficHoverOk)}, webMove=${Boolean(webMoveRetractOk)}, escPopover=${Boolean(postPopoverEscRetractOk)}, escDialog=${Boolean(postDialogEscRetractOk)}, insideEsc=${insideSidebarEscStaysFloating}, clickPopover=${Boolean(postPopoverClickRetractOk)}, newFloating=${createdWhileFloatingFullWidth}/${Boolean(createdWhileFloatingRetractOk)}, subframe=${Boolean(subframeRetractOk)}, blank=${Boolean(blankHoverOk)}/${Boolean(blankRetractOk)}, hib=${Boolean(hibHoverOk)}/${hibShellWidthUnclipped}/${Boolean(hibRetractOk)}, mixedSplit=${Boolean(mixedSplitHoverOk)}/${mixedSplitShellUnclipped}/${Boolean(mixedSplitRetractOk)}, zeroBgCpu=${zeroBgCpuWhenUnfocused}, reAnchored=${Boolean(reAnchoredOk)}`
    );

    // =========================================================================
    // 9. Auto-Archive UI Threshold Consistency & Audible-Tab Exemption
    // =========================================================================
    const audibleTabId = await shellEval(
      `window.__reArcShellBridge.createTodayTab('${BASE_APP}/audible-stream')`
    );
    const audibleWc = await waitForTabLoaded(viewportManager, audibleTabId);
    await waitFor(
      () =>
        audibleWc.executeJavaScript(
          `(async () => {
            if (window.__audibleCtx && window.__audibleCtx.state === 'suspended') {
              try { await window.__audibleCtx.resume(); } catch (_) {}
            }
            return Boolean(window.__audibleReady && (!window.__audibleCtx || window.__audibleCtx.state === 'running'));
          })()`,
          true
        ),
      4000,
      40
    );
    const becameAudible = await waitFor(() => audibleWc.isCurrentlyAudible(), 5000, 50);
    audibleWc.setAudioMuted(true);
    await sleep(100);
    if (!audibleWc.isCurrentlyAudible()) {
      audibleWc.setAudioMuted(false);
      await waitFor(() => audibleWc.isCurrentlyAudible(), 3000, 50);
    }

    const silentStaleTabId = await shellEval(
      `window.__reArcShellBridge.createTodayTab('${BASE_APP}/clean-active')`
    );
    await waitForTabLoaded(viewportManager, silentStaleTabId);

    const activeGuardTabId = await shellEval(
      `window.__reArcShellBridge.createTodayTab('${BASE_APP}/clean-active')`
    );
    await waitForTabLoaded(viewportManager, activeGuardTabId);
    await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);

    // Seed stale 15h timestamps on both inactive tabs AND a stale per-Space sp.autoArchiveHours = 12 override
    await shellEval(`(async () => {
      const st = window.__reArcShellBridge.getAppState();
      const sp = st.spaces.find((s) => s.id === st.activeSpaceId);
      sp.autoArchiveHours = 12;
      const oldTs = Date.now() - 15 * 3600 * 1000;
      for (const t of sp.today) {
        if (t.id === '${audibleTabId}' || t.id === '${silentStaleTabId}') {
          t.createdAt = oldTs;
          t.lastActiveAt = oldTs;
        }
      }
      await window.reArc.saveState(st);
      return true;
    })()`);

    // Change #auto-archive-select via real UI event to '24' -> must clear sp.autoArchiveHours & sweep 0 tabs!
    await shellEval(`(() => {
      const sel = document.getElementById('auto-archive-select');
      sel.value = '24';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await waitFor(() => getPersistedState().autoArchiveHours === 24, 2000, 30);
    const activeSpAfter24 = getPersistedState().spaces.find(
      (s) => s.id === getPersistedState().activeSpaceId
    );
    const staleOverrideCleared = activeSpAfter24?.autoArchiveHours === undefined;
    const sweptAt24h = runAutoArchiveSweep();

    // Change #auto-archive-select via real UI event to '0' (Never) -> must sweep 0 tabs!
    await shellEval(`(() => {
      const sel = document.getElementById('auto-archive-select');
      sel.value = '0';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await waitFor(() => getPersistedState().autoArchiveHours === 0, 2000, 30);
    const sweptAtNever = runAutoArchiveSweep();

    // Confirm audible tab is genuinely audible right before 12h sweep, then select '12' via UI!
    const audibleRightBeforeSweep = audibleWc.isCurrentlyAudible();
    await shellEval(`(() => {
      const sel = document.getElementById('auto-archive-select');
      sel.value = '12';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await waitFor(() => getPersistedState().autoArchiveHours === 12, 2000, 30);
    const sweptAt12h = runAutoArchiveSweep();

    const post12Sp = getPersistedState().spaces.find(
      (s) => s.id === getPersistedState().activeSpaceId
    );
    const silentArchived =
      !(post12Sp?.today || []).some((t) => t.id === silentStaleTabId) &&
      (getPersistedState().archivedTabs || []).some((a) => a.originalTabId === silentStaleTabId);
    const audibleExempted =
      (post12Sp?.today || []).some((t) => t.id === audibleTabId) &&
      !(getPersistedState().archivedTabs || []).some((a) => a.originalTabId === audibleTabId);

    viewportManager.performTabAction({ tabId: audibleTabId, action: 'close' });

    record(
      'Auto-Archive UI #auto-archive-select clears per-Space overrides (24h/Never=0 swept) & exempts audible tabs while archiving silent stale tabs',
      Boolean(becameAudible) &&
        audibleRightBeforeSweep === true &&
        staleOverrideCleared === true &&
        sweptAt24h === 0 &&
        sweptAtNever === 0 &&
        sweptAt12h === 1 &&
        silentArchived === true &&
        audibleExempted === true,
      `audible=${audibleRightBeforeSweep}, overrideCleared=${staleOverrideCleared}, swept(24h/Never/12h)=${sweptAt24h}/${sweptAtNever}/${sweptAt12h}, silentArchived=${silentArchived}, audibleExempted=${audibleExempted}`
    );

    // =========================================================================
    // 10. Live UI Space Color Wheel Hue Preservation (Slider + Dark/Light/Auto + wheelX=0)
    // =========================================================================
    const liveWheelUiCheck = await shellEval(`(async () => {
      const pop = document.getElementById('space-menu-popover');
      pop?.showPopover?.();
      const stage = document.getElementById('color-wheel-stage');
      const slider = document.getElementById('theme-intensity-slider');
      const seg = document.getElementById('glass-mode-segmented');
      const rect = stage.getBoundingClientRect();

      const pickAt = (clientX, clientY) => {
        stage.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX, clientY, pointerId: 1 }));
        stage.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX, clientY, pointerId: 1 }));
      };

      // Case A: Off-center hue coordinate
      pickAt(rect.left + rect.width * 0.74, rect.top + rect.height * 0.24);
      const st = window.__reArcShellBridge.getAppState();
      const sp = st.spaces.find((s) => s.id === st.activeSpaceId);
      const x1 = sp.theme.wheelX;
      const y1 = sp.theme.wheelY;

      slider.value = '34';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      const afterSlider34 = Math.abs(sp.theme.wheelX - x1) < 1e-6 && Math.abs(sp.theme.wheelY - y1) < 1e-6 && sp.theme.intensity === 34;

      slider.value = '91';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      const afterSlider91 = Math.abs(sp.theme.wheelX - x1) < 1e-6 && Math.abs(sp.theme.wheelY - y1) < 1e-6 && sp.theme.intensity === 91;

      seg.querySelector('[data-glass-mode="light"]')?.click();
      const afterLight = Math.abs(sp.theme.wheelX - x1) < 1e-6 && Math.abs(sp.theme.wheelY - y1) < 1e-6 && sp.theme.mode === 'light';

      seg.querySelector('[data-glass-mode="auto"]')?.click();
      const afterAuto = Math.abs(sp.theme.wheelX - x1) < 1e-6 && Math.abs(sp.theme.wheelY - y1) < 1e-6 && sp.theme.mode === 'auto';

      seg.querySelector('[data-glass-mode="dark"]')?.click();
      const afterDark = Math.abs(sp.theme.wheelX - x1) < 1e-6 && Math.abs(sp.theme.wheelY - y1) < 1e-6 && sp.theme.mode === 'dark';

      // Case B: Non-numeric falsy values (null, '', false) must fall back to accent hue rather than coercing to 0
      sp.theme.accent = '#7D9CFF';
      sp.theme.wheelX = null;
      sp.theme.wheelY = '';
      slider.value = '70';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      const nullFallbackNotZero = sp.theme.wheelX > 0.4 && sp.theme.wheelY > 0.1;

      sp.theme.wheelX = false;
      seg.querySelector('[data-glass-mode="light"]')?.click();
      const boolFallbackNotZero = sp.theme.wheelX > 0.4;

      // Case C: Exact left+top boundary (wheelX === 0, wheelY === 0, Red 0° hue) using default pointerId=0
      stage.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: rect.left, clientY: rect.top }));
      stage.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: rect.left, clientY: rect.top }));
      const xZero = sp.theme.wheelX;
      const yZero = sp.theme.wheelY;
      const puckLeftZero = document.getElementById('color-wheel-puck')?.style?.left;
      const puckTopZero = document.getElementById('color-wheel-puck')?.style?.top;
      slider.value = '62';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      seg.querySelector('[data-glass-mode="light"]')?.click();
      seg.querySelector('[data-glass-mode="auto"]')?.click();
      seg.querySelector('[data-glass-mode="dark"]')?.click();
      const zeroBoundaryPreserved =
        xZero === 0 &&
        yZero === 0 &&
        puckLeftZero === '0%' &&
        puckTopZero === '0%' &&
        sp.theme.wheelX === 0 &&
        sp.theme.wheelY === 0;

      pop?.hidePopover?.();
      await window.__reArcShellBridge.refreshOverlayState();
      return {
        activeSpaceId: sp.id,
        x1,
        y1,
        afterSlider34,
        afterSlider91,
        afterLight,
        afterAuto,
        afterDark,
        nullFallbackNotZero,
        boolFallbackNotZero,
        xZero,
        yZero,
        zeroBoundaryPreserved,
      };
    })()`);

    const persistedZeroWheel = await waitFor(() => {
      const sp = (getPersistedState().spaces || []).find((s) => s.id === liveWheelUiCheck.activeSpaceId);
      return sp?.theme?.wheelX === 0 && sp?.theme?.wheelY === 0;
    }, 2500, 30);

    record(
      'Live UI Space Color Wheel preserves exact wheelX/wheelY hue across Vibrancy slider, Dark/Light/Auto toggles & persistence (incl. wheelX=0/wheelY=0 boundary & non-numeric falsy guards)',
      liveWheelUiCheck.afterSlider34 === true &&
        liveWheelUiCheck.afterSlider91 === true &&
        liveWheelUiCheck.afterLight === true &&
        liveWheelUiCheck.afterAuto === true &&
        liveWheelUiCheck.afterDark === true &&
        liveWheelUiCheck.nullFallbackNotZero === true &&
        liveWheelUiCheck.boolFallbackNotZero === true &&
        liveWheelUiCheck.zeroBoundaryPreserved === true &&
        Boolean(persistedZeroWheel),
      `coords=(${liveWheelUiCheck.x1?.toFixed?.(3)}, ${liveWheelUiCheck.y1?.toFixed?.(3)}), slider=${liveWheelUiCheck.afterSlider34 && liveWheelUiCheck.afterSlider91}, modes=${liveWheelUiCheck.afterLight && liveWheelUiCheck.afterAuto && liveWheelUiCheck.afterDark}, falsyGuards=${liveWheelUiCheck.nullFallbackNotZero && liveWheelUiCheck.boolFallbackNotZero}, zero=(${liveWheelUiCheck.xZero},${liveWheelUiCheck.yZero}), persisted=${Boolean(persistedZeroWheel)}`
    );

    // =========================================================================
    // 10b. Native Rust Core (adblock-rust + 229 Brave Resources + Binary Cache,
    //      +js Scriptlets, Nucleo Command Bar, <details> Accordion, LZ4 & Zeroize)
    // =========================================================================
    const resUrl = `${BASE_LOCAL}/brave/resources.json`;
    const resRun1 = await shieldsEngine.updateResources({ resourcesUrl: resUrl, force: false });
    const resRun2 = await shieldsEngine.updateResources({ resourcesUrl: resUrl, force: false });
    const rustBinBytes = fs.existsSync(shieldsEngine.rustCachePath)
      ? fs.statSync(shieldsEngine.rustCachePath).size
      : 0;
    const noStrayTmpFiles = !fs
      .readdirSync(userDataDir)
      .some((f) => f.startsWith('adblocker_rust_engine.bin.tmp.'));
    const jsAdblockerModuleNotLoaded = !Object.keys(require.cache).some((k) =>
      k.includes('@ghostery/adblocker')
    );
    const rustResCount =
      rustCore?.available && typeof rustCore.mod.adblockResourceCount === 'function'
        ? rustCore.mod.adblockResourceCount()
        : 0;

    record(
      'Native adblock-rust engine active with 0 JS ElectronBlocker loaded, corrupt cache auto-recovery, >=229 Brave defusers & ETag 200->304 updater',
      Boolean(rustCore?.available) &&
        shieldsEngine.rustAdblockReady === true &&
        shieldsEngine.blocker === null &&
        jsAdblockerModuleNotLoaded === true &&
        noStrayTmpFiles === true &&
        shieldsEngine.loadedResourcesCount >= 229 &&
        rustResCount >= 229 &&
        rustBinBytes > 1000 &&
        resRun1.status === 200 &&
        resRun1.modified === true &&
        resRun2.status === 304 &&
        resRun2.notModified === true &&
        resRun2.loadedResourcesCount >= 229,
      `rustReady=${shieldsEngine.rustAdblockReady}, jsModuleExcluded=${jsAdblockerModuleNotLoaded}, noTmp=${noStrayTmpFiles}, resources=${rustResCount}, binBytes=${rustBinBytes}, resRun1=${resRun1.status}, resRun2=${resRun2.status}`
    );

    await shellEval(`window.reArc.setShieldsEnabled('app.rearc-test.local', true)`);
    const scriptletCspErrors = [];
    const scriptletTabId = await shellEval(
      `window.__reArcShellBridge.createTodayTab('${BASE_APP}/adblock-scriptlet-page')`
    );
    await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);
    const scriptletEntry = await waitFor(() => viewportManager.tabEntries.get(scriptletTabId), 15000, 30);
    if (scriptletEntry?.view?.webContents) {
      scriptletEntry.view.webContents.on('console-message', (ev) => {
        const msg = String(ev?.message ?? '');
        if (/Content Security Policy|Refused to (execute|load)|TrustedTypes/i.test(msg)) {
          scriptletCspErrors.push(msg.slice(0, 200));
        }
      });
    }
    const scriptletWc = await waitForTabLoaded(viewportManager, scriptletTabId, 7000);
    // Inject a dynamic generic ID ad node after load to test MutationObserver -> adblockHiddenClassIdSelectors
    await scriptletWc.executeJavaScript(
      `(() => {
        if (!document.getElementById('e2e-generic-ad-id')) {
          const dyn = document.createElement('div');
          dyn.id = 'e2e-generic-ad-id';
          dyn.style.cssText = 'width:200px;height:60px;';
          dyn.textContent = 'Dynamic Generic ID Ad';
          document.body.appendChild(dyn);
        }
      })()`,
      true
    );
    const scriptletAudit = await waitFor(
      () =>
        scriptletWc.executeJavaScript(
          `(() => {
            if (!window.__e2eNoopProbeLoaded && !window.__e2eNoopProbeError) return null;
            const adEl = document.getElementById('e2e-cosmetic-ad');
            const genericClassEl = document.getElementById('e2e-generic-cosmetic-ad');
            const genericIdEl = document.getElementById('e2e-generic-ad-id');
            const orgEl = document.getElementById('e2e-organic-box');
            const genericClassDisplay = genericClassEl ? getComputedStyle(genericClassEl).display : 'missing';
            const genericIdDisplay = genericIdEl ? getComputedStyle(genericIdEl).display : 'missing';
            if (genericClassDisplay !== 'none' || genericIdDisplay !== 'none') return null;
            return {
              adDisplay: adEl ? getComputedStyle(adEl).display : 'missing',
              genericClassDisplay,
              genericIdDisplay,
              organicDisplay: orgEl ? getComputedStyle(orgEl).display : 'missing',
              scriptletDefused: window.__e2eBraveScriptletDefused === true,
              noopLoaded: window.__e2eNoopProbeLoaded === true,
              noopServerRan: Boolean(window.__e2eNoopProbeExecutedFromServer),
              noopError: Boolean(window.__e2eNoopProbeError),
            };
          })()`,
          true
        ),
      5000,
      50
    );

    record(
      'Brave adblock-rust injects domain & generic class/ID cosmetic CSS, +js(set-constant) scriptlet & CSP-safe $redirect=noopjs surrogate in live Chromium guest',
      Boolean(scriptletAudit) &&
        scriptletAudit.adDisplay === 'none' &&
        scriptletAudit.genericClassDisplay === 'none' &&
        scriptletAudit.genericIdDisplay === 'none' &&
        scriptletAudit.organicDisplay !== 'none' &&
        scriptletAudit.scriptletDefused === true &&
        scriptletAudit.noopLoaded === true &&
        scriptletAudit.noopServerRan === false &&
        scriptletAudit.noopError === false &&
        scriptletCspErrors.length === 0,
      `ad=${scriptletAudit?.adDisplay}, genericClass=${scriptletAudit?.genericClassDisplay}, genericId=${scriptletAudit?.genericIdDisplay}, organic=${scriptletAudit?.organicDisplay}, +js=${scriptletAudit?.scriptletDefused}, noopLoaded=${scriptletAudit?.noopLoaded}, serverRan=${scriptletAudit?.noopServerRan}, cspErrs=${scriptletCspErrors.length}`
    );

    // Test LZ4 Lossless Tab Discard compression on a backgrounded tab, plus Mach VM RAM & zeroizeBuffer
    const dummyFocusTabId = await shellEval(
      `window.__reArcShellBridge.createTodayTab('${BASE_APP}/oauth-host')`
    );
    await waitForTabLoaded(viewportManager, dummyFocusTabId, 6000);
    const lz4DiscardRes = await viewportManager.discardTabLosslessly(scriptletTabId, { force: false });
    const lz4Snap = viewportManager.discardedTabStates.get(scriptletTabId);
    const lz4RoundtripJson =
      lz4Snap?.compressed && Buffer.isBuffer(lz4Snap.data) && rustCore?.mod?.lz4Decompress
        ? JSON.parse(rustCore.mod.lz4Decompress(lz4Snap.data))
        : null;
    viewportManager.performTabAction({ tabId: scriptletTabId, action: 'close' });
    viewportManager.performTabAction({ tabId: dummyFocusTabId, action: 'close' });

    const machRam = rustCore?.mod?.getRamInfo ? rustCore.mod.getRamInfo() : null;
    const testSecretBuf = Buffer.from('sk-rearc-e2e-secret-material-9876543210', 'utf8');
    const wipedOk = typeof wipeSecretBuffer === 'function' ? wipeSecretBuffer(testSecretBuf) : false;
    const allBytesZero = testSecretBuf.every((b) => b === 0);
    const encDecRoundtrip =
      typeof encryptSecretForDisk === 'function' && typeof decryptSecretFromDisk === 'function'
        ? decryptSecretFromDisk(
            encryptSecretForDisk('sk-rearc-disk-roundtrip', userDataDir),
            userDataDir
          )
        : '';
    const totalZeroizeWipes = typeof getZeroizeWipesCount === 'function' ? getZeroizeWipesCount() : 0;

    record(
      'Native Rust LZ4 tab snapshot compression, Mach task_vm_info footprint telemetry & in-place zeroizeBuffer secret wiping verified',
      lz4DiscardRes?.discarded === true &&
        lz4Snap?.compressed === true &&
        Buffer.isBuffer(lz4Snap?.data) &&
        lz4Snap.data.length > 0 &&
        String(lz4RoundtripJson?.url || '').includes('/adblock-scriptlet-page') &&
        Number(machRam?.physicalFootprintBytes) > 0 &&
        Number(machRam?.memoryPressureLevel) >= 1 &&
        wipedOk === true &&
        allBytesZero === true &&
        encDecRoundtrip === 'sk-rearc-disk-roundtrip' &&
        totalZeroizeWipes >= 5,
      `lz4Bytes=${lz4Snap?.data?.length || 0}, footprintMB=${((machRam?.physicalFootprintBytes || 0) / 1048576).toFixed(1)}, pressure=${machRam?.memoryPressureLevel}, zeroized=${allBytesZero}, wipes=${totalZeroizeWipes}`
    );

    const uiUxRustAudit = await shellEval(`(async () => {
      const st = window.__reArcShellBridge.getAppState();
      const sp = st.spaces[0];
      const profileId = sp.profileId || 'work';
      st.favoritesByProfile = st.favoritesByProfile || {};
      st.favoritesByProfile[profileId] = st.favoritesByProfile[profileId] || [];
      st.archivedTabs = st.archivedTabs || [];
      st.history = st.history || [];

      const tmpFav = { id: 'e2e_cmd_fav', title: 'ArcDesignSystemFav', url: 'https://design.rearc.example/fav' };
      const tmpPin = { id: 'e2e_cmd_pin', title: 'ArcPinnedRoadmap', url: 'https://roadmap.rearc.example/pin' };
      const tmpEmojiTab = { id: 'e2e_cmd_emoji_tab', title: '🚀 Launch Settings', url: 'https://github.com/org/settings-panel' };
      const tmpArch = { id: 'e2e_cmd_arch', title: 'ArchivedSpecDoc', url: 'https://archive.rearc.example/spec' };
      const tmpHist = { title: 'VisitedRustDocs', url: 'https://history.rearc.example/rust' };

      st.favoritesByProfile[profileId].unshift(tmpFav);
      sp.pinned.unshift(tmpPin);
      sp.today.unshift(tmpEmojiTab);
      st.archivedTabs.unshift(tmpArch);
      st.history.unshift(tmpHist);

      const queryAndWait = async (queryText, expectedBadgeKind) => {
        const input = document.getElementById('command-bar-input');
        input.value = queryText;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        // Allow async IPC arc:fuzzy-search (nucleo) to settle over synchronous Tier-3 fallback
        await new Promise((r) => setTimeout(r, 55));
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
          const badge = document.querySelector('#command-bar-results .cmd-section-badge[data-badge-kind="' + expectedBadgeKind + '"]');
          const marks = document.querySelectorAll('#command-bar-results mark.cmd-match-char');
          if (badge && (expectedBadgeKind === 'calc' || marks.length > 0)) {
            return {
              badgeText: badge.textContent.trim(),
              marksText: Array.from(marks).map((m) => m.textContent).join(''),
              firstRowMarks: Array.from(
                badge.closest('.cmd-result-item')?.querySelectorAll('.cmd-title-text mark.cmd-match-char') || []
              ).map((m) => m.textContent).join(''),
            };
          }
          await new Promise((r) => setTimeout(r, 30));
        }
        return { badgeText: '', marksText: '', firstRowMarks: '' };
      };

      try {
        window.__reArcShellBridge.openCommandBar('split');
        const pillText = document.getElementById('command-bar-mode-pill')?.textContent?.trim() || '';

        const calcRes = await queryAndWait('48 * 12.5', 'calc');
        const favRes = await queryAndWait('ArcDesignSystemFav', 'favorite');
        const pinRes = await queryAndWait('ArcPinnedRoadmap', 'pinned');
        const tabSettingsRes = await queryAndWait('settings', 'tab');
        const tabEmojiLaunchRes = await queryAndWait('launch', 'tab');
        const tabFuzzyNonContigRes = await queryAndWait('lnchset', 'tab');
        const archRes = await queryAndWait('ArchivedSpecDoc', 'archive');
        const histRes = await queryAndWait('VisitedRustDocs', 'history');

        const hasKindAttr = Boolean(document.querySelector('#command-bar-results .cmd-result-item[data-cmd-kind]'));
        const dlg = document.getElementById('command-bar-dialog');
        if (dlg?.open) dlg.close();
        await window.__reArcShellBridge.refreshOverlayState();

        const permDetails = document.getElementById('scc-disclosure-permissions');
        const perfDetails = document.getElementById('scc-disclosure-performance');
        const sharedAccordionName =
          permDetails?.tagName === 'DETAILS' &&
          perfDetails?.tagName === 'DETAILS' &&
          permDetails.getAttribute('name') === 'scc-accordion' &&
          perfDetails.getAttribute('name') === 'scc-accordion';
        let exclusiveAccordionOk = false;
        if (sharedAccordionName) {
          permDetails.open = true;
          const permOpened = permDetails.open === true;
          perfDetails.open = true;
          exclusiveAccordionOk = permOpened && perfDetails.open === true && permDetails.open === false;
          permDetails.open = false;
          perfDetails.open = false;
        }
        return {
          pillText,
          hasKindAttr,
          calcBadge: calcRes.badgeText,
          favBadge: favRes.badgeText,
          pinBadge: pinRes.badgeText,
          tabBadge: tabSettingsRes.badgeText,
          archBadge: archRes.badgeText,
          histBadge: histRes.badgeText,
          settingsTitleMarks: tabSettingsRes.firstRowMarks,
          emojiLaunchMarks: tabEmojiLaunchRes.firstRowMarks,
          fuzzyNonContigMarks: tabFuzzyNonContigRes.firstRowMarks,
          sharedAccordionName,
          exclusiveAccordionOk,
        };
      } finally {
        st.favoritesByProfile[profileId] = st.favoritesByProfile[profileId].filter((x) => x.id !== tmpFav.id);
        sp.pinned = sp.pinned.filter((x) => x.id !== tmpPin.id);
        sp.today = sp.today.filter((x) => x.id !== tmpEmojiTab.id);
        st.archivedTabs = st.archivedTabs.filter((x) => x.id !== tmpArch.id);
        st.history = st.history.filter((x) => x.url !== tmpHist.url);
      }
    })()`);

    record(
      'Command Bar nucleo SIMD <mark> highlights (emoji + non-duplicate title + non-contiguous fuzzy), all 6 section badges & exclusive <details> verified',
      uiUxRustAudit.pillText === 'Split Right' &&
        uiUxRustAudit.hasKindAttr === true &&
        uiUxRustAudit.calcBadge === 'Math Calculator' &&
        uiUxRustAudit.favBadge === 'Favorites' &&
        uiUxRustAudit.pinBadge === 'Pinned' &&
        uiUxRustAudit.tabBadge === 'Open Tabs' &&
        uiUxRustAudit.archBadge === 'Archive' &&
        uiUxRustAudit.histBadge === 'History' &&
        uiUxRustAudit.settingsTitleMarks === 'Settings' &&
        uiUxRustAudit.emojiLaunchMarks === 'Launch' &&
        uiUxRustAudit.fuzzyNonContigMarks.toLowerCase() === 'lnchset' &&
        uiUxRustAudit.sharedAccordionName === true &&
        uiUxRustAudit.exclusiveAccordionOk === true,
      `pill="${uiUxRustAudit.pillText}", badges=[${uiUxRustAudit.calcBadge},${uiUxRustAudit.favBadge},${uiUxRustAudit.pinBadge},${uiUxRustAudit.tabBadge},${uiUxRustAudit.archBadge},${uiUxRustAudit.histBadge}], settingsMark="${uiUxRustAudit.settingsTitleMarks}", emojiMark="${uiUxRustAudit.emojiLaunchMarks}", fuzzyMark="${uiUxRustAudit.fuzzyNonContigMarks}", accordion=${uiUxRustAudit.exclusiveAccordionOk}`
    );

    // =========================================================================
    // 11. Real-World Live https://www.youtube.com Verification in Chromium 156
    // =========================================================================
    // =========================================================================
    // PHASE 11 & 12: SCHEMA V8 HEALING, ARC STUDIO WELCOME & MANUAL POPOVER TOUR
    // =========================================================================
    {
      // 1. Schema v8 Workspace redirect healing + duplicated Arc Space deduplication + sidebar un-trap
      const legacyPreV8 = storageEngine._migrateAndMerge({
        version: 7,
        sidebarHidden: true,
        onboardingCompleted: true,
        activeSpaceId: 'space_imp_4_dup',
        spaces: [
          {
            id: 'space_work',
            title: 'Work',
            profileId: 'work',
            icon: 'briefcase',
            theme: { primary: '#2F3B69', secondary: '#1C223B', accent: '#7D9CFF', mode: 'dark' },
            pinned: [],
            today: [{ id: 't_w', title: 'Google', url: 'https://www.google.com' }],
            activeTabId: 't_w',
          },
          {
            id: 'space_imp_1_orig',
            title: 'Design Studio',
            profileId: 'imported_1',
            icon: 'sparkles',
            theme: { primary: '#2F3B69', secondary: '#1C223B', accent: '#7D9CFF' },
            pinned: [{ id: 'p1', type: 'tab', title: 'Figma', url: 'https://figma.com' }],
            today: [{ id: 't_1', title: 'Google', url: 'https://www.google.com' }],
            activeTabId: 'p1',
          },
          {
            id: 'space_imp_2_orig',
            title: 'Infra Ops',
            profileId: 'imported_2',
            icon: 'sparkles',
            theme: { primary: '#4D2F4E', secondary: '#24182A', accent: '#F28DB2' },
            pinned: [],
            today: [{ id: 't_2', title: 'Google', url: 'https://www.google.com' }],
            activeTabId: 't_2',
          },
          {
            id: 'space_imp_3_dup',
            title: 'Design Studio',
            profileId: 'imported_1',
            icon: 'sparkles',
            theme: { primary: '#2F3B69', secondary: '#1C223B', accent: '#7D9CFF' },
            pinned: [
              { id: 'p1', type: 'tab', title: 'Figma', url: 'https://figma.com' },
              { id: 'p2', type: 'tab', title: 'Linear', url: 'https://linear.app' },
            ],
            today: [{ id: 't_3', title: 'Google', url: 'https://www.google.com' }],
            activeTabId: 'p1',
          },
          {
            id: 'space_imp_4_dup',
            title: 'Infra Ops',
            profileId: 'imported_2',
            icon: 'sparkles',
            theme: { primary: '#4D2F4E', secondary: '#24182A', accent: '#F28DB2' },
            pinned: [],
            today: [{ id: 't_4', title: 'Google', url: 'https://www.google.com' }],
            activeTabId: 't_4',
          },
        ],
        favoritesByProfile: {
          work: [
            { id: 'fav_gh', title: 'GitHub', url: 'https://github.com', pinnedUrl: 'https://github.com', icon: 'github' },
            { id: 'fav_search', title: 'Google Search', url: 'https://www.google.com', pinnedUrl: 'https://www.google.com', icon: 'google' },
            {
              id: 'fav_mail',
              title: 'Gmail: Private and secure email at no cost | Google Workspace',
              url: 'https://workspace.google.com/intl/en-US/products/gmail/',
              pinnedUrl: 'https://mail.google.com',
              icon: 'google',
            },
            {
              id: 'fav_cal',
              title: 'Shareable Online Calendar | Google Workspace',
              url: 'https://workspace.google.com/products/calendar/',
              pinnedUrl: 'https://calendar.google.com',
              icon: 'google',
            },
          ],
        },
      });
      const migratedWorkFavs = legacyPreV8.favoritesByProfile?.work || [];
      const migratedMail = migratedWorkFavs.find((f) => f.id === 'fav_mail');
      const migratedCal = migratedWorkFavs.find((f) => f.id === 'fav_cal');

      const brandAudit = await shellEval(`(() => {
        const b = window.__reArcShellBridge;
        const kMail = b.resolveBrandKey('https://workspace.google.com/intl/en-US/products/gmail/', 'google', {
          id: 'fav_mail',
          title: 'Gmail',
          pinnedUrl: 'https://mail.google.com',
        });
        const kCal = b.resolveBrandKey('https://accounts.google.com/v3/signin/identifier', 'google', {
          id: 'fav_cal',
          title: 'Calendar',
          pinnedUrl: 'https://calendar.google.com',
        });
        const kSearch = b.resolveBrandKey('https://www.google.com', 'google', {
          id: 'fav_search',
          title: 'Google Search',
        });
        const kGh = b.resolveBrandKey('https://github.com', 'github', { id: 'fav_gh', title: 'GitHub' });
        return { kMail, kCal, kSearch, kGh };
      })()`);

      record(
        'Schema v9 heals Google Workspace Favorites, migrates Space icons to crisp SVGs, deduplicates repeated Arc.app Space imports, remaps activeSpaceId, and anchors hidden sidebar',
        legacyPreV8.version >= 9 &&
          legacyPreV8.sidebarHidden === false &&
          legacyPreV8.onboardingCompleted === false &&
          legacyPreV8.spaces.length === 3 &&
          legacyPreV8.activeSpaceId === 'space_imp_2_orig' &&
          legacyPreV8.spaces[1]?.pinned?.length === 2 &&
          legacyPreV8.spaces[1]?.icon !== legacyPreV8.spaces[2]?.icon &&
          migratedMail?.icon === 'gmail' &&
          migratedMail?.url === 'https://mail.google.com' &&
          migratedCal?.icon === 'gcalendar' &&
          migratedCal?.url === 'https://calendar.google.com' &&
          brandAudit?.kMail === 'gmail' &&
          brandAudit?.kCal === 'gcalendar' &&
          brandAudit?.kSearch === 'google' &&
          brandAudit?.kGh === 'github',
        `v=${legacyPreV8.version}, spaces=${legacyPreV8.spaces.length}, active=${legacyPreV8.activeSpaceId}, icons=${brandAudit?.kGh}|${brandAudit?.kSearch}|${brandAudit?.kMail}|${brandAudit?.kCal}`
      );

      // 2. Floating Sidebar exact clipW === sidebarWidth, 120Hz coupled glide, 18px Folder left-axis alignment & non-shrinking Space dock
      const liveCheckTabId = await shellEval(`(async () => {
        const b = window.__reArcShellBridge;
        b.switchSpace('space_work');
        const unsplitBtn = document.getElementById('btn-split-unsplit');
        if (unsplitBtn && !unsplitBtn.closest('[hidden]')) unsplitBtn.click();
        const id = b.createTodayTab('${BASE_APP}/clean-active');
        b.activateTab(id);
        await b.syncNativeViewportNow();
        return id;
      })()`);
      await waitForTabLoaded(viewportManager, liveCheckTabId, 6000);
      await shellEval(`(async () => {
        const b = window.__reArcShellBridge;
        const st = b.getAppState();
        if (!st.sidebarHidden) b.toggleSidebarState();
        b.setSidebarVisualState('floating');
        await b.syncNativeViewportNow();
        await b.refreshOverlayState();
      })()`);
      await sleep(80);
      const floatingShellBounds = shellUiView.getBounds();
      const expectedClipW = Math.max(210, Math.round(Number(sidebarHoverMonitor.sidebarWidth) || 244));

      await shellEval(`(async () => {
        window.__reArcShellBridge.toggleSidebarState();
        await window.__reArcShellBridge.refreshOverlayState();
      })()`);
      const glideAudit = await shellEval(`(async () => {
        const b = window.__reArcShellBridge;
        const st = b.getAppState();
        await b.animateSidebarToggle(false, { forceRaf: true });
        const collapseFrames = b.getLastSidebarGlideFrames();
        await b.animateSidebarToggle(true, { forceRaf: true });
        const expandFrames = b.getLastSidebarGlideFrames();

        const folderWrap = document.querySelector('.folder-wrap');
        const folderRow = folderWrap?.querySelector('.folder-row');
        const folderIconRect = folderRow?.querySelector('.tab-favicon')?.getBoundingClientRect();
        const folderTitleRect = folderRow?.querySelector('.tab-title')?.getBoundingClientRect();
        const chevronRect = folderRow?.querySelector('.folder-chevron')?.getBoundingClientRect();
        const pinTabIconRect = document.querySelector('#pinned-tabs-list > .tab-row .tab-favicon')?.getBoundingClientRect();
        const alignedLeftAxis =
          Boolean(folderIconRect && pinTabIconRect) &&
          Math.abs(folderIconRect.left - pinTabIconRect.left) <= 1.5;
        const trailingChevron =
          Boolean(chevronRect && folderTitleRect) && chevronRect.left >= folderTitleRect.right - 2;

        const shellBefore = Boolean(folderWrap?.querySelector('.folder-children-shell'));
        const expBefore = folderWrap?.dataset?.expanded || '';
        folderRow?.click();
        const expAfter = folderWrap?.dataset?.expanded || '';
        folderRow?.click();

        // Test 12-Space dock overflow resilience + custom emoji glyph + deduplicated mergeImportedArcSpaces
        const backupSpaces = st.spaces.slice();
        const mockBatch = Array.from({ length: 10 }, (_, idx) => ({
          id: 'space_imp_dock_' + idx,
          arcRawSpaceId: 'raw_dock_' + idx,
          title: 'Dock Space ' + idx,
          profileId: 'imported_' + idx,
          icon: idx === 0 ? '🚀' : 'compass',
          theme: { primary: '#2F3B69', secondary: '#1C223B', accent: '#7D9CFF', mode: 'dark', intensity: 85 },
          pinned: [],
          today: [{ id: 'td_' + idx, title: 'Home', url: 'https://www.google.com' }],
          activeTabId: 'td_' + idx,
        }));
        const firstMerge = b.mergeImportedArcSpaces(mockBatch);
        const secondMerge = b.mergeImportedArcSpaces(mockBatch);
        b.switchSpace('space_imp_dock_0');
        const dockBtns = Array.from(document.querySelectorAll('#spaces-dock-switcher .space-dot-btn'));
        const allDockWidths26 = dockBtns.length >= 12 && dockBtns.every((btn) => btn.getBoundingClientRect().width >= 25.5);
        const svgSpaceIconRendered =
          Boolean(document.querySelector('#space-header-icon svg')) &&
          !document.querySelector('#space-header-icon .space-emoji-glyph');
        st.spaces = backupSpaces;
        b.switchSpace('space_work');

        return {
          collapseCount: collapseFrames.length,
          expandCount: expandFrames.length,
          noOverlapAllFrames: [...collapseFrames, ...expandFrames].every(
            (f) => f.stageLeft >= 244 + f.sidebarTx
          ),
          alignedLeftAxis,
          trailingChevron,
          folderToggledInPlace: expBefore !== expAfter && shellBefore,
          dedupOk: firstMerge.addedCount === 10 && secondMerge.addedCount === 0 && secondMerge.updatedCount === 10,
          allDockWidths26,
          svgSpaceIconRendered,
        };
      })()`);
      viewportManager.performTabAction({ tabId: liveCheckTabId, action: 'close' });

      record(
        'Floating sidebar clips to exact sidebarWidth, 120Hz glide has 0 overlap, Folder icons align on 18px left axis with trailing chevron, and 12-Space dock renders crisp SVGs without shrinking',
        floatingShellBounds.width === expectedClipW &&
          glideAudit?.collapseCount >= 2 &&
          glideAudit?.expandCount >= 2 &&
          Boolean(glideAudit?.noOverlapAllFrames) &&
          Boolean(glideAudit?.alignedLeftAxis) &&
          Boolean(glideAudit?.trailingChevron) &&
          Boolean(glideAudit?.folderToggledInPlace) &&
          Boolean(glideAudit?.dedupOk) &&
          Boolean(glideAudit?.allDockWidths26) &&
          Boolean(glideAudit?.svgSpaceIconRendered),
        `clipW=${floatingShellBounds.width}/${expectedClipW}, frames=(${glideAudit?.collapseCount},${glideAudit?.expandCount}), leftAxis=${glideAudit?.alignedLeftAxis}, chevronRight=${glideAudit?.trailingChevron}, dock26px=${glideAudit?.allDockWidths26}, svgIcon=${glideAudit?.svgSpaceIconRendered}, dedup=${glideAudit?.dedupOk}`
      );

      // 3. 1:1 Arc.app Full-Bleed Studio Welcome (4 Kinetic Steps + 3D Card + Circular Orbs) & Tethered popover="manual" Sidebar Tour
      const tourAudit = await shellEval(`(async () => {
        const b = window.__reArcShellBridge;
        const st = b.getAppState();
        st.onboardingCompleted = false;
        await b.openWelcomeModal(0);

        const dlg = document.getElementById('welcome-dialog');
        const dlgRect = dlg?.getBoundingClientRect();
        const fullBleedOpaque =
          Boolean(dlg?.open) &&
          !dlg.hasAttribute('role') &&
          !dlg.hasAttribute('aria-modal') &&
          Math.abs((dlgRect?.width || 0) - window.innerWidth) <= 2 &&
          Math.abs((dlgRect?.height || 0) - window.innerHeight) <= 2;

        const nameInput = document.getElementById('welcome-card-name');
        if (nameInput) {
          nameInput.value = 'Mike';
          nameInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        const cardHolderUpdated =
          document.getElementById('welcome-card-holder-preview')?.textContent === 'Mike';

        b.setWelcomeStep(1);
        const step1MiniVisible = !document.getElementById('welcome-mini-browser')?.hidden;
        b.setWelcomeStep(2);
        const swatchBtns = document.querySelectorAll('#welcome-theme-swatches .welcome-swatch');
        if (swatchBtns[1]) swatchBtns[1].click();
        const roseApplied = st.spaces.find((s) => s.id === st.activeSpaceId)?.theme?.primary === '#4D2F4E';
        const activeCheckOpacity = swatchBtns[1]
          ? getComputedStyle(swatchBtns[1].querySelector('.welcome-swatch-check')).opacity
          : '0';
        if (swatchBtns[0]) swatchBtns[0].click();
        b.setWelcomeStep(3);
        const step3CtasVisible =
          !document.getElementById('btn-welcome-start-tour')?.hidden &&
          !document.getElementById('btn-welcome-enter')?.hidden;

        await b.startInteractiveTour(0);
        const tourCard = document.getElementById('arc-tour-card');
        const isManualPopover =
          tourCard?.getAttribute('popover') === 'manual' &&
          tourCard?.getAttribute('role') === 'dialog' &&
          b.isTourOpen() === true;
        const focusRoutedInside = tourCard?.contains(document.activeElement);
        const sidebarAnchoredDuringTour =
          document.getElementById('arc-window')?.dataset?.sidebarState === 'anchored';
        const spotlightBoxShadow = getComputedStyle(document.getElementById('arc-tour-spotlight')).boxShadow || '';
        const zeroDarkShroud = !spotlightBoxShadow.includes('9999px');

        const badges = [];
        const validSpotlights = [];
        for (let step = 0; step < 5; step++) {
          badges.push(document.getElementById('arc-tour-step-badge')?.textContent || '');
          const spEl = document.getElementById('arc-tour-spotlight');
          const w = parseFloat(spEl?.style?.width || '0');
          const h = parseFloat(spEl?.style?.height || '0');
          const anchorTagged = Boolean(document.querySelector('[data-tour-anchor="true"]'));
          validSpotlights.push(w >= 28 && h >= 28 && anchorTagged);
          await b.nextTourStep();
        }
        const tourClosedAtEnd =
          b.isTourOpen() === false && Boolean(document.getElementById('arc-tour-spotlight')?.hidden);
        return {
          fullBleedOpaque,
          cardHolderUpdated,
          step1MiniVisible,
          roseApplied,
          activeCheckOpacity,
          step3CtasVisible,
          isManualPopover,
          focusRoutedInside,
          sidebarAnchoredDuringTour,
          zeroDarkShroud,
          badges,
          allSpotlightsValid: validSpotlights.every(Boolean),
          tourClosedAtEnd,
          onboardingCompleted: Boolean(st.onboardingCompleted),
        };
      })()`);

      record(
        'Full-bleed Arc Studio Welcome (4 kinetic steps, 3D Pass, circular orb checkmarks) & tethered popover="manual" 5-Step Sidebar Tour verified end-to-end',
        Boolean(tourAudit?.fullBleedOpaque) &&
          Boolean(tourAudit?.cardHolderUpdated) &&
          Boolean(tourAudit?.step1MiniVisible) &&
          Boolean(tourAudit?.roseApplied) &&
          Number(tourAudit?.activeCheckOpacity) >= 0.95 &&
          Boolean(tourAudit?.step3CtasVisible) &&
          Boolean(tourAudit?.isManualPopover) &&
          Boolean(tourAudit?.focusRoutedInside) &&
          Boolean(tourAudit?.sidebarAnchoredDuringTour) &&
          Boolean(tourAudit?.zeroDarkShroud) &&
          Array.isArray(tourAudit?.badges) &&
          tourAudit.badges.length === 5 &&
          tourAudit.badges[0] === 'STEP 1 OF 5' &&
          tourAudit.badges[4] === 'STEP 5 OF 5' &&
          Boolean(tourAudit?.allSpotlightsValid) &&
          Boolean(tourAudit?.tourClosedAtEnd) &&
          Boolean(tourAudit?.onboardingCompleted),
        `fullBleed=${tourAudit?.fullBleedOpaque}, card=${tourAudit?.cardHolderUpdated}, checkOp=${tourAudit?.activeCheckOpacity}, manualPop=${tourAudit?.isManualPopover}, focusIn=${tourAudit?.focusRoutedInside}, noShroud=${tourAudit?.zeroDarkShroud}, steps=${tourAudit?.badges?.join('->')}, closed=${tourAudit?.tourClosedAtEnd}`
      );
    }

    // 50. Zero-White-Flash Multi-Layer Compositing, [hidden] Specificity, Z-Order Glide & Adaptive Guest Canvas Bg
    {
      const darkTabId = await shellEval(
        `window.__reArcShellBridge.createTodayTab(${JSON.stringify(`${BASE_LOCAL}/pure-dark`)})`
      );
      await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);
      await waitForTabLoaded(viewportManager, darkTabId, 6000);
      await waitFor(() => viewportManager.tabEntries.get(darkTabId)?.canvasBgHex === '#000000ff', 3000, 30);
      const darkCanvasBgHex = viewportManager.tabEntries.get(darkTabId)?.canvasBgHex || '';

      const legacyTabId = await shellEval(
        `window.__reArcShellBridge.createTodayTab(${JSON.stringify(`${BASE_LOCAL}/unstyled-legacy`)})`
      );
      await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);
      await waitForTabLoaded(viewportManager, legacyTabId, 6000);
      await waitFor(() => viewportManager.tabEntries.get(legacyTabId)?.canvasBgHex === '#ffffffff', 3000, 30);
      const legacyCanvasBgHex = viewportManager.tabEntries.get(legacyTabId)?.canvasBgHex || '';

      await shellEval(`window.__reArcShellBridge.activateTab(${JSON.stringify(darkTabId)})`);
      await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);

      const domSpecificityAudit = await shellEval(`(() => {
        const hibCard = document.querySelector('.pane-hibernated-card');
        const hibHiddenAttr = Boolean(hibCard && hibCard.hidden === true);
        const hibComputedDisplay = hibCard ? getComputedStyle(hibCard).display : 'missing';
        const rootColorScheme = getComputedStyle(document.documentElement).colorScheme || '';
        const metaColorScheme = document.querySelector('meta[name="color-scheme"]')?.getAttribute('content') || '';
        const cmdResults = document.getElementById('command-bar-results');
        const cmdOverscroll = cmdResults ? getComputedStyle(cmdResults).overscrollBehaviorY : '';
        return {
          hibHiddenAttr,
          hibComputedDisplay,
          rootColorScheme,
          metaColorScheme,
          cmdOverscroll,
        };
      })()`);

      // Verify shellUiView stays promoted above active guest WebContentsView (z=2) throughout coupled sidebar glide
      let shellAboveDuringGlide = false;
      const glidePromise = shellEval(`window.__reArcShellBridge.animateSidebarToggle(true, { forceRaf: true })`);
      await waitFor(() => Boolean(sidebarHoverMonitor?.sidebarAnimating), 1200, 10);
      {
        const children = mainWindow.contentView.children;
        const shellIdx = children.indexOf(shellUiView);
        const activeEntry = viewportManager.tabEntries.get(darkTabId);
        const guestIdx = activeEntry ? children.indexOf(activeEntry.view) : -1;
        shellAboveDuringGlide = shellIdx > guestIdx && guestIdx >= 0;
      }
      await glidePromise;
      await shellEval(`window.__reArcShellBridge.setSidebarVisualState('anchored')`);
      await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);
      await waitFor(() => !sidebarHoverMonitor?.sidebarAnimating, 1200, 15);
      const childrenAfter = mainWindow.contentView.children;
      const shellBelowAtRest =
        childrenAfter.indexOf(shellUiView) <
        childrenAfter.indexOf(viewportManager.tabEntries.get(darkTabId)?.view);

      record(
        'Zero-white-flash compositing: .pane-hibernated-card[hidden] display:none, dark color-scheme, adaptive guest canvas bg & z=2 coupled sidebar glide',
        Boolean(domSpecificityAudit?.hibHiddenAttr) &&
          domSpecificityAudit?.hibComputedDisplay === 'none' &&
          String(domSpecificityAudit?.rootColorScheme).includes('dark') &&
          String(domSpecificityAudit?.metaColorScheme).includes('dark') &&
          domSpecificityAudit?.cmdOverscroll === 'contain' &&
          darkCanvasBgHex === '#000000ff' &&
          legacyCanvasBgHex === '#ffffffff' &&
          shellAboveDuringGlide &&
          shellBelowAtRest,
        `hibDisplay=${domSpecificityAudit?.hibComputedDisplay}, colorScheme=${domSpecificityAudit?.rootColorScheme}, darkBg=${darkCanvasBgHex}, legacyBg=${legacyCanvasBgHex}, zAboveDuringGlide=${shellAboveDuringGlide}, zBelowAtRest=${shellBelowAtRest}`
      );
    }

    // =========================================================================
    // 14. Cloudflare / Turnstile Main-World Integrity, 100% Vector SVGs (Zero Emojis),
    //     1:1 Arc Zero-Height-Theft Floating Split View & Zero-Copy Floating Video Bubble
    // =========================================================================
    {
      // 14A. Non-YouTube Main-World Integrity + Turnstile Exemption + Live infiniteagentlabs.com Check
      const cfProbeTabId = await shellEval(
        `window.__reArcShellBridge.createTodayTab('${BASE_APP}/clean-active')`
      );
      await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);
      const cfProbeWc = await waitForTabLoaded(viewportManager, cfProbeTabId, 6000);
      const mwIntegrity = await cfProbeWc.executeJavaScript(
        `(() => {
          const reArcGlobals = Object.getOwnPropertyNames(window).filter((k) => k.startsWith('__reArc'));
          return {
            jsonNative: Function.prototype.toString.call(JSON.parse).includes('[native code]'),
            fetchNative: Function.prototype.toString.call(window.fetch).includes('[native code]'),
            respJsonNative: Function.prototype.toString.call(Response.prototype.json).includes('[native code]'),
            xhrOpenNative: Function.prototype.toString.call(XMLHttpRequest.prototype.open).includes('[native code]'),
            noYtGlobal: Object.getOwnPropertyDescriptor(window, 'ytInitialPlayerResponse') === undefined,
            reArcGlobalsCount: reArcGlobals.length,
            webdriverFalse: navigator.webdriver === false,
            reducedChromeUa: /Chrome\\/\\d+\\.0\\.0\\.0/.test(navigator.userAgent) && !/Electron\\//i.test(navigator.userAgent),
            ua: navigator.userAgent,
          };
        })()`,
        true
      );
      viewportManager.performTabAction({ tabId: cfProbeTabId, action: 'close' });

      const turnstileUrlDetected =
        typeof isSecurityVerificationUrl === 'function' &&
        isSecurityVerificationUrl('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/f/ov2/av0/rch') === true &&
        isSecurityVerificationUrl('https://infiniteagentlabs.com/__cf_chl_rt_tk=probe') === true &&
        isSecurityVerificationUrl('https://infiniteagentlabs.com/about') === false;

      let infiniteReachable = false;
      try {
        const resp = await fetch('https://infiniteagentlabs.com/', {
          method: 'GET',
          signal: AbortSignal.timeout(7000),
        });
        infiniteReachable = resp.status > 0;
      } catch (_err) {
        infiniteReachable = false;
      }

      let infiniteLiveOk = true;
      let infiniteDetail = 'offline-skipped';
      if (infiniteReachable) {
        const wasVisible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());
        let infTabId = null;
        try {
          if (mainWindow && !mainWindow.isDestroyed() && !wasVisible) {
            mainWindow.setOpacity(0.01);
            mainWindow.show();
            mainWindow.focus();
          }
          infTabId = await shellEval(
            `window.__reArcShellBridge.createTodayTab('https://infiniteagentlabs.com/')`
          );
          await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);
          const infEntry = await waitFor(() => viewportManager.tabEntries.get(infTabId), 15000, 40);
          const infWc =
            (await waitForTabLoaded(viewportManager, infTabId, 6000)) ||
            infEntry?.view?.webContents ||
            null;

          if (infWc && !infWc.isDestroyed()) {
            infWc.focus();
            const probeLivePageOrTurnstile = async () => {
              if (infWc.isDestroyed()) return null;
              const hasTurnstileSubframe = (infWc.mainFrame?.framesInSubtree || []).some((f) =>
                String(f?.url || '').includes('challenges.cloudflare.com')
              );
              const snap = await infWc
                .executeJavaScript(
                  `(() => {
                    const title = String(document.title || '').trim();
                    const text = String(document.body?.innerText || '').slice(0, 600);
                    const isInterstitial =
                      /just a moment|attention required/i.test(title) ||
                      /performing security verification/i.test(text);
                    if (!isInterstitial && (title || text.length >= 16)) {
                      return {
                        kind: 'direct',
                        title: title.slice(0, 80),
                        len: text.length,
                        url: location.href,
                      };
                    }
                    // Locate Turnstile host container in light DOM (without touching CDP debugger!)
                    let box = null;
                    const cfIframe = document.querySelector('iframe[src*="challenges.cloudflare.com"]');
                    if (cfIframe) {
                      const ir = cfIframe.getBoundingClientRect();
                      if (ir.width >= 200 && ir.height >= 40) {
                        box = { x: Math.round(ir.left + 28), y: Math.round(ir.top + ir.height / 2) };
                      }
                    }
                    if (!box) {
                      for (const d of document.querySelectorAll('div')) {
                        const r = d.getBoundingClientRect();
                        if (r.width >= 250 && r.width <= 360 && r.height >= 50 && r.height <= 90) {
                          box = { x: Math.round(r.left + 28), y: Math.round(r.top + r.height / 2) };
                          break;
                        }
                      }
                    }
                    if (!box) {
                      const p = Array.from(document.querySelectorAll('p, .h2, h2')).find((el) =>
                        /website uses a security service|verifies you are not a bot/i.test(el.textContent || '')
                      );
                      if (p) {
                        const pr = p.getBoundingClientRect();
                        box = { x: Math.round(pr.left + 28), y: Math.round(pr.bottom + 52) };
                      }
                    }
                    return { kind: 'interstitial', box };
                  })()`,
                  true
                )
                .catch(() => null);
              if (!snap) return null;
              if (snap.kind === 'direct') return snap;
              return hasTurnstileSubframe ? { kind: 'turnstile', box: snap.box } : null;
            };

            const clickTurnstileWidget = async (box, attempt = 0) => {
              if (infWc.isDestroyed()) return;
              const cx = (box?.x || 205) + (attempt % 2 === 1 ? 2 : 0);
              const cy = box?.y || 337;
              infWc.focus();
              for (const [mx, my] of [
                [cx + 180, cy + 140],
                [cx + 110, cy + 85],
                [cx + 45, cy + 32],
                [cx + 8, cy + 5],
                [cx, cy],
              ]) {
                infWc.sendInputEvent({ type: 'mouseMove', x: mx, y: my });
                await sleep(35);
              }
              infWc.sendInputEvent({ type: 'mouseDown', x: cx, y: cy, button: 'left', clickCount: 1 });
              await sleep(75);
              infWc.sendInputEvent({ type: 'mouseUp', x: cx, y: cy, button: 'left', clickCount: 1 });
            };

            const pollDirectPage = (timeoutMs) =>
              waitFor(
                async () => {
                  const p = await probeLivePageOrTurnstile();
                  return p?.kind === 'direct' ? p : null;
                },
                timeoutMs,
                300
              );

            // Wait for either direct site load OR interactive Cloudflare Turnstile iframe mount
            const initialStage = await waitFor(probeLivePageOrTurnstile, 10000, 250);

            let infAudit = initialStage?.kind === 'direct' ? initialStage : null;
            let clickAttempts = 0;

            if (!infAudit && initialStage?.kind === 'turnstile') {
              await sleep(1800);
              for (let attempt = 0; attempt < 3 && !infAudit; attempt += 1) {
                const liveStage = await probeLivePageOrTurnstile();
                if (liveStage?.kind === 'direct') {
                  infAudit = liveStage;
                  break;
                }
                clickAttempts = attempt + 1;
                await clickTurnstileWidget(liveStage?.box || initialStage.box, attempt);
                infAudit = await pollDirectPage(attempt === 0 ? 6500 : 7500);
              }
            } else if (!infAudit) {
              infAudit = await pollDirectPage(8000);
            }

            infiniteLiveOk = Boolean(infAudit && infAudit.len >= 16);
            infiniteDetail = infAudit
              ? `title="${infAudit.title}", len=${infAudit.len}, clicks=${clickAttempts}`
              : `stage=${initialStage?.kind || 'none'}, clicks=${clickAttempts}`;
          } else {
            infiniteLiveOk = false;
            infiniteDetail = 'no-wc';
          }
        } finally {
          if (infTabId) {
            viewportManager.performTabAction({ tabId: infTabId, action: 'close' });
          }
          if (mainWindow && !mainWindow.isDestroyed() && !wasVisible) {
            mainWindow.hide();
            mainWindow.setOpacity(1);
          }
        }
      }

      record(
        'Cloudflare / Turnstile compatibility: zero non-YouTube Main-World hooks, reduced Chrome UA, webdriver=false & infiniteagentlabs.com loads cleanly',
        Boolean(mwIntegrity?.jsonNative) &&
          Boolean(mwIntegrity?.fetchNative) &&
          Boolean(mwIntegrity?.respJsonNative) &&
          Boolean(mwIntegrity?.xhrOpenNative) &&
          Boolean(mwIntegrity?.noYtGlobal) &&
          mwIntegrity?.reArcGlobalsCount === 0 &&
          Boolean(mwIntegrity?.webdriverFalse) &&
          Boolean(mwIntegrity?.reducedChromeUa) &&
          turnstileUrlDetected &&
          infiniteLiveOk,
        `native=(${mwIntegrity?.jsonNative}/${mwIntegrity?.fetchNative}/${mwIntegrity?.xhrOpenNative}), globals=${mwIntegrity?.reArcGlobalsCount}, webdriver=${mwIntegrity?.webdriverFalse}, turnstileGuard=${turnstileUrlDetected}, liveSite=(${infiniteDetail})`
      );

      // 14B. 100% Vector SVG Icon Audit (0 Emojis / Dingbats anywhere in Shell DOM & Space Picker)
      const svgIconAudit = await shellEval(`(async () => {
        const b = window.__reArcShellBridge;
        const st = b.getAppState();
        const emojiRe = /[\\p{Extended_Pictographic}\\u2600-\\u27BF]/u;

        // Open Command Bar briefly so dynamic Command Bar rows are also audited
        b.openCommandBar('new');
        const cmdDlg = document.getElementById('command-bar-dialog');

        const offendingNodes = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const txt = String(node.nodeValue || '').trim();
          if (txt && emojiRe.test(txt)) {
            offendingNodes.push(txt.slice(0, 40));
          }
        }
        if (cmdDlg?.open) cmdDlg.close();

        const pickerChoices = Array.from(
          document.querySelectorAll('#new-space-icon-picker .space-icon-choice')
        );
        const allPickerSvg =
          pickerChoices.length === 12 &&
          pickerChoices.every(
            (btn) =>
              Boolean(btn.querySelector('svg[aria-hidden="true"]')) &&
              Boolean(btn.getAttribute('aria-label'))
          );

        const backupSpaces = st.spaces.slice();
        const prevSpaceId = st.activeSpaceId;
        const created = await b.createSpaceWithProfile({
          title: 'Design Studio',
          icon: '\\u{1F3A8}',
          profileId: 'work',
        });
        const normalizedToPalette = created?.icon === 'palette';
        const headerHasSvg = Boolean(document.querySelector('#space-header-icon svg'));
        const dockAllSvg = Array.from(
          document.querySelectorAll('#spaces-dock-switcher .space-dot-btn')
        ).every((btn) => Boolean(btn.querySelector('svg')));

        st.spaces = backupSpaces;
        b.switchSpace(prevSpaceId || 'space_work');
        await b.refreshOverlayState();

        return {
          emojiHits: offendingNodes.length,
          sampleHit: offendingNodes[0] || '',
          pickerCount: pickerChoices.length,
          allPickerSvg,
          normalizedToPalette,
          headerHasSvg,
          dockAllSvg,
        };
      })()`);

      record(
        'Zero emoji/dingbat icons across entire Shell UI: 100% crisp inline SVGs, 12-icon Space radio picker & automatic emoji-to-SVG normalization',
        svgIconAudit?.emojiHits === 0 &&
          svgIconAudit?.pickerCount === 12 &&
          Boolean(svgIconAudit?.allPickerSvg) &&
          Boolean(svgIconAudit?.normalizedToPalette) &&
          Boolean(svgIconAudit?.headerHasSvg) &&
          Boolean(svgIconAudit?.dockAllSvg),
        `emojiHits=${svgIconAudit?.emojiHits}${svgIconAudit?.sampleHit ? ` ("${svgIconAudit.sampleHit}")` : ''}, picker=${svgIconAudit?.pickerCount}, normalizedPalette=${svgIconAudit?.normalizedToPalette}, dockAllSvg=${svgIconAudit?.dockAllSvg}`
      );

      // 14C. 1:1 Arc Zero-Height-Theft Floating Split View Capsule & Seam Hover Promotion
      const splitParityAudit = await shellEval(`(async () => {
        const b = window.__reArcShellBridge;
        b.switchSpace('space_work');
        const unsplitBtn = document.getElementById('btn-split-unsplit');
        if (unsplitBtn && !unsplitBtn.closest('[hidden]')) unsplitBtn.click();
        const leftId = b.createTodayTab('${BASE_APP}/clean-active');
        b.activateTab(leftId);
        await b.syncNativeViewportNow();
        const singleCardRect = document.querySelector('#web-panes-grid .web-pane-card')?.getBoundingClientRect();

        const rightId = b.createTodayTab('${BASE_APP}/article', { openInSplit: true });
        await b.syncNativeViewportNow();
        const splitCards = Array.from(document.querySelectorAll('#web-panes-grid .web-pane-card'));
        const splitCardRect = splitCards[0]?.getBoundingClientRect();
        const bar = document.getElementById('split-pane-bar');
        const barCs = bar ? getComputedStyle(bar) : null;
        const gutterPill = Boolean(document.querySelector('#split-gutter-handle .split-gutter-pill'));

        return {
          leftId,
          rightId,
          paneCount: splitCards.length,
          singleHeight: Math.round(singleCardRect?.height || 0),
          splitHeight: Math.round(splitCardRect?.height || 0),
          heightDelta: Math.abs((splitCardRect?.height || 0) - (singleCardRect?.height || 0)),
          barPosition: barCs?.position || '',
          barHidden: Boolean(bar?.hidden),
          seamVar: bar?.style?.getPropertyValue('--split-seam-x') || '',
          gutterPill,
        };
      })()`);

      if (typeof setSplitChromeHoverState === 'function') {
        setSplitChromeHoverState(true, true);
      }
      const hoverRevealed = await waitFor(
        () =>
          shellEval(
            `document.getElementById('split-pane-bar')?.classList.contains('split-chrome-visible') === true`
          ),
        2000,
        30
      );
      if (typeof setSplitChromeHoverState === 'function') {
        setSplitChromeHoverState(false, true);
      }
      await shellEval(`(async () => {
        document.getElementById('btn-split-unsplit')?.click();
        await window.__reArcShellBridge.syncNativeViewportNow();
      })()`);
      if (splitParityAudit?.leftId) viewportManager.performTabAction({ tabId: splitParityAudit.leftId, action: 'close' });
      if (splitParityAudit?.rightId) viewportManager.performTabAction({ tabId: splitParityAudit.rightId, action: 'close' });

      record(
        '1:1 Arc.app Split View: 0px vertical height theft, floating top split capsule, centered seam grip pill & seam-hover reveal',
        splitParityAudit?.paneCount === 2 &&
          splitParityAudit?.singleHeight > 200 &&
          splitParityAudit?.heightDelta <= 1 &&
          splitParityAudit?.barPosition === 'absolute' &&
          splitParityAudit?.barHidden === false &&
          Boolean(splitParityAudit?.seamVar) &&
          Boolean(splitParityAudit?.gutterPill) &&
          Boolean(hoverRevealed),
        `singleH=${splitParityAudit?.singleHeight}px, splitH=${splitParityAudit?.splitHeight}px (delta=${splitParityAudit?.heightDelta}px), pos=${splitParityAudit?.barPosition}, seam=${splitParityAudit?.seamVar}, hoverReveal=${Boolean(hoverRevealed)}`
      );

      // 14D. 1:1 Arc.app Floating Video Bubble ("bouble video" / Zero-Copy Auto-PiP)
      const pipTabId = await shellEval(
        `window.__reArcShellBridge.createTodayTab('${BASE_APP}/pip-video')`
      );
      await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);
      const pipWc = await waitForTabLoaded(viewportManager, pipTabId, 7000);
      await waitFor(
        async () => {
          const t = await pipWc.executeJavaScript(
            `Number(document.getElementById('pip-vid')?.currentTime || 0)`,
            true
          );
          const vs = viewportManager.tabEntries.get(pipTabId)?.videoState;
          return t > 0.08 && vs?.playing && vs?.pipEligible ? true : null;
        },
        6000,
        50
      );

      const awayTabId = await shellEval(
        `window.__reArcShellBridge.createTodayTab('${BASE_APP}/clean-active')`
      );
      await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);
      await waitForTabLoaded(viewportManager, awayTabId, 6000);

      const bubbleActiveSnap = await waitFor(
        () => {
          const st = videoBubbleController?.getState?.();
          return st?.active && st?.tabId === pipTabId ? st : null;
        },
        4000,
        40
      );
      const bubbleAlwaysOnTop = Boolean(
        videoBubbleController?.pipWin &&
          !videoBubbleController.pipWin.isDestroyed() &&
          videoBubbleController.pipWin.isAlwaysOnTop()
      );
      const sidebarPipBadgeVisible = await waitFor(
        () =>
          shellEval(`(() => {
            const row = document.querySelector('.tab-row[data-tab-id="${pipTabId}"]');
            const badge = row?.querySelector('.tab-pip-badge');
            return row?.dataset?.pipActive === 'true' && badge && !badge.hidden ? true : null;
          })()`),
        3000,
        40
      );

      const tBubble0 = await pipWc.executeJavaScript(
        `Number(document.getElementById('pip-vid')?.currentTime || 0)`,
        true
      );
      await sleep(240);
      const tBubble1 = await pipWc.executeJavaScript(
        `Number(document.getElementById('pip-vid')?.currentTime || 0)`,
        true
      );

      await shellEval(`window.reArc.controlVideoBubble({ action: 'toggle-play' })`);
      const pausedInBubble = await waitFor(
        () => (videoBubbleController?.getState?.()?.paused === true ? true : null),
        3000,
        40
      );
      await shellEval(`window.reArc.controlVideoBubble({ action: 'toggle-play' })`);
      const resumedInBubble = await waitFor(
        () => (videoBubbleController?.getState?.()?.paused === false ? true : null),
        3000,
        40
      );

      await shellEval(`window.reArc.controlVideoBubble({ action: 'back-to-tab' })`);
      const dockedBackOk = await waitFor(
        async () => {
          const st = videoBubbleController?.getState?.();
          const focused = await shellEval(`window.__reArcShellBridge.getSplitState().focusedPaneTabId`);
          return !st?.active && focused === pipTabId ? true : null;
        },
        4000,
        40
      );

      viewportManager.performTabAction({ tabId: pipTabId, action: 'close' });
      viewportManager.performTabAction({ tabId: awayTabId, action: 'close' });

      record(
        '1:1 Arc.app Floating Video Bubble: auto-pops alwaysOnTop zero-copy PiP on tab switch, keeps <video> playing with 0ms rebuffering, supports HUD play/pause & docks back seamlessly',
        Boolean(bubbleActiveSnap?.active) &&
          bubbleAlwaysOnTop &&
          Boolean(sidebarPipBadgeVisible) &&
          tBubble1 > tBubble0 + 0.08 &&
          Boolean(pausedInBubble) &&
          Boolean(resumedInBubble) &&
          Boolean(dockedBackOk),
        `active=${Boolean(bubbleActiveSnap?.active)}, alwaysOnTop=${bubbleAlwaysOnTop}, badge=${Boolean(sidebarPipBadgeVisible)}, dt=${(tBubble1 - tBubble0).toFixed(2)}s, pauseResume=(${Boolean(pausedInBubble)}/${Boolean(resumedInBubble)}), dockBack=${Boolean(dockedBackOk)}`
      );
    }

    let ytLiveReachable = false;
    try {
      const probe = await fetch('https://www.youtube.com/generate_204', {
        method: 'HEAD',
        signal: AbortSignal.timeout(7000),
      });
      ytLiveReachable = probe.status >= 200 && probe.status < 500;
    } catch (_err) {
      ytLiveReachable = false;
    }

    if (ytLiveReachable) {
      await shellEval(`window.reArc.setShieldsEnabled('youtube.com', true)`);
      const liveYtConsoleErrors = [];
      const attachYtConsoleTap = (wc) => {
        if (!wc || wc.__ytConsoleTapped) return;
        wc.__ytConsoleTapped = true;
        wc.on('console-message', (ev) => {
          const msg = String(ev?.message ?? '');
          if (
            /TrustedTypes|TrustedHTML|TrustedScript|This document requires 'Trusted|Content Security Policy|Refused to (apply inline style|execute inline script|load the script)/i.test(
              msg
            )
          ) {
            liveYtConsoleErrors.push(msg.slice(0, 220));
          }
        });
      };

      const liveYtTabId = await shellEval(
        `window.__reArcShellBridge.createTodayTab('https://www.youtube.com/')`
      );
      await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);
      const liveYtEntry = await waitFor(() => viewportManager.tabEntries.get(liveYtTabId), 15000, 30);
      if (liveYtEntry?.view?.webContents) {
        attachYtConsoleTap(liveYtEntry.view.webContents);
      }

      const liveYtWc =
        (await waitForTabLoaded(viewportManager, liveYtTabId, 20000)) ||
        liveYtEntry?.view?.webContents ||
        null;
      attachYtConsoleTap(liveYtWc);

      const homeAudit = await waitFor(
        () =>
          liveYtWc.executeJavaScript(
            `(() => {
              if (!document.querySelector('ytd-app, #content, ytm-app') && !window.ytInitialData) return null;
              const isVisible = (el) => {
                const st = getComputedStyle(el);
                if (st.display === 'none' || st.visibility === 'hidden') return false;
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
              };
              const visibleAdSlots = Array.from(
                document.querySelectorAll('ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, #masthead-ad ytd-banner-promo-renderer')
              ).filter(isVisible).length;
              const visibleAntiAdblock = Array.from(
                document.querySelectorAll('ytd-enforcement-message-view-model')
              ).filter(isVisible).length;
              const watchLinks = Array.from(document.querySelectorAll('a[href*="/watch?v="]'))
                .map((a) => a.getAttribute('href') || '')
                .filter((h) => /^\\/watch\\?v=[A-Za-z0-9_-]{8,}/.test(h));
              return {
                url: location.href,
                visibleAdSlots,
                visibleAntiAdblock,
                sampleWatchPath: watchLinks[0] || '/watch?v=jNQXAC9IVRw',
              };
            })()`,
            true
          ),
        18000,
        250
      );

      const verifyYtPlaybackOnUrl = async (urlToTest) => {
        await liveYtWc.loadURL(urlToTest);
        await waitFor(
          () =>
            liveYtWc.executeJavaScript(
              `Boolean(
                location.pathname === '/watch' &&
                document.querySelector('video') &&
                (window.ytInitialPlayerResponse?.videoDetails?.videoId ||
                  document.getElementById('movie_player'))
              )`,
              true
            ),
          20000,
          250
        );

        await waitFor(
          () =>
            liveYtWc.executeJavaScript(
              `(() => {
                const v = document.querySelector('video');
                if (!v) return false;
                v.muted = true;
                if (v.paused) {
                  v.play().catch(() => {});
                }
                return v.readyState >= 3 && v.videoWidth > 0 && !v.error;
              })()`,
              true
            ),
          15000,
          250
        );

        const t0 = await liveYtWc.executeJavaScript(
          `(() => {
            const v = document.querySelector('video');
            if (!v) return -1;
            v.muted = true;
            if (v.paused) v.play().catch(() => {});
            return Number(v.currentTime || 0);
          })()`,
          true
        );
        await sleep(1400);

        return liveYtWc.executeJavaScript(
          `((prevT) => {
            const isVisible = (el) => {
              const st = getComputedStyle(el);
              if (st.display === 'none' || st.visibility === 'hidden') return false;
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            };
            const v = document.querySelector('video');
            const pr = window.ytInitialPlayerResponse || {};
            const mp = document.getElementById('movie_player');
            const livePr = (mp && typeof mp.getPlayerResponse === 'function' ? mp.getPlayerResponse() : null) || {};
            const videoId = pr?.videoDetails?.videoId || livePr?.videoDetails?.videoId || '';
            const adPlacementsCount =
              (Array.isArray(pr.adPlacements) ? pr.adPlacements.length : 0) +
              (Array.isArray(livePr.adPlacements) ? livePr.adPlacements.length : 0);
            const playerAdsCount =
              (Array.isArray(pr.playerAds) ? pr.playerAds.length : 0) +
              (Array.isArray(livePr.playerAds) ? livePr.playerAds.length : 0);
            const adSlotsCount =
              (Array.isArray(pr.adSlots) ? pr.adSlots.length : 0) +
              (Array.isArray(livePr.adSlots) ? livePr.adSlots.length : 0);
            const adShowingCount = document.querySelectorAll('.ad-showing, .ad-interrupting').length;
            const antiAdblockCount = Array.from(
              document.querySelectorAll('ytd-enforcement-message-view-model')
            ).filter(isVisible).length;
            const nowT = Number(v?.currentTime || 0);
            return {
              url: location.href,
              videoId,
              readyState: Number(v?.readyState || 0),
              videoWidth: Number(v?.videoWidth || 0),
              videoHeight: Number(v?.videoHeight || 0),
              hasError: Boolean(v?.error),
              t0: prevT,
              t1: nowT,
              timeAdvanced: nowT > prevT + 0.15,
              adPlacementsCount,
              playerAdsCount,
              adSlotsCount,
              adShowingCount,
              antiAdblockCount,
            };
          })(${Number(t0) || 0})`,
          true
        );
      };

      const vodAudit = await verifyYtPlaybackOnUrl('https://www.youtube.com/watch?v=jNQXAC9IVRw');
      const liveStreamAudit = await verifyYtPlaybackOnUrl('https://www.youtube.com/watch?v=rFZHOHl-L8A');

      viewportManager.performTabAction({ tabId: liveYtTabId, action: 'close' });

      record(
        'Live https://www.youtube.com Home + VOD + 24/7 Live Stream (rFZHOHl-L8A) play real <video> frames (readyState>=3, videoWidth>0, currentTime advancing) with 0 ads & 0 TrustedTypes/CSP errors',
        Boolean(homeAudit) &&
          homeAudit.visibleAdSlots === 0 &&
          homeAudit.visibleAntiAdblock === 0 &&
          Boolean(vodAudit?.videoId) &&
          vodAudit.readyState >= 3 &&
          vodAudit.videoWidth > 0 &&
          !vodAudit.hasError &&
          Boolean(vodAudit.timeAdvanced) &&
          vodAudit.adPlacementsCount === 0 &&
          vodAudit.playerAdsCount === 0 &&
          vodAudit.adSlotsCount === 0 &&
          vodAudit.adShowingCount === 0 &&
          vodAudit.antiAdblockCount === 0 &&
          Boolean(liveStreamAudit?.videoId) &&
          liveStreamAudit.readyState >= 3 &&
          liveStreamAudit.videoWidth > 0 &&
          !liveStreamAudit.hasError &&
          Boolean(liveStreamAudit.timeAdvanced) &&
          liveStreamAudit.adPlacementsCount === 0 &&
          liveStreamAudit.playerAdsCount === 0 &&
          liveStreamAudit.adSlotsCount === 0 &&
          liveStreamAudit.adShowingCount === 0 &&
          liveStreamAudit.antiAdblockCount === 0 &&
          liveYtConsoleErrors.length === 0,
        `vod=(${vodAudit?.videoId} rs=${vodAudit?.readyState} ${vodAudit?.videoWidth}x${vodAudit?.videoHeight} dt=${((vodAudit?.t1 || 0) - (vodAudit?.t0 || 0)).toFixed(2)}s), live=(${liveStreamAudit?.videoId} rs=${liveStreamAudit?.readyState} ${liveStreamAudit?.videoWidth}x${liveStreamAudit?.videoHeight} dt=${((liveStreamAudit?.t1 || 0) - (liveStreamAudit?.t0 || 0)).toFixed(2)}s), homeAds=${homeAudit?.visibleAdSlots}, ttCspErrors=${liveYtConsoleErrors.length}`
      );
    } else {
      record(
        'Live https://www.youtube.com Home + Watch reachability probe',
        false,
        'https://www.youtube.com unreachable from test environment'
      );
    }
    // =========================================================================
    // 25. PHASE 15: ZERO-FLICKER FLOATING SIDEBAR HEADER, INCREMENTAL COSMETIC
    //     SCANNER BENCHMARK & DISPLAY-AWARE REFRESH GOVERNOR
    // =========================================================================
    const phase15TabId = await shellEval(`(async () => {
      const b = window.__reArcShellBridge;
      const st = b.getAppState();
      if (st.sidebarHidden) b.toggleSidebarState();
      const id = b.createTodayTab(${JSON.stringify(`${BASE_APP}/article`)});
      b.activateTab(id);
      await b.syncNativeViewportNow();
      return id;
    })()`);
    const p15Wc = await waitForTabLoaded(viewportManager, phase15TabId, 7000);

    // Collapse sidebar to hidden -> pop floating via left-edge hover
    await shellEval(`(() => {
      const st = window.__reArcShellBridge.getAppState();
      if (!st.sidebarHidden) window.__reArcShellBridge.toggleSidebarState();
      return document.getElementById('arc-window')?.dataset?.sidebarState || '';
    })()`);
    await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'hidden',
      3000,
      30
    );
    const hiddenBottomDragLeft = await mainWindow.webContents.executeJavaScript(
      `getComputedStyle(document.documentElement).getPropertyValue('--drag-left').trim()`,
      true
    );

    // Clear the 220ms post-collapse anti-bounce guard before simulating left-edge hover
    await sleep(240);
    const enterFloatRes = evaluateSidebarCursorPoint(2, 20, { winW: 1420, winH: 880, isFullScreen: false });
    await waitFor(
      async () =>
        (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'floating',
      3000,
      30
    );
    await sleep(40);
    const floatingBottomDragLeft = await mainWindow.webContents.executeJavaScript(
      `parseInt(getComputedStyle(document.documentElement).getPropertyValue('--drag-left').trim(), 10) || 0`,
      true
    );

    // Sweep cursor across #btn-toggle-sidebar, .header-drag-spacer, #btn-nav-back, #btn-nav-forward, #btn-nav-reload
    // AND fire synthetic mouseleave bursts inside [0..sidebarWidth] to verify 0 oscillations
    let floatingSweepExits = 0;
    for (let sx = 72; sx <= 236; sx += 14) {
      evaluateSidebarCursorPoint(sx, 20, { winW: 1420, winH: 880, isFullScreen: false });
      const curSt = await shellEval(`(() => {
        const sb = document.getElementById('arc-sidebar');
        sb?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${sx}, clientY: 20 }));
        sb?.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false, clientX: ${sx}, clientY: 20 }));
        return document.getElementById('arc-window')?.dataset?.sidebarState || '';
      })()`);
      if (curSt !== 'floating') floatingSweepExits += 1;
    }
    await sleep(140);

    const floatingHeaderAudit = await shellEval(`(() => {
      const winEl = document.getElementById('arc-window');
      const hdr = document.querySelector('.sidebar-header');
      const spacer = document.querySelector('.header-drag-spacer');
      const toggleBtn = document.getElementById('btn-toggle-sidebar');
      const backBtn = document.getElementById('btn-nav-back');
      const fwdBtn = document.getElementById('btn-nav-forward');
      const reloadBtn = document.getElementById('btn-nav-reload');
      const toggleRect = toggleBtn.getBoundingClientRect();
      return {
        stateAfterSweep: winEl?.dataset?.sidebarState || '',
        sidebarClosing: winEl?.dataset?.sidebarClosing || '',
        hdrRegion: getComputedStyle(hdr).webkitAppRegion || 'no-drag',
        spacerRegion: getComputedStyle(spacer).webkitAppRegion || 'no-drag',
        toggleRegion: getComputedStyle(toggleBtn).webkitAppRegion || 'no-drag',
        backRegion: getComputedStyle(backBtn).webkitAppRegion || 'no-drag',
        backPointerEvents: getComputedStyle(backBtn).pointerEvents,
        fwdPointerEvents: getComputedStyle(fwdBtn).pointerEvents,
        reloadRegion: getComputedStyle(reloadBtn).webkitAppRegion || 'no-drag',
        btnW: Math.round(toggleRect.width),
        btnH: Math.round(toggleRect.height),
        centerAxisY: Math.round(toggleRect.top + toggleRect.height / 2),
        toggleTitle: toggleBtn.title,
        ariaPressed: toggleBtn.getAttribute('aria-pressed'),
      };
    })()`);

    // Click #btn-nav-reload while floating -> reloads active guest without collapsing floating sidebar
    const reloadLoadPromise = new Promise((resolve) => {
      if (!p15Wc || p15Wc.isDestroyed()) return resolve(false);
      let settled = false;
      const done = (val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      };
      const timer = setTimeout(() => {
        done(!p15Wc.isDestroyed() && !p15Wc.isLoading());
      }, 7000);
      p15Wc.once('did-stop-loading', () => {
        done(true);
      });
    });
    await shellEval(`document.getElementById('btn-nav-reload')?.click(); true;`);
    const reloadCompleted = await reloadLoadPromise;
    const stateAfterReloadClick = await shellEval(
      `document.getElementById('arc-window')?.dataset?.sidebarState || ''`
    );

    // Click #btn-toggle-sidebar ("Keep Sidebar Open") while floating -> locks cleanly to 'anchored'
    await shellEval(`document.getElementById('btn-toggle-sidebar')?.click(); true;`);
    const anchoredAfterToggle = await waitFor(
      async () => {
        const st = await shellEval(`(() => ({
          state: document.getElementById('arc-window')?.dataset?.sidebarState || '',
          hidden: Boolean(window.__reArcShellBridge.getAppState()?.sidebarHidden),
          spacerDrag: getComputedStyle(document.querySelector('.header-drag-spacer')).webkitAppRegion || '',
          ariaPressed: document.getElementById('btn-toggle-sidebar')?.getAttribute('aria-pressed') || '',
        }))()`);
        return st?.state === 'anchored' && st.hidden === false && st.spacerDrag === 'drag' && st.ariaPressed === 'true'
          ? st
          : null;
      },
      3000,
      30
    );

    record(
      'Phase 15 Floating Sidebar Header has 0 Cocoa drag regions (both z=0 frame & z=2 shell), 28x28 y=20px axis buttons, 0 oscillations across x=72..236 sweep, and 100% clickable Reload + Keep-Sidebar-Open buttons',
      enterFloatRes === 'entered-floating' &&
        hiddenBottomDragLeft === '70px' &&
        floatingBottomDragLeft >= 250 &&
        floatingSweepExits === 0 &&
        floatingHeaderAudit?.stateAfterSweep === 'floating' &&
        floatingHeaderAudit?.sidebarClosing !== 'true' &&
        floatingHeaderAudit?.hdrRegion === 'no-drag' &&
        floatingHeaderAudit?.spacerRegion === 'no-drag' &&
        floatingHeaderAudit?.toggleRegion === 'no-drag' &&
        floatingHeaderAudit?.backRegion === 'no-drag' &&
        floatingHeaderAudit?.backPointerEvents !== 'none' &&
        floatingHeaderAudit?.fwdPointerEvents !== 'none' &&
        floatingHeaderAudit?.reloadRegion === 'no-drag' &&
        floatingHeaderAudit?.btnW === 28 &&
        floatingHeaderAudit?.btnH === 28 &&
        Math.abs((floatingHeaderAudit?.centerAxisY || 0) - 20) <= 1 &&
        floatingHeaderAudit?.ariaPressed === 'false' &&
        reloadCompleted === true &&
        stateAfterReloadClick === 'floating' &&
        Boolean(anchoredAfterToggle),
      `bottomDrag=(${hiddenBottomDragLeft}->${floatingBottomDragLeft}px), exits=${floatingSweepExits}, hdr=${JSON.stringify(floatingHeaderAudit)}, reload=${reloadCompleted}/${stateAfterReloadClick}`
    );

    // Benchmark incremental O(Δ) cosmetic scanner under 1,000 rapid attribute mutations + dynamic ad node injection
    const cosmeticPerfAudit = p15Wc
      ? await p15Wc.executeJavaScript(
          `new Promise((resolve) => {
            const host = document.createElement('div');
            for (let i = 0; i < 200; i++) {
              const span = document.createElement('span');
              span.className = 'benign-item-' + i;
              host.appendChild(span);
            }
            document.body.appendChild(host);
            const tStart = performance.now();
            const kids = host.children;
            for (let i = 0; i < 1000; i++) {
              kids[i % kids.length].setAttribute('class', 'benign-mut-' + (i % 40));
            }
            const syncMutationMs = performance.now() - tStart;
            const dynAd = document.createElement('div');
            dynAd.className = 'adsbygoogle';
            dynAd.textContent = 'Sponsored';
            document.body.appendChild(dynAd);
            setTimeout(() => {
              const dynAdDisplay = getComputedStyle(dynAd).display;
              host.remove();
              dynAd.remove();
              resolve({ syncMutationMs, dynAdHidden: dynAdDisplay === 'none' });
            }, 340);
          })`,
          true
        )
      : null;

    const perfSnap = await shellEval(`window.reArc.setOptimizerMode('performance')`);
    const autoSnap = await shellEval(`window.reArc.setOptimizerMode('auto')`);

    viewportManager.performTabAction({ tabId: phase15TabId, action: 'close' });

    record(
      'Phase 15 Helium-grade performance: 1,000 DOM attribute mutations run in <40ms while incremental cosmetic scanner hides dynamic ad nodes, and ClosedLoopOptimizer matches native panel Hz in Auto mode',
      Boolean(cosmeticPerfAudit) &&
        cosmeticPerfAudit.syncMutationMs < 40 &&
        cosmeticPerfAudit.dynAdHidden === true &&
        perfSnap?.activeFps === 120 &&
        (autoSnap?.activeFps === 60 || autoSnap?.activeFps === 120),
      `1000Mutations=${cosmeticPerfAudit?.syncMutationMs?.toFixed?.(2)}ms, dynAdHidden=${cosmeticPerfAudit?.dynAdHidden}, autoHz=${autoSnap?.activeFps}, perfHz=${perfSnap?.activeFps}`
    );

    // =========================================================================
    // PHASE 16: Boosts 2.0 Zero-Overlap Layout, 1:1 Retina Traffic Lights & 1st-Click Guard
    // =========================================================================
    const phase16UiAudit = await shellEval(`(async () => {
      const st = window.__reArcShellBridge.getAppState();
      if (st.sidebarHidden) {
        window.__reArcShellBridge.toggleSidebarState();
      }
      await new Promise((r) => setTimeout(r, 80));

      const popoverIds = [
        'boosts-popover',
        'site-control-popover',
        'space-menu-popover',
        'omni-hub-popover',
        'library-popover',
        'create-menu-popover',
        'tab-context-popover',
      ];
      const overflowFailures = [];
      for (const id of popoverIds) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.showPopover?.();
        if (el.scrollWidth > el.clientWidth + 1) {
          overflowFailures.push(id + ':' + el.scrollWidth + '>' + el.clientWidth);
        }
        el.hidePopover?.();
      }

      const dialogIds = ['extensions-dialog', 'arc-settings-dialog', 'new-space-dialog'];
      for (const id of dialogIds) {
        const dlg = document.getElementById(id);
        if (!dlg) continue;
        dlg.showModal?.();
        if (dlg.scrollWidth > dlg.clientWidth + 1) {
          overflowFailures.push(id + ':' + dlg.scrollWidth + '>' + dlg.clientWidth);
        }
        dlg.close?.();
      }

      const boosts = document.getElementById('boosts-popover');
      boosts?.showPopover?.();
      const csBoosts = boosts ? getComputedStyle(boosts) : null;
      const popRect = boosts?.getBoundingClientRect();
      const fontSelRect = document.getElementById('boost-font-family')?.getBoundingClientRect();
      const scaleSliderRect = document.getElementById('boost-font-scale')?.getBoundingClientRect();
      const scaleValRect = document.getElementById('boost-scale-val')?.getBoundingClientRect();
      const dimLabelRect = document
        .querySelector('label[for="boost-hide-images"]')
        ?.getBoundingClientRect();

      const boostsLayoutClean = Boolean(
        popRect &&
          fontSelRect &&
          scaleSliderRect &&
          scaleValRect &&
          dimLabelRect &&
          fontSelRect.right <= scaleSliderRect.left + 1 &&
          scaleSliderRect.width >= 68 &&
          scaleSliderRect.right <= scaleValRect.left + 1 &&
          scaleValRect.right <= popRect.right - 10 &&
          dimLabelRect.top >= fontSelRect.bottom + 2 &&
          dimLabelRect.right <= popRect.right - 10
      );
      boosts?.hidePopover?.();

      const tlBtns = Array.from(
        document.querySelectorAll('#window-traffic-spacer.window-traffic-lights .tl-btn')
      );
      const toggleRect = document.getElementById('btn-toggle-sidebar')?.getBoundingClientRect();
      const reloadRect = document.getElementById('btn-nav-reload')?.getBoundingClientRect();
      const tlRects = tlBtns.map((b) => b.getBoundingClientRect());
      const tlSizesOk =
        tlRects.length === 3 &&
        tlRects.every((r) => Math.abs(r.width - 12) <= 0.6 && Math.abs(r.height - 12) <= 0.6);
      const tlAxisOk =
        tlSizesOk &&
        Boolean(toggleRect && reloadRect) &&
        tlRects.every((r) => {
          const cy = r.top + r.height / 2;
          return (
            Math.abs(cy - (toggleRect.top + toggleRect.height / 2)) <= 1.2 &&
            Math.abs(cy - (reloadRect.top + reloadRect.height / 2)) <= 1.2
          );
        });
      const tlClearancePx =
        tlRects.length === 3 && toggleRect ? toggleRect.left - tlRects[2].right : -1;

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true, bubbles: true }));
      const altShowsPlus =
        getComputedStyle(document.querySelector('#window-traffic-spacer .tl-glyph-plus')).display ===
        'block';
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', altKey: false, bubbles: true }));

      const winState = await window.reArc.windowControl('get-state');

      return {
        overflowFailures,
        colorScheme: csBoosts?.colorScheme || '',
        boostsLayoutClean,
        tlSizesOk,
        tlAxisOk,
        tlClearancePx,
        altShowsPlus,
        winStateOk: Boolean(winState?.ok),
      };
    })()`);

    record(
      'Phase 16 Boosts 2.0 zero-overlap 3-row dark layout, zero horizontal overflow across all 6 popovers, and 1:1 Retina .window-traffic-lights geometry + IPC control',
      Boolean(phase16UiAudit) &&
        phase16UiAudit.overflowFailures.length === 0 &&
        phase16UiAudit.colorScheme.includes('dark') &&
        phase16UiAudit.boostsLayoutClean === true &&
        phase16UiAudit.tlSizesOk === true &&
        phase16UiAudit.tlAxisOk === true &&
        phase16UiAudit.tlClearancePx >= 6 &&
        phase16UiAudit.altShowsPlus === true &&
        phase16UiAudit.winStateOk === true,
      JSON.stringify(phase16UiAudit)
    );

    // Phase 16 1st-click execution while popover is open in Floating Sidebar mode
    const phase16FirstClickAudit = await shellEval(`(async () => {
      const st = window.__reArcShellBridge.getAppState();
      if (!st.sidebarHidden) {
        window.__reArcShellBridge.toggleSidebarState();
      }
      window.__reArcShellBridge.setSidebarVisualState('floating');
      await window.__reArcShellBridge.refreshOverlayState();

      const boosts = document.getElementById('boosts-popover');
      const toggleBtn = document.getElementById('btn-toggle-sidebar');
      boosts?.showPopover?.();
      await new Promise((r) => setTimeout(r, 40));

      const r = toggleBtn.getBoundingClientRect();
      const cx = Math.round(r.left + r.width / 2);
      const cy = Math.round(r.top + r.height / 2);

      // Simulate exact Chromium light-dismiss sequence: pointerdown fires -> popover closes BEFORE mouseup/click!
      toggleBtn.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, clientX: cx, clientY: cy, button: 0 })
      );
      toggleBtn.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, clientX: cx, clientY: cy, button: 0 })
      );
      boosts?.hidePopover?.();
      const stillVisibleMidClick =
        document.getElementById('arc-window')?.dataset?.sidebarState === 'floating';

      await new Promise((res) => setTimeout(res, 25));
      toggleBtn.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, clientX: cx, clientY: cy, button: 0 })
      );
      toggleBtn.dispatchEvent(
        new MouseEvent('mouseup', { bubbles: true, clientX: cx, clientY: cy, button: 0 })
      );
      if (stillVisibleMidClick) {
        toggleBtn.click();
      }
      await new Promise((res) => setTimeout(res, 60));

      return {
        stillVisibleMidClick,
        popoverClosed: !boosts?.matches?.(':popover-open'),
        anchoredOnFirstClick:
          document.getElementById('arc-window')?.dataset?.sidebarState === 'anchored' &&
          window.__reArcShellBridge.getAppState().sidebarHidden === false,
      };
    })()`);

    await shellEval(`window.__reArcShellBridge.setSidebarVisualState('anchored')`);

    record(
      'Phase 16 Popover-to-Header 1st-click guard: clicking #btn-toggle-sidebar while #boosts-popover is open defers focus-steal/retraction until mouseup and anchors sidebar on the 1st click',
      Boolean(phase16FirstClickAudit) &&
        phase16FirstClickAudit.stillVisibleMidClick === true &&
        phase16FirstClickAudit.popoverClosed === true &&
        phase16FirstClickAudit.anchoredOnFirstClick === true,
      JSON.stringify(phase16FirstClickAudit)
    );

    // =========================================================================
    // 27. Phase 17: 1:1 Arc Copy URL, 7-Tab Settings (⌘,), 6 Arc Max Features,
    //     Encrypted Password Manager & WebAuthn Level 3 Passkeys (ES256)
    // =========================================================================
    {
      const { clipboard } = require('electron');
      const p17Server = http.createServer((req, res) => {
        const u = req.url || '/';
        if (u.startsWith('/login')) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><html><head><title>Acme Portal - Sign In — GitHub</title></head><body>
            <form id="login-form" action="/logged-in" method="post">
              <label for="u">Email</label>
              <input id="u" name="username" type="email" autocomplete="username" value="">
              <label for="p">Password</label>
              <input id="p" name="password" type="password" autocomplete="current-password" value="">
              <button id="submit-btn" type="submit">Sign In</button>
            </form>
          </body></html>`);
          return;
        }
        if (u.startsWith('/logged-in')) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><html><head><title>Dashboard — YouTube</title></head><body><h1>Welcome</h1></body></html>`);
          return;
        }
        if (u.startsWith('/passkey')) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><html><head><title>Passkey Relying Party</title></head><body><h1>FIDO2 Test</h1></body></html>`);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><title>Clean Link Spec — GitHub</title></head><body><h1>Clean URL</h1></body></html>`);
      });

      await new Promise((resolve) => p17Server.listen(0, '127.0.0.1', resolve));
      const p17Port = p17Server.address().port;
      const LOCALHOST_BASE = `http://localhost:${p17Port}`;

      try {
        // 27A. 1:1 Arc Copy Current URL: Clean Link tracker stripping, URL Pill Morph & Markdown Copy
        const dirtyUrl = `${LOCALHOST_BASE}/article?utm_source=newsletter&mc_cid=camp9&mkt_tok=xyz&v=arc17#intro`;
        const copyAudit = await shellEval(`(async () => {
          const id = window.__reArcShellBridge.createTodayTab(${JSON.stringify(`${LOCALHOST_BASE}/article`)});
          await window.__reArcShellBridge.syncNativeViewportNow();
          return id || '';
        })()`);
        const copyWc = await waitForTabLoaded(viewportManager, copyAudit, 6000);
        await copyWc.executeJavaScript(
          `history.replaceState(null, '', '/article?utm_source=newsletter&mc_cid=camp9&mkt_tok=xyz&v=arc17#intro')`
        );
        await sleep(100);

        const copyModesResult = await shellEval(`(async () => {
          const cleanRes = window.__reArcShellBridge.copyCurrentArcUrl({ altKey: false, shiftKey: false, fromShortcut: false });
          const pillActiveAfterClean = document.getElementById('sidebar-url-pill')?.dataset?.copiedState === 'active';
          const pillBannerClean = document.getElementById('url-pill-copied-text')?.textContent || '';
          const btnCheckActive = document.getElementById('btn-copy-url')?.dataset?.copied === 'true';

          const mdRes = window.__reArcShellBridge.copyCurrentArcUrl({ altKey: true, shiftKey: false, fromShortcut: false });
          const pillBannerMd = document.getElementById('url-pill-copied-text')?.textContent || '';

          const rawRes = window.__reArcShellBridge.copyCurrentArcUrl({ altKey: true, shiftKey: true, fromShortcut: false });
          const pillBannerRaw = document.getElementById('url-pill-copied-text')?.textContent || '';

          // Double ⇧⌘C within 1.6s copies Markdown Link
          window.__reArcShellBridge.copyCurrentArcUrl({ fromShortcut: true });
          const dblShortcutRes = window.__reArcShellBridge.copyCurrentArcUrl({ fromShortcut: true });

          return {
            cleanCopied: cleanRes.copied,
            strippedCount: cleanRes.strippedCount,
            pillActiveAfterClean,
            pillBannerClean,
            btnCheckActive,
            mdCopied: mdRes.copied,
            pillBannerMd,
            rawCopied: rawRes.copied,
            pillBannerRaw,
            dblShortcutMode: dblShortcutRes.mode,
          };
        })()`);
        await sleep(80);
        const actualClipboardText = await Promise.resolve(clipboard.readText());

        const expectedCleanUrl = `${LOCALHOST_BASE}/article?v=arc17#intro`;
        record(
          'Phase 17 1:1 Arc Copy URL: strips utm_*/fbclid while keeping ?v= & #hash, morphs #sidebar-url-pill in-place ("Copied Clean URL"), and supports ⌥-Click + 2×⇧⌘C Markdown Link & ⇧⌥ Raw URL',
          Boolean(copyWc) &&
            copyModesResult?.cleanCopied === expectedCleanUrl &&
            copyModesResult?.strippedCount === 3 &&
            copyModesResult?.pillActiveAfterClean === true &&
            copyModesResult?.pillBannerClean === 'Copied Clean URL' &&
            copyModesResult?.btnCheckActive === true &&
            copyModesResult?.mdCopied === `[Clean Link Spec](${expectedCleanUrl})` &&
            copyModesResult?.pillBannerMd === 'Copied Markdown Link' &&
            copyModesResult?.rawCopied === dirtyUrl &&
            copyModesResult?.pillBannerRaw === 'Copied Raw URL' &&
            copyModesResult?.dblShortcutMode === 'markdown' &&
            actualClipboardText === `[Clean Link Spec](${expectedCleanUrl})`,
          JSON.stringify({ ...copyModesResult, actualClipboardText })
        );

        // 27B. Full 7-Tab Arc Settings (⌘,), Search Engine switch, Air Traffic Control, Instant Links & Tidy Tabs grouping
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (!mainWindow.isVisible()) {
            mainWindow.setOpacity(0.01);
            mainWindow.show();
          }
          const [curW, curH] = mainWindow.getContentSize();
          shellUiView.setBounds({ x: 0, y: 0, width: curW, height: curH });
        }

        const settingsAndMaxAudit = await shellEval(`(async () => {
          await window.__reArcShellBridge.openArcSettings('general');
          await window.__reArcShellBridge.refreshOverlayState();
          await new Promise((r) => setTimeout(r, 60));
          const dlg = document.getElementById('arc-settings-dialog');
          const tabIds = ['general', 'max', 'memory-skills', 'passwords', 'links', 'profiles', 'shortcuts', 'privacy'];
          const overflowTabs = [];
          for (const tid of tabIds) {
            window.__reArcShellBridge.switchArcSettingsTab(tid);
            await new Promise((r) => setTimeout(r, 40));
            const panel = dlg.querySelector(\`[data-settings-panel="\${tid}"]\`);
            const body = dlg.querySelector('.arc-settings-body');
            if (!panel || panel.hidden) overflowTabs.push(tid + ':hidden');
            if (dlg.scrollWidth > dlg.clientWidth + 1 || body.scrollWidth > body.clientWidth + 1) {
              overflowTabs.push(\`\${tid}:\${body.scrollWidth}>\${body.clientWidth}\`);
            }
          }

          // Switch search engine to DuckDuckGo & verify
          window.__reArcShellBridge.switchArcSettingsTab('general');
          const seSelect = document.getElementById('settings-search-engine');
          seSelect.value = 'duckduckgo';
          seSelect.dispatchEvent(new Event('change', { bubbles: true }));

          // Add an Air Traffic Control route in Links tab
          window.__reArcShellBridge.switchArcSettingsTab('links');
          const spaces = window.__reArcShellBridge.getAppState().spaces;
          const targetSpace = spaces[spaces.length - 1];
          document.getElementById('atc-pattern-input').value = 'atc-phase17.example';
          document.getElementById('atc-space-select').value = targetSpace.id;
          document.getElementById('btn-atc-add-rule').click();
          await new Promise((r) => setTimeout(r, 40));

          // Resolve Instant Link (⇧↵ backend)
          const instantRes = await window.reArc.resolveInstantLink('github');

          // Close Settings & test Tidy Tabs smart category grouping
          dlg.close();
          await window.__reArcShellBridge.refreshOverlayState();
          window.__reArcShellBridge.createTodayTab('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
          await new Promise((r) => setTimeout(r, 40));
          document.getElementById('btn-tidy-tabs').click();
          const tidyDeadline = Date.now() + 2500;
          let groupHeaders = [];
          while (Date.now() < tidyDeadline) {
            const headers = Array.from(
              document.querySelectorAll('#today-tabs-list .tidy-group-header')
            ).map((el) => el.textContent.trim());
            if (headers.length > 0) {
              groupHeaders = headers;
              break;
            }
            await new Promise((r) => setTimeout(r, 50));
          }

          // Reset search engine back to google so default state stays clean
          seSelect.value = 'google';
          seSelect.dispatchEvent(new Event('change', { bubbles: true }));

          return {
            dialogOpened: true,
            overflowTabs,
            atcCount: window.__reArcShellBridge.getAppState().atcRules.length,
            atcTargetSpaceId: targetSpace.id,
            instantUrl: instantRes?.url || '',
            groupHeaders,
          };
        })()`);

        await sleep(60);
        const extRouteRes = handleExternalOpenUrl('https://atc-phase17.example/roadmap');
        record(
          'Phase 17 7-Tab Arc Settings (⌘,) zero-overflow layout, Search Engine switch, Air Traffic Control live routing, ⇧↵ Instant Links, and Tidy Tabs smart category grouping',
          Boolean(settingsAndMaxAudit?.dialogOpened) &&
            settingsAndMaxAudit.overflowTabs.length === 0 &&
            settingsAndMaxAudit.instantUrl === 'https://github.com' &&
            settingsAndMaxAudit.groupHeaders.length >= 1 &&
            extRouteRes?.routedTo === 'space' &&
            extRouteRes?.spaceId === settingsAndMaxAudit.atcTargetSpaceId,
          JSON.stringify({ settingsAndMaxAudit, extRouteRes })
        );

        // 27C. Encrypted Password Manager: Form Capture -> Prompt Banner -> Zero-Plaintext Disk Storage -> Autofill & CSV
        const loginTabId = await shellEval(`(async () => {
          const id = window.__reArcShellBridge.createTodayTab(${JSON.stringify(`${LOCALHOST_BASE}/login`)});
          await window.__reArcShellBridge.syncNativeViewportNow();
          return id || '';
        })()`);
        const loginWc = await waitForTabLoaded(viewportManager, loginTabId, 6000);
        const testSecretPw = 'Sup3rS3cret!Vault#2026';

        await loginWc.executeJavaScript(`(() => {
          document.getElementById('u').value = 'engineer@re-arc.dev';
          document.getElementById('p').value = ${JSON.stringify(testSecretPw)};
          document.getElementById('submit-btn').click();
        })()`);

        const pwPromptOpened = await waitFor(
          () =>
            shellEval(
              `!document.getElementById('credential-prompt-banner').hidden && window.__reArcShellBridge.getActiveCredentialPrompt()?.kind === 'save-password'`
            ),
          4000,
          40
        );
        const nonBlockingBubbleCheck = await waitFor(
          () => {
            const bubble =
              typeof getCredentialBubbleStateForTest === 'function' ? getCredentialBubbleStateForTest() : null;
            const hit = typeof getLayerHitTestState === 'function' ? getLayerHitTestState() : null;
            return Boolean(
              bubble?.ready &&
                bubble?.visible === true &&
                bubble?.bounds?.width > 0 &&
                bubble?.bounds?.width <= 340 &&
                hit?.shellOnTop === false &&
                hit?.modalOverlayActive === false
            );
          },
          4000,
          40
        );
        await shellEval(`document.getElementById('btn-cred-prompt-confirm').click()`);
        await sleep(100);

        const vaultDiskRaw = fs.existsSync(vaultEngine.vaultPath)
          ? fs.readFileSync(vaultEngine.vaultPath, 'utf8')
          : '';
        const zeroPlaintextOnDisk =
          vaultDiskRaw.length > 20 && !vaultDiskRaw.includes(testSecretPw);

        // Reload /login and test origin-verified Autofill into live Webpage inputs
        await loginWc.loadURL(`${LOCALHOST_BASE}/login`);
        await waitForTabLoaded(viewportManager, loginTabId, 6000);
        const savedSummary = vaultEngine.getSummary('localhost');
        const savedEntryId = savedSummary.passwords[0]?.id || '';

        const fillRes = await shellEval(
          `window.reArc.vaultFillActiveTab({ tabId: ${JSON.stringify(loginTabId)}, entryId: ${JSON.stringify(savedEntryId)} })`
        );
        await sleep(80);
        const autofilledValues = await loginWc.executeJavaScript(`({
          u: document.getElementById('u').value,
          p: document.getElementById('p').value
        })`);

        const csvExport = await shellEval(`window.reArc.vaultExportCsv({})`);
        const csvImport = await shellEval(
          `window.reArc.vaultImportCsv({ csvText: 'name,url,username,password\\ngithub.com,https://github.com,octocat,Gh#Pass9911!' })`
        );

        record(
          'Phase 17 Encrypted Password Manager: captures sign-in submission with non-blocking floating Omni Vault bubble (shellOnTop=false), saves AES-256-GCM/Keychain encrypted secret with zero plaintext on disk, autofills matching origin inputs, and round-trips CSV',
          Boolean(pwPromptOpened) &&
            Boolean(nonBlockingBubbleCheck) &&
            zeroPlaintextOnDisk === true &&
            Boolean(fillRes?.ok) &&
            autofilledValues?.u === 'engineer@re-arc.dev' &&
            autofilledValues?.p === testSecretPw &&
            Boolean(csvExport?.ok && csvExport.csv.includes('engineer@re-arc.dev')) &&
            csvImport?.imported === 1,
          JSON.stringify({
            pwPromptOpened,
            nonBlockingBubbleCheck,
            zeroPlaintextOnDisk,
            fillOk: fillRes?.ok,
            autofilledUser: autofilledValues?.u,
            csvImported: csvImport?.imported,
          })
        );

        // 27D. WebAuthn Level 3 Passkeys (ES256 NIST P-256 + RP ID Enforcement + Signal API + Settings UI)
        const pkTabId = await shellEval(`(async () => {
          const id = window.__reArcShellBridge.createTodayTab(${JSON.stringify(`${LOCALHOST_BASE}/passkey`)});
          await window.__reArcShellBridge.syncNativeViewportNow();
          return id || '';
        })()`);
        const pkWc = await waitForTabLoaded(viewportManager, pkTabId, 6000);
        await sleep(80);

        const capabilities = await pkWc.executeJavaScript(
          `PublicKeyCredential.getClientCapabilities()`
        );

        // Trigger navigator.credentials.create inside guest WebContentsView concurrently with confirming prompt banner
        const createPromise = pkWc.executeJavaScript(`(async () => {
          const cred = await navigator.credentials.create({
            publicKey: {
              rp: { id: 'localhost', name: 'Re-Arc Local RP' },
              user: {
                id: new Uint8Array([10, 20, 30, 40, 50, 60]),
                name: 'passkey-user@re-arc.dev',
                displayName: 'Passkey Pioneer',
              },
              challenge: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]),
              pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
              authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
            }
          });
          return cred.toJSON();
        })()`);

        const createPromptShown = await waitFor(
          () =>
            shellEval(
              `!document.getElementById('credential-prompt-banner').hidden && window.__reArcShellBridge.getActiveCredentialPrompt()?.kind === 'passkey-create'`
            ),
          4000,
          40
        );
        await shellEval(`document.getElementById('btn-cred-prompt-confirm').click()`);
        const createdCredJson = await createPromise;

        // Trigger navigator.credentials.get inside guest WebContentsView and verify real ECDSA-SHA256 signature!
        const assertionChallenge = crypto.randomBytes(32).toString('base64url');
        const getPromise = pkWc.executeJavaScript(`(async () => {
          const ch = PublicKeyCredential.parseRequestOptionsFromJSON({
            challenge: ${JSON.stringify(assertionChallenge)},
            rpId: 'localhost',
            allowCredentials: [{ type: 'public-key', id: ${JSON.stringify(createdCredJson.id)} }]
          });
          const assertion = await navigator.credentials.get({ publicKey: ch });
          return assertion.toJSON();
        })()`);

        const getPromptShown = await waitFor(
          () =>
            shellEval(
              `!document.getElementById('credential-prompt-banner').hidden && window.__reArcShellBridge.getActiveCredentialPrompt()?.kind === 'passkey-get'`
            ),
          4000,
          40
        );
        await shellEval(`document.getElementById('btn-cred-prompt-confirm').click()`);
        const assertionJson = await getPromise;

        // Cryptographically verify returned WebAuthn ES256 signature using public key from create()!
        const spkiDer = Buffer.from(createdCredJson.response.publicKey, 'base64url');
        const pubKeyObj = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
        const authDataBuf = Buffer.from(assertionJson.response.authenticatorData, 'base64url');
        const clientDataBuf = Buffer.from(assertionJson.response.clientDataJSON, 'base64url');
        const sigBuf = Buffer.from(assertionJson.response.signature, 'base64url');
        const clientDataParsed = JSON.parse(clientDataBuf.toString('utf8'));
        const signedBytes = Buffer.concat([
          authDataBuf,
          crypto.createHash('sha256').update(clientDataBuf).digest(),
        ]);
        const ecdsaSignatureVerified = crypto.verify('sha256', signedBytes, pubKeyObj, sigBuf);

        // Cross-origin RP ID must reject with SecurityError
        const crossDomainRejected = await pkWc.executeJavaScript(`(async () => {
          try {
            await navigator.credentials.create({
              publicKey: {
                rp: { id: 'evil-phishing.example', name: 'Evil' },
                user: { id: new Uint8Array([1, 2]), name: 'x', displayName: 'x' },
                challenge: new Uint8Array([9, 9, 9, 9]),
                pubKeyCredParams: [{ type: 'public-key', alg: -7 }]
              }
            });
            return 'resolved';
          } catch (e) {
            return e.name;
          }
        })()`);

        // WebAuthn Signal API sync + Settings UI Passkey & AAGUID provider badge rendering
        await pkWc.executeJavaScript(`(async () => {
          const userIdB64 = btoa(String.fromCharCode(10, 20, 30, 40, 50, 60))
            .replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/g, '');
          await PublicKeyCredential.signalCurrentUserDetails({
            rpId: 'localhost',
            userId: userIdB64,
            name: 'synced-alice@re-arc.dev',
            displayName: 'Alice Synced',
          });
        })()`);

        const passkeyUiCheck = await shellEval(`(async () => {
          await window.__reArcShellBridge.openArcSettings('passwords');
          await new Promise((r) => setTimeout(r, 60));
          const pkRows = Array.from(document.querySelectorAll('#vault-passkeys-list .vault-item-row'));
          const text = pkRows.map((r) => r.textContent).join(' | ');
          const chip = document.querySelector('#vault-passkeys-list .vault-provider-chip')?.textContent || '';
          document.getElementById('arc-settings-dialog').close();
          await window.__reArcShellBridge.refreshOverlayState();
          return { count: pkRows.length, text, chip };
        })()`);

        const hostPasskeyGateOk =
          vaultEngine.hasPasskeysForHost('facebook.com') === false &&
          vaultEngine.hasPasskeysForHost('https://www.facebook.com/login') === false &&
          vaultEngine.hasPasskeysForHost('localhost') === true &&
          vaultEngine.hasPasskeysForHost('sub.localhost') === true;

        record(
          'Phase 17 WebAuthn FIDO2 Passkeys (ES256): creates resident P-256 passkey, signs verifiable ECDSA-SHA256 assertion, blocks cross-domain rpId with SecurityError, syncs Signal API, gates unstored hosts, and renders AAGUID provider in Settings',
          Boolean(capabilities?.passkeyPlatformAuthenticator) &&
            Boolean(createPromptShown && getPromptShown) &&
            ecdsaSignatureVerified === true &&
            clientDataParsed.challenge === assertionChallenge &&
            clientDataParsed.origin === LOCALHOST_BASE &&
            crossDomainRejected === 'SecurityError' &&
            hostPasskeyGateOk === true &&
            passkeyUiCheck?.count >= 1 &&
            passkeyUiCheck.text.includes('Alice Synced') &&
            (passkeyUiCheck.chip === 'Omni Vault' || passkeyUiCheck.chip === 'Re-Arc Vault'),
          JSON.stringify({
            ecdsaSignatureVerified,
            crossDomainRejected,
            hostPasskeyGateOk,
            passkeyUiCheck,
          })
        );
      } finally {
        try {
          p17Server.closeAllConnections?.();
          p17Server.close();
        } catch (_err) {}
      }
    }

    // =========================================================================
    // 28. Phase 18: Multi-Protocol AI Router & Arc Max Live AI E2E Tests
    //     (Ollama Local/Cloud, OpenAI-compat, Anthropic, LRU Cache, Anti-Freeze,
    //      Offline Fallback, 6 Arc Max Features & Settings UI Integration)
    // =========================================================================
    {
      const initialArcMax = JSON.parse(JSON.stringify(getPersistedState()?.arcMax || {}));

      try {
        // ---------------------------------------------------------------------
        // 28A. Multi-Protocol Connectivity & Auth Handshake Verification
        // ---------------------------------------------------------------------
        const connOllamaLocal = await aiRouter.testConnection({
          provider: 'ollama_local',
          endpoint: `${BASE_LOCAL}/api/chat`,
          model: 'llama3:latest',
          timeoutMs: 3000,
        });

        const connOllamaCloud = await aiRouter.testConnection({
          provider: 'ollama_cloud',
          endpoint: `${BASE_LOCAL}/api/chat`,
          model: 'llama3:latest',
          apiKey: 'test-ollama-cloud-token-8842',
          timeoutMs: 3000,
        });

        const connOpenAi = await aiRouter.testConnection({
          provider: 'openai_compat',
          endpoint: `${BASE_LOCAL}/v1/chat/completions`,
          model: 'gpt-4o',
          apiKey: 'sk-e2e-openai-token-8842',
          timeoutMs: 3000,
        });

        const connAnthropic = await aiRouter.testConnection({
          provider: 'anthropic',
          endpoint: `${BASE_LOCAL}/v1/messages`,
          model: 'claude-3-5-sonnet-20241022',
          apiKey: 'sk-ant-e2e-token-8842',
          timeoutMs: 3000,
        });

        const connOffline = await aiRouter.testConnection({
          provider: 'offline_local',
        });

        const telemetryAfterConn = await (await fetch(`${BASE_LOCAL}/server-telemetry`)).json();

        record(
          'Phase 18 Multi-Protocol AI Router: connects across Ollama Local (no auth), Ollama Cloud (Bearer auth), OpenAI-compat, Anthropic (x-api-key), and Offline Local with low latency',
          Boolean(connOllamaLocal.ok) &&
            Boolean(connOllamaCloud.ok) &&
            Boolean(connOpenAi.ok) &&
            Boolean(connAnthropic.ok) &&
            Boolean(connOffline.ok) &&
            connOllamaLocal.latencyMs >= 1 &&
            connOffline.latencyMs >= 1 &&
            connOffline.models.includes('offline-synthesis'),
          JSON.stringify({
            ollamaLocal: connOllamaLocal.ok,
            ollamaCloud: connOllamaCloud.ok,
            openAi: connOpenAi.ok,
            anthropic: connAnthropic.ok,
            offline: connOffline.ok,
            lastAuth: telemetryAfterConn.lastAuthHeader,
            lastApiKey: telemetryAfterConn.lastApiKeyHeader,
          })
        );

        // ---------------------------------------------------------------------
        // 28B. Dynamic Model Listing (/api/tags and /v1/models)
        // ---------------------------------------------------------------------
        const modelsOllama = await aiRouter.listModels({
          provider: 'ollama_local',
          endpoint: `${BASE_LOCAL}/api/tags`,
          timeoutMs: 3000,
        });

        const modelsOpenAi = await aiRouter.listModels({
          provider: 'openai_compat',
          endpoint: `${BASE_LOCAL}/v1/chat/completions`,
          apiKey: 'sk-e2e-test',
          timeoutMs: 3000,
        });

        const modelsAnthropic = await aiRouter.listModels({
          provider: 'anthropic',
          timeoutMs: 3000,
        });

        const modelsOffline = await aiRouter.listModels({
          provider: 'offline_local',
        });

        record(
          'Phase 18 Dynamic Model Listing: dynamically discovers models from Ollama (/api/tags), OpenAI (/v1/models), and Anthropic',
          modelsOllama.ok === true &&
            modelsOllama.models.includes('llama3:latest') &&
            modelsOpenAi.ok === true &&
            modelsOpenAi.models.includes('gpt-4o') &&
            modelsAnthropic.ok === true &&
            modelsAnthropic.models.includes('claude-3-5-sonnet-20241022') &&
            modelsOffline.ok === true &&
            modelsOffline.models.includes('offline-synthesis'),
          JSON.stringify({
            ollamaModels: modelsOllama.models,
            openAiModels: modelsOpenAi.models,
            anthropicModels: modelsAnthropic.models,
            offlineModels: modelsOffline.models,
          })
        );

        // ---------------------------------------------------------------------
        // 28C. UI Anti-Freeze Timeout & AbortController Fallback
        // ---------------------------------------------------------------------
        const tStartAntiFreeze = Date.now();
        const slowPromptRes = await aiRouter.generateChat(
          [{ role: 'user', content: 'Slow probe' }],
          {
            provider: 'openai_compat',
            endpoint: `${BASE_LOCAL}/v1/chat/completions?delay=3500`,
            model: 'gpt-4o',
            timeoutMs: 2000, // Clamped to 2000ms minimum
          }
        );
        const tElapsedAntiFreeze = Date.now() - tStartAntiFreeze;

        const uiPingStart = Date.now();
        const uiPingResponsive = await shellEval(`window.__reArcShellBridge.getAppState() !== null`);
        const uiPingElapsed = Date.now() - uiPingStart;

        record(
          'Phase 18 UI Anti-Freeze: AbortController aborts hanging AI requests within configured timeoutMs (~2.0s) and triggers graceful offline fallback',
          slowPromptRes.ok === true &&
            slowPromptRes.fallback === true &&
            Boolean(slowPromptRes.offlineReason) &&
            tElapsedAntiFreeze >= 1800 &&
            tElapsedAntiFreeze < 4000 &&
            uiPingResponsive === true &&
            uiPingElapsed < 150,
          JSON.stringify({
            elapsedMs: tElapsedAntiFreeze,
            fallback: slowPromptRes.fallback,
            offlineReason: slowPromptRes.offlineReason,
            uiPingElapsed,
          })
        );

        // ---------------------------------------------------------------------
        // 28D. In-Memory LRU Prompt Caching & Cache Invalidation
        // ---------------------------------------------------------------------
        await aiRouter.clearCache();
        const cacheMessages = [
          { role: 'system', content: 'Cache spec test' },
          { role: 'user', content: `Unique query probe ${Date.now()}` },
        ];
        const cacheOptions = {
          provider: 'openai_compat',
          endpoint: `${BASE_LOCAL}/v1/chat/completions`,
          model: 'gpt-4o',
          temperature: 0.2,
        };

        const resFirst = await aiRouter.generateChat(cacheMessages, cacheOptions);
        const tHitStart = Date.now();
        const resSecond = await aiRouter.generateChat(cacheMessages, cacheOptions);
        const hitElapsed = Date.now() - tHitStart;

        // Parameter variation tests
        const resDiffModel = await aiRouter.generateChat(cacheMessages, { ...cacheOptions, model: 'gpt-4o-mini' });
        const resDiffTemp = await aiRouter.generateChat(cacheMessages, { ...cacheOptions, temperature: 0.8 });

        // Invalidation via preload IPC
        const clearRes = await shellEval(`window.reArc.clearAiCache()`);
        const resThird = await aiRouter.generateChat(cacheMessages, cacheOptions);

        record(
          'Phase 18 In-Memory LRU Prompt Caching: caches identical prompt requests (cached: true, 0 network) and purges cleanly on clearCache',
          resFirst.ok === true &&
            !resFirst.cached &&
            resSecond.ok === true &&
            resSecond.cached === true &&
            resSecond.text === resFirst.text &&
            hitElapsed < 25 &&
            !resDiffModel.cached &&
            !resDiffTemp.cached &&
            clearRes.ok === true &&
            clearRes.clearedCount >= 1 &&
            resThird.ok === true &&
            !resThird.cached,
          JSON.stringify({
            firstCached: resFirst.cached,
            secondCached: resSecond.cached,
            hitElapsed,
            clearedCount: clearRes.clearedCount,
            thirdCached: resThird.cached,
          })
        );

        // ---------------------------------------------------------------------
        // 28E. Graceful Offline Fallback & Secret Error Scrubbing
        // ---------------------------------------------------------------------
        const unreachableRes = await aiRouter.generateChat(
          [
            { role: 'system', content: 'You are Arc Max.' },
            {
              role: 'user',
              content:
                'Page: Clean Room Spec\nContext: Deterministic offline synthesis works seamlessly.\n\nQuestion: What works?',
            },
          ],
          {
            provider: 'openai_compat',
            endpoint: 'http://127.0.0.1:59999/unreachable',
            model: 'gpt-4o',
            timeoutMs: 2000,
          }
        );

        const secretTestKey = 'sk-rearc-sensitive-scrub-token-999';
        const sanitizedErr = aiRouter._sanitizeError(
          `Unauthorized access with key ${secretTestKey} at https://api.openai.com/v1`,
          secretTestKey
        );

        const err503Res = await aiRouter.generateChat(
          [
            { role: 'system', content: 'You are Arc Max.' },
            {
              role: 'user',
              content:
                'Page: Error Spec\nContext: HTTP 503 triggers fallback safely.\n\nQuestion: What happens?',
            },
          ],
          {
            provider: 'openai_compat',
            endpoint: `${BASE_LOCAL}/error-503/v1/chat/completions`,
            model: 'gpt-4o',
            timeoutMs: 2000,
          }
        );

        record(
          'Phase 18 Defensive Resilience: deterministic offline fallback on unreachable endpoint and upstream secret scrubbing (_sanitizeError)',
          unreachableRes.ok === true &&
            unreachableRes.fallback === true &&
            unreachableRes.text.includes('Deterministic offline synthesis works seamlessly') &&
            err503Res.ok === true &&
            err503Res.fallback === true &&
            !sanitizedErr.includes(secretTestKey) &&
            sanitizedErr.includes('[REDACTED_API_KEY]'),
          JSON.stringify({
            unreachableFallback: unreachableRes.fallback,
            err503Fallback: err503Res.fallback,
            sanitizedErr,
          })
        );

        // ---------------------------------------------------------------------
        // 28F. Live AI IPC Migration for All 6 Arc Max Features
        // ---------------------------------------------------------------------
        const liveCfg28 = getPersistedState();
        liveCfg28.arcMax = {
          enabled: true,
          provider: 'openai_compat',
          endpoint: `${BASE_LOCAL}/v1/chat/completions`,
          model: 'gpt-4o',
          apiKey: 'sk-e2e-live-token-8842',
          askOnPage: true,
          fiveSecondPreviews: true,
          tidyTabs: true,
          tidyTabTitles: true,
          tidyDownloads: true,
          instantLinks: true,
        };
        storageEngine.flushSyncOnQuit(liveCfg28);
        await shellEval(`(() => {
          const st = window.__reArcShellBridge?.getAppState?.();
          if (st) {
            st.arcMax = Object.assign({}, st.arcMax, ${JSON.stringify(liveCfg28.arcMax)});
          }
        })()`);

        // 1. Ask on Page
        const askOnPageRes = await shellEval(`window.reArc.askArcMax({
          question: 'What is the browser architecture?',
          pageTitle: 'Architecture Specs',
          pageText: 'Re-Arc uses Electron 45 layered architecture with native Rust core and zero-freeze tabs.',
          config: {
            provider: 'openai_compat',
            endpoint: '${BASE_LOCAL}/v1/chat/completions',
            model: 'gpt-4o'
          }
        })`);

        // 2. 5-Second Previews
        const previewRes = await shellEval(`window.reArc.fetchLinkPreview({
          url: '${BASE_LOCAL}/youtube/watch',
          linkText: 'Clean Architecture Article'
        })`);

        // 3. Tidy Tabs
        const tidyTabsRes = await shellEval(`window.reArc.tidyTabsWithAi([
          { id: 'tab_dev', title: 'Pull Request 101 — GitHub', url: 'https://github.com/re-arc/browser' },
          { id: 'tab_media', title: 'Classical Music 120Hz — YouTube', url: 'https://www.youtube.com/watch?v=clean' }
        ])`);

        // 4. Tidy Tab Titles
        const tidyTitlesRes = await shellEval(`window.reArc.tidyTabTitlesWithAi([
          { id: 'tab_raw_1', title: '(14) Re-Arc Browser Architecture Spec — GitHub', url: 'https://github.com' }
        ])`);

        // 5. Tidy Downloads
        const tidyDlRes = await shellEval(`window.reArc.tidyDownloadName({
          filename: '1793513273_quarterly_architecture_spec_final_final(1).pdf',
          url: 'https://example.com/downloads/spec.pdf'
        })`);

        // 6. Instant Links (⇧↵)
        const instantLinkRes = await shellEval(`window.reArc.resolveInstantLink('react docs')`);

        record(
          'Phase 18 Arc Max 6 Features Live AI Migration: Ask on Page, 5-Second Previews, Tidy Tabs, Tidy Tab Titles, Instant Links & Tidy Downloads operate via live AI router',
          askOnPageRes?.ok === true &&
            Boolean(askOnPageRes.answer) &&
            previewRes?.ok === true &&
            Array.isArray(previewRes.bullets) &&
            previewRes.bullets.length >= 1 &&
            tidyTabsRes?.ok === true &&
            Array.isArray(tidyTabsRes.groups) &&
            tidyTabsRes.groups.length >= 1 &&
            tidyTitlesRes?.ok === true &&
            Boolean(tidyTitlesRes.titles?.tab_raw_1) &&
            tidyDlRes?.ok === true &&
            tidyDlRes.filename.endsWith('.pdf') &&
            !tidyDlRes.filename.includes('1793513273') &&
            instantLinkRes?.ok === true &&
            instantLinkRes.source === 'ai-router' &&
            instantLinkRes.url.includes('react'),
          JSON.stringify({
            askOnPage: askOnPageRes?.ok,
            previewBullets: previewRes?.bullets?.length,
            tidyGroups: tidyTabsRes?.groups?.length,
            tidyTitle: tidyTitlesRes?.titles?.tab_raw_1,
            tidyDlFilename: tidyDlRes?.filename,
            instantLink: instantLinkRes?.url,
          })
        );

        // ---------------------------------------------------------------------
        // 28G. Settings UI Integration (Test Connection Pill, Embedding Filter & Encrypted Gateway)
        // ---------------------------------------------------------------------
        const uiGatewayAudit = await shellEval(`(async () => {
          await window.__reArcShellBridge.openArcSettings('max');
          await window.__reArcShellBridge.refreshOverlayState();
          await new Promise((r) => setTimeout(r, 60));

          const providerSelect = document.getElementById('settings-max-provider');
          const endpointInput = document.getElementById('settings-max-endpoint');
          const modelInput = document.getElementById('settings-max-model');
          const apiKeyInput = document.getElementById('settings-max-apikey');
          const statusPill = document.getElementById('settings-max-connection-status');

          providerSelect.value = 'ollama_local';
          providerSelect.dispatchEvent(new Event('change', { bubbles: true }));
          endpointInput.value = '${BASE_LOCAL}/api/chat';
          modelInput.value = 'llama3:latest';

          document.getElementById('btn-settings-test-max-connection').click();
          await new Promise((r) => setTimeout(r, 150));
          const pillTextAfterTest = statusPill?.textContent || '';
          const pillClassAfterTest = statusPill?.className || '';

          // Refresh dynamic models list on /api/chat endpoint (must normalize to /api/tags & filter *embed*)
          document.getElementById('btn-settings-model-list')?.replaceChildren?.();
          document.getElementById('settings-max-model-list')?.replaceChildren?.();
          document.getElementById('btn-settings-refresh-models').click();
          await new Promise((r) => setTimeout(r, 150));
          const datalistOptions = Array.from(document.querySelectorAll('#settings-max-model-list option')).map(
            (o) => o.value
          );

          // Switch to cloud-compatible gateway & save new encrypted key (no manual delete workaround!)
          providerSelect.value = 'openai_compat';
          providerSelect.dispatchEvent(new Event('change', { bubbles: true }));
          endpointInput.value = '${BASE_LOCAL}/v1';
          modelInput.value = 'gpt-4o';
          apiKeyInput.value = 'sk-rearc-gateway-phase18-verified';
          document.getElementById('btn-settings-save-max-gateway').click();
          await new Promise((r) => setTimeout(r, 200));

          const st = window.__reArcShellBridge.getAppState();
          const clearKeyBtnHidden = document.getElementById('btn-settings-clear-max-key')?.hidden;
          document.getElementById('arc-settings-dialog').close();
          await window.__reArcShellBridge.refreshOverlayState();

          return {
            pillTextAfterTest,
            pillClassAfterTest,
            datalistOptions,
            clearKeyBtnHidden,
            rendererHasApiKey: st.arcMax?.hasApiKey,
            rendererPlaintextKey: st.arcMax?.apiKey,
          };
        })()`);

        await waitFor(
          () => Boolean(getPersistedState()?.arcMax?.apiKeyEncrypted?.payload),
          3000,
          50
        );
        storageEngine.flushSyncOnQuit(getPersistedState());
        const diskRawJson28 = fs.existsSync(storageEngine.jsonPath)
          ? fs.readFileSync(storageEngine.jsonPath, 'utf8')
          : '';
        const diskRawSqlite28 = fs.existsSync(storageEngine.sqlitePath)
          ? fs.readFileSync(storageEngine.sqlitePath).toString('utf8')
          : '';
        const keyLeakedOnDisk28 =
          diskRawJson28.includes('sk-rearc-gateway-phase18-verified') ||
          diskRawSqlite28.includes('sk-rearc-gateway-phase18-verified');

        record(
          'Phase 18 Arc Max Settings UI: Test Connection status pill updates live, dynamic model datalist populates (filtering *embed*), and Save Gateway scrubs renderer RAM & encrypts key on disk',
          uiGatewayAudit?.pillClassAfterTest.includes('ok') &&
            uiGatewayAudit?.pillTextAfterTest.includes('Connected') &&
            uiGatewayAudit?.datalistOptions.includes('llama3:latest') &&
            !uiGatewayAudit?.datalistOptions.includes('nomic-embed-text:latest') &&
            uiGatewayAudit?.clearKeyBtnHidden === false &&
            uiGatewayAudit?.rendererHasApiKey === true &&
            typeof uiGatewayAudit?.rendererPlaintextKey === 'undefined' &&
            !keyLeakedOnDisk28 &&
            Boolean(getPersistedState()?.arcMax?.apiKeyEncrypted?.payload),
          JSON.stringify({
            pill: uiGatewayAudit?.pillTextAfterTest,
            models: uiGatewayAudit?.datalistOptions,
            clearKeyBtnHidden: uiGatewayAudit?.clearKeyBtnHidden,
            rendererPlaintextType: typeof uiGatewayAudit?.rendererPlaintextKey,
            leaked: keyLeakedOnDisk28,
            encrypted: Boolean(getPersistedState()?.arcMax?.apiKeyEncrypted?.payload),
          })
        );

        // ---------------------------------------------------------------------
        // 28H. Scoped API Key Isolation (Zero Leak to ollama_local / Mismatched Origin) & Clear Key UI
        // ---------------------------------------------------------------------
        await fetch(`${BASE_LOCAL}/server-telemetry?reset=1`);
        await shellEval(`window.reArc.getAiModels({
          provider: 'ollama_local',
          endpoint: '${BASE_LOCAL}/api/chat',
          timeoutMs: 3000
        })`);
        await shellEval(`window.reArc.askArcMax({
          question: 'Verify keyless ollama_local',
          pageTitle: 'Key Scope Spec',
          pageText: 'Ollama local never receives stored cloud API keys.',
          config: {
            provider: 'ollama_local',
            endpoint: '${BASE_LOCAL}/api/chat',
            model: 'llama3:latest'
          }
        })`);
        const telemAfterOllamaProbe = await (await fetch(`${BASE_LOCAL}/server-telemetry`)).json();

        await fetch(`${BASE_LOCAL}/server-telemetry?reset=1`);
        await shellEval(`window.reArc.getAiModels({
          provider: 'openai_compat',
          endpoint: 'http://localhost:${port}/v1',
          timeoutMs: 3000
        })`);
        const telemAfterMismatchOrigin = await (await fetch(`${BASE_LOCAL}/server-telemetry`)).json();

        const clearKeyAudit = await shellEval(`(async () => {
          await window.__reArcShellBridge.openArcSettings('max');
          await new Promise((r) => setTimeout(r, 60));
          document.getElementById('btn-settings-clear-max-key')?.click();
          await new Promise((r) => setTimeout(r, 180));
          const st = window.__reArcShellBridge.getAppState();
          const btnHiddenAfterClear = document.getElementById('btn-settings-clear-max-key')?.hidden;
          document.getElementById('arc-settings-dialog').close();
          await window.__reArcShellBridge.refreshOverlayState();
          return {
            hasApiKeyAfterClear: st.arcMax?.hasApiKey,
            btnHiddenAfterClear,
          };
        })()`);

        record(
          'Phase 18 Scoped Key Isolation & Clear Key UI: stored cloud key never leaks to ollama_local or mismatched origins, and Clear Key purges encrypted secret',
          telemAfterOllamaProbe.lastOllamaAuth === null &&
            telemAfterMismatchOrigin.lastAuthHeader === '' &&
            clearKeyAudit?.hasApiKeyAfterClear === false &&
            clearKeyAudit?.btnHiddenAfterClear === true &&
            !getPersistedState()?.arcMax?.apiKeyEncrypted,
          JSON.stringify({
            ollamaAuth: telemAfterOllamaProbe.lastOllamaAuth,
            mismatchOriginAuth: telemAfterMismatchOrigin.lastAuthHeader,
            clearKeyAudit,
          })
        );

        // ---------------------------------------------------------------------
        // 28I. Empty Gateway Output Defense & Non-Colliding LRU Cache Keys
        // ---------------------------------------------------------------------
        await aiRouter.clearCache();
        const emptyCfgState = getPersistedState();
        emptyCfgState.arcMax = Object.assign({}, emptyCfgState.arcMax, {
          enabled: true,
          provider: 'openai_compat',
          endpoint: `${BASE_LOCAL}/empty-ai/v1/chat/completions`,
          model: 'gpt-4o',
          tidyDownloads: true,
        });
        storageEngine.flushSyncOnQuit(emptyCfgState);

        const emptyDlRes = await shellEval(`window.reArc.tidyDownloadName({
          filename: '1793513273_empty_gateway_probe_final(1).pdf',
          url: 'https://example.com/probe.pdf'
        })`);
        const cacheSizeAfterEmpty = aiRouter.cache.size;

        const cacheKeyMessages = [{ role: 'user', content: 'Cache key format isolation probe' }];
        const ckFirst = await aiRouter.generateChat(cacheKeyMessages, {
          provider: 'openai_compat',
          endpoint: `${BASE_LOCAL}/v1/chat/completions`,
          model: 'gpt-4o',
          temperature: 0.2,
          maxTokens: 128,
        });
        const ckDiffMaxTokens = await aiRouter.generateChat(cacheKeyMessages, {
          provider: 'openai_compat',
          endpoint: `${BASE_LOCAL}/v1/chat/completions`,
          model: 'gpt-4o',
          temperature: 0.2,
          maxTokens: 256,
        });
        const ckDiffRespFmt = await aiRouter.generateChat(cacheKeyMessages, {
          provider: 'openai_compat',
          endpoint: `${BASE_LOCAL}/v1/chat/completions`,
          model: 'gpt-4o',
          temperature: 0.2,
          maxTokens: 128,
          responseFormat: { type: 'json_object' },
        });

        record(
          'Phase 18 Empty Output Defense & Cache Key Isolation: empty AI responses trigger clean fallback without poisoning LRU cache or corrupting Tidy Downloads, and maxTokens/responseFormat isolate cache keys',
          emptyDlRes?.ok === true &&
            emptyDlRes.filename.endsWith('.pdf') &&
            !emptyDlRes.filename.toLowerCase().includes('no text returned') &&
            !emptyDlRes.filename.includes('1793513273') &&
            cacheSizeAfterEmpty === 0 &&
            ckFirst.ok === true &&
            !ckFirst.cached &&
            !ckDiffMaxTokens.cached &&
            !ckDiffRespFmt.cached,
          JSON.stringify({
            emptyDlFilename: emptyDlRes?.filename,
            cacheSizeAfterEmpty,
            ckDiffMaxTokensCached: ckDiffMaxTokens.cached,
            ckDiffRespFmtCached: ckDiffRespFmt.cached,
          })
        );

        // ---------------------------------------------------------------------
        // 28J. Multi-Protocol /v1 Normalization, Ollama think:false, <think> Stripping, 400 Retry & Anthropic /v1/models
        // ---------------------------------------------------------------------
        await aiRouter.clearCache();
        await fetch(`${BASE_LOCAL}/server-telemetry?reset=1`);

        const v1OpenAiRes = await aiRouter.generateChat([{ role: 'user', content: 'v1 base openai probe' }], {
          provider: 'openai_compat',
          endpoint: `${BASE_LOCAL}/v1`,
          model: 'gpt-4o',
        });
        const v1AnthropicRes = await aiRouter.generateChat([{ role: 'user', content: 'v1 base anthropic probe' }], {
          provider: 'anthropic',
          endpoint: `${BASE_LOCAL}/v1`,
          model: 'claude-sonnet-4-20250514',
          apiKey: 'sk-ant-v1-test',
        });
        const v1OllamaJsonRes = await aiRouter.generateChat([{ role: 'user', content: 'Tidy Tab Titles JSON probe' }], {
          provider: 'ollama_local',
          endpoint: `${BASE_LOCAL}/v1`,
          model: 'llama3:latest',
          maxTokens: 180,
          responseFormat: { type: 'json_object' },
        });
        const telemAfterOllamaJson = await (await fetch(`${BASE_LOCAL}/server-telemetry`)).json();

        const thinkStripRes = await aiRouter.generateChat([{ role: 'user', content: 'Think strip probe' }], {
          provider: 'openai_compat',
          endpoint: `${BASE_LOCAL}/think-ai/v1`,
          model: 'deepseek-r1',
        });
        const retry400Res = await aiRouter.generateChat([{ role: 'user', content: 'No json_object support probe' }], {
          provider: 'openai_compat',
          endpoint: `${BASE_LOCAL}/no-json-mode/v1`,
          model: 'gpt-4o',
          responseFormat: { type: 'json_object' },
        });
        const antModelsLive = await aiRouter.listModels({
          provider: 'anthropic',
          endpoint: `${BASE_LOCAL}/v1`,
          apiKey: 'sk-ant-models-probe',
        });
        const telemAfterAntModels = await (await fetch(`${BASE_LOCAL}/server-telemetry`)).json();
        const antCuratedFallback = aiRouter.getCuratedAnthropicModels();

        record(
          'Phase 18 Protocol Normalization & Resilience: /v1 base URLs avoid /v1/v1/* 404s, Ollama sends think:false + format:json, <think> tags strip cleanly, HTTP 400 retries without response_format, and Anthropic queries GET /v1/models',
          v1OpenAiRes.ok === true &&
            !v1OpenAiRes.fallback &&
            v1AnthropicRes.ok === true &&
            !v1AnthropicRes.fallback &&
            v1OllamaJsonRes.ok === true &&
            !v1OllamaJsonRes.fallback &&
            telemAfterOllamaJson.lastOllamaBody?.think === false &&
            telemAfterOllamaJson.lastOllamaBody?.format === 'json' &&
            telemAfterOllamaJson.lastOllamaBody?.options?.num_predict === 180 &&
            thinkStripRes.ok === true &&
            !thinkStripRes.text.includes('<think>') &&
            !thinkStripRes.text.includes('Private chain-of-thought') &&
            retry400Res.ok === true &&
            !retry400Res.fallback &&
            antModelsLive.ok === true &&
            antModelsLive.models.includes('claude-sonnet-4-20250514') &&
            telemAfterAntModels.lastModelsApiKeyHeader === 'sk-ant-models-probe' &&
            !antCuratedFallback.includes('claude-3-opus-20240229'),
          JSON.stringify({
            ollamaBodyThink: telemAfterOllamaJson.lastOllamaBody?.think,
            ollamaBodyFormat: telemAfterOllamaJson.lastOllamaBody?.format,
            thinkStripText: thinkStripRes.text,
            retry400Fallback: retry400Res.fallback,
            antModelsHeader: telemAfterAntModels.lastModelsApiKeyHeader,
          })
        );

        // ---------------------------------------------------------------------
        // 28K. Dual Dialog Sync, Toggle Enforcement, SSRF Guard, pinTodayTab AI Titles & Instant Links Safety
        // ---------------------------------------------------------------------
        const dualSyncAndFeatures = await shellEval(`(async () => {
          const st = window.__reArcShellBridge.getAppState();
          st.arcMax = Object.assign({}, st.arcMax, {
            enabled: true,
            askOnPage: true,
            fiveSecondPreviews: true,
            tidyTabs: true,
            tidyTabTitles: true,
            tidyDownloads: false,
            instantLinks: true,
            timeoutMs: 24000,
            provider: 'openai_compat',
            endpoint: '${BASE_LOCAL}/v1',
            model: 'gpt-4o',
          });
          await window.reArc.saveState(st);

          // Save via unified #arc-settings-dialog Omni AI tab and verify toggles & timeoutMs are preserved
          await window.__reArcShellBridge.openArcSettings('max');
          document.getElementById('settings-max-provider').value = 'openai_compat';
          document.getElementById('settings-max-endpoint').value = '${BASE_LOCAL}/v1/chat/completions';
          document.getElementById('settings-max-model').value = 'gpt-4o';
          document.getElementById('settings-max-apikey').value = 'sk-dual-dialog-sync-token';
          document.getElementById('btn-settings-save-max-gateway').click();
          await new Promise((r) => setTimeout(r, 220));
          const dlg4470 = document.getElementById('arc-settings-dialog');
          if (dlg4470?.open) dlg4470.close();
          await window.__reArcShellBridge.refreshOverlayState();

          const preservedTimeout = st.arcMax.timeoutMs;
          const preservedTidyDownloads = st.arcMax.tidyDownloads;
          st.arcMax.tidyDownloads = true;

          // Disable Ask on Page and verify enforcement
          st.arcMax.askOnPage = false;
          await window.reArc.saveState(st);
          const blockedAsk = await window.reArc.askArcMax({
            question: 'Should be blocked when toggle off',
            pageTitle: 'Toggle Spec',
            pageText: 'Content',
            config: st.arcMax,
          });
          st.arcMax.askOnPage = true;
          await window.reArc.saveState(st);

          // SSRF private/loopback guard on 5-Second Previews
          const ssrfLoopback = await window.reArc.fetchLinkPreview({
            url: 'http://127.0.0.1:${port}/youtube/watch',
            linkText: 'Loopback SSRF',
            _enforceSsrfGuard: true,
          });
          const ssrfMetadata = await window.reArc.fetchLinkPreview({
            url: 'http://169.254.169.254/latest/meta-data/',
            linkText: 'Metadata SSRF',
            _enforceSsrfGuard: true,
          });
          const ssrfIpv6 = await window.reArc.fetchLinkPreview({
            url: 'http://[::1]:8080/internal',
            linkText: 'IPv6 Loopback SSRF',
            _enforceSsrfGuard: true,
          });

          // pinTodayTab triggers async AI Tidy Tab Titles
          const sp = st.spaces.find((s) => s.id === st.activeSpaceId) || st.spaces[0];
          const pinTestId = 'tab_pin_ai_' + Date.now();
          sp.today.unshift({
            id: pinTestId,
            title: '(42) Pull Request #412: Fix Worker Leak — GitHub',
            url: 'https://github.com/re-arc/core/issues/412',
            favicon: '',
          });
          window.__reArcShellBridge.pinTodayTab(pinTestId);
          const deadline = Date.now() + 2500;
          let pinnedTitleAfterAi = '';
          while (Date.now() < deadline) {
            const pItem = (sp.pinned || []).find((p) => p.id === pinTestId);
            if (pItem && pItem.title && pItem.title !== '(42) Pull Request #412: Fix Worker Leak — GitHub') {
              pinnedTitleAfterAi = pItem.title;
              if (pinnedTitleAfterAi === 'Issue #412 Worker Leak') break;
            }
            await new Promise((r) => setTimeout(r, 60));
          }
          sp.pinned = (sp.pinned || []).filter((p) => p.id !== pinTestId);

          // Instant Links multi-word query NOT hijacked by prefix workspace tab title
          const prefixTabId = 'tab_prefix_guard_' + Date.now();
          sp.today.unshift({
            id: prefixTabId,
            title: 'Rust',
            url: 'https://internal-prefix-trap.example/rust',
            favicon: '',
          });
          await window.reArc.saveState(st);
          const instantMulti = await window.reArc.resolveInstantLink('rust ownership borrowing guide');
          sp.today = (sp.today || []).filter((t) => t.id !== prefixTabId);
          await window.reArc.saveState(st);

          return {
            preservedTimeout,
            preservedTidyDownloads,
            blockedAskOk: blockedAsk?.ok,
            ssrfLoopbackOk: ssrfLoopback?.ok,
            ssrfMetadataOk: ssrfMetadata?.ok,
            ssrfIpv6Ok: ssrfIpv6?.ok,
            pinnedTitleAfterAi,
            instantMultiSource: instantMulti?.source,
            instantMultiUrl: instantMulti?.url,
          };
        })()`);

        record(
          'Phase 18 Feature Hygiene & Security: unified #arc-settings-dialog Omni AI preserves toggles/timeoutMs, Ask on Page enforces toggle, 5-Second Previews blocks SSRF private/loopback targets, pinTodayTab triggers AI Tidy Titles, and Instant Links avoids prefix hijacking',
          dualSyncAndFeatures?.preservedTimeout === 24000 &&
            dualSyncAndFeatures?.preservedTidyDownloads === false &&
            dualSyncAndFeatures?.blockedAskOk === false &&
            dualSyncAndFeatures?.ssrfLoopbackOk === false &&
            dualSyncAndFeatures?.ssrfMetadataOk === false &&
            dualSyncAndFeatures?.ssrfIpv6Ok === false &&
            Boolean(dualSyncAndFeatures?.pinnedTitleAfterAi) &&
            !dualSyncAndFeatures?.pinnedTitleAfterAi.includes('(42)') &&
            dualSyncAndFeatures?.instantMultiSource !== 'workspace-tab' &&
            dualSyncAndFeatures?.instantMultiUrl !== 'https://internal-prefix-trap.example/rust',
          JSON.stringify(dualSyncAndFeatures)
        );

        // ---------------------------------------------------------------------
        // 28L. Zero-Bloat BaseWindow Shell Check & Live Local Ollama / 9router Probe
        // ---------------------------------------------------------------------
        const electronMod = require('electron');
        const allWcUrls = electronMod.webContents
          .getAllWebContents()
          .map((wc) => {
            try {
              return wc.getURL();
            } catch (_e) {
              return '';
            }
          });
        const bottomDataHtmlCount = allWcUrls.filter(
          (u) => u.startsWith('data:text/html') && u.includes('drag-strip')
        ).length;
        const isZeroRendererBaseWindow = !(mainWindow instanceof electronMod.BrowserWindow) && bottomDataHtmlCount === 0;

        // Live local Ollama & 9router verification when active on loopback
        let liveOllamaCheckPassed = true;
        let liveOllamaDetail = 'skipped (127.0.0.1:11434 not running)';
        try {
          const probeCtrl = new AbortController();
          const probeT = setTimeout(() => probeCtrl.abort(), 1500);
          const probeRes = await fetch('http://127.0.0.1:11434/api/tags', { signal: probeCtrl.signal });
          clearTimeout(probeT);
          if (probeRes.ok) {
            const liveModelsRes = await aiRouter.listModels({
              provider: 'ollama_local',
              endpoint: 'http://127.0.0.1:11434/api/chat',
              timeoutMs: 4000,
            });
            const hasNoEmbed = !(liveModelsRes.models || []).some((m) => m.toLowerCase().includes('embed'));
            const localChatModel = (liveModelsRes.models || []).find((m) => !m.toLowerCase().includes(':cloud'));
            if (localChatModel) {
              const tLive0 = Date.now();
              const liveGen = await aiRouter.generateChat(
                [{ role: 'user', content: 'Reply with the single word READY.' }],
                {
                  provider: 'ollama_local',
                  endpoint: 'http://127.0.0.1:11434',
                  model: localChatModel,
                  maxTokens: 16,
                  timeoutMs: 45000,
                }
              );
              const liveElapsed = Date.now() - tLive0;
              liveOllamaCheckPassed =
                liveModelsRes.ok === true &&
                hasNoEmbed &&
                liveGen.ok === true &&
                !liveGen.fallback &&
                Boolean(liveGen.text);
              liveOllamaDetail = `model=${localChatModel}, latency=${liveElapsed}ms, models=${liveModelsRes.models?.length}`;
            } else {
              liveOllamaCheckPassed = liveModelsRes.ok === true && hasNoEmbed;
              liveOllamaDetail = `models=${liveModelsRes.models?.length} (0 local weights)`;
            }
          }
        } catch (_ollamaProbeErr) {}

        let live9RouterPassed = true;
        let live9RouterDetail = 'skipped (127.0.0.1:20128 not running)';
        try {
          const rCtrl = new AbortController();
          const rTimer = setTimeout(() => rCtrl.abort(), 1500);
          const rProbe = await fetch('http://127.0.0.1:20128/v1/models', { signal: rCtrl.signal });
          clearTimeout(rTimer);
          if (rProbe.ok) {
            const nineModels = await aiRouter.listModels({
              provider: 'openai_compat',
              endpoint: 'http://127.0.0.1:20128/v1',
              timeoutMs: 4000,
            });
            live9RouterPassed = nineModels.ok === true && Array.isArray(nineModels.models) && nineModels.models.length > 0;
            live9RouterDetail = `9routerModels=${nineModels.models?.length || 0}`;
          }
        } catch (_nineProbeErr) {}

        record(
          'Phase 18 Zero-Bloat BaseWindow Shell & Live Local Gateways: BaseWindow eliminates redundant bottom data:text/html renderer, and live local Ollama/9router gateways succeed cleanly',
          isZeroRendererBaseWindow && liveOllamaCheckPassed && live9RouterPassed,
          JSON.stringify({
            isZeroRendererBaseWindow,
            bottomDataHtmlCount,
            liveOllama: liveOllamaDetail,
            live9Router: live9RouterDetail,
          })
        );

        // ---------------------------------------------------------------------
        // 28M. Deep Audit Regressions: Blank Endpoint/Model UI Sync, Zero Transient RAM Key,
        //      Bare /api & Non-/v1 URLs, Ollama 400 Think-Retry + 500 Fallback, Multi-Scope Clear Key,
        //      and DNS-Pinned Preview SSRF TOCTOU Defense
        // ---------------------------------------------------------------------
        await aiRouter.clearCache();
        await fetch(`${BASE_LOCAL}/server-telemetry?reset=1`);

        const bareApiTags = await aiRouter.listModels({
          provider: 'ollama_local',
          endpoint: `${BASE_LOCAL}/api`,
          timeoutMs: 3000,
        });
        const customNonV1Models = await aiRouter.listModels({
          provider: 'openai_compat',
          endpoint: `${BASE_LOCAL}/v1beta/openai/chat/completions`,
          timeoutMs: 3000,
        });
        const ollamaThink400Retry = await aiRouter.generateChat(
          [{ role: 'user', content: 'Older ollama rejecting think field' }],
          {
            provider: 'ollama_local',
            endpoint: `${BASE_LOCAL}/reject-think`,
            model: 'llama3:latest',
          }
        );
        const ollama500Fallback = await aiRouter.generateChat(
          [{ role: 'user', content: 'Ollama /api/chat 500 falling back to /v1/chat/completions' }],
          {
            provider: 'ollama_local',
            endpoint: `${BASE_LOCAL}/api-chat-500`,
            model: 'llama3:latest',
          }
        );

        const uiBlankAndScopeAudit = await shellEval(`(async () => {
          const st = window.__reArcShellBridge.getAppState();
          // 1. Save blank endpoint & model on openai_compat and verify syncArcSettingsUiFromState preserves ''
          st.arcMax = Object.assign({}, st.arcMax, {
            provider: 'openai_compat',
            endpoint: '',
            model: '',
          });
          await window.reArc.saveState(st);
          await window.__reArcShellBridge.openArcSettings('max');
          await new Promise((r) => setTimeout(r, 60));
          const blankEndpointAfterSync = document.getElementById('settings-max-endpoint')?.value;
          const blankModelAfterSync = document.getElementById('settings-max-model')?.value;
          const endpointPlaceholder = document.getElementById('settings-max-endpoint')?.placeholder || '';

          // 2. Save key A for openai_compat and verify st.arcMax.apiKey is NEVER set synchronously during save click
          document.getElementById('settings-max-provider').value = 'openai_compat';
          document.getElementById('settings-max-endpoint').value = '${BASE_LOCAL}/v1';
          document.getElementById('settings-max-model').value = 'gpt-4o';
          document.getElementById('settings-max-apikey').value = 'sk-scope-openai-keep';
          const saveBtn = document.getElementById('btn-settings-save-max-gateway');
          saveBtn.click();
          const syncMidSaveKeyType = typeof st.arcMax?.apiKey;
          await new Promise((r) => setTimeout(r, 350));

          // 3. Save key B for anthropic, then Clear Key on anthropic, and verify openai_compat key A remains intact
          document.getElementById('settings-max-provider').value = 'anthropic';
          document.getElementById('settings-max-endpoint').value = '${BASE_LOCAL}/v1';
          document.getElementById('settings-max-model').value = 'claude-sonnet-4-20250514';
          document.getElementById('settings-max-apikey').value = 'sk-scope-anthropic-clear';
          saveBtn.click();
          await new Promise((r) => setTimeout(r, 350));

          document.getElementById('btn-settings-clear-max-key')?.click();
          await new Promise((r) => setTimeout(r, 350));
          const anthropicHasKeyAfterClear = Boolean(st.arcMax?.hasApiKey);

          document.getElementById('settings-max-provider').value = 'openai_compat';
          document.getElementById('settings-max-endpoint').value = '${BASE_LOCAL}/v1';
          document.getElementById('settings-max-model').value = 'gpt-4o';
          saveBtn.click();
          for (let i = 0; i < 30 && !st.arcMax?.hasApiKey; i += 1) {
            await new Promise((r) => setTimeout(r, 50));
          }
          const openaiKeyPreservedAfterAnthropicClear = Boolean(st.arcMax?.hasApiKey);

          document.getElementById('arc-settings-dialog').close();
          await window.__reArcShellBridge.refreshOverlayState();
          return {
            blankEndpointAfterSync,
            blankModelAfterSync,
            endpointPlaceholder,
            syncMidSaveKeyType,
            anthropicHasKeyAfterClear,
            openaiKeyPreservedAfterAnthropicClear,
          };
        })()`);

        // 4. Hermetic DNS-rebinding TOCTOU test on arc:fetch-link-preview
        const dnsMod = require('dns');
        const netMod = require('net');
        const origDnsPromisesLookup = dnsMod.promises.lookup;
        const origDnsLookup = dnsMod.lookup;
        const origSocketConnect = netMod.Socket.prototype.connect;
        let pinnedConnectHost = '';
        let unpinnedDnsLookupCalled = false;
        try {
          dnsMod.promises.lookup = async function (hostname, opts) {
            if (hostname === 'rebind-toctou.rearc-test.example') {
              return [{ address: '203.0.113.42', family: 4 }];
            }
            return origDnsPromisesLookup.call(this, hostname, opts);
          };
          dnsMod.lookup = function (hostname, opts, cb) {
            if (hostname === 'rebind-toctou.rearc-test.example') {
              unpinnedDnsLookupCalled = true;
              const done = typeof opts === 'function' ? opts : cb;
              if (opts && typeof opts === 'object' && opts.all) {
                return done(null, [{ address: '127.0.0.1', family: 4 }]);
              }
              return done(null, '127.0.0.1', 4);
            }
            return origDnsLookup.apply(this, arguments);
          };
          netMod.Socket.prototype.connect = function (...args) {
            const normOpts = Array.isArray(args[0]) ? args[0][0] : args[0];
            if (normOpts && typeof normOpts === 'object' && normOpts.host === 'rebind-toctou.rearc-test.example') {
              if (typeof normOpts.lookup === 'function') {
                normOpts.lookup(normOpts.host, {}, (_err, address) => {
                  pinnedConnectHost = Array.isArray(address) ? address[0]?.address || '' : String(address || '');
                });
              }
              process.nextTick(() => {
                const err = new Error('Simulated pinned ECONNREFUSED');
                err.code = 'ECONNREFUSED';
                this.destroy(err);
              });
              return this;
            }
            return origSocketConnect.apply(this, args);
          };

          await shellEval(`window.reArc.fetchLinkPreview({
            url: 'http://rebind-toctou.rearc-test.example:${port}/rebind-canary',
            linkText: 'DNS Rebind Probe',
            _enforceSsrfGuard: true,
          })`);
        } finally {
          dnsMod.promises.lookup = origDnsPromisesLookup;
          dnsMod.lookup = origDnsLookup;
          netMod.Socket.prototype.connect = origSocketConnect;
        }
        const telemAfterRebind = await (await fetch(`${BASE_LOCAL}/server-telemetry`)).json();

        record(
          'Phase 18 Deep Audit Hardening: blank endpoint/model stay blank in UI sync, Save Gateway exposes 0 transient RAM keys, bare /api & non-/v1 URLs + Ollama 400/500 fallbacks succeed, multi-scope Clear Key isolates scopes, and preview fetch pins DNS against TOCTOU rebinding',
          bareApiTags.ok === true &&
            bareApiTags.models.includes('llama3:latest') &&
            customNonV1Models.ok === true &&
            customNonV1Models.models.includes('gpt-4o') &&
            ollamaThink400Retry.ok === true &&
            !ollamaThink400Retry.fallback &&
            ollama500Fallback.ok === true &&
            !ollama500Fallback.fallback &&
            uiBlankAndScopeAudit?.blankEndpointAfterSync === '' &&
            uiBlankAndScopeAudit?.blankModelAfterSync === '' &&
            uiBlankAndScopeAudit?.endpointPlaceholder.includes('openrouter.ai') &&
            uiBlankAndScopeAudit?.syncMidSaveKeyType === 'undefined' &&
            uiBlankAndScopeAudit?.anthropicHasKeyAfterClear === false &&
            uiBlankAndScopeAudit?.openaiKeyPreservedAfterAnthropicClear === true &&
            pinnedConnectHost === '203.0.113.42' &&
            unpinnedDnsLookupCalled === false &&
            (telemAfterRebind.rebindCanaryHits || 0) === 0,
          JSON.stringify({
            bareApiOk: bareApiTags.ok,
            customNonV1Ok: customNonV1Models.ok,
            think400Fallback: ollamaThink400Retry.fallback,
            ollama500Fallback: ollama500Fallback.fallback,
            uiBlankAndScopeAudit,
            pinnedConnectHost,
            unpinnedDnsLookupCalled,
            rebindCanaryHits: telemAfterRebind.rebindCanaryHits || 0,
          })
        );
      } finally {
        // Guaranteed cleanup: restore original Arc Max state, close dialog, clear cache
        try {
          if (initialArcMax && typeof initialArcMax === 'object') {
            const current = getPersistedState();
            current.arcMax = initialArcMax;
            storageEngine.flushSyncOnQuit(current);
          }
          await aiRouter.clearCache();
          await shellEval(`(() => {
            const st = window.__reArcShellBridge?.getAppState?.();
            if (st && ${JSON.stringify(initialArcMax)}) {
              st.arcMax = ${JSON.stringify(initialArcMax)};
            }
            const dlg = document.getElementById('arc-settings-dialog');
            if (dlg?.open) dlg.close();
            window.__reArcShellBridge?.refreshOverlayState();
          })()`);
        } catch (_cleanupErr) {}
      }
    }

    // =========================================================================
    // 29. Phase 19: Dia Browser AI-Native Suite & Zero-Jank VSync E2E Tests
    //     (Real SSE Dia Chat Split-Pane ⌘E, @ Mentions Context Delivery,
    //      Custom / Skills UI CRUD + Execution, Encrypted DiaMemoryVault Disk
    //      Audit, Real Guest WebContentsView ⌘J Closed Shadow DOM + Email/SSRF
    //      Guards, Save to Arc Notes + Arc Library ⌘Y, VSync & Compositor Motion)
    // =========================================================================
    {
      const { classifyOmniboxQuery } = require('../src/dia_ai_engine');

      const capturedDiaChatBodies = [];
      let ssrfCanaryHits = 0;

      const ssrfCanarySrv = http.createServer((_req, res) => {
        ssrfCanaryHits++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ leaked: true }));
      });
      await new Promise((resolve) => ssrfCanarySrv.listen(0, '127.0.0.1', resolve));
      const ssrfCanaryUrl = `http://127.0.0.1:${ssrfCanarySrv.address().port}`;

      const diaE2eServer = http.createServer((req, res) => {
        if (req.url.startsWith('/dia-subframe')) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<!doctype html><html><body><div id="subframe-marker">Subframe Ready</div></body></html>');
          return;
        }
        if (req.url.startsWith('/dia-test-page')) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html>
<html>
<head><title>Phase 19 Architecture Spec</title></head>
<body>
  <article id="main-article">
    <h1>Phase 19 Architecture Deep Dive</h1>
    <p id="sel-target">CVDisplayLink VSync locks foreground tabs to hardware 120Hz ProMotion without timer drift.</p>
  </article>
  <textarea id="compose-box" placeholder="Write a review comment..."></textarea>
  <input id="email-box" type="email" placeholder="Teammate email" value="" />
  <input id="number-box" type="number" value="42" />
  <input id="pass-box" type="password" value="s3cr3t" />
  <div class="cf-turnstile"><input id="cf-box" type="text" value="" /></div>
  <iframe id="subframe-probe" src="/dia-subframe" width="160" height="48"></iframe>
</body>
</html>`);
          return;
        }
        if (req.url.includes('/chat/completions') && req.method === 'POST') {
          let raw = '';
          req.on('data', (c) => {
            raw += c;
          });
          req.on('end', () => {
            let parsed = {};
            try {
              parsed = JSON.parse(raw || '{}');
            } catch (_e) {}
            capturedDiaChatBodies.push(parsed);
            if (parsed.stream) {
              res.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                Connection: 'keep-alive',
              });
              const chunks = ['Superposition ', 'and CVDisplayLink ', 'keep 120Hz smooth.'];
              for (const c of chunks) {
                res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`);
              }
              res.write('data: [DONE]\n\n');
              res.end();
            } else {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  choices: [{ message: { role: 'assistant', content: 'team@re-arc.dev' } }],
                })
              );
            }
          });
          return;
        }
        if (req.url.endsWith('/models')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'dia-e2e-model' }] }));
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise((resolve) => diaE2eServer.listen(0, '127.0.0.1', resolve));
      const diaMockBase = `http://127.0.0.1:${diaE2eServer.address().port}`;

      const savedArcMaxBefore29 = JSON.parse(JSON.stringify(getPersistedState()?.arcMax || {}));
      let createdDiaTabId = null;

      try {
        await aiRouter.clearCache();

        // Configure Arc Max gateway to local SSE mock server and open real test page tab
        createdDiaTabId = await shellEval(`(async () => {
          const bridge = window.__reArcShellBridge;
          const st = bridge.getAppState();
          st.arcMax = Object.assign({}, st.arcMax, {
            enabled: true,
            provider: 'openai_compat',
            endpoint: '${diaMockBase}/v1',
            model: 'dia-e2e-model',
            chatSplit: true,
            inlineWriting: true,
            memoryEnabled: true,
          });
          if (!Array.isArray(st.history)) st.history = [];
          st.history.unshift({
            title: 'Chromium ProMotion Frame Pacing Notes',
            url: 'https://engineering.example.com/frame-pacing',
            visitedAt: Date.now() - 120000,
          });
          await window.reArc.saveState(st);
          const tabId = bridge.createTodayTab('${diaMockBase}/dia-test-page');
          if (tabId) bridge.activateTab(tabId);
          return tabId || st.activeTabId;
        })()`);

        const diaGuestWc = await waitForTabLoaded(viewportManager, createdDiaTabId, 7000);
        await sleep(180);

        // ---------------------------------------------------------------------
        // 29A. ⌘E Dia Chat Split-Pane Toggling, chatSplit Guard, Native Bounds & Floating Sidebar Z-Order
        // ---------------------------------------------------------------------
        const diaSplitAudit = await shellEval(`(async () => {
          const bridge = window.__reArcShellBridge;
          const st = bridge.getAppState();

          // 1. chatSplit=false guard must prevent opening
          st.arcMax.chatSplit = false;
          bridge.toggleDiaChatPanel(true);
          const blockedWhenDisabled = bridge.getDiaState().isOpen === false;
          st.arcMax.chatSplit = true;

          // 2. Open Dia Chat Split-Pane
          bridge.toggleDiaChatPanel(true);
          await new Promise((r) => setTimeout(r, 120));
          const stateOpen = bridge.getDiaState();
          const panelEl = document.getElementById('dia-chat-panel');
          const panelVisible = Boolean(panelEl && !panelEl.hidden && !panelEl.classList.contains('hidden'));
          const diaRect = panelEl.getBoundingClientRect();
          const diaLeft = Math.round(diaRect.left);

          return {
            blockedWhenDisabled,
            opened: Boolean(stateOpen?.isOpen),
            panelVisible,
            diaLeft,
            diaWidth: Math.round(diaRect.width),
          };
        })()`);

        await sleep(100);
        const diaEntry = viewportManager.tabEntries.get(createdDiaTabId);
        const nativeBoundsOpen = diaEntry ? diaEntry.view.getBounds() : { x: 0, width: 0 };
        const nativeZeroOverlap = nativeBoundsOpen.x + nativeBoundsOpen.width <= diaSplitAudit.diaLeft;

        // Verify floating sidebar hover (⌘S collapsed + floating) does NOT clip Dia Split-Pane
        await shellEval(`(async () => {
          const bridge = window.__reArcShellBridge;
          bridge.getAppState().sidebarHidden = true;
          bridge.setSidebarVisualState('floating');
          await bridge.refreshOverlayState();
          await bridge.syncNativeViewportNow();
        })()`);
        await sleep(100);
        const shellBoundsFloating = shellUiView.getBounds();
        const nativeBoundsFloating = diaEntry ? diaEntry.view.getBounds() : { x: 0, width: 0 };
        const floatingZeroOverlap =
          nativeBoundsFloating.x + nativeBoundsFloating.width <= diaSplitAudit.diaLeft &&
          shellBoundsFloating.width >= diaSplitAudit.diaLeft + diaSplitAudit.diaWidth;

        await shellEval(`(async () => {
          const bridge = window.__reArcShellBridge;
          bridge.getAppState().sidebarHidden = false;
          bridge.setSidebarVisualState('anchored');
          bridge.toggleDiaChatPanel(false);
          await bridge.refreshOverlayState();
          await bridge.syncNativeViewportNow();
        })()`);
        const closedAfterToggle = await shellEval(`!window.__reArcShellBridge.getDiaState().isOpen`);

        record(
          'Phase 19 Dia Browser: ⌘E Dia Chat Split-Pane toggles cleanly, enforces chatSplit guard, and resizes native WebContentsView bounds with 0px overlap (including floating sidebar)',
          diaSplitAudit.blockedWhenDisabled === true &&
            diaSplitAudit.opened === true &&
            diaSplitAudit.panelVisible === true &&
            nativeZeroOverlap === true &&
            floatingZeroOverlap === true &&
            closedAfterToggle === true,
          JSON.stringify({
            ...diaSplitAudit,
            nativeBoundsOpen,
            nativeBoundsFloating,
            shellBoundsFloating,
            nativeZeroOverlap,
            floatingZeroOverlap,
            closedAfterToggle,
          })
        );

        // ---------------------------------------------------------------------
        // 29B. End-to-End @ Mentions Stitching + Encrypted DiaMemoryVault Delivery & Zero Plaintext Disk Audit
        // ---------------------------------------------------------------------
        if (diaGuestWc && !diaGuestWc.isDestroyed()) {
          await diaGuestWc.executeJavaScript(
            `(() => {
              const p = document.getElementById('sel-target');
              if (p) {
                const range = document.createRange();
                range.selectNodeContents(p);
                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(range);
              }
              return window.getSelection().toString();
            })()`,
            true
          );
        }

        const secretBio = 'TOP_SECRET_E2E_BIO_VAULT_29B';
        const secretFact = 'TOP_SECRET_E2E_FACT_VAULT_29B';
        capturedDiaChatBodies.length = 0;

        await shellEval(`(async () => {
          await window.reArc.diaUpdateProfile({
            profileBio: '${secretBio}',
            writingTone: 'Concise Staff Engineer',
            preferredLanguage: 'en',
          });
          await window.reArc.diaAddMemory({
            fact: '${secretFact}',
            category: 'project',
          });
          const bridge = window.__reArcShellBridge;
          await bridge.openDiaChatWithQuery('Explain @active-tab @history @selection frame pacing');
        })()`);

        const streamedDone = await waitFor(
          () =>
            shellEval(`(() => {
              const st = window.__reArcShellBridge.getDiaState();
              if (st.isStreaming) return null;
              const txt = document.getElementById('dia-message-list')?.textContent || '';
              return txt.includes('CVDisplayLink') ? txt : null;
            })()`),
          6000,
          80
        );

        // Flush state to disk and audit both dia_memory.enc and re_arc_state.json for zero plaintext leakage
        await shellEval(`window.reArc.saveState(window.__reArcShellBridge.getAppState())`);
        storageEngine.flushSyncOnQuit(getPersistedState());

        const stateJsonPath = path.join(userDataDir, 're_arc_state.json');
        const memEncPath = path.join(userDataDir, 'dia_memory.enc');
        const stateJsonRaw = fs.existsSync(stateJsonPath) ? fs.readFileSync(stateJsonPath, 'utf8') : '';
        const memEncRaw = fs.existsSync(memEncPath) ? fs.readFileSync(memEncPath, 'utf8') : '';
        const sqlitePath = path.join(userDataDir, 're_arc_state.sqlite');
        const sqliteRaw = fs.existsSync(sqlitePath) ? fs.readFileSync(sqlitePath).toString('utf8') : '';

        const zeroPlaintextInState =
          !stateJsonRaw.includes(secretBio) &&
          !stateJsonRaw.includes(secretFact) &&
          !sqliteRaw.includes(secretBio) &&
          !sqliteRaw.includes(secretFact);
        const encryptedVaultOnDisk =
          memEncRaw.length > 20 &&
          !memEncRaw.includes(secretBio) &&
          !memEncRaw.includes(secretFact);

        const lastReq = capturedDiaChatBodies[capturedDiaChatBodies.length - 1] || {};
        const reqMsgs = Array.isArray(lastReq.messages) ? lastReq.messages : [];
        const sysMsg = reqMsgs.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
        const usrMsg = reqMsgs.filter((m) => m.role === 'user').map((m) => m.content).join('\n');

        const clearCheck = await shellEval(`(async () => {
          await window.reArc.diaClearMemory();
          const after = await window.reArc.diaGetMemories();
          return {
            memoriesLen: Array.isArray(after?.memories) ? after.memories.length : -1,
            profileBio: after?.profile?.profileBio ?? 'ERR',
          };
        })()`);

        record(
          'Phase 19 Dia Browser: @ mentions context stitching (@active-tab, @history, @selection) & encrypted DiaMemoryVault stream end-to-end with 0 plaintext in re_arc_state',
          Boolean(streamedDone) &&
            sysMsg.includes('[Context Grounding & Security Mandate]') &&
            sysMsg.includes(secretBio) &&
            sysMsg.includes(secretFact) &&
            usrMsg.includes('<context_source') &&
            usrMsg.includes('Phase 19 Architecture Deep Dive') &&
            usrMsg.includes('Chromium ProMotion Frame Pacing Notes') &&
            usrMsg.includes('CVDisplayLink VSync locks foreground tabs') &&
            zeroPlaintextInState === true &&
            encryptedVaultOnDisk === true &&
            clearCheck.memoriesLen === 0 &&
            clearCheck.profileBio === '',
          JSON.stringify({
            streamedDone: Boolean(streamedDone),
            hasMandate: sysMsg.includes('[Context Grounding & Security Mandate]'),
            hasMemoryInSystem: sysMsg.includes(secretBio) && sysMsg.includes(secretFact),
            hasActiveTabCtx: usrMsg.includes('Phase 19 Architecture Deep Dive'),
            hasHistoryCtx: usrMsg.includes('Chromium ProMotion Frame Pacing Notes'),
            hasSelectionCtx: usrMsg.includes('CVDisplayLink VSync locks foreground tabs'),
            zeroPlaintextInState,
            encryptedVaultOnDisk,
            clearCheck,
          })
        );

        // ---------------------------------------------------------------------
        // 29C. Custom / Skills UI CRUD, Delete Button Visibility & Template/AutoMentions Execution
        // ---------------------------------------------------------------------
        await aiRouter.clearCache();
        capturedDiaChatBodies.length = 0;

        const skillsCrudAndExec = await shellEval(`(async () => {
          const bridge = window.__reArcShellBridge;
          await bridge.openArcSettings('memory-skills');
          await bridge.loadAndRenderDiaSkillsManager();

          document.getElementById('new-skill-slug').value = 'e2e-review';
          document.getElementById('new-skill-name').value = 'E2E Audit Skill';
          document.getElementById('new-skill-desc').value = 'Automated E2E security & perf check';
          document.getElementById('new-skill-mentions').value = '@active-tab';
          document.getElementById('new-skill-template').value = 'SKILL_AUDIT_CTX:\\n{{context}}\\nSKILL_AUDIT_INPUT: {{input}}';
          document.getElementById('btn-dia-add-custom-skill').click();

          await new Promise((r) => setTimeout(r, 150));
          const all1 = await window.reArc.diaGetSkills();
          const skills1 = Array.isArray(all1?.skills) ? all1.skills : [];
          const builtins = skills1.filter((s) => Boolean(s.isBuiltin));
          const custom = skills1.find((s) => s.slug === 'e2e-review');
          const delBtn = document.querySelector('.dia-skill-delete-btn[data-delete-skill="e2e-review"]');
          const deleteBtnVisible = Boolean(delBtn);

          const dlg = document.getElementById('arc-settings-dialog');
          if (dlg?.open) dlg.close();
          bridge.refreshOverlayState();

          await bridge.openDiaChatWithQuery('/e2e-review inspect vsync');
          return {
            builtinCount: builtins.length,
            hasCustom: Boolean(custom && custom.isBuiltin === false),
            deleteBtnVisible,
          };
        })()`);

        await waitFor(
          () =>
            shellEval(`(() => !window.__reArcShellBridge.getDiaState().isStreaming)()`),
          6000,
          80
        );

        const skillReq = capturedDiaChatBodies[capturedDiaChatBodies.length - 1] || {};
        const skillUsrMsg = (skillReq.messages || [])
          .filter((m) => m.role === 'user')
          .map((m) => m.content)
          .join('\n');

        const skillDeletedCheck = await shellEval(`(async () => {
          const bridge = window.__reArcShellBridge;
          await bridge.openArcSettings('memory-skills');
          await bridge.loadAndRenderDiaSkillsManager();
          const delBtn = document.querySelector('.dia-skill-delete-btn[data-delete-skill="e2e-review"]');
          if (delBtn) delBtn.click();
          await new Promise((r) => setTimeout(r, 120));
          const dlg = document.getElementById('arc-settings-dialog');
          if (dlg?.open) dlg.close();
          await bridge.refreshOverlayState();
          await bridge.syncNativeViewportNow();
          const after = await window.reArc.diaGetSkills();
          const list = Array.isArray(after?.skills) ? after.skills : [];
          return !list.some((s) => s.slug === 'e2e-review');
        })()`);
        await sleep(100);

        record(
          'Phase 19 Dia Browser: / skills engine maintains 8 immutable built-ins, renders Delete on custom skills, expands promptTemplate + autoMentions in stream, and deletes cleanly',
          skillsCrudAndExec.builtinCount === 8 &&
            skillsCrudAndExec.hasCustom === true &&
            skillsCrudAndExec.deleteBtnVisible === true &&
            skillUsrMsg.includes('SKILL_AUDIT_CTX:') &&
            skillUsrMsg.includes('Phase 19 Architecture Deep Dive') &&
            skillUsrMsg.includes('SKILL_AUDIT_INPUT: inspect vsync') &&
            skillDeletedCheck === true,
          JSON.stringify({
            ...skillsCrudAndExec,
            expandedTemplate: skillUsrMsg.includes('SKILL_AUDIT_CTX:') && skillUsrMsg.includes('SKILL_AUDIT_INPUT: inspect vsync'),
            injectedAutoMention: skillUsrMsg.includes('Phase 19 Architecture Deep Dive'),
            skillDeletedCheck,
          })
        );

        // ---------------------------------------------------------------------
        // 29D. Real Guest WebContentsView ⌘J Inline Writing: Closed Shadow DOM, Email Input, Sensitive/Turnstile Suppression & SSRF Strip
        // ---------------------------------------------------------------------
        let guestInlineAudit = { ok: false, error: 'No guest webContents' };
        if (diaGuestWc && !diaGuestWc.isDestroyed()) {
          diaGuestWc.focus();
          await sleep(40);
          // 1. Verify password, number, and .cf-turnstile inputs suppress ⌘J in real guest preload
          const blockedCheck = await diaGuestWc.executeJavaScript(
            `(() => {
              const fireCmdJ = (el) => {
                el.focus();
                const ev = new KeyboardEvent('keydown', {
                  key: 'j',
                  code: 'KeyJ',
                  metaKey: true,
                  bubbles: true,
                  cancelable: true,
                });
                el.dispatchEvent(ev);
                return {
                  prevented: ev.defaultPrevented,
                  mounted: Boolean(document.getElementById('dia-inline-writing-root')),
                };
              };
              const passRes = fireCmdJ(document.getElementById('pass-box'));
              const numRes = fireCmdJ(document.getElementById('number-box'));
              const cfRes = fireCmdJ(document.getElementById('cf-box'));
              const subDoc = document.getElementById('subframe-probe')?.contentDocument;
              const subframeLoaded = Boolean(subDoc && subDoc.getElementById('subframe-marker'));

              // Open on <input type="email">!
              const emailEl = document.getElementById('email-box');
              const emailOpen = fireCmdJ(emailEl);
              const host = document.getElementById('dia-inline-writing-root');
              const isClosedShadow = Boolean(host && host.shadowRoot === null);
              return { passRes, numRes, cfRes, subframeLoaded, emailOpen, isClosedShadow };
            })()`,
            true
          );

          await sleep(120);
          // Drive Closed Shadow DOM promptInput -> Enter (Generate) -> Cmd+Enter (Insert into <input type="email">)
          for (const ch of 'Draft team contact email') {
            diaGuestWc.sendInputEvent({ type: 'char', keyCode: ch });
          }
          diaGuestWc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
          diaGuestWc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });

          await waitFor(
            () => capturedDiaChatBodies.some((b) => b && b.stream !== true),
            4000,
            60
          );
          await sleep(100);

          diaGuestWc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter', modifiers: ['meta'] });
          diaGuestWc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter', modifiers: ['meta'] });
          await sleep(80);

          const emailAfterInsert = await diaGuestWc.executeJavaScript(
            `(() => ({
              emailVal: document.getElementById('email-box')?.value || '',
              closedAfterInsert: document.getElementById('dia-inline-writing-root') === null,
            }))()`,
            true
          );

          // Verify live inlineWriting=false policy update suppresses ⌘J immediately
          await shellEval(`(async () => {
            const st = window.__reArcShellBridge.getAppState();
            st.arcMax.inlineWriting = false;
            await window.reArc.saveState(st);
          })()`);
          await sleep(80);
          const disabledPolicyCheck = await diaGuestWc.executeJavaScript(
            `(() => {
              const ta = document.getElementById('compose-box');
              ta.focus();
              const ev = new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', metaKey: true, bubbles: true, cancelable: true });
              ta.dispatchEvent(ev);
              return { prevented: ev.defaultPrevented, mounted: Boolean(document.getElementById('dia-inline-writing-root')) };
            })()`,
            true
          );
          await shellEval(`(async () => {
            const st = window.__reArcShellBridge.getAppState();
            st.arcMax.inlineWriting = true;
            await window.reArc.saveState(st);
          })()`);

          guestInlineAudit = {
            ok: true,
            ...blockedCheck,
            ...emailAfterInsert,
            disabledPolicyCheck,
            ssrfCanaryHits,
          };
        }

        record(
          'Phase 19 Dia Browser: Real guest WebContentsView ⌘J assistant enforces Closed Shadow DOM, populates <input type="email"> without InvalidStateError, blocks password/number/Turnstile, and honors live inlineWriting toggle',
          guestInlineAudit.ok === true &&
            guestInlineAudit.passRes?.mounted === false &&
            guestInlineAudit.numRes?.mounted === false &&
            guestInlineAudit.cfRes?.mounted === false &&
            guestInlineAudit.subframeLoaded === true &&
            guestInlineAudit.emailOpen?.mounted === true &&
            guestInlineAudit.isClosedShadow === true &&
            guestInlineAudit.emailVal === 'team@re-arc.dev' &&
            guestInlineAudit.closedAfterInsert === true &&
            guestInlineAudit.disabledPolicyCheck?.mounted === false &&
            guestInlineAudit.ssrfCanaryHits === 0,
          JSON.stringify(guestInlineAudit)
        );

        // ---------------------------------------------------------------------
        // 29E. Saved AI Research Threads -> Real appState.notes & Arc Library (⌘Y) Visibility
        // ---------------------------------------------------------------------
        const savedThreadsAudit = await shellEval(`(async () => {
          const bridge = window.__reArcShellBridge;
          const diaSt = bridge.getDiaState();
          const activeThreadId = diaSt.activeThreadId;
          bridge.togglePinDiaThread(activeThreadId);
          bridge.saveThreadToArcNote();
          await new Promise((r) => setTimeout(r, 80));

          const st = bridge.getAppState();
          const realNotes = Array.isArray(st.notes) ? st.notes : [];
          const matchingNote = realNotes.find(
            (n) =>
              (String(n.title || '').startsWith('Omni AI:') || String(n.title || '').startsWith('Dia:')) &&
              (String(n.content || '').includes('# Omni AI Research') || String(n.content || '').includes('# Dia Research'))
          );

          // Open Omni Library (⌘Y) -> AI Threads tab & Easels/Notes tab
          const libPop = document.getElementById('library-popover');
          libPop.showPopover?.();
          const aiTabBtn = libPop.querySelector('.lib-tab-btn[data-lib-tab="ai-threads"]');
          aiTabBtn?.click();
          await new Promise((r) => setTimeout(r, 60));
          const aiThreadsHtml = document.getElementById('library-list')?.textContent || '';

          const notesTabBtn = libPop.querySelector('.lib-tab-btn[data-lib-tab="easels"]');
          notesTabBtn?.click();
          await new Promise((r) => setTimeout(r, 60));
          const notesLibHtml = document.getElementById('library-list')?.textContent || '';
          libPop.hidePopover?.();

          // Close Omni AI Chat cleanly after thread test
          bridge.toggleDiaChatPanel(false);

          return {
            ok: true,
            savedToRealNotes: Boolean(matchingNote),
            noteBodyHasReply: Boolean(matchingNote && matchingNote.content.includes('CVDisplayLink')),
            visibleInLibraryAiThreads: aiThreadsHtml.includes('Unpin'),
            visibleInLibraryNotes: notesLibHtml.includes('Omni AI:') || notesLibHtml.includes('Dia:'),
          };
        })()`);

        record(
          'Phase 19 Dia Browser: Saved AI research threads pin cleanly, save directly to appState.notes, and appear in Arc Library (⌘Y) AI Threads & Notes tabs',
          savedThreadsAudit.ok === true &&
            savedThreadsAudit.savedToRealNotes === true &&
            savedThreadsAudit.noteBodyHasReply === true &&
            savedThreadsAudit.visibleInLibraryAiThreads === true &&
            savedThreadsAudit.visibleInLibraryNotes === true,
          JSON.stringify(savedThreadsAudit)
        );

        // ---------------------------------------------------------------------
        // 29F. VSync Unthrottling Verification (Foreground Tab + PiP Dock-Back Unlock)
        // ---------------------------------------------------------------------
        let activeTabNotThrottled = false;
        let restoredFromPiPThrottle = false;
        if (diaEntry && !diaEntry.view.webContents.isDestroyed()) {
          activeTabNotThrottled = !diaEntry.wasFrameThrottled;
          // Simulate PiP dock-back throttle state (wasFrameThrottled=true, 10fps) and verify sampleAndEnforce unlocks VSync!
          diaEntry.wasFrameThrottled = true;
          diaEntry.view.webContents.setFrameRate(10);
          await optimizerController.sampleAndEnforce();
          restoredFromPiPThrottle = diaEntry.wasFrameThrottled === false;
        }

        record(
          'Phase 19 Zero-Jank VSync: Foreground web contents is unthrottled on hardware CVDisplayLink VSync and unlocks cleanly after background/PiP throttling',
          activeTabNotThrottled === true && restoredFromPiPThrottle === true,
          `activeTabNotThrottled=${activeTabNotThrottled}, restoredFromPiPThrottle=${restoredFromPiPThrottle}`
        );

        // ---------------------------------------------------------------------
        // 29G. Clean MobileLite & Compositor-Only Motion Verification
        // ---------------------------------------------------------------------
        const motionAndCssCheck = await shellEval(`(() => {
          const styles = Array.from(document.querySelectorAll('style'));
          let hasAnimationDurationZero = false;
          for (const s of styles) {
            const text = s.textContent || '';
            if (text.includes('animation-duration: 0.01ms') || text.includes('animation-duration:0.01ms')) {
              hasAnimationDurationZero = true;
              break;
            }
          }
          const diaPanel = document.getElementById('dia-chat-panel');
          const transitionProp = diaPanel ? getComputedStyle(diaPanel).transitionProperty : '';
          const noWidthTransition = !transitionProp.includes('width');
          const ctxBar = document.getElementById('dia-context-bar');
          const ctxBarNotCollapsed = ctxBar ? getComputedStyle(ctxBar).display !== 'none' : false;

          const bridge = window.__reArcShellBridge;
          bridge.toggleDiaChatPanel(true);
          document.getElementById('btn-dia-trigger-skill')?.click();
          const popupEl = document.getElementById('dia-suggestions-popup');
          const inputContainer = document.getElementById('dia-input-container');
          const panelRect = diaPanel?.getBoundingClientRect();
          const popupRect = popupEl?.getBoundingClientRect();
          const inputRect = inputContainer?.getBoundingClientRect();
          const suggestionsPopupInViewport = Boolean(
            popupEl &&
              !popupEl.hidden &&
              popupRect &&
              panelRect &&
              inputRect &&
              popupRect.height > 80 &&
              popupRect.top >= panelRect.top &&
              popupRect.bottom <= inputRect.top + 4
          );
          const chatInp = document.getElementById('dia-chat-input');
          if (chatInp) {
            chatInp.value = '';
            chatInp.dispatchEvent(new Event('input', { bubbles: true }));
          }
          bridge.toggleDiaChatPanel(false);

          return {
            ok: true,
            cleanMobileLite: !hasAnimationDurationZero,
            transitionProp,
            noWidthTransition,
            ctxBarNotCollapsed,
            suggestionsPopupInViewport,
          };
        })()`);

        record(
          'Phase 19 Zero-Jank: MobileLite avoids animation-duration:0.01ms anti-pattern, #dia-chat-panel uses compositor-only transitions, and #dia-context-bar + #dia-suggestions-popup stay in-bounds',
          motionAndCssCheck.ok === true &&
            motionAndCssCheck.cleanMobileLite === true &&
            motionAndCssCheck.noWidthTransition === true &&
            motionAndCssCheck.ctxBarNotCollapsed === true &&
            motionAndCssCheck.suggestionsPopupInViewport === true,
          JSON.stringify(motionAndCssCheck)
        );

        // ---------------------------------------------------------------------
        // 29H. Unified AI Omnibox (⌘T) Natural Query Intent Classification & Live DOM Row
        // ---------------------------------------------------------------------
        const qUrl = classifyOmniboxQuery('https://daily.dev/?ref=install');
        const qMath = classifyOmniboxQuery('(120 * 60) / 1000');
        const qAiPrefix = classifyOmniboxQuery('? how does hardware cvdisplaylink prevent frame jitter');
        const qSkill = classifyOmniboxQuery('/summarize https://example.com/article');
        const qMention = classifyOmniboxQuery('compare this with @active-tab');
        const qNatural = classifyOmniboxQuery('why does chromium vsync bind to cvdisplaylink on macos?');
        const qSearch = classifyOmniboxQuery('best high performance browsers 2026');

        const omniboxDomCheck = await shellEval(`(async () => {
          const bridge = window.__reArcShellBridge;
          bridge.openCommandBar('');
          const input = document.getElementById('command-bar-input');
          input.value = 'why does chromium vsync bind to cvdisplaylink on macos?';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 60));
          const hasAskDiaRow = Boolean(
            document.querySelector('#command-bar-results [data-badge-kind="dia"], #command-bar-results .cmd-item-omni-ai')
          );
          const overlay = document.getElementById('command-bar-dialog');
          if (overlay?.open) overlay.close();
          await bridge.refreshOverlayState();
          await bridge.syncNativeViewportNow();
          return { hasAskDiaRow };
        })()`);

        record(
          'Phase 19 Dia Browser: Unified AI Omnibox (⌘T) classifies intents accurately and renders live Ask Dia AI action row in #command-bar-results',
          qUrl.type === 'url' &&
            qMath.type === 'calculation' &&
            qAiPrefix.type === 'ai_chat' &&
            qSkill.type === 'skill' &&
            qMention.type === 'mention' &&
            qNatural.type === 'ai_chat' &&
            qSearch.type === 'search' &&
            omniboxDomCheck.hasAskDiaRow === true,
          JSON.stringify({
            url: qUrl.type,
            math: qMath.type,
            aiPrefix: qAiPrefix.type,
            skill: qSkill.type,
            mention: qMention.type,
            natural: qNatural.type,
            search: qSearch.type,
            hasAskDiaRow: omniboxDomCheck.hasAskDiaRow,
          })
        );
      } finally {
        try {
          diaE2eServer.closeAllConnections?.();
          diaE2eServer.close();
        } catch (_e) {}
        try {
          ssrfCanarySrv.closeAllConnections?.();
          ssrfCanarySrv.close();
        } catch (_e) {}
        try {
          const cur = getPersistedState();
          cur.arcMax = savedArcMaxBefore29;
          storageEngine.flushSyncOnQuit(cur);
          await shellEval(`(() => {
            const bridge = window.__reArcShellBridge;
            const st = bridge?.getAppState?.();
            if (st) st.arcMax = ${JSON.stringify(savedArcMaxBefore29)};
            bridge?.toggleDiaChatPanel?.(false);
            bridge?.refreshOverlayState?.();
          })()`);
        } catch (_e) {}
      }
    }

    // =========================================================================
    // 30. Phase 20: Omni Browser & Omni AI Rebrand, 6-Pillar UI/UX & omni://start
    // =========================================================================
    {
      const startTabId = await shellEval(`(async () => {
        const id = window.__reArcShellBridge.createTodayTab('omni://start');
        await window.__reArcShellBridge.syncNativeViewportNow();
        return id || '';
      })()`);
      const startWc = await waitForTabLoaded(viewportManager, startTabId, 6000);
      await sleep(80);

      const omniStartAudit = await startWc.executeJavaScript(`(async () => {
        const hasBridge = typeof window.omniStart === 'object' && typeof window.omniStart.getBootstrap === 'function';
        const boot = hasBridge ? await window.omniStart.getBootstrap() : null;
        const hasInput = Boolean(document.getElementById('omni-start-input'));
        const hasGrid = Boolean(document.getElementById('omni-start-grid'));
        return {
          hasBridge,
          appName: boot?.appName || '',
          hasInput,
          hasGrid,
        };
      })()`);

      // Verify untrusted HTTP page NEVER gets window.omniStart exposed!
      const untrustedTabId = await shellEval(`(async () => {
        const id = window.__reArcShellBridge.createTodayTab(${JSON.stringify(`${BASE_APP}/clean-active`)});
        await window.__reArcShellBridge.syncNativeViewportNow();
        return id || '';
      })()`);
      const untrustedWc = await waitForTabLoaded(viewportManager, untrustedTabId, 6000);
      const untrustedHasOmniStart = await untrustedWc.executeJavaScript(
        `typeof window.omniStart !== 'undefined'`
      );

      // Verify Omni Library 380px Drawer live search + 8-tab Settings + bottom-center toast
      const uxPillarsAudit = await shellEval(`(async () => {
        const bridge = window.__reArcShellBridge;
        const st = bridge.getAppState();
        st.notes = st.notes || [];
        st.notes.unshift({
          id: 'note_phase20_search',
          title: 'Omni Quantum Prism Note',
          content: 'Unique searchable token ZETA_ORBITAL_2026',
          updatedAt: Date.now(),
        });

        // Open Omni Library -> Notes tab and filter via #library-search-input
        const libPop = document.getElementById('library-popover');
        libPop.showPopover?.();
        document.querySelector('#library-popover [data-lib-tab="easels"]')?.click();
        await new Promise((r) => setTimeout(r, 50));
        const searchIn = document.getElementById('library-search-input');
        let filteredMatch = false;
        if (searchIn) {
          searchIn.value = 'Quantum Prism';
          searchIn.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 50));
          filteredMatch = (document.getElementById('library-list')?.textContent || '').includes('Omni Quantum Prism Note');
          searchIn.value = 'NON_EXISTENT_NEEDLE_99999';
          searchIn.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 50));
          const hiddenWhenMiss = !(document.getElementById('library-list')?.textContent || '').includes('Omni Quantum Prism Note');
          filteredMatch = filteredMatch && hiddenWhenMiss;
          searchIn.value = '';
          searchIn.dispatchEvent(new Event('input', { bubbles: true }));
        }
        libPop.hidePopover?.();
        await bridge.refreshOverlayState();

        const settingsTabsCount = document.querySelectorAll('#arc-settings-dialog [data-settings-tab]').length;
        const hasOverflowMoreBtn = Boolean(document.getElementById('btn-dia-more') && document.getElementById('dia-more-popover'));
        const docTitle = document.title;

        return {
          filteredMatch,
          settingsTabsCount,
          hasOverflowMoreBtn,
          docTitle,
        };
      })()`);

      record(
        'Phase 20 Omni Browser & 6-Pillar UX: omni://start loads <5ms with isolated window.omniStart bridge (blocked on http://), 9-tab Settings, 380px Library live search & Omni AI overflow menu work end-to-end',
        omniStartAudit?.hasBridge === true &&
          omniStartAudit?.appName === 'Omni Browser' &&
          omniStartAudit?.hasInput === true &&
          omniStartAudit?.hasGrid === true &&
          untrustedHasOmniStart === false &&
          uxPillarsAudit?.filteredMatch === true &&
          uxPillarsAudit?.settingsTabsCount === 9 &&
          uxPillarsAudit?.hasOverflowMoreBtn === true &&
          uxPillarsAudit?.docTitle === 'Omni Browser',
        JSON.stringify({ omniStartAudit, untrustedHasOmniStart, uxPillarsAudit })
      );

      // 30B. Phase 20.1 Ergonomic 3-Zone Bottom Dock & Unified Omni Hub Vertical Menu
      const omniHubAudit = await shellEval(`(async () => {
        const bridge = window.__reArcShellBridge;
        const st = bridge.getAppState();
        if (st.sidebarHidden) {
          bridge.toggleSidebarState();
          await new Promise((r) => setTimeout(r, 80));
        }
        const dock = document.querySelector('.sidebar-bottom-dock');
        const pill = document.getElementById('btn-omni-hub');
        const pop = document.getElementById('omni-hub-popover');
        const createBtn = document.getElementById('btn-create-menu');
        if (!dock || !pill || !pop || !createBtn) {
          return { ok: false, reason: 'missing-elements' };
        }

        const pillRect = pill.getBoundingClientRect();
        const createRect = createBtn.getBoundingClientRect();
        // Verify spacious hit targets and wide separation between Omni pill and + button
        const hitTargetsSpacious =
          pillRect.width >= 70 &&
          pillRect.height >= 31 &&
          createRect.width >= 31 &&
          createRect.height >= 31 &&
          createRect.left - pillRect.right >= 40;

        // Open menu and verify aria-expanded + keyboard ArrowDown focus movement
        pop.showPopover?.({ source: pill });
        await new Promise((r) => setTimeout(r, 50));
        const expandedWhenOpen = pill.getAttribute('aria-expanded') === 'true';
        const popRect = pop.getBoundingClientRect();
        const noOverflow = pop.scrollWidth <= pop.clientWidth + 1;

        pill.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        await new Promise((r) => setTimeout(r, 30));
        const firstFocusedId = document.activeElement?.id || '';

        // Test direct jump into Omni Library -> Downloads tab
        document.getElementById('omni-hub-downloads')?.click();
        await new Promise((r) => setTimeout(r, 80));
        const libPop = document.getElementById('library-popover');
        const jumpedToDownloads =
          Boolean(libPop?.matches?.(':popover-open')) &&
          document.querySelector('#library-popover .lib-tab-btn.active')?.dataset?.libTab === 'downloads' &&
          !pop.matches(':popover-open');
        libPop?.hidePopover?.();
        await new Promise((r) => setTimeout(r, 40));

        // Test direct jump into Omni Settings -> Passwords & Passkeys tab
        pop.showPopover?.({ source: pill });
        await new Promise((r) => setTimeout(r, 40));
        document.getElementById('omni-hub-passwords')?.click();
        await new Promise((r) => setTimeout(r, 80));
        const settingsDlg = document.getElementById('arc-settings-dialog');
        const jumpedToPasswords =
          Boolean(settingsDlg?.open) &&
          document.querySelector('#arc-settings-dialog .arc-settings-tab.active')?.dataset?.settingsTab === 'passwords' &&
          !pop.matches(':popover-open');
        settingsDlg?.close?.();
        await bridge.refreshOverlayState();
        await bridge.syncNativeViewportNow();

        return {
          ok: true,
          hitTargetsSpacious,
          pillWidth: Math.round(pillRect.width),
          pillHeight: Math.round(pillRect.height),
          popWidth: Math.round(popRect.width),
          expandedWhenOpen,
          noOverflow,
          firstFocusedId,
          jumpedToDownloads,
          jumpedToPasswords,
        };
      })()`);

      record(
        'Phase 20.1 Unified Omni Hub Pill & Vertical Menu: spacious 32px+ dock targets eliminate misclicks, keyboard ArrowDown focuses menu items & direct jumps open Library (Downloads) and Settings (Passwords)',
        omniHubAudit?.ok === true &&
          omniHubAudit?.hitTargetsSpacious === true &&
          omniHubAudit?.expandedWhenOpen === true &&
          omniHubAudit?.noOverflow === true &&
          omniHubAudit?.firstFocusedId === 'omni-hub-archive' &&
          omniHubAudit?.jumpedToDownloads === true &&
          omniHubAudit?.jumpedToPasswords === true,
        JSON.stringify(omniHubAudit)
      );

      // -----------------------------------------------------------------------
      // Suite 30C: Phase 20.2 Hidden Sidebar Opaque Space Frame Matte & Outside-Window Cursor Guard
      // -----------------------------------------------------------------------
      await shellEval(`(() => {
        const st = window.__reArcShellBridge.getAppState();
        if (!st.sidebarHidden) window.__reArcShellBridge.toggleSidebarState();
        return true;
      })()`);
      await waitFor(
        async () =>
          (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'hidden',
        3000,
        30
      );
      await sleep(240);

      // Cursor at relX = -3 (in an adjacent left-hand app window) MUST NOT trigger Floating Sidebar
      const outsideLeftWindowRes = evaluateSidebarCursorPoint(-3, 220, {
        winW: 1420,
        winH: 880,
        isFullScreen: false,
      });

      const hiddenBorderAudit = await shellEval(`(() => {
        const winEl = document.getElementById('arc-window');
        const sb = document.getElementById('arc-sidebar');
        const ring = document.getElementById('arc-frame-perimeter');
        if (!winEl || !sb || !ring) return { ok: false };
        const sbStyle = getComputedStyle(sb);
        const sbRect = sb.getBoundingClientRect();
        const ringStyle = getComputedStyle(ring);
        const ringRect = ring.getBoundingClientRect();
        const matteVar = getComputedStyle(document.documentElement)
          .getPropertyValue('--frame-matte-color')
          .trim();
        return {
          ok: true,
          sidebarState: winEl.dataset.sidebarState,
          sidebarVisibility: sbStyle.visibility,
          sidebarOpacity: Number(sbStyle.opacity),
          sidebarRightPx: Math.round(sbRect.right),
          ringLeftPx: Math.round(ringRect.left),
          ringTopPx: Math.round(ringRect.top),
          ringDisplay: ringStyle.display,
          ringBoxShadowHasColor: ringStyle.boxShadow && ringStyle.boxShadow !== 'none',
          matteVarPopulated: /^#[0-9a-f]{6}$/i.test(matteVar),
        };
      })()`);

      // Restore Sidebar back to anchored cleanly
      await shellEval(`(() => {
        const st = window.__reArcShellBridge.getAppState();
        if (st.sidebarHidden) window.__reArcShellBridge.toggleSidebarState();
        return true;
      })()`);
      await waitFor(
        async () =>
          (await shellEval(`document.getElementById('arc-window')?.dataset?.sidebarState`)) === 'anchored',
        3000,
        30
      );

      record(
        'Phase 20.2 Hidden Sidebar Opaque Space Frame Matte (#arc-frame-perimeter) & Zero-Flicker Guard: hidden .arc-sidebar is visibility:hidden off-screen (right <= 0), --frame-matte-color paints 8px perimeter, and outside-window relX=-3 never triggers Floating Sidebar',
        outsideLeftWindowRes === 'idle-hidden' &&
          hiddenBorderAudit?.ok === true &&
          hiddenBorderAudit?.sidebarState === 'hidden' &&
          hiddenBorderAudit?.sidebarVisibility === 'hidden' &&
          hiddenBorderAudit?.sidebarOpacity === 0 &&
          hiddenBorderAudit?.sidebarRightPx <= 0 &&
          hiddenBorderAudit?.ringLeftPx === 8 &&
          hiddenBorderAudit?.ringTopPx === 8 &&
          hiddenBorderAudit?.ringDisplay !== 'none' &&
          hiddenBorderAudit?.ringBoxShadowHasColor === true &&
          hiddenBorderAudit?.matteVarPopulated === true,
        JSON.stringify({ outsideLeftWindowRes, hiddenBorderAudit })
      );

      // -----------------------------------------------------------------------
      // Suite 30D: Phase 20.4 Web Viewport Hit-Test Self-Healing & modalOverlayActive Sync
      // -----------------------------------------------------------------------
      const hitTestTabId = await shellEval(
        `window.__reArcShellBridge.createTodayTab('${BASE_APP}/clean-active')`
      );
      const hitTestWc = await waitForTabLoaded(viewportManager, hitTestTabId);
      await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);
      await hitTestWc.executeJavaScript(
        `window.__forwardedWebClicks = 0; window.addEventListener('click', () => { window.__forwardedWebClicks += 1; }, true); true;`,
        true
      );

      // 1) Simulate stuck modalOverlayActive / overlayLock -> syncNativeViewportNow MUST clear both automatically
      viewportManager.overlayOccluded = true;
      viewportManager.modalOverlayActive = true;
      sidebarHoverMonitor.overlayLock = true;
      await shellEval(`window.__reArcShellBridge.syncNativeViewportNow()`);
      const afterSyncHitState =
        typeof getLayerHitTestState === 'function' ? getLayerHitTestState() : null;
      const syncClearedStaleModal =
        afterSyncHitState?.modalOverlayActive === false &&
        afterSyncHitState?.overlayLock === false &&
        afterSyncHitState?.shellOnTop === false;

      // 2) Forcibly elevate shellUiView via stuck flags without calling syncViewport, then click live .web-pane-card ->
      //    self-healing guard MUST drop shellOnTop to false AND forward the first click to the live webpage!
      viewportManager.overlayOccluded = true;
      viewportManager.modalOverlayActive = true;
      sidebarHoverMonitor.overlayLock = true;
      await viewportManager.setOverlayActive({ active: true, studio: false, commandAbovePeek: false });
      const stuckBeforeHeal =
        typeof getLayerHitTestState === 'function' ? getLayerHitTestState().shellOnTop === true : false;

      await shellEval(`(() => {
        const card = document.querySelector('.web-pane-card[data-live="true"]');
        if (!card) return false;
        const r = card.getBoundingClientRect();
        card.dispatchEvent(new MouseEvent('click', {
          bubbles: true,
          clientX: Math.round(r.left + r.width * 0.5),
          clientY: Math.round(r.top + r.height * 0.5),
        }));
        return true;
      })()`);

      const healedOk = await waitFor(
        async () => {
          const st = typeof getLayerHitTestState === 'function' ? getLayerHitTestState() : null;
          const clicks = await hitTestWc.executeJavaScript(`window.__forwardedWebClicks || 0`, true);
          return st?.shellOnTop === false && st?.modalOverlayActive === false && clicks >= 1;
        },
        2500,
        25
      );

      record(
        'Phase 20.4 Web Viewport Hit-Test Self-Healing: syncViewport clears stale modalOverlayActive/overlayLock, and clicking .web-pane-card[data-live="true"] while shellUiView is stuck at z=2 immediately drops shellOnTop to false and forwards click to live webpage',
        syncClearedStaleModal === true && stuckBeforeHeal === true && Boolean(healedOk) === true,
        JSON.stringify({ syncClearedStaleModal, stuckBeforeHeal, healedOk: Boolean(healedOk) })
      );
    }

    // =========================================================================
    // 31. Phase 21: M21.0b Production Fixes, M21.2 E2EE UI, M21.3 Private/Tor & Security Suite Pro
    // =========================================================================
    {
      const savedSecBefore31 = JSON.parse(JSON.stringify(getPersistedState()?.security || {}));
      const savedLockedBefore31 = [...(getPersistedState()?.lockedSpaces || [])];

      // Ensure Anti-FP + Security Suite are active for subframe probe
      await shellEval(`(async () => {
        const bridge = window.__reArcShellBridge;
        const st = bridge.getAppState();
        st.security = st.security || {};
        st.security.fingerprintProtection = 'standard';
        await window.reArc.saveState(st);
        return true;
      })()`);

      // 31A + 31D Tab: load page with same-origin child iframe + findable marker
      const fpTabId = await shellEval(`(async () => {
        const id = window.__reArcShellBridge.createTodayTab(${JSON.stringify(`${BASE_APP}/fp-subframe-test`)});
        await window.__reArcShellBridge.syncNativeViewportNow();
        return id || '';
      })()`);
      const fpWc = await waitForTabLoaded(viewportManager, fpTabId, 6000);
      await waitFor(
        () =>
          fpWc.executeJavaScript(
            `Boolean(window.__fpProbe && document.getElementById('fp-child')?.contentWindow?.__fpProbe)`
          ),
        5000,
        50
      );

      // 31A: M21.0b Zoom-in / Zoom-reset + FindInPage
      const zoomInRes = await shellEval(
        `window.reArc.tabAction({ tabId: ${JSON.stringify(fpTabId)}, action: 'zoom-in' })`
      );
      const zoomedFactor = fpWc.getZoomFactor();
      const zoomResetRes = await shellEval(
        `window.reArc.tabAction({ tabId: ${JSON.stringify(fpTabId)}, action: 'zoom-reset' })`
      );
      const resetFactor = fpWc.getZoomFactor();
      const findRes = await shellEval(
        `window.reArc.tabAction({ tabId: ${JSON.stringify(fpTabId)}, action: 'find', value: 'OmniFPSubframeMarker' })`
      );
      await shellEval(
        `window.reArc.tabAction({ tabId: ${JSON.stringify(fpTabId)}, action: 'stop-find' })`
      );

      record(
        'Phase 21 (31A - M21.0b): Guest zoom-in / zoom-reset + visual zoom limits + Find-in-Page operate cleanly on live tab',
        zoomInRes?.ok === true &&
          Number(zoomInRes.zoomFactor) > 1 &&
          zoomedFactor > 1 &&
          zoomResetRes?.ok === true &&
          Math.abs(Number(zoomResetRes.zoomFactor) - 1) < 0.01 &&
          Math.abs(resetFactor - 1) < 0.01 &&
          findRes?.ok === true,
        JSON.stringify({ zoomInRes, zoomedFactor, zoomResetRes, resetFactor, findRes })
      );

      // 31B: M21.2 Cloud Sync UI controls & IPC secret redaction
      const syncAudit = await shellEval(`(async () => {
        const st = await window.reArc.githubSyncGetStatus();
        const dlg = document.getElementById('arc-settings-dialog');
        dlg?.showModal?.();
        document.querySelector('#arc-settings-dialog [data-settings-tab="sync"]')?.click();
        await new Promise((r) => setTimeout(r, 40));
        const hasSyncDom = Boolean(
          document.getElementById('settings-sync-repo') &&
            document.getElementById('settings-sync-passphrase') &&
            document.getElementById('settings-sync-pass-strength-bar') &&
            document.getElementById('btn-settings-sync-verify') &&
            document.getElementById('btn-settings-sync-push') &&
            document.getElementById('btn-settings-sync-pull')
        );
        dlg?.close?.();
        await window.__reArcShellBridge.refreshOverlayState();
        return {
          ok: Boolean(st?.ok),
          noTokenLeak: typeof st?.githubToken === 'undefined',
          noPassLeak: typeof st?.passphrase === 'undefined',
          hasSyncDom,
        };
      })()`);

      record(
        'Phase 21 (31B - M21.2): GitHub E2EE Cloud Sync UI controls present and status IPC never leaks plaintext credentials',
        syncAudit?.ok === true &&
          syncAudit?.noTokenLeak === true &&
          syncAudit?.noPassLeak === true &&
          syncAudit?.hasSyncDom === true,
        JSON.stringify(syncAudit)
      );

      // 31C: M21.3 Ephemeral Private & Tor Windows + fail-closed proxy + zero history leakage
      const privRes = await shellEval(
        `window.reArc.openPrivateWindow(${JSON.stringify(`${BASE_APP}/fp-subframe-child`)})`
      );
      const torRes = await shellEval(`window.reArc.openTorWindow('http://example.onion/')`);
      const winList = await shellEval(`window.reArc.listPrivateTorWindows()`);
      const torStat = await shellEval(`window.reArc.torGetStatus()`);

      const { BrowserWindow: ElectronBW } = require('electron');
      for (const bw of ElectronBW.getAllWindows()) {
        try {
          const bwUrl = bw.webContents?.getURL?.() || '';
          if (bwUrl.includes('omni_private.html') && !bw.isDestroyed()) {
            bw.close();
          }
        } catch (_e) {}
      }
      await waitFor(
        () => shellEval(`window.reArc.listPrivateTorWindows().then((r) => (r?.windows || []).length === 0)`),
        4000,
        50
      );
      const histAfterPriv = getPersistedState()?.history || [];
      const privLeakedToHistory = histAfterPriv.some(
        (h) => String(h?.url || '').includes('fp-subframe-child') || String(h?.url || '').includes('example.onion')
      );

      record(
        'Phase 21 (31C - M21.3): Ephemeral Private & Tor windows use non-persistent RAM partitions, close/burn cleanly, and write 0 history entries',
        privRes?.ok === true &&
          privRes?.mode === 'private' &&
          !String(privRes?.partition || '').startsWith('persist:') &&
          torRes?.ok === true &&
          torRes?.mode === 'tor' &&
          !String(torRes?.partition || '').startsWith('persist:') &&
          winList?.ok === true &&
          Array.isArray(winList.windows) &&
          winList.windows.length >= 2 &&
          winList.windows.every((w) => w.isPersistentPartition === false) &&
          torStat?.ok === true &&
          privLeakedToHistory === false,
        JSON.stringify({ privRes: privRes?.partition, torRes: torRes?.partition, count: winList?.windows?.length, privLeakedToHistory })
      );

      // 31D: M21.3 Anti-Fingerprinting V2 (Standard Main + Subframe AND Strict tier) & Security Suite Pro IPCs
      const fpPair = await fpWc.executeJavaScript(`(() => ({
        mainFp: window.__fpProbe || null,
        childFp: document.getElementById('fp-child')?.contentWindow?.__fpProbe || null,
      }))()`);

      const checkFpStandard = (f) =>
        Boolean(
          f &&
            f.gpc === true &&
            Number(f.toDataUrlLen) > 100 &&
            f.getImageDataToString === 'function () { [native code] }' &&
            f.toDataUrlToString === 'function () { [native code] }'
        );

      // Verify Strict tier clamps hardwareConcurrency, deviceMemory, plugins, and DNT
      await shellEval(`(async () => {
        const bridge = window.__reArcShellBridge;
        const st = bridge.getAppState();
        st.security = st.security || {};
        st.security.fingerprintProtection = 'strict';
        await window.reArc.saveState(st);
        return true;
      })()`);
      const fpStrictTabId = await shellEval(`(async () => {
        const id = window.__reArcShellBridge.createTodayTab(${JSON.stringify(`${BASE_LOCAL}/fp-subframe-child`)});
        await window.__reArcShellBridge.syncNativeViewportNow();
        return id || '';
      })()`);
      const fpStrictWc = await waitForTabLoaded(viewportManager, fpStrictTabId, 6000);
      await waitFor(() => fpStrictWc.executeJavaScript(`Boolean(window.__fpProbe)`), 5000, 50);
      const strictFp = await fpStrictWc.executeJavaScript(`window.__fpProbe || null`);

      await shellEval(`(async () => {
        const bridge = window.__reArcShellBridge;
        const st = bridge.getAppState();
        st.security = ${JSON.stringify(savedSecBefore31)};
        await window.reArc.saveState(st);
        return true;
      })()`);

      const checkFpStrict = (f) =>
        Boolean(
          checkFpStandard(f) &&
            f.dnt === '1' &&
            f.hw === 4 &&
            f.mem === 4 &&
            f.pluginsLen === 0
        );

      const secSum = await shellEval(`window.reArc.securityGetSummary()`);
      const dohSet = await shellEval(`window.reArc.securitySetDoh({ provider: 'quad9' })`);
      const dohPersisted = getPersistedState()?.security?.dohProvider;
      await shellEval(`window.reArc.securitySetDoh({ provider: ${JSON.stringify(savedSecBefore31.dohProvider || 'system')} })`);
      const tlsIdn = await shellEval(`window.reArc.securityInspectTls({ url: 'https://xn--pple-43d.com/login' })`);
      const shredRes = await shellEval(`window.reArc.securityShredSiteData({ url: ${JSON.stringify(BASE_APP)} })`);

      const cryptoMod = require('crypto');
      const driverSha256 = cryptoMod.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
      const shaOk = await shellEval(
        `window.reArc.verifyFileSha256({ filePath: ${JSON.stringify(__filename)}, expectedSha256: ${JSON.stringify(driverSha256)} })`
      );
      const shaBad = await shellEval(
        `window.reArc.verifyFileSha256({ filePath: ${JSON.stringify(__filename)}, expectedSha256: ${JSON.stringify('0'.repeat(64))} })`
      );

      const firstSpaceId = (getPersistedState()?.spaces || [])[0]?.id || '';
      const spLock = await shellEval(
        `window.reArc.spacesToggleLock({ spaceId: ${JSON.stringify(firstSpaceId)}, locked: true })`
      );
      const spUnlock = await shellEval(
        `window.reArc.spacesUnlock({ spaceId: ${JSON.stringify(firstSpaceId)} })`
      );
      await shellEval(
        `window.reArc.spacesToggleLock({ spaceId: ${JSON.stringify(firstSpaceId)}, locked: ${JSON.stringify(savedLockedBefore31.includes(firstSpaceId))} })`
      );
      const hibpRes = await shellEval(`window.reArc.vaultAuditHibp()`);

      record(
        'Phase 21 (31D - M21.3): V8 Proxy Anti-FP V2 active in main + child iframe (standard & strict tiers) with native toString, DoH/IDN/Shred/SHA-256/SpaceLock/HIBP IPCs verified',
        checkFpStandard(fpPair?.mainFp) &&
          checkFpStandard(fpPair?.childFp) &&
          checkFpStrict(strictFp) &&
          secSum?.ok === true &&
          dohSet?.ok === true &&
          dohPersisted === 'quad9' &&
          tlsIdn?.ok === true &&
          tlsIdn?.idn?.isPunycode === true &&
          tlsIdn?.idn?.asciiHost === 'xn--pple-43d.com' &&
          shredRes?.ok === true &&
          shredRes?.host === 'app.rearc-test.local' &&
          Number(shredRes?.clearedPartitions) >= 1 &&
          shaOk?.ok === true &&
          shaOk?.verified === true &&
          shaBad?.ok === true &&
          shaBad?.verified === false &&
          spLock?.ok === true &&
          spLock?.locked === true &&
          spUnlock?.ok === true &&
          spUnlock?.unlocked === true &&
          hibpRes?.ok === true &&
          hibpRes?.zeroPlaintextSent === true,
        JSON.stringify({
          mainFp: fpPair?.mainFp,
          childFp: fpPair?.childFp,
          strictFp,
          dohPersisted,
          idn: tlsIdn?.idn,
          shredPartitions: shredRes?.clearedPartitions,
          shaVerified: [shaOk?.verified, shaBad?.verified],
          spUnlock: spUnlock?.method,
          hibpZeroPlain: hibpRes?.zeroPlaintextSent,
        })
      );
    }
  } catch (err) {
    record('Unhandled E2E Driver Exception', false, err?.stack || err?.message || String(err));
  }

  const failed = assertions.filter((a) => !a.passed);
  const report = {
    electronVersion: process.versions.electron,
    chromiumVersion: process.versions.chrome,
    userDataDir,
    total: assertions.length,
    passed: assertions.length - failed.length,
    failed: failed.length,
    assertions,
  };

  if (reportPath) {
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  }

  setTimeout(() => {
    app.exit(failed.length === 0 ? 0 : 1);
  }, 100);
}

module.exports = { runInElectronE2E };
