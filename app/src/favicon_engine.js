// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');

let sqlite = null;
try {
  sqlite = require('node:sqlite');
} catch (_err) {
  sqlite = null;
}

const DEFAULT_ARC_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'Arc');
const MAX_DOWNLOAD_BYTES = 768 * 1024;
const MAX_HTML_PEEK_BYTES = 96 * 1024;
const MAX_SVG_BYTES = 64 * 1024;
const MAX_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 4500;

// Root domains shared by unrelated user/app sites; never cross-borrow origin favicons across subdomains.
const MULTI_SERVICE_ROOT_DOMAINS = new Set([
  'google.com',
  'googleapis.com',
  'googleusercontent.com',
  'gstatic.com',
  'microsoft.com',
  'live.com',
  'office.com',
  'azure.com',
  'apple.com',
  'icloud.com',
  'amazon.com',
  'amazonaws.com',
  'github.com',
  'github.io',
  'gitlab.io',
  'vercel.app',
  'netlify.app',
  'pages.dev',
  'herokuapp.com',
  'cloudflare.com',
  'workers.dev',
  'substack.com',
  'medium.com',
  'notion.site',
  'wordpress.com',
  'blogspot.com',
  'meta.com',
]);

function normalizeComparablePageUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    u.hash = '';
    return u.toString();
  } catch (_err) {
    return '';
  }
}

function extractUrlOrigin(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.origin;
  } catch (_err) {
    return '';
  }
}

function toggleWwwOrigin(originStr) {
  try {
    const u = new URL(originStr);
    if (u.hostname.startsWith('www.')) {
      u.hostname = u.hostname.slice(4);
    } else if (!/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) && u.hostname !== 'localhost') {
      u.hostname = `www.${u.hostname}`;
    } else {
      return '';
    }
    return u.origin;
  } catch (_err) {
    return '';
  }
}

function extractSimpleRegistrableDomain(hostname) {
  const parts = String(hostname || '').toLowerCase().split('.').filter(Boolean);
  if (parts.length < 2) return '';
  if (parts.length >= 3 && parts[parts.length - 1].length === 2 && parts[parts.length - 2].length <= 3) {
    return parts.slice(-3).join('.');
  }
  return parts.slice(-2).join('.');
}

function isSafeFaviconUrl(value) {
  const str = String(value || '').trim();
  if (!str) return false;
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif|x-icon|vnd\.microsoft\.icon|svg\+xml)(?:;charset=[^;,]+)?;base64,[A-Za-z0-9+/=\s]+$/i.test(str)) {
    return str.length <= 262144;
  }
  if (/^data:image\/svg\+xml(?:;charset=[^;,]+)?(?:;utf8)?,/i.test(str)) {
    return str.length <= 65536 && !/<script|javascript:|on[a-z]+\s*=/i.test(str);
  }
  return /^https?:\/\//i.test(str) && str.length <= 4096;
}

function detectImageMimeFromBuffer(buf, contentType = '') {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return '';
  const mimeLower = String(contentType || '').toLowerCase().split(';')[0].trim();

  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.length >= 6 && buf.slice(0, 4).toString('ascii') === 'GIF8') {
    return 'image/gif';
  }
  if (buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  if (buf[0] === 0x00 && buf[1] === 0x00 && (buf[2] === 0x01 || buf[2] === 0x02) && buf[3] === 0x00) {
    return 'image/x-icon';
  }

  const headText = buf.slice(0, Math.min(buf.length, 1024)).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  const strippedHead = headText
    .replace(/^(?:<\?xml[^>]*>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)+/i, '')
    .trimStart();
  if (
    (mimeLower === 'image/svg+xml' && /<svg\b/i.test(headText)) ||
    /^<svg\b/i.test(strippedHead)
  ) {
    return 'image/svg+xml';
  }

  return '';
}

function sanitizeSvgString(svgText) {
  const cleaned = String(svgText || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript\s*:/gi, '');
  return cleaned;
}

