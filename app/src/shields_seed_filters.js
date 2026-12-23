// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

// ============================================================================
// Brave Shields + Helium Zero-Leak Cold-Boot Filter Seed & $redirect Surrogates
// Active at 0ms on cold boot with zero network latency; updated every 12h via ETag.
// ============================================================================

const SURROGATE_SCRIPTS = {
  noopjs: '(function() {})();',
  noopjson: '{}',
  nooptext: '',
  noopframe: '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body></body></html>',
  'googlesyndication_adsbygoogle.js': [
    '(function() {',
    '  const w = window;',
    '  const q = Array.isArray(w.adsbygoogle) ? w.adsbygoogle : [];',
    '  q.loaded = true;',
    '  q.push = function() { return 0; };',
    '  w.adsbygoogle = q;',
    '})();',
  ].join('\n'),
  'googletagservices_gpt.js': [
    '(function() {',
    '  const noop = function() {};',
    '  const noopThis = function() { return this; };',
    '  const companionAdsService = { addEventListener: noopThis, enableSyncLoading: noop, setRefreshUnfilledSlots: noop };',
    '  const pubadsService = {',
    '    addEventListener: noopThis, clear: noop, clearCategoryExclusions: noopThis,',
    '    clearTagForChildDirectedTreatment: noopThis, clearTargeting: noopThis,',
    '    collapseEmptyDivs: noop, defineOutOfPagePassback: function() { return slot(); },',
    '    definePassback: function() { return slot(); }, disableInitialLoad: noop,',
    '    display: noop, enableAsyncRendering: noop, enableSingleRequest: noop,',
    '    enableVideoAds: noop, get: function() { return null; },',
    '    getAttributeKeys: function() { return []; }, getSlots: function() { return []; },',
    '    getTargeting: function() { return []; }, getTargetingKeys: function() { return []; },',
    '    isInitialLoadDisabled: function() { return true; }, refresh: noop,',
    '    set: noopThis, setCategoryExclusion: noopThis, setCentering: noop,',
    '    setCookieOptions: noopThis, setForceSafeFrame: noopThis,',
    '    setLocation: noopThis, setPublisherProvidedId: noopThis,',
    '    setRequestNonPersonalizedAds: noopThis, setSafeFrameConfig: noopThis,',
    '    setTagForChildDirectedTreatment: noopThis, setTargeting: noopThis,',
    '    setVideoContent: noopThis, updateCorrelator: noop',
    '  };',
    '  function slot() {',
    '    return {',
    '      addService: noopThis, clearCategoryExclusions: noopThis, clearTargeting: noopThis,',
    '      defineSizeMapping: noopThis, get: function() { return null; },',
    '      getAdUnitPath: function() { return ""; }, getAttributeKeys: function() { return []; },',
    '      getCategoryExclusions: function() { return []; }, getDomId: function() { return ""; },',
    '      getResponseInformation: function() { return null; }, getSlotElementId: function() { return ""; },',
    '      getTargeting: function() { return []; }, getTargetingKeys: function() { return []; },',
    '      set: noopThis, setCategoryExclusion: noopThis, setClickUrl: noopThis,',
    '      setCollapseEmptyDiv: noopThis, setSafeFrameConfig: noopThis, setTargeting: noopThis',
    '    };',
    '  }',
    '  const gt = window.googletag || {};',
    '  const cmd = Array.isArray(gt.cmd) ? gt.cmd : [];',
    '  cmd.push = function(fn) { if (typeof fn === "function") { try { fn(); } catch (_) {} } return 1; };',
    '  window.googletag = Object.assign(gt, {',
    '    apiReady: true, pubadsReady: true, cmd: cmd,',
    '    companionAds: function() { return companionAdsService; },',
    '    content: function() { return { addEventListener: noopThis, setContent: noop }; },',
    '    defineOutOfPageSlot: slot, defineSlot: slot, destroySlots: noop,',
    '    disablePublisherConsole: noop, display: noop, enableServices: noop,',
    '    getVersion: function() { return ""; }, pubads: function() { return pubadsService; },',
    '    setAdIframeTitle: noop, sizeMapping: function() {',
    '      return { addSize: noopThis, build: function() { return []; } };',
    '    }',
    '  });',
    '  while (cmd.length > 0) {',
    '    const fn = cmd.shift();',
    '    if (typeof fn === "function") { try { fn(); } catch (_) {} }',
    '  }',
    '})();',
  ].join('\n'),
  'google_ima.js': [
    '(function() {',
    '  const noop = function() {};',
    '  const g = window.google = window.google || {};',
    '  g.ima = {',
    '    AdDisplayContainer: function() { this.initialize = noop; this.destroy = noop; },',
    '    AdsLoader: function() {',
    '      this._listeners = {};',
    '      this.addEventListener = function(t, fn) { this._listeners[t] = fn; };',
    '      this.removeEventListener = noop;',
    '      this.contentComplete = noop;',
    '      this.destroy = noop;',
    '      this.getSettings = function() { return g.ima.settings; };',
    '      this.requestAds = function() {',
    '        const errFn = this._listeners.adError;',
    '        if (typeof errFn === "function") {',
    '          setTimeout(function() {',
    '            try { errFn({ getError: function() { return { getErrorCode: function() { return 1005; }, getMessage: function() { return ""; } }; } }); } catch (_) {}',
    '          }, 0);',
    '        }',
    '      };',
    '    },',
    '    AdsManager: function() { this.init = noop; this.start = noop; this.destroy = noop; this.resize = noop; },',
    '    AdsManagerLoadedEvent: { Type: { ADS_MANAGER_LOADED: "adsManagerLoaded" } },',
    '    AdsRenderingSettings: function() {},',
    '    AdsRequest: function() {},',
    '    AdError: { ErrorCode: {} },',
    '    AdErrorEvent: { Type: { AD_ERROR: "adError" } },',
    '    AdEvent: { Type: { ALL_ADS_COMPLETED: "allAdsCompleted", CONTENT_RESUME_REQUESTED: "contentResumeRequested" } },',
    '    CompanionAdSelectionSettings: { CreativeType: {}, ResourceType: {}, SizeCriteria: {} },',
    '    ImaSdkSettings: { VpaidMode: { DISABLED: 0, ENABLED: 1, INSECURE: 2 } },',
    '     OmidAccessMode: { FULL: "full", DOMAIN: "domain", LIMITED: "limited" },',
    '    UiElements: { AD_ATTRIBUTION: "adAttribution", COUNTDOWN: "countdown" },',
    '    ViewMode: { NORMAL: "normal", FULLSCREEN: "fullscreen", THUMBNAIL: "thumbnail" },',
    '    VERSION: "3.0.0",',
    '    settings: {',
    '      setAutoPlayAdBreaks: noop, setCompanionBackfill: noop, setCookiesEnabled: noop,',
    '      setDisableCustomPlaybackForIOS10Plus: noop, setFeatureFlags: noop, setLocale: noop,',
    '      setNumRedirects: noop, setPageCorrelator: noop, setPlayerType: noop,',
    '      setPlayerVersion: noop, setPpid: noop, setSessionId: noop, setVpaidMode: noop',
    '    }',
    '  };',
    '})();',
  ].join('\n'),
  'doubleclick_instream_ad_status.js': 'window.google_ad_status = 1;',
};

