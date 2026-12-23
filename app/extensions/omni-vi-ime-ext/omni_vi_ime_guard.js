// Copyright (c) 2026 Omni Browser Authors.
// Vietnamese IME (fcitx5-unikey / Telex / VNI) Cursor Context & Recomposition Guard for Linux/NixOS.
// Runs passively on event hooks only — 0% idle CPU, zero timers while idle.
(() => {
  'use strict';

  if (window.__omniViImeGuard && window.__omniViImeGuard.active) return;

  const isLinux = /linux|x11/i.test(String(navigator.platform || navigator.userAgent || ''));
  if (!isLinux && !window.__OMNI_FORCE_VI_IME_GUARD__) return;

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
      if (isTextInputEl(el) && typeof el.selectionStart === 'number') {
        return el.selectionStart;
      }
      const sel = window.getSelection ? window.getSelection() : null;
      if (sel && sel.rangeCount > 0) {
        return sel.focusOffset;
      }
    } catch (_e) {}
    return -1;
  };

  // 1. Track composition lifecycle & anchor pre-composition caret position
  window.addEventListener(
    'compositionstart',
    (e) => {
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
        startLen: startVal.length,
        prefix: isInput && startOffset >= 0 ? startVal.slice(0, startOffset) : '',
        suffix: isInput && endOffset >= 0 ? startVal.slice(endOffset) : '',
        preedit: '',
        startedAt: performance.now(),
      };
      lastKnownTarget = target;
      lastKnownOffset = startOffset;
    },
    true
  );

  window.addEventListener(
    'compositionupdate',
    (e) => {
      if (activeComp) {
        activeComp.preedit = String(e.data || '');
      }
    },
    true
  );

  window.addEventListener(
    'compositionend',
    (e) => {
      const comp = activeComp;
      activeComp = null;
      if (!comp || !comp.target || !comp.target.isConnected) return;

      const committed = String(e.data || comp.preedit || '');
      if (comp.isInput && comp.startOffset >= 0 && comp.suffix.length > 0 && committed.length > 0) {
        const expectedValue = comp.prefix + committed + comp.suffix;
        const expectedCaret = comp.startOffset + committed.length;
        const el = comp.target;
        // Guard against React/Vue controlled-input caret jump-to-end right after Vietnamese IME commit
        Promise.resolve().then(() => {
          try {
            if (document.activeElement !== el) return;
            if (el.value !== expectedValue) return;
            if (el.selectionStart === el.value.length && expectedCaret < el.value.length) {
              el.setSelectionRange(expectedCaret, expectedCaret);
              stats.caretRestores += 1;
              lastKnownOffset = expectedCaret;
            }
          } catch (_e) {}
        });
      }
    },
    true
  );

  // 2. Prevent page scripts from misinterpreting IME keyCode 229 Enter as submit/shortcut while letting real Enter pass
  window.addEventListener(
    'keydown',
    (e) => {
      if (!e) return;
      const target = e.target || document.activeElement;
      if (!isEditableEl(target)) return;

      const isComposingKey = Boolean(e.isComposing || e.keyCode === 229);

      if (isComposingKey && e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // Stop page-level JS submit listeners while allowing Chromium's native C++ IME pipeline to commit
        e.stopImmediatePropagation();
        stats.guardedKeydowns += 1;
        return;
      }
      // Note: Do NOT swallow Enter right after compositionend — fcitx5-bamboo/unikey commits the last
      // Vietnamese word and immediately forwards the user's real Enter (1-5ms later) to submit chat.

      // 3. Explicit cursor relocation tracking (Arrow keys / Home / End): flush stale IME state cleanly
      if (
        !isComposingKey &&
        (e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight' ||
          e.key === 'ArrowUp' ||
          e.key === 'ArrowDown' ||
          e.key === 'Home' ||
          e.key === 'End')
      ) {
        if (activeComp) {
          activeComp = null;
        }
        stats.cursorRelocations += 1;
      }
    },
    true
  );

  // 4. Track pointer-driven cursor jumps inside editable controls so stale composition anchors never linger
  window.addEventListener(
    'pointerdown',
    (e) => {
      const target = e.target;
      if (!isEditableEl(target)) {
        activeComp = null;
        return;
      }
      if (activeComp) {
        activeComp = null;
      }
      stats.cursorRelocations += 1;
    },
    { capture: true, passive: true }
  );

  document.addEventListener(
    'selectionchange',
    () => {
      if (activeComp) return;
      const el = document.activeElement;
      if (!isEditableEl(el)) return;
      const off = getCurrentOffset(el);
      if (el === lastKnownTarget && lastKnownOffset >= 0 && off >= 0 && Math.abs(off - lastKnownOffset) > 1) {
        stats.cursorRelocations += 1;
      }
      lastKnownTarget = el;
      lastKnownOffset = off;
    },
    { passive: true }
  );

  try {
    Object.defineProperty(window, '__omniViImeGuard', {
      value: Object.freeze({
        active: true,
        version: '1.1.0',
        platform: isLinux ? 'linux' : 'forced',
        getStats: () => ({ ...stats }),
      }),
      configurable: false,
      writable: false,
    });
  } catch (_e) {}
})();
