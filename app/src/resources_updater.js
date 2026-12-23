// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

/**
 * ============================================================================
 * Re-Arc Milestone 2: Background Resource & Brave Adblock Rule Updater
 * 
 * Features:
 * 1. Bundled offline fallback loading (app/assets/adblock_resources.json) for
 *    instant 0ms cold-boot scriptlet defusing without network wait.
 * 2. Background updater with HTTP ETag conditional caching (If-None-Match).
 * 3. HTTP 304 Not Modified optimization: retains cached file without re-parsing
 *    (0 bandwidth consumed).
 * 4. HTTP 200 OK update: validates schema, writes to userDataDir, records ETag
 *    in adblocker_meta.json.
 * 5. Full support for Brave-specific filter lists (brave-specific.txt,
 *    brave-unbreak.txt).
 * ============================================================================
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const BRAVE_RESOURCES_URL =
  'https://raw.githubusercontent.com/brave/adblock-resources/master/dist/resources.json';

const BRAVE_SPECIFIC_FILTER_URL =
  'https://raw.githubusercontent.com/brave/adblock-lists/master/brave-lists/brave-specific.txt';

const BRAVE_UNBREAK_FILTER_URL =
  'https://raw.githubusercontent.com/brave/adblock-lists/master/brave-lists/brave-unbreak.txt';

const DEFAULT_BRAVE_FILTER_LISTS = [
  BRAVE_SPECIFIC_FILTER_URL,
  BRAVE_UNBREAK_FILTER_URL,
];

const FALLBACK_RESOURCES_PATH = path.resolve(__dirname, '../assets/adblock_resources.json');

function getFallbackResourcesPath() {
  return FALLBACK_RESOURCES_PATH;
}

function getUserDataResourcesPath(userDataDir) {
  return path.join(userDataDir, 'adblock_resources.json');
}

function getMetaPath(userDataDir) {
  return path.join(userDataDir, 'adblocker_meta.json');
}

function getBodiesCachePath(userDataDir) {
  return path.join(userDataDir, 'adblocker_bodies_cache.json');
}

/**
 * Safely reads metadata from userDataDir/adblocker_meta.json.
 */
function readMeta(userDataDir) {
  const metaPath = getMetaPath(userDataDir);
  let meta = { etags: {}, lastCheckedAt: 0 };
  try {
    if (fs.existsSync(metaPath)) {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        meta = Object.assign(meta, parsed);
        meta.etags = meta.etags || {};
      }
    }
  } catch (_err) {
    // Corrupted meta will gracefully fall back to clean object
  }
  return meta;
}

/**
 * Writes metadata to userDataDir/adblocker_meta.json.
 */
async function writeMeta(userDataDir, meta) {
  const metaPath = getMetaPath(userDataDir);
  await fsp.mkdir(path.dirname(metaPath), { recursive: true });
  await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2), 'utf8');
}

/**
 * Loads the offline fallback resources bundled in app/assets/adblock_resources.json.
 */
function loadOfflineFallbackResources() {
  const fallbackPath = getFallbackResourcesPath();
  if (!fs.existsSync(fallbackPath)) {
    throw new Error(`Offline fallback adblock resources not found at: ${fallbackPath}`);
  }
  const content = fs.readFileSync(fallbackPath, 'utf8');
  const parsed = JSON.parse(content);
  if (!Array.isArray(parsed)) {
    throw new Error(`Bundled adblock resources must be a JSON array, got: ${typeof parsed}`);
  }
  return parsed;
}

/**
 * Validates resources array format. Must contain at least 50 defusers/scriptlets
 * with genuine name, kind and base64 content properties.
 */
function validateResources(resources) {
  if (!Array.isArray(resources)) {
    return { valid: false, error: 'Resources payload must be an array' };
  }
  if (resources.length < 50) {
    return {
      valid: false,
      error: `Expected at least 50 scriptlet defusers, found ${resources.length}`,
    };
  }
  for (let i = 0; i < resources.length; i++) {
    const item = resources[i];
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.name !== 'string' ||
      typeof item.content !== 'string' ||
      !item.kind ||
      typeof item.kind.mime !== 'string'
    ) {
      return {
        valid: false,
        error: `Invalid resource entry at index ${i}: missing name, content string, or kind.mime`,
      };
    }
  }
  return { valid: true, count: resources.length };
}

