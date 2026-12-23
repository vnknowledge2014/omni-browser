// Copyright (c) 2026 Omni Browser Authors. All rights reserved.
// Universal Cross-Platform Browser Migrator
// Supports: Zen ("zend"), Google Chrome, Chromium, Mozilla Firefox, LibreWolf, Waterfox,
// Helium, Dia, Opera, Opera GX, Brave, Microsoft Edge, Vivaldi, Arc, Safari, and Netscape bookmarks.html.
// Uses built-in node:sqlite with WAL-safe temp copies and pure-JS mozLz40 decompression.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (_err) {
  DatabaseSync = null;
}

const MOZ_LZ4_MAGIC = Buffer.from([0x6d, 0x6f, 0x7a, 0x4c, 0x7a, 0x34, 0x30, 0x00]); // "mozLz40\0"
const MAX_MOZ_LZ4_BYTES = 64 * 1024 * 1024;
const WEBKIT_EPOCH_OFFSET_MS = 11644473600000;

const BROWSER_SPACE_THEMES = Object.freeze({
  zen: { primary: '#3A314F', secondary: '#1E1A2B', accent: '#F29C7E', mode: 'dark', icon: 'sparkles' },
  chrome: { primary: '#283B5B', secondary: '#162136', accent: '#67C3FF', mode: 'dark', icon: 'globe' },
  chromium: { primary: '#25395A', secondary: '#152035', accent: '#7CA8FF', mode: 'dark', icon: 'globe' },
  firefox: { primary: '#4D2F4E', secondary: '#24182A', accent: '#FF9466', mode: 'dark', icon: 'flame' },
  librewolf: { primary: '#203E4E', secondary: '#12222C', accent: '#56C8FF', mode: 'dark', icon: 'shield' },
  waterfox: { primary: '#243C54', secondary: '#132130', accent: '#68B8FF', mode: 'dark', icon: 'compass' },
  helium: { primary: '#2C3761', secondary: '#181E36', accent: '#8FA8FF', mode: 'dark', icon: 'sparkles' },
  dia: { primary: '#342E5C', secondary: '#1C1933', accent: '#A89BFF', mode: 'dark', icon: 'sparkles' },
  opera: { primary: '#562934', secondary: '#2A141A', accent: '#FF6B7A', mode: 'dark', icon: 'compass' },
  opera_gx: { primary: '#542138', secondary: '#27101B', accent: '#FA4D7A', mode: 'dark', icon: 'bolt' },
  brave: { primary: '#523526', secondary: '#261812', accent: '#FFA66B', mode: 'dark', icon: 'shield' },
  edge: { primary: '#1E4249', secondary: '#112529', accent: '#59E0C8', mode: 'dark', icon: 'compass' },
  vivaldi: { primary: '#542B30', secondary: '#291518', accent: '#FF7582', mode: 'dark', icon: 'layers' },
  arc: { primary: '#2F3B69', secondary: '#1C223B', accent: '#7D9CFF', mode: 'dark', icon: 'sparkles' },
  safari: { primary: '#243F5A', secondary: '#142333', accent: '#5AC8FA', mode: 'dark', icon: 'compass' },
  html: { primary: '#234442', secondary: '#142526', accent: '#63D7C6', mode: 'dark', icon: 'bookmark' },
});

function expandHome(relPath, homeDir = os.homedir()) {
  if (!relPath) return '';
  if (path.isAbsolute(relPath)) return relPath;
  return path.join(homeDir, relPath);
}

