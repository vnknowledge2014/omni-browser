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

const HEVC_BRIDGE_PORT_NAME = 'omni-hevc-transcode';
const HEVC_BRIDGE_WS_URL = 'ws://127.0.0.1:19845/transcode';
const MAX_BRIDGE_QUEUE_BYTES = 4 * 1024 * 1024;
const B64_CHUNK_SIZE = 32768;

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += B64_CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + B64_CHUNK_SIZE));
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function isAllowedSenderUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (_) {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  return isPrivateLanHost(parsed.hostname);
}

function safePost(port, msg) {
  try {
    port.postMessage(msg);
  } catch (_) {}
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onConnect) {
  chrome.runtime.onConnect.addListener((port) => {
    if (!port || port.name !== HEVC_BRIDGE_PORT_NAME) return;
    const senderUrl =
      (port.sender && (port.sender.url || (port.sender.tab && port.sender.tab.url))) || '';
    if (!isAllowedSenderUrl(senderUrl)) {
      try {
        port.disconnect();
      } catch (_) {}
      return;
    }

    let ws = null;
    let closed = false;
    let queuedBytes = 0;
    const queue = [];

    function cleanup(closeCode) {
      if (closed) return;
      closed = true;
      queue.length = 0;
      queuedBytes = 0;
      if (ws) {
        try {
          if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) {
            ws.close(closeCode || 1000, 'bridge closed');
          }
        } catch (_) {}
        ws = null;
      }
    }

    try {
      ws = new WebSocket(HEVC_BRIDGE_WS_URL);
      ws.binaryType = 'arraybuffer';
    } catch (_) {
      safePost(port, { type: 'error' });
      try {
        port.disconnect();
      } catch (_) {}
      return;
    }

    ws.onopen = () => {
      if (closed) return;
      while (queue.length > 0 && ws && ws.readyState === WebSocket.OPEN) {
        const next = queue.shift();
        queuedBytes = Math.max(0, queuedBytes - next.byteLength);
        try {
          ws.send(next);
        } catch (_) {
          break;
        }
      }
      safePost(port, { type: 'open' });
    };

    ws.onmessage = (ev) => {
      if (closed) return;
      if (typeof ev.data === 'string') {
        safePost(port, { type: 'text', data: ev.data });
      } else if (ev.data instanceof ArrayBuffer) {
        try {
          safePost(port, { type: 'bin', b64: bytesToBase64(new Uint8Array(ev.data)) });
        } catch (_) {}
      }
    };

    ws.onerror = () => {
      if (closed) return;
      safePost(port, { type: 'error' });
    };

    ws.onclose = (ev) => {
      const code = (ev && ev.code) || 1000;
      if (!closed) {
        safePost(port, { type: 'close', code });
      }
      cleanup(code);
      try {
        port.disconnect();
      } catch (_) {}
    };

    port.onMessage.addListener((msg) => {
      if (closed || !msg || typeof msg !== 'object') return;
      if (msg.type === 'close') {
        cleanup(1000);
        try {
          port.disconnect();
        } catch (_) {}
        return;
      }
      if (msg.type === 'chunk' && typeof msg.b64 === 'string' && ws) {
        let bytes;
        try {
          bytes = base64ToBytes(msg.b64);
        } catch (_) {
          return;
        }
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(bytes);
          } catch (_) {}
        } else if (
          ws.readyState === WebSocket.CONNECTING &&
          queuedBytes + bytes.byteLength <= MAX_BRIDGE_QUEUE_BYTES
        ) {
          queue.push(bytes);
          queuedBytes += bytes.byteLength;
        }
      }
    });

    port.onDisconnect.addListener(() => {
      cleanup(1000);
    });
  });
}
