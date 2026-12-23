// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const bangRouter = require('./bang_router');
const {
  DEFAULT_SIDEBAR_WIDTH,
  clampSidebarWidth,
  deriveWindowPalette,
  computeSpatialViewportLayout,
  validateSafeExternalHttpUrl,
} = require('./spatial_window_layout');

const WORKSPACE_BG = '#101321';
const WORKSPACE_VIEW_BG = '#151624';
const ZOOM_FACTORS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

function reorderListByIdsOrIndices(list, { fromId = '', toId = '', fromIndex = -1, toIndex = -1, pos = 'before' } = {}) {
  if (!Array.isArray(list) || list.length < 2) return false;
  let fromIdx = fromId ? list.findIndex((item) => item && item.id === fromId) : -1;
  if (fromIdx < 0 && Number.isInteger(fromIndex) && fromIndex >= 0 && fromIndex < list.length) {
    fromIdx = fromIndex;
  }
  if (fromIdx < 0 || fromIdx >= list.length) return false;

  const dropToTail = !toId && (!Number.isInteger(toIndex) || toIndex < 0);
  let toIdx = dropToTail ? -1 : (toId ? list.findIndex((item) => item && item.id === toId) : -1);
  if (!dropToTail && toIdx < 0 && Number.isInteger(toIndex) && toIndex >= 0 && toIndex < list.length) {
    toIdx = toIndex;
  }
  if (!dropToTail && (toIdx < 0 || toIdx === fromIdx)) return false;

  const targetItem = dropToTail ? null : list[toIdx];
  const [moved] = list.splice(fromIdx, 1);
  let insertIdx = dropToTail ? list.length : list.indexOf(targetItem);
  if (insertIdx < 0) insertIdx = list.length;
  else if (pos === 'after') insertIdx += 1;

  if (insertIdx === fromIdx) {
    list.splice(fromIdx, 0, moved);
    return false;
  }
  list.splice(insertIdx, 0, moved);
  return true;
}

function isWsContainerNode(node) {
  if (!node || typeof node !== 'object') return false;
  return node.type === 'folder' || node.type === 'live_folder' || node.type === 'split' || Array.isArray(node.children);
}

function findWsNodeConst(nodes, id) {
  if (!Array.isArray(nodes) || !id) return null;
  for (const item of nodes) {
    if (!item || typeof item !== 'object') continue;
    if (item.id === id) return item;
    if (Array.isArray(item.children)) {
      const hit = findWsNodeConst(item.children, id);
      if (hit) return hit;
    }
  }
  return null;
}

function isWsNodeInsideSubtreeInList(nodes, ancestorId, targetId) {
  if (!Array.isArray(nodes) || !ancestorId || !targetId) return false;
  if (ancestorId === targetId) return true;
  const anc = findWsNodeConst(nodes, ancestorId);
  if (!anc || !Array.isArray(anc.children)) return false;
  return Boolean(findWsNodeConst(anc.children, targetId));
}

function findWsFolderMutable(nodes, folderId) {
  if (!Array.isArray(nodes) || !folderId) return null;
  for (const item of nodes) {
    if (!item || typeof item !== 'object') continue;
    const isFolder = item.type === 'folder' || item.type === 'live_folder' || Array.isArray(item.children);
    if (isFolder && item.id === folderId) return item;
    if (Array.isArray(item.children)) {
      const hit = findWsFolderMutable(item.children, folderId);
      if (hit) return hit;
    }
  }
  return null;
}

function removeWsNodeById(nodes, id) {
  if (!Array.isArray(nodes) || !id) return null;
  for (let i = 0; i < nodes.length; i += 1) {
    const item = nodes[i];
    if (!item || typeof item !== 'object') continue;
    if (item.id === id) {
      const [removed] = nodes.splice(i, 1);
      return removed;
    }
    if (Array.isArray(item.children)) {
      const removed = removeWsNodeById(item.children, id);
      if (removed) return removed;
    }
  }
  return null;
}

function reorderSpaceItemInSpace(sp, payload = {}) {
  if (!sp || typeof sp !== 'object') return false;
  const draggedId = String(payload.draggedId || '');
  const targetId = String(payload.targetId || '');
  const section = String(payload.section || 'pinned');
  const folderId = String(payload.folderId || '');
  const zone = String(payload.zone || '');
  const pos = String(payload.pos || 'before');
  if (!draggedId || draggedId === targetId) return false;

  sp.pinned = Array.isArray(sp.pinned) ? sp.pinned : [];
  sp.today = Array.isArray(sp.today) ? sp.today : [];

  if (
    isWsNodeInsideSubtreeInList(sp.pinned, draggedId, targetId) ||
    isWsNodeInsideSubtreeInList(sp.pinned, draggedId, folderId)
  ) {
    return false;
  }

  const peek = findWsNodeConst(sp.pinned, draggedId) || sp.today.find((t) => t && t.id === draggedId) || null;
  if (!peek) return false;
  const targetIsToday = zone === 'today-tail' || (!zone && section === 'today');
  if (isWsContainerNode(peek) && targetIsToday) return false;

  const removed = removeWsNodeById(sp.pinned, draggedId) || removeWsNodeById(sp.today, draggedId);
  if (!removed) return false;

  const normalizeForPinned = (node) => {
    if (isWsContainerNode(node)) return node;
    const title = node.pinnedTitle || node.title || '';
    const url = node.pinnedUrl || node.url || '';
    return { ...node, type: 'tab', title, pinnedTitle: title, url, pinnedUrl: url };
  };
  const normalizeForToday = (node) => {
    const title = node.pinnedTitle || node.title || '';
    const url = node.pinnedUrl || node.url || '';
    const next = { ...node, title, url };
    delete next.type;
    return next;
  };

  if (zone === 'pinned-tail') {
    sp.pinned.push(normalizeForPinned(removed));
  } else if (zone === 'today-tail') {
    sp.today.push(normalizeForToday(removed));
  } else if (zone === 'folder-inside') {
    const folder = findWsFolderMutable(sp.pinned, targetId);
    if (folder && folder.type !== 'live_folder') {
      folder.expanded = true;
      folder.children = Array.isArray(folder.children) ? folder.children : [];
      folder.children.push(normalizeForPinned(removed));
    } else {
      sp.pinned.push(normalizeForPinned(removed));
    }
  } else if (section === 'today') {
    const idx = sp.today.findIndex((t) => t && t.id === targetId);
    const insertAt = idx < 0 ? sp.today.length : pos === 'after' ? idx + 1 : idx;
    sp.today.splice(insertAt, 0, normalizeForToday(removed));
  } else if (folderId) {
    const folder = findWsFolderMutable(sp.pinned, folderId);
    if (folder && folder.type !== 'live_folder') {
      folder.children = Array.isArray(folder.children) ? folder.children : [];
      const idx = folder.children.findIndex((c) => c && c.id === targetId);
      const insertAt = idx < 0 ? folder.children.length : pos === 'after' ? idx + 1 : idx;
      folder.children.splice(insertAt, 0, normalizeForPinned(removed));
    } else {
      sp.pinned.push(normalizeForPinned(removed));
    }
  } else {
    const idx = sp.pinned.findIndex((p) => p && p.id === targetId);
    const insertAt = idx < 0 ? sp.pinned.length : pos === 'after' ? idx + 1 : idx;
    sp.pinned.splice(insertAt, 0, normalizeForPinned(removed));
  }
  return true;
}

