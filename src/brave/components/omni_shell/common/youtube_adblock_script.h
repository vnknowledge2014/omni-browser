// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_OMNI_SHELL_COMMON_YOUTUBE_ADBLOCK_SCRIPT_H_
#define BRAVE_COMPONENTS_OMNI_SHELL_COMMON_YOUTUBE_ADBLOCK_SCRIPT_H_

#include <string>

#include "base/strings/string_util.h"
#include "url/gurl.h"

namespace omni_shell {

inline bool IsYouTubeAdblockEligibleUrl(const GURL& url) {
  if (!url.is_valid() || !url.SchemeIsHTTPOrHTTPS()) {
    return false;
  }
  const std::string host = base::ToLowerASCII(std::string(url.host()));
  if (host.empty()) {
    return false;
  }
  // Strictly never modify Google/YouTube authentication & OAuth origins.
  if (host == "accounts.google.com" ||
      base::EndsWith(host, ".accounts.google.com") ||
      host == "accounts.youtube.com") {
    return false;
  }
  if (host == "youtube.com" || base::EndsWith(host, ".youtube.com") ||
      host == "youtube-nocookie.com" ||
      base::EndsWith(host, ".youtube-nocookie.com") || host == "youtu.be" ||
      host == "yt.rearc-test.local" || host == "embed.rearc-test.local") {
    return true;
  }
  return false;
}

inline constexpr char kOmniYouTubeCosmeticCss[] = R"CSS(
ytd-ad-slot-renderer,
ytd-in-feed-ad-layout-renderer,
ytd-banner-promo-renderer,
ytd-display-ad-renderer,
ytd-statement-banner-renderer,
ytd-promoted-sparkles-web-renderer,
ytd-promoted-sparkles-text-search-renderer,
ytd-compact-promoted-video-renderer,
ytd-player-legacy-desktop-watch-ads-renderer,
ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"],
ytd-merch-shelf-renderer,
ytd-reel-video-renderer[is-ad],
#masthead-ad,
.ytp-ad-module,
.ytp-ad-overlay-container,
.ytp-ad-message-container,
.ytp-featured-product,
ytd-enforcement-message-view-model,
tp-yt-paper-dialog:has(ytd-enforcement-message-view-model) {
  display: none !important;
}
)CSS";

