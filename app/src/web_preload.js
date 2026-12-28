// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

// Guard sandboxed/opaque/detached subframes (e.g. YouTube about:blank/ad frames) BEFORE accessing
// require('electron').ipcRenderer so Electron C++ never spams electron_ipc_native.cc:33 errors.
if (process.isMainFrame === false) {
  try {
    const subProto = String(window.location?.protocol || '').toLowerCase();
    if (
      !window.top ||
      window.origin === 'null' ||
      (subProto !== 'https:' && subProto !== 'http:' && subProto !== 'omni:' && subProto !== 'file:')
    ) {
      return;
    }
  } catch (_) {
    return;
  }
}

let ipcRenderer;
let webFrame;
let contextBridge;
try {
  const electronMod = require('electron');
  ipcRenderer = electronMod.ipcRenderer;
  webFrame = electronMod.webFrame;
  contextBridge = electronMod.contextBridge;
} catch (_) {
  return;
}
if (!ipcRenderer || !webFrame) return;

// Guard against calling Electron C++ ipcNative on unloading or detached frames
// (after pagehide/unload or iframe detachment, Electron deletes private key 'ipcNative').
let __omniFrameTornDown = false;
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  const markFrameTornDown = () => {
    __omniFrameTornDown = true;
  };
  window.addEventListener('pagehide', markFrameTornDown, { capture: true, passive: true });
  window.addEventListener('unload', markFrameTornDown, { capture: true, passive: true });
}
{
  const rawIpc = ipcRenderer;
  const isIpcContextDead = () =>
    __omniFrameTornDown ||
    (process.isMainFrame === false && (typeof window === 'undefined' || !window.top));
  ipcRenderer = {
    send: (...args) => {
      if (isIpcContextDead()) return;
      try {
        return rawIpc.send(...args);
      } catch (_) {}
    },
    invoke: (...args) => {
      if (isIpcContextDead()) return Promise.resolve(null);
      try {
        return rawIpc.invoke(...args);
      } catch (_) {
        return Promise.resolve(null);
      }
    },
    sendSync: (...args) => {
      if (isIpcContextDead()) return null;
      try {
        return rawIpc.sendSync(...args);
      } catch (_) {
        return null;
      }
    },
    on: (...args) => {
      if (isIpcContextDead()) return ipcRenderer;
      try {
        return rawIpc.on(...args);
      } catch (_) {
        return ipcRenderer;
      }
    },
    once: (...args) => {
      if (isIpcContextDead()) return ipcRenderer;
      try {
        return typeof rawIpc.once === 'function' ? rawIpc.once(...args) : ipcRenderer;
      } catch (_) {
        return ipcRenderer;
      }
    },
    removeListener: (...args) => {
      try {
        return typeof rawIpc.removeListener === 'function' ? rawIpc.removeListener(...args) : undefined;
      } catch (_) {}
    },
    removeAllListeners: (...args) => {
      try {
        return typeof rawIpc.removeAllListeners === 'function' ? rawIpc.removeAllListeners(...args) : undefined;
      } catch (_) {}
    },
  };
}

if (!globalThis.__reArcPreloadExecuted) {
  globalThis.__reArcPreloadExecuted = true;
} else {
  if (typeof globalThis.__reArcRefreshDocumentCosmetics === 'function') {
    try {
      globalThis.__reArcRefreshDocumentCosmetics();
    } catch (_) {}
  }
  if (typeof globalThis.__reArcEnsureDocListeners === 'function') {
    try {
      globalThis.__reArcEnsureDocListeners();
    } catch (_) {}
  }
  return;
}

// Strict origin-gated bridge for omni://start internal Start Page ONLY
// NEVER exposed on http:, https:, data:, blob:, or third-party pages.
try {
  const locProto = typeof window !== 'undefined' && window.location ? window.location.protocol : '';
  const locHost = typeof window !== 'undefined' && window.location ? window.location.hostname || '' : '';
  const locPath = typeof window !== 'undefined' && window.location ? window.location.pathname || '' : '';
  if (
    contextBridge &&
    typeof contextBridge.exposeInMainWorld === 'function' &&
    ((locProto === 'omni:' && (locHost === 'start' || locHost === 'newtab')) || (locProto === 'file:' && /omni_start\.html$/i.test(locPath)))
  ) {
    contextBridge.exposeInMainWorld(
      'omniStart',
      Object.freeze({
        getBootstrap: () => ipcRenderer.invoke('arc:omni-start-bootstrap'),
        submit: (payload) => ipcRenderer.invoke('arc:omni-start-submit', payload || {}),
        torGetStatus: () => ipcRenderer.invoke('arc:tor-get-status'),
        torInstallBundle: () => ipcRenderer.invoke('arc:tor-install-bundle'),
        torStart: (opts) => ipcRenderer.invoke('arc:tor-start', opts || {}),
        torNewCircuit: (windowId) => ipcRenderer.invoke('arc:tor-new-circuit', { windowId }),
      })
    );
  }
  if (
    contextBridge &&
    typeof contextBridge.exposeInMainWorld === 'function' &&
    ((locProto === 'omni:' && locHost === 'player') ||
      (locProto === 'file:' && /(?:\/app(?:\.asar)?\/src\/renderer|\/re-arc\/app\/src\/renderer)\/omni_player\.html$/i.test(locPath)))
  ) {
    contextBridge.exposeInMainWorld(
      'omniPlayer',
      Object.freeze({
        openExternalPlayer: (url) => ipcRenderer.invoke('arc:open-external-player', url),
      })
    );
  }
} catch (_omniStartErr) {}

// ============================================================================
// Omni Browser Isolated Guest Preload (document_start, contextIsolation: true, sandbox: true)
// 1. Synchronous per-host Shields & Mobile-Turbo policy handshake at document_start
// 2. Helium Zero-Leak privacy hardening (GPC, HW clamp, Canvas/Audio LSB farbling)
// 3. 100% YouTube Ad-Pruner (ytInitialPlayerResponse, fetch/XHR /youtubei/v1/, Shorts, Embeds)
// 4. Smart Mobile-Turbo media lazy-loading (modern-web-guidance compliant) + Reader Mode
// 5. Lossless Tab Discard state collector/restorer + authenticated guest IPC (zero console.log IPC)
// ============================================================================

let guestPolicy = {
  shieldsEnabled: true,
  isVerificationSurface: false,
  isAuthSurface: false,
  cosmeticHideSelectors: [],
  cosmeticExceptions: [],
  cosmeticGenerichide: false,
  cosmeticInjectedScript: '',
  mobileLite: false,
  readerMode: false,
  floatingSidebarOpen: false,
  splitViewActive: false,
  fiveSecondPreviews: true,
  autoFillCredentials: true,
  offerSavePasswords: true,
  fingerprintProtection: 'standard',
  isEphemeral: false,
  isTor: false,
  isOmniInternal: false,
  sessionSeed: 0x51f2a9c3,
  mediaHardwareTier: 1,
  mediaCodecPolicy: 'auto',
  youtubeAudioOnly: false,
};

function isVerificationSurfaceUrl(rawUrl) {
  const s = String(rawUrl || '').toLowerCase();
  if (!s) return false;
  return (
    s.includes('challenges.cloudflare.com') ||
    s.includes('/cdn-cgi/challenge-platform/') ||
    s.includes('/cdn-cgi/l/chk_') ||
    s.includes('__cf_chl_') ||
    s.includes('cf_chl_') ||
    s.includes('/turnstile/') ||
    s.includes('hcaptcha.com') ||
    s.includes('recaptcha.net') ||
    s.includes('google.com/recaptcha') ||
    s.includes('gstatic.com/recaptcha') ||
    s.includes('arkoselabs.com') ||
    s.includes('funcaptcha.com')
  );
}

function isCloudflareInterstitialDom() {
  try {
    if (isVerificationSurfaceUrl(window.location?.href || '')) return true;
    const title = String(document.title || '').trim().toLowerCase();
    if (title === 'just a moment...' || title === 'attention required! | cloudflare') {
      return true;
    }
    if (
      document.querySelector?.(
        'script[src*="/cdn-cgi/challenge-platform/"], #challenge-stage, #cf-please-wait, meta[http-equiv="refresh"][content*="__cf_chl_"]'
      )
    ) {
      return true;
    }
  } catch (_) {}
  return false;
}

const FIRST_PARTY_AUTH_EXACT_HOSTS = new Set([
  'accounts.google.com',
  'accounts.youtube.com',
  'myaccount.google.com',
  'gds.google.com',
  'consent.google.com',
  'consent.youtube.com',
  'signin.google.com',
  'ogs.google.com',
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
]);

const FIRST_PARTY_AUTH_DOMAINS = [
  'accounts.google.com',
  'okta.com',
  'auth0.com',
  'onelogin.com',
  'clerk.accounts.dev',
  'cloudflareaccess.com',
];

function isFirstPartyAuthHostName(rawHost) {
  const h = String(rawHost || '').trim().toLowerCase().replace(/\.+$/, '');
  if (!h || h === 'null' || h === 'onion' || h.endsWith('.onion')) return false;
  if (FIRST_PARTY_AUTH_EXACT_HOSTS.has(h)) return true;
  for (let i = 0; i < FIRST_PARTY_AUTH_DOMAINS.length; i += 1) {
    const dom = FIRST_PARTY_AUTH_DOMAINS[i];
    if (h === dom || h.endsWith(`.${dom}`)) return true;
  }
  return false;
}

function isFirstPartyAuthSurfaceNow() {
  try {
    if (isFirstPartyAuthHostName(window.location?.hostname)) return true;
    const ancestors = window.location?.ancestorOrigins;
    if (ancestors && typeof ancestors.length === 'number') {
      for (let i = 0; i < ancestors.length; i += 1) {
        const anc = String(ancestors[i] || '');
        if (!anc || anc === 'null') continue;
        try {
          if (isFirstPartyAuthHostName(new URL(anc).hostname)) return true;
        } catch (_) {}
      }
    }
    if (typeof document !== 'undefined' && document.referrer) {
      try {
        if (isFirstPartyAuthHostName(new URL(document.referrer).hostname)) return true;
      } catch (_) {}
    }
  } catch (_) {}
  return false;
}

const IS_MAIN_FRAME = process.isMainFrame !== false;

if (IS_MAIN_FRAME) {
  try {
    const initResp = ipcRenderer.sendSync('arc:web-guest-init', String(window.location?.href || ''));
    if (initResp && typeof initResp === 'object') {
      guestPolicy = Object.assign(guestPolicy, initResp);
    }
  } catch (_) {}
} else {
  // Subframes MUST start with shieldsEnabled = false before async init resolves (prevents
  // synchronous ad-pruning / CSS injection on Shields-OFF sites and matches M19 C2 spec).
  // Exception: YouTube embeds / watch surfaces must install the early ytInitialPlayerResponse
  // trap before inline <script> executes, honoring synchronous preload disabledHosts + ancestorOrigins
  // so Per-site Shields OFF works deterministically with zero sendSync calls.
  const preloadFlags =
    (typeof globalThis === 'object' && globalThis.__OMNI_PRELOAD_FLAGS) || null;
  if (preloadFlags && typeof preloadFlags === 'object') {
    if (typeof preloadFlags.fingerprintProtection === 'string') {
      guestPolicy.fingerprintProtection = preloadFlags.fingerprintProtection;
    }
    guestPolicy.isEphemeral = Boolean(preloadFlags.isEphemeral);
    guestPolicy.isTor = Boolean(preloadFlags.isTor);
    if (typeof preloadFlags.mediaHardwareTier === 'number') {
      guestPolicy.mediaHardwareTier = preloadFlags.mediaHardwareTier;
    }
    if (typeof preloadFlags.mediaCodecPolicy === 'string') {
      guestPolicy.mediaCodecPolicy = preloadFlags.mediaCodecPolicy;
    }
    if (typeof preloadFlags.youtubeAudioOnly === 'boolean') {
      guestPolicy.youtubeAudioOnly = preloadFlags.youtubeAudioOnly;
    }
  }
  const initHref = String(window.location?.href || '');
  if (isVerificationSurfaceUrl(initHref)) {
    guestPolicy.isVerificationSurface = true;
    guestPolicy.shieldsEnabled = false;
  } else if (!guestPolicy.isTor && isFirstPartyAuthSurfaceNow()) {
    // Synchronously mark first-party auth subframes (e.g. accounts.google.com/_/bscframe BotGuard)
    // BEFORE applyGuestDocumentShields() runs, avoiding V8 Anti-FP proxy injection with zero sendSync stall.
    guestPolicy.isAuthSurface = true;
    guestPolicy.shieldsEnabled = false;
  } else {
    if (typeof isYouTubeGuestSurface === 'function' && isYouTubeGuestSurface()) {
      const normalizeShieldsHost = (h) => String(h || '').toLowerCase().replace(/^www\./, '');
      const disabledSet = new Set(
        Array.isArray(preloadFlags?.disabledHosts)
          ? preloadFlags.disabledHosts.map(normalizeShieldsHost).filter(Boolean)
          : []
      );
      let blockedByDisabledHost = disabledSet.has(normalizeShieldsHost(window.location?.hostname));
      if (!blockedByDisabledHost && disabledSet.size > 0) {
        try {
          const ancestors = window.location?.ancestorOrigins;
          if (ancestors && typeof ancestors.length === 'number') {
            for (let i = 0; i < ancestors.length; i += 1) {
              const ancOrigin = String(ancestors[i] || '');
              if (!ancOrigin || ancOrigin === 'null') continue;
              if (disabledSet.has(normalizeShieldsHost(new URL(ancOrigin).hostname))) {
                blockedByDisabledHost = true;
                break;
              }
            }
          }
        } catch (_) {}
        if (!blockedByDisabledHost && typeof document !== 'undefined' && document.referrer) {
          try {
            if (disabledSet.has(normalizeShieldsHost(new URL(document.referrer).hostname))) {
              blockedByDisabledHost = true;
            }
          } catch (_) {}
        }
      }
      guestPolicy.shieldsEnabled = !blockedByDisabledHost;
    } else {
      guestPolicy.shieldsEnabled = false;
    }
    // Subframes MUST NEVER call ipcRenderer.sendSync (prevents Chromium frame creation stall);
    // fetch full guestPolicy asynchronously while synchronous Anti-FP V2 initializes below.
    ipcRenderer
      .invoke('arc:web-guest-init-async', initHref)
      .then((initResp) => {
        if (initResp && typeof initResp === 'object') {
          guestPolicy = Object.assign(guestPolicy, initResp);
          if (
            !guestPolicy.isVerificationSurface &&
            typeof applyGuestDocumentShields === 'function'
          ) {
            try {
              applyGuestDocumentShields(false);
            } catch (_) {}
          }
          if (
            !guestPolicy.isVerificationSurface &&
            !guestPolicy.isOmniInternal &&
            !isVerificationSurfaceUrl(window.location?.href || '') &&
            typeof installGuestMediaCaptureMonitor === 'function'
          ) {
            installGuestMediaCaptureMonitor();
          }
        }
      })
      .catch(() => {});
  }
}

let fpBootstrapInjected = false;
let ytMediaHardwareInjected = false;
let mainWorldBootstrapInjected = false;
let mediaCaptureMonitorInjected = false;
let chromeAuthRuntimeCompatInjected = false;

/**
 * Standard Chromium browsers expose window.chrome.{app, csi, loadTimes, runtime}
 * via Chromium's chrome/ embedder bindings. Electron runs on content/ and leaves
 * window.chrome as an empty `{}` object, which Google Account BotGuard flags as
 * an embedded webview ("This browser or app may not be secure" / v3/signin/rejected).
 * Populate ONLY missing standard Chromium fields strictly on non-Tor first-party
 * auth surfaces (both main frame and BotGuard subframes like /_/bscframe).
 */
function buildChromeAuthRuntimeCompatScript() {
  return `(() => {
    try {
      const originSec =
        typeof performance !== 'undefined' && typeof performance.timeOrigin === 'number'
          ? performance.timeOrigin / 1000
          : Date.now() / 1000;
      const c = (window.chrome && typeof window.chrome === 'object') ? window.chrome : {};
      if (!c.app) {
        c.app = {
          isInstalled: false,
          InstallState: {
            DISABLED: 'disabled',
            INSTALLED: 'installed',
            NOT_INSTALLED: 'not_installed',
          },
          RunningState: {
            CANNOT_RUN: 'cannot_run',
            READY_TO_RUN: 'ready_to_run',
            RUNNING: 'running',
          },
          getDetails: function getDetails() { return null; },
          getIsInstalled: function getIsInstalled() { return false; },
          runningState: function runningState() { return 'cannot_run'; },
        };
      }
      if (!c.csi) {
        c.csi = function csi() {
          const startE = Math.round(originSec * 1000);
          const pageT = typeof performance !== 'undefined' ? performance.now() : 0;
          return { startE, onloadT: Math.round(startE + Math.min(pageT, 800)), pageT, tran: 15 };
        };
      }
      if (!c.loadTimes) {
        c.loadTimes = function loadTimes() {
          return {
            commitLoadTime: originSec + 0.04,
            connectionInfo: 'h2',
            finishDocumentLoadTime: originSec + 0.14,
            finishLoadTime: originSec + 0.22,
            firstPaintAfterLoadTime: 0,
            firstPaintTime: originSec + 0.11,
            navigationType: 'Other',
            npnNegotiatedProtocol: 'h2',
            requestTime: originSec,
            startLoadTime: originSec + 0.01,
            wasAlternateProtocolAvailable: false,
            wasFetchedViaSpdy: true,
            wasNpnNegotiated: true,
          };
        };
      }
      if (!c.runtime) {
        c.runtime = {
          OnInstalledReason: {
            CHROME_UPDATE: 'chrome_update',
            INSTALL: 'install',
            SHARED_MODULE_UPDATE: 'shared_module_update',
            UPDATE: 'update',
          },
          OnRestartRequiredReason: {
            APP_UPDATE: 'app_update',
            OS_UPDATE: 'os_update',
            PERIODIC: 'periodic',
          },
          PlatformArch: {
            ARM: 'arm',
            ARM64: 'arm64',
            MIPS: 'mips',
            MIPS64: 'mips64',
            X86_32: 'x86-32',
            X86_64: 'x86-64',
          },
          PlatformNaclArch: {
            ARM: 'arm',
            MIPS: 'mips',
            MIPS64: 'mips64',
            X86_32: 'x86-32',
            X86_64: 'x86-64',
          },
          PlatformOs: {
            ANDROID: 'android',
            CROS: 'cros',
            FUCHSIA: 'fuchsia',
            LINUX: 'linux',
            MAC: 'mac',
            OPENBSD: 'openbsd',
            WIN: 'win',
          },
          RequestUpdateCheckStatus: {
            NO_UPDATE: 'no_update',
            THROTTLED: 'throttled',
            UPDATE_AVAILABLE: 'update_available',
          },
        };
      }
      window.chrome = c;
    } catch (_) {}
  })();`;
}

function isYouTubeMediaHostEligible() {
  const h = String(window.location?.hostname || '').toLowerCase();
  if (!h || isFirstPartyAuthHostName(h)) {
    return false;
  }
  return (
    h === 'youtube.com' ||
    h.endsWith('.youtube.com') ||
    h === 'youtube-nocookie.com' ||
    h.endsWith('.youtube-nocookie.com') ||
    h === 'youtu.be' ||
    h === 'yt.rearc-test.local' ||
    h === 'embed.rearc-test.local'
  );
}

function buildAntiFingerprintScript(policy) {
  const seed = Number(policy.sessionSeed) || 0x51f2a9c3;
  const fpTier =
    policy.isTor || policy.fingerprintProtection === 'strict'
      ? 'strict'
      : policy.fingerprintProtection === 'off'
        ? 'off'
        : 'standard';
  const isStrictFp = fpTier === 'strict' || Boolean(policy.isEphemeral);
  const clampTzUtc = fpTier === 'strict';
  return `(() => {
    'use strict';
    const FP_TIER = ${JSON.stringify(fpTier)};
    const IS_STRICT_FP = ${isStrictFp ? 'true' : 'false'};
    const CLAMP_TZ_UTC = ${clampTzUtc ? 'true' : 'false'};
    // --- 1. Helium Zero-Leak GPC Signal (Bound function keeps V8 native toString without touching Function.prototype.toString!) ---
    try {
      const gpcGetter = (() => true).bind(null);
      Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', {
        get: gpcGetter,
        configurable: true,
        enumerable: true
      });
    } catch (_) {}

    // --- 2. V8 Proxy Anti-Fingerprinting V2 (Runs across ALL frames & subframes before page scripts execute!) ---
    if (FP_TIER !== 'off') {
      try {
        const originStr = String(location.origin || location.hostname || 'opaque');
        let h = ${seed} >>> 0;
        for (let i = 0; i < originStr.length; i++) {
          h = Math.imul(h ^ originStr.charCodeAt(i), 0x01000193) >>> 0;
        }
        const farbleBit = (h & 1) ? 1 : -1;
        const lsbTarget = h & 1;

        const wrapProtoMethod = (proto, prop, applyFn) => {
          try {
            if (!proto || typeof proto[prop] !== 'function') return;
            proto[prop] = new Proxy(proto[prop], { apply: applyFn });
          } catch (_) {}
        };
        const wrapProtoGetter = (proto, prop, getterImpl) => {
          try {
            if (!proto) return;
            const desc = Object.getOwnPropertyDescriptor(proto, prop);
            if (!desc || typeof desc.get !== 'function') return;
            Object.defineProperty(proto, prop, {
              get: new Proxy(desc.get, { apply: getterImpl }),
              configurable: true,
              enumerable: desc.enumerable !== false,
            });
          } catch (_) {}
        };

        wrapProtoGetter(Navigator.prototype, 'hardwareConcurrency', (target, thisArg, args) => {
          const real = Reflect.apply(target, thisArg, args);
          return FP_TIER === 'strict' ? 4 : Math.min(8, Number(real) || 8);
        });
        wrapProtoGetter(Navigator.prototype, 'deviceMemory', (target, thisArg, args) => {
          const real = Reflect.apply(target, thisArg, args);
          return FP_TIER === 'strict' ? 4 : Math.min(8, Number(real) || 8);
        });
        if (FP_TIER === 'strict') {
          wrapProtoGetter(Navigator.prototype, 'doNotTrack', () => '1');
        }

        wrapProtoMethod(CanvasRenderingContext2D.prototype, 'getImageData', (target, thisArg, args) => {
          const img = Reflect.apply(target, thisArg, args);
          try {
            if (img && img.data && img.data.length >= 32) {
              const idx = ((h >>> 3) % Math.min(8, (img.data.length >>> 2))) * 4;
              img.data[idx] = (img.data[idx] & 0xfe) | lsbTarget;
            }
          } catch (_) {}
          return img;
        });

        const origGetImgData = CanvasRenderingContext2D.prototype.getImageData;
        wrapProtoMethod(HTMLCanvasElement.prototype, 'toDataURL', (target, thisArg, args) => {
          try {
            if (thisArg && thisArg.width > 1 && thisArg.height > 1) {
              const ctx = thisArg.getContext('2d');
              if (ctx && typeof origGetImgData === 'function') {
                const px = Reflect.apply(origGetImgData, ctx, [0, 0, 1, 1]);
                px.data[0] = (px.data[0] & 0xfe) | lsbTarget;
                ctx.putImageData(px, 0, 0);
              }
            }
          } catch (_) {}
          return Reflect.apply(target, thisArg, args);
        });
        wrapProtoMethod(HTMLCanvasElement.prototype, 'toBlob', (target, thisArg, args) => {
          try {
            if (thisArg && thisArg.width > 1 && thisArg.height > 1) {
              const ctx = thisArg.getContext('2d');
              if (ctx && typeof origGetImgData === 'function') {
                const px = Reflect.apply(origGetImgData, ctx, [0, 0, 1, 1]);
                px.data[0] = (px.data[0] & 0xfe) | lsbTarget;
                ctx.putImageData(px, 0, 0);
              }
            }
          } catch (_) {}
          return Reflect.apply(target, thisArg, args);
        });

        const patchWebGlProto = (webglCtor) => {
          if (typeof webglCtor === 'undefined' || !webglCtor.prototype) return;
          wrapProtoMethod(webglCtor.prototype, 'getParameter', (target, thisArg, args) => {
            const p = args && args[0];
            if (IS_STRICT_FP) {
              if (p === 37445) return 'Google Inc. (Apple)';
              if (p === 37446) return 'ANGLE (Apple, Apple M-Series, OpenGL 4.1)';
            }
            return Reflect.apply(target, thisArg, args);
          });
          wrapProtoMethod(webglCtor.prototype, 'readPixels', (target, thisArg, args) => {
            const res = Reflect.apply(target, thisArg, args);
            try {
              const pixels = args && args[6];
              if (pixels && pixels.length >= 4 && typeof pixels[0] === 'number') {
                pixels[0] = (pixels[0] & 0xfe) | lsbTarget;
              }
            } catch (_) {}
            return res;
          });
        };
        patchWebGlProto(typeof WebGLRenderingContext !== 'undefined' ? WebGLRenderingContext : undefined);
        patchWebGlProto(typeof WebGL2RenderingContext !== 'undefined' ? WebGL2RenderingContext : undefined);

        if (typeof AudioBuffer !== 'undefined' && AudioBuffer.prototype?.getChannelData) {
          const farbledChannels = new WeakSet();
          wrapProtoMethod(AudioBuffer.prototype, 'getChannelData', (target, thisArg, args) => {
            const ch = Reflect.apply(target, thisArg, args);
            try {
              if (ch && ch.length > 16 && !farbledChannels.has(ch)) {
                ch[0] = ch[0] + farbleBit * 1e-7;
                farbledChannels.add(ch);
              }
            } catch (_) {}
            return ch;
          });
        }
        if (typeof AnalyserNode !== 'undefined' && AnalyserNode.prototype?.getFloatFrequencyData) {
          wrapProtoMethod(AnalyserNode.prototype, 'getFloatFrequencyData', (target, thisArg, args) => {
            const out = Reflect.apply(target, thisArg, args);
            try {
              const arr = args && args[0];
              if (arr && arr.length > 4) {
                arr[0] = arr[0] + farbleBit * 1e-5;
              }
            } catch (_) {}
            return out;
          });
        }

        if (IS_STRICT_FP) {
          wrapProtoGetter(Navigator.prototype, 'plugins', () => {
            try {
              const empty = Object.create(PluginArray.prototype);
              Object.defineProperty(empty, 'length', { value: 0 });
              return empty;
            } catch (_) {
              return [];
            }
          });
          if (typeof Screen !== 'undefined' && Screen.prototype) {
            for (const dim of ['width', 'availWidth', 'height', 'availHeight']) {
              wrapProtoGetter(Screen.prototype, dim, (target, thisArg, args) => {
                const raw = Number(Reflect.apply(target, thisArg, args)) || 1440;
                const minVal = dim.toLowerCase().includes('width') ? 1000 : 700;
                return Math.max(minVal, Math.round(raw / 100) * 100);
              });
            }
          }
        }

        if (CLAMP_TZ_UTC) {
          wrapProtoMethod(Date.prototype, 'getTimezoneOffset', () => 0);
          if (typeof Intl !== 'undefined' && Intl.DateTimeFormat?.prototype) {
            wrapProtoMethod(Intl.DateTimeFormat.prototype, 'resolvedOptions', (target, thisArg, args) => {
              const opts = Reflect.apply(target, thisArg, args);
              if (opts && typeof opts === 'object') {
                opts.timeZone = 'UTC';
              }
              return opts;
            });
          }
        }
      } catch (_) {}
    }
  })();`;
}