function getBrowserCatalog(env = {}) {
  const platform = env.platform || process.platform;
  const home = env.homeDir || os.homedir();
  const localAppData =
    env.localAppData ||
    process.env.LOCALAPPDATA ||
    path.join(home, 'AppData', 'Local');
  const appData =
    env.appData ||
    process.env.APPDATA ||
    path.join(home, 'AppData', 'Roaming');

  const p = (parts) => path.join(...parts);

  const catalog = [
    {
      id: 'zen',
      name: 'Zen Browser',
      aliases: ['zend', 'zen-browser'],
      engine: 'gecko',
      subtitle: 'Workspaces, Pinned Tabs, Bookmarks & History',
      roots:
        platform === 'darwin'
          ? [
              p([home, 'Library', 'Application Support', 'zen']),
              p([home, 'Library', 'Application Support', 'Zen']),
              p([home, '.zen']),
            ]
          : platform === 'win32'
            ? [p([appData, 'zen']), p([appData, 'Zen'])]
            : [
                p([home, '.config', 'zen']),
                p([home, '.zen']),
                p([home, '.var', 'app', 'app.zen_browser.zen', '.zen']),
                p([home, '.var', 'app', 'io.github.zen_browser.zen', '.zen']),
              ],
    },
    {
      id: 'chrome',
      name: 'Google Chrome',
      aliases: ['google-chrome'],
      engine: 'chromium',
      subtitle: 'Bookmarks, Folders & History',
      roots:
        platform === 'darwin'
          ? [p([home, 'Library', 'Application Support', 'Google', 'Chrome'])]
          : platform === 'win32'
            ? [p([localAppData, 'Google', 'Chrome', 'User Data'])]
            : [
                p([home, '.config', 'google-chrome']),
                p([home, '.var', 'app', 'com.google.Chrome', 'config', 'google-chrome']),
              ],
    },
    {
      id: 'firefox',
      name: 'Mozilla Firefox',
      aliases: ['ff'],
      engine: 'gecko',
      subtitle: 'Bookmarks, Toolbar & History',
      roots:
        platform === 'darwin'
          ? [p([home, 'Library', 'Application Support', 'Firefox'])]
          : platform === 'win32'
            ? [p([appData, 'Mozilla', 'Firefox'])]
            : [
                p([home, '.mozilla', 'firefox']),
                p([home, '.var', 'app', 'org.mozilla.firefox', '.mozilla', 'firefox']),
                p([home, 'snap', 'firefox', 'common', '.mozilla', 'firefox']),
              ],
    },
    {
      id: 'helium',
      name: 'Helium',
      aliases: ['net.imput.helium'],
      engine: 'chromium',
      subtitle: 'Bookmarks, Top Sites & History',
      roots:
        platform === 'darwin'
          ? [
              p([home, 'Library', 'Application Support', 'net.imput.helium']),
              p([home, 'Library', 'Application Support', 'Helium']),
            ]
          : platform === 'win32'
            ? [
                p([localAppData, 'net.imput.helium', 'User Data']),
                p([localAppData, 'Helium', 'User Data']),
              ]
            : [
                p([home, '.config', 'net.imput.helium']),
                p([home, '.config', 'helium']),
              ],
    },
    {
      id: 'dia',
      name: 'Dia',
      aliases: ['dia-browser'],
      engine: 'chromium',
      subtitle: 'Bookmarks, Pins & History',
      roots:
        platform === 'darwin'
          ? [
              p([home, 'Library', 'Application Support', 'Dia', 'User Data']),
              p([home, 'Library', 'Application Support', 'Dia']),
            ]
          : platform === 'win32'
            ? [p([localAppData, 'Dia', 'User Data'])]
            : [p([home, '.config', 'dia'])],
    },
    {
      id: 'opera',
      name: 'Opera',
      aliases: [],
      engine: 'chromium',
      singleProfileDir: true,
      subtitle: 'Bookmarks, Speed Dial & History',
      roots:
        platform === 'darwin'
          ? [p([home, 'Library', 'Application Support', 'com.operasoftware.Opera'])]
          : platform === 'win32'
            ? [p([appData, 'Opera Software', 'Opera Stable'])]
            : [
                p([home, '.config', 'opera']),
                p([home, '.var', 'app', 'com.opera.Opera', 'config', 'opera']),
                p([home, 'snap', 'opera', 'current', '.config', 'opera']),
              ],
    },
    {
      id: 'opera_gx',
      name: 'Opera GX',
      aliases: ['operagx'],
      engine: 'chromium',
      singleProfileDir: true,
      subtitle: 'Bookmarks & History',
      roots:
        platform === 'darwin'
          ? [p([home, 'Library', 'Application Support', 'com.operasoftware.OperaGX'])]
          : platform === 'win32'
            ? [p([appData, 'Opera Software', 'Opera GX Stable'])]
            : [p([home, '.config', 'opera-gx'])],
    },
    {
      id: 'brave',
      name: 'Brave',
      aliases: ['brave-browser'],
      engine: 'chromium',
      subtitle: 'Bookmarks, Folders & History',
      roots:
        platform === 'darwin'
          ? [p([home, 'Library', 'Application Support', 'BraveSoftware', 'Brave-Browser'])]
          : platform === 'win32'
            ? [p([localAppData, 'BraveSoftware', 'Brave-Browser', 'User Data'])]
            : [
                p([home, '.config', 'BraveSoftware', 'Brave-Browser']),
                p([home, '.var', 'app', 'com.brave.Browser', 'config', 'BraveSoftware', 'Brave-Browser']),
                p([home, 'snap', 'brave', 'current', '.config', 'BraveSoftware', 'Brave-Browser']),
              ],
    },
    {
      id: 'edge',
      name: 'Microsoft Edge',
      aliases: ['msedge'],
      engine: 'chromium',
      subtitle: 'Favorites & History',
      roots:
        platform === 'darwin'
          ? [p([home, 'Library', 'Application Support', 'Microsoft Edge'])]
          : platform === 'win32'
            ? [p([localAppData, 'Microsoft', 'Edge', 'User Data'])]
            : [
                p([home, '.config', 'microsoft-edge']),
                p([home, '.var', 'app', 'com.microsoft.Edge', 'config', 'microsoft-edge']),
              ],
    },
    {
      id: 'vivaldi',
      name: 'Vivaldi',
      aliases: [],
      engine: 'chromium',
      subtitle: 'Bookmarks & History',
      roots:
        platform === 'darwin'
          ? [p([home, 'Library', 'Application Support', 'Vivaldi'])]
          : platform === 'win32'
            ? [p([localAppData, 'Vivaldi', 'User Data'])]
            : [
                p([home, '.config', 'vivaldi']),
                p([home, '.var', 'app', 'com.vivaldi.Vivaldi', 'config', 'vivaldi']),
              ],
    },
    {
      id: 'chromium',
      name: 'Chromium',
      aliases: ['ungoogled-chromium'],
      engine: 'chromium',
      subtitle: 'Bookmarks, Folders & History',
      roots:
        platform === 'darwin'
          ? [p([home, 'Library', 'Application Support', 'Chromium'])]
          : platform === 'win32'
            ? [p([localAppData, 'Chromium', 'User Data'])]
            : [
                p([home, '.config', 'chromium']),
                p([home, '.var', 'app', 'org.chromium.Chromium', 'config', 'chromium']),
                p([home, 'snap', 'chromium', 'common', 'chromium']),
                p([home, '.var', 'app', 'io.github.ungoogled_software.ungoogled_chromium', 'config', 'chromium']),
              ],
    },
    {
      id: 'librewolf',
      name: 'LibreWolf',
      aliases: [],
      engine: 'gecko',
      subtitle: 'Bookmarks & History',
      roots:
        platform === 'darwin'
          ? [p([home, 'Library', 'Application Support', 'LibreWolf'])]
          : platform === 'win32'
            ? [p([appData, 'librewolf'])]
            : [
                p([home, '.librewolf']),
                p([home, '.var', 'app', 'io.gitlab.librewolf-community', '.librewolf']),
              ],
    },
    {
      id: 'waterfox',
      name: 'Waterfox',
      aliases: [],
      engine: 'gecko',
      subtitle: 'Bookmarks & History',
      roots:
        platform === 'darwin'
          ? [p([home, 'Library', 'Application Support', 'Waterfox'])]
          : platform === 'win32'
            ? [p([appData, 'Waterfox'])]
            : [
                p([home, '.waterfox']),
                p([home, '.var', 'app', 'net.waterfox.waterfox', '.waterfox']),
              ],
    },
    {
      id: 'arc',
      name: 'Arc',
      aliases: ['arc-browser'],
      engine: 'arc',
      subtitle: 'Spaces, Folders & Pinned Tabs',
      roots:
        platform === 'darwin'
          ? [p([home, 'Library', 'Application Support', 'Arc'])]
          : platform === 'win32'
            ? [p([localAppData, 'Packages', 'TheBrowserCompany.Arc_ttt1ap7aakyb4', 'LocalCache', 'Local', 'Arc'])]
            : [],
    },
    {
      id: 'safari',
      name: 'Safari',
      aliases: [],
      engine: 'safari',
      subtitle: 'Bookmarks, Favorites & Reading List',
      roots: platform === 'darwin' ? [p([home, 'Library', 'Safari'])] : [],
    },
  ];

  return catalog;
}

function isSafeHttpUrl(raw) {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (_err) {
    return false;
  }
}

function normalizeUrlKey(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    u.hash = '';
    const pathname = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '');
    return `${u.protocol}//${u.host.toLowerCase()}${pathname}${u.search}`;
  } catch (_err) {
    return String(raw || '').trim().toLowerCase();
  }
}

function fallbackTitleFromUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.hostname.replace(/^www\./i, '') || rawUrl;
  } catch (_err) {
    return String(rawUrl || 'Bookmark').slice(0, 80);
  }
}

function safeStatMtimeMs(filePath) {
  try {
    return fs.statSync(filePath).mtimeMs || 0;
  } catch (_err) {
    return 0;
  }
}

function safeExists(filePath) {
  try {
    return Boolean(filePath) && fs.existsSync(filePath);
  } catch (_err) {
    return false;
  }
}

function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .trim();
}

/**
 * Pure-JS Mozilla mozLz40\0 block decompressor (used by Zen/Firefox *.jsonlz4 files).
 * Also accepts an already-plain JSON buffer as a convenient fallback.
 */
