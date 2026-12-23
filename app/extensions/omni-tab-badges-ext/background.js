'use strict';

const STORAGE_KEY_TABS = 'omniUnreadTabs';
const STORAGE_KEY_SETTINGS = 'omniBadgeSettings';
const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  syncTitlePrefix: false,
  badgeStyle: 'red-dot',
  floatingAlerts: true,
  mutedHosts: {},
});
const MAX_FAVICON_BYTES = 512 * 1024;
const FAVICON_TIMEOUT_MS = 5000;

let txQueue = Promise.resolve();
async function serializeStorage(fn) {
  const prev = txQueue;
  let release;
  txQueue = new Promise((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

async function getStoredTabs() {
  try {
    const res = await chrome.storage.session.get(STORAGE_KEY_TABS);
    return res && res[STORAGE_KEY_TABS] && typeof res[STORAGE_KEY_TABS] === 'object'
      ? res[STORAGE_KEY_TABS]
      : {};
  } catch (_e) {
    return {};
  }
}

async function setStoredTabs(map) {
  await chrome.storage.session.set({ [STORAGE_KEY_TABS]: map });
}

async function getSettings() {
  try {
    const res = await chrome.storage.local.get(STORAGE_KEY_SETTINGS);
    const saved = res && res[STORAGE_KEY_SETTINGS] ? res[STORAGE_KEY_SETTINGS] : {};
    return Object.assign({}, DEFAULT_SETTINGS, saved, {
      mutedHosts: Object.assign({}, saved.mutedHosts || {}),
    });
  } catch (_e) {
    return Object.assign({}, DEFAULT_SETTINGS, { mutedHosts: {} });
  }
}

async function syncToolbarBadge(storedTabs) {
  const liveTabs = await chrome.tabs.query({});
  const liveMap = new Map();
  for (const t of liveTabs) {
    if (typeof t?.id === 'number') liveMap.set(t.id, t);
  }

  const pruned = {};
  let totalCount = 0;
  let dotTabs = 0;

  for (const [idStr, rec] of Object.entries(storedTabs || {})) {
    const tid = Number(idStr);
    const liveTab = liveMap.get(tid);
    if (!liveTab || !rec) continue;
    const enriched = Object.assign({}, rec, {
      tabId: tid,
      windowId: liveTab.windowId,
      active: Boolean(liveTab.active),
      pinned: Boolean(liveTab.pinned),
      favIconUrl: rec.faviconUrl || liveTab.favIconUrl || '',
      title: rec.title || liveTab.title || rec.host || 'Tab',
      url: liveTab.url || rec.url || '',
    });
    pruned[idStr] = enriched;
    if (!enriched.muted) {
      const c = Math.max(0, Number(enriched.count) || 0);
      if (c > 0) totalCount += c;
      else if (enriched.dot) dotTabs += 1;
    }
  }

  await setStoredTabs(pruned);

  const badgeText =
    totalCount > 0 ? (totalCount > 99 ? '99+' : String(totalCount)) : dotTabs > 0 ? '•' : '';
  await chrome.action.setBadgeText({ text: badgeText });
  await chrome.action.setBadgeBackgroundColor({ color: '#FF3B30' });
  if (typeof chrome.action.setBadgeTextColor === 'function') {
    await chrome.action.setBadgeTextColor({ color: '#FFFFFF' });
  }
  return { pruned, liveTabs };
}

function parseSvgPxDimension(rawValue) {
  const m = String(rawValue || '').match(/^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/i);
  if (!m) return null;
  const val = Number.parseFloat(m[1]);
  return Number.isFinite(val) && val > 0 ? val : null;
}

function upscaleSmallSvgBytes(buf) {
  try {
    const svgText = new TextDecoder('utf-8', { fatal: false }).decode(buf);
    const openMatch = svgText.match(/<svg\b([^>]*)>/i);
    if (!openMatch) return buf;

    const attrs = openMatch[1];
    const hasViewBox = /(?:^|\s)viewBox\s*=\s*(['"])\s*[^'"]+\1/i.test(attrs);
    const widthMatch = attrs.match(/(^|\s)width\s*=\s*(['"])([^'"]*)\2/i);
    const heightMatch = attrs.match(/(^|\s)height\s*=\s*(['"])([^'"]*)\2/i);
    const w = widthMatch ? parseSvgPxDimension(widthMatch[3]) : null;
    const h = heightMatch ? parseSvgPxDimension(heightMatch[3]) : null;

    const needsUpscale =
      (w !== null && w < 64) ||
      (h !== null && h < 64) ||
      (hasViewBox && (!widthMatch || !heightMatch));
    if (!needsUpscale) return buf;
    if (!hasViewBox && (w === null || h === null)) return buf;

    const selfClosing = attrs.endsWith('/');
    let nextAttrs = selfClosing ? attrs.slice(0, -1) : attrs;
    if (!hasViewBox) {
      nextAttrs = ` viewBox="0 0 ${w} ${h}"${nextAttrs}`;
    }
    if (widthMatch) {
      nextAttrs = nextAttrs.replace(/(^|\s)width\s*=\s*(['"])[^'"]*\2/i, '$1width="128"');
    } else {
      nextAttrs = `${nextAttrs} width="128"`;
    }
    if (heightMatch) {
      nextAttrs = nextAttrs.replace(/(^|\s)height\s*=\s*(['"])[^'"]*\2/i, '$1height="128"');
    } else {
      nextAttrs = `${nextAttrs} height="128"`;
    }

    const updatedTag = `<svg${nextAttrs}${selfClosing ? ' /' : ''}>`;
    const updatedSvg =
      svgText.slice(0, openMatch.index) +
      updatedTag +
      svgText.slice(openMatch.index + openMatch[0].length);
    return new TextEncoder().encode(updatedSvg).buffer;
  } catch (_e) {
    return buf;
  }
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, sub);
  }
  return btoa(binary);
}

async function fetchFaviconAsDataUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch (_e) {
    return '';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return '';
  }

  const controller = new AbortController();
  const alarmName = `fetch-abort-${Date.now()}`;
  const timer =
    typeof setTimeout === 'function'
      ? setTimeout(() => controller.abort(), FAVICON_TIMEOUT_MS)
      : null;

  try {
    const resp = await fetch(parsed.toString(), {
      signal: controller.signal,
      credentials: 'omit',
      cache: 'force-cache',
    });
    if (!resp.ok) return '';
    const buf = await resp.arrayBuffer();
    if (!buf || buf.byteLength === 0 || buf.byteLength > MAX_FAVICON_BYTES) {
      return '';
    }
    let mime = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!mime.startsWith('image/')) {
      const lowerPath = parsed.pathname.toLowerCase();
      if (lowerPath.endsWith('.svg')) mime = 'image/svg+xml';
      else if (lowerPath.endsWith('.png')) mime = 'image/png';
      else if (lowerPath.endsWith('.webp')) mime = 'image/webp';
      else if (lowerPath.endsWith('.gif')) mime = 'image/gif';
      else if (lowerPath.endsWith('.jpg') || lowerPath.endsWith('.jpeg')) mime = 'image/jpeg';
      else mime = 'image/x-icon';
    }
    const finalBuf = mime === 'image/svg+xml' ? upscaleSmallSvgBytes(buf) : buf;
    const b64 = arrayBufferToBase64(finalBuf);
    return `data:${mime};base64,${b64}`;
  } catch (_e) {
    return '';
  } finally {
    if (timer !== null && typeof clearTimeout === 'function') {
      clearTimeout(timer);
    }
    void alarmName;
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  void serializeStorage(async () => {
    const stored = await getStoredTabs();
    const key = String(tabId);
    if (key in stored) {
      delete stored[key];
      await syncToolbarBadge(stored);
    }
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo || (!changeInfo.url && changeInfo.status !== 'loading')) return;
  if (!changeInfo.url) return;
  void serializeStorage(async () => {
    const stored = await getStoredTabs();
    const key = String(tabId);
    const prev = stored[key];
    if (!prev) return;
    let prevOrigin = '';
    let nextOrigin = '';
    try {
      prevOrigin = new URL(prev.url || '').origin;
      nextOrigin = new URL(changeInfo.url).origin;
    } catch (_e) {}
    if (prevOrigin && nextOrigin && prevOrigin !== nextOrigin) {
      delete stored[key];
      await syncToolbarBadge(stored);
    }
  });
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  if (!activeInfo || typeof activeInfo.tabId !== 'number') return;
  try {
    await chrome.tabs.sendMessage(activeInfo.tabId, { type: 'clear-notif-unread' });
  } catch (_e) {}
  try {
    await chrome.tabs.sendMessage(activeInfo.tabId, {
      type: 'dismiss-omni-toast',
      tabId: activeInfo.tabId,
    });
  } catch (_e) {}
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      const msg = message || {};
      if (msg.type === 'fetch-favicon') {
        const dataUrl = await fetchFaviconAsDataUrl(msg.url);
        sendResponse({ ok: Boolean(dataUrl), dataUrl });
        return;
      }

      if (msg.type === 'tab-unread-update') {
        const tabId = sender?.tab?.id;
        if (typeof tabId !== 'number') {
          sendResponse({ ok: false });
          return;
        }
        const toastPayload = await serializeStorage(async () => {
          const stored = await getStoredTabs();
          const prevRec = stored[String(tabId)] || null;
          const nextRec = {
            tabId,
            host: String(msg.host || ''),
            url: String(msg.url || sender.tab.url || ''),
            title: String(msg.title || sender.tab.title || ''),
            count: Math.max(0, Number(msg.count) || 0),
            badgeText: String(msg.badgeText || ''),
            dot: Boolean(msg.dot),
            source: String(msg.source || 'none'),
            brandColor: String(msg.brandColor || '#FF3B30'),
            faviconUrl: String(msg.faviconUrl || sender.tab.favIconUrl || ''),
            lastNotifTitle: String(msg.lastNotifTitle || ''),
            lastNotifBody: String(msg.lastNotifBody || ''),
            muted: Boolean(msg.muted),
            updatedAt: Date.now(),
          };
          stored[String(tabId)] = nextRec;
          await syncToolbarBadge(stored);

          const settings = await getSettings();
          const shouldAlert =
            settings.enabled !== false &&
            settings.floatingAlerts !== false &&
            !nextRec.muted &&
            (Boolean(msg.newNotification) ||
              (Boolean(prevRec) && nextRec.count > (Number(prevRec.count) || 0)));
          if (!shouldAlert) return null;

          const countText = nextRec.badgeText || (nextRec.count > 0 ? String(nextRec.count) : '1');
          return {
            tabId,
            windowId: sender.tab?.windowId,
            host: nextRec.host,
            title: nextRec.lastNotifTitle || nextRec.title || nextRec.host,
            body:
              nextRec.lastNotifBody ||
              (nextRec.count === 1 ? '1 unread message' : `${nextRec.count || 1} unread messages`),
            badgeText: countText,
            count: nextRec.count,
            brandColor: nextRec.brandColor,
            faviconUrl: nextRec.faviconUrl,
          };
        });

        if (toastPayload) {
          try {
            let [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
            if (!activeTab) {
              [activeTab] = await chrome.tabs.query({ active: true });
            }
            if (activeTab && typeof activeTab.id === 'number' && activeTab.id !== tabId) {
              await chrome.tabs.sendMessage(activeTab.id, {
                type: 'show-omni-toast',
                toast: toastPayload,
              });
            }
          } catch (_e) {}
        }

        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'get-popup-state') {
        const state = await serializeStorage(async () => {
          const stored = await getStoredTabs();
          const { pruned } = await syncToolbarBadge(stored);
          const settings = await getSettings();
          const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          let activeHost = '';
          try {
            if (activeTab?.url) {
              activeHost = new URL(activeTab.url).hostname.toLowerCase().replace(/^www\./, '');
            }
          } catch (_e) {}
          const entries = Object.values(pruned).filter(
            (item) => item && !item.muted && (item.count > 0 || item.dot)
          );
          entries.sort((a, b) => (b.count - a.count) || (b.updatedAt - a.updatedAt));
          return { ok: true, entries, settings, activeHost };
        });
        sendResponse(state);
        return;
      }

      if (msg.type === 'focus-tab') {
        const tid = Number(msg.tabId);
        if (!Number.isFinite(tid) || tid < 0) {
          sendResponse({ ok: false });
          return;
        }
        const tab = await chrome.tabs.update(tid, { active: true });
        if (tab && typeof tab.windowId === 'number') {
          await chrome.windows.update(tab.windowId, { focused: true });
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'update-settings') {
        const current = await getSettings();
        const patch = msg.patch || {};
        const nextSettings = Object.assign({}, current, patch);
        if (patch.mutedHosts && typeof patch.mutedHosts === 'object') {
          nextSettings.mutedHosts = Object.assign({}, patch.mutedHosts);
        }
        await chrome.storage.local.set({ [STORAGE_KEY_SETTINGS]: nextSettings });
        await serializeStorage(async () => {
          const stored = await getStoredTabs();
          await syncToolbarBadge(stored);
        });
        sendResponse({ ok: true, settings: nextSettings });
        return;
      }

      if (msg.type === 'clear-all-notifs') {
        const liveTabs = await chrome.tabs.query({});
        for (const t of liveTabs) {
          if (typeof t?.id === 'number') {
            try {
              await chrome.tabs.sendMessage(t.id, { type: 'clear-notif-unread' });
            } catch (_e) {}
          }
        }
        sendResponse({ ok: true });
        return;
      }

      sendResponse({ ok: false });
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message || err) });
    }
  })();
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  void serializeStorage(async () => {
    const stored = await getStoredTabs();
    await syncToolbarBadge(stored);
  });
});

chrome.runtime.onStartup.addListener(() => {
  void serializeStorage(async () => {
    const stored = await getStoredTabs();
    await syncToolbarBadge(stored);
  });
});