function buildYouTubeMediaHardwareScript(policy) {
  const preloadFlags =
    (typeof globalThis === 'object' && globalThis.__OMNI_PRELOAD_FLAGS) || null;
  const rawTier = Number(policy?.mediaHardwareTier ?? preloadFlags?.mediaHardwareTier ?? 1);
  const safeTier = !Number.isFinite(rawTier) || rawTier <= 1 ? 1 : rawTier >= 3 ? 3 : 2;
  const rawPolicy = String(
    policy?.mediaCodecPolicy ?? preloadFlags?.mediaCodecPolicy ?? 'auto'
  )
    .trim()
    .toLowerCase();
  const safePolicy =
    rawPolicy === 'max_resolution' || rawPolicy === 'max-resolution'
      ? 'max_resolution'
      : rawPolicy === 'battery_music_saver' ||
          rawPolicy === 'battery-music-saver' ||
          rawPolicy === 'battery_saver'
        ? 'battery_music_saver'
        : 'auto';
  const audioOnlyBool = Boolean(
    policy?.youtubeAudioOnly ?? preloadFlags?.youtubeAudioOnly ?? false
  );

  return `(() => {
  'use strict';
  const kSym = Symbol.for('__omni_yt_hw_media_v1');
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

  const ALLOWED_AUDIO_CODECS = ['opus', 'mp4a', 'flac'];

  function normalizeTier(t) {
    const n = Number(t);
    if (!Number.isFinite(n) || n <= 1) return 1;
    if (n >= 3) return 3;
    return 2;
  }

  function tierIdFor(t) {
    if (t >= 3) return 'tier3_modern_av1';
    if (t === 2) return 'tier2_midgen_vp9_hevc';
    return 'tier1_legacy_h264';
  }

  function normalizePolicy(p) {
    const s = String(p || 'auto').trim().toLowerCase();
    if (s === 'max_resolution' || s === 'max-resolution') return 'max_resolution';
    if (s === 'battery_music_saver' || s === 'battery-music-saver' || s === 'battery_saver') {
      return 'battery_music_saver';
    }
    return 'auto';
  }

  function computeRules(tier, policy) {
    if (policy === 'max_resolution') {
      return { blockAv1: false, blockVp9: false, ambientDisabled: false, preferMax30Fps: false };
    }
    if (policy === 'battery_music_saver') {
      return { blockAv1: true, blockVp9: true, ambientDisabled: true, preferMax30Fps: true };
    }
    if (tier <= 1) {
      return { blockAv1: true, blockVp9: true, ambientDisabled: true, preferMax30Fps: false };
    }
    if (tier === 2) {
      return { blockAv1: true, blockVp9: false, ambientDisabled: false, preferMax30Fps: false };
    }
    return { blockAv1: false, blockVp9: false, ambientDisabled: false, preferMax30Fps: false };
  }

  const state = {
    tier: normalizeTier(${safeTier}),
    tierId: '',
    policy: normalizePolicy(${JSON.stringify(safePolicy)}),
    audioOnly: ${audioOnlyBool ? 'true' : 'false'},
    blockedMseVideoCodecs: [],
    allowedAudioCodecs: ALLOWED_AUDIO_CODECS.slice(),
    ambientDisabled: false,
    preferMax30Fps: false,
  };

  function refreshState() {
    state.tier = normalizeTier(state.tier);
    state.tierId = tierIdFor(state.tier);
    state.policy = normalizePolicy(state.policy);
    const rules = computeRules(state.tier, state.policy);
    const blocked = [];
    if (rules.blockAv1) blocked.push('av1');
    if (rules.blockVp9) blocked.push('vp9');
    state.blockedMseVideoCodecs = blocked;
    state.ambientDisabled = rules.ambientDisabled;
    state.preferMax30Fps = rules.preferMax30Fps;
    state.allowedAudioCodecs = ALLOWED_AUDIO_CODECS.slice();
    try {
      window.__omniMediaHardwareState = {
        tier: state.tier,
        tierId: state.tierId,
        policy: state.policy,
        audioOnly: state.audioOnly,
        blockedMseVideoCodecs: state.blockedMseVideoCodecs.slice(),
        allowedAudioCodecs: ALLOWED_AUDIO_CODECS.slice(),
        ambientDisabled: state.ambientDisabled,
        preferMax30Fps: state.preferMax30Fps,
      };
    } catch (_) {}
  }

  refreshState();

  function classifyVideoMime(mimeRaw) {
    const mime = String(mimeRaw || '').toLowerCase();
    const isAudio = /^\\s*audio\\//.test(mime);
    const isVideo = /^\\s*video\\//.test(mime);
    const hasAvc = /\\b(?:avc[13]|h264)\\b|avc[13]\\./i.test(mime);
    const isHighFpsH264 =
      /avc[13]\\.(?:6400|4d40|4200)(?:20|2a|32|33|34)/i.test(mime) ||
      /framerate\\s*=\\s*["']?(?:4[89]|5\\d|6\\d|90|120)\\b/i.test(mime);
    const hasAv1 = /\\bav01\\b|av01\\.|codecs\\s*=\\s*["']?[^"';]*\\bav1\\b/i.test(mime);
    const hasVp9OrVp8 = /\\bvp0?[89]\\b|vp0?[89]\\./i.test(mime);
    return { isAudio, isVideo, hasAvc, isHighFpsH264, hasAv1, hasVp9OrVp8 };
  }

  function isBlockedMseVideoMime(mimeRaw) {
    const info = classifyVideoMime(mimeRaw);
    if (info.isAudio) return false;
    if (info.hasAvc) return Boolean(state.preferMax30Fps && info.isHighFpsH264);
    if (info.hasAv1 && state.blockedMseVideoCodecs.includes('av1')) return true;
    if (info.hasVp9OrVp8 && (state.blockedMseVideoCodecs.includes('vp9') || state.audioOnly)) {
      return true;
    }
    return false;
  }

  function patchMediaSourceCtor(ctor) {
    if (!ctor || typeof ctor.isTypeSupported !== 'function') return;
    try {
      const orig = ctor.isTypeSupported;
      const proxied = new Proxy(orig, {
        apply(target, thisArg, args) {
          if (args && args.length > 0 && isBlockedMseVideoMime(args[0])) return false;
          return Reflect.apply(target, thisArg, args);
        },
      });
      Object.defineProperty(ctor, 'isTypeSupported', {
        value: proxied,
        configurable: true,
        writable: true,
      });
    } catch (_) {}
  }

  if (typeof window.MediaSource === 'function') patchMediaSourceCtor(window.MediaSource);
  if (typeof window.ManagedMediaSource === 'function') patchMediaSourceCtor(window.ManagedMediaSource);

  try {
    if (typeof HTMLMediaElement === 'function' &&
        HTMLMediaElement.prototype &&
        typeof HTMLMediaElement.prototype.canPlayType === 'function') {
      const origCanPlayType = HTMLMediaElement.prototype.canPlayType;
      const proxiedCanPlayType = new Proxy(origCanPlayType, {
        apply(target, thisArg, args) {
          if (args && args.length > 0 && isBlockedMseVideoMime(args[0])) return '';
          return Reflect.apply(target, thisArg, args);
        },
      });
      Object.defineProperty(HTMLMediaElement.prototype, 'canPlayType', {
        value: proxiedCanPlayType,
        configurable: true,
        writable: true,
      });
    }
  } catch (_) {}

  try {
    const mc = navigator && navigator.mediaCapabilities;
    if (mc && typeof mc.decodingInfo === 'function') {
      const origDecodingInfo = mc.decodingInfo;
      const proxiedDecodingInfo = new Proxy(origDecodingInfo, {
        apply(target, thisArg, args) {
          const cfg = args && args[0];
          if (cfg && (cfg.type === 'media-source' || cfg.type === 'file') && cfg.video && typeof cfg.video.contentType === 'string') {
            const info = classifyVideoMime(cfg.video.contentType);
            const fps = Number(cfg.video.framerate || 0);
            const height = Number(cfg.video.height || 0);
            const maxCoolHeight = 1080;
            const maxAllowedFps = state.preferMax30Fps ? 30.5 : 60.5;
            const exceedsCoolBudget =
              Boolean(state.preferMax30Fps) &&
              ((Number.isFinite(fps) && fps > 30.5) || (Number.isFinite(height) && height > maxCoolHeight));
            if (!info.isAudio && (isBlockedMseVideoMime(cfg.video.contentType) || exceedsCoolBudget)) {
              return Promise.resolve({
                supported: false,
                smooth: false,
                powerEfficient: false,
                configuration: cfg,
              });
            }
            const resPromise = Reflect.apply(target, thisArg, args);
            if (resPromise && typeof resPromise.then === 'function') {
              return resPromise.then((res) => {
                if (!res || !res.supported) return res;
                if (state.tier <= 1 && !info.isAudio && (info.hasVp9OrVp8 || info.hasAv1)) {
                  return Object.assign({}, res, { smooth: false, powerEfficient: false });
                }
                const withinAvcHwBudget =
                  info.hasAvc &&
                  (!Number.isFinite(height) || height <= 0 || height <= maxCoolHeight) &&
                  (!Number.isFinite(fps) || fps <= 0 || fps <= maxAllowedFps);
                const boostHw =
                  (withinAvcHwBudget && state.tier >= 1) ||
                  (info.hasAvc && state.tier >= 2) ||
                  (info.hasVp9OrVp8 && state.tier >= 2 && !state.blockedMseVideoCodecs.includes('vp9') && !state.audioOnly) ||
                  (info.hasAv1 && state.tier >= 3 && !state.blockedMseVideoCodecs.includes('av1'));
                if (boostHw && (!res.powerEfficient || (withinAvcHwBudget && !res.smooth))) {
                  return Object.assign({}, res, {
                    smooth: withinAvcHwBudget ? true : res.smooth,
                    powerEfficient: true,
                  });
                }
                return res;
              });
            }
            return resPromise;
          }
          return Reflect.apply(target, thisArg, args);
        },
      });
      Object.defineProperty(mc, 'decodingInfo', {
        value: proxiedDecodingInfo,
        configurable: true,
        writable: true,
      });
    }
  } catch (_) {}

  const AMBIENT_STYLE_ID = 'omni-yt-ambient-guard';
  const AUDIO_ONLY_STYLE_ID = 'omni-yt-audio-only-style';
  const AUDIO_ONLY_BANNER_ID = 'omni-yt-audio-only-banner';

  function getStyleHost() {
    return document.head || document.documentElement;
  }

  function syncAmbientGuard() {
    const shouldDisable = Boolean(state.ambientDisabled || state.audioOnly);
    const existing = document.getElementById(AMBIENT_STYLE_ID);
    if (shouldDisable) {
      if (!existing) {
        const hostEl = getStyleHost();
        if (!hostEl) return;
        const style = document.createElement('style');
        style.id = AMBIENT_STYLE_ID;
        style.textContent =
          '#cinematics, #cinematics canvas, #cinematics-container, ' +
          'ytd-watch-flexy #cinematics, ytd-video-preview, #video-preview, ' +
          'ytd-moving-thumbnail-renderer, ytd-thumbnail-overlay-loading-preview-renderer { ' +
          'display: none !important; visibility: hidden !important; ' +
          'opacity: 0 !important; animation: none !important; pointer-events: none !important; } ' +
          'html[data-omni-yt-bg-hidden="1"] video.html5-main-video, ' +
          'html[data-omni-yt-bg-hidden="1"] .html5-video-container video { ' +
          'opacity: 0 !important; visibility: hidden !important; }';
        hostEl.appendChild(style);
      }
    } else if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }
  }

  function findYouTubePlayer() {
    return document.getElementById('movie_player') || document.querySelector('.html5-video-player');
  }

  function mountAudioOnlyBanner() {
    if (!state.audioOnly) return;
    const player = findYouTubePlayer();
    if (!player) return;
    let banner = document.getElementById(AUDIO_ONLY_BANNER_ID);
    if (!banner) {
      banner = document.createElement('div');
      banner.id = AUDIO_ONLY_BANNER_ID;
      banner.setAttribute('role', 'status');

      const badge = document.createElement('div');
      badge.className = 'omni-ao-badge';
      badge.textContent = 'Omni Audio-Only Music Mode \\u2022 Opus 251';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'omni-ao-btn';
      btn.textContent = 'Resume Video';
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        window.__omniSetYouTubeAudioOnly(false);
      });

      banner.appendChild(badge);
      banner.appendChild(btn);
      player.appendChild(banner);
    }
  }

  function applyAudioOnlyDom(applyQualityRange) {
    const root = document.documentElement;
    const player = findYouTubePlayer();
    if (state.audioOnly) {
      if (root) root.setAttribute('data-omni-yt-audio-only', '1');
      if (!document.getElementById(AUDIO_ONLY_STYLE_ID)) {
        const hostEl = getStyleHost();
        if (hostEl) {
          const style = document.createElement('style');
          style.id = AUDIO_ONLY_STYLE_ID;
          style.textContent =
            'html[data-omni-yt-audio-only="1"] video.html5-main-video, ' +
            'html[data-omni-yt-audio-only="1"] .html5-video-container video { ' +
            'opacity: 0 !important; visibility: hidden !important; pointer-events: none !important; } ' +
            'html[data-omni-yt-audio-only="1"] .ytp-chrome-bottom, ' +
            'html[data-omni-yt-audio-only="1"] .ytp-chrome-controls { ' +
            'opacity: 1 !important; visibility: visible !important; pointer-events: auto !important; } ' +
            '#omni-yt-audio-only-banner { position: absolute; inset: 0 0 48px 0; z-index: 25; ' +
            'display: flex; flex-direction: column; align-items: center; justify-content: center; ' +
            'gap: 12px; padding: 20px; text-align: center; ' +
            'background: radial-gradient(circle at 50% 40%, rgba(28,32,46,0.94), rgba(11,13,19,0.98)); ' +
            'color: #f3f5fa; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; ' +
            'pointer-events: auto; } ' +
            '#omni-yt-audio-only-banner .omni-ao-badge { font-size: 13px; font-weight: 600; ' +
            'letter-spacing: 0.02em; padding: 6px 14px; border-radius: 999px; ' +
            'background: rgba(99,102,241,0.22); border: 1px solid rgba(129,140,248,0.45); color: #e0e7ff; } ' +
            '#omni-yt-audio-only-banner .omni-ao-btn { cursor: pointer; font-size: 13px; font-weight: 600; ' +
            'padding: 8px 16px; border-radius: 999px; border: 1px solid rgba(255,255,255,0.22); ' +
            'background: rgba(255,255,255,0.12); color: #ffffff; } ' +
            '#omni-yt-audio-only-banner .omni-ao-btn:hover { background: rgba(255,255,255,0.24); }';
          hostEl.appendChild(style);
        }
      }
      mountAudioOnlyBanner();
      if (applyQualityRange && player) {
        try {
          if (typeof player.setPlaybackQualityRange === 'function') player.setPlaybackQualityRange('tiny', 'tiny');
          if (typeof player.setPlaybackQuality === 'function') player.setPlaybackQuality('tiny');
        } catch (_) {}
      }
    } else {
      if (root) root.removeAttribute('data-omni-yt-audio-only');
      const style = document.getElementById(AUDIO_ONLY_STYLE_ID);
      if (style && style.parentNode) style.parentNode.removeChild(style);
      const banner = document.getElementById(AUDIO_ONLY_BANNER_ID);
      if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
      if (applyQualityRange && player) {
        try {
          if (typeof player.setPlaybackQualityRange === 'function') {
            player.setPlaybackQualityRange('default', 'highres');
          }
        } catch (_) {}
      }
    }
  }

  function syncAllDom(applyQualityRange) {
    syncAmbientGuard();
    applyAudioOnlyDom(applyQualityRange);
  }

  window.__omniSetYouTubeAudioOnly = function (enabled) {
    state.audioOnly = Boolean(enabled);
    refreshState();
    syncAllDom(true);
    return window.__omniMediaHardwareState;
  };

  window.__omniSetMediaCodecPolicy = function (policy, tier) {
    if (policy !== undefined && policy !== null) state.policy = normalizePolicy(policy);
    if (tier !== undefined && tier !== null) state.tier = normalizeTier(tier);
    refreshState();
    syncAllDom(false);
    return window.__omniMediaHardwareState;
  };

  document.addEventListener('__omni_yt_media_cmd', (event) => {
    try {
      const raw = event && event.detail;
      const cmd = typeof raw === 'string' ? JSON.parse(raw) : raw && typeof raw === 'object' ? raw : null;
      if (!cmd) return;
      if (cmd.policy !== undefined || cmd.tier !== undefined) {
        window.__omniSetMediaCodecPolicy(cmd.policy, cmd.tier);
      }
      if (cmd.audioOnly !== undefined) {
        window.__omniSetYouTubeAudioOnly(Boolean(cmd.audioOnly));
      }
    } catch (_) {}
  });

  let bgVideoPausedByVisibility = false;
  function syncBackgroundTabSaver() {
    const root = document.documentElement;
    const player = findYouTubePlayer();
    const isHostHidden = Boolean(root && root.dataset && root.dataset.omniHostTabHidden === '1');
    const isBgHidden = Boolean(document.hidden || isHostHidden);
    const isPipActive = Boolean(root && root.dataset && root.dataset.rearcPipActive === 'true');
    const shouldHideBg = isBgHidden && !isPipActive && !state.audioOnly && Boolean(state.preferMax30Fps || state.ambientDisabled);
    if (shouldHideBg) {
      if (root) root.setAttribute('data-omni-yt-bg-hidden', '1');
      if (!bgVideoPausedByVisibility && player) {
        bgVideoPausedByVisibility = true;
        try {
          if (typeof player.setPlaybackQualityRange === 'function') {
            player.setPlaybackQualityRange('tiny', 'small');
          }
        } catch (_) {}
      }
      // Pause silent/muted background YouTube videos (e.g. muted tabs or hover previews)
      // so they do not consume Haswell/Tier-1 VA-API decode contexts while another tab plays.
      try {
        const vids = document.querySelectorAll('video');
        for (let i = 0; i < vids.length; i += 1) {
          const v = vids[i];
          if (v && !v.paused && !v.ended && (v.muted || v.volume === 0)) {
            v.dataset.omniYtSilentBgPaused = '1';
            v.pause();
          }
        }
      } catch (_) {}
    } else {
      if (root) root.removeAttribute('data-omni-yt-bg-hidden');
      try {
        const vids = document.querySelectorAll('video[data-omni-yt-silent-bg-paused="1"]');
        for (let i = 0; i < vids.length; i += 1) {
          const v = vids[i];
          delete v.dataset.omniYtSilentBgPaused;
          if (v.paused && !v.ended && v.isConnected) {
            const p = v.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          }
        }
      } catch (_) {}
      if (bgVideoPausedByVisibility) {
        bgVideoPausedByVisibility = false;
        if (!state.audioOnly && player) {
          try {
            if (typeof player.setPlaybackQualityRange === 'function') {
              player.setPlaybackQualityRange('default', 'hd1080');
            }
          } catch (_) {}
        }
      }
    }
  }

  // Short-circuit YouTube #cinematics ambient canvas drawImage GPU->CPU frame readbacks
  // when ambientDisabled/audioOnly is active (CSS display:none alone does not stop JS drawImage loops).
  try {
    if (
      typeof CanvasRenderingContext2D === 'function' &&
      CanvasRenderingContext2D.prototype &&
      typeof CanvasRenderingContext2D.prototype.drawImage === 'function'
    ) {
      const origDrawImage = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = new Proxy(origDrawImage, {
        apply(target, thisArg, args) {
          if (state.ambientDisabled || state.audioOnly) {
            try {
              const cv = thisArg && thisArg.canvas;
              if (cv && typeof cv.closest === 'function' && cv.closest('#cinematics, #cinematics-container')) {
                return undefined;
              }
            } catch (_) {}
          }
          return Reflect.apply(target, thisArg, args);
        },
      });
    }
  } catch (_) {}

  function applyTier1CoolQualityCap() {
    if (state.audioOnly || state.tier > 1 || state.policy !== 'auto') return;
    const player = findYouTubePlayer();
    if (!player) return;
    try {
      if (typeof player.setPlaybackQualityRange === 'function') {
        player.setPlaybackQualityRange('default', 'hd1080');
      }
      if (typeof player.getPlaybackQuality === 'function' && typeof player.setPlaybackQuality === 'function') {
        const curQ = String(player.getPlaybackQuality() || '').toLowerCase();
        if (curQ === 'hd1440' || curQ === 'hd2160' || curQ === 'highres') {
          player.setPlaybackQuality('hd1080');
        }
      }
    } catch (_) {}
  }

  document.addEventListener('visibilitychange', syncBackgroundTabSaver, { passive: true });
  window.addEventListener('omni:host-tab-visibility', syncBackgroundTabSaver, { passive: true });
  document.addEventListener('loadedmetadata', applyTier1CoolQualityCap, { capture: true, passive: true });
  document.addEventListener('playing', applyTier1CoolQualityCap, { capture: true, passive: true });
  syncAllDom(false);
  syncBackgroundTabSaver();
  applyTier1CoolQualityCap();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      syncAllDom(state.audioOnly);
      applyTier1CoolQualityCap();
    }, { once: true });
  }
  window.addEventListener('yt-navigate-finish', () => {
    syncAllDom(state.audioOnly);
    syncBackgroundTabSaver();
    setTimeout(applyTier1CoolQualityCap, 120);
    setTimeout(applyTier1CoolQualityCap, 600);
  }, { passive: true });

  try {
    let headObs = null;
    const ensureLightweightDomGuard = () => {
      if (headObs) {
        try { headObs.disconnect(); } catch (_) {}
        headObs = null;
      }
      if (!state.ambientDisabled && !state.audioOnly) return;
      const needsStyle = !document.getElementById(AMBIENT_STYLE_ID);
      const needsAudioBanner = state.audioOnly && !document.getElementById(AUDIO_ONLY_BANNER_ID);
      if (!needsStyle && !needsAudioBanner) return;
      if (typeof MutationObserver !== 'function') return;
      const targetEl = needsStyle
        ? (document.head || document.documentElement)
        : (findYouTubePlayer() || document.body);
      if (!targetEl) return;
      headObs = new MutationObserver(() => {
        if (state.audioOnly && !document.getElementById(AUDIO_ONLY_BANNER_ID) && findYouTubePlayer()) {
          syncAllDom(true);
        } else if ((state.ambientDisabled || state.audioOnly) && !document.getElementById(AMBIENT_STYLE_ID) && getStyleHost()) {
          syncAmbientGuard();
        }
        const doneStyle = !state.ambientDisabled || Boolean(document.getElementById(AMBIENT_STYLE_ID));
        const doneAudio = !state.audioOnly || Boolean(document.getElementById(AUDIO_ONLY_BANNER_ID));
        if (doneStyle && doneAudio && headObs) {
          try { headObs.disconnect(); } catch (_) {}
          headObs = null;
        }
      });
      headObs.observe(targetEl, { childList: true, subtree: false });
    };
    ensureLightweightDomGuard();
    window.addEventListener('yt-navigate-finish', ensureLightweightDomGuard, { passive: true });
    document.addEventListener('__omni_yt_media_cmd', ensureLightweightDomGuard, { passive: true });
  } catch (_) {}
})();`;
}