function decodeMozLz4(inputBuf) {
  if (!Buffer.isBuffer(inputBuf)) {
    throw new Error('decodeMozLz4 expects a Buffer');
  }
  if (inputBuf.length === 0) return Buffer.alloc(0);

  // If file is already plain UTF-8 JSON (e.g. uncompressed session backup)
  const firstByte = inputBuf[0];
  if (firstByte === 0x7b || firstByte === 0x5b) {
    return inputBuf;
  }

  if (inputBuf.length < 12 || !inputBuf.subarray(0, 8).equals(MOZ_LZ4_MAGIC)) {
    throw new Error('Invalid mozLz40 header');
  }

  const expectedLen = inputBuf.readUInt32LE(8);
  if (expectedLen > MAX_MOZ_LZ4_BYTES) {
    throw new Error(`mozLz40 output exceeds safety cap (${expectedLen} bytes)`);
  }

  const out = Buffer.alloc(expectedLen);
  let ip = 12;
  let op = 0;

  while (ip < inputBuf.length && op < expectedLen) {
    const token = inputBuf[ip++];
    let litLen = token >>> 4;
    if (litLen === 15) {
      while (ip < inputBuf.length) {
        const b = inputBuf[ip++];
        litLen += b;
        if (b !== 255) break;
      }
    }

    if (litLen > 0) {
      const copyLen = Math.min(litLen, inputBuf.length - ip, expectedLen - op);
      inputBuf.copy(out, op, ip, ip + copyLen);
      ip += litLen;
      op += copyLen;
    }

    if (ip >= inputBuf.length || op >= expectedLen) break;
    if (ip + 2 > inputBuf.length) break;

    const offset = inputBuf[ip] | (inputBuf[ip + 1] << 8);
    ip += 2;
    if (offset === 0 || offset > op) {
      throw new Error(`Invalid LZ4 back-reference offset (${offset} at out=${op})`);
    }

    let matchLen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      while (ip < inputBuf.length) {
        const b = inputBuf[ip++];
        matchLen += b;
        if (b !== 255) break;
      }
    }

    // Byte-by-byte copy handles overlapping RLE patterns accurately
    let matchPos = op - offset;
    const endOp = Math.min(expectedLen, op + matchLen);
    while (op < endOp) {
      out[op++] = out[matchPos++];
    }
  }

  return op === expectedLen ? out : out.subarray(0, op);
}

/**
 * Pure-JS mozLz40\0 encoder (handy for unit tests and round-trip verification).
 */
function encodeMozLz4Uncompressed(jsonOrBuf) {
  const src = Buffer.isBuffer(jsonOrBuf) ? jsonOrBuf : Buffer.from(String(jsonOrBuf || ''), 'utf8');
  const header = Buffer.alloc(12);
  MOZ_LZ4_MAGIC.copy(header, 0);
  header.writeUInt32LE(src.length, 8);
  const chunks = [header];
  let rem = src.length;
  if (rem === 0) return header;

  const firstLen = Math.min(15, rem);
  chunks.push(Buffer.from([firstLen << 4]));
  if (rem >= 15) {
    let extra = rem - 15;
    while (extra >= 255) {
      chunks.push(Buffer.from([255]));
      extra -= 255;
    }
    chunks.push(Buffer.from([extra]));
  }
  chunks.push(src);
  return Buffer.concat(chunks);
}

/**
 * WAL-safe SQLite reader: copies db + -wal/-shm/-journal to an isolated temp dir
 * before opening with built-in node:sqlite, then cleans up in finally.
 */
function withSqliteCopy(dbPath, fn) {
  if (!DatabaseSync || !safeExists(dbPath)) return null;
  let tmpDir = '';
  let db = null;
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-browser-import-'));
    const baseName = path.basename(dbPath);
    const tmpDb = path.join(tmpDir, baseName);
    fs.copyFileSync(dbPath, tmpDb);
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const sibling = `${dbPath}${suffix}`;
      if (safeExists(sibling)) {
        try {
          fs.copyFileSync(sibling, `${tmpDb}${suffix}`);
        } catch (_err) {}
      }
    }
    // Open isolated temp copy read-write so SQLite can cleanly recover uncommitted WAL frames
    db = new DatabaseSync(tmpDb);
    return fn(db);
  } catch (_err) {
    return null;
  } finally {
    try {
      if (db && typeof db.close === 'function') db.close();
    } catch (_err) {}
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch (_err) {}
    }
  }
}

function parseProfilesIni(rootDir) {
  const iniPath = path.join(rootDir, 'profiles.ini');
  const out = [];
  if (!safeExists(iniPath)) return out;
  let text = '';
  try {
    text = fs.readFileSync(iniPath, 'utf8');
  } catch (_err) {
    return out;
  }

  let current = null;
  const pushCurrent = () => {
    if (!current || !current.Path) return;
    const isRel = String(current.IsRelative ?? '1') !== '0';
    const profileDir = isRel ? path.resolve(rootDir, current.Path) : current.Path;
    out.push({
      id: path.basename(profileDir) || current.Name || 'default',
      name: current.Name || path.basename(profileDir) || 'Default',
      path: profileDir,
      isDefault: String(current.Default || '') === '1',
    });
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const secMatch = line.match(/^\[(.+)\]$/);
    if (secMatch) {
      pushCurrent();
      current = secMatch[1].startsWith('Profile') ? { _section: secMatch[1] } : null;
      continue;
    }
    if (!current) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx > 0) {
      const k = line.slice(0, eqIdx).trim();
      const v = line.slice(eqIdx + 1).trim();
      current[k] = v;
    }
  }
  pushCurrent();
  return out;
}

