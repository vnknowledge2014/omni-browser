// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const WINDOW_STATE_FILENAME = 'window_state.json';

function isFiniteRect(rect, minW = 200, minH = 160) {
  if (!rect || typeof rect !== 'object') return false;
  const w = Number(rect.width);
  const h = Number(rect.height);
  if (!Number.isFinite(w) || !Number.isFinite(h)) return false;
  if (w < minW || h < minH) return false;
  if (rect.x !== undefined && !Number.isFinite(Number(rect.x))) return false;
  if (rect.y !== undefined && !Number.isFinite(Number(rect.y))) return false;
  // Guard against Windows minimized sentinel coordinates (-32000, -32000)
  if (rect.x !== undefined && Math.abs(Number(rect.x)) > 30000) return false;
  if (rect.y !== undefined && Math.abs(Number(rect.y)) > 30000) return false;
  return true;
}

function getWorkArea(display) {
  const wa = display?.workArea || display?.bounds || null;
  if (!wa || !Number.isFinite(Number(wa.width)) || !Number.isFinite(Number(wa.height))) {
    return { x: 0, y: 0, width: 1440, height: 900 };
  }
  return {
    x: Math.round(Number(wa.x) || 0),
    y: Math.round(Number(wa.y) || 0),
    width: Math.max(320, Math.round(Number(wa.width))),
    height: Math.max(240, Math.round(Number(wa.height))),
  };
}

function computeIntersectionArea(a, b) {
  const left = Math.max(a.x, b.x);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const top = Math.max(a.y, b.y);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const w = Math.max(0, right - left);
  const h = Math.max(0, bottom - top);
  return { w, h, area: w * h };
}

/**
 * Pure cross-platform window geometry resolver.
 * Restores saved size/position/maximized state while clamping cleanly inside connected display workAreas
 * so unplugged external monitors or HiDPI/scale changes never open an off-screen or oversized window.
 */
function resolveRestoredWindowBounds(
  saved,
  defaults = { width: 1420, height: 880, minWidth: 820, minHeight: 540 },
  displays = [],
  primaryDisplay = null
) {
  const minW = Math.max(240, Math.round(Number(defaults?.minWidth) || 680));
  const minH = Math.max(200, Math.round(Number(defaults?.minHeight) || 460));
  const defW = Math.max(minW, Math.round(Number(defaults?.width) || 1420));
  const defH = Math.max(minH, Math.round(Number(defaults?.height) || 880));

  const validDisplays = Array.isArray(displays) ? displays.filter(Boolean) : [];
  const primaryWa = getWorkArea(primaryDisplay || validDisplays[0] || null);

  const hasSavedSize = isFiniteRect(saved, minW, minH);
  const rawW = hasSavedSize ? Math.round(Number(saved.width)) : defW;
  const rawH = hasSavedSize ? Math.round(Number(saved.height)) : defH;
  const hasSavedPos =
    hasSavedSize &&
    saved.x !== undefined &&
    saved.y !== undefined &&
    Number.isFinite(Number(saved.x)) &&
    Number.isFinite(Number(saved.y));

  let targetWa = primaryWa;
  let posVisibleOnDisplay = false;

  if (hasSavedPos) {
    const savedRect = {
      x: Math.round(Number(saved.x)),
      y: Math.round(Number(saved.y)),
      width: rawW,
      height: rawH,
    };
    const pool = validDisplays.length > 0 ? validDisplays : primaryDisplay ? [primaryDisplay] : [];
    let bestArea = 0;
    for (const d of pool) {
      const wa = getWorkArea(d);
      const hit = computeIntersectionArea(savedRect, wa);
      if (hit.w >= 80 && hit.h >= 60 && hit.area > bestArea) {
        bestArea = hit.area;
        targetWa = wa;
        posVisibleOnDisplay = true;
      }
    }
  }

  const maxW = Math.max(minW, targetWa.width);
  const maxH = Math.max(minH, targetWa.height);
  const width = Math.max(minW, Math.min(rawW, maxW));
  const height = Math.max(minH, Math.min(rawH, maxH));

  const result = {
    width,
    height,
    maximized: Boolean(hasSavedSize && saved?.maximized),
    restored: hasSavedSize,
  };

  if (hasSavedPos && posVisibleOnDisplay) {
    const maxX = targetWa.x + Math.max(0, targetWa.width - width);
    const maxY = targetWa.y + Math.max(0, targetWa.height - height);
    result.x = Math.max(targetWa.x, Math.min(Math.round(Number(saved.x)), maxX));
    result.y = Math.max(targetWa.y, Math.min(Math.round(Number(saved.y)), maxY));
  }

  return result;
}

/**
 * Pure helper for cascading a secondary/ephemeral window (e.g. Private/Tor/Workspace) from a reference
 * window's current bounds without persisting any Private/Tor state to disk.
 */
function resolveCascadedWindowBounds(
  refBounds,
  defaults = { width: 1180, height: 780, minWidth: 680, minHeight: 460 },
  displays = [],
  primaryDisplay = null,
  offsetPx = 28
) {
  if (!isFiniteRect(refBounds, defaults?.minWidth || 680, defaults?.minHeight || 460)) {
    return resolveRestoredWindowBounds(null, defaults, displays, primaryDisplay);
  }
  const shifted = {
    x:
      refBounds.x !== undefined && Number.isFinite(Number(refBounds.x))
        ? Math.round(Number(refBounds.x)) + offsetPx
        : undefined,
    y:
      refBounds.y !== undefined && Number.isFinite(Number(refBounds.y))
        ? Math.round(Number(refBounds.y)) + offsetPx
        : undefined,
    width: Math.round(Number(refBounds.width)),
    height: Math.round(Number(refBounds.height)),
    maximized: false,
  };
  return resolveRestoredWindowBounds(shifted, defaults, displays, primaryDisplay);
}

