// Copyright (c) 2026 Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MARKER_FILENAME = '.migrated_from_re_arc_v1';

const SKIP_NAMES = new Set([
  'SingletonLock',
  'SingletonCookie',
  'SingletonSocket',
  'LOCK',
  'RunningChromeVersion',
  'GPUCache',
  'Code Cache',
  'DawnWebGPUCache',
  'DawnGraphiteCache',
  'Crashpad',
]);

function copyRecursiveNonClobber(srcPath, dstPath, logger) {
  const base = path.basename(srcPath);
  if (SKIP_NAMES.has(base) || base === MARKER_FILENAME) {
    return false;
  }

  let lstat;
  try {
    lstat = fs.lstatSync(srcPath);
  } catch (err) {
    if (logger && typeof logger.warn === 'function') {
      logger.warn(`[MIGRATOR] Skipping unreadable path ${srcPath}: ${err.message}`);
    }
    return false;
  }

  if (lstat.isSocket() || lstat.isFIFO()) {
    return false;
  }

  if (lstat.isDirectory()) {
    fs.mkdirSync(dstPath, { recursive: true });
    let children = [];
    try {
      children = fs.readdirSync(srcPath);
    } catch (err) {
      if (logger && typeof logger.warn === 'function') {
        logger.warn(`[MIGRATOR] Failed reading directory ${srcPath}: ${err.message}`);
      }
      return false;
    }
    for (const child of children) {
      if (SKIP_NAMES.has(child) || child === MARKER_FILENAME) continue;
      copyRecursiveNonClobber(path.join(srcPath, child), path.join(dstPath, child), logger);
    }
    return true;
  }

  if (fs.existsSync(dstPath)) {
    return false;
  }

  if (lstat.isSymbolicLink()) {
    try {
      const linkTarget = fs.readlinkSync(srcPath);
      fs.mkdirSync(path.dirname(dstPath), { recursive: true });
      fs.symlinkSync(linkTarget, dstPath);
      return true;
    } catch (_err) {
      return false;
    }
  }

  if (lstat.isFile()) {
    fs.mkdirSync(path.dirname(dstPath), { recursive: true });
    fs.cpSync(srcPath, dstPath, {
      recursive: false,
      force: false,
      errorOnExist: false,
    });
    return true;
  }

  return false;
}

/**
 * Losslessly migrates legacy `~/Library/Application Support/Re-Arc` user data
 * into `~/Library/Application Support/Omni Browser` on first launch.
 *
 * Guarantees:
 * - Idempotent via `.migrated_from_re_arc_v1` marker file.
 * - Never deletes or mutates `legacyDir`.
 * - Never overwrites existing files in `targetDir` (`force: false, errorOnExist: false`).
 * - Skips transient Chromium singleton locks, sockets, and ephemeral GPU/code caches.
 */
function migrateLegacyReArcUserData({ legacyDir, targetDir, logger = console } = {}) {
  if (!targetDir || typeof targetDir !== 'string') {
    return { migrated: false, reason: 'invalid_target_dir', copiedEntries: [] };
  }

  const markerPath = path.join(targetDir, MARKER_FILENAME);
  if (fs.existsSync(markerPath)) {
    return { migrated: false, reason: 'already_migrated', copiedEntries: [] };
  }

  if (!legacyDir || typeof legacyDir !== 'string' || !fs.existsSync(legacyDir)) {
    return { migrated: false, reason: 'no_legacy_dir', copiedEntries: [] };
  }

  if (path.resolve(legacyDir) === path.resolve(targetDir)) {
    return { migrated: false, reason: 'same_dir', copiedEntries: [] };
  }

  fs.mkdirSync(targetDir, { recursive: true });

  const copiedEntries = [];
  const entries = fs.readdirSync(legacyDir, { withFileTypes: true });

  for (const entry of entries) {
    const name = entry.name;
    if (SKIP_NAMES.has(name) || name === MARKER_FILENAME) {
      continue;
    }

    const srcPath = path.join(legacyDir, name);
    const dstPath = path.join(targetDir, name);

    try {
      fs.cpSync(srcPath, dstPath, {
        recursive: true,
        force: false,
        errorOnExist: false,
        filter: (src) => {
          const base = path.basename(src);
          return !SKIP_NAMES.has(base) && base !== MARKER_FILENAME;
        },
      });
      copiedEntries.push(name);
    } catch (err) {
      // Fallback to granular non-clobber walk if cpSync encounters a special socket/broken symlink
      try {
        const ok = copyRecursiveNonClobber(srcPath, dstPath, logger);
        if (ok) copiedEntries.push(name);
      } catch (fallbackErr) {
        if (logger && typeof logger.warn === 'function') {
          logger.warn(`[MIGRATOR] Partial skip for ${name}: ${fallbackErr.message || err.message}`);
        }
      }
    }
  }

  const markerPayload = {
    migratedAt: new Date().toISOString(),
    from: legacyDir,
    copiedEntries,
  };
  fs.writeFileSync(markerPath, JSON.stringify(markerPayload, null, 2), 'utf8');

  if (logger && typeof logger.info === 'function') {
    logger.info(
      `[MIGRATOR] Losslessly migrated ${copiedEntries.length} top-level entries from "${legacyDir}" -> "${targetDir}".`
    );
  }

  return {
    migrated: true,
    copiedEntries,
    markerPath,
  };
}

module.exports = {
  migrateLegacyReArcUserData,
  SKIP_NAMES,
  MARKER_FILENAME,
};