inline constexpr char kOmniYouTubeAdPrunerJs[] = R"JS(
(() => {
  'use strict';
  const kSym = Symbol.for('__omni_yt_adblock_v1');
  if (window[kSym]) return;
  try {
    Object.defineProperty(window, kSym, {
      value: true,
      configurable: false,
      enumerable: false,
      writable: false,
    });
  } catch (_) {}

  const host = String(location.hostname || '').toLowerCase();
  if (host === 'accounts.google.com' ||
      host.endsWith('.accounts.google.com') ||
      host === 'accounts.youtube.com') {
    return;
  }

  const isYouTubeSurface =
    host === 'youtube.com' ||
    host.endsWith('.youtube.com') ||
    host === 'youtube-nocookie.com' ||
    host.endsWith('.youtube-nocookie.com') ||
    host === 'youtu.be' ||
    host === 'yt.rearc-test.local' ||
    host === 'embed.rearc-test.local';
  if (!isYouTubeSurface) return;

  const origFnToString = Function.prototype.toString;
  const wrapNativeFn = (fn, applyFn) =>
    typeof fn === 'function' ? new Proxy(fn, { apply: applyFn }) : fn;

  const YT_AD_KEYS = new Set([
    'adPlacements',
    'playerAds',
    'adSlots',
    'adBreakHeartbeatParams',
    'adSafetyReason',
    'playerLegacyDesktopWatchAdsRenderer',
    'instreamAdPlayerOverlayRenderer',
    'linearAdSequenceRenderer',
    'adPlacementRenderer',
  ]);

  const YT_AD_ITEM_KEYS = [
    'adSlotRenderer',
    'inFeedAdLayoutRenderer',
    'promotedSparklesWebRenderer',
    'promotedSparklesTextSearchRenderer',
    'compactPromotedVideoRenderer',
    'bannerPromoRenderer',
    'statementBannerRenderer',
    'brandVideoSingletonRenderer',
    'brandVideoShelfRenderer',
    'displayAdRenderer',
  ];

  function isYouTubeAdEntry(item) {
    if (!item || typeof item !== 'object') return false;
    for (let i = 0; i < YT_AD_ITEM_KEYS.length; i++) {
      if (YT_AD_ITEM_KEYS[i] in item) return true;
    }
    if (item.isAd === true) return true;
    if (item.reelWatchEndpoint && item.reelWatchEndpoint.adClientParams) {
      return true;
    }
    if (item.command && item.command.reelWatchEndpoint &&
        item.command.reelWatchEndpoint.adClientParams) {
      return true;
    }
    if (item.richItemRenderer && item.richItemRenderer.content) {
      return isYouTubeAdEntry(item.richItemRenderer.content);
    }
    return false;
  }

  const prunedPayloads = new WeakSet();
  function pruneYouTubePayload(node, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 22) return node;
    if (depth === 0) {
      if (prunedPayloads.has(node)) return node;
      prunedPayloads.add(node);
    }
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) {
        if (isYouTubeAdEntry(node[i])) {
          node.splice(i, 1);
        } else if (node[i] && typeof node[i] === 'object') {
          pruneYouTubePayload(node[i], depth + 1);
        }
      }
      return node;
    }
    for (const k of Object.keys(node)) {
      if (YT_AD_KEYS.has(k)) {
        delete node[k];
        continue;
      }
      if (k === 'masthead' && node[k] && typeof node[k] === 'object') {
        if ('adSlotRenderer' in node[k] ||
            'mastheadAd' in node[k] ||
            'bannerPromoRenderer' in node[k]) {
          delete node[k];
          continue;
        }
      }
      const val = node[k];
      if (val && typeof val === 'object') {
        pruneYouTubePayload(val, depth + 1);
      }
    }
    return node;
  }

  // Defuse Kevlar anti-adblock abnormality halt & 5s/17s black-screen timers.
  let lastYtNavMark =
    typeof performance !== 'undefined' ? performance.now() : 0;
  window.addEventListener(
    'yt-navigate-start',
    () => {
      lastYtNavMark =
        typeof performance !== 'undefined' ? performance.now() : 0;
    },
    { passive: true, capture: true }
  );

  const isYouTubePlaybackAlreadyActive = () => {
    try {
      if (typeof document === 'undefined' || !document) return false;
      const v = document.querySelector(
        '#movie_player video, video.html5-main-video'
      );
      if (!v) return false;
      return !v.paused || v.currentTime >= 0.25;
    } catch (_) {
      return false;
    }
  };

  const origSetTimeoutFn =
    typeof window.setTimeout === 'function' ? window.setTimeout : null;
  const patchedSetTimeoutRef = (() => {
    if (!origSetTimeoutFn) return null;
    const wrapped = wrapNativeFn(
      origSetTimeoutFn,
      function (target, thisArg, callArgs) {
        const handler = callArgs[0];
        const timeout = callArgs[1];
        if (
          typeof handler === 'function' &&
          (timeout === 5000 || timeout === 17000) &&
          !isYouTubePlaybackAlreadyActive()
        ) {
          try {
            const fnStr = origFnToString.call(handler);
            const navElapsed =
              (typeof performance !== 'undefined' ? performance.now() : 0) -
              lastYtNavMark;
            if (
              (timeout === 5000 &&
                (fnStr.includes(',a,b);') ||
                  (navElapsed < 4500 &&
                    fnStr.includes('.apply(this,') &&
                    fnStr.includes('instanceof Error?')))) ||
              (timeout === 17000 && fnStr.includes('[native code]'))
            ) {
              const nextArgs = callArgs.slice();
              nextArgs[1] = 1;
              return Reflect.apply(target, thisArg, nextArgs);
            }
          } catch (_) {}
        }
        return Reflect.apply(target, thisArg, callArgs);
      }
    );
    window.setTimeout = wrapped;
    return wrapped;
  })();

  const patchedPromiseThenRef = (() => {
    if (typeof Promise !== 'function' || !Promise.prototype ||
        typeof Promise.prototype.then !== 'function') {
      return null;
    }
    const checkedThenFns = new WeakMap();
    const noopAbnormality = function () {};
    const wrappedThen = wrapNativeFn(
      Promise.prototype.then,
      function (target, thisArg, callArgs) {
        const onFulfilled = callArgs[0];
        if (typeof onFulfilled === 'function') {
          let isAbnormality = checkedThenFns.get(onFulfilled);
          if (isAbnormality === undefined) {
            isAbnormality = false;
            try {
              isAbnormality = origFnToString
                .call(onFulfilled)
                .includes('onAbnormalityDetected');
            } catch (_) {}
            checkedThenFns.set(onFulfilled, isAbnormality);
          }
          if (isAbnormality) {
            return Reflect.apply(target, thisArg, [
              noopAbnormality,
              callArgs[1],
            ]);
          }
        }
        return Reflect.apply(target, thisArg, callArgs);
      }
    );
    Promise.prototype.then = wrappedThen;
    return wrappedThen;
  })();

  for (const globalProp of ['ytInitialPlayerResponse', 'ytInitialData']) {
    let currentVal = window[globalProp];
    if (currentVal && typeof currentVal === 'object') {
      pruneYouTubePayload(currentVal);
    }
    try {
      Object.defineProperty(window, globalProp, {
        configurable: true,
        enumerable: true,
        get() {
          return currentVal;
        },
        set(nextVal) {
          if (nextVal && typeof nextVal === 'object') {
            pruneYouTubePayload(nextVal);
          }
          currentVal = nextVal;
        },
      });
    } catch (_) {}
  }

  let ytPlayerRef = window.ytplayer;
  const sanitizeYtPlayerObj = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    const rawResp = obj?.config?.args?.raw_player_response;
    if (rawResp && typeof rawResp === 'object') {
      pruneYouTubePayload(rawResp);
    }
  };
  sanitizeYtPlayerObj(ytPlayerRef);
  try {
    Object.defineProperty(window, 'ytplayer', {
      configurable: true,
      enumerable: true,
      get() {
        sanitizeYtPlayerObj(ytPlayerRef);
        return ytPlayerRef;
      },
      set(nextVal) {
        ytPlayerRef = nextVal;
        sanitizeYtPlayerObj(ytPlayerRef);
      },
    });
  } catch (_) {}

  const origJsonParse = JSON.parse;
  JSON.parse = wrapNativeFn(
    origJsonParse,
    function (target, thisArg, callArgs) {
      const parsed = Reflect.apply(target, thisArg, callArgs);
      const text = callArgs[0];
      if (
        typeof text === 'string' &&
        text.length > 24 &&
        (text.includes('"adPlacements"') ||
          text.includes('"playerAds"') ||
          text.includes('"adSlots"') ||
          text.includes('"adBreakHeartbeatParams"') ||
          text.includes('"adClientParams"') ||
          text.includes('"adSlotRenderer"'))
      ) {
        try {
          pruneYouTubePayload(parsed);
        } catch (_) {}
      }
      return parsed;
    }
  );

  // Local 200 OK shim for ad/telemetry probes (never touches /api/stats/atr).
  const matchYouTubeLocalShim = (rawUrl) => {
    if (typeof rawUrl !== 'string' || !rawUrl) return null;
    const lower = rawUrl.toLowerCase();
    if (lower.includes('/api/stats/atr')) return null;
    if (
      lower.includes('/api/stats/ads') ||
      lower.includes('/youtubei/v1/player/ad_break') ||
      lower.includes('/get_midroll_info') ||
      lower.includes('doubleclick.net/pagead/id') ||
      lower.includes('/pagead/id?') ||
      lower.endsWith('/pagead/id')
    ) {
      return { body: '{}', contentType: 'application/json; charset=utf-8' };
    }
    if (
      lower.includes('/pagead/') ||
      lower.includes('/ptracking') ||
      lower.includes('/pcs/activeview') ||
      (lower.includes('/api/stats/qoe') && lower.includes('adformat='))
    ) {
      return { body: '', contentType: 'text/plain; charset=utf-8' };
    }
    return null;
  };

  if (
    typeof Navigator !== 'undefined' &&
    Navigator.prototype &&
    typeof Navigator.prototype.sendBeacon === 'function'
  ) {
    Navigator.prototype.sendBeacon = wrapNativeFn(
      Navigator.prototype.sendBeacon,
      function (target, thisArg, callArgs) {
        try {
          if (matchYouTubeLocalShim(String(callArgs[0] || ''))) {
            return true;
          }
        } catch (_) {}
        return Reflect.apply(target, thisArg, callArgs);
      }
    );
  }

  const isYtApiUrl = (u) =>
    typeof u === 'string' &&
    (u.includes('/youtubei/v1/player') ||
      u.includes('/youtubei/v1/next') ||
      u.includes('/youtubei/v1/browse') ||
      u.includes('/youtubei/v1/search') ||
      u.includes('/youtubei/v1/reel/reel_watch_sequence'));

  const ytTaggedResponses = new WeakSet();
  if (
    typeof window.fetch === 'function' &&
    typeof Response !== 'undefined' &&
    Response.prototype
  ) {
    window.fetch = wrapNativeFn(
      window.fetch,
      function (target, thisArg, callArgs) {
        let reqUrl = '';
        try {
          const input = callArgs[0];
          reqUrl = typeof input === 'string' ? input : String(input?.url || '');
        } catch (_) {}
        const localShim = matchYouTubeLocalShim(reqUrl);
        if (localShim) {
          return Promise.resolve(
            new Response(localShim.body, {
              status: 200,
              statusText: 'OK',
              headers: { 'Content-Type': localShim.contentType },
            })
          );
        }
        const p = Reflect.apply(target, thisArg, callArgs);
        if (isYtApiUrl(reqUrl)) {
          return p.then((resp) => {
            try {
              if (resp && typeof resp === 'object') {
                ytTaggedResponses.add(resp);
              }
            } catch (_) {}
            return resp;
          });
        }
        return p;
      }
    );

    Response.prototype.json = wrapNativeFn(
      Response.prototype.json,
      async function (target, thisArg, callArgs) {
        const data = await Reflect.apply(target, thisArg, callArgs);
        if (
          data &&
          typeof data === 'object' &&
          (ytTaggedResponses.has(thisArg) ||
            isYtApiUrl(thisArg?.url) ||
            !thisArg?.url ||
            'playabilityStatus' in data ||
            'streamingData' in data ||
            'playerAds' in data ||
            'adPlacements' in data ||
            'adBreakHeartbeatParams' in data ||
            'contents' in data ||
            'entries' in data)
        ) {
          try {
            pruneYouTubePayload(data);
          } catch (_) {}
        }
        return data;
      }
    );

    Response.prototype.text = wrapNativeFn(
      Response.prototype.text,
      async function (target, thisArg, callArgs) {
        const txt = await Reflect.apply(target, thisArg, callArgs);
        if (
          (ytTaggedResponses.has(thisArg) || isYtApiUrl(thisArg?.url)) &&
          typeof txt === 'string' &&
          txt.length > 2
        ) {
          try {
            const obj = origJsonParse(txt);
            pruneYouTubePayload(obj);
            return JSON.stringify(obj);
          } catch (_) {}
        }
        return txt;
      }
    );
  }

  if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype) {
    const shimmedXhrs = new WeakMap();
    const ytTaggedXhrs = new WeakSet();
    const xhrTextMemo = new WeakMap();
    const pruneRawJsonStringMemoized = (xhrInstance, raw) => {
      const head = raw.slice(0, 64);
      const cached = xhrTextMemo.get(xhrInstance);
      if (cached && cached.len === raw.length && cached.head === head) {
        return cached.out;
      }
      const obj = origJsonParse(raw);
      pruneYouTubePayload(obj);
      const out = JSON.stringify(obj);
      xhrTextMemo.set(xhrInstance, { len: raw.length, head, out });
      return out;
    };

    XMLHttpRequest.prototype.open = wrapNativeFn(
      XMLHttpRequest.prototype.open,
      function (target, thisArg, callArgs) {
        const urlStr = String(callArgs[1] || '');
        try {
          const localShim = matchYouTubeLocalShim(urlStr);
          if (localShim) {
            shimmedXhrs.set(thisArg, {
              url: urlStr,
              body: localShim.body,
              contentType: localShim.contentType,
            });
          } else {
            shimmedXhrs.delete(thisArg);
          }
          if (isYtApiUrl(urlStr)) {
            ytTaggedXhrs.add(thisArg);
          } else {
            ytTaggedXhrs.delete(thisArg);
          }
          xhrTextMemo.delete(thisArg);
        } catch (_) {}
        return Reflect.apply(target, thisArg, callArgs);
      }
    );

    XMLHttpRequest.prototype.send = wrapNativeFn(
      XMLHttpRequest.prototype.send,
      function (target, thisArg, callArgs) {
        const shim = shimmedXhrs.get(thisArg);
        if (shim) {
          const xhrSelf = thisArg;
          Promise.resolve().then(() => {
            try {
              Object.defineProperty(xhrSelf, 'readyState', {
                value: 4,
                configurable: true,
              });
              Object.defineProperty(xhrSelf, 'status', {
                value: 200,
                configurable: true,
              });
              Object.defineProperty(xhrSelf, 'statusText', {
                value: 'OK',
                configurable: true,
              });
              Object.defineProperty(xhrSelf, 'responseURL', {
                value: shim.url,
                configurable: true,
              });
              Object.defineProperty(xhrSelf, 'responseText', {
                value: shim.body,
                configurable: true,
              });
              Object.defineProperty(xhrSelf, 'response', {
                value:
                  xhrSelf.responseType === 'json'
                    ? origJsonParse(shim.body || '{}')
                    : shim.body,
                configurable: true,
              });
              xhrSelf.dispatchEvent(new Event('readystatechange'));
              xhrSelf.dispatchEvent(new ProgressEvent('load'));
              xhrSelf.dispatchEvent(new ProgressEvent('loadend'));
            } catch (_) {}
          });
          return undefined;
        }
        return Reflect.apply(target, thisArg, callArgs);
      }
    );

    const respTextDesc = Object.getOwnPropertyDescriptor(
      XMLHttpRequest.prototype,
      'responseText'
    );
    const respDesc = Object.getOwnPropertyDescriptor(
      XMLHttpRequest.prototype,
      'response'
    );
    if (respTextDesc && respTextDesc.get) {
      Object.defineProperty(XMLHttpRequest.prototype, 'responseText', {
        configurable: true,
        enumerable: true,
        get: wrapNativeFn(
          respTextDesc.get,
          function (target, thisArg, callArgs) {
            const raw = Reflect.apply(target, thisArg, callArgs);
            if (
              ytTaggedXhrs.has(thisArg) &&
              typeof raw === 'string' &&
              raw.length > 2
            ) {
              try {
                return pruneRawJsonStringMemoized(thisArg, raw);
              } catch (_) {}
            }
            return raw;
          }
        ),
      });
    }
    if (respDesc && respDesc.get) {
      Object.defineProperty(XMLHttpRequest.prototype, 'response', {
        configurable: true,
        enumerable: true,
        get: wrapNativeFn(respDesc.get, function (target, thisArg, callArgs) {
          const raw = Reflect.apply(target, thisArg, callArgs);
          if (ytTaggedXhrs.has(thisArg)) {
            if (typeof raw === 'string' && raw.length > 2) {
              try {
                return pruneRawJsonStringMemoized(thisArg, raw);
              } catch (_) {}
            } else if (raw && typeof raw === 'object') {
              try {
                pruneYouTubePayload(raw);
              } catch (_) {}
            }
          }
          return raw;
        }),
      });
    }
  }

  if (
    typeof Node === 'function' &&
    Node.prototype &&
    typeof Node.prototype.appendChild === 'function'
  ) {
    Node.prototype.appendChild = wrapNativeFn(
      Node.prototype.appendChild,
      function (target, thisArg, callArgs) {
        const res = Reflect.apply(target, thisArg, callArgs);
        const child = callArgs[0];
        if (child && child.nodeType === 1 && child.tagName === 'IFRAME') {
          try {
            const cw = child.contentWindow;
            if (cw && cw !== window) {
              if (typeof window.fetch === 'function') cw.fetch = window.fetch;
              if (cw.JSON) cw.JSON.parse = JSON.parse;
              if (patchedSetTimeoutRef) cw.setTimeout = patchedSetTimeoutRef;
              if (patchedPromiseThenRef && cw.Promise?.prototype) {
                cw.Promise.prototype.then = patchedPromiseThenRef;
              }
            }
          } catch (_) {}
        }
        return res;
      }
    );
  }

  let observedPlayerEl = null;
  let wasAdShowing = false;
  let savedMuteBeforeAd = false;

  const skipAnyStitchedAd = () => {
    const player = observedPlayerEl?.isConnected
      ? observedPlayerEl
      : document.querySelector('#movie_player, .html5-video-player');
    if (!player) return;
    const isAdShowing =
      player.classList.contains('ad-showing') ||
      player.classList.contains('ad-interrupting');
    const video = player.querySelector('video');
    if (!isAdShowing) {
      if (wasAdShowing) {
        wasAdShowing = false;
        if (video && !savedMuteBeforeAd) {
          try {
            video.muted = false;
          } catch (_) {}
        }
      }
      return;
    }
    if (!wasAdShowing) {
      wasAdShowing = true;
      savedMuteBeforeAd = Boolean(video && video.muted);
    }
    const skipBtn = player.querySelector(
      '.ytp-ad-skip-button, .ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-overlay-close-button'
    );
    if (skipBtn && typeof skipBtn.click === 'function') {
      skipBtn.click();
    }
    if (video) {
      try {
        video.muted = true;
      } catch (_) {}
      if (Number.isFinite(video.duration) &&
          video.duration > 0 &&
          video.duration < 180 &&
          video.currentTime < video.duration - 0.1) {
        try {
          video.currentTime = video.duration;
        } catch (_) {}
      }
    }
  };

  const playerClassObs = new MutationObserver(() => {
    skipAnyStitchedAd();
  });

  const bindScopedPlayerObserver = () => {
    const player = document.querySelector('#movie_player, .html5-video-player');
    if (player && player !== observedPlayerEl) {
      observedPlayerEl = player;
      playerClassObs.disconnect();
      playerClassObs.observe(player, {
        attributes: true,
        attributeFilter: ['class'],
        subtree: false,
      });
      skipAnyStitchedAd();
      return true;
    }
    return Boolean(observedPlayerEl);
  };

  const autoStartedVideoIds = new Set();
  let userPausedVideoId = '';
  const getCurrentWatchVideoId = () => {
    try {
      if (location.pathname !== '/watch') return '';
      return new URLSearchParams(location.search).get('v') || '';
    } catch (_) {
      return '';
    }
  };
  window.addEventListener(
    'keydown',
    (ev) => {
      if (ev.isTrusted && (ev.key === ' ' || ev.key === 'k' || ev.key === 'K')) {
        const vid = getCurrentWatchVideoId();
        if (vid) userPausedVideoId = vid;
      }
    },
    { capture: true, passive: true }
  );
  window.addEventListener(
    'pointerdown',
    (ev) => {
      if (!ev.isTrusted) return;
      const target = ev.target;
      if (
        target &&
        typeof target.closest === 'function' &&
        target.closest('#movie_player')
      ) {
        const v = document.querySelector('#movie_player video');
        if (v && !v.paused) {
          const vid = getCurrentWatchVideoId();
          if (vid) userPausedVideoId = vid;
        }
      }
    },
    { capture: true, passive: true }
  );

  const recoverCuedWatchPlayerIfNeeded = () => {
    if (document.visibilityState !== 'visible') return;
    const vid = getCurrentWatchVideoId();
    if (!vid || autoStartedVideoIds.has(vid) || userPausedVideoId === vid) {
      return;
    }
    const player = observedPlayerEl?.isConnected
      ? observedPlayerEl
      : document.querySelector('#movie_player');
    if (!player || typeof player.playVideo !== 'function') return;
    if (
      player.classList.contains('ad-showing') ||
      player.classList.contains('ad-interrupting')
    ) {
      return;
    }
    const pState =
      typeof player.getPlayerState === 'function'
        ? player.getPlayerState()
        : null;
    const v = player.querySelector('video');
    const isStuckCuedAtZero =
      (pState === 5 ||
        (pState === -1 && player.classList.contains('unstarted-mode'))) &&
      (!v || (v.paused && v.currentTime === 0 && v.readyState === 0));
    if (isStuckCuedAtZero) {
      autoStartedVideoIds.add(vid);
      try {
        player.playVideo();
      } catch (_) {}
    }
  };

  const dismissOrphanedYouTubeEnforcementOverlays = () => {
    try {
      if (typeof document === 'undefined' || !document.body) return;
      let dismissedEnforcementDialog = false;
      const enforcementNodes = document.querySelectorAll(
        'ytd-enforcement-message-view-model'
      );
      for (let i = 0; i < enforcementNodes.length; i += 1) {
        const enf = enforcementNodes[i];
        const dlg = enf.closest ? enf.closest('tp-yt-paper-dialog') : null;
        if (dlg) {
          try {
            if (typeof dlg.cancel === 'function') dlg.cancel();
            else if (typeof dlg.close === 'function') dlg.close();
          } catch (_) {}
          dlg.removeAttribute('opened');
          dlg.style.setProperty('display', 'none', 'important');
          dismissedEnforcementDialog = true;
        }
        try {
          enf.remove();
          dismissedEnforcementDialog = true;
        } catch (_) {}
      }

      const hasVisibleLegitDialog = () => {
        const openDialogs = document.querySelectorAll(
          'tp-yt-paper-dialog[opened]'
        );
        for (let i = 0; i < openDialogs.length; i += 1) {
          const d = openDialogs[i];
          if (
            d.querySelector &&
            d.querySelector('ytd-enforcement-message-view-model')
          ) {
            continue;
          }
          const cs = window.getComputedStyle(d);
          if (
            cs.display !== 'none' &&
            cs.visibility !== 'hidden' &&
            Number(cs.opacity) !== 0 &&
            d.offsetWidth > 4 &&
            d.offsetHeight > 4
          ) {
            return true;
          }
        }
        return false;
      };

      const backdrops = document.querySelectorAll(
        'tp-yt-iron-overlay-backdrop'
      );
      const hasLockedYtdApp = Boolean(
        document.querySelector('ytd-app[inert], ytd-app[aria-hidden="true"]')
      );
      if (backdrops.length > 0 || dismissedEnforcementDialog || hasLockedYtdApp) {
        if (!hasVisibleLegitDialog()) {
          for (let b = 0; b < backdrops.length; b += 1) {
            const bd = backdrops[b];
            const isBlocking =
              bd.hasAttribute('opened') ||
              (bd.classList && bd.classList.contains('opened')) ||
              dismissedEnforcementDialog;
            if (isBlocking) {
              bd.removeAttribute('opened');
              if (bd.classList) bd.classList.remove('opened');
              bd.style.display = 'none';
              bd.style.pointerEvents = 'none';
            }
          }
          const ytdApp = document.querySelector('ytd-app');
          if (ytdApp) {
            if (ytdApp.hasAttribute('inert')) ytdApp.removeAttribute('inert');
            if (ytdApp.getAttribute('aria-hidden') === 'true') {
              ytdApp.removeAttribute('aria-hidden');
            }
            if (ytdApp.style && ytdApp.style.pointerEvents === 'none') {
              ytdApp.style.pointerEvents = '';
            }
          }
          if (
            document.body.style &&
            document.body.style.pointerEvents === 'none'
          ) {
            document.body.style.pointerEvents = '';
          }
        }
      }

      if (dismissedEnforcementDialog) {
        const vid = getCurrentWatchVideoId();
        const player = observedPlayerEl?.isConnected
          ? observedPlayerEl
          : document.querySelector('#movie_player');
        const v = player ? player.querySelector('video') : null;
        if (
          player &&
          v &&
          v.paused &&
          vid &&
          userPausedVideoId !== vid &&
          typeof player.playVideo === 'function'
        ) {
          try {
            player.playVideo();
          } catch (_) {}
        }
      }
    } catch (_) {}
  };

  let enforcementBackdropObs = null;
  const bindEnforcementBackdropObserver = () => {
    if (
      enforcementBackdropObs ||
      !document.body ||
      typeof MutationObserver !== 'function'
    ) {
      return;
    }
    let sweepScheduled = false;
    enforcementBackdropObs = new MutationObserver(() => {
      if (sweepScheduled) return;
      sweepScheduled = true;
      Promise.resolve().then(() => {
        sweepScheduled = false;
        dismissOrphanedYouTubeEnforcementOverlays();
      });
    });
    enforcementBackdropObs.observe(document.body, {
      childList: true,
      subtree: false,
      attributes: true,
      attributeFilter: ['style', 'inert', 'aria-hidden'],
    });
    const popupHost = document.querySelector('ytd-popup-container');
    if (popupHost) {
      enforcementBackdropObs.observe(popupHost, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['opened'],
      });
    }
  };

  const scheduleWatchStartRecovery = () => {
    dismissOrphanedYouTubeEnforcementOverlays();
    setTimeout(() => {
      dismissOrphanedYouTubeEnforcementOverlays();
      recoverCuedWatchPlayerIfNeeded();
    }, 950);
    setTimeout(() => {
      dismissOrphanedYouTubeEnforcementOverlays();
      recoverCuedWatchPlayerIfNeeded();
    }, 2100);
  };

  const startPlayerObserver = () => {
    bindEnforcementBackdropObserver();
    dismissOrphanedYouTubeEnforcementOverlays();
    if (!bindScopedPlayerObserver()) {
      let mountChecks = 0;
      const mountTimer = setInterval(() => {
        mountChecks += 1;
        bindEnforcementBackdropObserver();
        dismissOrphanedYouTubeEnforcementOverlays();
        if (bindScopedPlayerObserver() || mountChecks >= 24) {
          clearInterval(mountTimer);
        }
      }, 500);
    }
    scheduleWatchStartRecovery();
    window.addEventListener(
      'yt-navigate-finish',
      () => {
        bindEnforcementBackdropObserver();
        bindScopedPlayerObserver();
        scheduleWatchStartRecovery();
      },
      { passive: true }
    );
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startPlayerObserver, {
      once: true,
    });
  } else {
    startPlayerObserver();
  }
})();
)JS";

}  // namespace omni_shell

#endif  // BRAVE_COMPONENTS_OMNI_SHELL_COMMON_YOUTUBE_ADBLOCK_SCRIPT_H_
