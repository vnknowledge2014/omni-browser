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

function isPrivateLanCameraUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (_) {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (!isPrivateLanHost(parsed.hostname)) return false;

  if (parsed.port === '1984') return true;

  const target = `${parsed.hostname}${parsed.pathname}`.toLowerCase();
  return (
    target.includes('go2rtc') ||
    target.includes('frigate') ||
    target.includes('camera')
  );
}

function protectCameraTab(tabId, url, currentAutoDiscardable) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  if (!isPrivateLanCameraUrl(url)) return;
  if (currentAutoDiscardable === false) return;
  try {
    const result = chrome.tabs.update(tabId, { autoDiscardable: false });
    if (result && typeof result.catch === 'function') {
      result.catch(() => {});
    }
  } catch (_) {}
}

function scanAllOpenTabs() {
  if (typeof chrome === 'undefined' || !chrome.tabs || typeof chrome.tabs.query !== 'function') {
    return;
  }
  try {
    const queryResult = chrome.tabs.query({}, (tabs) => {
      if (chrome.runtime && chrome.runtime.lastError) return;
      if (!Array.isArray(tabs)) return;
      for (let i = 0; i < tabs.length; i += 1) {
        const tab = tabs[i];
        if (!tab) continue;
        protectCameraTab(tab.id, tab.url || tab.pendingUrl, tab.autoDiscardable);
      }
    });
    if (queryResult && typeof queryResult.catch === 'function') {
      queryResult.catch(() => {});
    }
  } catch (_) {}
}

if (typeof chrome !== 'undefined' && chrome.tabs) {
  if (chrome.tabs.onUpdated) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      const candidateUrl =
        (changeInfo && changeInfo.url) ||
        (tab && (tab.url || tab.pendingUrl)) ||
        '';
      if (!candidateUrl) return;
      const shouldCheck =
        Boolean(changeInfo && changeInfo.url) ||
        (changeInfo &&
          (changeInfo.status === 'loading' ||
            changeInfo.status === 'complete' ||
            changeInfo.autoDiscardable === true));
      if (!shouldCheck) return;
      const currentDiscardable =
        changeInfo && typeof changeInfo.autoDiscardable === 'boolean'
          ? changeInfo.autoDiscardable
          : tab && tab.autoDiscardable;
      protectCameraTab(tabId, candidateUrl, currentDiscardable);
    });
  }

  if (chrome.tabs.onCreated) {
    chrome.tabs.onCreated.addListener((tab) => {
      if (!tab) return;
      protectCameraTab(tab.id, tab.pendingUrl || tab.url, tab.autoDiscardable);
    });
  }
}

if (typeof chrome !== 'undefined' && chrome.runtime) {
  if (chrome.runtime.onStartup) {
    chrome.runtime.onStartup.addListener(scanAllOpenTabs);
  }
  if (chrome.runtime.onInstalled) {
    chrome.runtime.onInstalled.addListener(scanAllOpenTabs);
  }
}

scanAllOpenTabs();