function discoverGeckoProfiles(rootDir) {
  const foundByPath = new Map();

  for (const p of parseProfilesIni(rootDir)) {
    const placesPath = path.join(p.path, 'places.sqlite');
    const zenSessions = path.join(p.path, 'zen-sessions.jsonlz4');
    if (safeExists(placesPath) || safeExists(zenSessions)) {
      foundByPath.set(p.path, {
        id: p.id,
        name: p.name,
        path: p.path,
        isDefault: p.isDefault,
        lastModifiedMs: Math.max(safeStatMtimeMs(placesPath), safeStatMtimeMs(zenSessions)),
        hasBookmarks: safeExists(placesPath),
        hasHistory: safeExists(placesPath),
        hasZenSessions: safeExists(zenSessions),
      });
    }
  }

  // Fallback scan: detect direct subdirectories or Profiles/* containing places.sqlite
  const scanDirs = [rootDir, path.join(rootDir, 'Profiles')];
  for (const scanDir of scanDirs) {
    if (!safeExists(scanDir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(scanDir, { withFileTypes: true });
    } catch (_err) {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const candidate = path.join(scanDir, ent.name);
      if (foundByPath.has(candidate)) continue;
      const placesPath = path.join(candidate, 'places.sqlite');
      const zenSessions = path.join(candidate, 'zen-sessions.jsonlz4');
      if (safeExists(placesPath) || safeExists(zenSessions)) {
        foundByPath.set(candidate, {
          id: ent.name,
          name: ent.name.replace(/^[a-z0-9]{8}\./i, '') || ent.name,
          path: candidate,
          isDefault: /default/i.test(ent.name),
          lastModifiedMs: Math.max(safeStatMtimeMs(placesPath), safeStatMtimeMs(zenSessions)),
          hasBookmarks: safeExists(placesPath),
          hasHistory: safeExists(placesPath),
          hasZenSessions: safeExists(zenSessions),
        });
      }
    }
  }

  return Array.from(foundByPath.values()).sort((a, b) => {
    if (b.lastModifiedMs !== a.lastModifiedMs) return b.lastModifiedMs - a.lastModifiedMs;
    return (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0);
  });
}

function discoverChromiumProfiles(rootDir, { singleProfileDir = false } = {}) {
  if (!safeExists(rootDir)) return [];

  if (singleProfileDir) {
    const bmPath = path.join(rootDir, 'Bookmarks');
    const histPath = path.join(rootDir, 'History');
    const prefPath = path.join(rootDir, 'Preferences');
    if (safeExists(bmPath) || safeExists(histPath) || safeExists(prefPath)) {
      return [
        {
          id: 'Default',
          name: 'Default',
          path: rootDir,
          isDefault: true,
          lastModifiedMs: Math.max(
            safeStatMtimeMs(bmPath),
            safeStatMtimeMs(histPath),
            safeStatMtimeMs(prefPath)
          ),
          hasBookmarks: safeExists(bmPath),
          hasHistory: safeExists(histPath),
        },
      ];
    }
    return [];
  }

  const infoCache = {};
  const localStatePath = path.join(rootDir, 'Local State');
  if (safeExists(localStatePath)) {
    try {
      const ls = JSON.parse(fs.readFileSync(localStatePath, 'utf8'));
      Object.assign(infoCache, ls?.profile?.info_cache || {});
    } catch (_err) {}
  }

  const found = [];
  const seen = new Set();
  const tryAddProfile = (dirName) => {
    const profDir = path.join(rootDir, dirName);
    if (seen.has(profDir) || !safeExists(profDir)) return;
    const bmPath = path.join(profDir, 'Bookmarks');
    const histPath = path.join(profDir, 'History');
    const prefPath = path.join(profDir, 'Preferences');
    if (!safeExists(bmPath) && !safeExists(histPath) && !safeExists(prefPath)) return;
    seen.add(profDir);
    const meta = infoCache[dirName] || {};
    found.push({
      id: dirName,
      name: String(meta.name || meta.shortcut_name || dirName).trim() || dirName,
      path: profDir,
      isDefault: dirName === 'Default',
      lastModifiedMs: Math.max(
        safeStatMtimeMs(bmPath),
        safeStatMtimeMs(histPath),
        safeStatMtimeMs(prefPath)
      ),
      hasBookmarks: safeExists(bmPath),
      hasHistory: safeExists(histPath),
    });
  };

  for (const key of Object.keys(infoCache)) {
    tryAddProfile(key);
  }
  tryAddProfile('Default');

  try {
    const entries = fs.readdirSync(rootDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (ent.name === 'Default' || /^Profile \d+$/i.test(ent.name)) {
        tryAddProfile(ent.name);
      }
    }
  } catch (_err) {}

  return found.sort((a, b) => {
    if (b.lastModifiedMs !== a.lastModifiedMs) return b.lastModifiedMs - a.lastModifiedMs;
    return (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0);
  });
}

/**
 * Auto-detect installed browsers & profiles on the current OS (sorted by MRU).
 */
function detectInstalledBrowsers(options = {}) {
  const catalog = getBrowserCatalog(options);
  const results = [];

  for (const spec of catalog) {
    const profiles = [];
    const seenPaths = new Set();

    for (const rootDir of spec.roots) {
      if (!safeExists(rootDir)) continue;
      let discovered = [];
      if (spec.engine === 'gecko') {
        discovered = discoverGeckoProfiles(rootDir);
      } else if (spec.engine === 'chromium') {
        discovered = discoverChromiumProfiles(rootDir, {
          singleProfileDir: Boolean(spec.singleProfileDir),
        });
      } else if (spec.engine === 'arc') {
        const sidebarJson = path.join(rootDir, 'StorableSidebar.json');
        if (safeExists(sidebarJson)) {
          discovered = [
            {
              id: 'Default',
              name: 'Arc Spaces',
              path: rootDir,
              isDefault: true,
              lastModifiedMs: safeStatMtimeMs(sidebarJson),
              hasBookmarks: true,
              hasHistory: safeExists(path.join(rootDir, 'User Data', 'Default', 'History')),
            },
          ];
        }
      } else if (spec.engine === 'safari') {
        const bmPlist = path.join(rootDir, 'Bookmarks.plist');
        const histDb = path.join(rootDir, 'History.db');
        if (safeExists(bmPlist) || safeExists(histDb)) {
          discovered = [
            {
              id: 'Default',
              name: 'Safari',
              path: rootDir,
              isDefault: true,
              lastModifiedMs: Math.max(safeStatMtimeMs(bmPlist), safeStatMtimeMs(histDb)),
              hasBookmarks: safeExists(bmPlist),
              hasHistory: safeExists(histDb),
            },
          ];
        }
      }

      for (const prof of discovered) {
        if (seenPaths.has(prof.path)) continue;
        seenPaths.add(prof.path);
        profiles.push(prof);
      }
    }

    const lastModifiedMs = profiles.reduce((acc, p) => Math.max(acc, p.lastModifiedMs || 0), 0);
    results.push({
      id: spec.id,
      name: spec.name,
      aliases: spec.aliases,
      engine: spec.engine,
      subtitle: spec.subtitle,
      detected: profiles.length > 0,
      lastModifiedMs,
      profiles,
      defaultProfileId: profiles[0]?.id || '',
    });
  }

  // Sort detected browsers first by MRU (just like Zen Browser's ZenWelcome.mjs), then curated order
  const detectedBrowsers = results
    .filter((b) => b.detected)
    .sort((a, b) => (b.lastModifiedMs || 0) - (a.lastModifiedMs || 0));
  const undetectedBrowsers = results.filter((b) => !b.detected);
  return [...detectedBrowsers, ...undetectedBrowsers];
}

function importChromiumProfile(profileDir, { includeBookmarks = true, includeHistory = true } = {}) {
  const favorites = [];
  const folders = [];
  const rootPins = [];
  const history = [];
  const seenUrlKeys = new Set();

  if (includeBookmarks) {
    const bmPath = path.join(profileDir, 'Bookmarks');
    if (safeExists(bmPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(bmPath, 'utf8'));
        const roots = parsed?.roots || {};

        const walkFolder = (node, folderTitle, isBarRoot = false) => {
          if (!node || typeof node !== 'object') return;
          const children = Array.isArray(node.children) ? node.children : [];
          const directItems = [];

          for (const child of children) {
            if (!child || typeof child !== 'object') continue;
            if (child.type === 'url' && isSafeHttpUrl(child.url)) {
              const key = normalizeUrlKey(child.url);
              if (seenUrlKeys.has(key)) continue;
              seenUrlKeys.add(key);
              const item = {
                title: String(child.name || fallbackTitleFromUrl(child.url)).trim().slice(0, 120),
                url: child.url.trim(),
              };
              if (isBarRoot && favorites.length < 8) {
                favorites.push(item);
              } else {
                directItems.push(item);
              }
            } else if (child.type === 'folder') {
              walkFolder(child, String(child.name || 'Imported Folder').trim().slice(0, 80), false);
            }
          }

          if (directItems.length > 0) {
            if (folderTitle) {
              folders.push({ title: folderTitle, items: directItems });
            } else {
              rootPins.push(...directItems);
            }
          }
        };

        if (roots.bookmark_bar) walkFolder(roots.bookmark_bar, '', true);
        if (roots.other) walkFolder(roots.other, 'Other Bookmarks', false);
        if (roots.synced) walkFolder(roots.synced, 'Synced Bookmarks', false);
      } catch (_err) {}
    }

    // Also inspect Preferences for startup_urls when present
    const prefPath = path.join(profileDir, 'Preferences');
    if (safeExists(prefPath)) {
      try {
        const prefs = JSON.parse(fs.readFileSync(prefPath, 'utf8'));
        const startupUrls = prefs?.session?.startup_urls;
        if (Array.isArray(startupUrls)) {
          for (const u of startupUrls) {
            if (!isSafeHttpUrl(u)) continue;
            const key = normalizeUrlKey(u);
            if (seenUrlKeys.has(key)) continue;
            seenUrlKeys.add(key);
            rootPins.push({ title: fallbackTitleFromUrl(u), url: u.trim() });
          }
        }
      } catch (_err) {}
    }
  }

  const histPath = path.join(profileDir, 'History');
  const histRows = withSqliteCopy(histPath, (db) => {
    try {
      // Chromium WebKit microsecond timestamps (~1.34e16) exceed JS Number.MAX_SAFE_INTEGER (9.0e15);
      // divide to milliseconds inside SQLite so node:sqlite never throws ERR_OUT_OF_RANGE.
      const stmt = db.prepare(
        `SELECT url, title, visit_count, CAST(COALESCE(last_visit_time, 0) / 1000 AS INTEGER) AS last_visit_ms
         FROM urls
         WHERE url LIKE 'http%'
         ORDER BY last_visit_time DESC
         LIMIT 300`
      );
      return stmt.all();
    } catch (_err) {
      return [];
    }
  });

  if (Array.isArray(histRows)) {
    const seenHist = new Set();
    for (const row of histRows) {
      if (!isSafeHttpUrl(row?.url)) continue;
      const key = normalizeUrlKey(row.url);
      if (seenHist.has(key)) continue;
      seenHist.add(key);
      const rawMs = Number(row.last_visit_ms || 0);
      const visitedAt =
        rawMs > WEBKIT_EPOCH_OFFSET_MS ? Math.max(0, rawMs - WEBKIT_EPOCH_OFFSET_MS) : Date.now();
      history.push({
        url: String(row.url).trim(),
        title: String(row.title || fallbackTitleFromUrl(row.url)).trim().slice(0, 140),
        visitCount: Number(row.visit_count || 1),
        visitedAt,
      });
    }
  }

  // Fallback for profiles like Helium where History exists before any Bookmarks file was created
  if (
    includeBookmarks &&
    favorites.length === 0 &&
    folders.length === 0 &&
    rootPins.length === 0 &&
    history.length > 0
  ) {
    const topSites = [...history]
      .sort((a, b) => (b.visitCount - a.visitCount) || (b.visitedAt - a.visitedAt))
      .slice(0, 12);
    const seenOrigins = new Set();
    const topItems = [];
    for (const site of topSites) {
      let originKey = site.url;
      try {
        originKey = new URL(site.url).origin;
      } catch (_err) {}
      if (seenOrigins.has(originKey)) continue;
      seenOrigins.add(originKey);
      topItems.push({ title: site.title || fallbackTitleFromUrl(site.url), url: site.url });
      if (topItems.length >= 8) break;
    }
    if (topItems.length > 0) {
      favorites.push(...topItems.slice(0, 4));
      if (topItems.length > 4) {
        folders.push({ title: 'Most Visited', items: topItems.slice(4) });
      }
    }
  }

  return {
    favorites,
    folders,
    rootPins,
    history: includeHistory ? history : [],
    workspaces: [],
  };
}

