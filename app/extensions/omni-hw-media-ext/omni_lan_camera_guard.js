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
    version: '2.2.0',
    active: false,
    standby: true,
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
      version: '2.2.0',
      active: true,
      standby: false,
      reason: activationReason,
      keepAliveEnabled: true,
      safeRemoveEnabled: true,
      antiLivelockEnabled: true,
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

  // Install early document_start hooks BEFORE page scripts define <video-stream> / create MediaSource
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