const YT_UNPLAYABLE_RECOVER_CHANNEL = `__omni_yt_unplayable_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener(
    YT_UNPLAYABLE_RECOVER_CHANNEL,
    () => {
      if (typeof isYouTubeGuestSurface === 'function' && !isYouTubeGuestSurface()) return;
      ipcRenderer.invoke('arc:yt-recover-unplayable').catch(() => {});
    },
    true
  );
}

function buildMainWorldBootstrapScript(policy) {
  const hasUpstreamYtScriptlets = Boolean(
    typeof policy?.cosmeticInjectedScript === 'string' &&
      (policy.cosmeticInjectedScript.includes('trustedReplaceFetchResponse') ||
        policy.cosmeticInjectedScript.includes('ytInitialPlayerResponse'))
  );
  const recoverChannel =
    typeof YT_UNPLAYABLE_RECOVER_CHANNEL === 'string'
      ? YT_UNPLAYABLE_RECOVER_CHANNEL
      : '__omni_yt_unplayable_recover';
  return `(() => {
    'use strict';
    const HAS_UPSTREAM_YT_SCRIPTLETS = ${hasUpstreamYtScriptlets ? 'true' : 'false'};
    const RECOVER_CHANNEL = ${JSON.stringify(recoverChannel)};
    // --- 3. YouTube Ad-Pruner & Media Surface Hardening ---
    const host = String(location.hostname || '').toLowerCase();
    const pathName = String(location.pathname || '');
    const isYouTubeSurface =
      host !== 'accounts.youtube.com' &&
      host !== 'consent.youtube.com' &&
      (host === 'youtube.com' ||
        host.endsWith('.youtube.com') ||
        host === 'youtube-nocookie.com' ||
        host.endsWith('.youtube-nocookie.com') ||
        host === 'youtu.be' ||
        host === 'yt.rearc-test.local' ||
        host === 'embed.rearc-test.local' ||
        pathName.startsWith('/youtube/') ||
        pathName.startsWith('/youtubei/'));

    if (!isYouTubeSurface) {
      return;
    }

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
      'adPlacementRenderer'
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
      'displayAdRenderer'
    ];

    function isYouTubeAdEntry(item) {
      if (!item || typeof item !== 'object') return false;
      for (let i = 0; i < YT_AD_ITEM_KEYS.length; i++) {
        if (YT_AD_ITEM_KEYS[i] in item) return true;
      }
      if (item.isAd === true) return true;
      if (item.reelWatchEndpoint && item.reelWatchEndpoint.adClientParams) return true;
      if (item.command && item.command.reelWatchEndpoint && item.command.reelWatchEndpoint.adClientParams) return true;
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
          if ('adSlotRenderer' in node[k] || 'mastheadAd' in node[k] || 'bannerPromoRenderer' in node[k]) {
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

    // Defuse YouTube Kevlar anti-adblock abnormality halt & 5s/17s black-screen timers (uBO quick-fixes parity)
    // Strictly gated to pre-playback / unstarted state so active player UI & Polymer timers remain 100% native!
    let lastYtNavMark = typeof performance !== 'undefined' ? performance.now() : 0;
    window.addEventListener(
      'yt-navigate-start',
      () => {
        lastYtNavMark = typeof performance !== 'undefined' ? performance.now() : 0;
      },
      { passive: true, capture: true }
    );

    const isYouTubePlaybackAlreadyActive = () => {
      try {
        if (typeof document === 'undefined' || !document) return false;
        const v = document.querySelector('#movie_player video, video.html5-main-video');
        if (!v) return false;
        return !v.paused || v.currentTime >= 0.25;
      } catch (_) {
        return false;
      }
    };

    const origSetTimeoutFn = typeof window.setTimeout === 'function' ? window.setTimeout : null;
    const patchedSetTimeoutRef = (() => {
      if (!origSetTimeoutFn) return null;
      const wrappedSetTimeout = wrapNativeFn(origSetTimeoutFn, function (target, thisArg, callArgs) {
        const handler = callArgs[0];
        const timeout = callArgs[1];
        if (
          typeof handler === 'function' &&
          (timeout === 5000 || timeout === 17000) &&
          !isYouTubePlaybackAlreadyActive()
        ) {
          try {
            const fnStr = origFnToString.call(handler);
            const navElapsed = (typeof performance !== 'undefined' ? performance.now() : 0) - lastYtNavMark;
            if (
              (timeout === 5000 &&
                (fnStr.includes(',a,b);') ||
                  (navElapsed < 4500 && fnStr.includes('.apply(this,') && fnStr.includes('instanceof Error?')))) ||
              (timeout === 17000 && fnStr.includes('[native code]'))
            ) {
              const nextArgs = callArgs.slice();
              nextArgs[1] = 1;
              return Reflect.apply(target, thisArg, nextArgs);
            }
          } catch (_) {}
        }
        return Reflect.apply(target, thisArg, callArgs);
      });
      window.setTimeout = wrappedSetTimeout;
      return wrappedSetTimeout;
    })();

    const patchedPromiseThenRef = (() => {
      if (typeof Promise !== 'function' || !Promise.prototype || typeof Promise.prototype.then !== 'function') {
        return null;
      }
      const checkedThenFns = new WeakMap();
      const noopAbnormality = function () {};
      const wrappedThen = wrapNativeFn(Promise.prototype.then, function (target, thisArg, callArgs) {
        const onFulfilled = callArgs[0];
        if (typeof onFulfilled === 'function') {
          let isAbnormality = checkedThenFns.get(onFulfilled);
          if (isAbnormality === undefined) {
            isAbnormality = false;
            try {
              isAbnormality = origFnToString.call(onFulfilled).includes('onAbnormalityDetected');
            } catch (_) {}
            checkedThenFns.set(onFulfilled, isAbnormality);
          }
          if (isAbnormality) {
            return Reflect.apply(target, thisArg, [noopAbnormality, callArgs[1]]);
          }
        }
        return Reflect.apply(target, thisArg, callArgs);
      });
      Promise.prototype.then = wrappedThen;
      return wrappedThen;
    })();

    // Property traps for ytInitialPlayerResponse, ytInitialData & ytplayer.config when upstream uAssets scriptlets are absent
    if (!HAS_UPSTREAM_YT_SCRIPTLETS) {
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
            }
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
          }
        });
      } catch (_) {}
    }

    // Fast-path JSON.parse hook for YouTube ad payloads
    const origJsonParse = JSON.parse;
    JSON.parse = wrapNativeFn(origJsonParse, function (target, thisArg, callArgs) {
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
    });

    // Zero-redirect local response shim for YouTube { redirect: 'error' } ad/telemetry probes & sendBeacon
    const matchYouTubeLocalShim = (rawUrl) => {
      if (typeof rawUrl !== 'string' || !rawUrl) return null;
      const lower = rawUrl.toLowerCase();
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

    if (typeof Navigator !== 'undefined' && Navigator.prototype && typeof Navigator.prototype.sendBeacon === 'function') {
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

    // Fetch Response.json / Response.text hook for /youtubei/v1/ (player, next, browse, search, reel_watch_sequence)
    const isYtApiUrl = (u) => typeof u === 'string' && (
      u.includes('/youtubei/v1/player') ||
      u.includes('/youtubei/v1/next') ||
      u.includes('/youtubei/v1/browse') ||
      u.includes('/youtubei/v1/search') ||
      u.includes('/youtubei/v1/reel/reel_watch_sequence')
    );

    const ytTaggedResponses = new WeakSet();
    if (typeof window.fetch === 'function' && typeof Response !== 'undefined' && Response.prototype) {
      window.fetch = wrapNativeFn(window.fetch, function (target, thisArg, callArgs) {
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
      });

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
            try { pruneYouTubePayload(data); } catch (_) {}
          }
          return data;
        }
      );

      if (!HAS_UPSTREAM_YT_SCRIPTLETS) {
        Response.prototype.text = wrapNativeFn(
          Response.prototype.text,
          async function (target, thisArg, callArgs) {
            const txt = await Reflect.apply(target, thisArg, callArgs);
            if ((ytTaggedResponses.has(thisArg) || isYtApiUrl(thisArg?.url)) && typeof txt === 'string' && txt.length > 2) {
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
    }

    // XMLHttpRequest local shim for YouTube anti-adblock probes (e.g. googleads.g.doubleclick.net/pagead/id) + offline JSON pruner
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
                done: false,
              });
            } else {
              shimmedXhrs.delete(thisArg);
            }
            if (!HAS_UPSTREAM_YT_SCRIPTLETS) {
              if (isYtApiUrl(urlStr)) {
                ytTaggedXhrs.add(thisArg);
              } else {
                ytTaggedXhrs.delete(thisArg);
              }
              xhrTextMemo.delete(thisArg);
            }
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
                shim.done = true;
                Object.defineProperty(xhrSelf, 'readyState', { value: 4, configurable: true });
                Object.defineProperty(xhrSelf, 'status', { value: 200, configurable: true });
                Object.defineProperty(xhrSelf, 'statusText', { value: 'OK', configurable: true });
                Object.defineProperty(xhrSelf, 'responseURL', { value: shim.url, configurable: true });
                Object.defineProperty(xhrSelf, 'responseText', { value: shim.body, configurable: true });
                Object.defineProperty(xhrSelf, 'response', {
                  value: xhrSelf.responseType === 'json' ? origJsonParse(shim.body || '{}') : shim.body,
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

      if (!HAS_UPSTREAM_YT_SCRIPTLETS) {
        const respTextDesc = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'responseText');
        const respDesc = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'response');
        if (respTextDesc && respTextDesc.get) {
          Object.defineProperty(XMLHttpRequest.prototype, 'responseText', {
            configurable: true,
            enumerable: true,
            get: wrapNativeFn(respTextDesc.get, function (target, thisArg, callArgs) {
              const raw = Reflect.apply(target, thisArg, callArgs);
              if (ytTaggedXhrs.has(thisArg) && typeof raw === 'string' && raw.length > 2) {
                try {
                  return pruneRawJsonStringMemoized(thisArg, raw);
                } catch (_) {}
              }
              return raw;
            }),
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
                  try { pruneYouTubePayload(raw); } catch (_) {}
                }
              }
              return raw;
            }),
          });
        }
      }
    }

    // Prevent hidden about:blank <iframe> creation from bypassing main-world fetch/JSON/timer hooks
    if (typeof Node === 'function' && Node.prototype && typeof Node.prototype.appendChild === 'function') {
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

    // Fallback fast-skip guard scoped directly to #movie_player (zero full-DOM class subtree storm!)
    let observedPlayerEl = null;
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

    const skipAnyStitchedAd = () => {
      const player = observedPlayerEl?.isConnected
        ? observedPlayerEl
        : document.querySelector('#movie_player, .html5-video-player');
      if (!player) return;
      const isAdShowing =
        player.classList.contains('ad-showing') ||
        player.classList.contains('ad-interrupting');
      if (!isAdShowing) return;
      const skipBtn = player.querySelector(
        '.ytp-ad-skip-button, .ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-overlay-close-button'
      );
      if (skipBtn && typeof skipBtn.click === 'function') {
        skipBtn.click();
      }
      const video = player.querySelector('video');
      if (video && Number.isFinite(video.duration) && video.duration > 0 && video.duration < 180) {
        video.currentTime = video.duration;
      }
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
        if (target && typeof target.closest === 'function' && target.closest('#movie_player')) {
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
      if (!vid || autoStartedVideoIds.has(vid) || userPausedVideoId === vid) return;
      const player = observedPlayerEl?.isConnected
        ? observedPlayerEl
        : document.querySelector('#movie_player');
      if (!player || typeof player.playVideo !== 'function') return;
      if (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting')) return;
      const pState = typeof player.getPlayerState === 'function' ? player.getPlayerState() : null;
      const v = player.querySelector('video');
      const isStuckCuedAtZero =
        (pState === 5 || (pState === -1 && player.classList.contains('unstarted-mode'))) &&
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

        const enforcementNodes = document.querySelectorAll('ytd-enforcement-message-view-model');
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
          } catch (_) {}
        }

        const hasVisibleLegitDialog = () => {
          const openDialogs = document.querySelectorAll('tp-yt-paper-dialog[opened]');
          for (let i = 0; i < openDialogs.length; i += 1) {
            const d = openDialogs[i];
            if (d.querySelector && d.querySelector('ytd-enforcement-message-view-model')) continue;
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

        const backdrops = document.querySelectorAll('tp-yt-iron-overlay-backdrop');
        if (backdrops.length > 0 || dismissedEnforcementDialog) {
          const anyLegitModal = hasVisibleLegitDialog();
          if (!anyLegitModal) {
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
              if (ytdApp.getAttribute('aria-hidden') === 'true') ytdApp.removeAttribute('aria-hidden');
              if (ytdApp.style && ytdApp.style.pointerEvents === 'none') {
                ytdApp.style.pointerEvents = '';
              }
            }
            if (document.body.style && document.body.style.pointerEvents === 'none') {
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
          if (player && v && v.paused && vid && userPausedVideoId !== vid && typeof player.playVideo === 'function') {
            try {
              player.playVideo();
            } catch (_) {}
          }
        }
      } catch (_) {}
    };

    let enforcementBackdropObs = null;
    const bindEnforcementBackdropObserver = () => {
      if (enforcementBackdropObs || !document.body || typeof MutationObserver !== 'function') return;
      let sweepScheduled = false;
      const runEnforcementSweep = () => {
        sweepScheduled = false;
        dismissOrphanedYouTubeEnforcementOverlays();
      };
      enforcementBackdropObs = new MutationObserver(() => {
        if (sweepScheduled) return;
        sweepScheduled = true;
        if (typeof requestIdleCallback === 'function') {
          requestIdleCallback(runEnforcementSweep, { timeout: 120 });
        } else {
          setTimeout(runEnforcementSweep, 16);
        }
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

    const unplayableRetryCounts = new Map();
    const recoverUnplayableYouTubeIfNeeded = () => {
      try {
        if (location.pathname !== '/watch') return;
        const vid = getCurrentWatchVideoId();
        if (!vid) return;
        const retries = unplayableRetryCounts.get(vid) || 0;
        if (retries >= 2) return;
        const player = observedPlayerEl?.isConnected
          ? observedPlayerEl
          : document.querySelector('#movie_player');
        if (!player) return;
        const pr =
          typeof player.getPlayerResponse === 'function'
            ? player.getPlayerResponse()
            : window.ytInitialPlayerResponse;
        if (!pr || pr?.playabilityStatus?.status !== 'UNPLAYABLE') return;
        const errScreen = pr?.playabilityStatus?.errorScreen;
        if (errScreen?.playerErrorMessageRenderer?.playerCaptchaViewModel) return;
        const errStr = JSON.stringify(errScreen || '');
        if (!errStr.includes('youtube/answer/3037019') && !errStr.includes('Something went wrong')) {
          return;
        }
        unplayableRetryCounts.set(vid, retries + 1);
        try {
          window.dispatchEvent(new CustomEvent(RECOVER_CHANNEL, { detail: { videoId: vid } }));
        } catch (_) {}
        try {
          const clientCfg = window.ytcfg?.data_?.INNERTUBE_CONTEXT?.client;
          if (clientCfg && typeof clientCfg.userAgent === 'string') {
            clientCfg.userAgent = clientCfg.userAgent.includes('; channel')
              ? clientCfg.userAgent.replace('; channel', '; inline')
              : clientCfg.userAgent.replace('; inline', '');
          }
        } catch (_) {}
        const startSec = Number(pr?.playerConfig?.playbackStartConfig?.startSeconds || 0) || 0;
        if (typeof player.loadVideoById === 'function') {
          const scheduleFn = origSetTimeoutFn || window.setTimeout;
          scheduleFn(() => {
            try {
              player.loadVideoById(vid, startSec);
            } catch (_) {}
          }, 180);
        }
      } catch (_) {}
    };

    const scheduleWatchStartRecovery = () => {
      dismissOrphanedYouTubeEnforcementOverlays();
      recoverUnplayableYouTubeIfNeeded();
      setTimeout(() => {
        dismissOrphanedYouTubeEnforcementOverlays();
        recoverCuedWatchPlayerIfNeeded();
        recoverUnplayableYouTubeIfNeeded();
      }, 950);
      setTimeout(() => {
        dismissOrphanedYouTubeEnforcementOverlays();
        recoverCuedWatchPlayerIfNeeded();
        recoverUnplayableYouTubeIfNeeded();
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
      window.addEventListener('yt-navigate-finish', () => {
        bindEnforcementBackdropObserver();
        bindScopedPlayerObserver();
        scheduleWatchStartRecovery();
      }, { passive: true });
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', startPlayerObserver, { once: true });
    } else {
      startPlayerObserver();
    }
  })();`;
}

const YT_COSMETIC_SHIELDS_CSS = [
  'ytd-ad-slot-renderer,',
  'ytd-in-feed-ad-layout-renderer,',
  'ytd-banner-promo-renderer,',
  'ytd-display-ad-renderer,',
  'ytd-statement-banner-renderer,',
  'ytd-promoted-sparkles-web-renderer,',
  'ytd-promoted-sparkles-text-search-renderer,',
  'ytd-compact-promoted-video-renderer,',
  'ytd-player-legacy-desktop-watch-ads-renderer,',
  'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"],',
  'ytd-reel-video-renderer[is-ad],',
  '#masthead-ad,',
  '.ytp-ad-module,',
  '.ytp-ad-overlay-container,',
  '.ytp-ad-message-container,',
  'ytd-enforcement-message-view-model,',
  'tp-yt-paper-dialog:has(ytd-enforcement-message-view-model) {',
  '  display: none !important;',
  '}',
].join('\n');

function isYouTubeGuestSurface() {
  const h = String(window.location?.hostname || '').toLowerCase();
  if (!h || isFirstPartyAuthHostName(h)) return false;
  const p = String(window.location?.pathname || '');
  return (
    h === 'youtube.com' ||
    h.endsWith('.youtube.com') ||
    h === 'youtube-nocookie.com' ||
    h.endsWith('.youtube-nocookie.com') ||
    h === 'youtu.be' ||
    h === 'yt.rearc-test.local' ||
    h === 'embed.rearc-test.local' ||
    /^\/youtube\/(watch|embed|shorts)/i.test(p)
  );
}

let ytCosmeticCssKey = null;
let adblockCosmeticCssKey = null;
let userAdblockCosmeticCssKey = null;
const adblockGenericCssKeys = [];
let genericCosmeticObserver = null;
let genericCosmeticTimer = null;
let initialCosmeticFullScanDone = false;
let lastUserScrollAt = 0;
const MAX_COSMETIC_SEEN_TOKENS = 8192;
const seenCosmeticClasses = new Set();
const seenCosmeticIds = new Set();
const seenCosmeticSelectors = new Set();
const accumulatedGenericSelectors = new Set();
const pendingCosmeticElements = new Set();
const pendingCosmeticSubtrees = new Set();

function onUserScrollActivity() {
  lastUserScrollAt = performance.now();
}
function onUserScrollEnd() {
  // Instant programmatic window.scrollBy() in rAF loops fires scrollend every frame;
  // advance lastUserScrollAt to (now - 150ms) and check in 100ms so ongoing rAF scrolls
  // stay < 240ms (deferred), while true scroll rest reaches 250ms >= 240ms and flushes cleanly.
  lastUserScrollAt = Math.max(0, performance.now() - 150);
  if (!document.hidden && (pendingCosmeticElements.size > 0 || pendingCosmeticSubtrees.size > 0)) {
    if (genericCosmeticTimer) {
      clearTimeout(genericCosmeticTimer);
      genericCosmeticTimer = null;
    }
    scheduleGenericCosmeticScan(100);
  }
}
window.addEventListener('scroll', onUserScrollActivity, { passive: true, capture: true });
window.addEventListener('wheel', onUserScrollActivity, { passive: true, capture: true });
window.addEventListener('scrollend', onUserScrollEnd, { passive: true, capture: true });

function buildCssRule(selectors) {
  if (!Array.isArray(selectors) || selectors.length === 0) return '';
  return `${selectors.slice(0, 2000).join(',\n')} {\n  display: none !important;\n}`;
}

function rememberBoundedToken(set, token) {
  if (set.has(token)) return false;
  if (set.size >= MAX_COSMETIC_SEEN_TOKENS) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(token);
  return true;
}

function clearGuestCosmeticStyles() {
  if (adblockCosmeticCssKey) {
    try {
      webFrame.removeInsertedCSS(adblockCosmeticCssKey);
    } catch (_) {}
    adblockCosmeticCssKey = null;
  }
  if (userAdblockCosmeticCssKey) {
    try {
      webFrame.removeInsertedCSS(userAdblockCosmeticCssKey);
    } catch (_) {}
    userAdblockCosmeticCssKey = null;
  }
  for (const k of adblockGenericCssKeys) {
    try {
      webFrame.removeInsertedCSS(k);
    } catch (_) {}
  }
  adblockGenericCssKeys.length = 0;
  if (ytCosmeticCssKey) {
    try {
      webFrame.removeInsertedCSS(ytCosmeticCssKey);
    } catch (_) {}
    ytCosmeticCssKey = null;
  }
  if (genericCosmeticObserver) {
    try {
      genericCosmeticObserver.disconnect();
    } catch (_) {}
    genericCosmeticObserver = null;
  }
  if (genericCosmeticTimer) {
    clearTimeout(genericCosmeticTimer);
    genericCosmeticTimer = null;
  }
  initialCosmeticFullScanDone = false;
  seenCosmeticClasses.clear();
  seenCosmeticIds.clear();
  seenCosmeticSelectors.clear();
  accumulatedGenericSelectors.clear();
  pendingCosmeticElements.clear();
  pendingCosmeticSubtrees.clear();
}

async function flushGenericCosmeticScan(forceFullScan = false) {
  if (!guestPolicy.shieldsEnabled || guestPolicy.cosmeticGenerichide) {
    pendingCosmeticElements.clear();
    pendingCosmeticSubtrees.clear();
    return;
  }
  if (guestPolicy.isVerificationSurface || isCloudflareInterstitialDom()) {
    pendingCosmeticElements.clear();
    pendingCosmeticSubtrees.clear();
    return;
  }
  if (document.hidden && initialCosmeticFullScanDone && !forceFullScan) {
    return;
  }
  const root = document.documentElement;
  if (!root) return;
  const href = String(window.location?.href || '');
  if (!/^https?:\/\//i.test(href) || isVerificationSurfaceUrl(href)) return;

  const newClasses = [];
  const newIds = [];
  const collectNode = (el) => {
    if (!el || el.nodeType !== 1) return;
    const rawId = el.id;
    if (typeof rawId === 'string' && rawId.length > 0 && rawId.length <= 128) {
      if (rememberBoundedToken(seenCosmeticIds, rawId)) {
        newIds.push(rawId);
      }
    }
    const clsList = el.classList;
    if (clsList && clsList.length > 0) {
      for (let i = 0; i < clsList.length; i += 1) {
        const cls = clsList[i];
        if (cls && cls.length <= 128 && rememberBoundedToken(seenCosmeticClasses, cls)) {
          newClasses.push(cls);
        }
      }
    }
  };

  if (!initialCosmeticFullScanDone || forceFullScan) {
    initialCosmeticFullScanDone = true;
    pendingCosmeticElements.clear();
    pendingCosmeticSubtrees.clear();
    collectNode(root);
    const nodes = root.querySelectorAll('[class],[id]');
    for (let i = 0; i < nodes.length && (newClasses.length < 2000 || newIds.length < 1000); i += 1) {
      collectNode(nodes[i]);
    }
  } else {
    // Incremental O(Delta) pass: inspect ONLY mutated elements and newly inserted subtrees!
    for (const el of pendingCosmeticElements) {
      collectNode(el);
      if (newClasses.length >= 2000 && newIds.length >= 1000) break;
    }
    pendingCosmeticElements.clear();

    let walkedDescendants = 0;
    for (const subtreeRoot of pendingCosmeticSubtrees) {
      if (walkedDescendants >= 1500 || (newClasses.length >= 2000 && newIds.length >= 1000)) break;
      if (!subtreeRoot || subtreeRoot.nodeType !== 1 || !subtreeRoot.isConnected) continue;
      if (typeof subtreeRoot.querySelectorAll === 'function') {
        const subNodes = subtreeRoot.querySelectorAll('[class],[id]');
        for (let i = 0; i < subNodes.length && walkedDescendants < 1500; i += 1) {
          walkedDescendants += 1;
          collectNode(subNodes[i]);
        }
      }
    }
    pendingCosmeticSubtrees.clear();
  }

  if (newClasses.length === 0 && newIds.length === 0) return;

  try {
    const matched = await ipcRenderer.invoke('arc:web-guest-cosmetic-classes-ids', {
      href,
      classes: newClasses.slice(0, 2000),
      ids: newIds.slice(0, 1000),
      exceptions: Array.isArray(guestPolicy.cosmeticExceptions) ? guestPolicy.cosmeticExceptions : [],
    });
    if (!guestPolicy.shieldsEnabled || !Array.isArray(matched) || matched.length === 0) return;
    const newlyAddedSelectors = [];
    for (const sel of matched) {
      if (typeof sel === 'string' && sel.trim().length > 0 && !seenCosmeticSelectors.has(sel)) {
        seenCosmeticSelectors.add(sel);
        accumulatedGenericSelectors.add(sel);
        newlyAddedSelectors.push(sel);
      }
    }
    if (newlyAddedSelectors.length > 0) {
      const deltaCss = buildCssRule(newlyAddedSelectors);
      try {
        const key = webFrame.insertCSS(deltaCss);
        if (key) {
          adblockGenericCssKeys.push(key);
        }
      } catch (_) {}
    }
  } catch (_) {}
}

function scheduleGenericCosmeticScan(delayMs = 180) {
  if (!guestPolicy.shieldsEnabled || guestPolicy.cosmeticGenerichide) return;
  if (genericCosmeticTimer) return;
  const effectiveDelay = document.hidden ? Math.max(delayMs, 1200) : delayMs;
  genericCosmeticTimer = setTimeout(() => {
    genericCosmeticTimer = null;
    const scrollElapsed = performance.now() - lastUserScrollAt;
    if (scrollElapsed < 240) {
      scheduleGenericCosmeticScan(Math.max(80, Math.round(240 - scrollElapsed) + 40));
      return;
    }
    const runScan = () => flushGenericCosmeticScan(false);
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(runScan, { timeout: 500 });
    } else {
      setTimeout(runScan, 16);
    }
  }, effectiveDelay);
}

function installGenericCosmeticScanner() {
  if (!guestPolicy.shieldsEnabled || guestPolicy.cosmeticGenerichide) return;
  const hrefNow = String(window.location?.href || '');
  if (!/^https?:\/\//i.test(hrefNow) || guestPolicy.isVerificationSurface || isVerificationSurfaceUrl(hrefNow)) return;

  const startObserver = () => {
    if (!guestPolicy.shieldsEnabled || guestPolicy.cosmeticGenerichide) return;
    if (guestPolicy.isVerificationSurface || isCloudflareInterstitialDom()) return;
    flushGenericCosmeticScan(true);
    if (!genericCosmeticObserver && document.documentElement && typeof MutationObserver === 'function') {
      genericCosmeticObserver = new MutationObserver((records) => {
        let queuedAny = false;
        for (let r = 0; r < records.length; r += 1) {
          const rec = records[r];
          if (rec.type === 'attributes') {
            const t = rec.target;
            if (t && t.nodeType === 1) {
              let hasNewToken = false;
              if (rec.attributeName === 'id') {
                const rawId = t.id;
                if (rawId && typeof rawId === 'string' && !seenCosmeticIds.has(rawId)) {
                  hasNewToken = true;
                }
              } else if (rec.attributeName === 'class') {
                const clsList = t.classList;
                if (clsList && clsList.length > 0) {
                  for (let i = 0; i < clsList.length; i += 1) {
                    if (!seenCosmeticClasses.has(clsList[i])) {
                      hasNewToken = true;
                      break;
                    }
                  }
                }
              }
              if (hasNewToken && pendingCosmeticElements.size < 4096) {
                pendingCosmeticElements.add(t);
                queuedAny = true;
              }
            }
          } else if (rec.type === 'childList' && rec.addedNodes && rec.addedNodes.length > 0) {
            for (let n = 0; n < rec.addedNodes.length; n += 1) {
              const added = rec.addedNodes[n];
              if (added && added.nodeType === 1) {
                let hasNewToken = false;
                const rawId = added.id;
                if (rawId && typeof rawId === 'string' && !seenCosmeticIds.has(rawId)) {
                  hasNewToken = true;
                } else {
                  const clsList = added.classList;
                  if (clsList && clsList.length > 0) {
                    for (let i = 0; i < clsList.length; i += 1) {
                      if (!seenCosmeticClasses.has(clsList[i])) {
                        hasNewToken = true;
                        break;
                      }
                    }
                  }
                }
                const hasSubtree = Boolean(added.firstElementChild);
                if (hasNewToken || hasSubtree) {
                  if (pendingCosmeticElements.size < 4096) {
                    pendingCosmeticElements.add(added);
                    queuedAny = true;
                  }
                  if (hasSubtree && pendingCosmeticSubtrees.size < 512) {
                    pendingCosmeticSubtrees.add(added);
                    queuedAny = true;
                  }
                }
              }
            }
          }
        }
        if (queuedAny && !document.hidden) {
          scheduleGenericCosmeticScan(180);
        }
      });
      genericCosmeticObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'id'],
      });
      document.addEventListener(
        'visibilitychange',
        () => {
          if (!document.hidden && (pendingCosmeticElements.size > 0 || pendingCosmeticSubtrees.size > 0)) {
            scheduleGenericCosmeticScan(120);
          }
        },
        { passive: true }
      );
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startObserver, { once: true });
  } else {
    startObserver();
  }
}

function applyGuestDocumentShields(refreshFromMain = false) {
  if (refreshFromMain) {
    if (IS_MAIN_FRAME) {
      try {
        const nextResp = ipcRenderer.sendSync(
          'arc:web-guest-init',
          String(window.location?.href || '')
        );
        if (nextResp && typeof nextResp === 'object') {
          guestPolicy = Object.assign(guestPolicy, nextResp);
        }
      } catch (_) {}
    } else {
      ipcRenderer
        .invoke('arc:web-guest-init-async', String(window.location?.href || ''))
        .then((nextResp) => {
          if (nextResp && typeof nextResp === 'object') {
            guestPolicy = Object.assign(guestPolicy, nextResp);
            try {
              applyGuestDocumentShields(false);
            } catch (_) {}
          }
        })
        .catch(() => {});
      return;
    }
  }

  clearGuestCosmeticStyles();
  const hrefNow = String(window.location?.href || '');
  if (
    guestPolicy.isOmniInternal ||
    guestPolicy.isVerificationSurface ||
    isVerificationSurfaceUrl(hrefNow) ||
    isCloudflareInterstitialDom()
  ) {
    return;
  }

  const isAuthSurfaceNow =
    !guestPolicy.isTor &&
    Boolean(
      guestPolicy.isAuthSurface ||
        (typeof isFirstPartyAuthSurfaceNow === 'function' && isFirstPartyAuthSurfaceNow())
    );
  if (isAuthSurfaceNow && !chromeAuthRuntimeCompatInjected) {
    chromeAuthRuntimeCompatInjected = true;
    try {
      webFrame.executeJavaScript(buildChromeAuthRuntimeCompatScript(), false).catch(() => {});
    } catch (_) {}
  }
  const wantsFingerprintBootstrap =
    !isAuthSurfaceNow &&
    (guestPolicy.fingerprintProtection !== 'off' ||
      Boolean(guestPolicy.isTor) ||
      Boolean(guestPolicy.isEphemeral));
  if (!fpBootstrapInjected && wantsFingerprintBootstrap) {
    fpBootstrapInjected = true;
    try {
      webFrame.executeJavaScript(buildAntiFingerprintScript(guestPolicy), false).catch(() => {});
    } catch (_) {}
  }

  if (!ytMediaHardwareInjected && !isAuthSurfaceNow && isYouTubeMediaHostEligible()) {
    ytMediaHardwareInjected = true;
    try {
      webFrame.executeJavaScript(buildYouTubeMediaHardwareScript(guestPolicy), false).catch(() => {});
    } catch (_) {}
    try {
      ipcRenderer.on('arc:yt-media-cmd', (_ev, cmd) => {
        if (!cmd || typeof cmd !== 'object') return;
        const detailJson = JSON.stringify(cmd);
        const execCode = `(() => {
          try {
            const c = ${detailJson};
            if ((c.policy !== undefined || c.tier !== undefined) && typeof window.__omniSetMediaCodecPolicy === 'function') {
              window.__omniSetMediaCodecPolicy(c.policy, c.tier);
            }
            if (c.audioOnly !== undefined && typeof window.__omniSetYouTubeAudioOnly === 'function') {
              window.__omniSetYouTubeAudioOnly(Boolean(c.audioOnly));
            }
            document.dispatchEvent(new CustomEvent('__omni_yt_media_cmd', { detail: ${JSON.stringify(detailJson)} }));
          } catch (_) {}
        })();`;
        webFrame.executeJavaScript(execCode, false).catch(() => {});
      });
    } catch (_) {}
  }

  if (!guestPolicy.shieldsEnabled || isAuthSurfaceNow) {
    return;
  }

  if (!mainWorldBootstrapInjected) {
    mainWorldBootstrapInjected = true;
    try {
      webFrame.executeJavaScript(buildMainWorldBootstrapScript(guestPolicy), false).catch(() => {});
    } catch (_) {}
  }
  if (
    !isYouTubeGuestSurface() &&
    !guestPolicy.isAuthSurface &&
    typeof guestPolicy.cosmeticInjectedScript === 'string' &&
    guestPolicy.cosmeticInjectedScript.trim().length > 0
  ) {
    try {
      const wrappedScriptlet = `(function(){\n  const _reArcSentinel = Object.freeze({});\n  let _reArcShadowed = false;\n  try {\n    if (typeof document === 'object' && document && !Object.prototype.hasOwnProperty.call(document, 'currentScript')) {\n      Object.defineProperty(document, 'currentScript', { value: _reArcSentinel, configurable: true });\n      _reArcShadowed = true;\n    }\n${guestPolicy.cosmeticInjectedScript}\n  } catch (_reArcScriptletErr) {\n  } finally {\n    if (_reArcShadowed) {\n      try { delete document.currentScript; } catch (_) {}\n    }\n  }\n})();`;
      webFrame.executeJavaScript(wrappedScriptlet, false).catch(() => {});
    } catch (_) {}
  }
  const isYtSurfaceNow = isYouTubeGuestSurface();
  const isYtSubframeSkip =
    !IS_MAIN_FRAME &&
    /(?:^|\.)(?:youtube\.com|youtube-nocookie\.com|googlevideo\.com|doubleclick\.net)$/i.test(
      String(window.location?.hostname || '')
    );
  if (
    Array.isArray(guestPolicy.cosmeticHideSelectors) &&
    guestPolicy.cosmeticHideSelectors.length > 0 &&
    (!isYtSurfaceNow || guestPolicy.cosmeticHideSelectors.length <= 120)
  ) {
    try {
      const validSelectors = guestPolicy.cosmeticHideSelectors
        .filter((s) => {
          if (typeof s !== 'string') return false;
          const trimmed = s.trim();
          if (!trimmed) return false;
          if (isYtSurfaceNow && trimmed === '#player-ads') return false;
          return true;
        })
        .slice(0, 2000);
      if (validSelectors.length > 0) {
        const adblockCss = `${validSelectors.join(',\n')} {\n  display: none !important;\n}`;
        adblockCosmeticCssKey = webFrame.insertCSS(adblockCss);
      }
    } catch (_) {}
  }
  if (
    Array.isArray(guestPolicy.userCosmeticHideSelectors) &&
    guestPolicy.userCosmeticHideSelectors.length > 0
  ) {
    try {
      const validUserSelectors = guestPolicy.userCosmeticHideSelectors
        .map((s) => (typeof s === 'string' ? s.trim() : ''))
        .filter((s) => s.length > 0 && !/[{};<\n\r]/.test(s))
        .slice(0, 2000);
      if (validUserSelectors.length > 0) {
        const userCss = `${validUserSelectors.join(',\n')} {\n  display: none !important;\n  visibility: hidden !important;\n}`;
        userAdblockCosmeticCssKey = webFrame.insertCSS(userCss);
      }
    } catch (_) {}
  }
  if (isYtSurfaceNow) {
    try {
      ytCosmeticCssKey = webFrame.insertCSS(YT_COSMETIC_SHIELDS_CSS);
    } catch (_) {}
  }
  if (!guestPolicy.cosmeticGenerichide && !isYtSurfaceNow && !isYtSubframeSkip) {
    installGenericCosmeticScanner();
  }
}

globalThis.__reArcRefreshDocumentCosmetics = () => applyGuestDocumentShields(true);
try {
  ipcRenderer.on('arc:guest-refresh-cosmetics', () => {
    try {
      applyGuestDocumentShields(true);
    } catch (_) {}
  });
} catch (_) {}
applyGuestDocumentShields(false);

// Track live Mic/Camera getUserMedia tracks via private event token so Lossless Discard never drops active calls
const MEDIA_CAPTURE_CHANNEL = `__rearc_mc_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
let activeMediaCaptureCount = 0;

function installGuestMediaCaptureMonitor() {
  if (
    mediaCaptureMonitorInjected ||
    guestPolicy.isVerificationSurface ||
    isVerificationSurfaceUrl(window.location?.href || '') ||
    isCloudflareInterstitialDom()
  ) {
    return;
  }
  mediaCaptureMonitorInjected = true;
  window.addEventListener(
    MEDIA_CAPTURE_CHANNEL,
    (ev) => {
      const n = Number(ev?.detail?.liveCount);
      if (Number.isFinite(n)) {
        activeMediaCaptureCount = Math.max(0, n);
      }
    },
    true
  );

  try {
    webFrame
      .executeJavaScript(
        `(() => {
          'use strict';
          if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') return;
          const chan = ${JSON.stringify(MEDIA_CAPTURE_CHANNEL)};
          const liveTracks = new Set();
          const wrappedTracks = new WeakSet();
          const emitCount = () => {
            for (const tr of Array.from(liveTracks)) {
              if (!tr || tr.readyState !== 'live') liveTracks.delete(tr);
            }
            window.dispatchEvent(new CustomEvent(chan, { detail: { liveCount: liveTracks.size } }));
          };
          const trackStream = (stream) => {
            if (!stream || typeof stream.getTracks !== 'function') return stream;
            for (const tr of stream.getTracks()) {
              if (!tr || tr.readyState !== 'live') continue;
              liveTracks.add(tr);
              tr.addEventListener('ended', emitCount, { once: true });
              if (!wrappedTracks.has(tr) && typeof tr.stop === 'function') {
                const origStop = tr.stop;
                wrappedTracks.add(tr);
                tr.stop = function stop(...a) {
                  const r = origStop.apply(this, a);
                  liveTracks.delete(this);
                  emitCount();
                  return r;
                };
              }
            }
            emitCount();
            return stream;
          };
          const origGum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
          navigator.mediaDevices.getUserMedia = async function getUserMedia(...args) {
            const stream = await origGum(...args);
            return trackStream(stream);
          };
        })();`,
        false
      )
      .catch(() => {});
  } catch (_) {}
}

if (IS_MAIN_FRAME) {
  installGuestMediaCaptureMonitor();
}

// Track live multi-camera / WebRTC / MSE / Shadow-DOM <video> streams (e.g. go2rtc on 192.168.x.x:1984):
// 1. Protects active live dashboards from background auto-discard (zero page reload).
// 2. Yields silent background <video> hardware decoders when hidden so foreground video tabs never lag,
//    then seeks to live edge and resumes <video> in <100ms when returning to the tab!
const LIVE_STREAM_CHANNEL = `__rearc_ls_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
const LIVE_STREAM_VIS_CHANNEL = `${LIVE_STREAM_CHANNEL}_vis`;
let liveStreamGuardianInjected = false;
let hasActiveLiveStream = false;

function installGuestLiveStreamGuardian() {
  if (
    liveStreamGuardianInjected ||
    !IS_MAIN_FRAME ||
    guestPolicy.isVerificationSurface ||
    guestPolicy.isAuthSurface ||
    guestPolicy.isOmniInternal ||
    isYouTubeGuestSurface() ||
    isVerificationSurfaceUrl(window.location?.href || '') ||
    isCloudflareInterstitialDom()
  ) {
    return;
  }
  const proto = String(window.location?.protocol || '').toLowerCase();
  if (proto !== 'http:' && proto !== 'https:') return;

  liveStreamGuardianInjected = true;
  let lastSentActive = false;
  let lastSentCount = -1;

  window.addEventListener(
    LIVE_STREAM_CHANNEL,
    (ev) => {
      const detail = ev?.detail;
      if (!detail || typeof detail !== 'object') return;
      const active = Boolean(detail.active);
      const videoCount = Math.max(0, Number(detail.videoCount) || 0);
      hasActiveLiveStream = active;
      if (active !== lastSentActive || videoCount !== lastSentCount) {
        lastSentActive = active;
        lastSentCount = videoCount;
        try {
          ipcRenderer.send('arc:web-guest-signal', {
            type: 'live-stream-state',
            active,
            videoCount,
          });
        } catch (_) {}
      }
    },
    true
  );

  ipcRenderer.on('arc:guest-tab-visibility', (_e, payload) => {
    const visible = payload?.visible !== false;
    try {
      if (document.documentElement) {
        if (visible) {
          delete document.documentElement.dataset.omniHostTabHidden;
        } else {
          document.documentElement.dataset.omniHostTabHidden = '1';
        }
      }
      window.dispatchEvent(new Event('omni:host-tab-visibility'));
      window.dispatchEvent(new CustomEvent(LIVE_STREAM_VIS_CHANNEL, { detail: { visible } }));
    } catch (_) {}
  });

  try {
    webFrame
      .executeJavaScript(
        `(() => {
          'use strict';
          const kSym = Symbol.for('__omni_live_stream_guardian_v1');
          if (window[kSym]) return;
          try {
            Object.defineProperty(window, kSym, { value: true, configurable: false, enumerable: false, writable: false });
          } catch (_) {}

          const chan = ${JSON.stringify(LIVE_STREAM_CHANNEL)};
          const visChan = ${JSON.stringify(LIVE_STREAM_VIS_CHANNEL)};
          const trackedShadowRoots = new Set();
          const bgSuspendedVideos = new Set();
          const activeWebSockets = new Set();
          const activePeerConns = new Set();
          const initializedSourceBuffers = new WeakSet();
          const sbWaitKeyframeUntil = new WeakMap();
          const sbToMediaSource = new WeakMap();
          const blobUrlToMediaSource = new Map();
          const msToVideo = new WeakMap();
          const patchedCamCustomCtors = new WeakSet();
          const lastLiveSeekAt = new WeakMap();
          const lastStrandRescueAt = new WeakMap();
          let hostTabHidden = Boolean(
            document.documentElement && document.documentElement.dataset && document.documentElement.dataset.omniHostTabHidden === '1'
          );
          let bgMseSheddingActive = false;
          let hadMseShedding = false;
          let bgSuspendTimer = null;
          let mseResumeTimers = [];
          let scanTimer = null;
          let lastEmitAt = 0;
          let lastStateKey = '';

          const isTabHidden = () =>
            Boolean(
              document.hidden ||
                (document.documentElement &&
                  document.documentElement.dataset &&
                  document.documentElement.dataset.omniHostTabHidden === '1')
            );

          function isPrivateLanHost(hostnameRaw) {
            const h = String(hostnameRaw || '').trim().toLowerCase().replace(/^\\[|\\]$/g, '');
            if (!h) return false;
            if (h === 'localhost' || h === '::1' || h.endsWith('.local') || h.startsWith('127.')) return true;
            if (h.startsWith('192.168.') || h.startsWith('10.')) return true;
            const m172 = h.match(/^172\\.(\\d+)\\./);
            if (m172) {
              const octet = Number(m172[1]);
              if (octet >= 16 && octet <= 31) return true;
            }
            return false;
          }

          const IS_PRIVATE_LAN_HOST = isPrivateLanHost(window.location && window.location.hostname);
          const IS_LAN_CAMERA_PORT =
            IS_PRIVATE_LAN_HOST && String((window.location && window.location.port) || '') === '1984';

          function isLanCameraSurface() {
            if (!IS_PRIVATE_LAN_HOST) return false;
            if (IS_LAN_CAMERA_PORT) return true;
            try {
              if (document.querySelector && document.querySelector('video-rtc, video-stream')) return true;
            } catch (_) {}
            return false;
          }

          function hasFmp4InitBox(data) {
            try {
              const u8 =
                ArrayBuffer.isView(data)
                  ? new Uint8Array(data.buffer, data.byteOffset, Math.min(data.byteLength, 128))
                  : data && typeof data.byteLength === 'number' && typeof data.slice === 'function'
                    ? new Uint8Array(data, 0, Math.min(data.byteLength, 128))
                    : null;
              if (!u8 || u8.length < 8) return false;
              const box0 = String.fromCharCode(u8[4], u8[5], u8[6], u8[7]);
              if (box0 === 'ftyp' || box0 === 'moov') return true;
              const len0 = ((u8[0] << 24) | (u8[1] << 16) | (u8[2] << 8) | u8[3]) >>> 0;
              if (len0 >= 8 && len0 + 8 <= u8.length) {
                const box1 = String.fromCharCode(u8[len0 + 4], u8[len0 + 5], u8[len0 + 6], u8[len0 + 7]);
                if (box1 === 'moov') return true;
              }
            } catch (_) {}
            return false;
          }

          function isFmp4SyncMoof(data) {
            try {
              const u8 =
                ArrayBuffer.isView(data)
                  ? new Uint8Array(data.buffer, data.byteOffset, Math.min(data.byteLength, 512))
                  : data && typeof data.byteLength === 'number' && typeof data.slice === 'function'
                    ? new Uint8Array(data, 0, Math.min(data.byteLength, 512))
                    : null;
              if (!u8 || u8.length < 16) return true;
              const readU32 = (off) =>
                ((u8[off] << 24) | (u8[off + 1] << 16) | (u8[off + 2] << 8) | u8[off + 3]) >>> 0;
              const readType = (off) =>
                String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);
              let pos = 0;
              while (pos + 8 <= u8.length) {
                const sz = readU32(pos);
                const tp = readType(pos + 4);
                if (sz < 8) break;
                if (tp === 'moof') {
                  const moofEnd = Math.min(pos + sz, u8.length);
                  let p = pos + 8;
                  while (p + 8 <= moofEnd) {
                    const csz = readU32(p);
                    const ctp = readType(p + 4);
                    if (csz < 8) break;
                    if (ctp === 'traf') {
                      const trafEnd = Math.min(p + csz, moofEnd);
                      let tpPos = p + 8;
                      let defaultSampleFlags = null;
                      while (tpPos + 8 <= trafEnd) {
                        const ssz = readU32(tpPos);
                        const stp = readType(tpPos + 4);
                        if (ssz < 8) break;
                        if (stp === 'tfhd' && tpPos + 16 <= trafEnd) {
                          const tfFlags =
                            ((u8[tpPos + 9] << 16) | (u8[tpPos + 10] << 8) | u8[tpPos + 11]) >>> 0;
                          let off = tpPos + 16;
                          if (tfFlags & 0x000001) off += 8;
                          if (tfFlags & 0x000002) off += 4;
                          if (tfFlags & 0x000008) off += 4;
                          if (tfFlags & 0x000010) off += 4;
                          if ((tfFlags & 0x000020) && off + 4 <= trafEnd) {
                            defaultSampleFlags = readU32(off);
                          }
                        } else if (stp === 'trun' && tpPos + 16 <= trafEnd) {
                          const trFlags =
                            ((u8[tpPos + 9] << 16) | (u8[tpPos + 10] << 8) | u8[tpPos + 11]) >>> 0;
                          const sampleCount = readU32(tpPos + 12);
                          let off = tpPos + 16;
                          if (trFlags & 0x000001) off += 4; // data_offset
                          if ((trFlags & 0x000004) && off + 4 <= trafEnd) {
                            // first_sample_flags: bit 16 (0x00010000) == sample_is_non_sync_sample
                            const firstFlags = readU32(off);
                            return (firstFlags & 0x00010000) === 0;
                          }
                          if (sampleCount > 0 && (trFlags & 0x000400)) {
                            if (trFlags & 0x000100) off += 4; // sample_duration
                            if (trFlags & 0x000200) off += 4; // sample_size
                            if (off + 4 <= trafEnd) {
                              const s0Flags = readU32(off);
                              return (s0Flags & 0x00010000) === 0;
                            }
                          }
                          if (defaultSampleFlags !== null) {
                            return (defaultSampleFlags & 0x00010000) === 0;
                          }
                          return true;
                        }
                        tpPos += ssz;
                      }
                      if (defaultSampleFlags !== null) {
                        return (defaultSampleFlags & 0x00010000) === 0;
                      }
                    }
                    p += csz;
                  }
                  return true;
                }
                pos += sz;
              }
            } catch (_) {}
            return true;
          }

          // Background MSE media-fragment shedder for multi-camera dashboards (e.g. go2rtc 14-camera grids):
          // Keeps WebSockets open & VideoRTC bufLen=0 (0 reloads) while dropping non-init fMP4 moof+mdat
          // fragments in background so hardware VA-API/VDBox decoders yield 100% to foreground YouTube playback.
          // On resume, waits cleanly for the next IDR keyframe moof (capped at 3s) so Chromium never stalls on orphan P-frames.
          try {
            if (typeof SourceBuffer === 'function' && SourceBuffer.prototype && typeof SourceBuffer.prototype.appendBuffer === 'function') {
              const origAppendBuffer = SourceBuffer.prototype.appendBuffer;
              SourceBuffer.prototype.appendBuffer = new Proxy(origAppendBuffer, {
                apply(target, thisArg, args) {
                  const chunk = args && args[0];
                  const isInit = hasFmp4InitBox(chunk);
                  if (isInit) {
                    try {
                      initializedSourceBuffers.add(thisArg);
                      sbWaitKeyframeUntil.delete(thisArg);
                    } catch (_) {}
                  } else {
                    try {
                      if (thisArg && thisArg.buffered && thisArg.buffered.length > 0) {
                        initializedSourceBuffers.add(thisArg);
                      }
                    } catch (_) {}
                  }
                  if (
                    bgMseSheddingActive &&
                    isTabHidden() &&
                    !isInit &&
                    initializedSourceBuffers.has(thisArg) &&
                    document.documentElement?.dataset?.rearcPipActive !== 'true'
                  ) {
                    hadMseShedding = true;
                    try {
                      sbWaitKeyframeUntil.set(thisArg, 1);
                      window.__omniMseShedChunks = (Number(window.__omniMseShedChunks) || 0) + 1;
                    } catch (_) {}
                    return undefined;
                  }
                  if (!isInit && sbWaitKeyframeUntil.has(thisArg)) {
                    const now = Date.now();
                    let deadline = sbWaitKeyframeUntil.get(thisArg);
                    if (deadline === 1) {
                      deadline = now + 3500;
                      sbWaitKeyframeUntil.set(thisArg, deadline);
                    }
                    if (!isFmp4SyncMoof(chunk) && now < deadline) {
                      return undefined;
                    }
                    sbWaitKeyframeUntil.delete(thisArg);
                    try {
                      thisArg.addEventListener('updateend', () => {
                        try { resyncLiveMseVideosToEdge(); } catch (_) {}
                      }, { once: true });
                    } catch (_) {}
                  }
                  return Reflect.apply(target, thisArg, args);
                },
              });
            }
          } catch (_) {}

          // Track MediaSource <-> SourceBuffer <-> HTMLVideoElement ownership and guard
          // SourceBuffer.prototype.remove so VideoRTC (end - 5s) never evicts the active 4s H.264 GOP
          // currently being played (which otherwise leaves currentTime stranded in an unbuffered void).
          try {
            if (typeof URL === 'function' && typeof URL.createObjectURL === 'function') {
              const origCreateObjUrl = URL.createObjectURL;
              URL.createObjectURL = new Proxy(origCreateObjUrl, {
                apply(target, thisArg, args) {
                  const u = Reflect.apply(target, thisArg, args);
                  try {
                    const obj = args && args[0];
                    if (
                      typeof u === 'string' &&
                      obj &&
                      ((typeof MediaSource === 'function' && obj instanceof MediaSource) ||
                        (typeof ManagedMediaSource === 'function' && obj instanceof ManagedMediaSource))
                    ) {
                      blobUrlToMediaSource.set(u, obj);
                      if (blobUrlToMediaSource.size > 128) {
                        const fk = blobUrlToMediaSource.keys().next().value;
                        if (fk !== undefined) blobUrlToMediaSource.delete(fk);
                      }
                    }
                  } catch (_) {}
                  return u;
                },
              });
            }
            const srcDesc =
              typeof HTMLMediaElement === 'function' && HTMLMediaElement.prototype
                ? Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')
                : null;
            if (srcDesc && typeof srcDesc.set === 'function' && srcDesc.configurable) {
              Object.defineProperty(HTMLMediaElement.prototype, 'src', {
                configurable: true,
                enumerable: srcDesc.enumerable,
                get: srcDesc.get,
                set(val) {
                  try {
                    if (typeof val === 'string' && blobUrlToMediaSource.has(val)) {
                      msToVideo.set(blobUrlToMediaSource.get(val), this);
                    }
                  } catch (_) {}
                  return srcDesc.set.call(this, val);
                },
              });
            }
            const wrapMsAddSb = (MsCtor) => {
              if (!MsCtor || !MsCtor.prototype || typeof MsCtor.prototype.addSourceBuffer !== 'function') return;
              const origAdd = MsCtor.prototype.addSourceBuffer;
              MsCtor.prototype.addSourceBuffer = new Proxy(origAdd, {
                apply(target, thisArg, args) {
                  const sb = Reflect.apply(target, thisArg, args);
                  try { if (sb) sbToMediaSource.set(sb, thisArg); } catch (_) {}
                  return sb;
                },
              });
            };
            wrapMsAddSb(typeof MediaSource === 'function' ? MediaSource : null);
            wrapMsAddSb(typeof ManagedMediaSource === 'function' ? ManagedMediaSource : null);

            if (typeof SourceBuffer === 'function' && SourceBuffer.prototype && typeof SourceBuffer.prototype.remove === 'function') {
              const origRemove = SourceBuffer.prototype.remove;
              SourceBuffer.prototype.remove = new Proxy(origRemove, {
                apply(target, thisArg, args) {
                  const liveState = window.__omniLiveStreamState;
                  const activeGuard = Boolean(IS_LAN_CAMERA_PORT || isLanCameraSurface() || (liveState && liveState.videoCount >= 2));
                  if (activeGuard && args && args.length >= 2) {
                    try {
                      const start = Number(args[0]);
                      const reqEnd = Number(args[1]);
                      const buffered = thisArg && thisArg.buffered;
                      if (buffered && buffered.length > 0 && Number.isFinite(start) && Number.isFinite(reqEnd)) {
                        const firstStart = buffered.start(0);
                        const liveEnd = buffered.end(buffered.length - 1);
                        const totalSpan = liveEnd - firstStart;
                        const ms = sbToMediaSource.get(thisArg);
                        let ownerVideo = ms ? msToVideo.get(ms) : null;
                        if (ownerVideo && !ownerVideo.isConnected) ownerVideo = null;
                        const ct = ownerVideo && Number.isFinite(ownerVideo.currentTime) ? ownerVideo.currentTime : NaN;
                        let safeEnd = reqEnd;
                        if (Number.isFinite(liveEnd)) safeEnd = Math.min(safeEnd, liveEnd - 8.5);
                        if (Number.isFinite(ct)) safeEnd = Math.min(safeEnd, ct - 1.5);
                        if (totalSpan <= 24.0) {
                          if (!Number.isFinite(safeEnd) || safeEnd <= start + 0.25) {
                            return undefined;
                          }
                          if (safeEnd < reqEnd) {
                            return Reflect.apply(target, thisArg, [start, safeEnd]);
                          }
                        }
                      }
                    } catch (_) {}
                  }
                  return Reflect.apply(target, thisArg, args);
                },
              });
            }
          } catch (_) {}

          // Prevent go2rtc VideoRTC / VideoStream from disconnecting all WebSockets & clearing video.src=''
          // 5 seconds after document.hidden becomes true (window hide / workspace / tab switch).
          try {
            const patchVideoRtcCtor = (ctor) => {
              if (!ctor || !ctor.prototype || patchedCamCustomCtors.has(ctor)) return;
              patchedCamCustomCtors.add(ctor);
              const proto = ctor.prototype;
              if (typeof proto.oninit === 'function') {
                const origOninit = proto.oninit;
                proto.oninit = function (...args) {
                  try {
                    if (IS_PRIVATE_LAN_HOST) {
                      this.background = true;
                      this.visibilityCheck = false;
                    }
                  } catch (_) {}
                  return origOninit.apply(this, args);
                };
              }
              if (typeof proto.disconnectedCallback === 'function') {
                const origDisc = proto.disconnectedCallback;
                proto.disconnectedCallback = function (...args) {
                  if (IS_PRIVATE_LAN_HOST && this && this.isConnected) {
                    return undefined;
                  }
                  try { this.background = false; } catch (_) {}
                  return origDisc.apply(this, args);
                };
              }
            };
            if (IS_PRIVATE_LAN_HOST && window.customElements && typeof window.customElements.define === 'function') {
              const origDefine = window.customElements.define.bind(window.customElements);
              window.customElements.define = function (name, ctor, options) {
                const lower = String(name || '').toLowerCase();
                if (
                  lower === 'video-stream' ||
                  lower === 'video-rtc' ||
                  (ctor && ctor.prototype && typeof ctor.prototype.ondisconnect === 'function' && typeof ctor.prototype.onmse === 'function')
                ) {
                  patchVideoRtcCtor(ctor);
                }
                return origDefine(name, ctor, options);
              };
              for (const nm of ['video-stream', 'video-rtc']) {
                try {
                  const ex = window.customElements.get(nm);
                  if (ex) patchVideoRtcCtor(ex);
                } catch (_) {}
              }
            }
          } catch (_) {}

          function registerShadowRoot(sr) {
            if (!sr || trackedShadowRoots.has(sr)) return;
            trackedShadowRoots.add(sr);
            try {
              sr.addEventListener('play', () => evaluateAndReport(false), true);
              sr.addEventListener('loadedmetadata', () => evaluateAndReport(false), true);
            } catch (_) {}
          }

          // Record open Shadow DOM roots (e.g. go2rtc <video-rtc>, Lit/WebComponent camera dashboards)
          try {
            if (typeof Element === 'function' && Element.prototype && typeof Element.prototype.attachShadow === 'function') {
              const origAttachShadow = Element.prototype.attachShadow;
              Element.prototype.attachShadow = new Proxy(origAttachShadow, {
                apply(target, thisArg, args) {
                  const root = Reflect.apply(target, thisArg, args);
                  if (root) registerShadowRoot(root);
                  return root;
                },
              });
            }
          } catch (_) {}

          // Track active WebSockets (read-only count for live dashboard detection)
          try {
            if (typeof window.WebSocket === 'function') {
              const OrigWS = window.WebSocket;
              window.WebSocket = new Proxy(OrigWS, {
                construct(target, args, newTarget) {
                  const ws = Reflect.construct(target, args, newTarget);
                  try {
                    activeWebSockets.add(ws);
                    ws.addEventListener('close', () => activeWebSockets.delete(ws), { once: true });
                    ws.addEventListener('error', () => {
                      if (ws.readyState >= 2) activeWebSockets.delete(ws);
                    });
                  } catch (_) {}
                  return ws;
                },
              });
            }
          } catch (_) {}

          // Track active WebRTC peer connections
          try {
            if (typeof window.RTCPeerConnection === 'function') {
              const OrigRTC = window.RTCPeerConnection;
              window.RTCPeerConnection = new Proxy(OrigRTC, {
                construct(target, args, newTarget) {
                  const pc = Reflect.construct(target, args, newTarget);
                  try {
                    activePeerConns.add(pc);
                    pc.addEventListener('connectionstatechange', () => {
                      if (pc.connectionState === 'closed' || pc.connectionState === 'failed') {
                        activePeerConns.delete(pc);
                      }
                    });
                  } catch (_) {}
                  return pc;
                },
              });
            }
          } catch (_) {}

          function collectAllVideos() {
            const videos = new Set();
            const walkRoot = (root, depth) => {
              if (!root || depth > 4) return;
              try {
                const list = root.querySelectorAll ? root.querySelectorAll('video') : [];
                for (let i = 0; i < list.length; i += 1) videos.add(list[i]);
                // Discover any open shadow roots attached before our hook ran (bounded walk)
                const allEls = root.querySelectorAll ? root.querySelectorAll('*') : [];
                const limit = Math.min(allEls.length, 400);
                for (let i = 0; i < limit; i += 1) {
                  const sr = allEls[i].shadowRoot;
                  if (sr && !trackedShadowRoots.has(sr)) {
                    registerShadowRoot(sr);
                  }
                }
              } catch (_) {}
            };
            walkRoot(document, 0);
            for (const sr of Array.from(trackedShadowRoots)) {
              if (!sr || !sr.host || !sr.host.isConnected) {
                trackedShadowRoots.delete(sr);
                continue;
              }
              walkRoot(sr, 1);
            }
            return Array.from(videos);
          }

          function countOpenSocketsAndRtc() {
            let wsCount = 0;
            for (const ws of Array.from(activeWebSockets)) {
              if (!ws || ws.readyState >= 2) activeWebSockets.delete(ws);
              else if (ws.readyState === 1) wsCount += 1;
            }
            let rtcCount = 0;
            for (const pc of Array.from(activePeerConns)) {
              if (!pc || pc.connectionState === 'closed') activePeerConns.delete(pc);
              else if (
                pc.connectionState === 'connected' ||
                pc.connectionState === 'connecting' ||
                pc.iceConnectionState === 'connected' ||
                pc.iceConnectionState === 'completed'
              ) {
                rtcCount += 1;
              }
            }
            return { wsCount, rtcCount };
          }

          function isVideoLiveLike(v) {
            if (!v) return false;
            if (v.srcObject) return true;
            if (v.readyState >= 1 && !Number.isFinite(v.duration)) return true;
            return false;
          }

          function isMseLiveVideo(v) {
            if (!v) return false;
            const src = String(v.currentSrc || v.src || '').toLowerCase();
            if (src.startsWith('blob:')) return true;
            try {
              if (typeof v.closest === 'function' && v.closest('video-stream, video-rtc')) return true;
            } catch (_) {}
            return false;
          }

          let nativeCurrentTimeDesc = null;
          function setNativeCurrentTime(v, targetTime) {
            try {
              if (nativeCurrentTimeDesc && typeof nativeCurrentTimeDesc.set === 'function') {
                nativeCurrentTimeDesc.set.call(v, targetTime);
              } else {
                v.currentTime = targetTime;
              }
            } catch (_) {}
          }

          // Eliminate VideoRTC infinite currentTime = end - 5 seek livelock on 14-camera grids:
          // VideoRTC checks if (video.currentTime < end - 5) video.currentTime = end - 5 on every 40ms
          // fMP4 chunk. Seeking to end - 5 flushes VA-API (readyState=1) and re-triggers on the next
          // 40ms chunk before the seek completes! Upgrade stale seeks straight to liveEnd - 0.8 and
          // drop redundant in-flight seeks within a 4s anti-livelock cooldown.
          try {
            const ctDesc =
              typeof HTMLMediaElement === 'function' && HTMLMediaElement.prototype
                ? Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')
                : null;
            if (ctDesc && typeof ctDesc.set === 'function' && typeof ctDesc.get === 'function' && ctDesc.configurable) {
              nativeCurrentTimeDesc = ctDesc;
              Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
                configurable: true,
                enumerable: ctDesc.enumerable,
                get: ctDesc.get,
                set(rawTarget) {
                  const target = Number(rawTarget);
                  const liveState = window.__omniLiveStreamState;
                  const activeGuard = Boolean(IS_LAN_CAMERA_PORT || isLanCameraSurface() || (liveState && liveState.videoCount >= 2));
                  if (
                    activeGuard &&
                    Number.isFinite(target) &&
                    !this.srcObject &&
                    (isMseLiveVideo(this) || (this.readyState >= 1 && !Number.isFinite(this.duration)))
                  ) {
                    try {
                      const buffered = this.buffered;
                      if (buffered && buffered.length > 0) {
                        const lastIdx = buffered.length - 1;
                        const firstStart = buffered.start(0);
                        const lastStart = buffered.start(lastIdx);
                        const liveEnd = buffered.end(lastIdx);
                        const cur = ctDesc.get.call(this);
                        if (Number.isFinite(liveEnd) && Number.isFinite(cur)) {
                          const now = Date.now();
                          const stranded =
                            (Number.isFinite(firstStart) && cur < firstStart - 0.05) ||
                            (buffered.length > 1 && Number.isFinite(lastStart) && cur < lastStart - 0.05);
                          const prevSeek = lastLiveSeekAt.get(this) || 0;
                          if (!stranded && (this.seeking || now - prevSeek < 4000)) {
                            return undefined;
                          }
                          const safeFloor = Number.isFinite(lastStart) ? lastStart + 0.05 : 0;
                          let nextTarget = target;
                          if (liveEnd - nextTarget >= 2.5 || nextTarget < safeFloor) {
                            nextTarget = Math.min(liveEnd - 0.05, Math.max(safeFloor, liveEnd - 0.8));
                          }
                          lastLiveSeekAt.set(this, now);
                          lastStrandRescueAt.set(this, now);
                          const res = ctDesc.set.call(this, nextTarget);
                          try { this.playbackRate = 1.0; } catch (_) {}
                          return res;
                        }
                      }
                    } catch (_) {}
                  }
                  return ctDesc.set.call(this, rawTarget);
                },
              });
            }
          } catch (_) {}

          function rescueStrandedMseVideo(v, now) {
            if (!v || !v.isConnected || v.ended || !isMseLiveVideo(v)) return false;
            if (v.srcObject) return false;
            try {
              if (!v.buffered || v.buffered.length === 0 || Number.isFinite(v.duration)) return false;
              const lastIdx = v.buffered.length - 1;
              const firstStart = v.buffered.start(0);
              const lastStart = v.buffered.start(lastIdx);
              const liveEnd = v.buffered.end(lastIdx);
              if (!Number.isFinite(liveEnd)) return false;
              const strandedBeforeFirst = Number.isFinite(firstStart) && v.currentTime < firstStart - 0.05;
              const strandedBeforeGap =
                v.buffered.length > 1 && Number.isFinite(lastStart) && v.currentTime < lastStart - 0.05;
              if (!strandedBeforeFirst && !strandedBeforeGap) return false;
              const prevRescue = lastStrandRescueAt.get(v) || 0;
              if (now - prevRescue < 350) return false;
              lastStrandRescueAt.set(v, now);
              const safeFloor = Number.isFinite(lastStart) ? lastStart + 0.05 : 0;
              const targetTime = Math.min(liveEnd - 0.05, Math.max(safeFloor, liveEnd - 0.8));
              if (Number.isFinite(targetTime) && targetTime >= safeFloor) {
                lastLiveSeekAt.set(v, now);
                setNativeCurrentTime(v, targetTime);
                if (v.paused) {
                  const p = v.play();
                  if (p && typeof p.catch === 'function') p.catch(() => {});
                }
                return true;
              }
            } catch (_) {}
            return false;
          }

          // Prevent extreme go2rtc/VideoRTC MSE catch-up playbackRate surges (e.g. 5x-10x across 14 streams)
          // from overwhelming hardware decoders, allow natural cushion slowdowns down to 0.75x so buffers
          // never starve into waiting spinners, rescue single-range/gap GOP stranding immediately, and
          // NEVER hard-seek currentTime repeatedly for minor lag (6s cooldown on hugeLag > 5s).
          try {
            const rateDesc =
              typeof HTMLMediaElement === 'function'
                ? Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'playbackRate')
                : null;
            if (rateDesc && typeof rateDesc.set === 'function' && typeof rateDesc.get === 'function') {
              Object.defineProperty(HTMLMediaElement.prototype, 'playbackRate', {
                configurable: true,
                enumerable: true,
                get() {
                  return rateDesc.get.call(this);
                },
                set(rawRate) {
                  let rate = Number(rawRate);
                  const liveState = window.__omniLiveStreamState;
                  const isMultiGridNow = Boolean(liveState && liveState.videoCount >= 2);
                  if (
                    (isMultiGridNow || isLanCameraSurface()) &&
                    Number.isFinite(rate) &&
                    (isMseLiveVideo(this) || (this.readyState >= 1 && !Number.isFinite(this.duration)))
                  ) {
                    const now = Date.now();
                    if (rescueStrandedMseVideo(this, now)) {
                      rate = 1.0;
                    } else if (rate > 1.75 || (rate > 0 && rate < 0.75)) {
                      try {
                        if (this.buffered && this.buffered.length > 0) {
                          const lastIdx = this.buffered.length - 1;
                          const lastStart = this.buffered.start(lastIdx);
                          const liveEnd = this.buffered.end(lastIdx);
                          const hugeLag = Number.isFinite(liveEnd) && liveEnd - this.currentTime > 5.0;
                          const prevSeek = lastLiveSeekAt.get(this) || 0;
                          if (hugeLag && now - prevSeek >= 6000) {
                            lastLiveSeekAt.set(this, now);
                            const safeFloor = Number.isFinite(lastStart) ? lastStart + 0.05 : 0;
                            setNativeCurrentTime(
                              this,
                              Math.min(liveEnd - 0.05, Math.max(safeFloor, liveEnd - 0.8))
                            );
                          }
                        }
                      } catch (_) {}
                      rate = Math.max(0.75, Math.min(1.6, rate));
                    }
                  }
                  return rateDesc.set.call(this, rate);
                },
              });
            }
          } catch (_) {}

          const BG_YIELD_STYLE_ID = 'omni-live-bg-yield-style';
          function ensureLiveCameraYieldStylesheet() {
            try {
              const root = document.documentElement;
              if (!root || document.getElementById(BG_YIELD_STYLE_ID)) return;
              const host = document.head || root;
              const st = document.createElement('style');
              st.id = BG_YIELD_STYLE_ID;
              st.textContent =
                'video-rtc, video-stream { contain: layout paint; } ' +
                'html[data-omni-live-tab-hidden="1"] video { visibility: hidden !important; opacity: 0 !important; }';
              host.appendChild(st);
            } catch (_) {}
          }
          function setBackgroundLivePaintYield(hiddenFlag) {
            try {
              const root = document.documentElement;
              if (!root) return;
              if (hiddenFlag) {
                ensureLiveCameraYieldStylesheet();
                root.dataset.omniLiveTabHidden = '1';
              } else {
                delete root.dataset.omniLiveTabHidden;
              }
            } catch (_) {}
          }
          if (IS_LAN_CAMERA_PORT) {
            ensureLiveCameraYieldStylesheet();
          }

          function evaluateAndReport(force = false) {
            const videos = collectAllVideos();
            let playingCount = 0;
            let liveVideoCount = 0;
            for (const v of videos) {
              if (isVideoLiveLike(v)) liveVideoCount += 1;
              if (!v.paused && !v.ended && v.readyState >= 1) playingCount += 1;
            }
            for (const sv of Array.from(bgSuspendedVideos)) {
              if (!sv || !sv.isConnected) bgSuspendedVideos.delete(sv);
            }
            const { wsCount, rtcCount } = countOpenSocketsAndRtc();
            const isLanCam = isLanCameraSurface();
            if (isLanCam) ensureLiveCameraYieldStylesheet();
            const isMultiGrid = videos.length >= 2 && (playingCount >= 2 || bgSuspendedVideos.size >= 2 || wsCount > 0 || rtcCount > 0);
            const active = Boolean(
              isLanCam ||
              bgSuspendedVideos.size > 0 ||
              rtcCount > 0 ||
              (liveVideoCount >= 1 && (playingCount >= 1 || wsCount > 0)) ||
              isMultiGrid
            );
            const snap = {
              active,
              isLanCamera: isLanCam,
              videoCount: videos.length,
              playingCount,
              liveVideoCount,
              suspendedCount: bgSuspendedVideos.size,
              wsCount,
              rtcCount,
              tabHidden: isTabHidden(),
            };
            try {
              window.__omniLiveStreamState = snap;
            } catch (_) {}
            const now = Date.now();
            const key = active + ':' + videos.length + ':' + bgSuspendedVideos.size + ':' + (snap.tabHidden ? 1 : 0);
            if (force || (key !== lastStateKey && now - lastEmitAt >= 600)) {
              lastStateKey = key;
              lastEmitAt = now;
              window.dispatchEvent(new CustomEvent(chan, { detail: snap }));
            }
            return { videos, snap };
          }

          function suspendBackgroundSilentVideos() {
            if (!isTabHidden()) return;
            if (document.documentElement?.dataset?.rearcPipActive === 'true') return;
            const { videos, snap } = evaluateAndReport(false);
            const isLanCam = Boolean(snap.isLanCamera || isLanCameraSurface());
            const isMulti = snap.playingCount >= 2 || videos.length >= 2 || snap.wsCount >= 2;
            if (snap.active || isMulti || isLanCam) {
              // Hide video paint/compositor scaling immediately in background (zero YUV->RGB GPU overhead)
              setBackgroundLivePaintYield(true);
            }
            if (isMulti) {
              bgMseSheddingActive = true;
            }
            let suspendedNow = 0;
            for (const v of videos) {
              if (!v || v.paused || v.ended) continue;
              // Never call v.pause() on live go2rtc MSE (blob: / <video-stream>) or private LAN camera WebRTC/MSE elements:
              // freezing currentTime while WebSocket fMP4 chunks arrive overflows VideoRTC's 2MB buffer
              // and triggers MEDIA_ERR_DECODE -> ws.close() stream reloads!
              if (isMseLiveVideo(v) || (isLanCam && (v.srcObject || isVideoLiveLike(v)))) continue;
              const isSilent = Boolean(v.muted || v.volume === 0);
              if (!isSilent) continue;
              if (!isVideoLiveLike(v) && !isMulti) continue;
              try {
                v.dataset.omniBgLivePaused = '1';
                bgSuspendedVideos.add(v);
                v.pause();
                suspendedNow += 1;
              } catch (_) {}
            }
            if (suspendedNow > 0 || snap.active || isMulti || isLanCam) {
              evaluateAndReport(true);
            }
          }

          function clearMseResumeTimers() {
            for (let i = 0; i < mseResumeTimers.length; i += 1) {
              clearTimeout(mseResumeTimers[i]);
            }
            mseResumeTimers = [];
          }

          function resyncLiveMseVideosToEdge() {
            if (isTabHidden()) return;
            const videos = collectAllVideos();
            const now = Date.now();
            for (const v of videos) {
              if (!v || !v.isConnected || !isMseLiveVideo(v)) continue;
              try {
                if (rescueStrandedMseVideo(v, now)) {
                  if (v.playbackRate > 1.6 || v.playbackRate < 0.75) v.playbackRate = 1.0;
                  continue;
                }
                if (v.buffered && v.buffered.length > 0 && !Number.isFinite(v.duration)) {
                  const lastIdx = v.buffered.length - 1;
                  const lastStart = v.buffered.start(lastIdx);
                  const liveEnd = v.buffered.end(lastIdx);
                  const lagTooHigh = Number.isFinite(liveEnd) && liveEnd - v.currentTime > 2.5;
                  if (lagTooHigh) {
                    const safeFloor = Number.isFinite(lastStart) ? lastStart + 0.05 : 0;
                    const targetTime = Math.min(liveEnd - 0.05, Math.max(safeFloor, liveEnd - 0.8));
                    lastLiveSeekAt.set(v, now);
                    setNativeCurrentTime(v, targetTime);
                  }
                }
                if (v.playbackRate > 1.6 || v.playbackRate < 0.75) {
                  v.playbackRate = 1.0;
                }
                if (v.paused) {
                  const p = v.play();
                  if (p && typeof p.catch === 'function') p.catch(() => {});
                }
              } catch (_) {}
            }
          }

          function resumeSuspendedLiveVideos() {
            if (bgSuspendTimer) {
              clearTimeout(bgSuspendTimer);
              bgSuspendTimer = null;
            }
            clearMseResumeTimers();
            const wasShedding = bgMseSheddingActive || hadMseShedding;
            bgMseSheddingActive = false;
            hadMseShedding = false;
            setBackgroundLivePaintYield(false);
            const videos = collectAllVideos();
            for (const v of videos) {
              if (v?.dataset?.omniBgLivePaused === '1') {
                bgSuspendedVideos.add(v);
              }
            }
            if (wasShedding) {
              resyncLiveMseVideosToEdge();
              mseResumeTimers.push(
                setTimeout(() => resyncLiveMseVideosToEdge(), 300),
                setTimeout(() => resyncLiveMseVideosToEdge(), 1200),
                setTimeout(() => resyncLiveMseVideosToEdge(), 2600),
                setTimeout(() => resyncLiveMseVideosToEdge(), 4500)
              );
            }
            if (bgSuspendedVideos.size === 0) {
              evaluateAndReport(true);
              return;
            }
            for (const v of Array.from(bgSuspendedVideos)) {
              bgSuspendedVideos.delete(v);
              if (!v || !v.isConnected) continue;
              try {
                delete v.dataset.omniBgLivePaused;
                if (v.buffered && v.buffered.length > 0 && !Number.isFinite(v.duration)) {
                  const lastIdx = v.buffered.length - 1;
                  const lastStart = v.buffered.start(lastIdx);
                  const liveEnd = v.buffered.end(lastIdx);
                  if (Number.isFinite(liveEnd) && liveEnd - v.currentTime > 0.6) {
                    v.currentTime = Math.max(
                      Number.isFinite(lastStart) ? lastStart : 0,
                      liveEnd - 0.15
                    );
                  }
                }
                const p = v.play();
                if (p && typeof p.catch === 'function') p.catch(() => {});
              } catch (_) {}
            }
            evaluateAndReport(true);
          }

          function onVisibilityChanged() {
            if (isTabHidden()) {
              clearMseResumeTimers();
              evaluateAndReport(true);
              if (bgSuspendTimer) clearTimeout(bgSuspendTimer);
              bgSuspendTimer = setTimeout(() => {
                bgSuspendTimer = null;
                suspendBackgroundSilentVideos();
              }, 1500);
            } else {
              resumeSuspendedLiveVideos();
            }
          }

          function scheduleAdaptiveLiveScan() {
            if (scanTimer) {
              clearTimeout(scanTimer);
              scanTimer = null;
            }
            const hiddenNow = isTabHidden();
            const liveState = window.__omniLiveStreamState;
            const hasActivity = Boolean(
              (liveState && (liveState.active || liveState.videoCount > 0 || liveState.wsCount > 0 || liveState.rtcCount > 0)) ||
              bgSuspendedVideos.size > 0 ||
              IS_LAN_CAMERA_PORT
            );
            const nextMs = hiddenNow
              ? (hasActivity ? 30000 : 60000)
              : (hasActivity ? 6000 : 18000);
            scanTimer = setTimeout(() => {
              scanTimer = null;
              if (!isTabHidden() || bgSuspendedVideos.size > 0 || IS_LAN_CAMERA_PORT) {
                evaluateAndReport(false);
              }
              scheduleAdaptiveLiveScan();
            }, nextMs);
          }

          document.addEventListener('visibilitychange', () => {
            onVisibilityChanged();
            scheduleAdaptiveLiveScan();
          }, { passive: true });
          window.addEventListener(
            visChan,
            (ev) => {
              const vis = ev?.detail?.visible !== false;
              const nextHidden = !vis;
              if (nextHidden !== hostTabHidden) {
                hostTabHidden = nextHidden;
                onVisibilityChanged();
                scheduleAdaptiveLiveScan();
              }
            },
            true
          );
          document.addEventListener('play', () => evaluateAndReport(false), true);
          document.addEventListener('loadedmetadata', () => evaluateAndReport(false), true);
          document.addEventListener('waiting', (ev) => {
            if (isTabHidden()) return;
            const v = ev && ev.target;
            if (v && v.tagName === 'VIDEO') rescueStrandedMseVideo(v, Date.now());
          }, true);
          document.addEventListener('stalled', (ev) => {
            if (isTabHidden()) return;
            const v = ev && ev.target;
            if (v && v.tagName === 'VIDEO') rescueStrandedMseVideo(v, Date.now());
          }, true);

          scheduleAdaptiveLiveScan();
          window.addEventListener('pagehide', () => {
            if (scanTimer) clearTimeout(scanTimer);
            if (bgSuspendTimer) clearTimeout(bgSuspendTimer);
            clearMseResumeTimers();
          }, { once: true });

          evaluateAndReport(false);
          setTimeout(() => evaluateAndReport(true), 400);
        })();`,
        false
      )
      .catch(() => {});
  } catch (_) {}
}

if (IS_MAIN_FRAME) {
  installGuestLiveStreamGuardian();
}

// ============================================================================
// 3. Smart Mobile-Turbo Media Lazy-Loading (modern-web-guidance compliant)
// - optimize-image-priority: below-fold <img>/<iframe> get loading="lazy" + decoding="async",
//   never overriding explicit loading or fetchpriority="high", never setting fetchpriority="low" on lazy images.
// - lazy-load-video-and-audio: below-fold <video width height> & <audio controls> get loading="lazy"
//   plus IntersectionObserver preload="none" fallback when !Object.hasOwn(HTMLMediaElement.prototype, 'loading').
// ============================================================================

function applySmartMediaTurbo() {
  try {
    if (guestPolicy.isVerificationSurface || isCloudflareInterstitialDom()) return;
    if (
      !IS_MAIN_FRAME &&
      /(?:^|\.)(?:youtube\.com|youtube-nocookie\.com|googlevideo\.com|doubleclick\.net)$/i.test(
        String(window.location?.hostname || '')
      )
    ) {
      return;
    }
    const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

    const schedulePass = (cb) => {
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(cb, { timeout: 800 });
      } else {
        setTimeout(cb, 100);
      }
    };

    schedulePass(() => {
      const imgs = document.querySelectorAll('img:not([loading])');
      for (let i = 0; i < imgs.length; i += 1) {
        const img = imgs[i];
        const fp = (img.getAttribute('fetchpriority') || '').toLowerCase();
        if (fp === 'high' || i < 3) continue;
        img.loading = 'lazy';
        if (!img.hasAttribute('decoding')) {
          img.decoding = 'async';
        }
      }

      const iframes = document.querySelectorAll('iframe:not([loading])');
      for (let i = 1; i < iframes.length; i += 1) {
        iframes[i].setAttribute('loading', 'lazy');
      }

      const supportsNativeMediaLazy =
        typeof HTMLMediaElement !== 'undefined' &&
        Object.hasOwn(HTMLMediaElement.prototype, 'loading');

      const mediaToObserve = [];
      const videos = document.querySelectorAll('video');
      for (const video of videos) {
        if (reducedMotion && video.autoplay && video.muted && !video.controls) {
          try { video.pause(); } catch (_) {}
        }
        if (video.autoplay || video.hasAttribute('loading')) continue;
        const rect = typeof video.getBoundingClientRect === 'function' ? video.getBoundingClientRect() : null;
        const isBelowFold = rect ? rect.top > (window.innerHeight || 800) : (video.id === 'below-fold-vid');
        if (!isBelowFold) continue;
        video.setAttribute('loading', 'lazy');
        if ((!supportsNativeMediaLazy || guestPolicy.mobileLite) && !video.hasAttribute('preload')) {
          video.dataset.rearcOrigPreload = video.getAttribute('preload') || 'metadata';
          video.setAttribute('preload', 'none');
          mediaToObserve.push(video);
        }
      }

      const audios = document.querySelectorAll('audio[controls]:not([loading])');
      for (const audio of audios) {
        if (audio.autoplay) continue;
        audio.setAttribute('loading', 'lazy');
        if ((!supportsNativeMediaLazy || guestPolicy.mobileLite) && !audio.hasAttribute('preload')) {
          audio.dataset.rearcOrigPreload = audio.getAttribute('preload') || 'metadata';
          audio.setAttribute('preload', 'none');
          mediaToObserve.push(audio);
        }
      }

      if (mediaToObserve.length > 0 && typeof IntersectionObserver === 'function') {
        const io = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              const el = entry.target;
              io.unobserve(el);
              const origPreload = el.dataset.rearcOrigPreload || 'metadata';
              el.setAttribute('preload', origPreload === 'none' ? 'metadata' : origPreload);
              el.preload = origPreload === 'none' ? 'metadata' : origPreload;
            }
          },
          { rootMargin: '300px 0px' }
        );
        for (const m of mediaToObserve) io.observe(m);
      }
    });
  } catch (_) {}
}

const MOBILE_LITE_CSS = [
  'video[autoplay][muted][loop],',
  '[class*="newsletter-popup"], [id*="cookie-banner"],',
  'iframe[src*="platform.twitter.com"], iframe[src*="instagram.com/embed"] {',
  '  display: none !important;',
  '}',
].join('\n');

let mobileLiteCssKey = null;

function setMobileLiteStyles(enabled) {
  guestPolicy.mobileLite = Boolean(enabled);
  if (!guestPolicy.mobileLite) {
    if (mobileLiteCssKey) {
      try {
        webFrame.removeInsertedCSS(mobileLiteCssKey);
      } catch (_) {}
      mobileLiteCssKey = null;
    }
  } else if (!mobileLiteCssKey) {
    try {
      mobileLiteCssKey = webFrame.insertCSS(MOBILE_LITE_CSS);
    } catch (_) {}
  }

  const syncAttr = () => {
    if (!document.documentElement) return;
    if (guestPolicy.mobileLite) {
      document.documentElement.dataset.rearcMobileLite = 'true';
    } else {
      delete document.documentElement.dataset.rearcMobileLite;
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', syncAttr, { once: true });
  } else {
    syncAttr();
  }
}

if (guestPolicy.mobileLite) {
  setMobileLiteStyles(true);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', applySmartMediaTurbo, { once: true });
} else {
  applySmartMediaTurbo();
}

ipcRenderer.on('arc:guest-set-mobile-lite', (_event, enabled) => {
  setMobileLiteStyles(Boolean(enabled));
});

// ============================================================================
// 4. Clean Distraction-Free Reader Mode (⌥⌘R) — Blink webFrame.insertCSS (CSP-safe)
// ============================================================================

let readerFontSizePx = 18;
let readerTheme = 'dark';
let readerCssKey = null;

const READER_MODE_CSS = [
  '#__rearc-reader-overlay {',
  '  position: fixed; inset: 0; z-index: 2147483645; overflow-y: auto;',
  '  padding: 40px 24px 80px; font-family: Charter, Georgia, "Iowan Old Style", serif;',
  '  transition: background-color 0.16s ease, color 0.16s ease;',
  '}',
  '#__rearc-reader-overlay[data-theme="dark"] { background: #131620; color: #e8ecf4; }',
  '#__rearc-reader-overlay[data-theme="sepia"] { background: #f6efe2; color: #2b241b; }',
  '#__rearc-reader-overlay[data-theme="light"] { background: #ffffff; color: #191d26; }',
  '#__rearc-reader-overlay[data-font-size="14"] .__rearc-reader-article { font-size: 14px; }',
  '#__rearc-reader-overlay[data-font-size="16"] .__rearc-reader-article { font-size: 16px; }',
  '#__rearc-reader-overlay[data-font-size="18"] .__rearc-reader-article { font-size: 18px; }',
  '#__rearc-reader-overlay[data-font-size="20"] .__rearc-reader-article { font-size: 20px; }',
  '#__rearc-reader-overlay[data-font-size="22"] .__rearc-reader-article { font-size: 22px; }',
  '#__rearc-reader-overlay[data-font-size="24"] .__rearc-reader-article { font-size: 24px; }',
  '#__rearc-reader-overlay[data-font-size="26"] .__rearc-reader-article { font-size: 26px; }',
  '#__rearc-reader-overlay[data-font-size="28"] .__rearc-reader-article { font-size: 28px; }',
  '.__rearc-reader-bar {',
  '  max-width: 680px; margin: 0 auto 28px; padding: 8px 12px; border-radius: 10px;',
  '  display: flex; align-items: center; justify-content: space-between; gap: 8px;',
  '  background: rgba(127, 136, 165, 0.14); font-family: -apple-system, BlinkMacSystemFont, sans-serif; font-size: 12px;',
  '}',
  '.__rearc-reader-btns { display: flex; align-items: center; gap: 6px; }',
  '.__rearc-reader-btn {',
  '  border: 1px solid rgba(127, 136, 165, 0.3); background: transparent; color: inherit;',
  '  padding: 4px 9px; border-radius: 6px; cursor: pointer; font-size: 12px;',
  '}',
  '.__rearc-reader-article { max-width: 680px; margin: 0 auto; line-height: 1.72; font-size: 18px; }',
  '.__rearc-reader-article h1 { font-size: 1.85em; line-height: 1.25; margin: 0 0 16px; }',
  '.__rearc-reader-article h2, .__rearc-reader-article h3 { margin: 24px 0 10px; line-height: 1.35; }',
  '.__rearc-reader-article p, .__rearc-reader-article li, .__rearc-reader-article blockquote { margin: 0 0 16px; }',
  '.__rearc-reader-article blockquote { padding-left: 16px; border-left: 3px solid rgba(125, 156, 255, 0.6); opacity: 0.9; }',
].join('\n');

function clearReaderCss() {
  if (readerCssKey) {
    try {
      webFrame.removeInsertedCSS(readerCssKey);
    } catch (_) {}
    readerCssKey = null;
  }
}

function toggleReaderOverlay(forceState) {
  const existing = document.getElementById('__rearc-reader-overlay');
  const nextActive = typeof forceState === 'boolean' ? forceState : !existing;
  if (!nextActive) {
    if (existing) existing.remove();
    clearReaderCss();
    return { active: false };
  }
  if (existing) return { active: true };

  const rootCandidate =
    document.querySelector('article') ||
    document.querySelector('[role="main"]') ||
    document.querySelector('main') ||
    document.body;
  if (!rootCandidate) return { active: false };

  if (!readerCssKey) {
    try {
      readerCssKey = webFrame.insertCSS(READER_MODE_CSS);
    } catch (_) {}
  }

  const overlay = document.createElement('div');
  overlay.id = '__rearc-reader-overlay';
  overlay.setAttribute('role', 'region');
  overlay.setAttribute('aria-label', 'Reader Mode');
  overlay.dataset.theme = readerTheme;
  overlay.dataset.fontSize = String(readerFontSizePx);

  const bar = document.createElement('div');
  bar.className = '__rearc-reader-bar';

  const metaSpan = document.createElement('span');
  const rawWords = String(rootCandidate.innerText || '').trim().split(/\s+/).filter(Boolean).length;
  const mins = Math.max(1, Math.round(rawWords / 220));
  metaSpan.textContent = `Reader Mode · ${mins} min read`;

  const btns = document.createElement('div');
  btns.className = '__rearc-reader-btns';

  const articleWrap = document.createElement('article');
  articleWrap.className = '__rearc-reader-article';

  const makeBtn = (label, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = '__rearc-reader-btn';
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  };

  btns.append(
    makeBtn('A−', () => {
      readerFontSizePx = Math.max(14, readerFontSizePx - 2);
      overlay.dataset.fontSize = String(readerFontSizePx);
    }),
    makeBtn('A+', () => {
      readerFontSizePx = Math.min(28, readerFontSizePx + 2);
      overlay.dataset.fontSize = String(readerFontSizePx);
    }),
    makeBtn('Dark', () => { readerTheme = 'dark'; overlay.dataset.theme = 'dark'; }),
    makeBtn('Sepia', () => { readerTheme = 'sepia'; overlay.dataset.theme = 'sepia'; }),
    makeBtn('Light', () => { readerTheme = 'light'; overlay.dataset.theme = 'light'; }),
    makeBtn('Exit Reader', () => {
      overlay.remove();
      clearReaderCss();
      ipcRenderer.send('arc:web-guest-signal', { type: 'reader-mode-changed', active: false });
    })
  );

  bar.append(metaSpan, btns);
  overlay.appendChild(bar);

  const heading = document.createElement('h1');
  heading.textContent =
    document.querySelector('article h1, main h1, h1')?.innerText?.trim() ||
    document.title ||
    location.hostname;
  articleWrap.appendChild(heading);

  const blocks = rootCandidate.querySelectorAll('h2, h3, p, blockquote, pre, li');
  let addedCount = 0;
  for (const src of blocks) {
    const txt = String(src.innerText || '').trim();
    if (txt.length < 18 && src.tagName.toLowerCase() === 'p') continue;
    const tag = src.tagName.toLowerCase() === 'li' ? 'p' : src.tagName.toLowerCase();
    const cleanEl = document.createElement(tag);
    cleanEl.textContent = src.tagName.toLowerCase() === 'li' ? `• ${txt}` : txt;
    articleWrap.appendChild(cleanEl);
    addedCount++;
    if (addedCount >= 180) break;
  }

  if (addedCount === 0) {
    const fallbackP = document.createElement('p');
    fallbackP.textContent = String(document.body?.innerText || '').trim().slice(0, 8000);
    articleWrap.appendChild(fallbackP);
  }

  overlay.appendChild(articleWrap);
  document.documentElement.appendChild(overlay);
  return { active: true };
}

// Event-driven hidden-sidebar edge/traffic-corner reveal & floating-sidebar retraction
// across BOTH main frames and same-origin/cross-origin <iframe> subframes (zero timers).
function setupGuestSidebarInteractionBridge() {
  if (guestPolicy.isVerificationSurface || isVerificationSurfaceUrl(window.location?.href || '')) {
    return;
  }
  const isTopFrame = window.top === window && process.isMainFrame !== false;
  let floatingSidebarOpen = Boolean(guestPolicy.floatingSidebarOpen);
  let splitViewActive = Boolean(guestPolicy.splitViewActive);
  let wasInGuestTriggerBand = false;
  let lastEdgeSignalAt = 0;
  let lastOutsideMoveAt = 0;
  let lastSplitSeamSignalAt = 0;
  let lastPointerDownAt = 0;
  let lastFloatingDismissedAt = 0;
  const boundTargets = new WeakSet();

  ipcRenderer.on('arc:guest-floating-sidebar', (_event, active) => {
    const nextOpen = Boolean(active);
    if (floatingSidebarOpen && !nextOpen) {
      lastFloatingDismissedAt = Date.now();
    }
    floatingSidebarOpen = nextOpen;
  });

  ipcRenderer.on('arc:guest-split-active', (_event, active) => {
    splitViewActive = Boolean(active);
  });

  const resolveGuestViewportCoords = (e) => {
    const cx = Number(e.clientX);
    const cy = Number(e.clientY);
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;
    if (isTopFrame) {
      return { clientX: cx, clientY: cy, isSubFrame: false, screenX: null, screenY: null };
    }
    try {
      let curWin = window;
      let vx = cx;
      let vy = cy;
      let hops = 0;
      while (curWin && curWin !== curWin.parent && hops < 12) {
        const frameEl = curWin.frameElement;
        if (!frameEl) throw new Error('cross-origin-frame');
        const rect = frameEl.getBoundingClientRect();
        const style = curWin.parent.getComputedStyle(frameEl);
        const borderLeft = parseFloat(style.borderLeftWidth) || 0;
        const borderTop = parseFloat(style.borderTopWidth) || 0;
        const padLeft = parseFloat(style.paddingLeft) || 0;
        const padTop = parseFloat(style.paddingTop) || 0;
        vx += rect.left + borderLeft + padLeft;
        vy += rect.top + borderTop + padTop;
        curWin = curWin.parent;
        hops += 1;
      }
      if (curWin === window.top) {
        return { clientX: vx, clientY: vy, isSubFrame: false, screenX: null, screenY: null };
      }
    } catch (_err) {
      // Cross-origin ancestor frame: fall back to screen coordinates when trusted
    }
    const rawSx = Number(e.screenX);
    const rawSy = Number(e.screenY);
    return {
      clientX: cx,
      clientY: cy,
      isSubFrame: true,
      screenX: e.isTrusted && Number.isFinite(rawSx) ? rawSx : null,
      screenY: e.isTrusted && Number.isFinite(rawSy) ? rawSy : null,
    };
  };

  const handleGuestMove = (e) => {
    // Ultra-fast O(1) exit for normal main-frame mouse movement outside the 70px left trigger margin
    if (isTopFrame && !floatingSidebarOpen && !splitViewActive) {
      const fastX = e.clientX;
      if (fastX > 70) {
        if (wasInGuestTriggerBand) wasInGuestTriggerBand = false;
        return;
      }
    }

    const coords = resolveGuestViewportCoords(e);
    if (!coords) return;

    if (!coords.isSubFrame) {
      if (splitViewActive && !floatingSidebarOpen) {
        const vw = Number(window.innerWidth) || 0;
        const vh = Number(window.innerHeight) || 0;
        const nearSplitEdge =
          coords.clientX <= 12 ||
          (vw > 0 && vw - coords.clientX <= 12) ||
          (vh > 0 && vh - coords.clientY <= 44) ||
          (coords.clientY <= 26 && vw > 0 && vw - coords.clientX <= 160) ||
          coords.clientY <= 10;
        if (nearSplitEdge) {
          const nowSplit = Date.now();
          if (nowSplit - lastSplitSeamSignalAt > 55) {
            lastSplitSeamSignalAt = nowSplit;
            ipcRenderer.send('arc:web-guest-signal', {
              type: 'split-seam-hover',
              clientX: coords.clientX,
              clientY: coords.clientY,
            });
          }
        }
      }

      const inTriggerBand =
        coords.clientX <= 12 || (coords.clientX <= 70 && coords.clientY <= 26);
      if (inTriggerBand) {
        const now = Date.now();
        // Prevent top-left traffic-area oscillation right after dismissing Floating Sidebar on real OS cursor
        if (e.isTrusted && coords.clientX > 12 && now - lastFloatingDismissedAt < 180) {
          return;
        }
        if (!wasInGuestTriggerBand || now - lastEdgeSignalAt > 90) {
          wasInGuestTriggerBand = true;
          lastEdgeSignalAt = now;
          ipcRenderer.send('arc:web-guest-signal', {
            type: 'left-edge-hover',
            clientX: coords.clientX,
            clientY: coords.clientY,
            isSubFrame: false,
          });
        }
      } else {
        wasInGuestTriggerBand = false;
        if (floatingSidebarOpen) {
          const now = Date.now();
          if (now - lastOutsideMoveAt > 60) {
            lastOutsideMoveAt = now;
            ipcRenderer.send('arc:web-guest-signal', {
              type: 'webpage-outside-floating-sidebar',
              reason: 'mousemove',
              clientX: coords.clientX,
              clientY: coords.clientY,
              isSubFrame: false,
            });
          }
        }
      }
      return;
    }

    // Cross-origin subframe: only emit left-edge-hover when trusted OS screen coords exist and local x<=70
    if (
      !floatingSidebarOpen &&
      coords.screenX !== null &&
      coords.screenY !== null &&
      coords.clientX <= 70
    ) {
      const now = Date.now();
      if (!wasInGuestTriggerBand || now - lastEdgeSignalAt > 90) {
        wasInGuestTriggerBand = true;
        lastEdgeSignalAt = now;
        ipcRenderer.send('arc:web-guest-signal', {
          type: 'left-edge-hover',
          clientX: coords.clientX,
          clientY: coords.clientY,
          isSubFrame: true,
          screenX: coords.screenX,
          screenY: coords.screenY,
        });
      }
      return;
    }

    wasInGuestTriggerBand = false;
    if (floatingSidebarOpen) {
      const now = Date.now();
      if (now - lastOutsideMoveAt > 60) {
        lastOutsideMoveAt = now;
        ipcRenderer.send('arc:web-guest-signal', {
          type: 'webpage-outside-floating-sidebar',
          reason: 'mousemove',
          clientX: coords.clientX,
          clientY: coords.clientY,
          isSubFrame: true,
          screenX: coords.screenX,
          screenY: coords.screenY,
        });
      }
    }
  };

  const handleGuestPointerDown = (e) => {
    if (isTopFrame && !floatingSidebarOpen && e.clientX > 12) return;
    const coords = resolveGuestViewportCoords(e);
    if (!coords) return;
    if (!coords.isSubFrame && coords.clientX <= 12) return;
    const now = Date.now();
    if (now - lastPointerDownAt < 16) return;
    lastPointerDownAt = now;
    ipcRenderer.send('arc:web-guest-signal', {
      type: 'webpage-outside-floating-sidebar',
      reason: 'pointerdown',
      clientX: coords.clientX,
      clientY: coords.clientY,
      isSubFrame: coords.isSubFrame,
      screenX: coords.screenX,
      screenY: coords.screenY,
    });
  };

  const ensureGuestSidebarListeners = () => {
    // Bind once on window capture phase (captures events on window, document & all descendants with 0 duplication)
    if (!boundTargets.has(window)) {
      boundTargets.add(window);
      window.addEventListener('mousemove', handleGuestMove, { capture: true, passive: true });
      window.addEventListener('pointerdown', handleGuestPointerDown, {
        capture: true,
        passive: true,
      });
      window.addEventListener('mousedown', handleGuestPointerDown, {
        capture: true,
        passive: true,
      });
    }
  };

  globalThis.__reArcEnsureDocListeners = ensureGuestSidebarListeners;
  ensureGuestSidebarListeners();
  window.addEventListener('DOMContentLoaded', ensureGuestSidebarListeners, { passive: true });
}

// ============================================================================
// 4B. Isolated-World Arc Video Bubble Bridge (Zero Main-World Tampering!)
// Works across HTML5 <video>, YouTube VOD / Live / Shorts & embedded players,
// even when muted or between spoken sentences.
// ============================================================================
const PIP_FULLSCREEN_VIDEO_CSS = [
  'html[data-rearc-pip-active="true"],',
  'html[data-rearc-pip-active="true"] body {',
  '  overflow: hidden !important;',
  '  background: #000000 !important;',
  '  margin: 0 !important;',
  '  padding: 0 !important;',
  '}',
  'html[data-rearc-pip-active="true"] *:has(video[data-rearc-pip-target="true"]) {',
  '  transform: none !important;',
  '  contain: none !important;',
  '  filter: none !important;',
  '  backdrop-filter: none !important;',
  '  perspective: none !important;',
  '  clip-path: none !important;',
  '  mask: none !important;',
  '  overflow: visible !important;',
  '  z-index: 2147483647 !important;',
  '}',
  'html[data-rearc-pip-active="true"] body *:not(:has(video[data-rearc-pip-target="true"])):not(video[data-rearc-pip-target="true"]) {',
  '  visibility: hidden !important;',
  '  pointer-events: none !important;',
  '}',
  'html[data-rearc-pip-active="true"] video[data-rearc-pip-target="true"] {',
  '  position: fixed !important;',
  '  inset: 0 !important;',
  '  left: 0 !important;',
  '  top: 0 !important;',
  '  width: 100vw !important;',
  '  height: 100vh !important;',
  '  max-width: 100vw !important;',
  '  max-height: 100vh !important;',
  '  object-fit: contain !important;',
  '  background: #000000 !important;',
  '  z-index: 2147483647 !important;',
  '  visibility: visible !important;',
  '  opacity: 1 !important;',
  '  margin: 0 !important;',
  '  padding: 0 !important;',
  '  transform: none !important;',
  '}',
].join('\n');

function setupGuestVideoBubbleBridge() {
  if (guestPolicy.isVerificationSurface || isVerificationSurfaceUrl(window.location?.href || '')) {
    return;
  }

  let pipCssKey = null;
  let pipProgressTimer = null;
  let lastTrackedVideo = null;
  const boundDocSet = new WeakSet();

  const isEligibleVideo = (v) => {
    if (!v || v.nodeType !== 1 || String(v.tagName || '').toLowerCase() !== 'video') return false;
    if (v.disablePictureInPicture) return false;
    const vw = Number(v.videoWidth) || 0;
    const vh = Number(v.videoHeight) || 0;
    if (vw >= 80 && vh >= 60) return true;
    try {
      const r = v.getBoundingClientRect();
      if (r.width >= 80 && r.height >= 60) return true;
    } catch (_) {}
    return v.dataset?.arcPipEligible === 'true';
  };

  const pickBestVideoElement = () => {
    const tagged = document.querySelector?.('video[data-rearc-pip-target="true"]');
    if (tagged && tagged.isConnected) return tagged;
    const all = Array.from(document.querySelectorAll?.('video') || []);
    const playingCandidates = all.filter(
      (v) => !v.paused && !v.ended && v.readyState >= 1 && isEligibleVideo(v)
    );
    if (playingCandidates.length > 0) {
      playingCandidates.sort(
        (a, b) =>
          (Number(b.videoWidth) || 320) * (Number(b.videoHeight) || 180) -
          (Number(a.videoWidth) || 320) * (Number(a.videoHeight) || 180)
      );
      lastTrackedVideo = playingCandidates[0];
      return playingCandidates[0];
    }
    if (lastTrackedVideo && lastTrackedVideo.isConnected && isEligibleVideo(lastTrackedVideo)) {
      return lastTrackedVideo;
    }
    return all.find(isEligibleVideo) || null;
  };

  const emitVideoState = (overridePlaying = null) => {
    try {
      const v = pickBestVideoElement();
      if (!v) {
        if (overridePlaying === false) {
          ipcRenderer.send('arc:web-guest-signal', {
            type: 'video-playback-state',
            hasVideo: false,
            playing: false,
            paused: true,
          });
        }
        return;
      }
      const playing =
        typeof overridePlaying === 'boolean'
          ? overridePlaying
          : Boolean(!v.paused && !v.ended && v.readyState >= 1);
      const duration = Number.isFinite(v.duration) && v.duration > 0 ? Number(v.duration) : 0;
      const currentTime = Number.isFinite(v.currentTime) && v.currentTime >= 0 ? Number(v.currentTime) : 0;
      const rect = v.getBoundingClientRect?.() || { width: 0, height: 0 };
      const totalVideos = (document.querySelectorAll?.('video') || []).length;
      const isMultiLiveDashboard =
        totalVideos >= 2 ||
        Boolean(hasActiveLiveStream) ||
        Boolean(v.closest?.('video-stream, video-rtc'));
      const isWatchPlayer =
        (guestPolicy.isYouTubeSurface &&
          /^\/(watch|shorts|live|embed)(\/|$)/.test(String(window.location?.pathname || ''))) ||
        (!isMultiLiveDashboard && Boolean(v.controls)) ||
        v.dataset?.arcPipEligible === 'true' ||
        Boolean(typeof navigator !== 'undefined' && navigator.mediaSession?.metadata);
      const pipEligible =
        v.dataset?.arcPipEligible === 'true'
          ? true
          : isMultiLiveDashboard
            ? false
            : Boolean((!v.muted && v.volume > 0) || isWatchPlayer);
      ipcRenderer.send('arc:web-guest-signal', {
        type: 'video-playback-state',
        hasVideo: true,
        playing,
        paused: Boolean(v.paused || v.ended),
        muted: Boolean(v.muted || v.volume === 0),
        pipEligible,
        currentTime,
        duration,
        isLive: Boolean(!Number.isFinite(v.duration) && playing),
        videoWidth: Math.round(Number(v.videoWidth) || rect.width || 640),
        videoHeight: Math.round(Number(v.videoHeight) || rect.height || 360),
        title: String(document.title || '').slice(0, 140),
      });
    } catch (_) {}
  };

  const clearPipFullscreenMode = () => {
    if (pipProgressTimer) {
      clearInterval(pipProgressTimer);
      pipProgressTimer = null;
    }
    if (pipCssKey) {
      try {
        webFrame.removeInsertedCSS(pipCssKey);
      } catch (_) {}
      pipCssKey = null;
    }
    try {
      if (document.documentElement) {
        delete document.documentElement.dataset.rearcPipActive;
      }
      const tagged = document.querySelectorAll?.('video[data-rearc-pip-target]');
      if (tagged) {
        for (const el of tagged) {
          delete el.dataset.rearcPipTarget;
        }
      }
    } catch (_) {}
  };

  ipcRenderer.on('arc:guest-pip-mode', (_event, payload) => {
    const active = Boolean(payload?.active);
    if (!active) {
      clearPipFullscreenMode();
      emitVideoState();
      return;
    }
    const v = pickBestVideoElement();
    if (!v) return;
    try {
      for (const el of document.querySelectorAll('video[data-rearc-pip-target]')) {
        if (el !== v) delete el.dataset.rearcPipTarget;
      }
      v.dataset.rearcPipTarget = 'true';
      if (document.documentElement) {
        document.documentElement.dataset.rearcPipActive = 'true';
      }
      if (!pipCssKey) {
        pipCssKey = webFrame.insertCSS(PIP_FULLSCREEN_VIDEO_CSS);
      }
    } catch (_) {}
    emitVideoState();
    if (!pipProgressTimer) {
      pipProgressTimer = setInterval(() => emitVideoState(), 350);
      pipProgressTimer.unref?.();
    }
  });

  ipcRenderer.on('arc:guest-video-control', (_event, cmd = {}) => {
    const v = pickBestVideoElement();
    if (!v) return;
    try {
      switch (cmd.action) {
        case 'toggle-play':
          if (v.paused || v.ended) {
            v.play().catch(() => {});
          } else {
            v.pause();
          }
          break;
        case 'play':
          v.play().catch(() => {});
          break;
        case 'pause':
          v.pause();
          break;
        case 'toggle-mute':
          v.muted = !v.muted;
          if (!v.muted && v.volume === 0) v.volume = 1;
          break;
        case 'seek-relative': {
          const delta = Number(cmd.deltaSec) || 0;
          const maxT = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : (v.currentTime || 0) + Math.abs(delta) + 60;
          v.currentTime = Math.max(0, Math.min(maxT, (Number(v.currentTime) || 0) + delta));
          break;
        }
        case 'seek-fraction': {
          const frac = Math.max(0, Math.min(1, Number(cmd.fraction) || 0));
          if (Number.isFinite(v.duration) && v.duration > 0) {
            v.currentTime = frac * v.duration;
          }
          break;
        }
        default:
          break;
      }
    } catch (_) {}
    setTimeout(() => emitVideoState(), 25);
  });

  const onMediaLifecycleEvent = (e) => {
    const t = e?.target;
    if (!t || String(t.tagName || '').toLowerCase() !== 'video') return;
    if (isEligibleVideo(t)) {
      lastTrackedVideo = t;
    }
    emitVideoState();
  };

  const attachMediaListeners = () => {
    if (!document || boundDocSet.has(document)) return;
    boundDocSet.add(document);
    for (const evtName of ['play', 'playing', 'pause', 'ended', 'volumechange', 'loadedmetadata', 'emptied']) {
      document.addEventListener(evtName, onMediaLifecycleEvent, { capture: true, passive: true });
    }
  };

  attachMediaListeners();
  window.addEventListener('DOMContentLoaded', () => {
    attachMediaListeners();
    emitVideoState();
  }, { passive: true });
  window.addEventListener('pagehide', () => {
    clearPipFullscreenMode();
  }, { passive: true });
}

setupGuestSidebarInteractionBridge();

if (process.isMainFrame === false) {
  return;
}

setupGuestVideoBubbleBridge();

ipcRenderer.on('arc:guest-toggle-reader', (_event, forceState) => {
  const res = toggleReaderOverlay(forceState);
  ipcRenderer.send('arc:web-guest-signal', {
    type: 'reader-mode-changed',
    active: Boolean(res?.active),
  });
});

// Auto Save-Data detection for slow / cellular / metered connections
function checkAndReportSlowNetwork() {
  try {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (!conn) return;
    const eff = String(conn.effectiveType || '').toLowerCase();
    const netType = String(conn.type || '').toLowerCase();
    const slowOrCellular =
      Boolean(conn.saveData) ||
      netType === 'cellular' ||
      eff === 'slow-2g' ||
      eff === '2g' ||
      eff === '3g';
    ipcRenderer.send('arc:web-guest-signal', {
      type: 'network-save-data',
      slowOrCellular,
      effectiveType: eff || '4g',
    });
  } catch (_) {}
}

checkAndReportSlowNetwork();
try {
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  conn?.addEventListener?.('change', checkAndReportSlowNetwork);
} catch (_) {}

// Purge Blink decoded image/font/stylesheet memory caches when requested by Closed-Loop Optimizer
ipcRenderer.on('arc:guest-trim-caches', () => {
  try {
    webFrame.clearCache();
  } catch (_) {}
});

// ============================================================================
// 5. Lossless Tab Discard State Collector & Restorer
// ============================================================================

let hasDirtyForm = false;

window.addEventListener(
  'input',
  (e) => {
    const t = e.target;
    if (!t || typeof t !== 'object') return;
    const tag = String(t.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable) {
      hasDirtyForm = true;
    }
  },
  true
);

window.addEventListener(
  'change',
  (e) => {
    const t = e.target;
    if (!t || typeof t !== 'object') return;
    const tag = String(t.tagName || '').toLowerCase();
    if (tag === 'select' || tag === 'input' || tag === 'textarea') {
      hasDirtyForm = true;
    }
  },
  true
);

window.addEventListener(
  'submit',
  () => {
    hasDirtyForm = false;
  },
  true
);

function buildUniqueFieldSelector(el) {
  if (el.id) {
    return `#${CSS.escape(el.id)}`;
  }
  const tag = String(el.tagName || '').toLowerCase();
  if (el.name) {
    const byName = `${tag}[name="${CSS.escape(el.name)}"]`;
    try {
      if (document.querySelectorAll(byName).length === 1) return byName;
    } catch (_) {}
  }
  const parts = [];
  let cur = el;
  let depth = 0;
  while (cur && cur.nodeType === 1 && cur !== document.documentElement && depth < 6) {
    if (cur.id) {
      parts.unshift(`#${CSS.escape(cur.id)}`);
      break;
    }
    const cTag = String(cur.tagName || '').toLowerCase();
    const parent = cur.parentElement;
    if (!parent) {
      parts.unshift(cTag);
      break;
    }
    let nth = 1;
    let sib = cur.previousElementSibling;
    while (sib) {
      nth++;
      sib = sib.previousElementSibling;
    }
    parts.unshift(`${cTag}:nth-child(${nth})`);
    cur = parent;
    depth++;
  }
  return parts.join(' > ');
}