/**
 * Captures the latest clean normal bounds + maximized flag from an Electron BaseWindow/BrowserWindow.
 * Preserves pre-maximized/pre-fullscreen normal bounds so unmaximizing after restart restores properly.
 */
function captureWindowBoundsSnapshot(win, prevSnapshot = null, { isMaximized = false, minWidth = 200, minHeight = 160 } = {}) {
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
    return prevSnapshot || null;
  }
  let minimized = false;
  let fullScreen = false;
  try {
    minimized = Boolean(typeof win.isMinimized === 'function' && win.isMinimized());
  } catch (_e) {}
  try {
    fullScreen = Boolean(typeof win.isFullScreen === 'function' && win.isFullScreen());
  } catch (_e) {}

  if (minimized) {
    return prevSnapshot || null;
  }

  const effMax = Boolean(isMaximized);
  let normalRect = null;

  if (!effMax && !fullScreen) {
    try {
      const b = typeof win.getBounds === 'function' ? win.getBounds() : null;
      if (isFiniteRect(b, minWidth, minHeight)) {
        normalRect = {
          x: Math.round(Number(b.x)),
          y: Math.round(Number(b.y)),
          width: Math.round(Number(b.width)),
          height: Math.round(Number(b.height)),
        };
        win.__omniLastNormalBounds = { ...normalRect };
      }
    } catch (_e) {}
  } else {
    const candidates = [
      win.__omniPreMaxBounds,
      win.__omniLastNormalBounds,
      (() => {
        try {
          return typeof win.getNormalBounds === 'function' ? win.getNormalBounds() : null;
        } catch (_e) {
          return null;
        }
      })(),
      prevSnapshot,
    ];
    for (const c of candidates) {
      if (isFiniteRect(c, minWidth, minHeight)) {
        normalRect = {
          x: Math.round(Number(c.x)),
          y: Math.round(Number(c.y)),
          width: Math.round(Number(c.width)),
          height: Math.round(Number(c.height)),
        };
        break;
      }
    }
  }

  if (!normalRect) {
    return prevSnapshot || null;
  }

  return {
    x: normalRect.x,
    y: normalRect.y,
    width: normalRect.width,
    height: normalRect.height,
    maximized: effMax,
    updatedAt: Date.now(),
  };
}

class WindowStateStore {
  constructor(userDataDir, { disabled = false, debounceMs = 350 } = {}) {
    this.userDataDir = String(userDataDir || '');
    this.filePath = this.userDataDir ? path.join(this.userDataDir, WINDOW_STATE_FILENAME) : '';
    this.disabled = Boolean(disabled) || !this.filePath;
    this.debounceMs = Math.max(50, Number(debounceMs) || 350);
    this._cache = { version: 1, windows: {} };
    this._loaded = false;
    this._timer = null;
    this._writing = false;
    this._dirty = false;
  }

  loadAll() {
    this._loaded = true;
    if (this.disabled || !this.filePath) {
      return this._cache;
    }
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && parsed.windows && typeof parsed.windows === 'object') {
          this._cache = {
            version: 1,
            windows: { ...parsed.windows },
          };
        }
      }
    } catch (_err) {
      this._cache = { version: 1, windows: {} };
    }
    return this._cache;
  }

  get(key) {
    if (!this._loaded) this.loadAll();
    const rec = this._cache?.windows?.[String(key || '')];
    return rec && typeof rec === 'object' ? { ...rec } : null;
  }

  update(key, snapshot, { sync = false } = {}) {
    if (!key || !snapshot || !isFiniteRect(snapshot)) return false;
    if (!this._loaded) this.loadAll();
    const clean = {
      x: snapshot.x !== undefined ? Math.round(Number(snapshot.x)) : undefined,
      y: snapshot.y !== undefined ? Math.round(Number(snapshot.y)) : undefined,
      width: Math.round(Number(snapshot.width)),
      height: Math.round(Number(snapshot.height)),
      maximized: Boolean(snapshot.maximized),
      updatedAt: Number(snapshot.updatedAt) || Date.now(),
    };
    this._cache.windows[String(key)] = clean;
    this._dirty = true;
    if (this.disabled) return true;
    if (sync) {
      return this.flushSync();
    }
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._timer = null;
      this._flushAsync().catch(() => {});
    }, this.debounceMs);
    this._timer.unref?.();
    return true;
  }

  async _flushAsync() {
    if (this.disabled || !this._dirty || this._writing) return false;
    this._writing = true;
    this._dirty = false;
    try {
      await fsp.mkdir(path.dirname(this.filePath), { recursive: true });
      const tmpPath = `${this.filePath}.tmp`;
      await fsp.writeFile(tmpPath, JSON.stringify(this._cache, null, 2), 'utf8');
      await fsp.rename(tmpPath, this.filePath);
      return true;
    } catch (_err) {
      return false;
    } finally {
      this._writing = false;
      if (this._dirty) {
        this._flushAsync().catch(() => {});
      }
    }
  }

  flushSync() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (this.disabled || !this._dirty) return false;
    this._dirty = false;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this._cache, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.filePath);
      return true;
    } catch (_err) {
      return false;
    }
  }
}

module.exports = {
  WINDOW_STATE_FILENAME,
  isFiniteRect,
  resolveRestoredWindowBounds,
  resolveCascadedWindowBounds,
  captureWindowBoundsSnapshot,
  WindowStateStore,
};
