(() => {
  'use strict';

  function isValidOctet(part) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    return n >= 0 && n <= 255;
  }

  function isPrivateLanHost(hostnameRaw) {
    const host = String(hostnameRaw || '')
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, '');
    if (!host) return false;
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
    if (host.endsWith('.local')) return true;

    const parts = host.split('.');
    if (parts.length !== 4 || !parts.every(isValidOctet)) return false;
    const a = Number(parts[0]);
    const b = Number(parts[1]);
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 127) return true;
    return false;
  }

  const hostname = (window.location && window.location.hostname) || '';
  if (!isPrivateLanHost(hostname)) return;

  const GUARD_SYM = Symbol.for('__omni_lan_camera_guard_v2');
  if (window[GUARD_SYM]) return;
  try {
    Object.defineProperty(window, GUARD_SYM, {
      value: true,
      configurable: false,
      enumerable: false,
      writable: false,
    });
  } catch (_) {}

  const STYLE_ID = 'omni-lan-camera-guard-style';
  const SHADOW_STYLE_ATTR = 'data-omni-camera-shadow-style';
  const BG_YIELD_ATTR = 'data-omni-camera-bg-yield';
  const SEEK_COOLDOWN_MS = 4000;
  const STRAND_RESCUE_COOLDOWN_MS = 350;
  const MIN_CATCHUP_LAG_SEC = 2.0;
  const EMERGENCY_SEEK_LAG_SEC = 4.5;
  const CATCHUP_RATE_MIN = 1.08;
  const CATCHUP_RATE_MAX = 1.35;
  const SLOWDOWN_RATE_FLOOR = 0.75;
  const TARGET_LIVE_CUSHION_SEC = 0.8;
  const SAFE_REMOVE_BEHIND_CT_SEC = 1.5;
  const SAFE_REMOVE_BEHIND_LIVE_SEC = 8.5;
  const MAX_SAFE_BUFFER_SPAN_SEC = 24.0;

  const lastEmergencySeekAt = new WeakMap();
  const lastStrandRescueAt = new WeakMap();
  const patchedShadowRoots = new WeakSet();
  const sbToMediaSource = new WeakMap();
  const blobUrlToMediaSource = new Map();
  const msToVideo = new WeakMap();
  const patchedCustomElementCtors = new WeakSet();

  let guardActive = false;
  let activationReason = '';
  let catchupTimer = null;
  let detectTimer = null;
  let detectObserver = null;
  let playbackRatePatched = false;
  let currentTimePatched = false;
  let mseRemovePatched = false;
  let customElementsPatched = false;
  let nativePlaybackRateDesc = null;
  let nativeCurrentTimeDesc = null;

  let publicMarker = Object.freeze({
    version: '2.3.0',
    active: false,
    standby: true,
    hevcBridgeEnabled: true,
  });

  try {
    Object.defineProperty(window, '__OMNI_LAN_CAMERA_GUARD__', {
      get() {
        return publicMarker;
      },
      configurable: false,
      enumerable: true,
    });
  } catch (_) {}

  function setNativePlaybackRate(video, rate) {
    try {
      if (nativePlaybackRateDesc && typeof nativePlaybackRateDesc.set === 'function') {
        nativePlaybackRateDesc.set.call(video, rate);
      } else {
        video.playbackRate = rate;
      }
    } catch (_) {}
  }

  function setNativeCurrentTime(video, targetTime) {
    try {
      if (nativeCurrentTimeDesc && typeof nativeCurrentTimeDesc.set === 'function') {
        nativeCurrentTimeDesc.set.call(video, targetTime);
      } else {
        video.currentTime = targetTime;
      }
    } catch (_) {}
  }

  // Eliminate VideoRTC's infinite `currentTime = end - 5` seek livelock:
  // VideoRTC checks `if (video.currentTime < end - 5) video.currentTime = end - 5` on every
  // incoming 40ms fMP4 chunk. Seeking to `end - 5` flushes VA-API (`readyState=1`) and immediately
  // re-triggers on the next 40ms chunk before the seek finishes! Upgrade stale seeks straight to
  // `liveEnd - 0.8` and throttle redundant in-flight seeks so the H.264 decoder completes cleanly.
  function patchCurrentTimeAntiLivelock() {
    if (currentTimePatched) return;
    currentTimePatched = true;
    try {
      if (typeof HTMLMediaElement !== 'function' || !HTMLMediaElement.prototype) return;
      const desc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
      if (!desc || typeof desc.set !== 'function' || typeof desc.get !== 'function' || !desc.configurable) {
        return;
      }
      nativeCurrentTimeDesc = desc;
      Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
        configurable: true,
        enumerable: desc.enumerable,
        get: desc.get,
        set(rawTarget) {
          const target = Number(rawTarget);
          if (
            guardActive &&
            Number.isFinite(target) &&
            isLiveVideoElement(this) &&
            !(typeof MediaStream === 'function' && this.srcObject instanceof MediaStream)
          ) {
            try {
              const buffered = this.buffered;
              if (buffered && buffered.length > 0) {
                const lastIdx = buffered.length - 1;
                const firstStart = buffered.start(0);
                const lastStart = buffered.start(lastIdx);
                const liveEdge = buffered.end(lastIdx);
                const cur = desc.get.call(this);
                if (Number.isFinite(liveEdge) && Number.isFinite(cur)) {
                  const now = Date.now();
                  const stranded =
                    (Number.isFinite(firstStart) && cur < firstStart - 0.05) ||
                    (buffered.length > 1 && Number.isFinite(lastStart) && cur < lastStart - 0.05);
                  const prevSeek = lastEmergencySeekAt.get(this) || 0;
                  // If VideoRTC tries to repeatedly seek while a seek is already in-flight or within cooldown
                  // and playback is already inside a valid buffered range, drop the redundant flush!
                  if (!stranded && (this.seeking || now - prevSeek < SEEK_COOLDOWN_MS)) {
                    return undefined;
                  }
                  const safeFloor = Number.isFinite(lastStart) ? lastStart + 0.05 : 0;
                  let nextTarget = target;
                  // If caller seeks into stale territory (`>= 2.5s` behind live edge, e.g. VideoRTC `end - 5`),
                  // jump straight to `liveEdge - 0.8s` so the next 40ms chunk cannot re-trigger `ct < end - 5`!
                  if (liveEdge - nextTarget >= 2.5 || nextTarget < safeFloor) {
                    nextTarget = Math.min(
                      liveEdge - 0.05,
                      Math.max(safeFloor, liveEdge - TARGET_LIVE_CUSHION_SEC)
                    );
                  }
                  lastEmergencySeekAt.set(this, now);
                  lastStrandRescueAt.set(this, now);
                  const res = desc.set.call(this, nextTarget);
                  setNativePlaybackRate(this, 1.0);
                  return res;
                }
              }
            } catch (_) {}
          }
          return desc.set.call(this, rawTarget);
        },
      });
    } catch (_) {}
  }

  function isLiveVideoElement(video) {
    if (!video) return false;
    const hasLiveDuration =
      video.duration === Infinity || Number.isNaN(video.duration);
    if (!hasLiveDuration) return false;
    if (video.readyState >= 1) return true;
    if (typeof MediaStream === 'function' && video.srcObject instanceof MediaStream) {
      return true;
    }
    if (typeof video.currentSrc === 'string' && video.currentSrc.startsWith('blob:')) {
      return true;
    }
    return false;
  }

  function collectMediaNodes() {
    const videos = [];
    const shadowRoots = [];
    let hasCameraCustomElement = false;
    const seenRoots = new Set();

    function walkRoot(root) {
      if (!root || seenRoots.has(root)) return;
      seenRoots.add(root);
      if (root !== document) {
        shadowRoots.push(root);
      }
      let elements;
      try {
        elements = root.querySelectorAll('*');
      } catch (_) {
        return;
      }
      for (let i = 0; i < elements.length; i += 1) {
        const el = elements[i];
        const tag = el.tagName ? el.tagName.toLowerCase() : '';
        if (tag === 'video-rtc' || tag === 'video-stream') {
          hasCameraCustomElement = true;
        } else if (tag === 'video') {
          videos.push(el);
        }
        if (el.shadowRoot) {
          walkRoot(el.shadowRoot);
        }
      }
    }

    if (document && document.documentElement) {
      walkRoot(document);
    }
    return { videos, shadowRoots, hasCameraCustomElement };
  }

  // Track MediaSource <-> SourceBuffer <-> HTMLVideoElement ownership so SourceBuffer.remove
  // never deletes the active H.264 GOP currently being decoded.
  function patchMseSafeRemove() {
    if (mseRemovePatched) return;
    mseRemovePatched = true;

    try {
      if (typeof URL === 'function' && typeof URL.createObjectURL === 'function') {
        const origCreateObjectURL = URL.createObjectURL;
        URL.createObjectURL = new Proxy(origCreateObjectURL, {
          apply(target, thisArg, args) {
            const url = Reflect.apply(target, thisArg, args);
            try {
              const obj = args && args[0];
              if (
                typeof url === 'string' &&
                obj &&
                ((typeof MediaSource === 'function' && obj instanceof MediaSource) ||
                  (typeof ManagedMediaSource === 'function' && obj instanceof ManagedMediaSource))
              ) {
                blobUrlToMediaSource.set(url, obj);
                if (blobUrlToMediaSource.size > 128) {
                  const firstKey = blobUrlToMediaSource.keys().next().value;
                  if (firstKey !== undefined) blobUrlToMediaSource.delete(firstKey);
                }
              }
            } catch (_) {}
            return url;
          },
        });
      }
    } catch (_) {}

    try {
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
    } catch (_) {}

    function wrapMediaSourceProto(Ctor) {
      if (!Ctor || !Ctor.prototype || typeof Ctor.prototype.addSourceBuffer !== 'function') return;
      try {
        const origAddSB = Ctor.prototype.addSourceBuffer;
        Ctor.prototype.addSourceBuffer = new Proxy(origAddSB, {
          apply(target, thisArg, args) {
            const sb = Reflect.apply(target, thisArg, args);
            try {
              if (sb) sbToMediaSource.set(sb, thisArg);
            } catch (_) {}
            return sb;
          },
        });
      } catch (_) {}
    }

    wrapMediaSourceProto(typeof MediaSource === 'function' ? MediaSource : null);
    wrapMediaSourceProto(typeof ManagedMediaSource === 'function' ? ManagedMediaSource : null);

    try {
      if (
        typeof SourceBuffer === 'function' &&
        SourceBuffer.prototype &&
        typeof SourceBuffer.prototype.remove === 'function'
      ) {
        const origRemove = SourceBuffer.prototype.remove;
        SourceBuffer.prototype.remove = new Proxy(origRemove, {
          apply(target, thisArg, args) {
            if (guardActive && args && args.length >= 2) {
              try {
                const start = Number(args[0]);
                const requestedEnd = Number(args[1]);
                const buffered = thisArg && thisArg.buffered;
                if (
                  buffered &&
                  buffered.length > 0 &&
                  Number.isFinite(start) &&
                  Number.isFinite(requestedEnd)
                ) {
                  const firstStart = buffered.start(0);
                  const liveEnd = buffered.end(buffered.length - 1);
                  const totalSpan = liveEnd - firstStart;
                  const ms = sbToMediaSource.get(thisArg);
                  let ownerVideo = ms ? msToVideo.get(ms) : null;
                  if (ownerVideo && !ownerVideo.isConnected) ownerVideo = null;

                  // Fallback match by buffered range if srcObject/ManagedMediaSource was used
                  if (!ownerVideo && ms) {
                    const { videos } = collectMediaNodes();
                    for (let i = 0; i < videos.length; i += 1) {
                      const cand = videos[i];
                      if (cand && cand.srcObject === ms) {
                        ownerVideo = cand;
                        msToVideo.set(ms, cand);
                        break;
                      }
                    }
                  }

                  const ct =
                    ownerVideo && Number.isFinite(ownerVideo.currentTime)
                      ? ownerVideo.currentTime
                      : NaN;

                  // Never evict the active GOP around currentTime (causes single-range stranding & waiting spinner)
                  let safeEnd = requestedEnd;
                  if (Number.isFinite(liveEnd)) {
                    safeEnd = Math.min(safeEnd, liveEnd - SAFE_REMOVE_BEHIND_LIVE_SEC);
                  }
                  if (Number.isFinite(ct)) {
                    safeEnd = Math.min(safeEnd, ct - SAFE_REMOVE_BEHIND_CT_SEC);
                  }

                  if (totalSpan <= MAX_SAFE_BUFFER_SPAN_SEC) {
                    if (!Number.isFinite(safeEnd) || safeEnd <= start + 0.25) {
                      return undefined;
                    }
                    if (safeEnd < requestedEnd) {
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
  }

  // Prevent go2rtc VideoRTC / VideoStream from disconnecting all WebSockets & clearing video.src=''
  // 5 seconds after switching tabs (`visibilitychange` -> `disconnectedCallback` -> `ondisconnect`).
  function patchCameraCustomElementKeepAlive() {
    if (customElementsPatched) return;
    customElementsPatched = true;

    function patchProto(ctor) {
      if (!ctor || !ctor.prototype || patchedCustomElementCtors.has(ctor)) return;
      patchedCustomElementCtors.add(ctor);
      const proto = ctor.prototype;

      if (typeof proto.oninit === 'function') {
        const origOninit = proto.oninit;
        proto.oninit = function (...args) {
          try {
            // Keep VideoRTC connected across tab switches; paint-only BG yield handles GPU savings.
            this.background = true;
            this.visibilityCheck = false;
          } catch (_) {}
          return origOninit.apply(this, args);
        };
      }

      if (typeof proto.disconnectedCallback === 'function') {
        const origDisconnected = proto.disconnectedCallback;
        proto.disconnectedCallback = function (...args) {
          // Only disconnect when the element is genuinely removed from the DOM (e.g. closing fullscreen),
          // NEVER when still attached to DOM during a background tab switch.
          if (this && this.isConnected) {
            return undefined;
          }
          try {
            this.background = false;
          } catch (_) {}
          return origDisconnected.apply(this, args);
        };
      }
    }

    try {
      if (window.customElements && typeof window.customElements.define === 'function') {
        const origDefine = window.customElements.define.bind(window.customElements);
        window.customElements.define = function (name, ctor, options) {
          const lower = String(name || '').toLowerCase();
          if (
            lower === 'video-stream' ||
            lower === 'video-rtc' ||
            (ctor &&
              ctor.prototype &&
              typeof ctor.prototype.ondisconnect === 'function' &&
              typeof ctor.prototype.onmse === 'function')
          ) {
            patchProto(ctor);
            activateGuard('custom-element-define:' + lower);
          }
          return origDefine(name, ctor, options);
        };

        for (const knownName of ['video-stream', 'video-rtc']) {
          try {
            const existing = window.customElements.get(knownName);
            if (existing) patchProto(existing);
          } catch (_) {}
        }
      }
    } catch (_) {}
  }

  function injectLightDomStyles() {
    try {
      if (document.getElementById(STYLE_ID)) return true;
      const hostEl = document.head || document.documentElement;
      if (!hostEl) return false;
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent =
        'video, video-rtc, video-stream { contain: layout paint; }\n' +
        'html[' + BG_YIELD_ATTR + '="1"] video, ' +
        'html[' + BG_YIELD_ATTR + '="1"] video-rtc video, ' +
        'html[' + BG_YIELD_ATTR + '="1"] video-stream video { ' +
        'visibility: hidden !important; opacity: 0 !important; }';
      hostEl.appendChild(style);
      return true;
    } catch (_) {
      return false;
    }
  }

  function ensureShadowRootStyles(shadowRoots) {
    for (let i = 0; i < shadowRoots.length; i += 1) {
      const sr = shadowRoots[i];
      if (!sr || patchedShadowRoots.has(sr)) continue;
      patchedShadowRoots.add(sr);
      try {
        if (!sr.querySelector('style[' + SHADOW_STYLE_ATTR + '="1"]')) {
          const st = document.createElement('style');
          st.setAttribute(SHADOW_STYLE_ATTR, '1');
          st.textContent =
            'video, video-rtc, video-stream { contain: layout paint; }\n' +
            'video[' + BG_YIELD_ATTR + '="1"] { ' +
            'visibility: hidden !important; opacity: 0 !important; }';
          sr.appendChild(st);
        }
      } catch (_) {}
    }
  }

  function patchPlaybackRateClamp() {
    if (playbackRatePatched) return;
    playbackRatePatched = true;
    try {
      if (typeof HTMLMediaElement !== 'function' || !HTMLMediaElement.prototype) return;
      const desc = Object.getOwnPropertyDescriptor(
        HTMLMediaElement.prototype,
        'playbackRate'
      );
      if (!desc || typeof desc.set !== 'function' || !desc.configurable) return;
      nativePlaybackRateDesc = desc;
      Object.defineProperty(HTMLMediaElement.prototype, 'playbackRate', {
        configurable: true,
        enumerable: desc.enumerable,
        get: desc.get,
        set(nextRate) {
          let rate = Number(nextRate);
          if (guardActive && Number.isFinite(rate) && isLiveVideoElement(this)) {
            // Allow VideoRTC's gentle 0.75..1.35 buffer-cushion rates untouched so playback never starves
            // into waiting spinners, while clamping extreme surges (>1.35x) and stalls (<0.75x).
            if (rate > CATCHUP_RATE_MAX) {
              rate = CATCHUP_RATE_MAX;
            } else if (rate > 0 && rate < SLOWDOWN_RATE_FLOOR) {
              rate = SLOWDOWN_RATE_FLOOR;
            }
          }
          return desc.set.call(this, rate);
        },
      });
    } catch (_) {}
  }

  function applyPaintYield(hidden) {
    if (!guardActive) return;
    try {
      const root = document.documentElement;
      if (root) {
        if (hidden) {
          root.setAttribute(BG_YIELD_ATTR, '1');
        } else {
          root.removeAttribute(BG_YIELD_ATTR);
        }
      }
      const { videos, shadowRoots } = collectMediaNodes();
      ensureShadowRootStyles(shadowRoots);
      for (let i = 0; i < videos.length; i += 1) {
        const v = videos[i];
        if (!v) continue;
        if (hidden) {
          v.setAttribute(BG_YIELD_ATTR, '1');
        } else {
          v.removeAttribute(BG_YIELD_ATTR);
        }
      }
    } catch (_) {}
  }

  function rescueVideoIfStranded(v, now) {
    if (!v || !v.isConnected || v.ended) return false;
    if (typeof MediaStream === 'function' && v.srcObject instanceof MediaStream) return false;
    if (!isLiveVideoElement(v)) return false;

    try {
      const buffered = v.buffered;
      if (!buffered || buffered.length === 0) return false;
      const lastIdx = buffered.length - 1;
      const firstStart = buffered.start(0);
      const lastStart = buffered.start(lastIdx);
      const liveEdge = buffered.end(lastIdx);
      if (!Number.isFinite(liveEdge)) return false;

      // Single-range OR multi-range stranding: currentTime sits in an evicted/unbuffered void!
      const strandedBeforeFirst = Number.isFinite(firstStart) && v.currentTime < firstStart - 0.05;
      const strandedBeforeGap =
        buffered.length > 1 && Number.isFinite(lastStart) && v.currentTime < lastStart - 0.05;
      if (!strandedBeforeFirst && !strandedBeforeGap) return false;

      const prevRescue = lastStrandRescueAt.get(v) || 0;
      if (now - prevRescue < STRAND_RESCUE_COOLDOWN_MS) return false;
      lastStrandRescueAt.set(v, now);

      const safeFloor = Number.isFinite(lastStart) ? lastStart + 0.05 : 0;
      const cushionTarget = liveEdge - TARGET_LIVE_CUSHION_SEC;
      const targetTime = Math.min(liveEdge - 0.05, Math.max(safeFloor, cushionTarget));
      if (Number.isFinite(targetTime) && targetTime >= safeFloor) {
        lastEmergencySeekAt.set(v, now);
        setNativeCurrentTime(v, targetTime);
        setNativePlaybackRate(v, 1.0);
        if (v.paused) {
          const p = v.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        }
        return true;
      }
    } catch (_) {}
    return false;
  }

  function runGentleLiveCatchup(forceResumeSnap = false) {
    if (!guardActive || document.hidden) return;
    const { videos, shadowRoots } = collectMediaNodes();
    ensureShadowRootStyles(shadowRoots);
    const now = Date.now();

    for (let i = 0; i < videos.length; i += 1) {
      const v = videos[i];
      if (!v || !v.isConnected || v.paused || v.ended) continue;
      // WebRTC MediaStream tracks manage their own jitter buffer; never seek srcObject streams
      if (typeof MediaStream === 'function' && v.srcObject instanceof MediaStream) continue;
      if (!isLiveVideoElement(v)) continue;

      if (rescueVideoIfStranded(v, now)) continue;

      try {
        const buffered = v.buffered;
        if (!buffered || buffered.length === 0) continue;
        const lastIdx = buffered.length - 1;
        const lastStart = buffered.start(lastIdx);
        const liveEdge = buffered.end(lastIdx);
        if (!Number.isFinite(liveEdge)) continue;

        const lag = liveEdge - v.currentTime;
        if (!Number.isFinite(lag)) continue;

        const seekThreshold = forceResumeSnap ? 2.0 : EMERGENCY_SEEK_LAG_SEC;
        if (lag > seekThreshold) {
          const prevSeek = lastEmergencySeekAt.get(v) || 0;
          if (forceResumeSnap || (!v.seeking && now - prevSeek >= SEEK_COOLDOWN_MS)) {
            lastEmergencySeekAt.set(v, now);
            const safeFloor = Number.isFinite(lastStart) ? lastStart + 0.05 : 0;
            const targetTime = Math.min(
              liveEdge - 0.05,
              Math.max(safeFloor, liveEdge - TARGET_LIVE_CUSHION_SEC)
            );
            setNativeCurrentTime(v, targetTime);
            setNativePlaybackRate(v, 1.0);
          } else if (Math.abs(v.playbackRate - CATCHUP_RATE_MAX) >= 0.02) {
            setNativePlaybackRate(v, CATCHUP_RATE_MAX);
          }
        } else if (lag >= MIN_CATCHUP_LAG_SEC) {
          const rawRate = 1.0 + (lag - 1.5) * 0.08;
          const clampedRate =
            Math.round(
              Math.min(CATCHUP_RATE_MAX, Math.max(CATCHUP_RATE_MIN, rawRate)) * 100
            ) / 100;
          if (Math.abs(v.playbackRate - clampedRate) >= 0.02) {
            setNativePlaybackRate(v, clampedRate);
          }
        }
      } catch (_) {}
    }
  }

  function activateGuard(reason) {
    if (guardActive) return;
    guardActive = true;
    activationReason = reason || 'detected';
    publicMarker = Object.freeze({
      version: '2.3.0',
      active: true,
      standby: false,
      reason: activationReason,
      keepAliveEnabled: true,
      safeRemoveEnabled: true,
      antiLivelockEnabled: true,
      hevcBridgeEnabled: true,
    });

    if (detectObserver) {
      try {
        detectObserver.disconnect();
      } catch (_) {}
      detectObserver = null;
    }
    if (detectTimer) {
      clearTimeout(detectTimer);
      detectTimer = null;
    }

    patchMseSafeRemove();
    patchCurrentTimeAntiLivelock();
    patchPlaybackRateClamp();
    if (!injectLightDomStyles()) {
      document.addEventListener('DOMContentLoaded', injectLightDomStyles, { once: true });
    }

    if (document.hidden) {
      applyPaintYield(true);
    }

    if (!catchupTimer) {
      catchupTimer = setInterval(runGentleLiveCatchup, 1200);
    }
  }

  function evaluateActivation() {
    if (guardActive) return true;
    const port = String((window.location && window.location.port) || '');
    if (port === '1984') {
      activateGuard('port-1984');
      return true;
    }

    const { videos, hasCameraCustomElement } = collectMediaNodes();
    if (hasCameraCustomElement) {
      activateGuard('custom-camera-element');
      return true;
    }

    let liveCount = 0;
    for (let i = 0; i < videos.length; i += 1) {
      if (isLiveVideoElement(videos[i])) {
        liveCount += 1;
      }
    }
    if (liveCount >= 2) {
      activateGuard('multi-live-video');
      return true;
    }
    return false;
  }

  function scheduleDetection() {
    if (guardActive || detectTimer) return;
    detectTimer = setTimeout(() => {
      detectTimer = null;
      evaluateActivation();
    }, 350);
  }

  // Intercept go2rtc MSE WebSocket handshakes when native HEVC decoding is unavailable
  // (e.g. Haswell / Chromium Linux builds without ff_hevc_decoder). H.264/VP9/AV1 streams
  // pass through untouched with zero overhead.
  const activeHevcSessions = new Set();
  let hevcBridgeInstalled = false;
  let hevcSessionSeq = 0;

  function installGo2RtcHevcBridge() {
    if (hevcBridgeInstalled) return;
    hevcBridgeInstalled = true;
    const NativeWebSocket = window.WebSocket;
    if (typeof NativeWebSocket !== 'function') return;

    let nativeHevcSupported = false;
    try {
      nativeHevcSupported =
        typeof MediaSource === 'function' &&
        typeof MediaSource.isTypeSupported === 'function' &&
        MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L153.B0"');
    } catch (_) {}
    if (nativeHevcSupported) return;

    const BRIDGE_WS_URL = 'ws://127.0.0.1:19845/transcode';
    const BRIDGE_OPEN_TIMEOUT_MS = 2500;
    const MAX_BRIDGE_BUF_BYTES = 4 * 1024 * 1024;
    const bridgeCallbacks = new Map();
    let bridgeListenerAttached = false;

    function ensureBridgeMessageListener() {
      if (bridgeListenerAttached) return;
      bridgeListenerAttached = true;
      window.addEventListener('message', (ev) => {
        if (ev.source !== window || !ev.data || ev.data.__omniHevcBridge !== 'res') return;
        const cb = bridgeCallbacks.get(ev.data.sid);
        if (cb) cb(ev.data);
      });
    }

    function openHevcBridgeSession(handlers) {
      const useExtRelay =
        document.documentElement &&
        document.documentElement.getAttribute('data-omni-hevc-bridge') === '1';
      let closed = false;
      let opened = false;
      let queuedBytes = 0;
      const queue = [];

      function flushQueue(sendFn) {
        while (queue.length > 0) {
          const buf = queue.shift();
          queuedBytes = Math.max(0, queuedBytes - buf.byteLength);
          sendFn(buf);
        }
      }

      if (useExtRelay) {
        ensureBridgeMessageListener();
        hevcSessionSeq += 1;
        const sid = 'omni-hevc-' + hevcSessionSeq + '-' + Date.now();
        const sendViaRelay = (buf) => {
          try {
            window.postMessage({ __omniHevcBridge: 'req', cmd: 'chunk', sid, buf }, '*', [buf]);
          } catch (_) {
            try {
              window.postMessage({ __omniHevcBridge: 'req', cmd: 'chunk', sid, buf }, '*');
            } catch (_e) {}
          }
        };

        const timer = setTimeout(() => {
          if (!opened && !closed) {
            closed = true;
            bridgeCallbacks.delete(sid);
            try {
              window.postMessage({ __omniHevcBridge: 'req', cmd: 'close', sid }, '*');
            } catch (_) {}
            handlers.onError('timeout');
          }
        }, BRIDGE_OPEN_TIMEOUT_MS);

        bridgeCallbacks.set(sid, (msg) => {
          if (closed) return;
          if (msg.type === 'open') {
            opened = true;
            clearTimeout(timer);
            flushQueue(sendViaRelay);
            handlers.onOpen();
          } else if (msg.type === 'text') {
            handlers.onText(msg.data);
          } else if (msg.type === 'bin' && msg.buf) {
            handlers.onBinary(msg.buf);
          } else if (msg.type === 'error') {
            clearTimeout(timer);
            closed = true;
            bridgeCallbacks.delete(sid);
            handlers.onError('bridge-error');
          } else if (msg.type === 'close') {
            clearTimeout(timer);
            closed = true;
            bridgeCallbacks.delete(sid);
            handlers.onClose(msg.code || 1000);
          }
        });

        try {
          window.postMessage({ __omniHevcBridge: 'req', cmd: 'open', sid }, '*');
        } catch (_) {
          clearTimeout(timer);
          closed = true;
          bridgeCallbacks.delete(sid);
          handlers.onError('postmessage-failed');
        }

        return {
          send(data) {
            if (closed) return;
            const ab =
              data instanceof ArrayBuffer
                ? data.slice(0)
                : ArrayBuffer.isView(data)
                  ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
                  : null;
            if (!ab || ab.byteLength === 0) return;
            if (opened) {
              sendViaRelay(ab);
            } else if (queuedBytes + ab.byteLength <= MAX_BRIDGE_BUF_BYTES) {
              queue.push(ab);
              queuedBytes += ab.byteLength;
            }
          },
          close() {
            if (closed) return;
            closed = true;
            clearTimeout(timer);
            queue.length = 0;
            queuedBytes = 0;
            bridgeCallbacks.delete(sid);
            try {
              window.postMessage({ __omniHevcBridge: 'req', cmd: 'close', sid }, '*');
            } catch (_) {}
          },
        };
      }

      // Direct loopback fallback (e.g. Electron renderer or environments without isolated relay).
      let bws;
      try {
        bws = new NativeWebSocket(BRIDGE_WS_URL);
        bws.binaryType = 'arraybuffer';
      } catch (_) {
        setTimeout(() => handlers.onError('ws-construct-failed'), 0);
        return { send() {}, close() {} };
      }

      const timer = setTimeout(() => {
        if (!opened && !closed) {
          closed = true;
          try {
            bws.close();
          } catch (_) {}
          handlers.onError('timeout');
        }
      }, BRIDGE_OPEN_TIMEOUT_MS);

      bws.addEventListener('open', () => {
        if (closed) return;
        opened = true;
        clearTimeout(timer);
        flushQueue((buf) => {
          try {
            bws.send(buf);
          } catch (_) {}
        });
        handlers.onOpen();
      });
      bws.addEventListener('message', (ev) => {
        if (closed) return;
        if (typeof ev.data === 'string') {
          handlers.onText(ev.data);
        } else if (ev.data instanceof ArrayBuffer) {
          handlers.onBinary(ev.data);
        }
      });
      bws.addEventListener('error', () => {
        if (closed) return;
        clearTimeout(timer);
        closed = true;
        handlers.onError('bridge-ws-error');
      });
      bws.addEventListener('close', (ev) => {
        clearTimeout(timer);
        if (closed) return;
        closed = true;
        handlers.onClose((ev && ev.code) || 1000);
      });

      return {
        send(data) {
          if (closed) return;
          if (opened && bws.readyState === NativeWebSocket.OPEN) {
            try {
              bws.send(data);
            } catch (_) {}
          } else {
            const len = data && data.byteLength ? data.byteLength : 0;
            if (len > 0 && queuedBytes + len <= MAX_BRIDGE_BUF_BYTES) {
              queue.push(data);
              queuedBytes += len;
            }
          }
        },
        close() {
          if (closed) return;
          closed = true;
          clearTimeout(timer);
          queue.length = 0;
          queuedBytes = 0;
          try {
            if (bws.readyState === NativeWebSocket.CONNECTING || bws.readyState === NativeWebSocket.OPEN) {
              bws.close(1000, 'client closed');
            }
          } catch (_) {}
        },
      };
    }

    function isLanWsUrl(rawUrl) {
      try {
        const parsed = new URL(String(rawUrl), window.location.href);
        if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return false;
        if (parsed.hostname === '127.0.0.1' && parsed.port === '19845') return false;
        return isPrivateLanHost(parsed.hostname);
      } catch (_) {
        return false;
      }
    }

    function createProxiedWebSocket(rawUrl, protocols) {
      const wsUrlStr = String(rawUrl);
      const upstream =
        protocols !== undefined
          ? new NativeWebSocket(rawUrl, protocols)
          : new NativeWebSocket(rawUrl);

      if (!isLanWsUrl(wsUrlStr)) {
        return upstream;
      }

      const listeners = new Map();
      const handlers = {
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
      };
      let activeWs = upstream;
      let hevcWs = null;
      let bridgeSession = null;
      let state = 'idle'; // idle | probing | passthrough | upgrading | transcoding | closed
      let lastMseOffer = '';
      let fallbackEventData = null;
      let desiredBinaryType = upstream.binaryType || 'blob';
      let userClosed = false;
      let bridgeMseSent = false;

      function emit(type, event) {
        const propHandler = handlers['on' + type];
        if (typeof propHandler === 'function') {
          try {
            propHandler.call(proxy, event);
          } catch (_) {}
        }
        const set = listeners.get(type);
        if (set) {
          for (const entry of Array.from(set)) {
            if (entry.options && entry.options.once) {
              set.delete(entry);
            }
            try {
              if (typeof entry.fn === 'function') {
                entry.fn.call(proxy, event);
              } else if (entry.fn && typeof entry.fn.handleEvent === 'function') {
                entry.fn.handleEvent(event);
              }
            } catch (_) {}
          }
        }
      }

      function emitMessage(data) {
        emit('message', new MessageEvent('message', { data, origin: wsUrlStr }));
      }

      function emitClose(code, reason, wasClean) {
        if (state === 'closed') return;
        state = 'closed';
        activeHevcSessions.delete(cleanupSession);
        if (bridgeSession) {
          bridgeSession.close();
          bridgeSession = null;
        }
        let closeEv;
        try {
          closeEv = new CloseEvent('close', { code: code || 1000, reason: reason || '', wasClean: Boolean(wasClean) });
        } catch (_) {
          closeEv = new Event('close');
        }
        emit('close', closeEv);
      }

      function cleanupSession() {
        userClosed = true;
        if (bridgeSession) {
          bridgeSession.close();
          bridgeSession = null;
        }
        if (hevcWs) {
          try {
            if (hevcWs.readyState === NativeWebSocket.CONNECTING || hevcWs.readyState === NativeWebSocket.OPEN) {
              hevcWs.close(1000, 'pagehide');
            }
          } catch (_) {}
          hevcWs = null;
        }
        if (activeWs && activeWs !== hevcWs) {
          try {
            if (activeWs.readyState === NativeWebSocket.CONNECTING || activeWs.readyState === NativeWebSocket.OPEN) {
              activeWs.close(1000, 'pagehide');
            }
          } catch (_) {}
        }
        state = 'closed';
      }

      function failBackToOriginal() {
        if (userClosed || state === 'closed') return;
        if (bridgeSession) {
          bridgeSession.close();
          bridgeSession = null;
        }
        if (hevcWs) {
          try {
            hevcWs.close(1000, 'fallback');
          } catch (_) {}
          hevcWs = null;
        }
        state = 'passthrough';
        if (fallbackEventData !== null) {
          const d = fallbackEventData;
          fallbackEventData = null;
          emitMessage(d);
        } else {
          emit('error', new Event('error'));
          emitClose(1011, 'hevc bridge unavailable', false);
        }
      }

      function startHevcUpgrade() {
        state = 'upgrading';
        activeHevcSessions.add(cleanupSession);
        try {
          upstream.close(1000, 'upgrading-to-hevc-bridge');
        } catch (_) {}

        try {
          hevcWs =
            protocols !== undefined
              ? new NativeWebSocket(rawUrl, protocols)
              : new NativeWebSocket(rawUrl);
          hevcWs.binaryType = 'arraybuffer';
        } catch (_) {
          failBackToOriginal();
          return;
        }

        let confirmedHevc = false;

        hevcWs.addEventListener('open', () => {
          if (userClosed || state === 'closed') {
            try {
              hevcWs.close(1000, 'cancelled');
            } catch (_) {}
            return;
          }
          try {
            hevcWs.send(
              JSON.stringify({
                type: 'mse',
                value: lastMseOffer + ',hvc1.1.6.L153.B0',
              })
            );
          } catch (_) {
            failBackToOriginal();
          }
        });

        hevcWs.addEventListener('message', (ev) => {
          if (userClosed || state === 'closed') return;
          if (!confirmedHevc) {
            if (typeof ev.data === 'string') {
              let msg = null;
              try {
                msg = JSON.parse(ev.data);
              } catch (_) {}
              if (
                msg &&
                msg.type === 'mse' &&
                typeof msg.value === 'string' &&
                /(?:hvc1|hev1)/i.test(msg.value)
              ) {
                confirmedHevc = true;
                state = 'transcoding';
                bridgeMseSent = false;
                activateGuard('hevc-bridge');
                bridgeSession = openHevcBridgeSession({
                  onOpen() {},
                  onText(text) {
                    if (userClosed || state === 'closed') return;
                    try {
                      const parsed = JSON.parse(text);
                      if (parsed && parsed.type === 'mse') {
                        bridgeMseSent = true;
                      } else if (parsed && parsed.type === 'error' && !bridgeMseSent) {
                        failBackToOriginal();
                        return;
                      }
                    } catch (_) {}
                    emitMessage(text);
                  },
                  onBinary(buf) {
                    if (userClosed || state === 'closed') return;
                    if (desiredBinaryType === 'blob') {
                      emitMessage(new Blob([buf]));
                    } else {
                      emitMessage(buf);
                    }
                  },
                  onError() {
                    if (userClosed || state === 'closed') return;
                    if (!bridgeMseSent) {
                      failBackToOriginal();
                    } else {
                      emit('error', new Event('error'));
                    }
                  },
                  onClose(code) {
                    if (userClosed || state === 'closed') return;
                    if (!bridgeMseSent) {
                      failBackToOriginal();
                    } else {
                      emitClose(code, 'bridge closed', code === 1000);
                    }
                  },
                });
                return;
              }
              // Camera is genuinely non-HEVC (e.g. audio-only); pass through cleanly.
              activeWs = hevcWs;
              state = 'passthrough';
              emitMessage(ev.data);
              return;
            }
            return;
          }

          if (state === 'transcoding' && bridgeSession && ev.data instanceof ArrayBuffer) {
            bridgeSession.send(ev.data);
          } else if (state === 'passthrough') {
            emitMessage(ev.data);
          }
        });

        hevcWs.addEventListener('error', () => {
          if (userClosed || state === 'closed') return;
          if (!confirmedHevc) {
            failBackToOriginal();
          } else {
            emit('error', new Event('error'));
          }
        });

        hevcWs.addEventListener('close', (ev) => {
          if (userClosed || state === 'closed') return;
          if (!confirmedHevc) {
            failBackToOriginal();
          } else {
            emitClose(ev.code, ev.reason, ev.wasClean);
          }
        });
      }

      upstream.addEventListener('open', (ev) => {
        if (userClosed || state === 'upgrading' || state === 'transcoding') return;
        emit('open', ev);
      });

      upstream.addEventListener('message', (ev) => {
        if (userClosed || state === 'upgrading' || state === 'transcoding') return;
        if (state === 'probing') {
          if (typeof ev.data === 'string') {
            let msg = null;
            try {
              msg = JSON.parse(ev.data);
            } catch (_) {}
            if (msg && msg.type === 'mse' && typeof msg.value === 'string') {
              const val = msg.value;
              const hasSupportedVideo = /\b(?:avc1|avc3|vp0?8|vp0?9|av01)\b/i.test(val);
              const hasHevc = /(?:hvc1|hev1)/i.test(val);
              if (hasSupportedVideo && !hasHevc) {
                state = 'passthrough';
                emitMessage(ev.data);
                return;
              }
              if (!hasSupportedVideo || hasHevc) {
                fallbackEventData = ev.data;
                startHevcUpgrade();
                return;
              }
            } else if (
              msg &&
              msg.type === 'error' &&
              /(?:h265|hevc|codecs not matched)/i.test(String(msg.value || ''))
            ) {
              fallbackEventData = ev.data;
              startHevcUpgrade();
              return;
            }
          } else {
            // Suppress stray binary chunks while deciding whether to upgrade.
            return;
          }
        }
        emitMessage(ev.data);
      });

      upstream.addEventListener('error', (ev) => {
        if (userClosed || state === 'upgrading' || state === 'transcoding') return;
        emit('error', ev);
      });

      upstream.addEventListener('close', (ev) => {
        if (userClosed || state === 'upgrading' || state === 'transcoding') return;
        emitClose(ev.code, ev.reason, ev.wasClean);
      });

      const proxy = {
        CONNECTING: NativeWebSocket.CONNECTING,
        OPEN: NativeWebSocket.OPEN,
        CLOSING: NativeWebSocket.CLOSING,
        CLOSED: NativeWebSocket.CLOSED,
        get readyState() {
          if (state === 'closed') return NativeWebSocket.CLOSED;
          if (state === 'upgrading') return NativeWebSocket.OPEN;
          if (state === 'transcoding') {
            return hevcWs ? hevcWs.readyState : NativeWebSocket.CLOSED;
          }
          return activeWs ? activeWs.readyState : NativeWebSocket.CLOSED;
        },
        get bufferedAmount() {
          return activeWs ? activeWs.bufferedAmount : 0;
        },
        get extensions() {
          return activeWs ? activeWs.extensions : '';
        },
        get protocol() {
          return activeWs ? activeWs.protocol : '';
        },
        get url() {
          return upstream.url;
        },
        get binaryType() {
          return desiredBinaryType;
        },
        set binaryType(val) {
          desiredBinaryType = val;
          try {
            upstream.binaryType = val;
          } catch (_) {}
          if (state === 'passthrough' && activeWs) {
            try {
              activeWs.binaryType = val;
            } catch (_) {}
          }
        },
        get onopen() {
          return handlers.onopen;
        },
        set onopen(fn) {
          handlers.onopen = fn;
        },
        get onmessage() {
          return handlers.onmessage;
        },
        set onmessage(fn) {
          handlers.onmessage = fn;
        },
        get onerror() {
          return handlers.onerror;
        },
        set onerror(fn) {
          handlers.onerror = fn;
        },
        get onclose() {
          return handlers.onclose;
        },
        set onclose(fn) {
          handlers.onclose = fn;
        },
        addEventListener(type, fn, options) {
          if (!fn) return;
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add({ fn, options });
        },
        removeEventListener(type, fn) {
          const set = listeners.get(type);
          if (!set) return;
          for (const entry of Array.from(set)) {
            if (entry.fn === fn) set.delete(entry);
          }
        },
        dispatchEvent(ev) {
          if (!ev || !ev.type) return false;
          emit(ev.type, ev);
          return !ev.defaultPrevented;
        },
        send(data) {
          if (state === 'closed') return;
          if (typeof data === 'string' && state === 'idle') {
            try {
              const msg = JSON.parse(data);
              if (
                msg &&
                msg.type === 'mse' &&
                typeof msg.value === 'string' &&
                /\bavc1\b/i.test(msg.value) &&
                !/(?:hvc1|hev1)/i.test(msg.value)
              ) {
                state = 'probing';
                lastMseOffer = msg.value;
              }
            } catch (_) {}
          }
          if (state === 'transcoding' && hevcWs && hevcWs.readyState === NativeWebSocket.OPEN) {
            hevcWs.send(data);
            return;
          }
          if (activeWs && activeWs.readyState === NativeWebSocket.OPEN) {
            activeWs.send(data);
          }
        },
        close(code, reason) {
          userClosed = true;
          activeHevcSessions.delete(cleanupSession);
          if (bridgeSession) {
            bridgeSession.close();
            bridgeSession = null;
          }
          if (hevcWs) {
            try {
              hevcWs.close(code || 1000, reason);
            } catch (_) {}
            hevcWs = null;
          }
          if (activeWs) {
            try {
              activeWs.close(code || 1000, reason);
            } catch (_) {}
          }
          emitClose(code || 1000, reason || '', true);
        },
      };

      return proxy;
    }

    function WrappedWebSocket(url, protocols) {
      return createProxiedWebSocket(url, protocols);
    }
    WrappedWebSocket.prototype = NativeWebSocket.prototype;
    WrappedWebSocket.CONNECTING = NativeWebSocket.CONNECTING;
    WrappedWebSocket.OPEN = NativeWebSocket.OPEN;
    WrappedWebSocket.CLOSING = NativeWebSocket.CLOSING;
    WrappedWebSocket.CLOSED = NativeWebSocket.CLOSED;
    try {
      Object.defineProperty(window, 'WebSocket', {
        value: WrappedWebSocket,
        configurable: true,
        writable: true,
      });
    } catch (_) {
      window.WebSocket = WrappedWebSocket;
    }
  }

  // Install early document_start hooks BEFORE page scripts define <video-stream> / create MediaSource
  installGo2RtcHevcBridge();
  patchCameraCustomElementKeepAlive();
  patchMseSafeRemove();
  patchCurrentTimeAntiLivelock();

  document.addEventListener(
    'waiting',
    (ev) => {
      if (!guardActive || document.hidden) return;
      const v = ev && ev.target;
      if (v && v.tagName === 'VIDEO') {
        rescueVideoIfStranded(v, Date.now());
      }
    },
    true
  );

  document.addEventListener(
    'stalled',
    (ev) => {
      if (!guardActive || document.hidden) return;
      const v = ev && ev.target;
      if (v && v.tagName === 'VIDEO') {
        rescueVideoIfStranded(v, Date.now());
      }
    },
    true
  );

  document.addEventListener(
    'visibilitychange',
    () => {
      if (!guardActive) {
        evaluateActivation();
      }
      if (!guardActive) return;
      if (document.hidden) {
        applyPaintYield(true);
      } else {
        applyPaintYield(false);
        runGentleLiveCatchup(true);
      }
    },
    { passive: true }
  );

  window.addEventListener(
    'pagehide',
    () => {
      for (const cleanup of Array.from(activeHevcSessions)) {
        try {
          cleanup();
        } catch (_) {}
      }
      activeHevcSessions.clear();
      if (catchupTimer) {
        clearInterval(catchupTimer);
        catchupTimer = null;
      }
      if (detectTimer) {
        clearTimeout(detectTimer);
        detectTimer = null;
      }
      if (detectObserver) {
        try {
          detectObserver.disconnect();
        } catch (_) {}
        detectObserver = null;
      }
    },
    { once: true }
  );

  if (!evaluateActivation()) {
    document.addEventListener('DOMContentLoaded', evaluateActivation, { once: true });
    document.addEventListener('loadedmetadata', scheduleDetection, true);
    document.addEventListener('play', scheduleDetection, true);
    try {
      detectObserver = new MutationObserver(scheduleDetection);
      detectObserver.observe(document, { childList: true, subtree: true });
    } catch (_) {}
  }
})();