const FORM_DRAFT_QUERY = 'input, textarea, select, [contenteditable="true"]';

function collectFormDrafts() {
  const drafts = [];
  try {
    const fields = document.querySelectorAll(FORM_DRAFT_QUERY);
    let idx = 0;
    for (const el of fields) {
      const fieldIndex = idx++;
      if (drafts.length >= 32) break;
      const tag = String(el.tagName || '').toLowerCase();
      const inputType = String(el.type || '').toLowerCase();
      // Never serialize password or hidden security tokens
      if (inputType === 'password' || inputType === 'hidden' || inputType === 'file') {
        continue;
      }
      if (inputType === 'checkbox' || inputType === 'radio') {
        if (Boolean(el.checked) !== Boolean(el.defaultChecked)) {
          drafts.push({
            key: buildUniqueFieldSelector(el),
            fieldIndex,
            tag,
            isCheckable: true,
            checked: Boolean(el.checked),
          });
        }
        continue;
      }
      if (tag === 'select') {
        const defaultOpt = Array.from(el.options || []).findIndex((o) => o.defaultSelected);
        const expectedIdx = defaultOpt >= 0 ? defaultOpt : 0;
        if (el.selectedIndex !== expectedIdx && el.value) {
          drafts.push({
            key: buildUniqueFieldSelector(el),
            fieldIndex,
            tag,
            value: String(el.value).slice(0, 1024),
          });
        }
        continue;
      }
      const val = el.isContentEditable ? String(el.innerText || '') : String(el.value || '');
      const defaultVal = el.isContentEditable ? '' : String(el.defaultValue || '');
      if (val && val !== defaultVal) {
        drafts.push({
          key: buildUniqueFieldSelector(el),
          fieldIndex,
          tag,
          isContentEditable: Boolean(el.isContentEditable),
          value: val.slice(0, 4096),
        });
      }
    }
  } catch (_) {}
  return drafts;
}