const PNG_CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function pngCrc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = PNG_CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeStr, dataBuf) {
  const typeBuf = Buffer.from(typeStr, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);
  const crcInput = Buffer.concat([typeBuf, dataBuf]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(pngCrc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}

function encodeRgbaToPngBuffer(rgba, width, height) {
  if (!width || !height || width > 256 || height > 256) return null;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * stride, y * stride + stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Pure-JS ICO container parser: selects the sharpest 32-64px directory frame
 * (embedded PNG or 32/24/8-bit BMP DIB) and converts it into a valid PNG Buffer.
 * Eliminates Electron nativeImage ICO decode failures & 128KB multi-frame silent drops.
 */
function extractBestPngFromIcoBuffer(icoBuf) {
  if (!Buffer.isBuffer(icoBuf) || icoBuf.length < 22) return null;
  if (icoBuf.readUInt16LE(0) !== 0) return null;
  const icoType = icoBuf.readUInt16LE(2);
  if (icoType !== 1 && icoType !== 2) return null;
  const count = icoBuf.readUInt16LE(4);
  if (count === 0 || count > 64) return null;

  const entries = [];
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16;
    if (off + 16 > icoBuf.length) break;
    const rawW = icoBuf[off];
    const rawH = icoBuf[off + 1];
    const w = rawW === 0 ? 256 : rawW;
    const h = rawH === 0 ? 256 : rawH;
    const bpp = icoBuf.readUInt16LE(off + 6) || 32;
    const imgSize = icoBuf.readUInt32LE(off + 8);
    const imgOffset = icoBuf.readUInt32LE(off + 12);
    if (imgSize < 16 || imgOffset + imgSize > icoBuf.length) continue;

    const slice = icoBuf.subarray(imgOffset, imgOffset + imgSize);
    const isPng =
      slice.length >= 8 &&
      slice[0] === 0x89 &&
      slice[1] === 0x50 &&
      slice[2] === 0x4e &&
      slice[3] === 0x47;
    // Prefer 32-64px (crisp Retina icon), then >= 24px, higher bpp, PNG-embedded
    let score = 0;
    if (w >= 32 && w <= 64) score += 100 - Math.abs(w - 48);
    else if (w > 64 && w <= 128) score += 78;
    else if (w > 128) score += 68;
    else if (w >= 24) score += 55;
    else score += 20;
    score += Math.min(32, bpp);
    if (isPng) score += 25;
    entries.push({ w, h, bpp, isPng, slice, score });
  }
  if (entries.length === 0) return null;
  entries.sort((a, b) => b.score - a.score);

  for (const ent of entries) {
    if (ent.isPng) {
      return Buffer.from(ent.slice);
    }
    const dib = ent.slice;
    if (dib.length < 40) continue;
    const headerSize = dib.readUInt32LE(0);
    if (headerSize < 40 || headerSize > dib.length) continue;
    const width = Math.abs(dib.readInt32LE(4)) || ent.w;
    const rawDibH = dib.readInt32LE(8);
    const height = Math.max(1, Math.floor(Math.abs(rawDibH) / 2)) || ent.h;
    const bitCount = dib.readUInt16LE(14);
    const compression = dib.readUInt32LE(16);
    if (compression !== 0 || width <= 0 || height <= 0 || width > 256 || height > 256) continue;
    if (bitCount !== 32 && bitCount !== 24 && bitCount !== 8) continue;

    const topDown = rawDibH < 0;
    const colorsUsed = dib.readUInt32LE(32) || (bitCount === 8 ? 256 : 0);
    const paletteBytes = bitCount <= 8 ? colorsUsed * 4 : 0;
    const pixelDataOff = headerSize + paletteBytes;
    const xorRowBytes = Math.floor((bitCount * width + 31) / 32) * 4;
    const andRowBytes = Math.floor((width + 31) / 32) * 4;
    const andDataOff = pixelDataOff + xorRowBytes * height;
    if (pixelDataOff + xorRowBytes * height > dib.length) continue;
    const hasAndMask = andDataOff + andRowBytes * height <= dib.length;

    const rgba = Buffer.alloc(width * height * 4);
    let anyNonZeroAlpha = false;
    for (let y = 0; y < height; y++) {
      const srcRow = topDown ? y : (height - 1 - y);
      const rowOff = pixelDataOff + srcRow * xorRowBytes;
      const maskOff = andDataOff + srcRow * andRowBytes;
      for (let x = 0; x < width; x++) {
        const dst = (y * width + x) * 4;
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 255;
        if (bitCount === 32) {
          b = dib[rowOff + x * 4];
          g = dib[rowOff + x * 4 + 1];
          r = dib[rowOff + x * 4 + 2];
          a = dib[rowOff + x * 4 + 3];
          if (a !== 0) anyNonZeroAlpha = true;
        } else if (bitCount === 24) {
          b = dib[rowOff + x * 3];
          g = dib[rowOff + x * 3 + 1];
          r = dib[rowOff + x * 3 + 2];
        } else if (bitCount === 8) {
          const idx = dib[rowOff + x];
          const pOff = headerSize + idx * 4;
          if (pOff + 3 < dib.length) {
            b = dib[pOff];
            g = dib[pOff + 1];
            r = dib[pOff + 2];
          }
        }
        if ((bitCount !== 32 || !anyNonZeroAlpha) && hasAndMask) {
          const maskByte = dib[maskOff + (x >> 3)];
          const transparent = ((maskByte >> (7 - (x & 7))) & 1) === 1;
          if (bitCount !== 32) a = transparent ? 0 : 255;
        }
        rgba[dst] = r;
        rgba[dst + 1] = g;
        rgba[dst + 2] = b;
        rgba[dst + 3] = a;
      }
    }
    // If 32-bit DIB stored all-zero alpha channel, apply AND-mask transparency cleanly
    if (bitCount === 32 && !anyNonZeroAlpha) {
      for (let y = 0; y < height; y++) {
        const srcRow = topDown ? y : (height - 1 - y);
        const maskOff = andDataOff + srcRow * andRowBytes;
        for (let x = 0; x < width; x++) {
          const dst = (y * width + x) * 4;
          let transparent = false;
          if (hasAndMask) {
            const maskByte = dib[maskOff + (x >> 3)];
            transparent = ((maskByte >> (7 - (x & 7))) & 1) === 1;
          }
          rgba[dst + 3] = transparent ? 0 : 255;
        }
      }
    }
    const pngBuf = encodeRgbaToPngBuffer(rgba, width, height);
    if (pngBuf) return pngBuf;
  }
  return null;
}

/**
 * Normalize an icon buffer (PNG, ICO, JPEG, WebP, GIF, SVG) into a compact data URL.
 * Decodes .ico directories into crisp PNG frames and rasterizes oversized icons to 32x32 PNG.
 */
function normalizeFaviconBufferToDataUrl(rawBuf, contentType = '', nativeImage = null) {
  if (!rawBuf) return '';
  const buf = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf);
  if (buf.length === 0 || buf.length > MAX_DOWNLOAD_BYTES) return '';

  const detectedMime = detectImageMimeFromBuffer(buf, contentType);
  if (!detectedMime) return '';

  if (detectedMime === 'image/svg+xml') {
    if (buf.length > MAX_SVG_BYTES) return '';
    const sanitized = sanitizeSvgString(buf.toString('utf8')).trim();
    if (!/<svg\b/i.test(sanitized)) return '';
    return `data:image/svg+xml;base64,${Buffer.from(sanitized, 'utf8').toString('base64')}`;
  }

  let workingBuf = buf;
  let workingMime = detectedMime;
  if (detectedMime === 'image/x-icon') {
    const extractedPng = extractBestPngFromIcoBuffer(buf);
    if (extractedPng && extractedPng.length > 0) {
      workingBuf = extractedPng;
      workingMime = 'image/png';
    }
  }

  if (nativeImage && typeof nativeImage.createFromBuffer === 'function') {
    try {
      let img = nativeImage.createFromBuffer(workingBuf);
      if (img && !img.isEmpty()) {
        const size = img.getSize();
        if (size && size.width > 0 && size.height > 0) {
          if (size.width > 64 || size.height > 64) {
            const scale = 32 / Math.max(size.width, size.height);
            img = img.resize({
              width: Math.max(16, Math.round(size.width * scale)),
              height: Math.max(16, Math.round(size.height * scale)),
              quality: 'good',
            });
          }
          const pngBuf = img.toPNG();
          if (pngBuf && pngBuf.length > 0 && pngBuf.length <= 131072) {
            return `data:image/png;base64,${pngBuf.toString('base64')}`;
          }
        }
      }
    } catch (_err) {
      // Fall back to raw MIME encoding when nativeImage cannot decode a particular variant
    }
  }

  if (workingBuf.length > 131072) return '';
  return `data:${workingMime};base64,${workingBuf.toString('base64')}`;
}

function parseHtmlAttr(tagStr, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = tagStr.match(re);
  return m ? String(m[1] ?? m[2] ?? m[3] ?? '').trim() : '';
}

function scoreIconRelAndType(rel, href, sizesAttr, typeAttr, mediaAttr = '') {
  const relTokens = rel.toLowerCase().split(/\s+/).filter(Boolean);
  let score = 0;
  if (relTokens.includes('mask-icon') || relTokens.includes('fluid-icon')) return -1;
  if (relTokens.includes('icon')) score = 60;
  else if (relTokens.includes('shortcut') && relTokens.includes('icon')) score = 50;
  else if (relTokens.includes('apple-touch-icon') || relTokens.includes('apple-touch-icon-precomposed')) score = 42;
  else return -1;

  const lowerHref = href.toLowerCase();
  const lowerType = typeAttr.toLowerCase();
  const lowerMedia = String(mediaAttr || '').toLowerCase();
  if (lowerHref.includes('fluidicon')) score -= 35;
  if (lowerHref.includes('apple-touch-icon')) score -= 8;
  if (lowerType.includes('svg') || /\.svg(?:\?|$)/i.test(lowerHref)) score += 14;
  else if (lowerType.includes('png') || /\.png(?:\?|$)/i.test(lowerHref)) score += 12;
  else if (/\.ico(?:\?|$)/i.test(lowerHref)) score += 4;
  // Slightly prefer neutral/dark-friendly theme media when present
  if (lowerMedia.includes('prefers-color-scheme') && lowerMedia.includes('dark')) score += 4;
  else if (lowerMedia.includes('prefers-color-scheme') && lowerMedia.includes('light')) score -= 2;

  if (sizesAttr) {
    const nums = sizesAttr
      .split(/\s+/)
      .map((s) => parseInt(s.split('x')[0], 10))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (nums.some((n) => n >= 32 && n <= 128)) score += 16;
    else if (nums.some((n) => n >= 16 && n <= 192)) score += 8;
  }
  return score;
}

function rankIconCandidates(candidates = []) {
  const list = Array.isArray(candidates) ? candidates : [];
  const scored = [];
  const seen = new Set();
  list.forEach((raw, idx) => {
    const cand = String(raw || '').trim();
    if (!cand || seen.has(cand)) return;
    seen.add(cand);
    const low = cand.toLowerCase();
    let score = 50 - idx * 2;
    if (/^data:image\//i.test(cand)) score += 20; // Dynamic live icon explicitly emitted by page
    if (/fluidicon|safari-pinned-tab|mask-icon|mstile/i.test(low)) score -= 40;
    if (/apple-touch-icon/i.test(low)) score -= 12;
    if (/\.svg(?:\?|$)/i.test(low)) score += 16;
    else if (/\.png(?:\?|$)/i.test(low)) score += 14;
    else if (/\.webp(?:\?|$)/i.test(low)) score += 10;
    else if (/\.ico(?:\?|$)/i.test(low)) score += 4;
    if (/(?:32x32|48x48|64x64|96x96|128x128|_32|-32|_64|-64)/i.test(low)) score += 10;
    if (/(?:favicon-dark|dark\.svg|dark\.png)/i.test(low)) score += 6;
    scored.push({ cand, score, idx });
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.map((s) => s.cand);
}

/**
 * Extract prioritized icon URLs from HTML <head>. Supports <base href> & relative icon paths.
 */
function parseIconLinksFromHtml(htmlText, pageUrl) {
  const headSlice = String(htmlText || '').slice(0, MAX_HTML_PEEK_BYTES);
  const baseTagMatch = headSlice.match(/<base\b[^>]*>/i);
  let resolveBase = pageUrl;
  if (baseTagMatch) {
    const baseHref = parseHtmlAttr(baseTagMatch[0], 'href');
    if (baseHref) {
      try {
        resolveBase = new URL(baseHref, pageUrl).toString();
      } catch (_err) {}
    }
  }

  const ranked = [];
  const linkRe = /<link\b[^>]*>/gi;
  let match;
  while ((match = linkRe.exec(headSlice)) !== null) {
    const tag = match[0];
    const rel = parseHtmlAttr(tag, 'rel');
    const href = parseHtmlAttr(tag, 'href');
    if (!rel || !href) continue;
    const sizesAttr = parseHtmlAttr(tag, 'sizes');
    const typeAttr = parseHtmlAttr(tag, 'type');
    const mediaAttr = parseHtmlAttr(tag, 'media');
    const score = scoreIconRelAndType(rel, href, sizesAttr, typeAttr, mediaAttr);
    if (score < 0) continue;

    try {
      const resolved = new URL(href, resolveBase).toString();
      if (/^(https?:|data:image\/)/i.test(resolved)) {
        ranked.push({ url: resolved, score });
      }
    } catch (_err) {}
  }

  ranked.sort((a, b) => b.score - a.score);
  const seen = new Set();
  const out = [];
  for (const item of ranked) {
    if (!seen.has(item.url)) {
      seen.add(item.url);
      out.push(item.url);
    }
  }

  const origin = extractUrlOrigin(pageUrl);
  if (origin) {
    for (const fallbackPath of ['/favicon.ico', '/favicon.png', '/apple-touch-icon.png']) {
      const cand = `${origin}${fallbackPath}`;
      if (!seen.has(cand)) {
        seen.add(cand);
        out.push(cand);
      }
    }
  }
  return out;
}

/**
 * Strictly read-only reader for Arc's Chromium SQLite Favicons databases (`Default`, `Profile *`).
 */
class ArcFaviconReader {
  constructor(arcDir = DEFAULT_ARC_DIR, nativeImage = null) {
    this.arcDir = arcDir || DEFAULT_ARC_DIR;
    this.nativeImage = nativeImage;
    this.dbs = [];
    this.originMemo = new Map();
    this.iconIdMemo = new Map();
    this._openDatabases();
  }

  _openDatabases() {
    if (!sqlite || !sqlite.DatabaseSync || !this.arcDir) return;
    const userDataDir = path.join(this.arcDir, 'User Data');
    if (!fs.existsSync(userDataDir)) return;

    let profileNames = [];
    try {
      profileNames = fs
        .readdirSync(userDataDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && (d.name === 'Default' || d.name.startsWith('Profile ')))
        .map((d) => d.name)
        .sort((a, b) => (a === 'Default' ? -1 : b === 'Default' ? 1 : a.localeCompare(b)));
    } catch (_err) {
      return;
    }

    for (const prof of profileNames) {
      const dbPath = path.join(userDataDir, prof, 'Favicons');
      if (!fs.existsSync(dbPath)) continue;
      try {
        const db = new sqlite.DatabaseSync(`file:${dbPath}?mode=ro&immutable=1`);
        const exactMap = new Map();
        const originMap = new Map();
        const originRootSet = new Set();
        const domainMap = new Map();
        // Single linear read of icon_mapping (milliseconds for ~12k rows) avoids O(N*M) LIKE scans
        const mapRows = db
          .prepare('SELECT page_url, icon_id FROM icon_mapping ORDER BY id DESC')
          .all();
        for (const r of mapRows) {
          const pUrl = typeof r?.page_url === 'string' ? r.page_url : '';
          const iId = r?.icon_id;
          if (!pUrl || !iId) continue;
          if (!exactMap.has(pUrl)) exactMap.set(pUrl, iId);
          try {
            const parsed = new URL(pUrl);
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
              const orig = parsed.origin;
              const isRoot = parsed.pathname === '/' && !parsed.search;
              if (!originMap.has(orig) || (isRoot && !originRootSet.has(orig))) {
                originMap.set(orig, iId);
                if (isRoot) originRootSet.add(orig);
              }
              const rootDomain = extractSimpleRegistrableDomain(parsed.hostname);
              if (rootDomain && !MULTI_SERVICE_ROOT_DOMAINS.has(rootDomain) && !domainMap.has(rootDomain)) {
                domainMap.set(rootDomain, iId);
              }
            }
          } catch (_urlErr) {}
        }
        const stmtBitmap = db.prepare(
          `SELECT f.id AS icon_id, f.url AS icon_url, b.image_data
           FROM favicons f
           JOIN favicon_bitmaps b ON f.id = b.icon_id
           WHERE f.id = ? AND b.image_data IS NOT NULL
           ORDER BY CASE WHEN b.width = 32 THEN 0 WHEN b.width = 64 THEN 1 WHEN b.width >= 24 THEN 2 ELSE 3 END,
                    b.last_updated DESC
           LIMIT 1`
        );
        this.dbs.push({ db, profile: prof, exactMap, originMap, domainMap, stmtBitmap });
      } catch (_err) {
        // Ignore unreadable/missing profile Favicons DBs
      }
    }
  }

  _resolveIconId(dbIdx, iconId) {
    if (!iconId) return null;
    const memoKey = `${dbIdx}:${iconId}`;
    if (this.iconIdMemo.has(memoKey)) return this.iconIdMemo.get(memoKey);
    const entry = this.dbs[dbIdx];
    if (!entry) return null;
    let row = null;
    try {
      row = entry.stmtBitmap.get(iconId);
    } catch (_err) {
      return null;
    }
    if (!row || !row.image_data) return null;
    const dataUrl = normalizeFaviconBufferToDataUrl(row.image_data, '', this.nativeImage);
    if (!dataUrl) return null;
    const result = { dataUrl, sourceUrl: String(row.icon_url || '') };
    this.iconIdMemo.set(memoKey, result);
    return result;
  }

  lookupUrl(rawUrl) {
    if (this.dbs.length === 0) return null;
    const cleanUrl = normalizeComparablePageUrl(rawUrl);
    if (!cleanUrl) return null;

    let parsed;
    try {
      parsed = new URL(cleanUrl);
    } catch (_err) {
      return null;
    }

    const origin = parsed.origin;
    const exactCandidates = [String(rawUrl || '').trim()];
    if (cleanUrl !== exactCandidates[0]) exactCandidates.push(cleanUrl);

    for (let i = 0; i < this.dbs.length; i++) {
      const entry = this.dbs[i];
      for (const candidateUrl of exactCandidates) {
        const iconId = entry.exactMap.get(candidateUrl);
        if (iconId) {
          const resolved = this._resolveIconId(i, iconId);
          if (resolved) return resolved;
        }
      }
    }

    if (this.originMemo.has(origin)) {
      return this.originMemo.get(origin);
    }

    const prefixOrigins = [origin];
    const altOrigin = toggleWwwOrigin(origin);
    if (altOrigin) prefixOrigins.push(altOrigin);

    for (const orig of prefixOrigins) {
      for (let i = 0; i < this.dbs.length; i++) {
        const entry = this.dbs[i];
        const iconId =
          entry.exactMap.get(`${orig}/`) ||
          entry.exactMap.get(orig) ||
          entry.originMap.get(orig);
        if (iconId) {
          const hit = this._resolveIconId(i, iconId);
          if (hit) {
            this.originMemo.set(origin, hit);
            return hit;
          }
        }
      }
    }

    const rootDomain = extractSimpleRegistrableDomain(parsed.hostname);
    if (rootDomain && !MULTI_SERVICE_ROOT_DOMAINS.has(rootDomain)) {
      for (let i = 0; i < this.dbs.length; i++) {
        const entry = this.dbs[i];
        const iconId = entry.domainMap.get(rootDomain);
        if (iconId) {
          const hit = this._resolveIconId(i, iconId);
          if (hit) {
            this.originMemo.set(origin, hit);
            return hit;
          }
        }
      }
    }

    this.originMemo.set(origin, null);
    return null;
  }

  close() {
    for (const entry of this.dbs) {
      try {
        entry.db.close();
      } catch (_err) {}
    }
    this.dbs = [];
  }
}

/**
 * Walk every tab-like node in persisted/imported state cleanly without duplication.
 */
function walkStateTabNodes(state, visitor) {
  if (!state || typeof state !== 'object' || typeof visitor !== 'function') return;

  const visitTree = (nodes, ctx) => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      if (node.type === 'folder' || node.type === 'live_folder') {
        visitTree(node.children, ctx);
      } else if (node.type === 'split') {
        if (Array.isArray(node.panes)) {
          for (const pane of node.panes) {
            if (pane && typeof pane === 'object') {
              visitor(pane, { ...ctx, kind: 'split' });
            }
          }
        }
      } else {
        visitor(node, ctx);
      }
    }
  };

  if (state.favoritesByProfile && typeof state.favoritesByProfile === 'object') {
    for (const [profileId, list] of Object.entries(state.favoritesByProfile)) {
      if (!Array.isArray(list)) continue;
      for (const fav of list) {
        if (fav && typeof fav === 'object') {
          visitor(fav, { kind: 'favorite', profileId, spaceId: '', isActiveSpace: true });
        }
      }
    }
  }

  const activeSpaceId = String(state.activeSpaceId || '');
  if (Array.isArray(state.spaces)) {
    for (const sp of state.spaces) {
      if (!sp || typeof sp !== 'object') continue;
      const ctx = {
        profileId: sp.profileId || 'work',
        spaceId: sp.id || '',
        isActiveSpace: sp.id === activeSpaceId,
      };
      visitTree(sp.pinned, { ...ctx, kind: 'pinned' });
      visitTree(sp.today, { ...ctx, kind: 'today' });
    }
  }

  if (Array.isArray(state.archivedTabs)) {
    for (const arch of state.archivedTabs) {
      if (arch && typeof arch === 'object') {
        visitor(arch, { kind: 'archived', profileId: 'work', spaceId: '', isActiveSpace: false });
      }
    }
  }
}

class FaviconEngine {
  constructor({
    sqliteDb = null,
    nativeImage = null,
    arcDir = DEFAULT_ARC_DIR,
    fetchFn = null,
    resolveSessionForProfile = null,
    logger = console,
  } = {}) {
    this.sqliteDb = sqliteDb;
    this.nativeImage = nativeImage;
    this.arcDir = arcDir || DEFAULT_ARC_DIR;
    this.fetchFn = fetchFn || (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
    this.resolveSessionForProfile = resolveSessionForProfile;
    this.logger = logger;
    this.memCache = new Map();
    this.inFlightByOrigin = new Map();
    this.failedOriginUntil = new Map();
    this.stopped = false;
    this._stmtGet = null;
    this._stmtUpsert = null;
    this._initDb();
  }

  _initDb() {
    if (!this.sqliteDb) return;
    try {
      this.sqliteDb.exec(`
        CREATE TABLE IF NOT EXISTS favicon_cache (
          cache_key TEXT PRIMARY KEY,
          data_url TEXT NOT NULL,
          source_url TEXT,
          updated_at INTEGER NOT NULL
        );
      `);
      this._stmtGet = this.sqliteDb.prepare(
        'SELECT data_url, source_url, updated_at FROM favicon_cache WHERE cache_key = ?'
      );
      this._stmtUpsert = this.sqliteDb.prepare(`
        INSERT INTO favicon_cache (cache_key, data_url, source_url, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(cache_key) DO UPDATE SET
          data_url = excluded.data_url,
          source_url = excluded.source_url,
          updated_at = excluded.updated_at
      `);
    } catch (err) {
      this.logger?.warn?.('[FaviconEngine] SQLite favicon_cache init warning:', err?.message || err);
    }
  }

  _lookupCacheKey(key) {
    if (!key) return '';
    const now = Date.now();
    const mem = this.memCache.get(key);
    if (mem && now - mem.updatedAt < MAX_CACHE_TTL_MS && isSafeFaviconUrl(mem.dataUrl)) {
      return mem.dataUrl;
    }
    if (this._stmtGet) {
      try {
        const row = this._stmtGet.get(key);
        if (row && row.data_url && now - Number(row.updated_at || 0) < MAX_CACHE_TTL_MS && isSafeFaviconUrl(row.data_url)) {
          this.memCache.set(key, { dataUrl: row.data_url, updatedAt: Number(row.updated_at) || now });
          return row.data_url;
        }
      } catch (_err) {}
    }
    return '';
  }

  getCachedFavicon(rawUrl) {
    const cleanUrl = normalizeComparablePageUrl(rawUrl);
    if (!cleanUrl) return '';
    const origin = extractUrlOrigin(cleanUrl);
    const keys = [cleanUrl, origin];
    const altOrigin = origin ? toggleWwwOrigin(origin) : '';
    if (altOrigin) keys.push(altOrigin);
    for (const key of keys) {
      const hit = this._lookupCacheKey(key);
      if (hit) return hit;
    }
    return '';
  }

  saveCachedFavicon(pageUrl, dataUrl, sourceUrl = '', { saveOrigin = true } = {}) {
    if (!isSafeFaviconUrl(dataUrl)) return;
    const cleanUrl = normalizeComparablePageUrl(pageUrl);
    if (!cleanUrl) return;
    const origin = extractUrlOrigin(cleanUrl);
    const now = Date.now();
    const keys = [cleanUrl];
    if (origin && saveOrigin) keys.push(origin);
    for (const key of keys) {
      this.memCache.set(key, { dataUrl, updatedAt: now });
      if (this._stmtUpsert) {
        try {
          this._stmtUpsert.run(key, dataUrl, String(sourceUrl || ''), now);
        } catch (_err) {}
      }
    }
  }

  async _fetchBufferWithSession(
    targetUrl,
    ses,
    maxBytes = MAX_DOWNLOAD_BYTES,
    accept = 'image/*,*/*;q=0.8',
    { referer = '', allowPartialPrefix = false } = {}
  ) {
    const doFetch = ses && typeof ses.fetch === 'function' ? ses.fetch.bind(ses) : this.fetchFn;
    if (!doFetch || !/^https?:\/\//i.test(targetUrl)) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const headers = { Accept: accept };
      if (referer && /^https?:\/\//i.test(referer)) {
        headers.Referer = referer;
      }
      if (accept.startsWith('image/')) {
        headers['Sec-Fetch-Dest'] = 'image';
        headers['Sec-Fetch-Mode'] = 'no-cors';
      }
      const resp = await doFetch(targetUrl, {
        method: 'GET',
        redirect: 'follow',
        headers,
        signal: controller.signal,
      });
      if (!resp || !resp.ok) return null;
      const contentLen = Number(resp.headers?.get?.('content-length') || 0);
      if (!allowPartialPrefix && contentLen > maxBytes) return null;

      let buf = null;
      if (allowPartialPrefix && resp.body && typeof resp.body.getReader === 'function') {
        const reader = resp.body.getReader();
        const chunks = [];
        let total = 0;
        try {
          while (total < maxBytes) {
            const { done, value } = await reader.read();
            if (done || !value) break;
            const part = Buffer.from(value);
            const remain = maxBytes - total;
            chunks.push(part.length > remain ? part.subarray(0, remain) : part);
            total += Math.min(part.length, remain);
          }
        } finally {
          reader.cancel().catch(() => {});
        }
        buf = Buffer.concat(chunks);
      } else {
        const arrBuf = await resp.arrayBuffer();
        const full = Buffer.from(arrBuf);
        if (full.length === 0) return null;
        if (allowPartialPrefix) {
          buf = full.length > maxBytes ? full.subarray(0, maxBytes) : full;
        } else if (full.length > maxBytes) {
          return null;
        } else {
          buf = full;
        }
      }

      if (!buf || buf.length === 0) return null;
      return {
        buffer: buf,
        contentType: resp.headers?.get?.('content-type') || '',
        finalUrl: resp.url || targetUrl,
      };
    } catch (_err) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Fetch the best valid icon bitmap from a ranked list of candidate URLs or data URIs.
   * Respects session boundaries: set isEphemeral=true for Private/Tor so nothing touches disk.
   */
  async resolveIconCandidates({ candidates = [], pageUrl = '', ses = null, isEphemeral = false } = {}) {
    const ordered = rankIconCandidates(candidates);
    for (const rawCand of ordered) {
      const cand = String(rawCand || '').trim();
      if (!cand) continue;

      if (/^data:image\//i.test(cand)) {
        const commaIdx = cand.indexOf(',');
        if (commaIdx !== -1) {
          const header = cand.slice(0, commaIdx + 1);
          const payload = cand.slice(commaIdx + 1);
          let buf = null;
          let mime = cand.slice(5, cand.indexOf(';') > 0 ? cand.indexOf(';') : commaIdx);
          if (/;base64,/i.test(header)) {
            buf = Buffer.from(payload, 'base64');
          } else if (/^data:image\/svg\+xml/i.test(header)) {
            mime = 'image/svg+xml';
            try {
              buf = Buffer.from(decodeURIComponent(payload), 'utf8');
            } catch (_e) {
              buf = Buffer.from(payload, 'utf8');
            }
          }
          const normalized =
            (buf ? normalizeFaviconBufferToDataUrl(buf, mime, this.nativeImage) : '') ||
            (isSafeFaviconUrl(cand) ? cand : '');
          if (normalized) {
            // Dynamic data-URI icons (e.g., Telegram unread badge / GitHub CI dot) must NOT poison origin cache
            return { dataUrl: normalized, sourceUrl: 'data-uri', isDynamic: true };
          }
        }
        continue;
      }

      if (!/^https?:\/\//i.test(cand)) continue;
      const downloaded = await this._fetchBufferWithSession(
        cand,
        ses,
        MAX_DOWNLOAD_BYTES,
        'image/png,image/svg+xml,image/webp,image/x-icon,image/*;q=0.8,*/*;q=0.5',
        { referer: pageUrl }
      );
      if (!downloaded) continue;
      const dataUrl = normalizeFaviconBufferToDataUrl(
        downloaded.buffer,
        downloaded.contentType,
        this.nativeImage
      );
      if (dataUrl) {
        // Avoid poisoning the root origin cache with transient GitHub CI status dots
        const isTransientStatus = /favicon-(?:pending|failure|success|error)/i.test(downloaded.finalUrl || cand);
        if (!isEphemeral && pageUrl) {
          this.saveCachedFavicon(pageUrl, dataUrl, downloaded.finalUrl || cand, {
            saveOrigin: !isTransientStatus,
          });
        }
        return { dataUrl, sourceUrl: downloaded.finalUrl || cand, isDynamic: isTransientStatus };
      }
    }
    return null;
  }

  /**
   * Resolve a page URL's favicon by checking local cache first, then peeking HTML <link rel="icon">
   * + /favicon.ico + /apple-touch-icon.png via the provided Electron Session.
   */
  async resolveFaviconForUrl(rawUrl, { ses = null, isEphemeral = false, allowNetwork = true } = {}) {
    const cleanUrl = normalizeComparablePageUrl(rawUrl);
    if (!cleanUrl || this.stopped) return '';

    if (!isEphemeral) {
      const cached = this.getCachedFavicon(cleanUrl);
      if (cached) return cached;
    }

    if (!allowNetwork) return '';

    let parsed;
    try {
      parsed = new URL(cleanUrl);
    } catch (_err) {
      return '';
    }
    if (parsed.hostname.endsWith('.onion') && !isEphemeral) {
      return '';
    }

    const origin = parsed.origin;
    const failedUntil = this.failedOriginUntil.get(origin) || 0;
    if (!isEphemeral && failedUntil > Date.now()) {
      return '';
    }

    const dedupeKey = isEphemeral ? `${origin}:${Math.random()}` : origin;
    if (!isEphemeral && this.inFlightByOrigin.has(dedupeKey)) {
      return this.inFlightByOrigin.get(dedupeKey);
    }

    const task = (async () => {
      try {
        let candidates = [];
        const htmlResp = await this._fetchBufferWithSession(
          cleanUrl,
          ses,
          MAX_HTML_PEEK_BYTES,
          'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          { allowPartialPrefix: true }
        );
        if (htmlResp && /html|xhtml|xml/i.test(htmlResp.contentType || 'text/html')) {
          candidates = parseIconLinksFromHtml(
            htmlResp.buffer.toString('utf8'),
            htmlResp.finalUrl || cleanUrl
          );
        } else {
          candidates = [`${origin}/favicon.ico`, `${origin}/favicon.png`, `${origin}/apple-touch-icon.png`];
        }

        // If subdomain (e.g., chat.deepseek.com) blocks direct favicon.ico with CloudFront 403,
        // append apex / www root fallback ONLY for non-multi-service single-brand domains.
        const hostParts = parsed.hostname.toLowerCase().split('.').filter(Boolean);
        if (hostParts.length >= 3) {
          const rootDomain = hostParts.slice(-2).join('.');
          if (!MULTI_SERVICE_ROOT_DOMAINS.has(rootDomain)) {
            const wwwFav = `${parsed.protocol}//www.${rootDomain}/favicon.ico`;
            const apexFav = `${parsed.protocol}//${rootDomain}/favicon.ico`;
            if (!candidates.includes(wwwFav)) candidates.push(wwwFav);
            if (!candidates.includes(apexFav)) candidates.push(apexFav);
          }
        }

        const resolved = await this.resolveIconCandidates({
          candidates: candidates.slice(0, 8),
          pageUrl: cleanUrl,
          ses,
          isEphemeral,
        });
        if (resolved?.dataUrl) {
          this.failedOriginUntil.delete(origin);
          return resolved.dataUrl;
        }

        if (!isEphemeral) {
          this.failedOriginUntil.set(origin, Date.now() + 10 * 60 * 1000);
        }
        return '';
      } catch (_err) {
        return '';
      } finally {
        if (!isEphemeral) {
          this.inFlightByOrigin.delete(dedupeKey);
        }
      }
    })();

    if (!isEphemeral) {
      this.inFlightByOrigin.set(dedupeKey, task);
    }
    return task;
  }

  /**
   * Synchronous/fast local pass: fill missing tab favicons from local SQLite favicon_cache
   * and Arc.app's Chromium Favicons DB, returning updated IDs + unresolved URLs for background fetch.
   */
  backfillStateFromLocalSources(state, { arcDir = this.arcDir, includeArcDb = true } = {}) {
    if (!state || typeof state !== 'object') {
      return { updated: [], unresolved: [] };
    }

    let arcReader = null;
    if (includeArcDb && arcDir && fs.existsSync(path.join(arcDir, 'User Data'))) {
      arcReader = new ArcFaviconReader(arcDir, this.nativeImage);
    }

    const updated = [];
    const unresolved = [];

    try {
      walkStateTabNodes(state, (item, ctx) => {
        const primaryUrl = normalizeComparablePageUrl(item.url || item.pinnedUrl);
        const fallbackUrl = normalizeComparablePageUrl(item.pinnedUrl);
        const targetUrl = primaryUrl || fallbackUrl;
        if (!targetUrl) return;

        // Keep genuine data: favicons; replace missing or external URLs if cached data URL exists locally
        const hasEmbeddedDataIcon =
          typeof item.favicon === 'string' && /^data:image\//i.test(item.favicon);
        if (hasEmbeddedDataIcon) return;

        let localDataUrl =
          this.getCachedFavicon(targetUrl) ||
          (fallbackUrl && fallbackUrl !== targetUrl ? this.getCachedFavicon(fallbackUrl) : '');

        if (!localDataUrl && arcReader) {
          const arcHit =
            arcReader.lookupUrl(targetUrl) ||
            (fallbackUrl && fallbackUrl !== targetUrl ? arcReader.lookupUrl(fallbackUrl) : null);
          if (arcHit?.dataUrl) {
            localDataUrl = arcHit.dataUrl;
            this.saveCachedFavicon(targetUrl, localDataUrl, arcHit.sourceUrl || 'arc-db');
          }
        }

        if (localDataUrl) {
          item.favicon = localDataUrl;
          if (item.id) {
            updated.push({ tabId: item.id, url: targetUrl, favicon: localDataUrl });
          }
        } else if (item.id && ctx.kind !== 'archived') {
          unresolved.push({
            tabId: item.id,
            url: targetUrl,
            profileId: ctx.profileId || 'work',
            kind: ctx.kind || 'today',
            isActiveSpace: Boolean(ctx.isActiveSpace),
          });
        }
      });
    } finally {
      if (arcReader) arcReader.close();
    }

    return { updated, unresolved };
  }

  /**
   * Polite rate-limited background resolver for tabs whose icons were absent in Arc & local cache.
   * Deduplicates by origin and prioritizes Favorites and active Space tabs first.
   */
  async resolveUnresolvedInBackground(
    unresolved = [],
    { state, concurrency = 4, onBatch } = {}
  ) {
    if (!Array.isArray(unresolved) || unresolved.length === 0 || this.stopped) {
      return [];
    }

    const priorityScore = (item) => {
      let s = 0;
      if (item.kind === 'favorite') s += 100;
      if (item.isActiveSpace) s += 50;
      if (item.kind === 'pinned') s += 20;
      return s;
    };

    const sorted = unresolved.slice().sort((a, b) => priorityScore(b) - priorityScore(a));
    const byOrigin = new Map();
    for (const item of sorted) {
      const origin = extractUrlOrigin(item.url);
      if (!origin) continue;
      if (!byOrigin.has(origin)) {
        byOrigin.set(origin, {
          origin,
          sampleUrl: item.url,
          profileId: item.profileId || 'work',
          items: [],
        });
      }
      byOrigin.get(origin).items.push(item);
    }

    const jobs = Array.from(byOrigin.values());
    const updatesAll = [];
    let cursor = 0;

    const worker = async () => {
      while (!this.stopped) {
        const idx = cursor++;
        if (idx >= jobs.length) break;
        const job = jobs[idx];
        const ses =
          typeof this.resolveSessionForProfile === 'function'
            ? this.resolveSessionForProfile(job.profileId)
            : null;
        const dataUrl = await this.resolveFaviconForUrl(job.sampleUrl, {
          ses,
          isEphemeral: false,
          allowNetwork: true,
        });
        if (!dataUrl || this.stopped) continue;

        const jobUpdates = [];
        const matchedTabIds = new Set(job.items.map((it) => it.tabId));
        if (state) {
          walkStateTabNodes(state, (node) => {
            if (!node || !node.id) return;
            const nodeOrigin = extractUrlOrigin(node.url || node.pinnedUrl);
            if (matchedTabIds.has(node.id) || (nodeOrigin && nodeOrigin === job.origin && !/^data:image\//i.test(node.favicon || ''))) {
              node.favicon = dataUrl;
              jobUpdates.push({ tabId: node.id, url: node.url || node.pinnedUrl || '', favicon: dataUrl });
            }
          });
        }
        if (jobUpdates.length > 0) {
          updatesAll.push(...jobUpdates);
          if (typeof onBatch === 'function') {
            try {
              onBatch(jobUpdates);
            } catch (_err) {}
          }
        }
      }
    };

    const workerCount = Math.min(Math.max(1, concurrency), jobs.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return updatesAll;
  }

  stop() {
    this.stopped = true;
  }
}

module.exports = {
  FaviconEngine,
  ArcFaviconReader,
  walkStateTabNodes,
  normalizeFaviconBufferToDataUrl,
  parseIconLinksFromHtml,
  detectImageMimeFromBuffer,
  extractBestPngFromIcoBuffer,
  rankIconCandidates,
  normalizeComparablePageUrl,
  extractUrlOrigin,
  isSafeFaviconUrl,
  DEFAULT_ARC_DIR,
};
