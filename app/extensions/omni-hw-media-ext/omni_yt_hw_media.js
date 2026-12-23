(() => {
  'use strict';

  const GUARD_SYM = Symbol.for('__omni_hw_media_ext_yt_v2');
  if (window[GUARD_SYM]) return;
  try {
    Object.defineProperty(window, GUARD_SYM, {
      value: true,
      configurable: false,
      enumerable: false,
      writable: false,
    });
  } catch (_) {}

  const host = String((window.location && window.location.hostname) || '').toLowerCase();
  if (
    host === 'accounts.google.com' ||
    host.endsWith('.accounts.google.com') ||
    host === 'accounts.youtube.com'
  ) {
    return;
  }

  const isYouTubeSurface =
    host === 'youtube.com' ||
    host.endsWith('.youtube.com') ||
    host === 'youtube-nocookie.com' ||
    host.endsWith('.youtube-nocookie.com') ||
    host === 'youtu.be';

  if (!isYouTubeSurface) return;

  const MAX_H264_HEIGHT = 1080;
  const MAX_H264_FPS = 60;

  function resolveHwTier() {
    const raw =
      typeof window.OMNI_HW_TIER !== 'undefined'
        ? window.OMNI_HW_TIER
        : typeof window.__OMNI_HW_TIER !== 'undefined'
          ? window.__OMNI_HW_TIER
          : 1;
    const n = Number(raw);
    return Number.isFinite(n) ? n : 1;
  }

  function isTier1BlockingEnabled() {
    return resolveHwTier() <= 1;
  }

  function classifyMime(mimeRaw) {
    const mime = String(mimeRaw || '').trim().toLowerCase();
    const isAudio = /^audio\//.test(mime);
    const isVideo = /^video\//.test(mime);
    const isMp4Container = /^video\/(?:x-)?mp4\b/.test(mime);
    const hasBlockedSwCodec =
      /\bvp0?[89]\b|vp0?[89]\.|\bav0?1\b|av01\./i.test(mime);
    const hasH264 =
      /\bavc[13]\b|avc[13]\.|\bh\.?264\b|\bx-h264\b/i.test(mime);
    // Standard 8-bit H.264 profiles supported by Haswell i965 VA-API (Baseline/Main/High up to L4.2)
    const isStandardH264Profile =
      hasH264 &&
      (!/avc[13]\./i.test(mime) ||
        /avc[13]\.(?:42|4d|58|64)[0-9a-f]{4}/i.test(mime));
    return {
      isAudio,
      isVideo,
      isMp4Container,
      hasBlockedSwCodec,
      hasH264,
      isStandardH264Profile,
    };
  }

  function shouldBlockCodec(info) {
    if (!isTier1BlockingEnabled()) return false;
    if (info.isAudio) return false;
    return Boolean(info.hasBlockedSwCodec);
  }

  function patchMediaSourceCtor(ctor) {
    if (!ctor || typeof ctor.isTypeSupported !== 'function') return;
    try {
      const orig = ctor.isTypeSupported;
      const proxied = new Proxy(orig, {
        apply(target, thisArg, args) {
          if (args && args.length > 0) {
            const info = classifyMime(args[0]);
            if (shouldBlockCodec(info)) return false;
            if (info.hasH264 && !info.isAudio) {
              const nativeOk = Boolean(Reflect.apply(target, thisArg, args));
              if (nativeOk) return true;
              if (info.isMp4Container && info.isStandardH264Profile) return true;
              return false;
            }
          }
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

  if (window.MediaSource && typeof window.MediaSource.isTypeSupported === 'function') {
    patchMediaSourceCtor(window.MediaSource);
  }
  if (
    window.ManagedMediaSource &&
    typeof window.ManagedMediaSource.isTypeSupported === 'function'
  ) {
    patchMediaSourceCtor(window.ManagedMediaSource);
  }

  try {
    if (
      typeof HTMLMediaElement === 'function' &&
      HTMLMediaElement.prototype &&
      typeof HTMLMediaElement.prototype.canPlayType === 'function'
    ) {
      const origCanPlayType = HTMLMediaElement.prototype.canPlayType;
      const proxiedCanPlayType = new Proxy(origCanPlayType, {
        apply(target, thisArg, args) {
          if (args && args.length > 0) {
            const info = classifyMime(args[0]);
            if (shouldBlockCodec(info)) return '';
            if (info.hasH264 && !info.isAudio) {
              const nativeRes = Reflect.apply(target, thisArg, args);
              if (nativeRes === 'probably') return 'probably';
              if (info.isMp4Container && info.isStandardH264Profile) {
                return 'probably';
              }
              return nativeRes;
            }
          }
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
          if (
            isTier1BlockingEnabled() &&
            cfg &&
            cfg.video &&
            typeof cfg.video.contentType === 'string'
          ) {
            const info = classifyMime(cfg.video.contentType);
            if (shouldBlockCodec(info)) {
              return Promise.resolve({
                supported: false,
                smooth: false,
                powerEfficient: false,
                configuration: cfg,
              });
            }

            if (info.hasH264 && !info.isAudio) {
              const height = Number(cfg.video.height || 0);
              const framerate = Number(cfg.video.framerate || 0);
              const exceedsHeight = Number.isFinite(height) && height > MAX_H264_HEIGHT;
              const exceedsFps = Number.isFinite(framerate) && framerate > MAX_H264_FPS;

              if (exceedsHeight || exceedsFps) {
                return Promise.resolve({
                  supported: false,
                  smooth: false,
                  powerEfficient: false,
                  configuration: cfg,
                });
              }

              const boosted = {
                supported: true,
                smooth: true,
                powerEfficient: true,
                configuration: cfg,
              };

              try {
                const nativePromise = Reflect.apply(target, thisArg, args);
                if (nativePromise && typeof nativePromise.then === 'function') {
                  return nativePromise.then(
                    (res) =>
                      Object.assign({}, res || {}, {
                        supported: true,
                        smooth: true,
                        powerEfficient: true,
                        configuration: (res && res.configuration) || cfg,
                      }),
                    () => boosted
                  );
                }
              } catch (_) {}
              return Promise.resolve(boosted);
            }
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

  const AMBIENT_STYLE_ID = 'omni-yt-hw-media-ambient-guard';
  const AMBIENT_CSS =
    '#cinematics, #cinematics canvas, #cinematics-container, ' +
    'ytd-watch-flexy #cinematics, .ytp-ambient-mode-canvas { ' +
    'display: none !important; visibility: hidden !important; ' +
    'opacity: 0 !important; pointer-events: none !important; }';

  function injectAmbientGuardCss() {
    if (!isTier1BlockingEnabled()) return true;
    try {
      if (document.getElementById(AMBIENT_STYLE_ID)) return true;
      const hostEl = document.head || document.documentElement;
      if (!hostEl) return false;
      const style = document.createElement('style');
      style.id = AMBIENT_STYLE_ID;
      style.textContent = AMBIENT_CSS;
      hostEl.appendChild(style);
      return true;
    } catch (_) {
      return false;
    }
  }

  if (!injectAmbientGuardCss()) {
    try {
      const mo = new MutationObserver(() => {
        if (injectAmbientGuardCss()) {
          mo.disconnect();
        }
      });
      mo.observe(document, { childList: true, subtree: true });
      document.addEventListener(
        'DOMContentLoaded',
        () => {
          injectAmbientGuardCss();
          mo.disconnect();
        },
        { once: true }
      );
    } catch (_) {
      document.addEventListener('DOMContentLoaded', injectAmbientGuardCss, { once: true });
    }
  }

  try {
    Object.defineProperty(window, '__OMNI_HW_MEDIA_EXT__', {
      value: Object.freeze({
        version: '2.0.0',
        maxH264Height: MAX_H264_HEIGHT,
        maxH264Fps: MAX_H264_FPS,
        blocksVp9Av1: true,
      }),
      configurable: false,
      enumerable: true,
      writable: false,
    });
  } catch (_) {}
})();