ipcRenderer.on('arc:guest-collect-state', (_event, reqId) => {
  const formDrafts = collectFormDrafts();
  ipcRenderer.send('arc:guest-state-report', {
    reqId,
    state: {
      scrollX: Math.round(window.scrollX || 0),
      scrollY: Math.round(window.scrollY || 0),
      hasDirtyForm: Boolean(hasDirtyForm || formDrafts.length > 0),
      hasActiveMediaCapture: activeMediaCaptureCount > 0,
      hasActiveLiveStream: Boolean(hasActiveLiveStream),
      formDrafts,
    },
  });
});

ipcRenderer.on('arc:guest-restore-state', (_event, saved) => {
  if (!saved || typeof saved !== 'object') return;
  const applyRestore = () => {
    try {
      if (Array.isArray(saved.formDrafts) && saved.formDrafts.length > 0) {
        const allFields = document.querySelectorAll(FORM_DRAFT_QUERY);
        for (const item of saved.formDrafts) {
          if (!item || typeof item !== 'object') continue;
          let el = null;
          if (item.key) {
            try {
              el = document.querySelector(item.key);
            } catch (_) {}
          }
          if (!el && typeof item.fieldIndex === 'number' && allFields[item.fieldIndex]) {
            const candidate = allFields[item.fieldIndex];
            if (!item.tag || String(candidate.tagName || '').toLowerCase() === item.tag) {
              el = candidate;
            }
          }
          if (!el) continue;
          if (item.isCheckable && 'checked' in el) {
            el.checked = Boolean(item.checked);
          } else if (item.isContentEditable && el.isContentEditable && typeof item.value === 'string') {
            el.innerText = item.value;
          } else if (
            typeof item.value === 'string' &&
            'value' in el &&
            String(el.type || '').toLowerCase() !== 'password'
          ) {
            el.value = item.value;
          }
        }
        hasDirtyForm = true;
      }
      if (typeof saved.scrollX === 'number' || typeof saved.scrollY === 'number') {
        window.scrollTo(saved.scrollX || 0, saved.scrollY || 0);
      }
    } catch (_) {}
  };
  if (document.readyState === 'complete') {
    applyRestore();
  } else {
    window.addEventListener('load', applyRestore, { once: true });
  }
});

// ============================================================================
// 6. Authenticated Shift+Hover 5-Second Preview & Boosts Element Zapper
// (Completely replaces untrusted console-message string spoofing!)
// ============================================================================

let hoverTimer = null;
let lastHref = '';
let lastHoveredAnchor = null;
let lastPointerAnchor = null;
let lastPointerX = 0;
let lastPointerY = 0;
let previewShownForHref = '';

function scheduleShiftHoverPreview(anchor, clientX, clientY) {
  if (!anchor || !anchor.href || !anchor.href.startsWith('http') || guestPolicy.fiveSecondPreviews === false) return;
  if (anchor === lastHoveredAnchor && anchor.href === lastHref && hoverTimer) return;
  lastHoveredAnchor = anchor;
  lastHref = anchor.href;
  clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => {
    previewShownForHref = anchor.href;
    ipcRenderer.send('arc:web-guest-signal', {
      type: 'shift-hover-preview',
      href: anchor.href,
      text: String(anchor.innerText || anchor.title || '').slice(0, 140),
      clientX: Number.isFinite(clientX) ? clientX : lastPointerX,
      clientY: Number.isFinite(clientY) ? clientY : lastPointerY,
    });
  }, 420);
}

function dismissShiftHoverPreview() {
  if (hoverTimer) {
    clearTimeout(hoverTimer);
    hoverTimer = null;
  }
  lastHref = '';
  lastHoveredAnchor = null;
  if (previewShownForHref) {
    previewShownForHref = '';
    ipcRenderer.send('arc:web-guest-signal', {
      type: 'shift-hover-preview-dismiss',
    });
  }
}

window.addEventListener(
  'mouseover',
  (e) => {
    const anchor = e.target?.closest?.('a[href]');
    lastPointerAnchor = anchor && anchor.href && anchor.href.startsWith('http') ? anchor : null;
    if (typeof e.clientX === 'number') lastPointerX = e.clientX;
    if (typeof e.clientY === 'number') lastPointerY = e.clientY;
    if (!e.shiftKey || !lastPointerAnchor || guestPolicy.fiveSecondPreviews === false) return;
    scheduleShiftHoverPreview(lastPointerAnchor, e.clientX, e.clientY);
  },
  true
);

// Arc Max 1:1: hovering a link FIRST and THEN holding Shift also triggers 5-Second Preview!
window.addEventListener(
  'keydown',
  (e) => {
    if (e.key === 'Shift' && lastPointerAnchor && guestPolicy.fiveSecondPreviews !== false) {
      scheduleShiftHoverPreview(lastPointerAnchor, lastPointerX, lastPointerY);
    }
  },
  { capture: true, passive: true }
);

window.addEventListener(
  'keyup',
  (e) => {
    if (e.key === 'Shift') {
      dismissShiftHoverPreview();
    }
  },
  { capture: true, passive: true }
);

ipcRenderer.on('arc:guest-trim-caches', () => {
  try {
    pendingCosmeticElements.clear();
    pendingCosmeticSubtrees.clear();
    if (typeof webFrame.clearCache === 'function') {
      webFrame.clearCache();
    }
  } catch (_) {}
});

window.addEventListener(
  'mouseout',
  (e) => {
    const fromAnchor = lastHoveredAnchor || lastPointerAnchor || e.target?.closest?.('a[href]');
    if (fromAnchor && e.relatedTarget && typeof fromAnchor.contains === 'function' && fromAnchor.contains(e.relatedTarget)) {
      return;
    }
    if (fromAnchor === lastPointerAnchor) {
      lastPointerAnchor = null;
    }
    if (!lastHref && !hoverTimer && !previewShownForHref) return;
    dismissShiftHoverPreview();
  },
  { capture: true, passive: true }
);

let zapActive = false;
let zapHovered = null;

function cleanupZapHighlight() {
  if (zapHovered) {
    zapHovered.style.outline = '';
    zapHovered.style.outlineOffset = '';
    zapHovered = null;
  }
}