function extractZenSessionItems(profileDir) {
  const favorites = [];
  const rootPins = [];
  const workspaces = [];
  const seenUrls = new Set();

  const tryCollectUrl = (url, title, target) => {
    if (!isSafeHttpUrl(url)) return;
    const key = normalizeUrlKey(url);
    if (seenUrls.has(key)) return;
    seenUrls.add(key);
    target.push({
      title: String(title || fallbackTitleFromUrl(url)).trim().slice(0, 120),
      url: url.trim(),
    });
  };

  for (const fileName of ['zen-sessions.jsonlz4', 'zen-live-folders.jsonlz4']) {
    const fullPath = path.join(profileDir, fileName);
    if (!safeExists(fullPath)) continue;
    try {
      const rawBuf = fs.readFileSync(fullPath);
      const decoded = decodeMozLz4(rawBuf);
      const json = JSON.parse(decoded.toString('utf8'));

      const spaceList = json?.spaces || json?.workspaces || [];
      if (Array.isArray(spaceList)) {
        for (const sp of spaceList) {
          if (sp?.name) workspaces.push(String(sp.name).trim().slice(0, 48));
        }
      }

      const tabBuckets = [
        ...(Array.isArray(json?.tabs) ? json.tabs : []),
        ...(Array.isArray(json?.pinnedTabs) ? json.pinnedTabs : []),
        ...(Array.isArray(json?.essentials) ? json.essentials : []),
      ];
      for (const t of tabBuckets) {
        if (!t || typeof t !== 'object') continue;
        const entries = Array.isArray(t.entries) ? t.entries : [];
        const activeIdx = Math.max(0, Math.min(entries.length - 1, (Number(t.index) || entries.length) - 1));
        const activeEntry = entries[activeIdx] || entries[entries.length - 1];
        const url = t.url || activeEntry?.url || '';
        const title = t.title || activeEntry?.title || '';
        const isEssential = Boolean(t.zenEssential || t.isEssential);
        if (isEssential && favorites.length < 8) {
          tryCollectUrl(url, title, favorites);
        } else {
          tryCollectUrl(url, title, rootPins);
        }
      }
    } catch (_err) {}
  }

  return { favorites, rootPins, workspaces };
}