class WorkspaceWindowManager {
  constructor(options = {}) {
    this.BrowserWindow = options.BrowserWindow;
    this.WebContentsView = options.WebContentsView;
    this.session = options.session;
    this.shieldsEngine = options.shieldsEngine;
    this.faviconEngine = options.faviconEngine || null;
    this.applyGuestHardening = options.applyGuestHardening;
    this.attachWebContextMenu = options.attachWebContextMenu;
    this.webPreloadPath = options.webPreloadPath;
    this.workspacePreloadPath = options.workspacePreloadPath;
    this.workspaceHtmlPath = options.workspaceHtmlPath;
    this.getSpacesSummary = options.getSpacesSummary || (() => []);
    this.getSpaceSidebarState = typeof options.getSpaceSidebarState === 'function' ? options.getSpaceSidebarState : null;
    this.onReorderFavorites = typeof options.onReorderFavorites === 'function' ? options.onReorderFavorites : null;
    this.onReorderSpaceItem = typeof options.onReorderSpaceItem === 'function' ? options.onReorderSpaceItem : null;
    this.getSearchEngine = options.getSearchEngine || (() => 'google');
    this.onSendTabToMain = options.onSendTabToMain || null;
    this.onOpenMainSplit = options.onOpenMainSplit || null;
    this.onOpenExternalUrl = typeof options.onOpenExternalUrl === 'function' ? options.onOpenExternalUrl : null;
    this.onLayoutUpdated = typeof options.onLayoutUpdated === 'function' ? options.onLayoutUpdated : null;
    this.onWindowDragStop = typeof options.onWindowDragStop === 'function' ? options.onWindowDragStop : null;
    this.getInitialWindowBounds =
      typeof options.getInitialWindowBounds === 'function' ? options.getInitialWindowBounds : null;
    this.onWindowBoundsPersist =
      typeof options.onWindowBoundsPersist === 'function' ? options.onWindowBoundsPersist : null;
    this.windowIconPath = typeof options.windowIconPath === 'string' ? options.windowIconPath : '';
    this.isHiddenTestMode = Boolean(options.isHiddenTestMode);

    this.windows = new Map(); // winId -> rec
    this._wcToWindowId = new Map(); // guest wcId -> winId
    this._chromeWcToWindowId = new Map(); // chrome wcId -> winId
    this._nextWinSeq = 1;
    this._nextTabSeq = 1;
  }

  _buildSearchUrl(query) {
    const eng = String(this.getSearchEngine() || 'google').toLowerCase();
    const q = encodeURIComponent(query);
    if (eng === 'duckduckgo') return `https://duckduckgo.com/?q=${q}`;
    if (eng === 'perplexity') return `https://www.perplexity.ai/search?q=${q}`;
    return `https://www.google.com/search?q=${q}`;
  }

  _normalizeInputToUrl(rawInput) {
    const s = String(rawInput || '').trim();
    if (!s) return { url: 'about:blank', bang: null };
    const bang = bangRouter.parseBangQuery(s);
    if (bang) {
      if (bang.internalAction === 'ask-ai-split' && typeof this.onOpenMainSplit === 'function') {
        return { url: null, bang };
      }
      return { url: bang.url || 'https://www.google.com', bang };
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^about:/i.test(s) || /^omni:/i.test(s)) {
      return { url: s, bang: null };
    }
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+([/:?#].*)?$/i.test(s) && !/\s/.test(s)) {
      return { url: `https://${s}`, bang: null };
    }
    return { url: this._buildSearchUrl(s), bang: null };
  }

  _findSpaceMeta(spaceId) {
    const list = this.getSpacesSummary() || [];
    return (
      list.find((s) => s.id === spaceId) ||
      list[0] || { id: 'sp_work', name: 'Work', profileId: 'work', themeColor: '#6b82d6' }
    );
  }

  isWorkspaceWindow(win) {
    if (!win || typeof win.isDestroyed !== 'function' || win.isDestroyed()) return false;
    return this._chromeWcToWindowId.has(win.webContents.id);
  }

  getWindowIdByBrowserWindow(win) {
    if (!win || typeof win.isDestroyed !== 'function' || win.isDestroyed()) return null;
    return this._chromeWcToWindowId.get(win.webContents.id) || null;
  }

  getWindowByWebContentsId(wcId) {
    if (!wcId) return null;
    const byChrome = this._chromeWcToWindowId.get(wcId);
    if (byChrome) return this.windows.get(byChrome) || null;
    const byGuest = this._wcToWindowId.get(wcId);
    if (byGuest) return this.windows.get(byGuest) || null;
    return null;
  }

  pushToastToWindow(winId, message) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return false;
    this._pushToast(rec, String(message || ''));
    return true;
  }