const toBase64DataUri = (mime, body) =>
  `data:${mime};base64,${Buffer.from(body, 'utf8').toString('base64')}`;

const SURROGATE_DATA_URIS = {
  noopjs: toBase64DataUri('application/javascript; charset=utf-8', SURROGATE_SCRIPTS.noopjs),
  noopjson: toBase64DataUri('application/json; charset=utf-8', SURROGATE_SCRIPTS.noopjson),
  nooptext: toBase64DataUri('text/plain; charset=utf-8', SURROGATE_SCRIPTS.nooptext),
  noopframe: toBase64DataUri('text/html; charset=utf-8', SURROGATE_SCRIPTS.noopframe),
  // Minimal valid 0.1s silent MP3 frame & minimal ftyp/moov MP4 header
  'noopmp3-0.1s':
    'data:audio/mpeg;base64,//uQxAAAAAAAAAAAAAAAAAAAAAAAWGluZwAAAA8AAAACAAACcQCAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA',
  'noopmp4-1s':
    'data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAAIZnJlZQAAAu1tZGF0AAACrgYF//+q3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE0OCByMjc5NSA2YThhOWI2',
  'googlesyndication_adsbygoogle.js': toBase64DataUri(
    'application/javascript; charset=utf-8',
    SURROGATE_SCRIPTS['googlesyndication_adsbygoogle.js']
  ),
  'googletagservices_gpt.js': toBase64DataUri(
    'application/javascript; charset=utf-8',
    SURROGATE_SCRIPTS['googletagservices_gpt.js']
  ),
  'google_ima.js': toBase64DataUri(
    'application/javascript; charset=utf-8',
    SURROGATE_SCRIPTS['google_ima.js']
  ),
  'doubleclick_instream_ad_status.js': toBase64DataUri(
    'application/javascript; charset=utf-8',
    SURROGATE_SCRIPTS['doubleclick_instream_ad_status.js']
  ),
};

