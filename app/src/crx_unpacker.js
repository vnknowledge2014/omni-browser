// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CRX_MAGIC = 'Cr24';
const MAX_CRX_BYTES = 80 * 1024 * 1024; // 80 MB raw archive limit
const MAX_UNPACKED_BYTES = 160 * 1024 * 1024; // 160 MB Zip-bomb guard
const MAX_ENTRIES = 4000;

/**
 * Locate ZIP payload start offset inside a CRX2 or CRX3 buffer.
 */
function findCrxZipOffset(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) {
    throw new Error('Invalid CRX archive buffer');
  }
  if (buf.subarray(0, 4).toString('ascii') !== CRX_MAGIC) {
    // Allow plain .zip packed extensions too if local ZIP signature matches
    if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
      return 0;
    }
    throw new Error('Not a valid CRX2/CRX3 or ZIP extension package');
  }
  const version = buf.readUInt32LE(4);
  if (version === 2) {
    if (buf.length < 16) throw new Error('Truncated CRX2 header');
    const pubKeyLen = buf.readUInt32LE(8);
    const sigLen = buf.readUInt32LE(12);
    const offset = 16 + pubKeyLen + sigLen;
    if (offset >= buf.length || buf[offset] !== 0x50 || buf[offset + 1] !== 0x4b) {
      throw new Error('Invalid CRX2 payload offset');
    }
    return offset;
  }
  if (version === 3) {
    if (buf.length < 12) throw new Error('Truncated CRX3 header');
    const headerLen = buf.readUInt32LE(8);
    const offset = 12 + headerLen;
    if (offset >= buf.length || buf[offset] !== 0x50 || buf[offset + 1] !== 0x4b) {
      throw new Error('Invalid CRX3 ZIP payload offset');
    }
    return offset;
  }
  throw new Error(`Unsupported CRX version: ${version}`);
}

/**
 * Find End of Central Directory (EOCD) record inside a ZIP buffer and parse entries.
 */
function parseZipCentralDirectory(zipBuf) {
  const minEocd = Math.max(0, zipBuf.length - 65558);
  let eocdPos = -1;
  for (let i = zipBuf.length - 22; i >= minEocd; i -= 1) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos === -1) {
    throw new Error('ZIP End-of-Central-Directory record not found');
  }
  const entryCount = zipBuf.readUInt16LE(eocdPos + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdPos + 16);
  if (entryCount > MAX_ENTRIES) {
    throw new Error(`Extension contains too many files (${entryCount})`);
  }
  if (cdOffset >= zipBuf.length) {
    throw new Error('Corrupt ZIP Central Directory offset');
  }

  const entries = [];
  let cursor = cdOffset;
  for (let idx = 0; idx < entryCount; idx += 1) {
    if (cursor + 46 > zipBuf.length || zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Corrupt ZIP Central Directory header');
    }
    const method = zipBuf.readUInt16LE(cursor + 10);
    const compressedSize = zipBuf.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuf.readUInt32LE(cursor + 24);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42);
    const name = zipBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/**
 * Safely extract a .crx or .zip extension archive into destinationRoot/<slug>,
 * guarding strictly against Zip-Slip path traversal and compression bombs.
 */