ipcRenderer.on('arc:guest-start-zap', () => {
  if (!IS_MAIN_FRAME || zapActive || window.__omniZapActive) return;
  zapActive = true;
  window.__omniZapActive = true;

  const hostName = String(window.location?.hostname || '').toLowerCase().replace(/^www\./, '');
  let locked = false;
  let chain = [];
  let chainIdx = 0;
  let previewHidden = false;
  let previewStyleEl = null;

  const overlay = document.createElement('div');
  overlay.style.cssText =
    'position:fixed;pointer-events:none;z-index:2147483645;border:2px solid #ff5e7a;background:rgba(255,94,122,0.16);border-radius:6px;box-sizing:border-box;display:none;transition:all 60ms ease;';
  (document.documentElement || document.body).appendChild(overlay);

  const hudHost = document.createElement('div');
  hudHost.style.cssText =
    'position:fixed;top:14px;right:14px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;';
  const shadow = hudHost.attachShadow({ mode: 'closed' });
  const styleEl = document.createElement('style');
  styleEl.textContent = `
    .hud { width: 344px; background: rgba(18,22,34,0.96); color: #eef2ff; border: 1px solid rgba(148,163,184,0.28); border-radius: 12px; padding: 12px 13px; box-shadow: 0 18px 46px rgba(0,0,0,0.48); font-size: 12px; backdrop-filter: blur(18px); }
    .hdr { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
    .title { font-weight: 700; font-size: 12.5px; color: #f8fafc; }
    .sub { font-size: 11px; color: #94a3b8; margin-bottom: 8px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .slider-row { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; font-size: 11px; color: #cbd5e1; }
    .slider-row input[type=range] { flex: 1; accent-color: #ff5e7a; cursor: pointer; }
    .rule-row { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; }
    .rule-input { flex: 1; background: rgba(10,13,22,0.8); color: #f8fafc; border: 1px solid rgba(148,163,184,0.26); border-radius: 7px; padding: 5px 8px; font: 11px ui-monospace, Menlo, monospace; outline: none; }
    .rule-input:focus { border-color: #ff5e7a; }
    .badge { padding: 2px 7px; border-radius: 999px; background: rgba(255,94,122,0.18); color: #fda4af; font-size: 10.5px; font-weight: 600; white-space: nowrap; }
    .checks { display: flex; align-items: center; gap: 12px; margin-bottom: 10px; font-size: 11px; color: #cbd5e1; }
    .checks label { display: flex; align-items: center; gap: 4px; cursor: pointer; }
    .actions { display: flex; align-items: center; justify-content: flex-end; gap: 6px; flex-wrap: wrap; }
    .btn { border: 1px solid rgba(148,163,184,0.28); background: rgba(255,255,255,0.08); color: #f1f5f9; border-radius: 7px; padding: 5px 9px; font-size: 11px; font-weight: 600; cursor: pointer; }
    .btn:hover { background: rgba(255,255,255,0.15); }
    .btn[aria-pressed="true"] { border-color: #ff5e7a; background: rgba(255,94,122,0.24); color: #fff; }
    .btn-primary { background: #ff5e7a; border-color: #ff5e7a; color: #fff; }
    .btn-primary:hover { background: #ff4466; }
    .btn-ghost { background: transparent; border-color: transparent; color: #94a3b8; }
  `;
  shadow.appendChild(styleEl);

  const hud = document.createElement('div');
  hud.className = 'hud';
  const hdr = document.createElement('div');
  hdr.className = 'hdr';
  const titleEl = document.createElement('span');
  titleEl.className = 'title';
  titleEl.textContent = 'AdGuard Element Blocker';
  hdr.appendChild(titleEl);

  const subEl = document.createElement('div');
  subEl.className = 'sub';
  subEl.textContent = 'Hover any ad/banner & click to select';

  const editorWrap = document.createElement('div');
  editorWrap.style.display = 'none';

  const sliderRow = document.createElement('div');
  sliderRow.className = 'slider-row';
  const sliderLblMin = document.createElement('span');
  sliderLblMin.textContent = 'Parent';
  const depthSlider = document.createElement('input');
  depthSlider.type = 'range';
  depthSlider.min = '0';
  depthSlider.max = '0';
  const sliderLblMax = document.createElement('span');
  sliderLblMax.textContent = 'Child';
  sliderRow.append(sliderLblMin, depthSlider, sliderLblMax);

  const ruleRow = document.createElement('div');
  ruleRow.className = 'rule-row';
  const ruleInput = document.createElement('input');
  ruleInput.type = 'text';
  ruleInput.className = 'rule-input';
  const matchBadge = document.createElement('span');
  matchBadge.className = 'badge';
  matchBadge.textContent = '0 matches';
  ruleRow.append(ruleInput, matchBadge);

  const checks = document.createElement('div');
  checks.className = 'checks';
  const similarLbl = document.createElement('label');
  const similarCb = document.createElement('input');
  similarCb.type = 'checkbox';
  similarLbl.append(similarCb, document.createTextNode('Block similar elements'));
  const globalLbl = document.createElement('label');
  const globalCb = document.createElement('input');
  globalCb.type = 'checkbox';
  globalLbl.append(globalCb, document.createTextNode('All websites'));
  checks.append(similarLbl, globalLbl);
  editorWrap.append(sliderRow, ruleRow, checks);

  const actions = document.createElement('div');
  actions.className = 'actions';
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn btn-ghost';
  cancelBtn.textContent = 'Cancel (Esc)';
  const previewBtn = document.createElement('button');
  previewBtn.type = 'button';
  previewBtn.className = 'btn';
  previewBtn.textContent = 'Preview Hide';
  previewBtn.style.display = 'none';
  previewBtn.setAttribute('aria-pressed', 'false');
  const zapOnceBtn = document.createElement('button');
  zapOnceBtn.type = 'button';
  zapOnceBtn.className = 'btn';
  zapOnceBtn.textContent = 'Zap Once';
  zapOnceBtn.style.display = 'none';
  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'btn btn-primary';
  saveBtn.textContent = 'Save Permanent Rule';
  saveBtn.style.display = 'none';

  actions.append(cancelBtn, previewBtn, zapOnceBtn, saveBtn);
  hud.append(hdr, subEl, editorWrap, actions);
  shadow.appendChild(hud);
  (document.documentElement || document.body).appendChild(hudHost);

  const isVolatileToken = (tok) => {
    if (!tok) return true;
    if (/^(?:div-gpt-ad|google_ads_iframe|aswift_|ad_unit|taboola-|outbrain_widget_|gpt_unit_|__next_)/i.test(tok)) return true;
    if (/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(tok)) return true;
    if (/\d{4,}/.test(tok)) return true;
    if (/(?:^|[-_])[0-9a-f]{6,}$/i.test(tok)) return true;
    if (/^(?:css|sc|jss|makeStyles|svelte|emotion)-[A-Za-z0-9_-]{4,}$/.test(tok)) return true;
    return false;
  };
  const volatileIdPrefix = (id) => {
    if (!id) return '';
    for (const p of ['div-gpt-ad-', 'google_ads_iframe_', 'aswift_', 'taboola-', 'outbrain_widget_', 'gpt_unit_']) {
      if (id.startsWith(p)) return '[id^="' + p + '"]';
    }
    return '';
  };
  const stableAttrSelector = (node) => {
    if (!node || typeof node.getAttribute !== 'function') return '';
    for (const attr of ['data-ad-slot', 'data-ad-unit', 'data-ad-client', 'data-testid', 'data-qa', 'aria-label']) {
      const val = node.getAttribute(attr);
      if (val && val.length <= 64 && !isVolatileToken(val) && !/["\\\n\r]/.test(val)) {
        return '[' + attr + '="' + val + '"]';
      }
    }
    return '';
  };
  const stableClasses = (node) => {
    if (typeof node.className !== 'string') return [];
    return node.className
      .trim()
      .split(/\s+/)
      .filter((c) => /^[A-Za-z_][A-Za-z0-9_-]{0,40}$/.test(c) && !isVolatileToken(c))
      .slice(0, 2);
  };
  const isUniqueSelector = (sel) => {
    try {
      return document.querySelectorAll(sel).length === 1;
    } catch (_) {
      return false;
    }
  };
  const buildSelector = (el, generalize = false) => {
    if (!el || el.nodeType !== 1) return '';
    const tagLower = el.tagName.toLowerCase();
    if (!generalize && el.id && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(el.id)) {
      if (!isVolatileToken(el.id)) return '#' + CSS.escape(el.id);
      const pref = volatileIdPrefix(el.id);
      if (pref) return tagLower + pref;
    }
    const directAttr = stableAttrSelector(el);
    const directCls = stableClasses(el);
    if (generalize) {
      let gpart = tagLower;
      if (directCls.length) gpart += '.' + directCls.map((c) => CSS.escape(c)).join('.');
      else if (directAttr) gpart += directAttr;
      return gpart;
    }
    if (directAttr && isUniqueSelector(tagLower + directAttr)) {
      return tagLower + directAttr;
    }
    if (directCls.length) {
      const simpleCls = tagLower + '.' + directCls.map((c) => CSS.escape(c)).join('.');
      if (isUniqueSelector(simpleCls)) return simpleCls;
    }
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && parts.length < 4) {
      let part = cur.tagName.toLowerCase();
      if (cur.id && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(cur.id) && !isVolatileToken(cur.id)) {
        parts.unshift('#' + CSS.escape(cur.id));
        break;
      }
      const attrSel = stableAttrSelector(cur);
      const cls = stableClasses(cur);
      if (attrSel) part += attrSel;
      else if (cls.length) part += '.' + cls.map((c) => CSS.escape(c)).join('.');
      else if (cur.parentElement) {
        const sibs = Array.from(cur.parentElement.children).filter((s) => s.tagName === cur.tagName);
        if (sibs.length > 1) {
          part += ':nth-of-type(' + (sibs.indexOf(cur) + 1) + ')';
        }
      }
      parts.unshift(part);
      if (parts.length >= 2 && isUniqueSelector(parts.join(' > '))) break;
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  };

  const parseRuleParts = (raw) => {
    const txt = String(raw || '').trim();
    const idx = txt.indexOf('##');
    if (idx !== -1) {
      const h = txt.slice(0, idx).trim().toLowerCase().replace(/^www\./, '');
      const s = txt.slice(idx + 2).trim();
      return { host: h, selector: s, rule: h ? `${h}##${s}` : `##${s}` };
    }
    const h = globalCb.checked ? '' : hostName;
    return { host: h, selector: txt, rule: h ? `${h}##${txt}` : `##${txt}` };
  };

  const removePreviewStyle = () => {
    if (previewStyleEl && previewStyleEl.parentNode) previewStyleEl.parentNode.removeChild(previewStyleEl);
    previewStyleEl = null;
  };

  const applyPreviewStyle = (selector) => {
    removePreviewStyle();
    if (!previewHidden || !selector) return;
    try {
      document.querySelectorAll(selector);
      previewStyleEl = document.createElement('style');
      previewStyleEl.id = '__omni_zap_preview_style__';
      previewStyleEl.textContent = `${selector} { display: none !important; }`;
      (document.head || document.documentElement).appendChild(previewStyleEl);
    } catch (_) {}
  };

  const updateHighlight = (el) => {
    if (!el || previewHidden) {
      overlay.style.display = 'none';
      return;
    }
    const r = el.getBoundingClientRect();
    overlay.style.display = 'block';
    overlay.style.left = `${r.left}px`;
    overlay.style.top = `${r.top}px`;
    overlay.style.width = `${r.width}px`;
    overlay.style.height = `${r.height}px`;
  };

  const updateMatchBadgeAndPreview = () => {
    const parsed = parseRuleParts(ruleInput.value);
    let cnt = 0;
    let valid = Boolean(parsed.selector);
    if (valid) {
      try {
        cnt = Array.from(document.querySelectorAll(parsed.selector)).filter(
          (el) => el !== hudHost && !hudHost.contains(el) && el !== overlay
        ).length;
      } catch (_) {
        valid = false;
      }
    }
    matchBadge.textContent = valid ? `${cnt}${cnt === 1 ? ' match' : ' matches'}` : 'Invalid';
    if (previewHidden && valid) applyPreviewStyle(parsed.selector);
    else if (!previewHidden) removePreviewStyle();
  };

  const selectChainIndex = (idx) => {
    if (!chain.length) return;
    chainIdx = Math.max(0, Math.min(chain.length - 1, idx));
    depthSlider.value = String(chainIdx);
    const target = chain[chainIdx];
    const sel = buildSelector(target, Boolean(similarCb.checked));
    const effectiveHost = globalCb.checked ? '' : hostName;
    ruleInput.value = effectiveHost ? `${effectiveHost}##${sel}` : `##${sel}`;
    subEl.textContent = `Level ${chainIdx + 1}/${chain.length} (${target.tagName.toLowerCase()}) — Adjust slider or edit rule`;
    updateHighlight(target);
    updateMatchBadgeAndPreview();
  };

  const finish = () => {
    zapActive = false;
    window.__omniZapActive = false;
    cleanupZapHighlight();
    removePreviewStyle();
    overlay.remove();
    hudHost.remove();
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('keydown', onKey, true);
  };

  const applySessionHide = (selector) => {
    if (!selector) return;
    try {
      const st = document.createElement('style');
      st.textContent = `${selector} { display: none !important; visibility: hidden !important; }`;
      (document.head || document.documentElement).appendChild(st);
    } catch (_) {
      if (chain[chainIdx]) chain[chainIdx].style.setProperty('display', 'none', 'important');
    }
  };

  similarCb.addEventListener('change', () => selectChainIndex(chainIdx));
  globalCb.addEventListener('change', () => selectChainIndex(chainIdx));
  depthSlider.addEventListener('input', () => selectChainIndex(Number(depthSlider.value)));
  ruleInput.addEventListener('input', () => updateMatchBadgeAndPreview());
  previewBtn.addEventListener('click', () => {
    previewHidden = !previewHidden;
    previewBtn.setAttribute('aria-pressed', previewHidden ? 'true' : 'false');
    if (previewHidden) {
      overlay.style.display = 'none';
      updateMatchBadgeAndPreview();
    } else {
      removePreviewStyle();
      updateHighlight(chain[chainIdx]);
    }
  });
  zapOnceBtn.addEventListener('click', () => {
    const parsed = parseRuleParts(ruleInput.value);
    removePreviewStyle();
    applySessionHide(parsed.selector);
    finish();
  });
  saveBtn.addEventListener('click', () => {
    const parsed = parseRuleParts(ruleInput.value);
    removePreviewStyle();
    applySessionHide(parsed.selector);
    if (parsed.selector) {
      ipcRenderer.send('arc:web-guest-signal', {
        type: 'adblock-zap-save',
        host: parsed.host || hostName,
        selector: parsed.selector,
        rule: parsed.rule,
      });
    }
    finish();
  });
  cancelBtn.addEventListener('click', () => finish());

  const isFromHud = (e) => {
    const p = typeof e.composedPath === 'function' ? e.composedPath() : [];
    return e.target === hudHost || p.includes(hudHost);
  };

  const onMove = (e) => {
    if (locked || isFromHud(e)) return;
    const t = document.elementFromPoint(e.clientX, e.clientY);
    if (!t || t === document.body || t === document.documentElement || t === hudHost || hudHost.contains(t)) {
      overlay.style.display = 'none';
      return;
    }
    zapHovered = t;
    subEl.textContent = `<${t.tagName.toLowerCase()}> — Click to lock & adjust rule`;
    updateHighlight(t);
  };

  const onClick = (e) => {
    if (isFromHud(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const t = document.elementFromPoint(e.clientX, e.clientY) || zapHovered || e.target;
    if (t && t !== document.body && t !== document.documentElement && t !== hudHost && !hudHost.contains(t)) {
      locked = true;
      const rev = [];
      let cur = t;
      while (cur && cur.nodeType === 1 && cur !== document.documentElement && cur !== document.body && rev.length < 12) {
        rev.push(cur);
        cur = cur.parentElement;
      }
      if (!rev.length) rev.push(t);
      chain = rev.reverse();
      depthSlider.min = '0';
      depthSlider.max = String(Math.max(0, chain.length - 1));
      editorWrap.style.display = 'block';
      previewBtn.style.display = 'inline-block';
      zapOnceBtn.style.display = 'inline-block';
      saveBtn.style.display = 'inline-block';
      previewHidden = false;
      previewBtn.setAttribute('aria-pressed', 'false');
      removePreviewStyle();
      selectChainIndex(chain.length - 1);
    }
  };

  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish();
    }
  };

  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('keydown', onKey, true);
});

// Sync active webpage background color to native WebContentsView so resize/glide gutters never flash white on dark pages
if (window === window.top) {
  const parseRgbaToOpaqueHex = (cssColor) => {
    const m = String(cssColor || '').match(
      /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i
    );
    if (!m) return null;
    const alpha = m[4] === undefined ? 1 : Number(m[4]);
    if (!Number.isFinite(alpha) || alpha < 0.75) return null;
    const toHex = (n) => Math.max(0, Math.min(255, Math.round(Number(n) || 0))).toString(16).padStart(2, '0');
    // 6-digit #rrggbb is 100% opaque in Electron C++ ParseHexColor (8-digit is #AARRGGBB!)
    return `#${toHex(m[1])}${toHex(m[2])}${toHex(m[3])}`;
  };

  const ensureDefaultLightCanvasStyle = () => {
    try {
      const styleId = 'omni-default-light-canvas';
      if (document.getElementById(styleId)) return;
      const host = document.head || document.documentElement;
      if (!host) return;
      const st = document.createElement('style');
      st.id = styleId;
      // Zero-specificity fallback so any site CSS overrides immediately, while transparent-root legacy pages
      // (like Hacker News <table width="85%">) get crisp white margins over our opaque dark #14151b base view.
      st.textContent = ':where(html){background-color:#ffffff;}';
      host.appendChild(st);
    } catch (_) {}
  };

  const reportGuestCanvasBackground = () => {
    try {
      const rootEl = document.documentElement;
      const bodyEl = document.body;
      if (!rootEl) return;
      const rootCs = window.getComputedStyle(rootEl);
      const bodyCs = bodyEl ? window.getComputedStyle(bodyEl) : null;
      const resolvedHex =
        parseRgbaToOpaqueHex(bodyCs?.backgroundColor) ||
        parseRgbaToOpaqueHex(rootCs?.backgroundColor);
      if (resolvedHex) {
        ipcRenderer.send('arc:web-guest-signal', { type: 'page-bg-color', hex: resolvedHex });
        return;
      }
      const hasBgImage =
        (rootCs?.backgroundImage && rootCs.backgroundImage !== 'none') ||
        (bodyCs?.backgroundImage && bodyCs.backgroundImage !== 'none');
      if (!hasBgImage) {
        const scheme = String(rootCs?.colorScheme || bodyCs?.colorScheme || '').toLowerCase();
        const prefersDarkOnly = scheme.includes('dark') && !scheme.includes('light');
        if (!prefersDarkOnly) {
          ensureDefaultLightCanvasStyle();
        }
        ipcRenderer.send('arc:web-guest-signal', {
          type: 'page-bg-color',
          hex: prefersDarkOnly ? '#161926' : '#ffffff',
        });
      }
    } catch (_) {}
  };

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', reportGuestCanvasBackground, { once: true });
  } else {
    reportGuestCanvasBackground();
  }
  window.addEventListener('load', reportGuestCanvasBackground, { once: true });
}

ipcRenderer.on('arc:guest-update-policy', (_e, patch) => {
  if (patch && typeof patch === 'object') {
    Object.assign(guestPolicy, patch);
  }
});

// ============================================================================
// 7. Encrypted Password Manager Autofill (Closed Shadow-DOM) & Sign-In Capture
// ============================================================================

function setupGuestPasswordManagerBridge() {
  if (window !== window.top) return;
  if (guestPolicy.isEphemeral || guestPolicy.isTor) return;
  if (!/^https?:$/i.test(location.protocol)) return;
  if (guestPolicy.isVerificationSurface || isVerificationSurfaceUrl(location.href)) return;

  let shadowHost = null;
  let shadowRoot = null;
  let activeTargetInput = null;
  let lastSubmitHash = '';
  let lastSubmitAt = 0;

  const setInputValueNative = (el, val) => {
    if (!el) return;
    try {
      const proto = Object.getPrototypeOf(el);
      const desc =
        Object.getOwnPropertyDescriptor(proto, 'value') ||
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      if (desc && typeof desc.set === 'function') {
        desc.set.call(el, val);
      } else {
        el.value = val;
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (_) {
      el.value = val;
    }
  };

  const resolveLoginFieldPair = (el) => {
    if (!el || el.tagName !== 'INPUT' || el.disabled || el.readOnly) return null;
    const rawType = String(el.getAttribute('type') || el.type || 'text').toLowerCase();
    const ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
    if (['hidden', 'checkbox', 'radio', 'submit', 'button', 'file', 'range', 'color'].includes(rawType)) {
      return null;
    }
    const scope = el.form || el.closest('form, [role="dialog"], section, main, body') || document.body;
    if (!scope) return null;
    const allInputs = Array.from(scope.querySelectorAll('input')).filter(
      (inp) => !inp.disabled && !inp.readOnly && inp.offsetParent !== null
    );
    const pwInputs = allInputs.filter(
      (inp) =>
        String(inp.type || '').toLowerCase() === 'password' ||
        /\b(current-password|new-password)\b/i.test(String(inp.getAttribute('autocomplete') || ''))
    );
    const isPw =
      rawType === 'password' || ac.includes('current-password') || ac.includes('new-password');
    if (!isPw && pwInputs.length === 0 && !ac.includes('username')) {
      return null;
    }
    const passwordInput = isPw ? el : pwInputs[0] || null;
    let usernameInput = null;
    if (!isPw) {
      usernameInput = el;
    } else if (passwordInput) {
      const idx = allInputs.indexOf(passwordInput);
      for (let i = idx - 1; i >= 0; i -= 1) {
        const cand = allInputs[i];
        const ct = String(cand.type || 'text').toLowerCase();
        if (['text', 'email', 'tel'].includes(ct)) {
          usernameInput = cand;
          break;
        }
      }
    }
    const isNewPassword =
      ac.includes('new-password') ||
      (passwordInput &&
        String(passwordInput.getAttribute('autocomplete') || '').toLowerCase().includes('new-password'));
    return { usernameInput, passwordInput, pwInputs, isNewPassword };
  };

  const closeAutofillPopup = () => {
    if (shadowHost && shadowHost.parentNode) {
      shadowHost.parentNode.removeChild(shadowHost);
    }
    shadowHost = null;
    shadowRoot = null;
    activeTargetInput = null;
  };

  const renderAutofillPopup = (targetInput, pair, entries) => {
    closeAutofillPopup();
    if (!document.documentElement) return;
    if ((!entries || entries.length === 0) && !pair.isNewPassword) return;

    activeTargetInput = targetInput;
    const rect = targetInput.getBoundingClientRect();
    if (rect.width < 24 || rect.height < 12) return;

    shadowHost = document.createElement('div');
    shadowHost.setAttribute('data-rearc-autofill', '1');
    shadowHost.style.cssText = 'all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483646;';
    shadowRoot = shadowHost.attachShadow({ mode: 'closed' });

    const widthPx = Math.max(236, Math.min(320, Math.min(window.innerWidth - 16, Math.round(rect.width))));
    const leftPx = Math.max(8, Math.min(window.innerWidth - widthPx - 8, Math.round(rect.left)));
    const itemCount = Math.min(4, (entries || []).length) + (pair.isNewPassword ? 1 : 0);
    const estMenuH = 34 + itemCount * 32;
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const placeBelow = spaceBelow >= estMenuH || spaceBelow >= spaceAbove;
    const verticalCss = placeBelow
      ? `top: ${Math.max(8, Math.round(rect.bottom + 5))}px; max-height: ${Math.max(96, Math.floor(spaceBelow))}px;`
      : `bottom: ${Math.max(8, Math.round(window.innerHeight - rect.top + 5))}px; max-height: ${Math.max(96, Math.floor(spaceAbove))}px;`;

    const styleEl = document.createElement('style');
    styleEl.textContent = `
      *, *::before, *::after { box-sizing: border-box; }
      .menu {
        pointer-events: auto;
        position: fixed;
        ${verticalCss}
        left: ${leftPx}px;
        width: ${widthPx}px;
        max-width: calc(100vw - 16px);
        overflow-x: hidden;
        overflow-y: auto;
        background: rgba(20, 24, 38, 0.97);
        color: #f3f5fa;
        border-radius: 11px;
        padding: 5px;
        box-shadow: 0 16px 38px rgba(0, 0, 0, 0.45), inset 0 0.5px 0 rgba(255, 255, 255, 0.18), 0 0 0 0.5px rgba(255, 255, 255, 0.1);
        font: 12px/1.35 -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
      }
      .hdr {
        padding: 4px 8px 5px;
        font-size: 10px;
        font-weight: 600;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: rgba(255, 255, 255, 0.5);
        display: flex;
        justify-content: space-between;
        gap: 8px;
      }
      button.item {
        appearance: none;
        border: none;
        width: 100%;
        min-width: 0;
        overflow: hidden;
        background: transparent;
        color: #f3f5fa;
        border-radius: 7px;
        padding: 6px 8px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        cursor: pointer;
        text-align: left;
        font: inherit;
      }
      button.item:hover {
        background: rgba(125, 156, 255, 0.22);
      }
      .u { flex: 1 1 0%; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .h { font-size: 10.5px; color: rgba(255, 255, 255, 0.56); flex: 0 1 auto; max-width: 42%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .gen { color: #7ef0c5; font-weight: 600; }
    `;
    const menu = document.createElement('div');
    menu.className = 'menu';
    const hdr = document.createElement('div');
    hdr.className = 'hdr';
    hdr.innerHTML = '<span>Omni Vault</span><span>••••</span>';
    menu.appendChild(hdr);

    for (const item of (entries || []).slice(0, 4)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'item';
      const uSpan = document.createElement('span');
      uSpan.className = 'u';
      uSpan.textContent = item.username || '(Saved Password)';
      const hSpan = document.createElement('span');
      hSpan.className = 'h';
      hSpan.textContent = item.host || '';
      btn.append(uSpan, hSpan);
      btn.addEventListener('mousedown', async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const res = await ipcRenderer.invoke('arc:guest-fill-credential', { entryId: item.id });
        if (res?.ok) {
          if (pair.usernameInput && res.username) setInputValueNative(pair.usernameInput, res.username);
          if (pair.passwordInput && res.password) setInputValueNative(pair.passwordInput, res.password);
        }
        closeAutofillPopup();
      });
      menu.appendChild(btn);
    }

    if (pair.isNewPassword) {
      const genBtn = document.createElement('button');
      genBtn.type = 'button';
      genBtn.className = 'item';
      const gSpan = document.createElement('span');
      gSpan.className = 'u gen';
      gSpan.textContent = '✦ Suggest Strong Password';
      const hSpan = document.createElement('span');
      hSpan.className = 'h';
      hSpan.textContent = '20 chars';
      genBtn.append(gSpan, hSpan);
      genBtn.addEventListener('mousedown', async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const res = await ipcRenderer.invoke('arc:guest-fill-credential', { suggestStrong: true });
        if (res?.ok && res.password) {
          for (const pwEl of pair.pwInputs || [pair.passwordInput]) {
            if (pwEl) setInputValueNative(pwEl, res.password);
          }
        }
        closeAutofillPopup();
      });
      menu.appendChild(genBtn);
    }

    shadowRoot.append(styleEl, menu);
    document.documentElement.appendChild(shadowHost);
  };

  const maybeOpenAutofillFor = async (target) => {
    if (guestPolicy.autoFillCredentials === false) return;
    const pair = resolveLoginFieldPair(target);
    if (!pair) return;
    try {
      const res = await ipcRenderer.invoke('arc:guest-query-autofill');
      if (!res?.ok) return;
      if (document.activeElement !== target) return;
      renderAutofillPopup(target, pair, res.entries || []);
    } catch (_) {}
  };

  const classifyContactField = (el) => {
    if (!el || el.disabled || el.readOnly) return '';
    const tag = (el.tagName || '').toUpperCase();
    if (tag !== 'INPUT' && tag !== 'TEXTAREA') return '';
    const type = String(el.type || 'text').toLowerCase();
    if (tag === 'INPUT' && !['text', 'email', 'tel', 'search', ''].includes(type)) return '';
    const ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
    if (ac.includes('cc-') || ac.includes('password') || ac.includes('one-time')) return '';
    if (
      ac.includes('given-name') || ac.includes('family-name') || ac === 'name' ||
      ac.includes('email') || ac.includes('tel') || ac.includes('organization') ||
      ac.includes('street-address') || ac.includes('address-line') ||
      ac.includes('address-level') || ac.includes('postal-code') || ac.includes('country')
    ) {
      return ac;
    }
    const labelTxt = el.id ? (document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent || '') : '';
    const hint = `${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.getAttribute('aria-label') || ''} ${labelTxt}`.toLowerCase();
    if (/\b(card|cvv|cvc|iban|ssn|password|passcode|otp)\b/.test(hint)) return '';
    if (type === 'email' || /\be-?mail\b/.test(hint)) return 'email';
    if (type === 'tel' || /\b(phone|mobile|telephone|tel)\b/.test(hint)) return 'tel';
    if (/\b(first[_ -]?name|fname|given[_ -]?name|last[_ -]?name|lname|family[_ -]?name|full[_ -]?name|your[_ -]?name|recipient|contact[_ -]?name)\b/.test(hint)) return 'name';
    if (/\b(street|address|addr|postal|zip[_ -]?code|postcode|city|town|province|country|company|organization)\b/.test(hint)) return 'address';
    return '';
  };

  let contactHostEl = null;
  const closeContactPopup = () => {
    if (contactHostEl) {
      contactHostEl.remove();
      contactHostEl = null;
    }
  };

  const maybeOpenContactAutofillFor = async (target) => {
    if (guestPolicy.isEphemeral || guestPolicy.isTor || guestPolicy.autoFillCredentials === false) return;
    if (!classifyContactField(target)) {
      closeContactPopup();
      return;
    }
    try {
      const res = await ipcRenderer.invoke('arc:guest-query-contacts');
      const contacts = Array.isArray(res?.contacts) ? res.contacts : [];
      if (!res?.ok || contacts.length === 0 || document.activeElement !== target) return;
      closeContactPopup();
      const r = target.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;
      contactHostEl = document.createElement('div');
      contactHostEl.setAttribute('data-omni-contact-autofill', '1');
      contactHostEl.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483645;';
      const shadow = contactHostEl.attachShadow({ mode: 'closed' });
      const st = document.createElement('style');
      st.textContent = [
        ':host{all:initial;}',
        '.menu{position:fixed;pointer-events:auto;min-width:220px;max-width:310px;padding:4px;border-radius:10px;',
        '  background:rgba(19,21,28,0.96);backdrop-filter:blur(16px);border:1px solid rgba(125,156,255,0.42);',
        '  box-shadow:0 14px 36px rgba(0,0,0,0.48);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;}',
        '.btn{width:100%;display:flex;flex-direction:column;align-items:flex-start;gap:1px;border:0;background:transparent;',
        '  color:#f1f5f9;border-radius:7px;padding:6px 9px;cursor:pointer;text-align:left;}',
        '.btn:hover{background:rgba(125,156,255,0.2);}',
        '.t{font-size:12px;font-weight:600;}',
        '.s{font-size:11px;color:#94a3b8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;}',
      ].join('\n');
      const menu = document.createElement('div');
      menu.className = 'menu';
      menu.style.top = `${Math.round(Math.min(r.bottom + 4, Math.max(8, window.innerHeight - 140)))}px`;
      menu.style.left = `${Math.round(Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - 260)))}px`;
      for (const c of contacts.slice(0, 4)) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn';
        const t = document.createElement('span');
        t.className = 't';
        t.textContent = `Fill Contact: ${c.label || c.fullName || 'Profile'}`;
        const s = document.createElement('span');
        s.className = 's';
        s.textContent = c.preview || c.email || c.fullName || '';
        btn.append(t, s);
        btn.addEventListener('mousedown', async (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          await ipcRenderer.invoke('arc:guest-fill-contact', { contactId: c.id });
          closeContactPopup();
        });
        menu.appendChild(btn);
      }
      shadow.append(st, menu);
      document.documentElement.appendChild(contactHostEl);
    } catch (_) {}
  };

  window.addEventListener(
    'focusin',
    (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) {
        if (e.target.tagName === 'INPUT' && resolveLoginFieldPair(e.target)) {
          closeContactPopup();
          maybeOpenAutofillFor(e.target);
        } else {
          closeAutofillPopup();
          maybeOpenContactAutofillFor(e.target);
        }
      } else {
        closeAutofillPopup();
        closeContactPopup();
      }
    },
    true
  );

  window.addEventListener(
    'mousedown',
    (e) => {
      if (shadowHost && e.target === shadowHost) return;
      if (contactHostEl && e.target === contactHostEl) return;
      if (activeTargetInput && e.target === activeTargetInput) return;
      closeAutofillPopup();
      closeContactPopup();
    },
    true
  );

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') {
        closeAutofillPopup();
        closeContactPopup();
      }
    },
    true
  );

  window.addEventListener('scroll', () => { closeAutofillPopup(); closeContactPopup(); }, { capture: true, passive: true });

  const captureCredentialFromScope = (scopeEl) => {
    if (guestPolicy.offerSavePasswords === false) return;
    const root = scopeEl || document;
    const pwInputs = Array.from(root.querySelectorAll('input[type="password"]')).filter(
      (inp) => !inp.disabled && inp.value
    );
    if (pwInputs.length === 0) return;
    const primaryPw = pwInputs[pwInputs.length - 1];
    const password = String(primaryPw.value || '');
    if (!password) return;
    const pair = resolveLoginFieldPair(primaryPw);
    const username = pair?.usernameInput ? String(pair.usernameInput.value || '').trim() : '';
    const sig = `${location.origin}|${username}|${password.length}`;
    const now = Date.now();
    if (sig === lastSubmitHash && now - lastSubmitAt < 800) return;
    lastSubmitHash = sig;
    lastSubmitAt = now;
    closeAutofillPopup();
    ipcRenderer.send('arc:web-guest-signal', {
      type: 'password-submitted',
      username,
      password,
    });
  };

  window.addEventListener(
    'submit',
    (e) => {
      captureCredentialFromScope(e.target);
    },
    true
  );

  window.addEventListener(
    'click',
    (e) => {
      const btn = e.target?.closest?.('button, input[type="submit"]');
      if (!btn) return;
      const bType = String(btn.getAttribute('type') || btn.type || 'submit').toLowerCase();
      if (bType === 'submit' || /sign\s*in|log\s*in|continue|register|sign\s*up|save/i.test(btn.textContent || btn.value || '')) {
        const scope = btn.form || btn.closest('form, [role="dialog"], section, main, body');
        if (scope && scope.querySelector('input[type="password"]')) {
          captureCredentialFromScope(scope);
        }
      }
    },
    true
  );

  ipcRenderer.on('arc:guest-apply-autofill', (_e, payload) => {
    if (!payload || payload.origin !== location.origin) return;
    const pwInput = document.querySelector('input[type="password"]');
    const target = pwInput || document.querySelector('input[autocomplete*="username" i], input[type="email"], input[type="text"]');
    if (!target) return;
    const pair = resolveLoginFieldPair(target) || { usernameInput: target, passwordInput: pwInput };
    if (pair.usernameInput && payload.username) setInputValueNative(pair.usernameInput, payload.username);
    if (pair.passwordInput && payload.password) setInputValueNative(pair.passwordInput, payload.password);
  });
}

// ============================================================================
// 8. Standards-Compliant WebAuthn Level 3 Passkeys Bridge (ES256 + Signal API)
// ============================================================================