function importGeckoProfile(profileDir, { includeBookmarks = true, includeHistory = true, isZen = false } = {}) {
  const favorites = [];
  const folders = [];
  const rootPins = [];
  const history = [];
  let workspaces = [];
  const seenUrlKeys = new Set();

  if (includeBookmarks && isZen) {
    const zenData = extractZenSessionItems(profileDir);
    workspaces = zenData.workspaces;
    for (const item of zenData.favorites) {
      seenUrlKeys.add(normalizeUrlKey(item.url));
      favorites.push(item);
    }
    for (const item of zenData.rootPins) {
      seenUrlKeys.add(normalizeUrlKey(item.url));
      rootPins.push(item);
    }
  }

  const placesPath = path.join(profileDir, 'places.sqlite');
  const dbResult = withSqliteCopy(placesPath, (db) => {
    let bmRows = [];
    let histRows = [];
    if (includeBookmarks) {
      try {
        bmRows = db
          .prepare(
            `SELECT b.id, b.type, b.parent, b.position, b.title, b.guid, p.url
             FROM moz_bookmarks b
             LEFT JOIN moz_places p ON b.fk = p.id
             ORDER BY b.parent ASC, b.position ASC`
          )
          .all();
      } catch (_err) {
        bmRows = [];
      }
    }
    if (includeHistory) {
      try {
        histRows = db
          .prepare(
            `SELECT url, title, visit_count, CAST(COALESCE(last_visit_date, 0) / 1000 AS INTEGER) AS last_visit_ms
             FROM moz_places
             WHERE url LIKE 'http%' AND COALESCE(hidden, 0) = 0
             ORDER BY COALESCE(last_visit_date, 0) DESC
             LIMIT 300`
          )
          .all();
      } catch (_err) {
        histRows = [];
      }
    }
    return { bmRows, histRows };
  });

  if (dbResult && includeBookmarks && Array.isArray(dbResult.bmRows)) {
    const byId = new Map();
    const childrenByParent = new Map();
    for (const row of dbResult.bmRows) {
      byId.set(row.id, row);
      if (!childrenByParent.has(row.parent)) childrenByParent.set(row.parent, []);
      childrenByParent.get(row.parent).push(row);
    }

    let toolbarId = null;
    for (const row of dbResult.bmRows) {
      if (row.guid === 'toolbar_____' || row.title === 'toolbar') {
        toolbarId = row.id;
        break;
      }
    }

    const ignoredSystemGuids = new Set(['root________', 'tags________', 'mobile______']);
    const visitedFolders = new Set();

    const walkGeckoFolder = (folderId, folderTitle, isToolbarRoot = false) => {
      if (visitedFolders.has(folderId)) return;
      visitedFolders.add(folderId);
      const kids = childrenByParent.get(folderId) || [];
      const directItems = [];

      for (const child of kids) {
        if (child.guid && ignoredSystemGuids.has(child.guid)) continue;
        if (Number(child.type) === 1 && isSafeHttpUrl(child.url)) {
          const key = normalizeUrlKey(child.url);
          if (seenUrlKeys.has(key)) continue;
          seenUrlKeys.add(key);
          const item = {
            title: String(child.title || fallbackTitleFromUrl(child.url)).trim().slice(0, 120),
            url: String(child.url).trim(),
          };
          if (isToolbarRoot && favorites.length < 8) {
            favorites.push(item);
          } else {
            directItems.push(item);
          }
        } else if (Number(child.type) === 2) {
          const subTitle = String(child.title || '').trim();
          const niceTitle =
            subTitle === 'menu'
              ? 'Bookmarks Menu'
              : subTitle === 'unfiled'
                ? 'Other Bookmarks'
                : subTitle === 'toolbar'
                  ? ''
                  : subTitle || 'Imported Folder';
          walkGeckoFolder(child.id, niceTitle, child.id === toolbarId);
        }
      }

      if (directItems.length > 0) {
        if (folderTitle) {
          folders.push({ title: folderTitle.slice(0, 80), items: directItems });
        } else {
          rootPins.push(...directItems);
        }
      }
    };

    // Walk toolbar first so top bookmarks populate Favorites cleanly
    if (toolbarId != null) {
      walkGeckoFolder(toolbarId, '', true);
    }
    const rootChildren = childrenByParent.get(1) || [];
    for (const rc of rootChildren) {
      if (rc.id === toolbarId || ignoredSystemGuids.has(rc.guid)) continue;
      const niceTitle =
        rc.title === 'menu'
          ? 'Bookmarks Menu'
          : rc.title === 'unfiled'
            ? 'Other Bookmarks'
            : String(rc.title || '').trim();
      walkGeckoFolder(rc.id, niceTitle, false);
    }
  }

  if (dbResult && includeHistory && Array.isArray(dbResult.histRows)) {
    const seenHist = new Set();
    for (const row of dbResult.histRows) {
      if (!isSafeHttpUrl(row?.url)) continue;
      const key = normalizeUrlKey(row.url);
      if (seenHist.has(key)) continue;
      seenHist.add(key);
      const rawMs = Number(row.last_visit_ms || 0);
      history.push({
        url: String(row.url).trim(),
        title: String(row.title || fallbackTitleFromUrl(row.url)).trim().slice(0, 140),
        visitCount: Number(row.visit_count || 1),
        visitedAt: rawMs > 0 ? rawMs : Date.now(),
      });
    }
  }

  return { favorites, folders, rootPins, history, workspaces };
}

function importSafariProfile(safariDir, { includeBookmarks = true, includeHistory = true } = {}) {
  const favorites = [];
  const folders = [];
  const rootPins = [];
  const history = [];
  const seenUrlKeys = new Set();

  if (includeBookmarks) {
    const plistPath = path.join(safariDir, 'Bookmarks.plist');
    if (safeExists(plistPath)) {
      let jsonStr = '';
      try {
        if (process.platform === 'darwin') {
          jsonStr = execFileSync('plutil', ['-convert', 'json', '-o', '-', plistPath], {
            encoding: 'utf8',
            timeout: 4000,
          });
        } else {
          jsonStr = fs.readFileSync(plistPath, 'utf8');
        }
      } catch (err) {
        if (/EPERM|EACCES|Operation not permitted/i.test(String(err?.message || err?.stderr || ''))) {
          throw new Error(
            'macOS Full Disk Access is required to read Safari directly, or export Safari Bookmarks as HTML and use "Import HTML…".'
          );
        }
      }

      if (jsonStr && jsonStr.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(jsonStr);
          const walkSafari = (node, folderTitle, isFavBar = false) => {
            if (!node || typeof node !== 'object') return;
            const kids = Array.isArray(node.Children) ? node.Children : [];
            const direct = [];
            for (const child of kids) {
              if (!child) continue;
              if (child.WebBookmarkType === 'WebBookmarkTypeLeaf' && isSafeHttpUrl(child.URLString)) {
                const key = normalizeUrlKey(child.URLString);
                if (seenUrlKeys.has(key)) continue;
                seenUrlKeys.add(key);
                const item = {
                  title: String(child?.URIDictionary?.title || fallbackTitleFromUrl(child.URLString))
                    .trim()
                    .slice(0, 120),
                  url: child.URLString.trim(),
                };
                if (isFavBar && favorites.length < 8) favorites.push(item);
                else direct.push(item);
              } else if (child.WebBookmarkType === 'WebBookmarkTypeList') {
                const title = String(child.Title || '').trim();
                const fav = title === 'BookmarksBar';
                walkSafari(child, fav ? '' : title === 'BookmarksMenu' ? 'Safari Menu' : title, fav);
              }
            }
            if (direct.length > 0) {
              if (folderTitle) folders.push({ title: folderTitle.slice(0, 80), items: direct });
              else rootPins.push(...direct);
            }
          };
          walkSafari(parsed, '', false);
        } catch (_err) {}
      }
    }
  }

  if (includeHistory) {
    const histDb = path.join(safariDir, 'History.db');
    const rows = withSqliteCopy(histDb, (db) => {
      try {
        return db
          .prepare(
            `SELECT hi.url, hv.title, hi.visit_count, hv.visit_time
             FROM history_items hi
             LEFT JOIN history_visits hv ON hv.history_item = hi.id
             WHERE hi.url LIKE 'http%'
             ORDER BY hv.visit_time DESC
             LIMIT 300`
          )
          .all();
      } catch (_err) {
        return [];
      }
    });
    if (Array.isArray(rows)) {
      const seenHist = new Set();
      for (const row of rows) {
        if (!isSafeHttpUrl(row?.url)) continue;
        const key = normalizeUrlKey(row.url);
        if (seenHist.has(key)) continue;
        seenHist.add(key);
        // Safari CoreData epoch starts 2001-01-01T00:00:00Z (978307200s)
        const visitSec = Number(row.visit_time || 0);
        const visitedAt = visitSec > 0 ? Math.floor((visitSec + 978307200) * 1000) : Date.now();
        history.push({
          url: String(row.url).trim(),
          title: String(row.title || fallbackTitleFromUrl(row.url)).trim().slice(0, 140),
          visitCount: Number(row.visit_count || 1),
          visitedAt,
        });
      }
    }
  }

  return { favorites, folders, rootPins, history, workspaces: [] };
}

