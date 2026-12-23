// Copyright (c) 2026 Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

/**
 * ============================================================================
 * MediaSniffer — Zero-Allocation Network Media Link Sniffer (Phase 25)
 * ============================================================================
 * Inspects response headers on onHeadersReceived to detect video, audio,
 * HLS (.m3u8), and large media octet-streams (>= 5 MiB).
 *
 * Security Invariant:
 * Strictly suppressed in Tor and Private sessions (returns null, stores zero records).
 * Memory Invariant:
 * Per-webContents FIFO queue capped at max 20 entries to prevent memory leaks.
 */

const MAX_QUEUE_PER_TAB = 20;
const MIN_OCTET_STREAM_SIZE = 5 * 1024 * 1024; // 5 MiB = 5242880 bytes

const MEDIA_EXTENSIONS = new Set([
  '.mp4', '.mkv', '.webm', '.avi', '.mov', '.flv', '.ts', '.m4v',
  '.wmv', '.3gp', '.m3u8', '.mpd', '.mp3', '.aac', '.flac', '.wav',
  '.ogg', '.opus', '.m4a'
]);

function getHeader(headers, name) {
  if (!headers || typeof headers !== 'object') return null;
  const target = name.toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === target) {
      const val = headers[k];
      if (Array.isArray(val)) {
        return val.length > 0 ? String(val[0]) : null;
      }
      return val != null ? String(val) : null;
    }
  }
  return null;
}

function parseSize(headers) {
  const cr = getHeader(headers, 'content-range');
  if (cr) {
    const match = cr.match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/i);
    if (match) {
      if (match[3] !== '*') {
        const total = parseInt(match[3], 10);
        if (!Number.isNaN(total) && total >= 0) return total;
      }
    }
  }
  const cl = getHeader(headers, 'content-length');
  if (cl) {
    const parsed = parseInt(cl, 10);
    if (!Number.isNaN(parsed) && parsed >= 0) return parsed;
  }
  if (cr) {
    const match = cr.match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/i);
    if (match) {
      const start = parseInt(match[1], 10);
      const end = parseInt(match[2], 10);
      if (!Number.isNaN(start) && !Number.isNaN(end) && end >= start) {
        return end - start + 1;
      }
    }
  }
  return 0;
}

function getUrlExtension(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const pathname = u.pathname || '';
    const lastSlash = pathname.lastIndexOf('/');
    const filename = lastSlash >= 0 ? pathname.slice(lastSlash + 1) : pathname;
    const dot = filename.lastIndexOf('.');
    return dot >= 0 ? filename.slice(dot).toLowerCase() : '';
  } catch (_e) {
    const clean = String(rawUrl || '').split(/[?#]/)[0];
    const dot = clean.lastIndexOf('.');
    return dot >= 0 ? clean.slice(dot).toLowerCase() : '';
  }
}

function extractFilename(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const pathname = u.pathname || '';
    const lastSlash = pathname.lastIndexOf('/');
    const name = lastSlash >= 0 ? pathname.slice(lastSlash + 1) : pathname;
    return decodeURIComponent(name) || 'media';
  } catch (_e) {
    return 'media';
  }
}

class MediaSniffer {
  constructor() {
    this.tabQueues = new Map();
  }