function unpackCrxArchive(crxFilePath, destinationRoot) {
  const absCrx = path.resolve(String(crxFilePath || ''));
  if (!fs.existsSync(absCrx)) {
    throw new Error('Selected CRX file does not exist');
  }
  const stat = fs.statSync(absCrx);
  if (!stat.isFile() || stat.size > MAX_CRX_BYTES) {
    throw new Error('Extension archive exceeds 80 MB limit');
  }

  const rawBuf = fs.readFileSync(absCrx);
  const zipOffset = findCrxZipOffset(rawBuf);
  const zipBuf = rawBuf.subarray(zipOffset);
  const entries = parseZipCentralDirectory(zipBuf);

  const safeBase = path
    .basename(absCrx, path.extname(absCrx))
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .slice(0, 48) || 'crx_ext';
  const targetDir = path.resolve(destinationRoot, `${safeBase}_${Date.now().toString(36)}`);
  fs.mkdirSync(targetDir, { recursive: true });
  const targetRootPrefix = targetDir.endsWith(path.sep) ? targetDir : `${targetDir}${path.sep}`;

  let totalBytes = 0;
  for (const item of entries) {
    const cleanRel = String(item.name || '').replace(/\\/g, '/');
    if (!cleanRel || cleanRel.startsWith('/') || cleanRel.split('/').includes('..')) {
      throw new Error(`Blocked unsafe archive path: ${cleanRel}`);
    }
    const outPath = path.resolve(targetDir, cleanRel);
    if (outPath !== targetDir && !outPath.startsWith(targetRootPrefix)) {
      throw new Error(`Blocked Zip-Slip path traversal: ${cleanRel}`);
    }
    if (cleanRel.endsWith('/')) {
      fs.mkdirSync(outPath, { recursive: true });
      continue;
    }

    const lOff = item.localHeaderOffset;
    if (lOff + 30 > zipBuf.length || zipBuf.readUInt32LE(lOff) !== 0x04034b50) {
      throw new Error(`Corrupt local header for ${cleanRel}`);
    }
    const lNameLen = zipBuf.readUInt16LE(lOff + 26);
    const lExtraLen = zipBuf.readUInt16LE(lOff + 28);
    const dataStart = lOff + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + item.compressedSize;
    if (dataEnd > zipBuf.length) {
      throw new Error(`Truncated payload for ${cleanRel}`);
    }
    const compressedSlice = zipBuf.subarray(dataStart, dataEnd);

    let fileData;
    if (item.method === 0) {
      fileData = compressedSlice;
    } else if (item.method === 8) {
      fileData = zlib.inflateRawSync(compressedSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method (${item.method}) for ${cleanRel}`);
    }

    totalBytes += fileData.length;
    if (totalBytes > MAX_UNPACKED_BYTES) {
      throw new Error('Extracted extension exceeds 160 MB safety cap');
    }

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, fileData);
  }

  return targetDir;
}

/**
 * Inspect an unpacked extension directory's manifest.json for toolbar action popup & icon.
 */
function readExtensionManifestMetadata(extDir, loadedInfo = {}) {
  const result = {
    id: loadedInfo.id || '',
    name: loadedInfo.name || '',
    version: loadedInfo.version || '',
    description: '',
    path: extDir || loadedInfo.path || '',
    popupPath: '',
    popupUrl: '',
    actionTitle: loadedInfo.name || '',
    iconDataUrl: '',
    enabled: loadedInfo.enabled !== false,
  };
  if (!result.path) return result;

  try {
    const manifestPath = path.join(result.path, 'manifest.json');
    if (!fs.existsSync(manifestPath)) return result;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    if (!result.name || result.name.startsWith('__MSG_')) {
      result.name = String(manifest.short_name || manifest.name || result.name || path.basename(result.path));
    }
    result.version = result.version || String(manifest.version || '1.0.0');
    result.description = String(manifest.description || '').startsWith('__MSG_')
      ? ''
      : String(manifest.description || '');

    const action = manifest.action || manifest.browser_action || manifest.page_action || null;
    if (action) {
      if (action.default_title && !String(action.default_title).startsWith('__MSG_')) {
        result.actionTitle = String(action.default_title);
      } else {
        result.actionTitle = result.name;
      }
      if (typeof action.default_popup === 'string' && action.default_popup.trim()) {
        const cleanPopup = action.default_popup.trim().replace(/^\/+/, '');
        const resolvedPopup = path.resolve(result.path, cleanPopup);
        if (resolvedPopup.startsWith(path.resolve(result.path) + path.sep) && fs.existsSync(resolvedPopup)) {
          result.popupPath = cleanPopup;
          if (result.id) {
            result.popupUrl = `chrome-extension://${result.id}/${cleanPopup}`;
          }
        }
      }
    }

    // Pick best icon (32 / 48 / 128 / any)
    const iconMap =
      (action && typeof action.default_icon === 'object' ? action.default_icon : null) ||
      (typeof manifest.icons === 'object' ? manifest.icons : null);
    let iconRel =
      action && typeof action.default_icon === 'string'
        ? action.default_icon
        : '';
    if (!iconRel && iconMap) {
      for (const sz of ['32', '48', '24', '64', '128', '16']) {
        if (iconMap[sz]) {
          iconRel = iconMap[sz];
          break;
        }
      }
      if (!iconRel) {
        const firstKey = Object.keys(iconMap)[0];
        if (firstKey) iconRel = iconMap[firstKey];
      }
    }
    if (iconRel) {
      const cleanIcon = String(iconRel).trim().replace(/^\/+/, '');
      const absIcon = path.resolve(result.path, cleanIcon);
      if (absIcon.startsWith(path.resolve(result.path) + path.sep) && fs.existsSync(absIcon)) {
        const ext = path.extname(absIcon).toLowerCase();
        const mime =
          ext === '.svg'
            ? 'image/svg+xml'
            : ext === '.jpg' || ext === '.jpeg'
              ? 'image/jpeg'
              : ext === '.webp'
                ? 'image/webp'
                : 'image/png';
        const b64 = fs.readFileSync(absIcon).toString('base64');
        result.iconDataUrl = `data:${mime};base64,${b64}`;
      }
    }
  } catch (_err) {
    // Non-fatal metadata fallback
  }
  return result;
}

module.exports = {
  findCrxZipOffset,
  unpackCrxArchive,
  readExtensionManifestMetadata,
};