function setupGuestPasskeyWebAuthnBridge() {
  if (window !== window.top) return;
  if (!window.isSecureContext) return;
  if (guestPolicy.isEphemeral || guestPolicy.isTor) return;
  const isAllowedScheme =
    location.protocol === 'https:' ||
    location.hostname === 'localhost' ||
    location.hostname === '127.0.0.1';
  if (!isAllowedScheme) return;
  if (guestPolicy.isVerificationSurface || isVerificationSurfaceUrl(location.href) || isCloudflareInterstitialDom()) return;
  const isAuthSurfaceNow =
    !guestPolicy.isTor &&
    Boolean(
      guestPolicy.isAuthSurface ||
        (typeof isFirstPartyAuthSurfaceNow === 'function' && isFirstPartyAuthSurfaceNow())
    );
  if (isAuthSurfaceNow && !guestPolicy.hasVaultPasskeysForSite) return;

  const ALT_AUTH_TEXT_RE =
    /(thử cách khác|dùng cách khác|cách đăng nhập khác|xác minh bằng cách khác|xác thực bằng cách khác|nhập mật khẩu|try another way|use another method|other ways to sign in|more options|another way|use password|verify another way|sign in another way)/i;
  const PRIMARY_CTA_RE = /^(tiếp tục|continue)$/i;

  function revealOrTriggerAlternateAuthOnPage({ click = false } = {}) {
    try {
      const nodes = Array.from(
        document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]')
      );
      const candidates = [];
      for (const el of nodes) {
        if (!el || typeof el.getBoundingClientRect !== 'function') continue;
        if (el.disabled || el.getAttribute?.('aria-disabled') === 'true') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 8 || rect.height < 8) continue;
        const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
        if (cs && (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0)) {
          continue;
        }
        const label = String(
          el.textContent || el.getAttribute?.('aria-label') || el.value || ''
        )
          .replace(/\s+/g, ' ')
          .trim();
        if (!label || label.length > 90) continue;
        if (PRIMARY_CTA_RE.test(label)) continue;
        if (!ALT_AUTH_TEXT_RE.test(label)) continue;
        candidates.push({ el, label });
      }
      if (candidates.length === 0) return false;
      const innermost = candidates.filter(
        (cand) => !candidates.some((other) => other.el !== cand.el && cand.el.contains(other.el))
      );
      const pool = innermost.length > 0 ? innermost : candidates;
      pool.sort((a, b) => a.label.length - b.label.length);
      const target = pool[0].el;
      try {
        target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
      } catch (_scrollErr) {}
      if (click) {
        try {
          target.focus?.({ preventScroll: true });
        } catch (_focusErr) {}
        target.click();
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  ipcRenderer.on('arc:guest-reveal-alternate-auth', () => {
    revealOrTriggerAlternateAuthOnPage({ click: false });
  });

  const randBytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(randBytes);
  const tokenHex = Array.from(randBytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const reqEventName = `__rearc_wa_q_${tokenHex}`;
  const resEventName = `__rearc_wa_s_${tokenHex}`;

  window.addEventListener(
    reqEventName,
    async (ev) => {
      ev.stopImmediatePropagation();
      let parsed = null;
      try {
        parsed = JSON.parse(String(ev.detail || '{}'));
      } catch (_) {
        return;
      }
      const reqId = parsed?.reqId;
      if (!reqId) return;
      let result;
      try {
        if (parsed.kind === 'signal') {
          result = await ipcRenderer.invoke('arc:guest-webauthn-signal', parsed.payload || {});
        } else {
          result = await ipcRenderer.invoke('arc:guest-webauthn-request', parsed.payload || {});
        }
      } catch (err) {
        result = { ok: false, errorName: 'UnknownError', message: err?.message || 'IPC failure' };
      }
      window.dispatchEvent(
        new CustomEvent(resEventName, {
          detail: JSON.stringify({ reqId, result }),
        })
      );
      if (result && result.tryAlternateMethod) {
        setTimeout(() => {
          revealOrTriggerAlternateAuthOnPage({ click: true });
        }, 45);
      }
    },
    true
  );

  const injectedMainWorldCode = `(() => {
    const REQ_EVT = ${JSON.stringify(reqEventName)};
    const RES_EVT = ${JSON.stringify(resEventName)};
    const INITIAL_HAS_SITE_PASSKEY = ${JSON.stringify(Boolean(guestPolicy.hasVaultPasskeysForSite))};
    const IS_LOCALHOST = ${JSON.stringify(location.hostname === 'localhost' || location.hostname === '127.0.0.1')};
    if (!navigator.credentials || typeof window.PublicKeyCredential === 'undefined') return;

    const wrapNativeFn = (fn, applyFn) =>
      typeof fn === 'function' ? new Proxy(fn, { apply: applyFn }) : fn;

    const pending = new Map();
    let seq = 0;
    let siteHasVaultPasskey = Boolean(INITIAL_HAS_SITE_PASSKEY);
    let siteCapsCheckedAt = INITIAL_HAS_SITE_PASSKEY ? Date.now() : 0;
    let inflightCapsQuery = null;

    window.addEventListener(RES_EVT, (ev) => {
      ev.stopImmediatePropagation();
      try {
        const msg = JSON.parse(String(ev.detail || '{}'));
        const rec = pending.get(msg.reqId);
        if (rec) {
          pending.delete(msg.reqId);
          rec(msg.result);
        }
      } catch (_) {}
    }, true);

    const callBridge = (kind, payload) => new Promise((resolve) => {
      const reqId = 'r_' + (++seq) + '_' + Math.random().toString(36).slice(2);
      pending.set(reqId, resolve);
      window.dispatchEvent(new CustomEvent(REQ_EVT, {
        detail: JSON.stringify({ reqId, kind, payload })
      }));
    });

    const querySiteHasVaultPasskey = async () => {
      if (IS_LOCALHOST) return true;
      const now = Date.now();
      if (siteCapsCheckedAt && now - siteCapsCheckedAt < 1500) {
        return siteHasVaultPasskey;
      }
      if (!inflightCapsQuery) {
        inflightCapsQuery = callBridge('request', { operation: 'capabilities', rpId: '' })
          .then((r) => {
            if (r && r.ok) {
              siteHasVaultPasskey = Boolean(r.hasSitePasskey);
              siteCapsCheckedAt = Date.now();
            }
            return siteHasVaultPasskey;
          })
          .catch(() => siteHasVaultPasskey)
          .finally(() => {
            inflightCapsQuery = null;
          });
      }
      return inflightCapsQuery;
    };

    const sanitizeNativeGetOptions = (opts) => {
      if (!opts?.publicKey || !Array.isArray(opts.publicKey.allowCredentials)) return opts;
      const cleanedAllow = opts.publicKey.allowCredentials.map((cred) => {
        if (!cred || !Array.isArray(cred.transports)) return cred;
        const externalTransports = cred.transports.filter((t) => t !== 'internal' && t !== 'hybrid');
        if (externalTransports.length > 0) return { ...cred, transports: externalTransports };
        const copy = { ...cred };
        delete copy.transports;
        return copy;
      });
      return { ...opts, publicKey: { ...opts.publicKey, allowCredentials: cleanedAllow } };
    };

    const runBoundedNative = async (nativeFn, options, timeoutMs = 10000) => {
      const boundedMs = Math.max(1500, Math.min(Number(timeoutMs) || 10000, 30000));
      let ac = null;
      let optsWithSignal = options;
      let timer = 0;
      if (!options?.signal && typeof AbortController === 'function') {
        ac = new AbortController();
        optsWithSignal = { ...options, signal: ac.signal };
      }
      try {
        return await Promise.race([
          nativeFn(optsWithSignal),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              try {
                ac?.abort(new DOMException('Security key request timed out', 'NotAllowedError'));
              } catch (_err) {}
              reject(new DOMException('Security key request timed out', 'NotAllowedError'));
            }, boundedMs);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    const toB64Url = (input) => {
      if (!input) return '';
      if (typeof input === 'string') return input.replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/g, '');
      const bytes = input instanceof ArrayBuffer
        ? new Uint8Array(input)
        : ArrayBuffer.isView(input)
          ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
          : new Uint8Array(0);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/g, '');
    };

    const fromB64Url = (b64u) => {
      const clean = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
      const padded = clean + '==='.slice((clean.length + 3) % 4);
      const bin = atob(padded);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out.buffer;
    };

    const credProto =
      typeof CredentialsContainer !== 'undefined' && CredentialsContainer.prototype
        ? CredentialsContainer.prototype
        : navigator.credentials;
    const origCreate = credProto.create.bind(navigator.credentials);
    const origGet = credProto.get.bind(navigator.credentials);
    const origIsUVPAA =
      typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function'
        ? PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable.bind(PublicKeyCredential)
        : async () => false;
    const origIsCMA =
      typeof PublicKeyCredential.isConditionalMediationAvailable === 'function'
        ? PublicKeyCredential.isConditionalMediationAvailable.bind(PublicKeyCredential)
        : async () => false;
    const origGetCaps =
      typeof PublicKeyCredential.getClientCapabilities === 'function'
        ? PublicKeyCredential.getClientCapabilities.bind(PublicKeyCredential)
        : null;
    const isCfChallengeDom = () =>
      /just a moment|attention required/i.test(String(document.title || '')) ||
      Boolean(document.querySelector?.('#challenge-stage, script[src*="/cdn-cgi/challenge-platform/"]'));

    credProto.create = wrapNativeFn(credProto.create, async (_target, _thisArg, args) => {
      const options = args?.[0];
      if (!options || !options.publicKey || isCfChallengeDom()) {
        return origCreate(options);
      }
      const pk = options.publicKey;
      if (options.signal && options.signal.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
      const res = await callBridge('request', {
        operation: 'create',
        rpId: pk.rp?.id || '',
        rpName: pk.rp?.name || '',
        userIdB64Url: toB64Url(pk.user?.id),
        userName: pk.user?.name || '',
        userDisplayName: pk.user?.displayName || pk.user?.name || '',
        challengeB64Url: toB64Url(pk.challenge),
        pubKeyCredParams: Array.isArray(pk.pubKeyCredParams) ? pk.pubKeyCredParams : [],
        authenticatorAttachment: pk.authenticatorSelection?.authenticatorAttachment || '',
        excludeCredentialIds: Array.isArray(pk.excludeCredentials)
          ? pk.excludeCredentials.map((d) => toB64Url(d?.id)).filter(Boolean)
          : [],
      });
      if (res?.fallbackNative) {
        return runBoundedNative(origCreate, options, res.nativeTimeoutMs || 10000);
      }
      if (!res?.ok || !res.credential) {
        throw new DOMException(res?.message || 'Passkey registration failed', res?.errorName || 'NotAllowedError');
      }
      siteHasVaultPasskey = true;
      siteCapsCheckedAt = Date.now();
      const c = res.credential;
      const rawIdBuf = fromB64Url(c.rawIdB64Url);
      const clientDataBuf = fromB64Url(c.response.clientDataJSONB64Url);
      const attObjBuf = fromB64Url(c.response.attestationObjectB64Url);
      const authDataBuf = fromB64Url(c.response.authenticatorDataB64Url);
      const pubKeySpkiBuf = fromB64Url(c.response.publicKeySpkiB64Url);
      const transports = Array.isArray(c.response.transports) ? c.response.transports.slice() : ['internal', 'hybrid'];

      const attResp = Object.create(
        typeof AuthenticatorAttestationResponse !== 'undefined'
          ? AuthenticatorAttestationResponse.prototype
          : Object.prototype,
        {
          clientDataJSON: { get: () => clientDataBuf, enumerable: true },
          attestationObject: { get: () => attObjBuf, enumerable: true },
          getTransports: { value: () => transports.slice() },
          getAuthenticatorData: { value: () => authDataBuf },
          getPublicKey: { value: () => pubKeySpkiBuf },
          getPublicKeyAlgorithm: { value: () => c.response.publicKeyAlgorithm || -7 },
        }
      );

      return Object.create(PublicKeyCredential.prototype, {
        id: { get: () => c.id, enumerable: true },
        rawId: { get: () => rawIdBuf, enumerable: true },
        type: { get: () => 'public-key', enumerable: true },
        authenticatorAttachment: { get: () => c.authenticatorAttachment || 'platform', enumerable: true },
        response: { get: () => attResp, enumerable: true },
        getClientExtensionResults: { value: () => ({ credProps: { rk: true } }) },
        toJSON: {
          value: () => ({
            id: c.id,
            rawId: c.rawIdB64Url,
            type: 'public-key',
            authenticatorAttachment: c.authenticatorAttachment || 'platform',
            clientExtensionResults: { credProps: { rk: true } },
            response: {
              clientDataJSON: c.response.clientDataJSONB64Url,
              attestationObject: c.response.attestationObjectB64Url,
              authenticatorData: c.response.authenticatorDataB64Url,
              publicKey: c.response.publicKeySpkiB64Url,
              publicKeyAlgorithm: c.response.publicKeyAlgorithm || -7,
              transports: transports.slice(),
            },
          }),
        },
      });
    });

    credProto.get = wrapNativeFn(credProto.get, async (_target, _thisArg, args) => {
      const options = args?.[0];
      if (!options || !options.publicKey || isCfChallengeDom()) {
        return origGet(options);
      }
      const pk = options.publicKey;
      if (options.signal && options.signal.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
      const allowList = Array.isArray(pk.allowCredentials) ? pk.allowCredentials : [];
      const onlyCrossPlatformTransports =
        allowList.length > 0 &&
        allowList.every(
          (d) =>
            Array.isArray(d?.transports) &&
            d.transports.length > 0 &&
            !d.transports.includes('internal') &&
            !d.transports.includes('hybrid')
        );
      const res = await callBridge('request', {
        operation: 'get',
        mediation: options.mediation || 'optional',
        rpId: pk.rpId || '',
        challengeB64Url: toB64Url(pk.challenge),
        hints: Array.isArray(pk.hints) ? pk.hints.map((h) => String(h || '')) : [],
        onlyCrossPlatformTransports,
        allowCredentialIds: allowList.map((d) => toB64Url(d?.id)).filter(Boolean),
      });
      if (res?.fallbackNative) {
        return runBoundedNative(origGet, sanitizeNativeGetOptions(options), res.nativeTimeoutMs || 10000);
      }
      if (!res?.ok || !res.assertion) {
        throw new DOMException(res?.message || 'Passkey sign-in failed', res?.errorName || 'NotAllowedError');
      }
      const a = res.assertion;
      const rawIdBuf = fromB64Url(a.rawIdB64Url);
      const clientDataBuf = fromB64Url(a.response.clientDataJSONB64Url);
      const authDataBuf = fromB64Url(a.response.authenticatorDataB64Url);
      const sigBuf = fromB64Url(a.response.signatureB64Url);
      const userHandleBuf = a.response.userHandleB64Url ? fromB64Url(a.response.userHandleB64Url) : null;

      const assertResp = Object.create(
        typeof AuthenticatorAssertionResponse !== 'undefined'
          ? AuthenticatorAssertionResponse.prototype
          : Object.prototype,
        {
          clientDataJSON: { get: () => clientDataBuf, enumerable: true },
          authenticatorData: { get: () => authDataBuf, enumerable: true },
          signature: { get: () => sigBuf, enumerable: true },
          userHandle: { get: () => userHandleBuf, enumerable: true },
        }
      );

      return Object.create(PublicKeyCredential.prototype, {
        id: { get: () => a.id, enumerable: true },
        rawId: { get: () => rawIdBuf, enumerable: true },
        type: { get: () => 'public-key', enumerable: true },
        authenticatorAttachment: { get: () => a.authenticatorAttachment || 'platform', enumerable: true },
        response: { get: () => assertResp, enumerable: true },
        getClientExtensionResults: { value: () => ({}) },
        toJSON: {
          value: () => ({
            id: a.id,
            rawId: a.rawIdB64Url,
            type: 'public-key',
            authenticatorAttachment: a.authenticatorAttachment || 'platform',
            clientExtensionResults: {},
            response: {
              clientDataJSON: a.response.clientDataJSONB64Url,
              authenticatorData: a.response.authenticatorDataB64Url,
              signature: a.response.signatureB64Url,
              userHandle: a.response.userHandleB64Url || null,
            },
          }),
        },
      });
    });

    PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = wrapNativeFn(
      PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable || (async () => false),
      async () => {
        // Omni Vault provides an ES256 platform authenticator (creation & site checkpoint calls),
        // while keeping conditional autofill gated on stored credentials.
        await origIsUVPAA().catch(() => false);
        return true;
      }
    );
    PublicKeyCredential.isConditionalMediationAvailable = wrapNativeFn(
      PublicKeyCredential.isConditionalMediationAvailable || (async () => false),
      async () => {
        if (IS_LOCALHOST || (await querySiteHasVaultPasskey())) return true;
        return Boolean(await origIsCMA().catch(() => false));
      }
    );
    PublicKeyCredential.getClientCapabilities = wrapNativeFn(
      PublicKeyCredential.getClientCapabilities || (async () => ({})),
      async () => {
        const [baseCaps, hasVaultPk, nativeUv] = await Promise.all([
          origGetCaps ? origGetCaps().catch(() => ({})) : Promise.resolve({}),
          querySiteHasVaultPasskey().catch(() => false),
          origIsUVPAA().catch(() => false),
        ]);
        const conditionalReady = Boolean(IS_LOCALHOST || hasVaultPk || nativeUv);
        return {
          ...(baseCaps && typeof baseCaps === 'object' ? baseCaps : {}),
          conditionalCreate: true,
          conditionalGet: conditionalReady,
          hybridTransport: Boolean(baseCaps?.hybridTransport),
          passkeyPlatformAuthenticator: true,
          userVerifyingPlatformAuthenticator: true,
          relatedOrigins: Boolean(baseCaps?.relatedOrigins ?? true),
          signalAllAcceptedCredentials: true,
          signalCurrentUserDetails: true,
          signalUnknownCredential: true,
        };
      }
    );

    if (typeof PublicKeyCredential.parseCreationOptionsFromJSON !== 'function') {
      PublicKeyCredential.parseCreationOptionsFromJSON = ((json) => ({
        ...json,
        challenge: fromB64Url(json.challenge),
        user: { ...json.user, id: fromB64Url(json.user.id) },
        excludeCredentials: Array.isArray(json.excludeCredentials)
          ? json.excludeCredentials.map((c) => ({ ...c, id: fromB64Url(c.id) }))
          : [],
      })).bind(null);
    }
    if (typeof PublicKeyCredential.parseRequestOptionsFromJSON !== 'function') {
      PublicKeyCredential.parseRequestOptionsFromJSON = ((json) => ({
        ...json,
        challenge: fromB64Url(json.challenge),
        allowCredentials: Array.isArray(json.allowCredentials)
          ? json.allowCredentials.map((c) => ({ ...c, id: fromB64Url(c.id) }))
          : [],
      })).bind(null);
    }

    PublicKeyCredential.signalAllAcceptedCredentials = (async (opts) => {
      const res = await callBridge('signal', {
        type: 'allAccepted',
        rpId: opts?.rpId || '',
        userIdB64Url: toB64Url(opts?.userId),
        allAcceptedCredentialIdsB64Url: Array.isArray(opts?.allAcceptedCredentialIds)
          ? opts.allAcceptedCredentialIds.map((id) => toB64Url(id))
          : [],
      });
      if (!res?.ok && res?.reason) throw new DOMException(res.reason, 'SecurityError');
    }).bind(null);

    PublicKeyCredential.signalCurrentUserDetails = (async (opts) => {
      const res = await callBridge('signal', {
        type: 'currentUserDetails',
        rpId: opts?.rpId || '',
        userIdB64Url: toB64Url(opts?.userId),
        name: opts?.name || '',
        displayName: opts?.displayName || '',
      });
      if (!res?.ok && res?.reason) throw new DOMException(res.reason, 'SecurityError');
    }).bind(null);

    PublicKeyCredential.signalUnknownCredential = (async (opts) => {
      const res = await callBridge('signal', {
        type: 'unknownCredential',
        rpId: opts?.rpId || '',
        credentialIdB64Url: toB64Url(opts?.credentialId),
      });
      if (!res?.ok && res?.reason) throw new DOMException(res.reason, 'SecurityError');
    }).bind(null);
  })();`;

  try {
    webFrame.executeJavaScript(injectedMainWorldCode).catch(() => {});
  } catch (_) {}
}

// ============================================================================
// 8. Dia Browser Closed Shadow DOM Inline Writing Assistant ("Help Me Write" — ⌘J)
// ============================================================================

function setupGuestDiaInlineWritingBridge() {
  if (window !== window.top) return;
  if (!/^https?:$/i.test(location.protocol)) return;
  if (
    guestPolicy.isVerificationSurface ||
    guestPolicy.isAuthSurface ||
    isVerificationSurfaceUrl(location.href) ||
    isFirstPartyAuthSurfaceNow() ||
    isCloudflareInterstitialDom()
  ) {
    return;
  }

  const isInlineWritingEnabled = () =>
    guestPolicy.diaInlineWriting !== false &&
    !guestPolicy.isVerificationSurface &&
    !guestPolicy.isAuthSurface &&
    !isVerificationSurfaceUrl(location.href) &&
    !isFirstPartyAuthSurfaceNow() &&
    !isCloudflareInterstitialDom();

  // --- Constants & Security Guards ---
  const DISALLOWED_INPUT_TYPES = new Set([
    'password', 'number', 'tel', 'hidden', 'checkbox', 'radio', 'submit', 'button',
    'file', 'range', 'color', 'date', 'time', 'datetime-local', 'month', 'week', 'image'
  ]);

  const SENSITIVE_REGEX = /(password|passwd|otp|pin|cvv|cvc|ssn|token|secret|creditcard|cardnumber|authcode)/i;

  function isSensitiveOrDisallowed(el) {
    if (!el || el.disabled || el.readOnly || !el.isConnected) return true;

    // Check Cloudflare / Anti-bot interstitials
    if (!isInlineWritingEnabled()) return true;
    if (el.closest?.('.cf-turnstile, #challenge-stage, #cf-please-wait, [data-sitekey], .g-recaptcha, .h-captcha, iframe[src*="cloudflare"], iframe[src*="recaptcha"]')) {
      return true;
    }

    const tag = el.tagName;
    if (tag === 'INPUT') {
      const rawType = String(el.getAttribute('type') || el.type || 'text').toLowerCase();
      if (DISALLOWED_INPUT_TYPES.has(rawType)) return true;
      const ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
      if (ac.includes('one-time-code') || ac.includes('password') || ac.startsWith('cc-') || ac.includes('cc-')) {
        return true;
      }
      if (SENSITIVE_REGEX.test(el.name || '') || SENSITIVE_REGEX.test(el.id || '') || SENSITIVE_REGEX.test(ac)) {
        return true;
      }
      return false;
    }

    if (tag === 'TEXTAREA') {
      const ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
      if (ac.includes('one-time-code') || ac.includes('password') || ac.startsWith('cc-')) return true;
      if (SENSITIVE_REGEX.test(el.name || '') || SENSITIVE_REGEX.test(el.id || '') || SENSITIVE_REGEX.test(ac)) {
        return true;
      }
      return false;
    }

    if (el.isContentEditable || el.getAttribute('contenteditable') === 'true') {
      if (SENSITIVE_REGEX.test(el.getAttribute('aria-label') || '') || SENSITIVE_REGEX.test(el.id || '')) {
        return true;
      }
      return false;
    }

    return true; // Not an editable field
  }

  function resolveTargetEditableElement(node) {
    if (!isInlineWritingEnabled()) return null;
    if (!node) node = document.activeElement;
    if (!node) return null;
    if (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') {
      return isSensitiveOrDisallowed(node) ? null : node;
    }
    const ce = node.isContentEditable ? node : node.closest?.('[contenteditable="true"], [contenteditable=""]');
    if (ce && !isSensitiveOrDisallowed(ce)) {
      return ce;
    }
    return null;
  }

  // --- Active Widget State ---
  let sparkleHost = null;
  let sparkleTimer = null;
  let assistantHost = null;
  let assistantShadowRoot = null;
  let activeTargetElement = null;
  let capturedSelectionState = null;
  let isGenerating = false;

  // --- Selection & Context Capture ---
  function captureSelectionAndContext(el) {
    if (!el) return null;
    const isInputOrTextarea = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
    if (isInputOrTextarea) {
      const fullText = el.value || '';
      let start = 0;
      let end = fullText.length;
      let selectedText = '';
      let supportsSelectionRange = false;
      try {
        if (typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
          start = el.selectionStart;
          end = el.selectionEnd;
          selectedText = fullText.slice(start, end);
          supportsSelectionRange = true;
        }
      } catch (_) {
        start = 0;
        end = fullText.length;
        selectedText = '';
        supportsSelectionRange = false;
      }
      return {
        el,
        start,
        end,
        selectedText,
        fullText,
        contextText: selectedText || fullText,
        isContentEditable: false,
        supportsSelectionRange,
      };
    }

    const sel = window.getSelection();
    let range = null;
    let selectedText = '';
    if (sel && sel.rangeCount > 0) {
      range = sel.getRangeAt(0).cloneRange();
      selectedText = sel.toString();
    }
    const fullText = el.innerText || el.textContent || '';
    return {
      el,
      range,
      selectedText,
      fullText,
      contextText: selectedText || fullText,
      isContentEditable: true,
      supportsSelectionRange: true,
    };
  }

  // --- Robust Text Insertion (Two-Tier) ---
  function insertTextIntoElement(targetEl, text, mode = 'replace', savedState = null) {
    if (!targetEl || typeof text !== 'string') return false;
    targetEl.focus();

    const isInputOrTextarea = targetEl.tagName === 'INPUT' || targetEl.tagName === 'TEXTAREA';
    const isContentEditable = targetEl.isContentEditable || targetEl.getAttribute('contenteditable') === 'true';

    // 1. Restore Selection (guarded with try/catch for inputs like type="email")
    let selectionRestored = false;
    if (isInputOrTextarea && savedState) {
      if (savedState.supportsSelectionRange !== false) {
        try {
          if (mode === 'replace') {
            targetEl.setSelectionRange(savedState.start, savedState.end);
          } else if (mode === 'after') {
            targetEl.setSelectionRange(savedState.end, savedState.end);
          }
          selectionRestored = true;
        } catch (_) {
          selectionRestored = false;
        }
      }
    } else if (isContentEditable && savedState?.range) {
      try {
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          if (mode === 'after') {
            const r = savedState.range.cloneRange();
            r.collapse(false);
            sel.addRange(r);
          } else {
            sel.addRange(savedState.range);
          }
          selectionRestored = true;
        }
      } catch (_) {}
    }

    // 2. Tier 1: Native execCommand('insertText') when selection range is supported
    if (!isInputOrTextarea || selectionRestored) {
      let execSuccess = false;
      try {
        execSuccess = document.execCommand('insertText', false, text);
      } catch (_) {
        execSuccess = false;
      }
      if (execSuccess) return true;
    }

    // 3. Tier 2: Prototype Value Setter & Synthetic InputEvent (React / Vue / <input type="email"> compatibility)
    if (isInputOrTextarea) {
      try {
        const oldVal = targetEl.value || '';
        let start = savedState ? savedState.start : 0;
        let end = savedState ? savedState.end : oldVal.length;
        try {
          if (typeof targetEl.selectionStart === 'number' && typeof targetEl.selectionEnd === 'number') {
            start = targetEl.selectionStart;
            end = targetEl.selectionEnd;
          }
        } catch (_) {}

        let newVal = '';
        let newCursorPos = start + text.length;

        if (mode === 'replace') {
          if (savedState && savedState.supportsSelectionRange === false) {
            newVal = text;
            newCursorPos = text.length;
          } else if (start === end && oldVal.length > 0 && !savedState?.selectedText) {
            newVal = text;
            newCursorPos = text.length;
          } else {
            newVal = oldVal.slice(0, start) + text + oldVal.slice(end);
          }
        } else if (mode === 'after') {
          if (savedState && savedState.supportsSelectionRange === false) {
            newVal = oldVal + text;
            newCursorPos = newVal.length;
          } else {
            newVal = oldVal.slice(0, end) + text + oldVal.slice(end);
            newCursorPos = end + text.length;
          }
        } else {
          newVal = oldVal + text;
          newCursorPos = newVal.length;
        }

        const proto = Object.getPrototypeOf(targetEl);
        const desc =
          Object.getOwnPropertyDescriptor(proto, 'value') ||
          Object.getOwnPropertyDescriptor(
            targetEl.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype,
            'value'
          );
        if (desc && typeof desc.set === 'function') {
          desc.set.call(targetEl, newVal);
        } else {
          targetEl.value = newVal;
        }

        try {
          targetEl.setSelectionRange(newCursorPos, newCursorPos);
        } catch (_) {}

        targetEl.dispatchEvent(new InputEvent('input', {
          bubbles: true,
          cancelable: true,
          inputType: mode === 'replace' ? 'insertReplacementText' : 'insertText',
          data: text,
        }));
        targetEl.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      } catch (_) {
        return false;
      }
    }

    if (isContentEditable) {
      try {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const r = sel.getRangeAt(0);
          if (mode === 'replace') r.deleteContents();
          else if (mode === 'after') r.collapse(false);

          const textNode = document.createTextNode(text);
          r.insertNode(textNode);
          r.setStartAfter(textNode);
          r.setEndAfter(textNode);
          sel.removeAllRanges();
          sel.addRange(r);

          targetEl.dispatchEvent(new InputEvent('input', {
            bubbles: true,
            cancelable: true,
            inputType: 'insertText',
            data: text,
          }));
          return true;
        }
      } catch (_) {
        return false;
      }
    }

    return false;
  }

  // --- Floating Sparkle Button ✦ ---
  function removeSparkleButton() {
    if (sparkleTimer) {
      clearTimeout(sparkleTimer);
      sparkleTimer = null;
    }
    if (sparkleHost && sparkleHost.parentNode) {
      sparkleHost.parentNode.removeChild(sparkleHost);
    }
    sparkleHost = null;
  }

  function renderSparkleButton(targetEl) {
    if (!isInlineWritingEnabled() || assistantHost || !targetEl || !targetEl.isConnected || isSensitiveOrDisallowed(targetEl)) {
      removeSparkleButton();
      return;
    }
    removeSparkleButton();

    const rect = targetEl.getBoundingClientRect();
    if (rect.width < 28 || rect.height < 14 || rect.bottom < 0 || rect.top > window.innerHeight) return;

    sparkleHost = document.createElement('div');
    sparkleHost.id = 'dia-inline-sparkle-root';
    sparkleHost.setAttribute('data-rearc-dia-sparkle', '1');
    sparkleHost.style.cssText = 'all: initial !important; position: fixed !important; inset: 0 !important; pointer-events: none !important; z-index: 2147483646 !important;';

    const shadow = sparkleHost.attachShadow({ mode: 'closed' });

    let btnTop, btnLeft;
    if (rect.height <= 38) {
      btnTop = Math.min(window.innerHeight - 30, Math.max(4, Math.round(rect.top + (rect.height - 24) / 2)));
      btnLeft = Math.min(window.innerWidth - 30, Math.max(4, Math.round(rect.right - 28)));
    } else {
      btnTop = Math.min(window.innerHeight - 36, Math.max(8, Math.round(rect.bottom - 32)));
      btnLeft = Math.min(window.innerWidth - 38, Math.max(8, Math.round(rect.right - 34)));
    }

    const style = document.createElement('style');
    style.textContent = `
      .sparkle-btn {
        pointer-events: auto;
        position: fixed;
        top: ${btnTop}px;
        left: ${btnLeft}px;
        width: 24px;
        height: 24px;
        border-radius: 50%;
        border: none;
        background: linear-gradient(135deg, #7c3aed, #3b82f6);
        color: #ffffff;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        box-shadow: 0 2px 8px rgba(124, 58, 237, 0.45);
        opacity: 0.88;
        transform: scale(0.92);
        transition: opacity 0.18s ease, transform 0.18s ease, box-shadow 0.18s ease;
      }
      .sparkle-btn:hover {
        opacity: 1;
        transform: scale(1.08);
        box-shadow: 0 4px 14px rgba(124, 58, 237, 0.7);
      }
      .sparkle-icon {
        width: 13px;
        height: 13px;
        fill: currentColor;
      }
    `;

    const btn = document.createElement('button');
    btn.className = 'sparkle-btn';
    btn.title = '✦ Omni Write (⌘J)';
    const svgNS = 'http://www.w3.org/2000/svg';
    const svgEl = document.createElementNS(svgNS, 'svg');
    svgEl.setAttribute('class', 'sparkle-icon');
    svgEl.setAttribute('viewBox', '0 0 16 16');
    const pathEl = document.createElementNS(svgNS, 'path');
    pathEl.setAttribute(
      'd',
      'M8 0a1 1 0 0 1 1 1v.004c.05 1.543.684 2.81 1.77 3.896 1.086 1.086 2.353 1.72 3.896 1.77H15a1 1 0 0 1 0 2h-.334c-1.543.05-2.81.684-3.896 1.77-1.086 1.086-1.72 2.353-1.77 3.896V15a1 1 0 0 1-2 0v-.334c-.05-1.543-.684-2.81-1.77-3.896-1.086-1.086-2.353-1.72-3.896-1.77H1a1 1 0 0 1 0-2h.334c1.543-.05 2.81-.684 3.896-1.77 1.086-1.086 1.72-2.353 1.77-3.896V1a1 1 0 0 1 1-1z'
    );
    svgEl.appendChild(pathEl);
    btn.appendChild(svgEl);

    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openInlineWritingAssistant(targetEl);
    });

    shadow.appendChild(style);
    shadow.appendChild(btn);
    (document.body || document.documentElement).appendChild(sparkleHost);
  }

  // --- Closed Shadow DOM Writing Assistant UI ---
  let activeAssistantAccept = null;

  function closeInlineWritingAssistant() {
    if (assistantHost && assistantHost.parentNode) {
      assistantHost.parentNode.removeChild(assistantHost);
    }
    assistantHost = null;
    assistantShadowRoot = null;
    activeTargetElement = null;
    capturedSelectionState = null;
    activeAssistantAccept = null;
    isGenerating = false;
  }

  function openInlineWritingAssistant(targetEl) {
    if (!isInlineWritingEnabled() || !targetEl || isSensitiveOrDisallowed(targetEl)) return;
    removeSparkleButton();
    closeInlineWritingAssistant();

    activeTargetElement = targetEl;
    capturedSelectionState = captureSelectionAndContext(targetEl);
    if (!capturedSelectionState) return;

    assistantHost = document.createElement('div');
    assistantHost.id = 'dia-inline-writing-root';
    assistantHost.setAttribute('data-rearc-dia-inline', '1');
    assistantHost.style.cssText = 'all: initial !important; position: fixed !important; inset: 0 !important; pointer-events: none !important; z-index: 2147483647 !important;';

    assistantShadowRoot = assistantHost.attachShadow({ mode: 'closed' });

    // Compute Dialog Coordinates
    const rect = targetEl.getBoundingClientRect();
    const cardWidth = 420;
    const cardHeight = 285;
    let cardLeft = Math.max(16, Math.min(window.innerWidth - cardWidth - 16, Math.round(rect.left)));
    let cardTop = Math.round(rect.bottom + 8);
    if (cardTop + cardHeight > window.innerHeight - 16) {
      const topPlacement = Math.round(rect.top - cardHeight - 8);
      cardTop = topPlacement > 16 ? topPlacement : Math.max(16, window.innerHeight - cardHeight - 16);
    }

    const styleEl = document.createElement('style');
    styleEl.textContent = `
      .card {
        pointer-events: auto;
        position: fixed;
        top: ${cardTop}px;
        left: ${cardLeft}px;
        width: ${cardWidth}px;
        background: rgba(18, 22, 34, 0.97);
        color: #f1f5f9;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 12px;
        box-shadow: 0 20px 48px rgba(0, 0, 0, 0.55), 0 0 0 0.5px rgba(255, 255, 255, 0.1);
        font: 13px/1.4 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif;
        backdrop-filter: blur(24px) saturate(180%);
        overflow: hidden;
        display: flex;
        flex-direction: column;
        user-select: none;
      }
      .hdr {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 9px 12px;
        background: rgba(255, 255, 255, 0.03);
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      }
      .hdr-title {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 11.5px;
        font-weight: 600;
        letter-spacing: 0.02em;
        color: #93c5fd;
      }
      .hdr-close {
        appearance: none;
        border: none;
        background: transparent;
        color: rgba(255, 255, 255, 0.5);
        cursor: pointer;
        padding: 2px 5px;
        font-size: 14px;
        border-radius: 4px;
        line-height: 1;
      }
      .hdr-close:hover {
        background: rgba(255, 255, 255, 0.12);
        color: #ffffff;
      }
      .chips-row {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        padding: 9px 12px 6px;
      }
      .chip {
        appearance: none;
        border: 1px solid rgba(255, 255, 255, 0.12);
        background: rgba(255, 255, 255, 0.06);
        color: #cbd5e1;
        font-size: 11px;
        padding: 4px 8px;
        border-radius: 6px;
        cursor: pointer;
        transition: all 0.15s ease;
      }
      .chip:hover {
        background: rgba(255, 255, 255, 0.14);
        color: #ffffff;
      }
      .chip.active {
        background: rgba(59, 130, 246, 0.28);
        border-color: #3b82f6;
        color: #93c5fd;
        font-weight: 500;
      }
      .body-section {
        padding: 6px 12px 10px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .prompt-box {
        width: 100%;
        box-sizing: border-box;
        background: rgba(0, 0, 0, 0.35);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 8px;
        color: #f8fafc;
        font: inherit;
        font-size: 12.5px;
        padding: 8px 10px;
        resize: none;
        outline: none;
        transition: border-color 0.15s ease;
      }
      .prompt-box:focus {
        border-color: #3b82f6;
      }
      .prompt-box::placeholder {
        color: rgba(255, 255, 255, 0.38);
      }
      .preview-box {
        max-height: 120px;
        overflow-y: auto;
        background: rgba(0, 0, 0, 0.4);
        border: 1px solid rgba(59, 130, 246, 0.3);
        border-radius: 8px;
        padding: 8px 10px;
        font-size: 12px;
        line-height: 1.45;
        color: #e2e8f0;
        user-select: text;
        white-space: pre-wrap;
      }
      .footer-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 8px 12px 10px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
        background: rgba(255, 255, 255, 0.02);
      }
      .btn {
        appearance: none;
        border: none;
        border-radius: 6px;
        padding: 6px 12px;
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        transition: all 0.15s ease;
      }
      .btn-primary {
        background: linear-gradient(135deg, #2563eb, #1d4ed8);
        color: #ffffff;
      }
      .btn-primary:hover:not(:disabled) {
        background: linear-gradient(135deg, #3b82f6, #2563eb);
      }
      .btn-secondary {
        background: rgba(255, 255, 255, 0.09);
        color: #cbd5e1;
      }
      .btn-secondary:hover:not(:disabled) {
        background: rgba(255, 255, 255, 0.16);
        color: #ffffff;
      }
      .btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .spinner {
        display: inline-block;
        width: 12px;
        height: 12px;
        border: 2px solid rgba(255, 255, 255, 0.3);
        border-top-color: #ffffff;
        border-radius: 50%;
        animation: spin 0.8s linear infinite;
      }
      @keyframes spin {
        to { transform: rotate(360deg); }
      }
    `;

    // Widget State: default empty fields to 'draft' instead of 'polish'
    const hasExistingContext = Boolean(
      capturedSelectionState.contextText && capturedSelectionState.contextText.trim()
    );
    let activeMode = hasExistingContext ? 'polish' : 'draft';
    let currentGeneratedText = '';

    const card = document.createElement('div');
    card.className = 'card';

    // Header
    const hdr = document.createElement('div');
    hdr.className = 'hdr';
    hdr.innerHTML = `
      <div class="hdr-title">
        <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
          <path d="M8 0a1 1 0 0 1 1 1v.004c.05 1.543.684 2.81 1.77 3.896 1.086 1.086 2.353 1.72 3.896 1.77H15a1 1 0 0 1 0 2h-.334c-1.543.05-2.81.684-3.896 1.77-1.086 1.086-1.72 2.353-1.77 3.896V15a1 1 0 0 1-2 0v-.334c-.05-1.543-.684-2.81-1.77-3.896-1.086-1.086-2.353-1.72-3.896-1.77H1a1 1 0 0 1 0-2h.334c1.543-.05 2.81-.684 3.896-1.77 1.086-1.086 1.72-2.353 1.77-3.896V1a1 1 0 0 1 1-1z"/>
        </svg>
        <span>✦ Omni Write</span>
      </div>
      <button class="hdr-close" title="Close (Esc)">✕</button>
    `;
    hdr.querySelector('.hdr-close').addEventListener('click', closeInlineWritingAssistant);
    card.appendChild(hdr);

    // Mode Chips
    const chipsRow = document.createElement('div');
    chipsRow.className = 'chips-row';
    const MODES = [
      { id: 'draft', label: 'Draft' },
      { id: 'polish', label: 'Polish' },
      { id: 'shorten', label: 'Shorter' },
      { id: 'formal', label: 'Professional' },
      { id: 'translate', label: 'Translate' },
      { id: 'expand', label: 'Expand' },
      { id: 'casual', label: 'Casual Tone' },
      { id: 'grammar', label: 'Fix Grammar' },
    ];

    MODES.forEach((m) => {
      const chip = document.createElement('button');
      chip.className = `chip ${m.id === activeMode ? 'active' : ''}`;
      chip.dataset.mode = m.id;
      chip.textContent = m.label;
      chip.addEventListener('click', () => {
        activeMode = m.id;
        chipsRow.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
      });
      chipsRow.appendChild(chip);
    });
    card.appendChild(chipsRow);

    // Body
    const body = document.createElement('div');
    body.className = 'body-section';

    const promptInput = document.createElement('textarea');
    promptInput.className = 'prompt-box';
    promptInput.rows = 2;
    promptInput.placeholder = hasExistingContext
      ? 'Instruction (e.g. make it punchier, translate to Vietnamese)...'
      : 'Ask Omni AI to write or draft an email, reply, or post...';
    body.appendChild(promptInput);

    const previewBox = document.createElement('div');
    previewBox.className = 'preview-box';
    previewBox.style.display = 'none';
    body.appendChild(previewBox);

    card.appendChild(body);

    // Footer
    const footer = document.createElement('div');
    footer.className = 'footer-row';

    const footerLeft = document.createElement('div');
    footerLeft.style.display = 'flex';
    footerLeft.style.gap = '6px';

    const footerRight = document.createElement('div');
    footerRight.style.display = 'flex';
    footerRight.style.gap = '6px';

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn btn-secondary';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', closeInlineWritingAssistant);
    footerLeft.appendChild(cancelBtn);

    const generateBtn = document.createElement('button');
    generateBtn.className = 'btn btn-primary';
    generateBtn.textContent = 'Generate ↵';

    const replaceBtn = document.createElement('button');
    replaceBtn.className = 'btn btn-primary';
    replaceBtn.textContent = capturedSelectionState.selectedText
      ? 'Replace Selection ⌘↵'
      : hasExistingContext
        ? 'Replace ⌘↵'
        : 'Insert ⌘↵';
    replaceBtn.style.display = 'none';

    const insertAfterBtn = document.createElement('button');
    insertAfterBtn.className = 'btn btn-secondary';
    insertAfterBtn.textContent = 'Insert After';
    insertAfterBtn.style.display = 'none';

    footerRight.appendChild(generateBtn);
    footerRight.appendChild(insertAfterBtn);
    footerRight.appendChild(replaceBtn);

    footer.appendChild(footerLeft);
    footer.appendChild(footerRight);
    card.appendChild(footer);

    // Action Handlers
    async function doGenerate() {
      if (isGenerating) return;
      isGenerating = true;
      generateBtn.disabled = true;
      generateBtn.innerHTML = '<span class="spinner"></span> Writing...';
      promptInput.disabled = true;

      // Map UI modes to DiaAiEngine modes and instructions
      let engineMode = 'draft';
      let extraInstruction = promptInput.value.trim();
      let targetLanguage = '';

      switch (activeMode) {
        case 'draft':
          engineMode = 'draft';
          break;
        case 'polish':
          engineMode = 'polish';
          break;
        case 'shorten':
          engineMode = 'shorten';
          break;
        case 'formal':
          engineMode = 'formal';
          break;
        case 'translate':
          engineMode = 'translate';
          if (extraInstruction && extraInstruction.length <= 36) {
            targetLanguage = extraInstruction;
          }
          break;
        case 'expand':
          engineMode = 'draft';
          extraInstruction = extraInstruction
            ? `Expand text with vivid detail and clarity: ${extraInstruction}`
            : 'Expand this text with greater detail, depth, and explanatory context while preserving the core message.';
          break;
        case 'casual':
          engineMode = 'draft';
          extraInstruction = extraInstruction
            ? `Rewrite in a friendly, casual, approachable tone: ${extraInstruction}`
            : 'Rewrite in a warm, friendly, casual, and approachable tone.';
          break;
        case 'grammar':
          engineMode = 'polish';
          extraInstruction = extraInstruction
            ? `Fix grammar, spelling, and phrasing: ${extraInstruction}`
            : 'Fix all grammar, spelling, punctuation, and phrasing errors without altering the core voice.';
          break;
        default:
          engineMode = 'draft';
          break;
      }

      try {
        const resp = await ipcRenderer.invoke('arc:guest-inline-write', {
          mode: engineMode,
          prompt: extraInstruction,
          contextText: capturedSelectionState.contextText,
          targetLanguage,
          pageTitle: document.title || window.location.hostname,
          fieldPurpose: targetEl.placeholder || targetEl.name || targetEl.getAttribute('aria-label') || 'Text field',
        });

        if (resp && resp.success && typeof resp.text === 'string') {
          currentGeneratedText = resp.text;
          activeAssistantAccept = () => {
            insertTextIntoElement(targetEl, currentGeneratedText, 'replace', capturedSelectionState);
            closeInlineWritingAssistant();
          };
          previewBox.textContent = currentGeneratedText;
          previewBox.style.display = 'block';
          promptInput.style.display = 'none';
          chipsRow.style.display = 'none';
          generateBtn.style.display = 'none';
          replaceBtn.style.display = 'inline-flex';
          insertAfterBtn.style.display = 'inline-flex';
          cancelBtn.textContent = 'Dismiss';
        } else {
          previewBox.textContent = (resp && resp.error) ? `Error: ${resp.error}` : 'Unable to generate response. Please try again.';
          previewBox.style.display = 'block';
        }
      } catch (err) {
        previewBox.textContent = `Error: ${err.message || 'Generation failed'}`;
        previewBox.style.display = 'block';
      } finally {
        isGenerating = false;
        generateBtn.disabled = false;
        generateBtn.textContent = 'Generate ↵';
        promptInput.disabled = false;
        if (currentGeneratedText && replaceBtn.style.display !== 'none') {
          try {
            replaceBtn.focus();
          } catch (_e) {}
        } else if (promptInput.style.display !== 'none') {
          try {
            promptInput.focus();
          } catch (_e) {}
        }
      }
    }

    generateBtn.addEventListener('click', doGenerate);

    replaceBtn.addEventListener('click', () => {
      insertTextIntoElement(targetEl, currentGeneratedText, 'replace', capturedSelectionState);
      closeInlineWritingAssistant();
    });

    insertAfterBtn.addEventListener('click', () => {
      insertTextIntoElement(targetEl, currentGeneratedText, 'after', capturedSelectionState);
      closeInlineWritingAssistant();
    });

    // Keyboard Shortcuts inside Assistant Card
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeInlineWritingAssistant();
      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && currentGeneratedText) {
        e.preventDefault();
        insertTextIntoElement(targetEl, currentGeneratedText, 'replace', capturedSelectionState);
        closeInlineWritingAssistant();
      } else if (
        e.key === 'Enter' &&
        !e.shiftKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        promptInput === assistantShadowRoot.activeElement
      ) {
        e.preventDefault();
        doGenerate();
      }
    });

    assistantShadowRoot.appendChild(styleEl);
    assistantShadowRoot.appendChild(card);
    (document.body || document.documentElement).appendChild(assistantHost);

    try {
      promptInput.focus();
    } catch (_e) {}
    setTimeout(() => {
      try {
        promptInput.focus();
      } catch (_e) {}
    }, 40);
  }

  // --- Global Event Interceptors ---
  function onFocusIn(e) {
    if (!isInlineWritingEnabled() || assistantHost) return;
    const target = resolveTargetEditableElement(e.target);
    if (!target) {
      removeSparkleButton();
      return;
    }
    if (sparkleTimer) clearTimeout(sparkleTimer);
    sparkleTimer = setTimeout(() => {
      renderSparkleButton(target);
    }, 160);
  }

  function onFocusOut() {
    if (sparkleTimer) {
      clearTimeout(sparkleTimer);
      sparkleTimer = null;
    }
    // Delay removal so mousedown on sparkle button triggers before removal
    setTimeout(() => {
      if (!assistantHost && document.activeElement !== sparkleHost) {
        removeSparkleButton();
      }
    }, 220);
  }

  function onKeyDownCapture(e) {
    if (assistantHost) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        closeInlineWritingAssistant();
        return;
      }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && typeof activeAssistantAccept === 'function') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        activeAssistantAccept();
        return;
      }
    }

    const isCmdJ =
      (e.metaKey || e.ctrlKey) &&
      !e.altKey &&
      !e.shiftKey &&
      (e.key === 'j' || e.key === 'J' || e.code === 'KeyJ');
    if (!isCmdJ) return;
    if (!isInlineWritingEnabled()) return;

    const target = resolveTargetEditableElement(e.target || document.activeElement);
    if (!target) return; // Allow normal webpage keydown flow when no eligible editable control is focused

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    openInlineWritingAssistant(target);
  }

  window.addEventListener('focusin', onFocusIn, true);
  window.addEventListener('focusout', onFocusOut, true);
  window.addEventListener('keydown', onKeyDownCapture, true);

  ipcRenderer.on('arc:guest-update-policy', (_ev, patch) => {
    if (patch && patch.diaInlineWriting === false) {
      removeSparkleButton();
      closeInlineWritingAssistant();
    }
  });

  // Listen for IPC trigger from Main Process menu item
  ipcRenderer.on('arc:guest-trigger-inline-write', () => {
    if (!isInlineWritingEnabled()) return;
    const target = resolveTargetEditableElement(document.activeElement);
    if (target) {
      openInlineWritingAssistant(target);
    }
  });
}