  /**
   * Sniff media item from response details.
   * @param {number|string} tabId WebContents or Tab ID
   * @param {object} details Electron onHeadersReceived details { url, responseHeaders, statusCode }
   * @param {object} [sessionContext] { isTor, isEphemeral }
   * @returns {object|null} Captured media item or null
   */
  sniff(tabId, details, sessionContext = {}) {
    if (!details || !details.url) return null;

    // Strict Tor/Private suppression: never capture or store media records
    const isTorOrPrivate =
      sessionContext?.isTor === true ||
      sessionContext?.isEphemeral === true ||
      Boolean(sessionContext?.mode === 'tor' || sessionContext?.mode === 'private');

    if (isTorOrPrivate) {
      return null;
    }

    const headers = details.responseHeaders || {};
    const rawCt = getHeader(headers, 'content-type') || '';
    const mime = rawCt.split(';')[0].trim().toLowerCase();
    const url = details.url;
    const ext = getUrlExtension(url);

    const isManifestExt = ext === '.m3u8' || ext === '.mpd';

    // Fast pre-filter: ignore typical non-media MIME types unless URL is a recognized streaming manifest
    if (
      !isManifestExt &&
      (mime.startsWith('text/') ||
        mime.startsWith('image/') ||
        mime.startsWith('font/') ||
        mime === 'application/json' ||
        mime === 'application/javascript' ||
        mime === 'application/xml' ||
        mime === 'application/pdf')
    ) {
      return null;
    }

    let isMedia = false;
    let size = parseSize(headers);

    if (
      isManifestExt ||
      mime.startsWith('video/') ||
      mime.startsWith('audio/') ||
      mime === 'application/vnd.apple.mpegurl' ||
      mime === 'application/x-mpegurl' ||
      mime === 'application/dash+xml'
    ) {
      isMedia = true;
    } else if (mime === 'application/octet-stream') {
      // Must be >= 5 MiB AND have a recognized media extension
      if (size >= MIN_OCTET_STREAM_SIZE && MEDIA_EXTENSIONS.has(ext)) {
        isMedia = true;
      }
    }

    if (!isMedia) {
      return null;
    }

    // Skip noisy tiny media segments (.m4s, small .ts chunks) to prevent IPC storms on live HLS/DASH/MSE camera feeds
    if (ext === '.m4s' || (ext === '.ts' && size > 0 && size < 2 * 1024 * 1024)) {
      return null;
    }

    const title = extractFilename(url);
    const item = {
      url,
      mime: mime || (ext ? `video/${ext.slice(1)}` : 'video/mp4'),
      size,
      contentLength: size,
      title,
      timestamp: Date.now(),
    };

    // Store in tab queue
    const idKey = String(tabId);
    let queue = this.tabQueues.get(idKey);
    if (!queue) {
      queue = [];
      this.tabQueues.set(idKey, queue);
    }

    // Deduplicate existing URL (or same origin+pathname for repeating live stream chunks):
    // update metadata in place and return null to avoid redundant shell IPC storms.
    let baseKey = url;
    try {
      const parsed = new URL(url);
      baseKey = `${parsed.origin}${parsed.pathname}`;
    } catch (_e) {}

    const existingIndex = queue.findIndex((entry) => {
      if (entry.url === url) return true;
      if (!isManifestExt && mime.startsWith('video/')) {
        try {
          const ep = new URL(entry.url);
          if (`${ep.origin}${ep.pathname}` === baseKey) return true;
        } catch (_e) {}
      }
      return false;
    });
    if (existingIndex >= 0) {
      queue[existingIndex] = item;
      return null;
    }

    if (queue.length >= MAX_QUEUE_PER_TAB) {
      queue.shift(); // FIFO eviction
    }
    queue.push(item);

    return item;
  }

  /**
   * Alias for interface contract compatibility.
   */
  sniffHeaders(details, tabId, isTorOrPrivate) {
    return this.sniff(tabId, details, {
      isTor: Boolean(isTorOrPrivate),
      isEphemeral: Boolean(isTorOrPrivate),
    });
  }

  /**
   * Get queue for a tab (returns copy).
   */
  getQueue(tabId) {
    const queue = this.tabQueues.get(String(tabId));
    return queue ? [...queue] : [];
  }

  /**
   * Alias for interface contract compatibility.
   */
  getTabMedia(tabId) {
    return this.getQueue(tabId);
  }

  /**
   * Clear queue on main-frame navigation.
   */
  clearTab(tabId) {
    this.tabQueues.delete(String(tabId));
  }

  /**
   * Clear all queues.
   */
  clearAll() {
    this.tabQueues.clear();
  }
}

module.exports = MediaSniffer;