  getActiveWebContents(winId) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return null;
    const tab = rec.tabs.find((t) => t.id === rec.activeTabId);
    if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return null;
    return tab.view.webContents;
  }

  getWindowSummaries() {
    const out = [];
    for (const rec of this.windows.values()) {
      if (rec.destroyed) continue;
      out.push({
        id: rec.id,
        spaceId: rec.spaceId,
        profileId: rec.profileId,
        partition: rec.partition,
        tabCount: rec.tabs.length,
        activeTabId: rec.activeTabId,
      });
    }
    return out;
  }

  _buildStatePayload(rec) {
    const spaces = this.getSpacesSummary() || [];
    const currentSpace = this._findSpaceMeta(rec.spaceId);
    const palette = deriveWindowPalette({ mode: 'workspace', space: currentSpace });
    const activeTab = rec.tabs.find((t) => t.id === rec.activeTabId) || null;
    const layout =
      rec.lastLayout ||
      computeSpatialViewportLayout({
        contentWidth: 1220,
        contentHeight: 820,
        sidebarWidth: rec.sidebarWidth,
        sidebarCollapsed: rec.sidebarCollapsed,
        isFullscreen: rec.isFullscreen,
        dtMode: rec.dtMode,
        dtTabMatches: rec.dtTabId === rec.activeTabId,
        dtSize: rec.dtSize,
      });
    const sidebarData = this.getSpaceSidebarState ? this.getSpaceSidebarState(rec.spaceId) || {} : {};
    return {
      windowId: rec.id,
      spaceId: rec.spaceId,
      profileId: rec.profileId,
      partition: rec.partition,
      spaces,
      favorites: Array.isArray(sidebarData.favorites) ? sidebarData.favorites : [],
      pinnedTabs: Array.isArray(sidebarData.pinnedTabs) ? sidebarData.pinnedTabs : [],
      spaceTodayTabs: Array.isArray(sidebarData.spaceTodayTabs) ? sidebarData.spaceTodayTabs : [],
      palette,
      sidebarCollapsed: Boolean(rec.sidebarCollapsed),
      sidebarWidth: clampSidebarWidth(rec.sidebarWidth),
      isFullscreen: Boolean(rec.isFullscreen),
      findBarOpen: Boolean(rec.findBarOpen),
      activeTabId: rec.activeTabId,
      zoomPercent: activeTab ? Math.round((activeTab.zoomFactor || 1) * 100) : 100,
      devToolsMode: rec.dtMode || 'closed',
      devToolsOpen: Boolean(rec.dtMode && rec.dtMode !== 'closed'),
      dtSize: Number(rec.dtSize) || 240,
      dtBarRect: layout.dtBarRect || null,
      tabs: rec.tabs.map((t) => {
        const wc = t.view && !t.view.webContents.isDestroyed() ? t.view.webContents : null;
        const audible =
          wc && typeof wc.isCurrentlyAudible === 'function'
            ? Boolean(wc.isCurrentlyAudible())
            : Boolean(t.audible);
        const muted =
          wc && typeof wc.isAudioMuted === 'function'
            ? Boolean(wc.isAudioMuted())
            : Boolean(t.muted);
        return {
          id: t.id,
          title: t.title || 'New Tab',
          url: t.url || '',
          favicon: t.favicon || '',
          loading: Boolean(t.loading),
          audible,
          isAudible: audible,
          muted,
          isMuted: muted,
          canGoBack: Boolean(wc && (wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack())),
          canGoForward: Boolean(wc && (wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward())),
        };
      }),
    };
  }

  _pushState(rec) {
    if (!rec || rec.destroyed || !rec.win || rec.win.isDestroyed()) return;
    try {
      rec.win.webContents.send('omni-workspace:state', this._buildStatePayload(rec));
    } catch (_err) {}
  }

  _pushToast(rec, msg) {
    if (!rec || rec.destroyed || !rec.win || rec.win.isDestroyed()) return;
    try {
      rec.win.webContents.send('omni-workspace:toast', String(msg || ''));
    } catch (_err) {}
  }

  _setSidebarState(rec, collapsed) {
    if (!rec || rec.destroyed || !rec.win || rec.win.isDestroyed()) return;
    rec.sidebarCollapsed = Boolean(collapsed);
    if (typeof rec.win.setWindowButtonVisibility === 'function') {
      try {
        rec.win.setWindowButtonVisibility(!rec.sidebarCollapsed);
      } catch (_err) {}
    }
    this._layoutActiveTab(rec);
    this._pushState(rec);
  }

  _layoutActiveTab(rec) {
    if (!rec || rec.destroyed || !rec.win || rec.win.isDestroyed()) return;
    const [w, h] = rec.win.getContentSize();
    const layout = computeSpatialViewportLayout({
      contentWidth: w,
      contentHeight: h,
      sidebarWidth: rec.sidebarWidth,
      sidebarCollapsed: rec.sidebarCollapsed,
      isFullscreen: rec.isFullscreen,
      dtMode: rec.dtMode,
      dtTabMatches: rec.dtTabId === rec.activeTabId,
      dtSize: rec.dtSize,
    });
    rec.lastLayout = layout;
    const showNativeViews = !rec.overlayOpen;
    const topReserve = showNativeViews
      ? Math.max(rec.topPeekOpen && rec.sidebarCollapsed ? 46 : 0, rec.findBarOpen ? 48 : 0)
      : 0;
    const topPeekOffset =
      topReserve > 0
        ? Math.max(0, topReserve - layout.paneBounds.y)
        : 0;
    const effectivePaneBounds =
      topPeekOffset > 0
        ? {
            ...layout.paneBounds,
            y: layout.paneBounds.y + topPeekOffset,
            height: Math.max(80, layout.paneBounds.height - topPeekOffset),
          }
        : layout.paneBounds;

    for (const tab of rec.tabs) {
      if (!tab.view || tab.view.webContents.isDestroyed()) continue;
      const isActive = tab.id === rec.activeTabId;
      const visible = showNativeViews && isActive;
      tab.view.setVisible(visible);
      if (tab.lastGuestTabVisible !== isActive) {
        tab.lastGuestTabVisible = isActive;
        try {
          tab.view.webContents.send('arc:guest-tab-visibility', { visible: isActive });
        } catch (_err) {}
      }
      if (isActive) {
        if (typeof tab.view.setBorderRadius === 'function') {
          tab.view.setBorderRadius(layout.radius);
        }
        tab.view.setBounds(effectivePaneBounds);
        if (showNativeViews && layout.dtOpen && rec.dtView && !rec.dtView.webContents.isDestroyed()) {
          if (typeof rec.dtView.setBorderRadius === 'function') {
            rec.dtView.setBorderRadius(layout.radius);
          }
          rec.dtView.setVisible(true);
          rec.dtView.setBounds(layout.dtBounds);
        }
      }
    }
    if ((!showNativeViews || !layout.dtOpen) && rec.dtView && !rec.dtView.webContents.isDestroyed()) {
      rec.dtView.setVisible(false);
      rec.dtView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    }
    if (typeof this.onLayoutUpdated === 'function') {
      try {
        this.onLayoutUpdated(rec);
      } catch (_err) {}
    }
  }

  _sendCommand(rec, cmd, payload) {
    if (!rec || rec.destroyed || !rec.win || rec.win.isDestroyed()) return false;
    try {
      rec.win.webContents.send('arc:command', cmd, payload);
      return true;
    } catch (_err) {
      return false;
    }
  }

  async dispatchMenuCommand(winId, cmd, payload) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return false;
    const wc = this.getActiveWebContents(winId);
    switch (cmd) {
      case 'new-tab':
      case 'command-bar-new':
        await this.createTab(winId, 'about:blank');
        if (rec.sidebarCollapsed) this._setSidebarState(rec, false);
        rec.win.webContents.send('omni-workspace:focus-url');
        return true;
      case 'toggle-sidebar':
        this._setSidebarState(rec, typeof payload?.collapsed === 'boolean' ? payload.collapsed : !rec.sidebarCollapsed);
        return true;
      case 'close-active-tab':
        if (rec.win && !rec.win.isDestroyed()) {
          rec.win.webContents.send('arc:command', 'close-active-tab');
        } else if (rec.activeTabId) {
          await this.closeTab(winId, rec.activeTabId);
        }
        return true;
      case 'close-tab':
        if (rec.activeTabId) await this.closeTab(winId, rec.activeTabId);
        return true;
      case 'reload':
      case 'reload-page':
        if (wc) wc.reload();
        return true;
      case 'hard-reload':
      case 'hard-reload-page':
        if (wc && !wc.isDestroyed()) wc.reloadIgnoringCache();
        return true;
      case 'empty-cache-hard-reload':
      case 'empty-cache-hard-reload-page':
        if (wc && !wc.isDestroyed()) {
          if (wc.session && typeof wc.session.clearCache === 'function') {
            await wc.session.clearCache().catch(() => {});
          }
          if (!wc.isDestroyed()) wc.reloadIgnoringCache();
        }
        return true;
      case 'stop':
        if (wc && !wc.isDestroyed()) wc.stop();
        return true;
      case 'back':
      case 'nav-back':
        if (wc && (wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack())) wc.goBack();
        return true;
      case 'forward':
      case 'nav-forward':
        if (wc && (wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward())) wc.goForward();
        return true;
      case 'focus-url':
      case 'command-bar-url':
      case 'focus-omnibar':
        if (rec.sidebarCollapsed) this._setSidebarState(rec, false);
        rec.win.webContents.send('omni-workspace:focus-url');
        return true;
      case 'find':
      case 'find-in-page':
        if (rec.sidebarCollapsed) this._setSidebarState(rec, false);
        return this._sendCommand(rec, 'find', payload);
      case 'find-next':
      case 'find-prev':
        return this._sendCommand(rec, cmd, payload);
      case 'devtools':
      case 'inspect-webpage':
        return this.toggleDevTools(winId, payload?.mode || '');
      case 'toggle-docked-devtools': {
        const nextMode = rec.dtMode === 'bottom' ? 'right' : rec.dtMode === 'right' ? 'detach' : 'bottom';
        return this.toggleDevTools(winId, nextMode);
      }
      case 'view-source': {
        const curUrl = String(wc?.getURL?.() || '').trim();
        if (curUrl && !/^view-source:/i.test(curUrl) && curUrl !== 'about:blank') {
          await this.createTab(winId, `view-source:${curUrl}`);
        }
        return true;
      }
      case 'zoom-in':
      case 'zoom-out':
      case 'zoom-reset':
        return this.zoomActiveTab(winId, cmd);
      case 'print-page':
        if (wc) {
          wc.print({ silent: false, printBackground: true }, () => {});
        }
        return true;
      case 'copy-url':
        if (wc) {
          const { clipboard } = require('electron');
          clipboard.writeText(wc.getURL() || '');
          this._pushToast(rec, 'Copied URL');
        }
        return true;
      case 'open-in-default-browser': {
        const res = await this.openExternalUrl(winId, payload?.url || '');
        return Boolean(res?.ok);
      }
      case 'reopen-closed-tab': {
        const res = await this.reopenClosedTab(winId);
        return Boolean(res?.ok);
      }
      default:
        return false;
    }
  }

  _wireShortcutInput(rec, wc) {
    if (!wc || wc.isDestroyed()) return;
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const metaOrCtrl = process.platform === 'darwin' ? Boolean(input.meta) : Boolean(input.control);
      const key = String(input.key || '').toLowerCase();

      if (metaOrCtrl && !input.alt && key === 'l') {
        event.preventDefault();
        if (rec.sidebarCollapsed) this._setSidebarState(rec, false);
        rec.win?.webContents.send('omni-workspace:focus-url');
        return;
      }
      if (metaOrCtrl && !input.alt && !input.shift && key === 's') {
        event.preventDefault();
        this._setSidebarState(rec, !rec.sidebarCollapsed);
        return;
      }
      if (metaOrCtrl && !input.alt && input.shift && key === 't') {
        event.preventDefault();
        this.reopenClosedTab(rec.id).catch(() => {});
        return;
      }
      if (metaOrCtrl && !input.alt && !input.shift && key === 't') {
        event.preventDefault();
        this.createTab(rec.id, 'about:blank')
          .then(() => {
            if (rec.sidebarCollapsed) this._setSidebarState(rec, false);
            rec.win?.webContents.send('omni-workspace:focus-url');
          })
          .catch(() => {});
        return;
      }
      if (metaOrCtrl && !input.alt && key === 'w') {
        event.preventDefault();
        if (input.shift) {
          rec.win?.close();
          return;
        }
        if (rec.win && !rec.win.isDestroyed()) {
          rec.win.webContents.send('arc:command', 'close-active-tab');
        } else if (rec.tabs.length <= 1) {
          rec.win?.close();
        } else if (rec.activeTabId) {
          this.closeTab(rec.id, rec.activeTabId);
        }
        return;
      }
      if ((metaOrCtrl && key === 'r') || key === 'f5') {
        event.preventDefault();
        if (input.shift) wc.reloadIgnoringCache();
        else wc.reload();
        return;
      }
      if (metaOrCtrl && !input.alt && key === '[') {
        event.preventDefault();
        if (wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack()) wc.goBack();
        return;
      }
      if (metaOrCtrl && !input.alt && key === ']') {
        event.preventDefault();
        if (wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward()) wc.goForward();
        return;
      }
      if (metaOrCtrl && !input.alt && key === 'f') {
        event.preventDefault();
        if (rec.sidebarCollapsed) this._setSidebarState(rec, false);
        this._sendCommand(rec, 'find');
        return;
      }
      if (metaOrCtrl && !input.alt && key === 'g') {
        event.preventDefault();
        this._sendCommand(rec, input.shift ? 'find-prev' : 'find-next');
        return;
      }
      if ((metaOrCtrl && input.alt && key === 'i') || key === 'f12') {
        event.preventDefault();
        this.toggleDevTools(rec.id);
        return;
      }
      if (metaOrCtrl && input.alt && !input.shift && (key === 'b' || String(input.code || '') === 'KeyB')) {
        event.preventDefault();
        this.openExternalUrl(rec.id).catch(() => {});
        return;
      }
      if (metaOrCtrl && !input.alt && key === 'p') {
        event.preventDefault();
        this.dispatchMenuCommand(rec.id, 'print-page');
        return;
      }
      if (metaOrCtrl && !input.alt && (key === '=' || key === '+' || key === '-' || key === '0')) {
        event.preventDefault();
        const act = key === '0' ? 'zoom-reset' : key === '-' ? 'zoom-out' : 'zoom-in';
        this.zoomActiveTab(rec.id, act);
      }
    });
  }

  async openWindow({ spaceId = '', profileId = '', initialUrl = '', initialTitle = '' } = {}) {
    const sp = this._findSpaceMeta(spaceId);
    const resolvedSpaceId = sp.id;
    const resolvedProfileId = String(profileId || sp.profileId || 'work');
    const palette = deriveWindowPalette({ mode: 'workspace', space: sp });
    const partition = this.shieldsEngine
      ? this.shieldsEngine.attachToProfileSession(resolvedProfileId)
      : `persist:rearc-${resolvedProfileId}`;

    const winId = `ws_${this._nextWinSeq++}`;
    let initBounds = null;
    try {
      initBounds = this.getInitialWindowBounds ? this.getInitialWindowBounds(this.windows.size) : null;
    } catch (_e) {}
    const winOpts = {
      width: Number.isFinite(Number(initBounds?.width)) ? Math.max(680, Math.round(Number(initBounds.width))) : 1220,
      height: Number.isFinite(Number(initBounds?.height)) ? Math.max(460, Math.round(Number(initBounds.height))) : 820,
      ...(initBounds?.x !== undefined && initBounds?.y !== undefined
        ? { x: Math.round(Number(initBounds.x)), y: Math.round(Number(initBounds.y)) }
        : {}),
      minWidth: 680,
      minHeight: 460,
      title: sp?.name ? `Omni Browser — ${sp.name}` : 'Omni Browser — Workspace',
      backgroundColor: palette.frameMatte || WORKSPACE_BG,
      frame: false,
      roundedCorners: true,
      hasShadow: true,
      show: !this.isHiddenTestMode,
      webPreferences: {
        preload: this.workspacePreloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    };
    if (process.platform === 'linux' && this.windowIconPath) {
      try {
        if (require('fs').existsSync(this.windowIconPath)) {
          winOpts.icon = this.windowIconPath;
        }
      } catch (_e) {}
    }
    const win = new this.BrowserWindow(winOpts);

    const chromeWcId = win.webContents.id;
    const rec = {
      id: winId,
      win,
      chromeWcId,
      spaceId: resolvedSpaceId,
      profileId: resolvedProfileId,
      partition,
      sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
      sidebarCollapsed: false,
      isFullscreen: false,
      overlayOpen: false,
      topPeekOpen: false,
      findBarOpen: false,
      lastLayout: null,
      activeTabId: null,
      tabs: [],
      closedTabs: [],
      dtView: null,
      dtTabId: null,
      dtMode: 'closed', // 'bottom' | 'right' | 'detach' | 'closed'
      dtDetachWin: null,
      dtSize: 240,
      _reattachingDt: false,
      destroyed: false,
    };

    this.windows.set(winId, rec);
    this._chromeWcToWindowId.set(chromeWcId, winId);
    this._wireShortcutInput(rec, win.webContents);

    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, targetUrl) => {
      const urlStr = String(targetUrl || '');
      if (!urlStr || /^file:/i.test(urlStr) || /^about:blank/i.test(urlStr)) return;
      event.preventDefault();
    });
    win.webContents.on('will-redirect', (event, targetUrl) => {
      const urlStr = String(targetUrl || '');
      if (!urlStr || /^file:/i.test(urlStr) || /^about:blank/i.test(urlStr)) return;
      event.preventDefault();
    });

    win.on('resize', () => {
      this._layoutActiveTab(rec);
      if (rec.dtMode === 'bottom' || rec.dtMode === 'right') {
        this._pushState(rec);
      }
      this.onWindowBoundsPersist?.(win, { sync: false });
    });
    win.on('move', () => {
      this.onWindowBoundsPersist?.(win, { sync: false });
    });
    win.on('close', () => {
      this.onWindowBoundsPersist?.(win, { sync: true });
    });
    win.on('focus', () => {
      if (rec.destroyed || win.isDestroyed()) return;
      try {
        win.webContents.send('arc:window-focus', true);
        win.webContents.send('arc:command', 'window-focus-state', { focused: true });
      } catch (_e) {}
    });
    win.on('blur', () => {
      this.onWindowDragStop?.();
      if (rec.destroyed || win.isDestroyed()) return;
      try {
        win.webContents.send('arc:window-focus', false);
        win.webContents.send('arc:command', 'window-focus-state', { focused: false });
      } catch (_e) {}
    });
    win.on('maximize', () => {
      if (rec.destroyed || win.isDestroyed()) return;
      try {
        win.webContents.send('arc:command', 'window-maximized-state', { maximized: true });
      } catch (_e) {}
      this.onWindowBoundsPersist?.(win, { sync: false });
    });
    win.on('unmaximize', () => {
      if (rec.destroyed || win.isDestroyed()) return;
      try {
        win.webContents.send('arc:command', 'window-maximized-state', { maximized: false });
      } catch (_e) {}
      this.onWindowBoundsPersist?.(win, { sync: false });
    });
    win.on('enter-full-screen', () => {
      rec.isFullscreen = true;
      this._layoutActiveTab(rec);
      this._pushState(rec);
      try {
        win.webContents.send('arc:fullscreen-changed', true);
        win.webContents.send('arc:command', 'fullscreen-state', { fullscreen: true, fullScreen: true });
      } catch (_e) {}
    });
    win.on('leave-full-screen', () => {
      rec.isFullscreen = false;
      this._layoutActiveTab(rec);
      this._pushState(rec);
      try {
        win.webContents.send('arc:fullscreen-changed', false);
        win.webContents.send('arc:command', 'fullscreen-state', { fullscreen: false, fullScreen: false });
      } catch (_e) {}
    });
    win.on('closed', () => {
      this.onWindowDragStop?.();
      this._cleanupWindow(winId);
    });

    await win.loadFile(this.workspaceHtmlPath, {
      query: { windowId: winId, spaceId: resolvedSpaceId },
    });

    await this.createTab(winId, initialUrl || 'omni://start', initialTitle);
    return this._buildStatePayload(rec);
  }

  async createTab(winId, rawUrl = 'about:blank', initialTitle = '') {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed || !rec.win || rec.win.isDestroyed()) return null;

    const tabId = `wst_${this._nextTabSeq++}`;
    const view = new this.WebContentsView({
      webPreferences: {
        partition: rec.partition,
        preload: this.webPreloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: true,
        sandbox: true,
        spellcheck: true,
        paintWhenInitiallyHidden: true,
        navigateOnDragDrop: false,
      },
    });
    if (typeof view.setBackgroundColor === 'function') {
      view.setBackgroundColor(WORKSPACE_VIEW_BG);
    }
    rec.win.contentView.addChildView(view);

    const wc = view.webContents;
    this._wcToWindowId.set(wc.id, winId);
    if (typeof this.applyGuestHardening === 'function') {
      this.applyGuestHardening(wc, { kind: 'workspace', tabId, windowId: winId });
    }
    if (typeof this.attachWebContextMenu === 'function') {
      this.attachWebContextMenu(wc, {
        getTabId: () => tabId,
        littleWin: rec.win,
        isWorkspace: true,
      });
    }
    this._wireShortcutInput(rec, wc);

    const initialSeedFavicon =
      rawUrl && rawUrl !== 'about:blank' ? this.faviconEngine?.getCachedFavicon?.(rawUrl) || '' : '';
    const tab = {
      id: tabId,
      view,
      wcId: wc.id,
      url: rawUrl && rawUrl !== 'about:blank' ? rawUrl : '',
      title: initialTitle || 'New Tab',
      favicon: initialSeedFavicon,
      loading: false,
      muted: false,
      audible: false,
      zoomFactor: 1,
    };
    rec.tabs.push(tab);
    rec.activeTabId = tabId;

    const originOf = (u) => {
      try {
        return new URL(String(u || '')).origin;
      } catch (_e) {
        return '';
      }
    };
    const seenFaviconUrls = new Set();

    wc.on?.('audio-state-changed', (ev) => {
      if (rec.destroyed || wc.isDestroyed()) return;
      const audible = Boolean(
        ev?.audible ?? (typeof wc.isCurrentlyAudible === 'function' ? wc.isCurrentlyAudible() : false)
      );
      const muted =
        typeof wc.isAudioMuted === 'function' ? Boolean(wc.isAudioMuted()) : Boolean(tab.muted);
      if (tab.audible !== audible || tab.muted !== muted) {
        tab.audible = audible;
        tab.muted = muted;
        this._pushState(rec);
      }
    });
    wc.on('did-start-loading', () => {
      tab.loading = true;
      this._pushState(rec);
    });
    wc.on('did-stop-loading', () => {
      tab.loading = false;
      this._pushState(rec);
      const curUrl = wc.isDestroyed() ? '' : wc.getURL() || tab.url || '';
      if (!tab.favicon && curUrl && /^https?:\/\//i.test(curUrl) && this.faviconEngine) {
        const cached = this.faviconEngine.getCachedFavicon(curUrl);
        if (cached) {
          tab.favicon = cached;
          this._pushState(rec);
        } else {
          setTimeout(() => {
            if (rec.destroyed || wc.isDestroyed() || seenFaviconUrls.has(curUrl) || tab.favicon) return;
            if ((wc.getURL() || '') !== curUrl) return;
            this.faviconEngine
              .resolveFaviconForUrl(curUrl, { ses: wc.session, isEphemeral: false, allowNetwork: true })
              .then((dataUrl) => {
                if (dataUrl && !rec.destroyed && !wc.isDestroyed() && (wc.getURL() || '') === curUrl) {
                  tab.favicon = dataUrl;
                  this._pushState(rec);
                }
              })
              .catch(() => {});
          }, 140);
        }
      }
    });
    wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      tab.loading = false;
      this._pushState(rec);
      if (validatedURL && !/^about:blank/i.test(String(validatedURL))) {
        this._pushToast(rec, `Failed to load page (${errorDescription || `ERR_${errorCode}`})`);
      }
    });
    wc.on('page-title-updated', (_ev, title) => {
      if (title) tab.title = title;
      this._pushState(rec);
    });
    let faviconReqSeq = 0;
    wc.on('page-favicon-updated', async (_ev, favicons) => {
      if (!Array.isArray(favicons) || favicons.length === 0) return;
      const curUrl = wc.isDestroyed() ? tab.url || '' : wc.getURL() || tab.url || '';
      if (curUrl) seenFaviconUrls.add(curUrl);
      const reqSeq = ++faviconReqSeq;
      let resolvedUrl = '';
      let isDynamic = false;
      if (this.faviconEngine) {
        const res = await this.faviconEngine
          .resolveIconCandidates({
            candidates: favicons.slice(0, 8),
            pageUrl: curUrl,
            ses: wc.session,
            isEphemeral: false,
          })
          .catch(() => null);
        resolvedUrl = res?.dataUrl || '';
        isDynamic = Boolean(res?.isDynamic);
      }
      if (!resolvedUrl && typeof favicons[0] === 'string' && /^data:image\//i.test(favicons[0])) {
        resolvedUrl = favicons[0];
        isDynamic = Boolean(this.faviconEngine?.isDynamicCandidate?.(favicons[0]));
      }
      if (reqSeq !== faviconReqSeq || rec.destroyed || wc.isDestroyed()) return;
      const liveUrl = wc.getURL() || tab.url || '';
      if (curUrl && liveUrl && originOf(liveUrl) !== originOf(curUrl)) return;
      if (resolvedUrl) {
        tab.favicon = resolvedUrl;
        tab.isDynamicFavicon = isDynamic;
        this._pushState(rec);
      }
    });
    const syncUrl = (_ev, url) => {
      if (url && !url.startsWith('devtools://')) {
        const prevOrigin = originOf(tab.url);
        const nextOrigin = originOf(url);
        tab.url = url;
        if (nextOrigin && nextOrigin !== prevOrigin) {
          faviconReqSeq += 1;
          tab.favicon = this.faviconEngine?.getCachedFavicon?.(url) || '';
          tab.isDynamicFavicon = false;
        }
        this._pushState(rec);
      }
    };
    wc.on('did-navigate', syncUrl);
    wc.on('did-navigate-in-page', syncUrl);
    wc.on('found-in-page', (_ev, res) => {
      if (!rec.destroyed && !rec.win.isDestroyed()) {
        rec.win.webContents.send('arc:command', 'found-in-page-result', res);
      }
    });
    wc.on('devtools-closed', () => {
      if (rec.destroyed || rec._reattachingDt || rec.dtTabId !== tabId) return;
      if (!wc.isDestroyed() && typeof wc.isDevToolsOpened === 'function' && wc.isDevToolsOpened()) {
        return;
      }
      this.closeDevTools(winId);
    });
    wc.on('will-navigate', (event, targetUrl) => {
      const urlStr = String(targetUrl || '');
      if (!urlStr || /^about:blank/i.test(urlStr)) return;
      if (/^magnet:/i.test(urlStr)) {
        event.preventDefault();
        return;
      }
      if (!/^(https?|data|blob|omni|devtools|chrome-extension):/i.test(urlStr)) {
        event.preventDefault();
      }
    });
    wc.on('will-redirect', (event, targetUrl) => {
      const urlStr = String(targetUrl || '');
      if (/^magnet:/i.test(urlStr)) {
        event.preventDefault();
        return;
      }
      if (!/^(https?|data|blob|about|omni|devtools|chrome-extension):/i.test(urlStr)) {
        event.preventDefault();
      }
    });
    wc.on('did-create-window', (childWin) => {
      try {
        childWin?.webContents?.setWindowOpenHandler?.(() => ({ action: 'deny' }));
      } catch (_e) {}
    });
    wc.setWindowOpenHandler((details) => {
      if (details?.url && /^https?:\/\//i.test(details.url)) {
        this.createTab(winId, details.url).catch(() => {});
      }
      return { action: 'deny' };
    });

    this._layoutActiveTab(rec);
    this._pushState(rec);

    if (rawUrl && rawUrl !== 'about:blank') {
      const normalized = this._normalizeInputToUrl(rawUrl);
      if (normalized.url) {
        tab.url = normalized.url;
        wc.loadURL(normalized.url).catch(() => {});
      }
    } else {
      rec.win.webContents.send('omni-workspace:focus-url');
    }

    return tabId;
  }

  async activateTab(winId, tabId) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return false;
    const found = rec.tabs.find((t) => t.id === tabId);
    if (!found) return false;
    rec.activeTabId = tabId;
    this._layoutActiveTab(rec);
    this._pushState(rec);
    return true;
  }

  async closeTab(winId, tabId) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return false;
    const idx = rec.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return false;
    const [removed] = rec.tabs.splice(idx, 1);
    const closedUrl = String(
      removed?.view && !removed.view.webContents.isDestroyed()
        ? removed.view.webContents.getURL() || removed.url || ''
        : removed?.url || ''
    ).trim();
    if (closedUrl && !/^about:blank$/i.test(closedUrl)) {
      if (!Array.isArray(rec.closedTabs)) rec.closedTabs = [];
      rec.closedTabs.push({
        url: closedUrl,
        title: String(removed?.title || closedUrl).slice(0, 200),
      });
      if (rec.closedTabs.length > 25) rec.closedTabs.shift();
    }

    if (rec.dtTabId === tabId) {
      await this.closeDevTools(winId);
    }
    if (removed?.view) {
      this._wcToWindowId.delete(removed.view.webContents.id);
      try {
        rec.win.contentView.removeChildView(removed.view);
      } catch (_err) {}
      try {
        if (!removed.view.webContents.isDestroyed()) {
          removed.view.webContents.close({ waitForBeforeUnload: false });
        }
      } catch (_err) {}
    }

    if (rec.tabs.length === 0) {
      rec.win?.close();
      return true;
    }
    if (rec.activeTabId === tabId) {
      rec.activeTabId = rec.tabs[Math.max(0, idx - 1)].id;
    }
    this._layoutActiveTab(rec);
    this._pushState(rec);
    return true;
  }

  async closeTabs(winId, tabIds = []) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return false;
    const uniqueIds = [];
    const seen = new Set();
    for (const rawId of Array.isArray(tabIds) ? tabIds : []) {
      const id = String(rawId || '');
      if (id && !seen.has(id) && rec.tabs.some((t) => t.id === id)) {
        seen.add(id);
        uniqueIds.push(id);
      }
    }
    if (uniqueIds.length === 0) {
      return rec.activeTabId ? this.closeTab(winId, rec.activeTabId) : false;
    }
    if (uniqueIds.length === 1) {
      return this.closeTab(winId, uniqueIds[0]);
    }
    if (uniqueIds.length >= rec.tabs.length) {
      for (const t of rec.tabs) {
        const closedUrl = String(
          t?.view && !t.view.webContents.isDestroyed()
            ? t.view.webContents.getURL() || t.url || ''
            : t?.url || ''
        ).trim();
        if (closedUrl && !/^about:blank$/i.test(closedUrl)) {
          if (!Array.isArray(rec.closedTabs)) rec.closedTabs = [];
          rec.closedTabs.push({
            url: closedUrl,
            title: String(t?.title || closedUrl).slice(0, 200),
          });
          if (rec.closedTabs.length > 25) rec.closedTabs.shift();
        }
      }
      rec.win?.close();
      return true;
    }

    let minRemovedIdx = Infinity;
    let activeWasRemoved = false;
    for (const tabId of uniqueIds) {
      const idx = rec.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) continue;
      minRemovedIdx = Math.min(minRemovedIdx, idx);
      if (rec.activeTabId === tabId) activeWasRemoved = true;
      const [removed] = rec.tabs.splice(idx, 1);
      const closedUrl = String(
        removed?.view && !removed.view.webContents.isDestroyed()
          ? removed.view.webContents.getURL() || removed.url || ''
          : removed?.url || ''
      ).trim();
      if (closedUrl && !/^about:blank$/i.test(closedUrl)) {
        if (!Array.isArray(rec.closedTabs)) rec.closedTabs = [];
        rec.closedTabs.push({
          url: closedUrl,
          title: String(removed?.title || closedUrl).slice(0, 200),
        });
        if (rec.closedTabs.length > 25) rec.closedTabs.shift();
      }
      if (rec.dtTabId === tabId) {
        await this.closeDevTools(winId);
      }
      if (removed?.view) {
        this._wcToWindowId.delete(removed.view.webContents.id);
        try {
          rec.win.contentView.removeChildView(removed.view);
        } catch (_err) {}
        try {
          if (!removed.view.webContents.isDestroyed()) {
            removed.view.webContents.close({ waitForBeforeUnload: false });
          }
        } catch (_err) {}
      }
    }

    if (rec.tabs.length === 0) {
      rec.win?.close();
      return true;
    }
    if (activeWasRemoved) {
      const nextIdx = Number.isFinite(minRemovedIdx)
        ? Math.max(0, Math.min(minRemovedIdx, rec.tabs.length - 1))
        : 0;
      rec.activeTabId = rec.tabs[nextIdx].id;
    }
    this._layoutActiveTab(rec);
    this._pushState(rec);
    return true;
  }

  async navigateTab(winId, rawInput, tabId = '') {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return { ok: false };
    const targetId = tabId || rec.activeTabId;
    const tab = rec.tabs.find((t) => t.id === targetId);
    if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return { ok: false };

    const { url, bang } = this._normalizeInputToUrl(rawInput);
    if (!url && bang?.internalAction === 'ask-ai-split' && typeof this.onOpenMainSplit === 'function') {
      this.onOpenMainSplit(bang.query || '');
      return { ok: true, internalAction: bang.internalAction };
    }
    if (!url) return { ok: false };
    tab.url = url;
    this._pushState(rec);
    try {
      await tab.view.webContents.loadURL(url);
    } catch (_err) {}
    return { ok: true, url, bang: bang ? bang.bang : null };
  }

  async switchSpace(winId, nextSpaceId) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return { ok: false };
    const sp = this._findSpaceMeta(nextSpaceId);
    const palette = deriveWindowPalette({ mode: 'workspace', space: sp });
    rec.spaceId = sp.id;
    rec.profileId = sp.profileId || 'work';
    rec.partition = this.shieldsEngine
      ? this.shieldsEngine.attachToProfileSession(rec.profileId)
      : `persist:rearc-${rec.profileId}`;
    if (typeof rec.win?.setBackgroundColor === 'function') {
      try { rec.win.setBackgroundColor(palette.frameMatte); } catch (_err) {}
    }
    this._pushToast(rec, `Switched Space to ${sp.name}`);
    this._pushState(rec);
    return this._buildStatePayload(rec);
  }

  zoomActiveTab(winId, action) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return false;
    const tab = rec.tabs.find((t) => t.id === rec.activeTabId);
    if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return false;
    const wc = tab.view.webContents;
    let next = 1;
    if (action !== 'zoom-reset') {
      const cur = Number(wc.getZoomFactor?.() || 1);
      if (action === 'zoom-in') {
        next = ZOOM_FACTORS.find((f) => f > cur + 0.01) || ZOOM_FACTORS[ZOOM_FACTORS.length - 1];
      } else if (action === 'zoom-out') {
        next = [...ZOOM_FACTORS].reverse().find((f) => f < cur - 0.01) || ZOOM_FACTORS[0];
      }
    }
    try {
      wc.setZoomFactor(next);
    } catch (_err) {}
    tab.zoomFactor = next;
    this._pushToast(rec, `Zoom ${Math.round(next * 100)}%`);
    this._pushState(rec);
    return true;
  }

  async toggleDevTools(winId, forceMode = '') {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return false;
    const wc = this.getActiveWebContents(winId);
    if (!wc) return false;

    const targetTabId = rec.activeTabId;
    if (!forceMode && rec.dtMode !== 'closed' && rec.dtTabId === targetTabId) {
      await this.closeDevTools(winId);
      return true;
    }

    const nextMode =
      forceMode === 'right' || forceMode === 'bottom' || forceMode === 'detach'
        ? forceMode
        : rec.dtMode === 'right'
          ? 'right'
          : 'bottom';

    if (nextMode === 'detach') {
      rec._reattachingDt = true;
      try { wc.closeDevTools(); } catch (_err) {} finally {
        rec._reattachingDt = false;
      }
      if (rec.dtDetachWin && !rec.dtDetachWin.isDestroyed()) rec.dtDetachWin.destroy();
      const dtWin = new this.BrowserWindow({
        width: 820,
        height: 540,
        title: 'Omni DevTools',
        backgroundColor: '#1a1b26',
        show: !this.isHiddenTestMode,
      });
      rec.dtDetachWin = dtWin;
      dtWin.on('closed', () => {
        if (rec.dtDetachWin === dtWin) {
          rec.dtDetachWin = null;
          rec.dtMode = 'closed';
          this._pushState(rec);
        }
      });
      wc.setDevToolsWebContents(dtWin.webContents);
      wc.openDevTools();
      rec.dtMode = 'detach';
      rec.dtTabId = targetTabId;
      this._layoutActiveTab(rec);
      this._pushState(rec);
      return true;
    }

    if (rec.dtDetachWin && !rec.dtDetachWin.isDestroyed()) {
      rec.dtDetachWin.destroy();
      rec.dtDetachWin = null;
    }

    if (!rec.dtView || rec.dtView.webContents.isDestroyed()) {
      rec.dtView = new this.WebContentsView({
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      if (typeof rec.dtView.setBackgroundColor === 'function') {
        rec.dtView.setBackgroundColor('#1b1d28');
      }
      rec.win.contentView.addChildView(rec.dtView);
    }
    if (rec.dtTabId !== targetTabId || rec.dtMode === 'closed' || rec.dtMode === 'detach') {
      rec._reattachingDt = true;
      try {
        try { wc.closeDevTools(); } catch (_err) {}
        wc.setDevToolsWebContents(rec.dtView.webContents);
        wc.openDevTools();
      } finally {
        rec._reattachingDt = false;
      }
    }
    rec.dtMode = nextMode;
    rec.dtTabId = targetTabId;
    this._layoutActiveTab(rec);
    this._pushState(rec);
    return true;
  }

  async closeDevTools(winId) {
    const rec = this.windows.get(winId);
    if (!rec) return;
    const dtTab = rec.tabs.find((t) => t.id === rec.dtTabId) || null;
    const wc = (dtTab && dtTab.view && !dtTab.view.webContents.isDestroyed() ? dtTab.view.webContents : null) || this.getActiveWebContents(winId);
    if (wc && !wc.isDestroyed()) {
      rec._reattachingDt = true;
      try { wc.closeDevTools(); } catch (_err) {} finally {
        rec._reattachingDt = false;
      }
    }
    if (rec.dtDetachWin && !rec.dtDetachWin.isDestroyed()) {
      rec.dtDetachWin.destroy();
      rec.dtDetachWin = null;
    }
    rec.dtMode = 'closed';
    rec.dtTabId = null;
    this._layoutActiveTab(rec);
    this._pushState(rec);
  }

  /**
   * Opens the active tab's (or explicit) http/https URL in the OS default browser.
   */
  async openExternalUrl(winId, explicitUrl = '') {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return { ok: false, error: 'Workspace window not found' };
    const wc = this.getActiveWebContents(winId);
    const tab = rec.tabs.find((t) => t.id === rec.activeTabId);
    const rawUrl = String(explicitUrl || wc?.getURL?.() || tab?.url || '').trim();
    const check = validateSafeExternalHttpUrl(rawUrl, { isTor: false });
    if (!check.ok) {
      this._pushToast(rec, check.error);
      return check;
    }
    if (typeof this.onOpenExternalUrl === 'function') {
      const res = await this.onOpenExternalUrl(check.href, { isTor: false, silentToast: true });
      if (res && res.ok === false) {
        this._pushToast(rec, res.error || 'Failed to open default browser');
        return res;
      }
      this._pushToast(rec, 'Opened in Default Browser');
      return { ok: true, url: check.href };
    }
    return { ok: false, error: 'External browser handoff unavailable' };
  }

  async sendActiveTabToMain(winId) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return { ok: false };
    const tab = rec.tabs.find((t) => t.id === rec.activeTabId);
    if (!tab) return { ok: false };
    const payload = {
      url: tab.url || 'about:blank',
      title: tab.title || 'Tab',
      spaceId: rec.spaceId,
    };
    if (typeof this.onSendTabToMain === 'function') {
      this.onSendTabToMain(payload);
    }
    await this.closeTab(winId, tab.id);
    return { ok: true };
  }

  async handleAction(payload = {}) {
    const winId = String(payload.windowId || '');
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return { ok: false, error: 'Workspace window not found' };
    const wc = this.getActiveWebContents(winId);

    switch (payload.action) {
      case 'get-state':
        return this._buildStatePayload(rec);
      case 'new-tab': {
        let initialTarget = payload.url || 'about:blank';
        if (typeof payload.input === 'string' && payload.input.trim()) {
          const parsed = this._normalizeInputToUrl(payload.input);
          if (!parsed.url && parsed.bang?.internalAction === 'ask-ai-split' && typeof this.onOpenMainSplit === 'function') {
            this.onOpenMainSplit(parsed.bang.query || '');
            return { ok: true, internalAction: parsed.bang.internalAction, ...this._buildStatePayload(rec) };
          }
          if (parsed.url) initialTarget = parsed.url;
        }
        const tabId = await this.createTab(winId, initialTarget);
        return { ok: Boolean(tabId), tabId, ...this._buildStatePayload(rec) };
      }
      case 'set-overlay-open': {
        const nextOverlayOpen = Boolean(payload.open);
        const nextTopPeekOpen = Boolean(payload.topPeek);
        if (rec.overlayOpen !== nextOverlayOpen || rec.topPeekOpen !== nextTopPeekOpen) {
          rec.overlayOpen = nextOverlayOpen;
          rec.topPeekOpen = nextTopPeekOpen;
          this._layoutActiveTab(rec);
        }
        return { ok: true, overlayOpen: rec.overlayOpen, topPeekOpen: rec.topPeekOpen };
      }
      case 'close-tab':
        return { ok: await this.closeTab(winId, String(payload.tabId || rec.activeTabId)), ...this._buildStatePayload(rec) };
      case 'close-tabs':
        return { ok: await this.closeTabs(winId, payload.tabIds || []), ...this._buildStatePayload(rec) };
      case 'activate-tab':
        return { ok: await this.activateTab(winId, String(payload.tabId || '')), ...this._buildStatePayload(rec) };
      case 'navigate':
        return this.navigateTab(winId, payload.input || '', payload.tabId || '');
      case 'back':
        if (wc && (wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack())) wc.goBack();
        return { ok: true };
      case 'forward':
        if (wc && (wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward())) wc.goForward();
        return { ok: true };
      case 'get-nav-history': {
        const dir = payload.direction === 'forward' ? 'forward' : 'back';
        if (!wc || wc.isDestroyed()) {
          return { ok: false, direction: dir, activeIndex: -1, canGoBack: false, canGoForward: false, entries: [] };
        }
        const nh = wc.navigationHistory;
        const canGoBack = Boolean(nh ? nh.canGoBack() : wc.canGoBack());
        const canGoForward = Boolean(nh ? nh.canGoForward() : wc.canGoForward());
        const maxItems = Math.max(1, Math.min(30, Number(payload.limit) || 15));
        const entries = [];
        let activeIndex = -1;
        try {
          if (nh && typeof nh.getAllEntries === 'function') {
            const all = nh.getAllEntries() || [];
            activeIndex = typeof nh.getActiveIndex === 'function' ? nh.getActiveIndex() : all.length - 1;
            if (activeIndex >= 0 && activeIndex < all.length) {
              if (dir === 'forward') {
                for (let i = activeIndex + 1; i < all.length && entries.length < maxItems; i += 1) {
                  const e = all[i];
                  if (!e) continue;
                  entries.push({ index: i, title: String(e.title || e.url || ''), url: String(e.url || '') });
                }
              } else {
                for (let i = activeIndex - 1; i >= 0 && entries.length < maxItems; i -= 1) {
                  const e = all[i];
                  if (!e) continue;
                  entries.push({ index: i, title: String(e.title || e.url || ''), url: String(e.url || '') });
                }
              }
            }
          }
        } catch (_err) {}
        return { ok: true, direction: dir, activeIndex, canGoBack, canGoForward, entries };
      }
      case 'go-to-index': {
        const idx = Number(payload.index ?? payload.value);
        if (wc && !wc.isDestroyed() && Number.isInteger(idx) && idx >= 0) {
          const nh = wc.navigationHistory;
          if (nh && typeof nh.goToIndex === 'function') {
            const all = typeof nh.getAllEntries === 'function' ? nh.getAllEntries() : null;
            if (!Array.isArray(all) || idx < all.length) {
              nh.goToIndex(idx);
              return { ok: true };
            }
          } else if (typeof wc.goToIndex === 'function') {
            wc.goToIndex(idx);
            return { ok: true };
          }
        }
        return { ok: false };
      }
      case 'reload':
        if (wc) wc.reload();
        return { ok: true };
      case 'hard-reload':
      case 'hard-reload-page':
        if (wc && !wc.isDestroyed()) wc.reloadIgnoringCache();
        return { ok: true };
      case 'empty-cache-hard-reload':
      case 'empty-cache-hard-reload-page':
        if (wc && !wc.isDestroyed()) {
          if (wc.session && typeof wc.session.clearCache === 'function') {
            await wc.session.clearCache().catch(() => {});
          }
          if (!wc.isDestroyed()) wc.reloadIgnoringCache();
        }
        return { ok: true };
      case 'stop':
        if (wc && !wc.isDestroyed()) wc.stop();
        return { ok: true };
      case 'switch-space':
        return this.switchSpace(winId, payload.spaceId || '');
      case 'toggle-sidebar':
        this._setSidebarState(
          rec,
          typeof payload.collapsed === 'boolean' ? payload.collapsed : !rec.sidebarCollapsed
        );
        return this._buildStatePayload(rec);
      case 'set-sidebar-width':
        rec.sidebarWidth = clampSidebarWidth(payload.width);
        this._layoutActiveTab(rec);
        this._pushState(rec);
        return this._buildStatePayload(rec);
      case 'set-chrome-height':
        this._layoutActiveTab(rec);
        return { ok: true };
      case 'find-in-page':
        if (wc && payload.text) {
          wc.findInPage(String(payload.text), {
            forward: payload.forward !== false,
            findNext: Boolean(payload.findNext),
          });
        }
        return { ok: true };
      case 'stop-find':
        if (wc) wc.stopFindInPage('clearSelection');
        return { ok: true };
      case 'zoom':
        return { ok: this.zoomActiveTab(winId, payload.zoomAction || 'zoom-reset') };
      case 'devtools-mode':
        if (payload.mode === 'closed') {
          await this.closeDevTools(winId);
          return { ok: true };
        }
        return { ok: await this.toggleDevTools(winId, payload.mode || '') };
      case 'devtools-resize':
        rec.dtSize = Math.max(160, Math.min(900, Number(payload.size) || 240));
        this._layoutActiveTab(rec);
        this._pushState(rec);
        return { ok: true, ...this._buildStatePayload(rec) };
      case 'print-page':
        if (wc) wc.print({ silent: false, printBackground: true }, () => {});
        return { ok: true };
      case 'send-to-main':
        return this.sendActiveTabToMain(winId);
      case 'open-external':
        return this.openExternalUrl(winId, payload.url || '');
      case 'reorder-favorites':
        if (typeof this.onReorderFavorites === 'function') {
          await this.onReorderFavorites(rec, payload);
        }
        this._pushState(rec);
        return { ok: true, ...this._buildStatePayload(rec) };
      case 'reorder-tabs':
        reorderListByIdsOrIndices(rec.tabs, {
          fromId: payload.fromId || '',
          toId: payload.toId || '',
          fromIndex: Number.isInteger(payload.fromIndex) ? payload.fromIndex : -1,
          toIndex: Number.isInteger(payload.toIndex) ? payload.toIndex : -1,
          pos: payload.pos || 'before',
        });
        this._pushState(rec);
        return { ok: true, ...this._buildStatePayload(rec) };
      case 'reorder-space-item':
        if (typeof this.onReorderSpaceItem === 'function') {
          await this.onReorderSpaceItem(rec, payload);
        }
        this._pushState(rec);
        return { ok: true, ...this._buildStatePayload(rec) };
      case 'toggle-mute': {
        const targetTab = rec.tabs.find((t) => t.id === (payload.tabId || rec.activeTabId));
        const targetWc =
          targetTab?.view && !targetTab.view.webContents.isDestroyed()
            ? targetTab.view.webContents
            : null;
        if (!targetTab || !targetWc) return { ok: false, error: 'Tab unavailable' };
        const curMuted =
          typeof targetWc.isAudioMuted === 'function'
            ? Boolean(targetWc.isAudioMuted())
            : Boolean(targetTab.muted);
        const nextMuted = typeof payload.muted === 'boolean' ? payload.muted : !curMuted;
        if (typeof targetWc.setAudioMuted === 'function') {
          targetWc.setAudioMuted(nextMuted);
        }
        targetTab.muted = nextMuted;
        this._pushState(rec);
        return { ok: true, tabId: targetTab.id, muted: nextMuted, isMuted: nextMuted };
      }
      case 'start-zap': {
        const targetTab = payload.tabId
          ? rec.tabs.find((t) => t.id === String(payload.tabId))
          : rec.tabs.find((t) => t.id === rec.activeTabId);
        const targetWc =
          targetTab?.view && !targetTab.view.webContents.isDestroyed()
            ? targetTab.view.webContents
            : wc;
        if (!targetWc) return { ok: false, error: 'Active tab unavailable' };
        targetWc.send?.('arc:guest-start-zap');
        return { ok: true };
      }
      case 'set-find-bar-open': {
        const nextOpen = Boolean(payload.open ?? payload.findBarOpen);
        if (Boolean(rec.findBarOpen) !== nextOpen) {
          rec.findBarOpen = nextOpen;
          this._layoutActiveTab(rec);
          this._pushState(rec);
        }
        return { ok: true, findBarOpen: Boolean(rec.findBarOpen) };
      }
      case 'reopen-closed-tab':
        return this.reopenClosedTab(winId);
      default:
        return { ok: false, error: 'Unknown workspace action' };
    }
  }

  async reopenClosedTab(winId) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return { ok: false, error: 'Window closed' };
    if (!Array.isArray(rec.closedTabs) || rec.closedTabs.length === 0) {
      return { ok: false, error: 'No closed tabs to reopen' };
    }
    const lastClosed = rec.closedTabs.pop();
    const tabId = await this.createTab(winId, lastClosed.url, lastClosed.title);
    return {
      ok: Boolean(tabId),
      tabId,
      url: lastClosed.url,
      ...this._buildStatePayload(rec),
    };
  }

  _cleanupWindow(winId) {
    const rec = this.windows.get(winId);
    if (!rec || rec.destroyed) return;
    rec.destroyed = true;
    this.windows.delete(winId);
    if (rec.chromeWcId != null) {
      this._chromeWcToWindowId.delete(rec.chromeWcId);
    }
    if (rec.dtDetachWin && !rec.dtDetachWin.isDestroyed()) {
      try { rec.dtDetachWin.destroy(); } catch (_err) {}
    }
    try {
      if (rec.dtView && !rec.dtView.webContents.isDestroyed()) {
        rec.dtView.webContents.close({ waitForBeforeUnload: false });
      }
    } catch (_err) {}
    rec.dtView = null;
    for (const tab of rec.tabs) {
      if (tab.wcId != null) {
        this._wcToWindowId.delete(tab.wcId);
      }
      try {
        if (tab.view && !tab.view.webContents.isDestroyed()) {
          this._wcToWindowId.delete(tab.view.webContents.id);
          tab.view.webContents.close({ waitForBeforeUnload: false });
        }
      } catch (_err) {}
    }
    rec.tabs = [];
  }

  shutdownAll() {
    for (const [winId, rec] of Array.from(this.windows.entries())) {
      if (rec.win && !rec.win.isDestroyed()) {
        try { rec.win.destroy(); } catch (_err) {}
      }
      this._cleanupWindow(winId);
    }
  }
}

module.exports = {
  WorkspaceWindowManager,
  reorderListByIdsOrIndices,
  reorderSpaceItemInSpace,
};