const SURROGATE_BINARY_BASE64 = {
  'noopmp3-0.1s':
    '//uQxAAAAAAAAAAAAAAAAAAAAAAAWGluZwAAAA8AAAACAAACcQCAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA',
  'noopmp4-1s':
    'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAAIZnJlZQAAAu1tZGF0AAACrgYF//+q3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE0OCByMjc5NSA2YThhOWI2',
};

function getSurrogateResponsePayload(name) {
  const cleanName = String(name || '').replace(/^\/+/, '');
  if (cleanName === 'noopmp3-0.1s') {
    return {
      mime: 'audio/mpeg',
      body: Buffer.from(SURROGATE_BINARY_BASE64['noopmp3-0.1s'], 'base64'),
    };
  }
  if (cleanName === 'noopmp4-1s') {
    return {
      mime: 'video/mp4',
      body: Buffer.from(SURROGATE_BINARY_BASE64['noopmp4-1s'], 'base64'),
    };
  }
  if (cleanName === 'noopjson') {
    return { mime: 'application/json; charset=utf-8', body: SURROGATE_SCRIPTS.noopjson };
  }
  if (cleanName === 'noopframe') {
    return { mime: 'text/html; charset=utf-8', body: SURROGATE_SCRIPTS.noopframe };
  }
  if (cleanName === 'nooptext') {
    return { mime: 'text/plain; charset=utf-8', body: SURROGATE_SCRIPTS.nooptext };
  }
  const jsBody = Object.hasOwn(SURROGATE_SCRIPTS, cleanName)
    ? SURROGATE_SCRIPTS[cleanName]
    : SURROGATE_SCRIPTS.noopjs;
  return { mime: 'application/javascript; charset=utf-8', body: jsBody };
}

function makeSurrogateMatch(name) {
  return {
    name,
    surrogateUrl: `rearc-surrogate://shim/${name}`,
    dataUri: SURROGATE_DATA_URIS[name] || SURROGATE_DATA_URIS.noopjs,
  };
}

function matchSurrogateRedirect(rawUrl, resourceType = '') {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const lower = rawUrl.toLowerCase();

  // Google IMA HTML5 Video Ad SDK (YouTube & Embedded Players)
  if (
    lower.includes('imasdk.googleapis.com/js/sdkloader/ima3') ||
    lower.includes('/instream/html5/ima3.js')
  ) {
    return makeSurrogateMatch('google_ima.js');
  }

  // DoubleClick instream anti-adblock probe (checked by YouTube desktop player!)
  if (lower.includes('doubleclick.net/instream/ad_status.js') || lower.includes('/instream/ad_status.js')) {
    return makeSurrogateMatch('doubleclick_instream_ad_status.js');
  }

  // Google AdSense (adsbygoogle.js)
  if (lower.includes('googlesyndication.com/pagead/js/adsbygoogle.js') || lower.includes('/adsbygoogle.js')) {
    return makeSurrogateMatch('googlesyndication_adsbygoogle.js');
  }

  // Google Publisher Tags (gpt.js)
  if (
    lower.includes('doubleclick.net/tag/js/gpt.js') ||
    lower.includes('googletagservices.com/tag/js/gpt.js')
  ) {
    return makeSurrogateMatch('googletagservices_gpt.js');
  }

  // YouTube & Google Pagead / Stats beacons expecting 200 OK empty/JSON/JS
  if (
    lower.includes('/api/stats/ads') ||
    lower.includes('/youtubei/v1/player/ad_break') ||
    lower.includes('/get_midroll_info') ||
    lower.includes('doubleclick.net/pagead/id') ||
    lower.includes('/pagead/id?') ||
    lower.endsWith('/pagead/id')
  ) {
    return makeSurrogateMatch('noopjson');
  }

  if (
    lower.includes('youtube.com/pagead/') ||
    lower.includes('youtube-nocookie.com/pagead/') ||
    lower.includes('/pagead/interaction') ||
    lower.includes('/pagead/lvz') ||
    lower.includes('/ptracking?') ||
    (lower.includes('/api/stats/qoe') && lower.includes('adformat='))
  ) {
    if (resourceType === 'script') {
      return makeSurrogateMatch('noopjs');
    }
    if (resourceType === 'subFrame') {
      return makeSurrogateMatch('noopframe');
    }
    return makeSurrogateMatch('nooptext');
  }

  if (
    resourceType === 'script' &&
    (lower.includes('google-analytics.com/analytics.js') ||
      lower.includes('googletagmanager.com/gtag/js') ||
      lower.includes('googletagmanager.com/gtm.js'))
  ) {
    return makeSurrogateMatch('noopjs');
  }

  return null;
}