/**
 * Parse standard Netscape bookmarks.html exported from any browser.
 */
function parseNetscapeBookmarksHtml(htmlText) {
  const favorites = [];
  const foldersMap = new Map();
  const rootPins = [];
  const seenUrlKeys = new Set();
  const folderStack = [];
  let pendingFolder = null;

  const tokenRegex = /<(\/?)(dl|h3|a)\b([^>]*)>([\s\S]*?)(?=<\/?(?:dl|h3|a|dt|p|dd)\b|$)/gi;
  let match;
  while ((match = tokenRegex.exec(String(htmlText || ''))) !== null) {
    const isClose = match[1] === '/';
    const tag = match[2].toLowerCase();
    const attrs = match[3] || '';
    const inner = match[4] || '';

    if (tag === 'h3' && !isClose) {
      const title = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ''));
      const isToolbar = /PERSONAL_TOOLBAR_FOLDER\s*=\s*"?true"?/i.test(attrs);
      pendingFolder = { title: title || 'Bookmarks', isToolbar };
    } else if (tag === 'dl' && !isClose) {
      if (pendingFolder) {
        folderStack.push(pendingFolder);
        pendingFolder = null;
      } else {
        folderStack.push({ title: '', isToolbar: false });
      }
    } else if (tag === 'dl' && isClose) {
      if (folderStack.length > 0) folderStack.pop();
    } else if (tag === 'a' && !isClose) {
      const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const rawUrl = decodeHtmlEntities(hrefMatch?.[1] || hrefMatch?.[2] || hrefMatch?.[3] || '');
      if (!isSafeHttpUrl(rawUrl)) continue;
      const key = normalizeUrlKey(rawUrl);
      if (seenUrlKeys.has(key)) continue;
      seenUrlKeys.add(key);
      const title =
        decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')) || fallbackTitleFromUrl(rawUrl);
      const item = { title: title.slice(0, 120), url: rawUrl.trim() };

      const curFolder = folderStack[folderStack.length - 1] || null;
      if (curFolder?.isToolbar && favorites.length < 8) {
        favorites.push(item);
      } else if (curFolder?.title && !/^(bookmarks|bookmarks bar|bookmarks menu)$/i.test(curFolder.title)) {
        if (!foldersMap.has(curFolder.title)) foldersMap.set(curFolder.title, []);
        foldersMap.get(curFolder.title).push(item);
      } else if (favorites.length < 6 && (!curFolder || !curFolder.title)) {
        favorites.push(item);
      } else {
        rootPins.push(item);
      }
    }
  }

  const folders = Array.from(foldersMap.entries()).map(([title, items]) => ({ title, items }));
  return { favorites, folders, rootPins, history: [], workspaces: [] };
}

function resolveBrowserSpec(browserId, options = {}) {
  const clean = String(browserId || '').trim().toLowerCase();
  const detected = detectInstalledBrowsers(options);
  return (
    detected.find((b) => b.id === clean || (b.aliases || []).includes(clean)) || null
  );
}

/**
 * Import data from a detected browser profile OR an explicit path / bookmarks.html file.
 */
function importFromBrowser({
  browserId,
  profileId = '',
  profilePath = '',
  htmlFilePath = '',
  htmlContent = '',
  includeBookmarks = true,
  includeHistory = true,
  detectOptions = {},
} = {}) {
  const cleanId = String(browserId || '').trim().toLowerCase();

  if (cleanId === 'html' || htmlFilePath || htmlContent) {
    let content = String(htmlContent || '');
    if (!content && htmlFilePath) {
      if (!safeExists(htmlFilePath)) {
        return { ok: false, error: `Bookmarks file not found: ${htmlFilePath}` };
      }
      content = fs.readFileSync(htmlFilePath, 'utf8');
    }
    if (!content.trim()) {
      return { ok: false, error: 'Selected bookmarks HTML file is empty.' };
    }
    const data = parseNetscapeBookmarksHtml(content);
    return {
      ok: true,
      browserId: 'html',
      browserName: 'Bookmarks HTML',
      profileId: htmlFilePath ? path.basename(htmlFilePath) : 'bookmarks.html',
      profileName: htmlFilePath ? path.basename(htmlFilePath) : 'Bookmarks File',
      data,
    };
  }

  const spec = resolveBrowserSpec(cleanId, detectOptions);
  if (!spec) {
    return { ok: false, error: `Unsupported browser: ${browserId || 'unknown'}` };
  }

  let selectedProfile = null;
  if (profilePath && safeExists(profilePath)) {
    selectedProfile = {
      id: profileId || path.basename(profilePath),
      name: profileId || path.basename(profilePath),
      path: profilePath,
    };
  } else if (spec.profiles.length > 0) {
    selectedProfile =
      spec.profiles.find((p) => p.id === profileId || p.name === profileId) || spec.profiles[0];
  }

  if (!selectedProfile) {
    return {
      ok: false,
      error: `${spec.name} profile not found on this device. You can export bookmarks as HTML and use "Import HTML…".`,
    };
  }

  let data;
  if (spec.engine === 'gecko') {
    data = importGeckoProfile(selectedProfile.path, {
      includeBookmarks,
      includeHistory,
      isZen: spec.id === 'zen',
    });
  } else if (spec.engine === 'chromium') {
    data = importChromiumProfile(selectedProfile.path, {
      includeBookmarks,
      includeHistory,
    });
  } else if (spec.engine === 'safari') {
    data = importSafariProfile(selectedProfile.path, {
      includeBookmarks,
      includeHistory,
    });
  } else {
    return {
      ok: false,
      error: `Use Arc Sync for ${spec.name} Spaces import.`,
    };
  }

  return {
    ok: true,
    browserId: spec.id,
    browserName: spec.name,
    profileId: selectedProfile.id,
    profileName: selectedProfile.name,
    data,
  };
}

function makeImportId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Pure merge of imported browser data into Omni Browser persistedState (zero destructive overwrites).
 */