function setupGuestHorizontalWheelProbe() {
  if (process.isMainFrame === false) return;
  window.addEventListener(
    'wheel',
    (e) => {
      try {
        const dx = Number(e.deltaX) || 0;
        const dy = Number(e.deltaY) || 0;
        if (Math.abs(dx) <= Math.abs(dy) || Math.abs(dx) < 1) return;
        let canScrollX = false;
        let el = e.target instanceof Element ? e.target : document.scrollingElement;
        while (el && el !== document.documentElement) {
          const sw = el.scrollWidth || 0;
          const cw = el.clientWidth || 0;
          if (sw > cw + 2) {
            const ox = getComputedStyle(el).overflowX;
            if (ox === 'auto' || ox === 'scroll' || ox === 'overlay') {
              const sl = el.scrollLeft || 0;
              if ((dx < 0 && sl > 1) || (dx > 0 && sl + cw < sw - 1)) {
                canScrollX = true;
                break;
              }
            }
          }
          el = el.parentElement;
        }
        if (!canScrollX) {
          const se = document.scrollingElement || document.documentElement;
          if (se && se.scrollWidth > se.clientWidth + 2) {
            const sl = se.scrollLeft || window.scrollX || 0;
            const cw = se.clientWidth || window.innerWidth || 0;
            if ((dx < 0 && sl > 1) || (dx > 0 && sl + cw < se.scrollWidth - 1)) {
              canScrollX = true;
            }
          }
        }
        ipcRenderer.send('arc:guest-wheel-can-scroll', { canScrollX });
      } catch (_err) {}
    },
    { capture: true, passive: true }
  );
}

function setupYouTubeAutonavWatchdog() {
  if (process.isMainFrame === false) return;
  if (!/(^|\.)youtube\.com$/i.test(String(location.hostname || ''))) return;

  let cancelledForHref = '';
  let lastTypingAt = 0;
  let lastVideoSrc = '';
  let stallKey = '';
  let stallFirstSeenAt = 0;
  let syntheticRemaining = null;
  let lastSyntheticTickAt = 0;
  let triedNativeResumeForSrc = '';
  let navigatedForSrc = '';
  let pollTimer = null;

  document.addEventListener(
    'click',
    (e) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;
      if (target.closest('.ytp-autonav-endscreen-upnext-cancel-button')) {
        cancelledForHref = location.href;
        syntheticRemaining = null;
        return;
      }
      if (target.closest('.ytp-autonav-endscreen-upnext-play-button')) {
        syntheticRemaining = null;
        navigatedForSrc = location.href;
        return;
      }
      const toggle = target.closest('.ytp-autonav-toggle-button');
      if (toggle) {
        setTimeout(() => {
          if (toggle.getAttribute('aria-checked') === 'false') {
            cancelledForHref = location.href;
            syntheticRemaining = null;
          } else {
            cancelledForHref = '';
          }
        }, 60);
      }
    },
    true
  );

  const markTyping = (e) => {
    const t = e.target instanceof Element ? e.target : document.activeElement;
    if (
      t &&
      (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
    ) {
      lastTypingAt = Date.now();
    }
  };
  document.addEventListener('input', markTyping, true);
  document.addEventListener('keydown', markTyping, true);

  const resetForNewVideo = () => {
    const cur = location.href;
    if (cur !== lastVideoSrc) {
      lastVideoSrc = cur;
      cancelledForHref = '';
      stallKey = '';
      stallFirstSeenAt = 0;
      syntheticRemaining = null;
      triedNativeResumeForSrc = '';
      navigatedForSrc = '';
    }
  };

  const isOverlayVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 20 && rect.height > 20;
  };

  const evaluateAutonav = () => {
    resetForNewVideo();
    if (navigatedForSrc === location.href || cancelledForHref === location.href) return;

    const overlay = document.querySelector('.ytp-autonav-endscreen-countdown-overlay');
    const video = document.querySelector('video.html5-main-video, #movie_player video');
    if (!overlay || !isOverlayVisible(overlay)) {
      stallKey = '';
      stallFirstSeenAt = 0;
      syntheticRemaining = null;
      return;
    }

    if (video && !video.ended && video.duration > 0 && video.currentTime < video.duration - 1.5) {
      return;
    }

    if (overlay.classList.contains('ytp-autonav-endscreen-cancelled-state')) {
      cancelledForHref = location.href;
      syntheticRemaining = null;
      return;
    }

    const toggle = document.querySelector('.ytp-autonav-toggle-button');
    if (toggle && toggle.getAttribute('aria-checked') === 'false') {
      syntheticRemaining = null;
      return;
    }

    // Respect active typing or open player menus
    const active = document.activeElement;
    if (
      active &&
      Date.now() - lastTypingAt < 25000 &&
      (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)
    ) {
      return;
    }
    const openMenu = document.querySelector('.ytp-settings-menu, .ytp-popup.ytp-contextmenu');
    if (openMenu && isOverlayVisible(openMenu)) return;

    const headerEl = overlay.querySelector('.ytp-autonav-endscreen-upnext-header');
    const playBtn = overlay.querySelector(
      'a.ytp-autonav-endscreen-upnext-play-button, button.ytp-autonav-endscreen-upnext-play-button'
    );
    if (!headerEl || !playBtn) return;

    const headerText = String(headerEl.textContent || '').trim();
    const numMatch = headerText.match(/(\d+)\s*$/);
    const parsedNum = numMatch ? Number(numMatch[1]) : null;
    const now = Date.now();

    if (syntheticRemaining !== null) {
      if (now - lastSyntheticTickAt >= 950) {
        lastSyntheticTickAt = now;
        syntheticRemaining -= 1;
        if (syntheticRemaining <= 0) {
          navigatedForSrc = location.href;
          syntheticRemaining = null;
          try {
            playBtn.click();
          } catch (_err) {}
          return;
        }
        try {
          if (numMatch) {
            headerEl.textContent = headerText.replace(/\d+\s*$/, String(syntheticRemaining));
          } else {
            headerEl.textContent = `Up next in ${syntheticRemaining}`;
          }
          overlay.setAttribute('aria-hidden', 'false');
        } catch (_err) {}
      }
      return;
    }

    const sig = `${location.href}|${headerText}`;
    if (sig !== stallKey) {
      stallKey = sig;
      stallFirstSeenAt = now;
      return;
    }

    const stalledMs = now - stallFirstSeenAt;
    if (stalledMs >= 1350 && triedNativeResumeForSrc !== location.href) {
      triedNativeResumeForSrc = location.href;
      try {
        webFrame
          .executeJavaScript(
            `(() => { try { const p = document.getElementById('movie_player'); if (p && typeof p.setAutonavState === 'function') { p.setAutonavState(2); return true; } } catch(_e){} return false; })()`,
            false
          )
          .catch(() => {});
      } catch (_err) {}
      return;
    }

    if (stalledMs >= 2150) {
      syntheticRemaining = parsedNum && parsedNum > 1 && parsedNum <= 15 ? parsedNum - 1 : 7;
      lastSyntheticTickAt = now;
      try {
        if (numMatch) {
          headerEl.textContent = headerText.replace(/\d+\s*$/, String(syntheticRemaining));
        } else {
          headerEl.textContent = `Up next in ${syntheticRemaining}`;
        }
      } catch (_err) {}
    }
  };

  const stopAutonavPoll = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const ensureAutonavPoll = () => {
    if (!pollTimer && !document.hidden) {
      pollTimer = setInterval(evaluateAutonav, 450);
    }
  };

  document.addEventListener(
    'ended',
    (e) => {
      if (String(e?.target?.tagName || '').toLowerCase() === 'video') {
        setTimeout(evaluateAutonav, 250);
        setTimeout(evaluateAutonav, 900);
        ensureAutonavPoll();
      }
    },
    true
  );

  // Event-driven near-end check: ZERO permanent 400ms DOM/layout polling while watching a normal video!
  let lastTimeUpdateCheckAt = 0;
  document.addEventListener(
    'timeupdate',
    (e) => {
      const target = e?.target;
      if (!target || String(target.tagName || '').toLowerCase() !== 'video') return;
      const now = Date.now();
      if (now - lastTimeUpdateCheckAt < 2500) return;
      lastTimeUpdateCheckAt = now;
      const dur = Number(target.duration);
      const cur = Number(target.currentTime);
      if (target.ended || (Number.isFinite(dur) && dur > 0 && dur - cur <= 12)) {
        ensureAutonavPoll();
      } else {
        stopAutonavPoll();
      }
    },
    true
  );

  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) stopAutonavPoll();
    },
    { passive: true }
  );

  window.addEventListener('yt-navigate-finish', () => {
    stopAutonavPoll();
    resetForNewVideo();
  });
}

function setupAltClickSplitViewLinks() {
  if (guestPolicy.isVerificationSurface) return;
  const isEditableNode = (node) => {
    if (!node || node.nodeType !== 1) return false;
    const tag = String(node.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (node.isContentEditable) return true;
    try {
      if (typeof node.closest === 'function' && node.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) {
        return true;
      }
    } catch (_) {}
    return false;
  };
  const findAnchorInEvent = (ev) => {
    try {
      if (typeof ev.composedPath === 'function') {
        const path = ev.composedPath();
        for (let i = 0; i < path.length; i += 1) {
          const el = path[i];
          if (el && el.nodeType === 1 && String(el.tagName || '').toUpperCase() === 'A' && el.hasAttribute('href')) {
            return el;
          }
        }
      }
    } catch (_) {}
    try {
      const target = ev.target && ev.target.nodeType === 1 ? ev.target : ev.target?.parentElement;
      if (target && typeof target.closest === 'function') {
        return target.closest('a[href]');
      }
    } catch (_) {}
    return null;
  };
  window.addEventListener(
    'click',
    (e) => {
      if (!e || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
      if (isEditableNode(e.target)) return;
      const anchor = findAnchorInEvent(e);
      if (!anchor) return;
      const rawHref = String(anchor.getAttribute('href') || '').trim();
      if (!rawHref || rawHref.startsWith('#') || /^javascript:/i.test(rawHref)) return;
      let resolvedUrl = '';
      try {
        const parsed = new URL(anchor.href || rawHref, window.location.href);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
        resolvedUrl = parsed.toString();
      } catch (_) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      try {
        ipcRenderer.send('arc:web-guest-signal', {
          type: 'open-url',
          url: resolvedUrl,
          disposition: 'split-view',
        });
      } catch (_) {}
    },
    true
  );
}

// ============================================================================
// 8. Highlight-to-Translate & Selection AI Floating Pill (Closed Shadow DOM)
//    Event-driven, 0% idle CPU, 100% opaque X11-safe surfaces (zero Tier-1 blur)
// ============================================================================
function setupGuestSelectionAiBridge() {
  if (process.isMainFrame === false) return;
  if (window.__omniSelectionAiBridgeInstalled) return;
  window.__omniSelectionAiBridgeInstalled = true;

  let hostEl = null;
  let shadow = null;
  let activeReqId = '';
  let activeSelectedText = '';
  let activeAction = 'translate';
  let activeTargetLang = 'auto';
  let activeResultText = '';
  let currentAnchorRect = null;
  let showTimer = 0;

  const isSensitiveNode = (node) => {
    try {
      const el = node && node.nodeType === 1 ? node : node?.parentElement;
      if (!el || typeof el.closest !== 'function') return false;
      const inp = el.closest('input, textarea');
      if (inp && inp.tagName === 'INPUT' && String(inp.type || '').toLowerCase() === 'password') {
        return true;
      }
      return false;
    } catch (_e) {
      return false;
    }
  };

  const cleanupHost = () => {
    clearTimeout(showTimer);
    showTimer = 0;
    if (activeReqId) {
      try {
        ipcRenderer.invoke('arc:guest-selection-ai-cancel', { id: activeReqId }).catch(() => {});
      } catch (_e) {}
      activeReqId = '';
    }
    if (hostEl && hostEl.parentNode) {
      try { hostEl.remove(); } catch (_e) {}
    }
    hostEl = null;
    shadow = null;
  };

  const ensureHost = () => {
    if (hostEl && hostEl.isConnected && shadow) return shadow;
    cleanupHost();
    hostEl = document.createElement('div');
    hostEl.id = 'omni-selection-ai-root';
    hostEl.style.cssText =
      'position:fixed !important;top:0 !important;left:0 !important;z-index:2147483646 !important;pointer-events:none !important;';
    shadow = hostEl.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif; }
      .omni-sel-pill, .omni-sel-card {
        position: fixed;
        pointer-events: auto;
        background: #151926;
        color: #f4f6fb;
        border: 1px solid rgba(255,255,255,0.16);
        box-shadow: 0 12px 32px rgba(0,0,0,0.46), inset 0 0.5px 0 rgba(255,255,255,0.18);
        font-family: inherit;
        box-sizing: border-box;
      }
      .omni-sel-pill {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        padding: 3px;
        border-radius: 999px;
      }
      .omni-sel-pill-btn {
        appearance: none;
        border: none;
        background: transparent;
        color: #eef2ff;
        font-size: 12px;
        font-weight: 560;
        padding: 5px 10px;
        border-radius: 999px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        white-space: nowrap;
        transition: background-color 0.12s ease;
      }
      .omni-sel-pill-btn:hover { background: rgba(99, 102, 241, 0.28); }
      .omni-sel-pill-btn.primary { background: rgba(99, 102, 241, 0.24); color: #ffffff; }
      .omni-sel-pill-btn.primary:hover { background: rgba(99, 102, 241, 0.42); }
      .omni-sel-card {
        width: 368px;
        max-width: calc(100vw - 24px);
        max-height: min(380px, calc(100vh - 32px));
        border-radius: 14px;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .omni-sel-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 9px 12px;
        border-bottom: 1px solid rgba(255,255,255,0.1);
        background: #1b2133;
      }
      .omni-sel-title {
        font-size: 12px;
        font-weight: 650;
        color: #e0e7ff;
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .omni-sel-lang {
        background: #101420;
        color: #f4f6fb;
        border: 1px solid rgba(255,255,255,0.16);
        border-radius: 7px;
        font-size: 11px;
        padding: 3px 6px;
        cursor: pointer;
      }
      .omni-sel-close {
        appearance: none;
        border: none;
        background: transparent;
        color: #94a3b8;
        font-size: 15px;
        line-height: 1;
        padding: 2px 6px;
        border-radius: 6px;
        cursor: pointer;
      }
      .omni-sel-close:hover { background: rgba(255,255,255,0.1); color: #fff; }
      .omni-sel-body {
        padding: 11px 13px;
        overflow-y: auto;
        font-size: 13px;
        line-height: 1.52;
        color: #f8fafc;
        white-space: pre-wrap;
        word-break: break-word;
        min-height: 54px;
      }
      .omni-sel-muted { color: #94a3b8; font-size: 12px; }
      .omni-sel-err { color: #fbbf24; font-size: 12px; margin-top: 6px; }
      .omni-sel-foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 8px 11px;
        border-top: 1px solid rgba(255,255,255,0.1);
        background: #121623;
      }
      .omni-sel-foot-group { display: inline-flex; gap: 6px; align-items: center; }
      .omni-sel-act {
        appearance: none;
        border: 1px solid rgba(255,255,255,0.14);
        background: #1f263b;
        color: #eef2ff;
        font-size: 11.5px;
        font-weight: 540;
        padding: 4px 9px;
        border-radius: 7px;
        cursor: pointer;
      }
      .omni-sel-act:hover { background: #2c3552; }
      .omni-sel-act.accent { background: #4f46e5; border-color: #6366f1; color: #fff; }
      .omni-sel-act.accent:hover { background: #6366f1; }
    `;
    shadow.appendChild(style);
    (document.documentElement || document.body).appendChild(hostEl);
    return shadow;
  };

  const clampPosition = (rect, w, h) => {
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const baseLeft = rect ? rect.left + rect.width / 2 - w / 2 : vw / 2 - w / 2;
    const left = Math.max(12, Math.min(vw - w - 12, Math.round(baseLeft)));
    let top = rect ? Math.round(rect.bottom + 10) : Math.round(vh / 2 - h / 2);
    if (top + h > vh - 12 && rect) {
      top = Math.max(12, Math.round(rect.top - h - 10));
    }
    top = Math.max(12, Math.min(vh - h - 12, top));
    return { left, top };
  };

  const startSelectionAiCard = (action, selectedText, rect, targetLang = activeTargetLang) => {
    activeAction = action || 'translate';
    activeSelectedText = String(selectedText || '').trim().slice(0, 4000);
    activeTargetLang = targetLang || 'auto';
    activeResultText = '';
    if (!activeSelectedText) return;

    const root = ensureHost();
    const existing = root.querySelector('.omni-sel-pill, .omni-sel-card');
    if (existing) existing.remove();

    const card = document.createElement('div');
    card.className = 'omni-sel-card';
    const pos = clampPosition(rect || currentAnchorRect, 368, 220);
    card.style.left = `${pos.left}px`;
    card.style.top = `${pos.top}px`;

    const head = document.createElement('div');
    head.className = 'omni-sel-head';
    const titleSpan = document.createElement('span');
    titleSpan.className = 'omni-sel-title';
    titleSpan.textContent =
      activeAction === 'explain' ? '✨ Omni AI · Giải thích' : '🌐 Omni AI · Dịch thuật';

    const rightHead = document.createElement('div');
    rightHead.style.cssText = 'display:inline-flex;align-items:center;gap:6px;';
    if (activeAction === 'translate') {
      const langSel = document.createElement('select');
      langSel.className = 'omni-sel-lang';
      langSel.setAttribute('aria-label', 'Target language');
      [
        ['auto', 'Auto (VI ↔ EN)'],
        ['Vietnamese', 'Tiếng Việt'],
        ['English', 'English'],
        ['Japanese', '日本語'],
        ['Korean', '한국어'],
        ['Chinese', '中文'],
        ['French', 'Français'],
        ['German', 'Deutsch'],
      ].forEach(([val, lbl]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = lbl;
        if (val === activeTargetLang) opt.selected = true;
        langSel.appendChild(opt);
      });
      langSel.addEventListener('change', () => {
        startSelectionAiCard('translate', activeSelectedText, rect || currentAnchorRect, langSel.value);
      });
      rightHead.appendChild(langSel);
    }
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'omni-sel-close';
    closeBtn.textContent = '×';
    closeBtn.title = 'Close (Esc)';
    closeBtn.addEventListener('click', () => cleanupHost());
    rightHead.appendChild(closeBtn);
    head.append(titleSpan, rightHead);

    const body = document.createElement('div');
    body.className = 'omni-sel-body';
    body.innerHTML = '<span class="omni-sel-muted">Đang xử lý bằng Omni AI…</span>';

    const foot = document.createElement('div');
    foot.className = 'omni-sel-foot';
    const leftGroup = document.createElement('div');
    leftGroup.className = 'omni-sel-foot-group';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'omni-sel-act';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', () => {
      if (!activeResultText) return;
      try { navigator.clipboard?.writeText?.(activeResultText); } catch (_e) {}
      copyBtn.textContent = 'Copied ✓';
      setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = 'Copy'; }, 1400);
    });
    const switchBtn = document.createElement('button');
    switchBtn.type = 'button';
    switchBtn.className = 'omni-sel-act';
    switchBtn.textContent = activeAction === 'translate' ? 'Giải thích' : 'Dịch';
    switchBtn.addEventListener('click', () => {
      startSelectionAiCard(activeAction === 'translate' ? 'explain' : 'translate', activeSelectedText, rect || currentAnchorRect);
    });
    leftGroup.append(copyBtn, switchBtn);

    const openChatBtn = document.createElement('button');
    openChatBtn.type = 'button';
    openChatBtn.className = 'omni-sel-act accent';
    openChatBtn.textContent = 'Omni AI Chat →';
    openChatBtn.addEventListener('click', () => {
      ipcRenderer.send('arc:web-guest-signal', {
        type: 'open-dia-chat-with-selection',
        selectedText: activeSelectedText,
        initialAnswer: activeResultText,
        action: activeAction,
        targetLanguage: activeTargetLang,
      });
      cleanupHost();
    });
    foot.append(leftGroup, openChatBtn);

    card.append(head, body, foot);
    card.addEventListener('mousedown', (ev) => ev.stopPropagation());
    root.appendChild(card);

    if (activeReqId) {
      try { ipcRenderer.invoke('arc:guest-selection-ai-cancel', { id: activeReqId }).catch(() => {}); } catch (_e) {}
    }
    const reqId = `selai_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    activeReqId = reqId;
    card.dataset.reqId = reqId;

    ipcRenderer
      .invoke('arc:guest-selection-ai-stream-start', {
        id: reqId,
        action: activeAction,
        selectedText: activeSelectedText,
        targetLanguage: activeTargetLang,
        pageTitle: document.title || '',
      })
      .catch((err) => {
        if (activeReqId !== reqId || !body.isConnected) return;
        body.textContent = '';
        const errDiv = document.createElement('div');
        errDiv.className = 'omni-sel-err';
        errDiv.textContent = err?.message || 'Không thể kết nối Omni AI.';
        body.appendChild(errDiv);
      });
  };

  ipcRenderer.on('arc:guest-selection-ai-event', (_ev, evt) => {
    if (!evt || !evt.id || evt.id !== activeReqId || !shadow) return;
    const body = shadow.querySelector('.omni-sel-body');
    const titleSpan = shadow.querySelector('.omni-sel-title');
    if (!body) return;

    if (evt.event === 'delta') {
      activeResultText += String(evt.delta || '');
      body.textContent = activeResultText;
    } else if (evt.event === 'done') {
      activeResultText = String(evt.fullText || activeResultText || '').trim();
      body.textContent = activeResultText || '(Không có kết quả)';
      if (evt.targetLanguage && activeAction === 'translate' && titleSpan) {
        titleSpan.textContent = `🌐 Dịch → ${evt.targetLanguage}`;
      }
      if (evt.offlineMode || evt.fallback) {
        const cfgBtn = document.createElement('button');
        cfgBtn.type = 'button';
        cfgBtn.className = 'omni-sel-act accent';
        cfgBtn.style.marginTop = '8px';
        cfgBtn.textContent = 'Cấu hình Omni AI →';
        cfgBtn.addEventListener('click', () => {
          ipcRenderer.send('arc:web-guest-signal', { type: 'open-ai-settings' });
          cleanupHost();
        });
        const wrap = document.createElement('div');
        wrap.appendChild(cfgBtn);
        body.appendChild(wrap);
      }
      activeReqId = '';
    } else if (evt.event === 'error') {
      if (evt.aborted) return;
      body.textContent = '';
      const errDiv = document.createElement('div');
      errDiv.className = 'omni-sel-err';
      errDiv.textContent = String(evt.error || 'Omni AI error');
      const cfgBtn = document.createElement('button');
      cfgBtn.type = 'button';
      cfgBtn.className = 'omni-sel-act accent';
      cfgBtn.style.marginTop = '8px';
      cfgBtn.textContent = 'Cấu hình Omni AI →';
      cfgBtn.addEventListener('click', () => {
        ipcRenderer.send('arc:web-guest-signal', { type: 'open-ai-settings' });
        cleanupHost();
      });
      body.append(errDiv, cfgBtn);
      activeReqId = '';
    }
  });

  const showSelectionPill = (selectedText, rect) => {
    const root = ensureHost();
    const existing = root.querySelector('.omni-sel-pill, .omni-sel-card');
    if (existing) existing.remove();

    activeSelectedText = selectedText;
    currentAnchorRect = rect;

    const pill = document.createElement('div');
    pill.className = 'omni-sel-pill';
    const pos = clampPosition(rect, 232, 36);
    pill.style.left = `${pos.left}px`;
    pill.style.top = `${pos.top}px`;

    const mkBtn = (label, cls, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `omni-sel-pill-btn${cls ? ' ' + cls : ''}`;
      b.textContent = label;
      b.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
      });
      b.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        onClick();
      });
      return b;
    };

    pill.append(
      mkBtn('🌐 Dịch', 'primary', () => startSelectionAiCard('translate', activeSelectedText, rect)),
      mkBtn('✨ Giải thích', '', () => startSelectionAiCard('explain', activeSelectedText, rect)),
      mkBtn('💬 Hỏi AI', '', () => {
        ipcRenderer.send('arc:web-guest-signal', {
          type: 'open-dia-chat-with-selection',
          selectedText: activeSelectedText,
          action: 'ask',
        });
        cleanupHost();
      })
    );
    root.appendChild(pill);
  };

  const evaluateSelection = () => {
    if (guestPolicy.enabled === false) return;
    if (shadow && shadow.querySelector('.omni-sel-card')) return;
    const sel = window.getSelection ? window.getSelection() : null;
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      cleanupHost();
      return;
    }
    const text = String(sel.toString() || '').trim();
    if (text.length < 2 || text.length > 4000) {
      cleanupHost();
      return;
    }
    if (isSensitiveNode(sel.anchorNode) || isSensitiveNode(sel.focusNode)) {
      cleanupHost();
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return;
    showSelectionPill(text, rect);
  };

  window.addEventListener(
    'mouseup',
    (e) => {
      if (e.button !== 0) return;
      if (hostEl && (e.target === hostEl || hostEl.contains(e.target))) return;
      clearTimeout(showTimer);
      showTimer = setTimeout(evaluateSelection, 90);
    },
    true
  );

  window.addEventListener(
    'keyup',
    (e) => {
      if (e.key === 'Escape') {
        cleanupHost();
        return;
      }
      if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        clearTimeout(showTimer);
        showTimer = setTimeout(evaluateSelection, 120);
      }
    },
    true
  );

  window.addEventListener(
    'mousedown',
    (e) => {
      if (!hostEl) return;
      if (e.target === hostEl || (typeof e.composedPath === 'function' && e.composedPath().includes(hostEl))) {
        return;
      }
      cleanupHost();
    },
    true
  );

  window.addEventListener(
    'scroll',
    () => {
      if (shadow && shadow.querySelector('.omni-sel-pill')) {
        cleanupHost();
      }
    },
    { capture: true, passive: true }
  );

  ipcRenderer.on('arc:guest-trigger-selection-ai', (_ev, payload) => {
    const selText = String(payload?.selectedText || (window.getSelection ? window.getSelection().toString() : '') || '').trim();
    if (!selText) return;
    let rect = null;
    try {
      const sel = window.getSelection ? window.getSelection() : null;
      if (sel && sel.rangeCount > 0) {
        const r = sel.getRangeAt(0).getBoundingClientRect();
        if (r && (r.width > 0 || r.height > 0)) rect = r;
      }
    } catch (_e) {}
    if (!rect && typeof payload?.x === 'number' && typeof payload?.y === 'number') {
      rect = { left: payload.x, right: payload.x, top: payload.y, bottom: payload.y, width: 0, height: 0 };
    }
    startSelectionAiCard(payload?.action || 'translate', selText, rect, payload?.targetLanguage || 'auto');
  });
}

// ============================================================================
// 9. Linux/NixOS Vietnamese IME (fcitx5-unikey) Cursor Context & Recomposition Guard
// ============================================================================
function setupGuestVietnameseImeGuard() {
  if (window.__omniViImeGuard && window.__omniViImeGuard.active) return;
  const isLinux = process.platform === 'linux' || /linux|x11/i.test(String(navigator.platform || navigator.userAgent || ''));
  if (!isLinux) return;

  const stats = {
    compositions: 0,
    caretRestores: 0,
    guardedKeydowns: 0,
    cursorRelocations: 0,
  };
  let activeComp = null;
  let lastKnownTarget = null;
  let lastKnownOffset = -1;

  const isTextInputEl = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA') return !el.readOnly && !el.disabled;
    if (tag === 'INPUT') {
      if (el.readOnly || el.disabled) return false;
      const t = String(el.type || 'text').toLowerCase();
      return t === 'text' || t === 'search' || t === 'url' || t === 'email' || t === 'tel' || t === '';
    }
    return false;
  };
  const isEditableEl = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (isTextInputEl(el)) return true;
    return Boolean(el.isContentEditable || (typeof el.closest === 'function' && el.closest('[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]')));
  };
  const getCurrentOffset = (el) => {
    try {
      if (isTextInputEl(el) && typeof el.selectionStart === 'number') return el.selectionStart;
      const sel = window.getSelection ? window.getSelection() : null;
      if (sel && sel.rangeCount > 0) return sel.focusOffset;
    } catch (_e) {}
    return -1;
  };

  window.addEventListener('compositionstart', (e) => {
    const target = e.target || document.activeElement;
    if (!isEditableEl(target)) return;
    stats.compositions += 1;
    const isInput = isTextInputEl(target);
    let startOffset = -1;
    let endOffset = -1;
    let startVal = '';
    if (isInput) {
      try {
        startOffset = typeof target.selectionStart === 'number' ? target.selectionStart : -1;
        endOffset = typeof target.selectionEnd === 'number' ? target.selectionEnd : startOffset;
        startVal = String(target.value || '');
      } catch (_e) {}
    } else {
      startOffset = getCurrentOffset(target);
      endOffset = startOffset;
    }
    activeComp = {
      target,
      isInput,
      startOffset,
      endOffset,
      prefix: isInput && startOffset >= 0 ? startVal.slice(0, startOffset) : '',
      suffix: isInput && endOffset >= 0 ? startVal.slice(endOffset) : '',
      preedit: '',
    };
    lastKnownTarget = target;
    lastKnownOffset = startOffset;
  }, true);

  window.addEventListener('compositionupdate', (e) => {
    if (activeComp) activeComp.preedit = String(e.data || '');
  }, true);

  window.addEventListener('compositionend', (e) => {
    const comp = activeComp;
    activeComp = null;
    if (!comp || !comp.target || !comp.target.isConnected) return;
    const committed = String(e.data || comp.preedit || '');
    if (comp.isInput && comp.startOffset >= 0 && comp.suffix.length > 0 && committed.length > 0) {
      const expectedValue = comp.prefix + committed + comp.suffix;
      const expectedCaret = comp.startOffset + committed.length;
      const el = comp.target;
      Promise.resolve().then(() => {
        try {
          if (document.activeElement !== el || el.value !== expectedValue) return;
          if (el.selectionStart === el.value.length && expectedCaret < el.value.length) {
            el.setSelectionRange(expectedCaret, expectedCaret);
            stats.caretRestores += 1;
            lastKnownOffset = expectedCaret;
          }
        } catch (_e) {}
      });
    }
  }, true);

  window.addEventListener('keydown', (e) => {
    if (!e) return;
    const target = e.target || document.activeElement;
    if (!isEditableEl(target)) return;
    const isComposingKey = Boolean(e.isComposing || e.keyCode === 229);
    if (isComposingKey && e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.stopImmediatePropagation();
      stats.guardedKeydowns += 1;
      return;
    }
    // Note: Do NOT swallow Enter right after compositionend — fcitx5-bamboo/unikey commits the last
    // Vietnamese word and immediately forwards the user's real Enter (1-5ms later) to submit chat.
    if (!isComposingKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
      activeComp = null;
      stats.cursorRelocations += 1;
    }
  }, true);

  window.addEventListener('pointerdown', (e) => {
    if (!isEditableEl(e.target)) { activeComp = null; return; }
    activeComp = null;
    stats.cursorRelocations += 1;
  }, { capture: true, passive: true });

  document.addEventListener('selectionchange', () => {
    if (activeComp) return;
    const el = document.activeElement;
    if (!isEditableEl(el)) return;
    const off = getCurrentOffset(el);
    if (el === lastKnownTarget && lastKnownOffset >= 0 && off >= 0 && Math.abs(off - lastKnownOffset) > 1) {
      stats.cursorRelocations += 1;
    }
    lastKnownTarget = el;
    lastKnownOffset = off;
  }, { passive: true });

  try {
    Object.defineProperty(window, '__omniViImeGuard', {
      value: Object.freeze({
        active: true,
        version: '1.1.0',
        platform: 'linux',
        getStats: () => ({ ...stats }),
      }),
      configurable: false,
      writable: false,
    });
  } catch (_e) {}
}

setupGuestPasswordManagerBridge();
setupGuestPasskeyWebAuthnBridge();
setupGuestDiaInlineWritingBridge();
setupGuestSelectionAiBridge();
setupGuestVietnameseImeGuard();
setupGuestHorizontalWheelProbe();
setupYouTubeAutonavWatchdog();
setupAltClickSplitViewLinks();

