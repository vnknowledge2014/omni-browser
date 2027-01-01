// Copyright (c) 2026 Omni Browser Authors.
// macOS-style Inertial Smooth Scrolling for Linux X11 Chromium/Helium.
// - 0% idle CPU (rAF only runs while gliding and halts cleanly on rest)
// - Bubble-phase listener: automatically yields to custom wheel apps (Maps, Figma, Sheets, WebGL, Monaco)
// - Respects Ctrl/Cmd/Alt modifiers (zoom/pinch), CSS mandatory scroll-snap, Shadow DOM, and nested scroll chaining
(() => {
  'use strict';

  if (window.__omniSmoothScroll && window.__omniSmoothScroll.active) return;

  const isLinux = /linux|x11/i.test(String(navigator.platform || navigator.userAgent || ''));
  if (!isLinux && !window.__OMNI_FORCE_SMOOTH_SCROLL__) return;

  // Respect OS reduced-motion preference
  const reducedMotionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  let enabled = !(reducedMotionQuery && reducedMotionQuery.matches);
  if (reducedMotionQuery && typeof reducedMotionQuery.addEventListener === 'function') {
    reducedMotionQuery.addEventListener('change', (ev) => {
      enabled = !ev.matches;
    });
  }

  // Tuned macOS-feel physics constants (time-step independent)
  const CFG = {
    touchpadGain: 1.0,         // 1:1 natural travel feel on touchpad
    touchpadMomentum: 0.28,    // inertial glide after finger lift (seconds of velocity carryover)
    touchpadTau: 0.085,        // smooth damping time constant (s) — tight tracking + silky glide
    wheelGain: 1.05,           // step gain for discrete mouse wheel
    wheelTau: 0.095,           // smooth deceleration time constant for mouse wheel (s)
    stopEpsilon: 0.18,         // halt rAF when remaining distance < 0.18px
    maxQueuedDelta: 4800,      // prevent runaway scroll queues
    lineHeightPx: 28,
  };

  const stateMap = new WeakMap();
  const activeStates = new Set();

  const getRootScroller = () => document.scrollingElement || document.documentElement || document.body;

  const hasMandatorySnap = (el) => {
    if (!el || el.nodeType !== 1) return false;
    try {
      const style = window.getComputedStyle(el);
      const snap = style.scrollSnapType || '';
      return snap.includes('mandatory');
    } catch (_e) {
      return false;
    }
  };

  const getEffectiveRootOverflow = (isHorizontal) => {
    try {
      const html = document.documentElement;
      const body = document.body;
      if (!html) return 'auto';
      const htmlSt = window.getComputedStyle(html);
      // CSS Overflow Module Level 3: viewport uses <html>'s overflow unless BOTH
      // overflow-x and overflow-y on <html> are 'visible', in which case <body> propagates.
      if (htmlSt.overflowX === 'visible' && htmlSt.overflowY === 'visible' && body) {
        const bodySt = window.getComputedStyle(body);
        return isHorizontal ? bodySt.overflowX : bodySt.overflowY;
      }
      return isHorizontal ? htmlSt.overflowX : htmlSt.overflowY;
    } catch (_e) {
      return 'auto';
    }
  };

  const canScrollAxis = (el, delta, isHorizontal) => {
    if (!el) return false;
    const root = getRootScroller();
    const isRoot = (el === root);

    // In Standards Mode (root === document.documentElement), document.body is NOT the
    // viewport scroller. When <html> has visible overflow on both axes, <body>'s overflow
    // propagates to the viewport and body.scrollTop/scrollLeft is permanently 0.
    if (!isRoot && el === document.body && root === document.documentElement) {
      try {
        const htmlSt = window.getComputedStyle(document.documentElement);
        if (htmlSt.overflowX === 'visible' && htmlSt.overflowY === 'visible') {
          return false;
        }
      } catch (_e) {
        return false;
      }
    }

    const maxScroll = isHorizontal
      ? (el.scrollWidth - el.clientWidth)
      : (el.scrollHeight - el.clientHeight);
    if (maxScroll <= 1) return false;

    if (isRoot) {
      const effOv = getEffectiveRootOverflow(isHorizontal);
      if (effOv === 'hidden' || effOv === 'clip') return false;
    } else {
      let ov = '';
      try {
        const st = window.getComputedStyle(el);
        ov = isHorizontal ? st.overflowX : st.overflowY;
      } catch (_e) {
        return false;
      }
      if (ov !== 'auto' && ov !== 'scroll' && ov !== 'overlay') return false;
    }

    const pos = isHorizontal ? el.scrollLeft : el.scrollTop;
    // 1.0px bottom tolerance avoids fractional layout / HiDPI scrollHeight rounding locks
    if (delta > 0 && pos >= maxScroll - 1) return false;
    if (delta < 0 && pos <= 0.5) return false;
    return true;
  };

  const blocksOverscrollChain = (el, isHorizontal) => {
    if (!el || el.nodeType !== 1) return false;
    const root = getRootScroller();
    if (el === root) return false;
    try {
      const st = window.getComputedStyle(el);
      const ov = isHorizontal ? st.overflowX : st.overflowY;
      if (ov !== 'auto' && ov !== 'scroll' && ov !== 'overlay') return false;
      const ob = isHorizontal ? st.overscrollBehaviorX : st.overscrollBehaviorY;
      return ob === 'contain' || ob === 'none';
    } catch (_e) {
      return false;
    }
  };

  const findScrollableTarget = (e, dx, dy) => {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const preferHoriz = Math.abs(dx) > Math.abs(dy);
    const root = getRootScroller();
    let visitedRoot = false;

    for (let i = 0; i < path.length; i += 1) {
      const node = path[i];
      if (!node || node.nodeType !== 1) continue;
      if (node.hasAttribute && node.hasAttribute('data-omni-no-smooth-scroll')) return null;
      if (hasMandatorySnap(node)) return null;

      // Avoid hijacking interactive <select> lists or raw canvas/embeds with no scrollbars
      const tag = String(node.tagName || '').toUpperCase();
      if (tag === 'SELECT' || tag === 'EMBED' || tag === 'OBJECT') return null;

      if (preferHoriz && Math.abs(dx) > 0 && canScrollAxis(node, dx, true)) return node;
      if (!preferHoriz && Math.abs(dy) > 0 && canScrollAxis(node, dy, false)) return node;
      if (Math.abs(dy) > 0 && canScrollAxis(node, dy, false)) return node;
      if (Math.abs(dx) > 0 && canScrollAxis(node, dx, true)) return node;

      if (node === root) {
        visitedRoot = true;
        break;
      }

      if ((preferHoriz && Math.abs(dx) > 0 && blocksOverscrollChain(node, true)) ||
          (!preferHoriz && Math.abs(dy) > 0 && blocksOverscrollChain(node, false))) {
        return null;
      }
    }

    if (!visitedRoot && root && !hasMandatorySnap(root)) {
      if ((Math.abs(dy) > 0 && canScrollAxis(root, dy, false)) ||
          (Math.abs(dx) > 0 && canScrollAxis(root, dx, true))) {
        return root;
      }
    }
    return null;
  };

  const clamp = (v, min, max) => (v < min ? min : (v > max ? max : v));

  const stopState = (st) => {
    if (!st) return;
    if (st.rafId) {
      cancelAnimationFrame(st.rafId);
      st.rafId = 0;
    }
    st.running = false;
    st.velX = 0;
    st.velY = 0;
    activeStates.delete(st);
  };

  const cancelAll = () => {
    for (const st of Array.from(activeStates)) {
      stopState(st);
    }
  };

  const getOrCreateState = (el) => {
    let st = stateMap.get(el);
    if (!st) {
      st = {
        el,
        curX: el.scrollLeft,
        curY: el.scrollTop,
        targetX: el.scrollLeft,
        targetY: el.scrollTop,
        velX: 0,
        velY: 0,
        tau: CFG.touchpadTau,
        lastEventTs: 0,
        lastFrameTs: 0,
        lastWrittenX: el.scrollLeft,
        lastWrittenY: el.scrollTop,
        stuckFrames: 0,
        running: false,
        rafId: 0,
      };
      stateMap.set(el, st);
    }
    return st;
  };

  const stepFrame = (st, now) => {
    st.rafId = 0;
    const el = st.el;
    if (!el || !el.isConnected) {
      stopState(st);
      return;
    }

    // Detect if user dragged scrollbar or page script jumped scroll position externally
    const actualX = el.scrollLeft;
    const actualY = el.scrollTop;
    if (Math.abs(actualX - st.lastWrittenX) > 3) {
      st.curX = actualX;
      st.targetX = actualX;
    }
    if (Math.abs(actualY - st.lastWrittenY) > 3) {
      st.curY = actualY;
      st.targetY = actualY;
    }

    const dt = st.lastFrameTs ? clamp((now - st.lastFrameTs) / 1000, 0.004, 0.05) : (1 / 60);
    st.lastFrameTs = now;

    const maxX = Math.max(0, el.scrollWidth - el.clientWidth);
    const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
    st.targetX = clamp(st.targetX, 0, maxX);
    st.targetY = clamp(st.targetY, 0, maxY);

    // Frame-rate independent exponential smoothing (critically-damped glide)
    const alpha = 1 - Math.exp(-dt / st.tau);
    const remX = st.targetX - st.curX;
    const remY = st.targetY - st.curY;

    const nextX = Math.abs(remX) <= CFG.stopEpsilon ? st.targetX : (st.curX + remX * alpha);
    const nextY = Math.abs(remY) <= CFG.stopEpsilon ? st.targetY : (st.curY + remY * alpha);

    // Apply scroll with behavior: 'instant' so CSS scroll-behavior: smooth doesn't double-lag
    const beforeX = el.scrollLeft;
    const beforeY = el.scrollTop;
    try {
      el.scrollTo({ left: nextX, top: nextY, behavior: 'instant' });
    } catch (_e) {
      el.scrollLeft = nextX;
      el.scrollTop = nextY;
    }
    const afterX = el.scrollLeft;
    const afterY = el.scrollTop;

    if ((Math.abs(nextX - beforeX) >= 2 || Math.abs(nextY - beforeY) >= 2) &&
        Math.abs(afterX - beforeX) < 0.1 && Math.abs(afterY - beforeY) < 0.1) {
      st.stuckFrames = (st.stuckFrames || 0) + 1;
      if (st.stuckFrames >= 3) {
        st.curX = afterX;
        st.curY = afterY;
        st.targetX = afterX;
        st.targetY = afterY;
        st.lastWrittenX = afterX;
        st.lastWrittenY = afterY;
        stopState(st);
        return;
      }
    } else {
      st.stuckFrames = 0;
    }

    st.curX = nextX;
    st.curY = nextY;
    st.lastWrittenX = afterX;
    st.lastWrittenY = afterY;

    const doneX = Math.abs(st.targetX - st.curX) <= CFG.stopEpsilon;
    const doneY = Math.abs(st.targetY - st.curY) <= CFG.stopEpsilon;
    if (doneX && doneY) {
      stopState(st);
      return;
    }

    st.rafId = requestAnimationFrame((t) => stepFrame(st, t));
  };

  const onWheel = (e) => {
    if (!enabled) return;
    // Yield to browser zoom (Ctrl/Cmd+Scroll), Alt shortcuts, or custom page handlers
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;

    let dx = e.deltaX || 0;
    let dy = e.deltaY || 0;
    if (dx === 0 && dy === 0) return;

    if (e.deltaMode === 1) {
      dx *= CFG.lineHeightPx;
      dy *= CFG.lineHeightPx;
    } else if (e.deltaMode === 2) {
      dx *= (window.innerWidth || 1000) * 0.85;
      dy *= (window.innerHeight || 800) * 0.85;
    }

    if (e.shiftKey && dx === 0 && dy !== 0) {
      dx = dy;
      dy = 0;
    }

    const scroller = findScrollableTarget(e, dx, dy);
    if (!scroller) return;

    // Prevent harsh stepped native X11 wheel jump and animate smoothly
    e.preventDefault();

    const now = performance.now();
    const st = getOrCreateState(scroller);

    // Sync from real DOM scroll position when starting fresh from rest
    if (!st.running) {
      st.curX = scroller.scrollLeft;
      st.curY = scroller.scrollTop;
      st.targetX = st.curX;
      st.targetY = st.curY;
      st.lastWrittenX = st.curX;
      st.lastWrittenY = st.curY;
      st.stuckFrames = 0;
      st.velX = 0;
      st.velY = 0;
      st.lastFrameTs = now;
    }

    const dtEvt = st.lastEventTs ? (now - st.lastEventTs) : 100;
    st.lastEventTs = now;

    // Distinguish high-frequency touchpad stream vs discrete mouse wheel notch
    const isTouchpad = (e.deltaMode === 0) && (Math.abs(dy) < 65 && Math.abs(dx) < 65);

    // Instant direction reversal cancels leftover opposite-direction glide (crisp macOS feel)
    if (dx !== 0 && Math.sign(dx) !== Math.sign(st.targetX - st.curX)) {
      st.targetX = st.curX;
      st.velX = 0;
    }
    if (dy !== 0 && Math.sign(dy) !== Math.sign(st.targetY - st.curY)) {
      st.targetY = st.curY;
      st.velY = 0;
    }

    let addX = dx;
    let addY = dy;
    if (isTouchpad) {
      st.tau = CFG.touchpadTau;
      // Exponentially weighted velocity (px/s) for authentic macOS flick momentum
      if (dtEvt > 1 && dtEvt < 120) {
        const instVx = (dx / dtEvt) * 1000;
        const instVy = (dy / dtEvt) * 1000;
        st.velX = st.velX * 0.55 + instVx * 0.45;
        st.velY = st.velY * 0.55 + instVy * 0.45;
      } else {
        st.velX = 0;
        st.velY = 0;
      }
      // Subtle momentum boost scales naturally with flick speed
      const speedY = Math.abs(st.velY);
      const speedX = Math.abs(st.velX);
      const boostY = speedY > 180 ? clamp(dy * CFG.touchpadMomentum * clamp(speedY / 900, 0.3, 1.35), -260, 260) : 0;
      const boostX = speedX > 180 ? clamp(dx * CFG.touchpadMomentum * clamp(speedX / 900, 0.3, 1.35), -260, 260) : 0;
      addX = dx * CFG.touchpadGain + boostX;
      addY = dy * CFG.touchpadGain + boostY;
    } else {
      st.tau = CFG.wheelTau;
      addX = dx * CFG.wheelGain;
      addY = dy * CFG.wheelGain;
    }

    const maxX = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    const maxY = Math.max(0, scroller.scrollHeight - scroller.clientHeight);

    st.targetX = clamp(
      st.targetX + addX,
      Math.max(0, st.curX - CFG.maxQueuedDelta),
      Math.min(maxX, st.curX + CFG.maxQueuedDelta)
    );
    st.targetY = clamp(
      st.targetY + addY,
      Math.max(0, st.curY - CFG.maxQueuedDelta),
      Math.min(maxY, st.curY + CFG.maxQueuedDelta)
    );

    if (!st.running) {
      st.running = true;
      activeStates.add(st);
      st.rafId = requestAnimationFrame((t) => stepFrame(st, t));
    }
  };

  // Bubble phase on window: custom handlers calling preventDefault() always win cleanly
  window.addEventListener('wheel', onWheel, { passive: false, capture: false });

  // Cancel residual inertia immediately on pointer click or keyboard navigation
  window.addEventListener('pointerdown', cancelAll, { passive: true, capture: true });
  window.addEventListener('keydown', (e) => {
    if (e.key === ' ' || e.key === 'PageUp' || e.key === 'PageDown' ||
        e.key === 'Home' || e.key === 'End' ||
        e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      cancelAll();
    }
  }, { passive: true, capture: true });

  window.__omniSmoothScroll = {
    active: true,
    version: '1.0.1',
    isEnabled: () => enabled,
    setEnabled: (v) => {
      enabled = Boolean(v);
      if (!enabled) cancelAll();
    },
    config: CFG,
  };
})();