function mergeBrowserImportIntoState(currentState, importPayload, options = {}) {
  const state = JSON.parse(JSON.stringify(currentState || {}));
  state.spaces = Array.isArray(state.spaces) ? state.spaces : [];
  state.history = Array.isArray(state.history) ? state.history : [];

  const browserId = String(importPayload?.browserId || 'imported').toLowerCase();
  const browserName = String(importPayload?.browserName || 'Imported').trim();
  const profileId = String(importPayload?.profileId || 'default').trim();
  const profileName = String(importPayload?.profileName || 'Default').trim();
  const data = importPayload?.data || {};

  const createDedicatedSpace = options.createDedicatedSpace !== false;
  const includeBookmarks = options.includeBookmarks !== false;
  const includeHistory = options.includeHistory !== false;

  let targetSpace = null;
  let createdSpace = false;

  const hasAnyBookmarks =
    includeBookmarks &&
    ((data.favorites?.length || 0) > 0 ||
      (data.folders?.length || 0) > 0 ||
      (data.rootPins?.length || 0) > 0);

  if (createDedicatedSpace && hasAnyBookmarks) {
    const sourceKey = `${browserId}:${profileId}`;
    targetSpace = state.spaces.find((s) => s && s.importedBrowserSource === sourceKey) || null;
    if (!targetSpace) {
      const themeTemplate = BROWSER_SPACE_THEMES[browserId] || BROWSER_SPACE_THEMES.chrome;
      const spaceTitle =
        profileName && !/^(default|default-release|bookmarks file)$/i.test(profileName)
          ? `${browserName} · ${profileName}`.slice(0, 34)
          : browserName.slice(0, 34);
      targetSpace = {
        id: makeImportId(`space_imp_${browserId}`),
        title: spaceTitle,
        icon: themeTemplate.icon || 'sparkles',
        profileId: 'work',
        importedBrowserSource: sourceKey,
        theme: {
          primary: themeTemplate.primary,
          secondary: themeTemplate.secondary,
          accent: themeTemplate.accent,
          mode: themeTemplate.mode,
          intensity: 85,
          texture: 'clean',
        },
        favorites: [],
        pinned: [],
        today: [],
      };
      state.spaces.push(targetSpace);
      createdSpace = true;
    }
  } else {
    targetSpace =
      state.spaces.find((s) => s.id === (options.targetSpaceId || state.activeSpaceId)) ||
      state.spaces[0] ||
      null;
  }

  let favoritesImported = 0;
  let foldersImported = 0;
  let pinsImported = 0;
  let historyImported = 0;

  if (targetSpace && includeBookmarks) {
    targetSpace.favorites = Array.isArray(targetSpace.favorites) ? targetSpace.favorites : [];
    targetSpace.pinned = Array.isArray(targetSpace.pinned) ? targetSpace.pinned : [];

    const existingUrls = new Set();
    for (const f of targetSpace.favorites) {
      if (f?.url) existingUrls.add(normalizeUrlKey(f.url));
    }
    const collectPinnedUrls = (list) => {
      for (const item of list || []) {
        if (!item) continue;
        if (item.type === 'folder' && Array.isArray(item.children)) {
          collectPinnedUrls(item.children);
        } else if (item.url) {
          existingUrls.add(normalizeUrlKey(item.url));
        }
      }
    };
    collectPinnedUrls(targetSpace.pinned);

    for (const fav of data.favorites || []) {
      if (!isSafeHttpUrl(fav?.url)) continue;
      const key = normalizeUrlKey(fav.url);
      if (existingUrls.has(key)) continue;
      existingUrls.add(key);
      if (targetSpace.favorites.length < 12) {
        targetSpace.favorites.push({
          id: makeImportId('fav'),
          title: String(fav.title || fallbackTitleFromUrl(fav.url)).slice(0, 80),
          url: fav.url,
          pinnedUrl: fav.url,
          pinnedTitle: String(fav.title || fallbackTitleFromUrl(fav.url)).slice(0, 80),
        });
        favoritesImported += 1;
      } else {
        targetSpace.pinned.push({
          id: makeImportId('pin'),
          type: 'tab',
          title: String(fav.title || fallbackTitleFromUrl(fav.url)).slice(0, 100),
          url: fav.url,
          pinnedUrl: fav.url,
          pinnedTitle: String(fav.title || fallbackTitleFromUrl(fav.url)).slice(0, 100),
        });
        pinsImported += 1;
      }
    }

    for (const folder of data.folders || []) {
      const folderItems = [];
      for (const item of folder.items || []) {
        if (!isSafeHttpUrl(item?.url)) continue;
        const key = normalizeUrlKey(item.url);
        if (existingUrls.has(key)) continue;
        existingUrls.add(key);
        folderItems.push({
          id: makeImportId('pin'),
          type: 'tab',
          title: String(item.title || fallbackTitleFromUrl(item.url)).slice(0, 100),
          url: item.url,
          pinnedUrl: item.url,
          pinnedTitle: String(item.title || fallbackTitleFromUrl(item.url)).slice(0, 100),
        });
        pinsImported += 1;
        if (pinsImported >= 220) break;
      }
      if (folderItems.length > 0) {
        targetSpace.pinned.push({
          id: makeImportId('fld'),
          type: 'folder',
          title: String(folder.title || 'Imported Folder').slice(0, 64),
          collapsed: false,
          children: folderItems,
        });
        foldersImported += 1;
      }
      if (pinsImported >= 220) break;
    }

    for (const pin of data.rootPins || []) {
      if (pinsImported >= 220) break;
      if (!isSafeHttpUrl(pin?.url)) continue;
      const key = normalizeUrlKey(pin.url);
      if (existingUrls.has(key)) continue;
      existingUrls.add(key);
      targetSpace.pinned.push({
        id: makeImportId('pin'),
        type: 'tab',
        title: String(pin.title || fallbackTitleFromUrl(pin.url)).slice(0, 100),
        url: pin.url,
        pinnedUrl: pin.url,
        pinnedTitle: String(pin.title || fallbackTitleFromUrl(pin.url)).slice(0, 100),
      });
      pinsImported += 1;
    }

    if (createdSpace) {
      state.activeSpaceId = targetSpace.id;
    }
  }

  if (includeHistory && Array.isArray(data.history) && data.history.length > 0) {
    const existingHistKeys = new Set(
      state.history.map((h) => normalizeUrlKey(h?.url || '')).filter(Boolean)
    );
    const additions = [];
    for (const h of data.history) {
      if (!isSafeHttpUrl(h?.url)) continue;
      const key = normalizeUrlKey(h.url);
      if (existingHistKeys.has(key)) continue;
      existingHistKeys.add(key);
      additions.push({
        url: h.url,
        title: String(h.title || fallbackTitleFromUrl(h.url)).slice(0, 140),
        visitedAt: Number(h.visitedAt) || Date.now(),
        sourceBrowser: browserId,
      });
      historyImported += 1;
      if (historyImported >= 250) break;
    }
    if (additions.length > 0) {
      state.history = [...additions, ...state.history]
        .sort((a, b) => (Number(b.visitedAt) || 0) - (Number(a.visitedAt) || 0))
        .slice(0, 500);
    }
  }

  return {
    state,
    stats: {
      browserId,
      browserName,
      profileId,
      profileName,
      spaceId: targetSpace?.id || state.activeSpaceId || '',
      spaceTitle: targetSpace?.title || '',
      createdSpace,
      favoritesImported,
      foldersImported,
      pinsImported,
      bookmarksImported: favoritesImported + pinsImported,
      historyImported,
    },
  };
}

module.exports = {
  BROWSER_SPACE_THEMES,
  getBrowserCatalog,
  detectInstalledBrowsers,
  importFromBrowser,
  mergeBrowserImportIntoState,
  parseNetscapeBookmarksHtml,
  decodeMozLz4,
  encodeMozLz4Uncompressed,
};
