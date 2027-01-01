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

  const BRIDGE_SYM = Symbol.for('__omni_lan_camera_bridge_v1');
  if (window[BRIDGE_SYM]) return;
  try {
    Object.defineProperty(window, BRIDGE_SYM, {
      value: true,
      configurable: false,
      enumerable: false,
      writable: false,
    });
  } catch (_) {}

  const PORT_NAME = 'omni-hevc-transcode';
  const BRIDGE_ATTR = 'data-omni-hevc-bridge';
  const B64_CHUNK_SIZE = 32768;
  const sessions = new Map();

  function markReady() {
    try {
      if (document.documentElement) {
        document.documentElement.setAttribute(BRIDGE_ATTR, '1');
      }
    } catch (_) {}
  }

  function bytesToBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += B64_CHUNK_SIZE) {
      const slice = bytes.subarray(i, Math.min(bytes.length, i + B64_CHUNK_SIZE));
      binary += String.fromCharCode.apply(null, slice);
    }
    return btoa(binary);
  }

  function base64ToArrayBuffer(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }

  function closeSession(sid) {
    const port = sessions.get(sid);
    if (!port) return;
    sessions.delete(sid);
    try {
      port.postMessage({ type: 'close' });
    } catch (_) {}
    try {
      port.disconnect();
    } catch (_) {}
  }

  function openSession(sid) {
    closeSession(sid);
    if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.connect !== 'function') {
      window.postMessage({ __omniHevcBridge: 'res', sid, type: 'error' }, '*');
      return;
    }

    let port;
    try {
      port = chrome.runtime.connect({ name: PORT_NAME });
    } catch (_) {
      window.postMessage({ __omniHevcBridge: 'res', sid, type: 'error' }, '*');
      return;
    }

    sessions.set(sid, port);

    port.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'bin' && typeof msg.b64 === 'string') {
        try {
          const buf = base64ToArrayBuffer(msg.b64);
          window.postMessage({ __omniHevcBridge: 'res', sid, type: 'bin', buf }, '*', [buf]);
        } catch (_) {}
        return;
      }
      if (msg.type === 'text') {
        window.postMessage({ __omniHevcBridge: 'res', sid, type: 'text', data: msg.data }, '*');
        return;
      }
      if (msg.type === 'open') {
        window.postMessage({ __omniHevcBridge: 'res', sid, type: 'open' }, '*');
        return;
      }
      if (msg.type === 'error' || msg.type === 'close') {
        sessions.delete(sid);
        window.postMessage(
          { __omniHevcBridge: 'res', sid, type: msg.type, code: msg.code },
          '*'
        );
      }
    });

    port.onDisconnect.addListener(() => {
      if (sessions.get(sid) === port) {
        sessions.delete(sid);
        window.postMessage({ __omniHevcBridge: 'res', sid, type: 'close', code: 1006 }, '*');
      }
    });
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.__omniHevcBridge !== 'req') return;
    const { cmd, sid, buf } = ev.data;
    if (typeof sid !== 'string' || !sid) return;

    if (cmd === 'open') {
      openSession(sid);
      return;
    }
    if (cmd === 'close') {
      closeSession(sid);
      return;
    }
    if (cmd === 'chunk' && buf) {
      const port = sessions.get(sid);
      if (!port) return;
      try {
        const bytes =
          buf instanceof Uint8Array
            ? buf
            : buf instanceof ArrayBuffer
              ? new Uint8Array(buf)
              : ArrayBuffer.isView(buf)
                ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
                : null;
        if (!bytes || bytes.byteLength === 0) return;
        port.postMessage({ type: 'chunk', b64: bytesToBase64(bytes) });
      } catch (_) {}
    }
  });

  window.addEventListener(
    'pagehide',
    () => {
      for (const sid of Array.from(sessions.keys())) {
        closeSession(sid);
      }
    },
    { once: true }
  );

  markReady();
  document.addEventListener('DOMContentLoaded', markReady, { once: true });
})();