const SEED_RULES_VERSION = 4;

const SEED_FILTER_RULES = [
  // --- YouTube & Google Video Ad Infrastructure (Main, Shorts, Embeds) ---
  '||doubleclick.net^',
  '||googlesyndication.com^',
  '||googleadservices.com^',
  '||googletagservices.com^',
  '||adservice.google.com^',
  '||adservice.google.*^',
  '||2mdn.net^',
  '||imasdk.googleapis.com/js/sdkloader/ima3.js',
  '||youtube.com/api/stats/ads',
  '||youtube.com/pagead/',
  '||youtube-nocookie.com/pagead/',
  '||youtube.com/ptracking',
  '||youtube.com/get_midroll_',
  '||youtube.com/youtubei/v1/player/ad_break',
  '||youtube.com/pcs/activeview',
  '||m.youtube.com/api/stats/ads',
  '||m.youtube.com/pagead/',
  '/api/stats/ads?',
  '/youtubei/v1/player/ad_break',
  '/pagead/adview',
  '/pagead/lvz',
  '/pagead/interaction/',
  '/get_midroll_info',
  // Google Video Server-side ad pod URL patterns (never block normal MSE videoplayback chunks!)
  '/videoplayback?*ctier=L&*&oad=',
  '||googlevideo.com/initplayback?*oad=',

  // --- WebSocket Ad/Tracker Streams (ws:// & wss://) ---
  '||ad-telemetry.example^$websocket',
  '/ads-ws$websocket',
  '/tracker-ws$websocket',
  '||live-ads-stream.*^$websocket',

  // --- Major Ad Networks, RTB Exchanges & Trackers (EasyList + EasyPrivacy + Peter Lowe Core) ---
  '||google-analytics.com^',
  '||googletagmanager.com^',
  '||analytics.google.com^',
  '||adsystem.com^',
  '||amazon-adsystem.com^',
  '||aax.amazon-adsystem.com^',
  '||adsrvr.org^',
  '||adnxs.com^',
  '||rubiconproject.com^',
  '||pubmatic.com^',
  '||openx.net^',
  '||casalemedia.com^',
  '||criteo.com^',
  '||criteo.net^',
  '||taboola.com^',
  '||outbrain.com^',
  '||zemanta.com^',
  '||mgid.com^',
  '||revcontent.com^',
  '||teads.tv^',
  '||smartadserver.com^',
  '||3lift.com^',
  '||triplelift.com^',
  '||bidswitch.net^',
  '||sharethrough.com^',
  '||sovrn.com^',
  '||lijit.com^',
  '||gumgum.com^',
  '||media.net^',
  '||yieldmo.com^',
  '||indexww.com^',
  '||spotxchange.com^',
  '||springserve.com^',
  '||innovid.com^',
  '||flashtalking.com^',
  '||moatads.com^',
  '||adsafeprotected.com^',
  '||doubleverify.com^',
  '||scorecardresearch.com^',
  '||quantserve.com^',
  '||quantcount.com^',
  '||krxd.net^',
  '||bluekai.com^',
  '||demdex.net^',
  '||omtrdc.net^',
  '||everesttech.net^',
  '||exelator.com^',
  '||rlcdn.com^',
  '||tapad.com^',
  '||liadm.com^',
  '||id5-sync.com^',
  '||crwdcntrl.net^',
  '||lotame.com^',
  '||eyeota.net^',
  '||agkn.com^',
  '||mathtag.com^',
  '||turn.com^',
  '||mediamath.com^',
  '||adform.net^',
  '||serving-sys.com^',
  '||sizmek.com^',
  '||celtra.com^',
  '||kargo.com^',
  '||nativo.com^',
  '||connatix.com^',
  '||primis.tech^',
  '||jwpltx.com^',
  '||aniview.com^',
  '||vidazoo.com^',

  // --- Social Pixels, Session Replay & Fingerprinting Telemetry ---
  '||connect.facebook.net/*/fbevents.js',
  '||facebook.com/tr/',
  '||analytics.tiktok.com^',
  '||ads.tiktok.com^',
  '||ads-twitter.com^',
  '||static.ads-twitter.com^',
  '||t.co/i/adsct',
  '||px.ads.linkedin.com^',
  '||snap.licdn.com/li.lms-analytics/',
  '||sc-static.net/scevent.min.js',
  '||tr.snapchat.com^',
  '||ct.pinterest.com^',
  '||alb.reddit.com/snoo.gif',
  '||events.redditmedia.com^',
  '||bat.bing.com^',
  '||clarity.ms^',
  '||hotjar.com^',
  '||hotjar.io^',
  '||fullstory.com^',
  '||mouseflow.com^',
  '||luckyorange.com^',
  '||crazyegg.com^',
  '||logrocket.io^',
  '||logrocket.com^',
  '||smartlook.com^',
  '||inspectlet.com^',
  '||heapanalytics.com^',
  '||mixpanel.com^',
  '||api.amplitude.com^',
  '||cdn.amplitude.com^',
  '||api.segment.io^',
  '||cdn.segment.com/analytics.js',
  '||braze.com^',
  '||iad-01.braze.com^',
  '||appsflyer.com^',
  '||adjust.com^',
  '||branch.io^',
  '||app.link^$3p',
  '||kochava.com^',
  '||singular.net^',
  '||chartbeat.com^',
  '||chartbeat.net^',
  '||parsely.com^',
  '||permutive.com^',
  '||cxense.com^',
  '||piano.io^$3p',
  '||tinypass.com^$3p',
  '||nr-data.net^',
  '||bam.nr-data.net^',
  '||mc.yandex.ru^',
  '||an.yandex.ru^',
  '||hm.baidu.com^',

  // --- Cosmetic Hiding Rules (YouTube + Universal Ad Containers) ---
  'youtube.com##ytd-ad-slot-renderer',
  'youtube.com##ytd-in-feed-ad-layout-renderer',
  'youtube.com##ytd-banner-promo-renderer',
  'youtube.com##ytd-display-ad-renderer',
  'youtube.com##ytd-statement-banner-renderer',
  'youtube.com##ytd-promoted-sparkles-web-renderer',
  'youtube.com##ytd-promoted-sparkles-text-search-renderer',
  'youtube.com##ytd-compact-promoted-video-renderer',
  'youtube.com##ytd-player-legacy-desktop-watch-ads-renderer',
  'youtube.com##ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"]',
  'youtube.com##ytd-merch-shelf-renderer',
  'youtube.com##ytd-reel-video-renderer[is-ad]',
  'youtube.com###masthead-ad',
  'youtube.com#@##player-ads',
  'youtube.com##.ytp-ad-module',
  'youtube.com##.ytp-ad-overlay-container',
  'youtube.com##.ytp-ad-message-container',
  'youtube.com##.ytp-featured-product',
  'youtube.com##ytd-enforcement-message-view-model',
  '##.adsbygoogle',
  '##ins.adsbygoogle',
  '##div[id^="div-gpt-ad"]',
  '##div[data-google-query-id]',
  '##iframe[src*="doubleclick.net"]',
  '##iframe[src*="googlesyndication.com"]',
].join('\n');

const FILTER_LIST_SOURCES = [
  'https://easylist.to/easylist/easylist.txt',
  'https://easylist.to/easylist/easyprivacy.txt',
  'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=0&mimetype=plaintext',
  'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt',
  'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/quick-fixes.txt',
  'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/unbreak.txt',
  'https://raw.githubusercontent.com/brave/adblock-lists/master/brave-lists/brave-specific.txt',
  'https://raw.githubusercontent.com/brave/adblock-lists/master/brave-unbreak.txt',
];

module.exports = {
  SEED_RULES_VERSION,
  SEED_FILTER_RULES,
  SURROGATE_SCRIPTS,
  SURROGATE_DATA_URIS,
  FILTER_LIST_SOURCES,
  getSurrogateResponsePayload,
  matchSurrogateRedirect,
};