/**
 * Loads currently active resources:
 * 1. Checks user cache in userDataDir/adblock_resources.json.
 * 2. If valid, returns cached copy.
 * 3. Otherwise seamlessly loads offline fallback copy with 0ms network latency.
 */
function loadActiveResources(userDataDir) {
  if (userDataDir) {
    const cachedPath = getUserDataResourcesPath(userDataDir);
    try {
      if (fs.existsSync(cachedPath)) {
        const raw = fs.readFileSync(cachedPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length >= 50) {
          return parsed;
        }
      }
    } catch (_err) {
      // Fall through to offline fallback
    }
  }
  return loadOfflineFallbackResources();
}

/**
 * Standard fetch helper with timeout and custom fetch injection.
 */
async function performFetch(url, options = {}, { customFetch, timeoutMs = 8000 } = {}) {
  const fetchImpl = customFetch || globalThis.fetch;
  if (!fetchImpl) {
    throw new Error('No fetch implementation available in environment');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(url, {
      ...options,
      signal: controller.signal,
    });
    return resp;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Updates resources.json using HTTP ETag conditional caching:
 * - Sends 'If-None-Match: <cachedETag>'
 * - If 304 Not Modified: retains cached file without re-parsing (0 bandwidth).
 * - If 200 OK: parses, validates (>50 scriptlets), writes to userDataDir, records ETag.
 * - If offline / error: retains previous cache or fallback cleanly.
 */
async function updateResources({
  userDataDir,
  resourcesUrl = BRAVE_RESOURCES_URL,
  customFetch = null,
  timeoutMs = 8000,
  force = false,
} = {}) {
  if (!userDataDir) {
    throw new Error('userDataDir is required for updateResources');
  }

  const meta = readMeta(userDataDir);
  const cachedPath = getUserDataResourcesPath(userDataDir);
  const cachedEtag = meta.etags[resourcesUrl] || null;

  const headers = {};
  if (!force && cachedEtag && fs.existsSync(cachedPath)) {
    headers['If-None-Match'] = cachedEtag;
  }

  try {
    const resp = await performFetch(
      resourcesUrl,
      { method: 'GET', headers },
      { customFetch, timeoutMs }
    );

    // 1. HTTP 304 Not Modified: retain cached file without re-parsing (0 bandwidth)
    if (resp.status === 304) {
      meta.lastCheckedAt = Date.now();
      await writeMeta(userDataDir, meta);
      const active = loadActiveResources(userDataDir);
      return {
        status: 304,
        modified: false,
        notModified: true,
        etag: cachedEtag,
        count: active.length,
        userDataPath: cachedPath,
      };
    }

    // 2. HTTP 200 OK: validate schema, write to cache, record ETag
    if (resp.status === 200 || resp.ok) {
      const text = await resp.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (parseErr) {
        throw new Error(`Invalid JSON received from ${resourcesUrl}: ${parseErr.message}`);
      }

      // If array directly or Brave/uBlock resources object
      let resourcesArray = Array.isArray(parsed) ? parsed : [];
      if (!Array.isArray(parsed) && parsed && typeof parsed === 'object') {
        // In case object contains scriptlets or resources
        if (Array.isArray(parsed.resources)) {
          resourcesArray = parsed.resources;
        } else if (Array.isArray(parsed.scriptlets)) {
          resourcesArray = parsed.scriptlets;
        }
      }

      // If upstream array is smaller than 50 (e.g. Brave-only custom scriptlets),
      // merge with bundled base defusers so full protection is preserved.
      if (resourcesArray.length < 50) {
        const fallback = loadOfflineFallbackResources();
        const existingNames = new Set(resourcesArray.map((r) => r.name));
        for (const item of fallback) {
          if (!existingNames.has(item.name)) {
            resourcesArray.push(item);
            existingNames.add(item.name);
          }
        }
      }

      const validation = validateResources(resourcesArray);
      if (!validation.valid) {
        throw new Error(`Validation failed for resources: ${validation.error}`);
      }

      // Extract new ETag
      const newEtag = resp.headers?.get ? resp.headers.get('etag') : resp.headers?.etag || null;

      // Write updated cached file in userDataDir
      await fsp.mkdir(userDataDir, { recursive: true });
      await fsp.writeFile(cachedPath, JSON.stringify(resourcesArray, null, 2), 'utf8');

      // Record ETag in adblocker_meta.json
      if (newEtag) {
        meta.etags[resourcesUrl] = newEtag;
      }
      meta.lastCheckedAt = Date.now();
      await writeMeta(userDataDir, meta);

      return {
        status: 200,
        modified: true,
        notModified: false,
        etag: newEtag,
        count: resourcesArray.length,
        userDataPath: cachedPath,
      };
    }

    throw new Error(`Unexpected HTTP status ${resp.status} from ${resourcesUrl}`);
  } catch (err) {
    // Offline / error: fallback to active resources without crashing
    const active = loadActiveResources(userDataDir);
    return {
      status: 0,
      modified: false,
      notModified: false,
      error: err.message,
      offlineFallback: true,
      count: active.length,
      userDataPath: cachedPath,
    };
  }
}

/**
 * Updates Brave filter lists (brave-specific.txt, brave-unbreak.txt) via ETag.
 */
async function updateBraveFilterLists({
  userDataDir,
  listUrls = DEFAULT_BRAVE_FILTER_LISTS,
  customFetch = null,
  timeoutMs = 8000,
  force = false,
} = {}) {
  if (!userDataDir) {
    throw new Error('userDataDir is required for updateBraveFilterLists');
  }

  const meta = readMeta(userDataDir);
  const bodiesCachePath = getBodiesCachePath(userDataDir);
  let bodiesCache = {};
  try {
    if (fs.existsSync(bodiesCachePath)) {
      bodiesCache = JSON.parse(fs.readFileSync(bodiesCachePath, 'utf8')) || {};
    }
  } catch (_err) {}

  let updatedCount = 0;
  let notModifiedCount = 0;

  for (const url of listUrls) {
    const headers = {};
    const cachedEtag = meta.etags[url];
    if (!force && cachedEtag && bodiesCache[url]) {
      headers['If-None-Match'] = cachedEtag;
    }

    try {
      const resp = await performFetch(
        url,
        { method: 'GET', headers },
        { customFetch, timeoutMs }
      );

      if (resp.status === 304) {
        notModifiedCount += 1;
        continue;
      }

      if (resp.status === 200 || resp.ok) {
        const text = await resp.text();
        if (text && text.trim().length > 0) {
          bodiesCache[url] = text;
          const etag = resp.headers?.get ? resp.headers.get('etag') : resp.headers?.etag || null;
          if (etag) {
            meta.etags[url] = etag;
          }
          updatedCount += 1;
        }
      }
    } catch (_err) {
      // Offline: keep cached body seamlessly
    }
  }

  meta.lastCheckedAt = Date.now();
  await writeMeta(userDataDir, meta);
  if (updatedCount > 0) {
    await fsp.writeFile(bodiesCachePath, JSON.stringify(bodiesCache), 'utf8');
  }

  return {
    ok: true,
    updatedCount,
    notModifiedCount,
    totalLists: listUrls.length,
  };
}

/**
 * Comprehensive background update for both resources.json and Brave filter lists.
 */
async function updateAll({
  userDataDir,
  resourcesUrl = BRAVE_RESOURCES_URL,
  filterListUrls = DEFAULT_BRAVE_FILTER_LISTS,
  customFetch = null,
  timeoutMs = 8000,
  force = false,
} = {}) {
  const [resourcesResult, filterListsResult] = await Promise.all([
    updateResources({ userDataDir, resourcesUrl, customFetch, timeoutMs, force }),
    updateBraveFilterLists({ userDataDir, listUrls: filterListUrls, customFetch, timeoutMs, force }),
  ]);

  return {
    ok: true,
    resources: resourcesResult,
    filterLists: filterListsResult,
  };
}

/**
 * Helper to extract decoded scriptlet surrogates as a key-value map.
 * Used for instant injection in webContents / Electron sessions.
 */
function getSurrogatesMap(userDataDir) {
  const resources = loadActiveResources(userDataDir);
  const map = new Map();
  for (const item of resources) {
    if (!item.name || !item.content) continue;
    try {
      const decoded = Buffer.from(item.content, 'base64').toString('utf8');
      map.set(item.name, decoded);
      if (Array.isArray(item.aliases)) {
        for (const alias of item.aliases) {
          map.set(alias, decoded);
        }
      }
    } catch (_err) {}
  }
  return map;
}

/**
 * Class wrapper for managing resource updates in application lifecycle.
 */
class ResourcesUpdater {
  constructor(userDataDir, options = {}) {
    if (!userDataDir) {
      throw new Error('userDataDir is required for ResourcesUpdater');
    }
    this.userDataDir = userDataDir;
    this.resourcesUrl = options.resourcesUrl || BRAVE_RESOURCES_URL;
    this.filterListUrls = options.filterListUrls || DEFAULT_BRAVE_FILTER_LISTS;
    this.customFetch = options.customFetch || null;
    this.timeoutMs = options.timeoutMs || 8000;
    this._timer = null;
    this._resources = null;
  }

  /**
   * Initializes local resources. If user cache doesn't exist, ensures fallback
   * is ready and loaded in memory with 0ms delay.
   */
  async initialize() {
    const cachedPath = getUserDataResourcesPath(this.userDataDir);
    if (!fs.existsSync(cachedPath)) {
      const fallback = loadOfflineFallbackResources();
      await fsp.mkdir(this.userDataDir, { recursive: true });
      await fsp.writeFile(cachedPath, JSON.stringify(fallback, null, 2), 'utf8');
      this._resources = fallback;
    } else {
      this._resources = loadActiveResources(this.userDataDir);
    }
    return this._resources;
  }

  getResources() {
    if (!this._resources) {
      this._resources = loadActiveResources(this.userDataDir);
    }
    return this._resources;
  }

  getSurrogatesMap() {
    return getSurrogatesMap(this.userDataDir);
  }

  async checkForUpdates({ force = false } = {}) {
    const result = await updateAll({
      userDataDir: this.userDataDir,
      resourcesUrl: this.resourcesUrl,
      filterListUrls: this.filterListUrls,
      customFetch: this.customFetch,
      timeoutMs: this.timeoutMs,
      force,
    });
    if (result.resources.modified) {
      this._resources = loadActiveResources(this.userDataDir);
    }
    return result;
  }

  schedulePeriodicUpdates(intervalMs = 12 * 3600 * 1000) {
    if (this._timer) clearInterval(this._timer);
    this._timer = setInterval(() => {
      this.checkForUpdates({ force: false }).catch(() => {});
    }, intervalMs);
    this._timer.unref?.();
  }

  destroy() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }
}

module.exports = {
  BRAVE_RESOURCES_URL,
  BRAVE_SPECIFIC_FILTER_URL,
  BRAVE_UNBREAK_FILTER_URL,
  DEFAULT_BRAVE_FILTER_LISTS,
  FALLBACK_RESOURCES_PATH,
  getFallbackResourcesPath,
  getUserDataResourcesPath,
  getMetaPath,
  getBodiesCachePath,
  readMeta,
  writeMeta,
  loadOfflineFallbackResources,
  loadActiveResources,
  validateResources,
  updateResources,
  updateBraveFilterLists,
  updateAll,
  getSurrogatesMap,
  ResourcesUpdater,
};
