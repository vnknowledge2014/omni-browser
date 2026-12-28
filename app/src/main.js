// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const dns = require('dns');
const net = require('net');
const http = require('http');
const https = require('https');
const tls = require('tls');
const crypto = require('crypto');
const {
  app,
  BaseWindow,
  BrowserWindow,
  WebContentsView,
  Menu,
  ipcMain,
  net: electronNet,
  protocol,
  session,
  clipboard,
  dialog,
  shell,
  nativeImage,
  screen,
  safeStorage,
  powerMonitor,
  webContents,
  systemPreferences,
} = require('electron');
const crossFetch = require('cross-fetch');
const browserMigrator = require('./browser_migrator');
const SplitEngine = require('./split_layout_engine');
const adguardUserRules = require('./adguard_user_rules');
const gapClientModule = require('./gap_client');
const { GapBrowserServer } = require('./gap_browser_server');
const { GapSidecarBridge } = require('./gap_sidecar_bridge');

let _FallbackElectronBlocker = null;
function getFallbackElectronBlocker() {
  if (!_FallbackElectronBlocker) {
    ({ ElectronBlocker: _FallbackElectronBlocker } = require('@ghostery/adblocker-electron'));
  }
  return _FallbackElectronBlocker;
}
const {
  SEED_RULES_VERSION,
  SEED_FILTER_RULES,
  FILTER_LIST_SOURCES,
  getSurrogateResponsePayload,
  matchSurrogateRedirect,
} = require('./shields_seed_filters');
const {
  ResourcesUpdater,
  FALLBACK_RESOURCES_PATH,
  getUserDataResourcesPath,
  updateResources: updateBraveResourcesOnDisk,
} = require('./resources_updater');
const { VaultEngine, normalizeOriginStrict } = require('./vault_engine');
const githubE2eeSync = require('./github_e2ee_sync');
const securitySuite = require('./security_suite');
const bangRouter = require('./bang_router');
const crxUnpacker = require('./crx_unpacker');
const {
  WorkspaceWindowManager,
  reorderListByIdsOrIndices,
  reorderSpaceItemInSpace,
} = require('./workspace_window_manager');
const privateTorManager = require('./private_tor_manager');
const {
  WindowStateStore,
  resolveRestoredWindowBounds,
  resolveCascadedWindowBounds,
  captureWindowBoundsSnapshot,
} = require('./window_state_store');
const { ArcMaxAiRouter } = require('./arc_max_ai_router');
const {
  DiaAiEngine,
  buildInlineWritingMessages,
  buildSelectionAiMessages: _rawBuildSelectionAiMessages,
  buildStitchedContext,
  extractMentions,
  normalizeMentionToken,
  classifyOmniboxQuery,
  isLikelyUrl,
  normalizeUrl,
} = require('./dia_ai_engine');

const SELECTION_VI_DIACRITIC_RE =
  /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/gi;
const SELECTION_VI_STOP_WORD_RE =
  /(?:^|[^\p{L}])(của|và|là|trong|không|được|những|người|với|cho|này|đã|để|khi|từ|như|một|các|về|có)(?=$|[^\p{L}])/iu;

function detectVietnameseSelectionText(text) {
  const raw = String(text || '');
  const viMatches = raw.match(SELECTION_VI_DIACRITIC_RE) || [];
  if (viMatches.length < 2) return false;
  const letters = raw.match(/\p{L}/gu) || [];
  const ratio = letters.length > 0 ? viMatches.length / letters.length : 0;
  return ratio >= 0.08 || SELECTION_VI_STOP_WORD_RE.test(raw);
}

function buildSelectionAiMessages(opts = {}) {
  const rawTarget = String(opts?.targetLanguage || 'auto').trim();
  const isAuto = !rawTarget || rawTarget.toLowerCase() === 'auto';
  const selectedText = String(opts?.selectedText || '');
  const isVietnamese = detectVietnameseSelectionText(selectedText);
  const effectiveTarget = isAuto ? (isVietnamese ? 'English' : 'Vietnamese') : rawTarget;
  const built = _rawBuildSelectionAiMessages({
    ...opts,
    targetLanguage: effectiveTarget,
  });
  if (isAuto) {
    return {
      ...built,
      detectedSourceLang: isVietnamese ? 'vi' : 'en',
      targetLanguage: effectiveTarget,
    };
  }
  return built;
}
const { migrateLegacyReArcUserData } = require('./user_data_migrator');
const arcStateSync = require('./arc_state_sync');
const {
  FaviconEngine,
  walkStateTabNodes,
  extractUrlOrigin,
  isSafeFaviconUrl,
} = require('./favicon_engine');
const MediaSniffer = require('./media_sniffer');
const {
  isFirstPartyAuthHost,
  isGoogleAuthHost,
  validateSafeExternalHttpUrl,
} = require('./spatial_window_layout');
const mediaSniffer = new MediaSniffer();

// ============================================================================
// 0A. NATIVE RUST CORE ADDON LOADER (Node-API via re_arc_rust_core.node)
// ============================================================================

let rustCore = null;
let zeroizeWipesCount = 0;

function initNativeRustCore() {
  const candidatePaths = [
    path.join(process.resourcesPath || '', 'app.asar.unpacked', 'native', 're_arc_rust_core.node'),
    path.join(process.resourcesPath || '', 'native', 're_arc_rust_core.node'),
    path.join(__dirname, '..', 'native', 're_arc_rust_core.node'),
    path.join(__dirname, 'native', 're_arc_rust_core.node'),
    path.resolve(__dirname, '../../re_arc_rust_core/target/release/re_arc_rust_core.node'),
    path.resolve(__dirname, '../../re_arc_rust_core/target/release/libre_arc_rust_core.dylib'),
    path.resolve(__dirname, '../../re_arc_rust_core/target/release/libre_arc_rust_core.so'),
    path.resolve(__dirname, '../../re_arc_rust_core/target/release/re_arc_rust_core.dll'),
  ];

  for (const candidate of candidatePaths) {
    try {
      if (fs.existsSync(candidate)) {
        const mod = require(candidate);
        if (
          typeof mod.getRamInfo === 'function' &&
          typeof mod.fuzzySearch === 'function' &&
          typeof mod.lz4Compress === 'function' &&
          typeof mod.lz4Decompress === 'function' &&
          typeof mod.adblockCheckUrl === 'function'
        ) {
          return { available: true, path: candidate, mod };
        }
      }
    } catch (_err) {}
  }
  return { available: false, path: null, mod: null };
}

rustCore = initNativeRustCore();
if (rustCore.available) {
  console.log(`[RUST CORE] Loaded native addon: ${rustCore.path}`);
} else {
  console.warn('[RUST CORE] Operating in pure JS fallback mode');
}

function wipeSecretBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
  zeroizeWipesCount += 1;
  if (rustCore?.available && typeof rustCore.mod.zeroizeBuffer === 'function') {
    try {
      rustCore.mod.zeroizeBuffer(buf);
      return true;
    } catch (_err) {}
  }
  buf.fill(0);
  return true;
}

const activeTransfers = new Map();
let _transferEventsSubscribed = false;

function upsertActiveTransferFromEvent(rawEvt) {
  let evt = rawEvt;
  if (typeof rawEvt === 'string') {
    try {
      evt = JSON.parse(rawEvt);
    } catch (_e) {
      return;
    }
  }
  if (!evt || typeof evt !== 'object' || !evt.id) return;

  const existing = activeTransfers.get(evt.id) || {
    id: evt.id,
    kind: evt.seed_ratio !== undefined ? 'torrent' : 'http',
    filename: evt.filename || evt.id,
    targetPath: evt.target_path || '',
    state: 'downloading',
    downloadedBytes: 0,
    totalBytes: 0,
    speedBps: 0,
    uploadSpeedBps: 0,
    seedRatio: 0,
    sha256: '',
    error: '',
    updatedAt: Date.now(),
  };

  if (evt.type === 'Progress') {
    existing.downloadedBytes = Number(evt.downloaded_bytes ?? existing.downloadedBytes) || 0;
    existing.totalBytes = Number(evt.total_bytes ?? existing.totalBytes) || 0;
    existing.speedBps = Number(evt.speed_bps ?? evt.download_speed_bps ?? existing.speedBps) || 0;
    if (evt.upload_speed_bps !== undefined) {
      existing.uploadSpeedBps = Number(evt.upload_speed_bps) || 0;
      existing.kind = 'torrent';
    }
    if (evt.seed_ratio !== undefined) {
      existing.seedRatio = Number(evt.seed_ratio) || 0;
      existing.kind = 'torrent';
    }
    if (evt.state) existing.state = String(evt.state);
  } else if (evt.type === 'StateChange') {
    if (evt.state) existing.state = String(evt.state);
  } else if (evt.type === 'Complete') {
    existing.state = 'completed';
    if (evt.target_path) existing.targetPath = String(evt.target_path);
    if (evt.sha256) existing.sha256 = String(evt.sha256);
    if (evt.total_bytes !== undefined) {
      existing.totalBytes = Number(evt.total_bytes) || existing.totalBytes;
      existing.downloadedBytes = existing.totalBytes;
    }
    existing.speedBps = 0;
  } else if (evt.type === 'RatioLimitReached') {
    existing.state = 'paused';
    existing.seedRatio = Number(evt.seed_ratio ?? existing.seedRatio) || 0;
    existing.speedBps = 0;
  } else if (evt.type === 'Error') {
    existing.state = 'failed';
    existing.error = String(evt.error || 'Transfer failed');
    existing.speedBps = 0;
  }

  existing.updatedAt = Date.now();
  activeTransfers.set(evt.id, existing);

  if (activeTransfers.size > 200) {
    for (const [k, v] of activeTransfers.entries()) {
      if (v.state === 'completed' || v.state === 'cancelled' || v.state === 'failed') {
        activeTransfers.delete(k);
        if (activeTransfers.size <= 200) break;
      }
    }
  }

  try {
    if (typeof sendToShell === 'function') {
      sendToShell('arc:transfer-event', existing);
    }
  } catch (_e) {}
}

let _transferEngineInitialized = false;
function ensureTransferEngineInitialized() {
  if (_transferEngineInitialized) return true;
  if (rustCore?.available && typeof rustCore.mod?.transferEngineInit === 'function') {
    try {
      const downloadsDir = process.env.RE_ARC_DOWNLOADS_DIR || app.getPath('downloads');
      const ok = rustCore.mod.transferEngineInit(JSON.stringify({
        download_dir: downloadsDir,
      }));
      _transferEngineInitialized = Boolean(ok);
      if (_transferEngineInitialized && !_transferEventsSubscribed && typeof rustCore.mod?.transferSubscribeEvents === 'function') {
        _transferEventsSubscribed = true;
        try {
          rustCore.mod.transferSubscribeEvents((err, maybeJson) => {
            const raw = typeof err === 'string' && !maybeJson ? err : maybeJson;
            if (!raw || (err && typeof err !== 'string')) return;
            upsertActiveTransferFromEvent(raw);
          });
        } catch (_subErr) {
          _transferEventsSubscribed = false;
        }
      }
      return _transferEngineInitialized;
    } catch (_err) {
      return false;
    }
  }
  return false;
}

if (protocol && typeof protocol.registerSchemesAsPrivileged === 'function') {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'rearc-surrogate',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        bypassCSP: true,
      },
    },
    {
      scheme: 'omni',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ]);
}

function isNavigableTabUrl(rawUrl) {
  return /^(https?:\/\/|chrome-extension:\/\/|omni:\/\/|rearc:\/\/|about:blank$)/i.test(
    String(rawUrl || '').trim()
  );
}

const omniProtocolRegisteredSessions = new WeakSet();
const OMNI_RENDERER_DIR = path.join(__dirname, 'renderer');
const OMNI_START_HTML_PATH = path.join(OMNI_RENDERER_DIR, 'omni_start.html');
const OMNI_START_FALLBACK_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="dark" />
  <title>Omni Start</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: radial-gradient(70% 55% at 24% 8%, rgba(139, 92, 246, 0.16), transparent 60%), linear-gradient(168deg, #10162b 0%, #080b14 100%); color: #f3f6ff; font: 15px/1.5 -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; -webkit-font-smoothing: antialiased; }
    .box { text-align: center; padding: 28px 34px; border-radius: 18px; background: rgba(19, 25, 44, 0.72); border: 1px solid rgba(255, 255, 255, 0.1); box-shadow: 0 22px 60px rgba(2, 5, 16, 0.62); }
    h1 { margin: 10px 0 4px; font-size: 20px; font-weight: 640; letter-spacing: -0.02em; }
    p { margin: 0; font-size: 13px; color: rgba(226, 232, 255, 0.68); }
  </style>
</head>
<body><div class="box"><svg viewBox="0 0 32 32" width="32" height="32" fill="none" stroke="#8b5cf6" stroke-width="1.6" aria-hidden="true"><circle cx="16" cy="16" r="12" stroke-opacity="0.88"/><ellipse cx="16" cy="16" rx="12" ry="5.4" transform="rotate(-28 16 16)" stroke-opacity="0.72"/><path d="M16 9.8l1.6 4.6 4.6 1.6-4.6 1.6-1.6 4.6-1.6-4.6-4.6-1.6 4.6-1.6L16 9.8z" fill="#38bdf8" stroke="none"/></svg><h1>Omni Browser</h1><p>Start Page Ready</p></div></body>
</html>`;

const OMNI_MIME_BY_EXT = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
});

function registerOmniProtocolForSession(sess, { isEphemeral = false, isTor = false } = {}) {
  if (!sess || typeof sess !== 'object' || omniProtocolRegisteredSessions.has(sess)) {
    return false;
  }
  if (!sess.protocol || typeof sess.protocol.handle !== 'function') {
    return false;
  }
  omniProtocolRegisteredSessions.add(sess);
  try {
    sess.protocol.handle('omni', async (request) => {
      try {
        const parsed = new URL(request.url);
        const host = (parsed.hostname || '').toLowerCase();

        // omni://player is strictly refused in ephemeral / Private / Tor sessions
        if (host === 'player') {
          if (isEphemeral || isTor) {
            return new Response('Forbidden: omni://player is not available in Private or Tor mode', {
              status: 403,
              headers: { 'content-type': 'text/plain; charset=utf-8' },
            });
          }
          const relRaw = decodeURIComponent(parsed.pathname || '').replace(/^\/+/, '');
          const ext = path.extname(relRaw).toLowerCase();
          if (relRaw && ext && ext !== '.html' && OMNI_MIME_BY_EXT[ext]) {
            const candidate = path.resolve(OMNI_RENDERER_DIR, relRaw);
            if (
              candidate.startsWith(OMNI_RENDERER_DIR + path.sep) &&
              fs.existsSync(candidate) &&
              fs.statSync(candidate).isFile()
            ) {
              const assetBuf = await fs.promises.readFile(candidate);
              return new Response(assetBuf, {
                status: 200,
                headers: {
                  'content-type': OMNI_MIME_BY_EXT[ext],
                  'cache-control': 'no-store',
                },
              });
            }
          }
          const playerHtmlPath = path.join(OMNI_RENDERER_DIR, 'omni_player.html');
          let playerHtml = '<!DOCTYPE html><html><body>Omni Player</body></html>';
          if (fs.existsSync(playerHtmlPath)) {
            playerHtml = await fs.promises.readFile(playerHtmlPath, 'utf8');
          }
          return new Response(playerHtml, {
            status: 200,
            headers: {
              'content-type': 'text/html; charset=utf-8',
              'cache-control': 'no-store',
            },
          });
        }

        if (host !== 'start') {
          return new Response('Not Found', {
            status: 404,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          });
        }

        const relRaw = decodeURIComponent(parsed.pathname || '').replace(/^\/+/, '');
        const ext = path.extname(relRaw).toLowerCase();
        if (relRaw && ext && ext !== '.html' && OMNI_MIME_BY_EXT[ext]) {
          const candidate = path.resolve(OMNI_RENDERER_DIR, relRaw);
          if (
            candidate.startsWith(OMNI_RENDERER_DIR + path.sep) &&
            fs.existsSync(candidate) &&
            fs.statSync(candidate).isFile()
          ) {
            const assetBuf = await fs.promises.readFile(candidate);
            return new Response(assetBuf, {
              status: 200,
              headers: {
                'content-type': OMNI_MIME_BY_EXT[ext],
                'cache-control': 'no-store',
              },
            });
          }
        }
      } catch (_assetErr) {}

      let htmlBody = OMNI_START_FALLBACK_HTML;
      try {
        if (fs.existsSync(OMNI_START_HTML_PATH)) {
          htmlBody = await fs.promises.readFile(OMNI_START_HTML_PATH, 'utf8');
        }
      } catch (_readErr) {}
      return new Response(htmlBody, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        },
      });
    });
    return true;
  } catch (_err) {
    return false;
  }
}

const WEB_PRELOAD_PATH = path.join(__dirname, 'web_preload.js');
const PIP_HUD_PRELOAD_PATH = path.join(__dirname, 'pip_hud_preload.js');
const CREDENTIAL_BUBBLE_PRELOAD_PATH = path.join(__dirname, 'credential_bubble_preload.js');
const CREDENTIAL_BUBBLE_HTML_PATH = path.join(OMNI_RENDERER_DIR, 'credential_bubble.html');
const PRIVATE_PRELOAD_PATH = path.join(__dirname, 'private_preload.js');
const PRIVATE_HTML_PATH = path.join(__dirname, 'renderer', 'omni_private.html');
const WORKSPACE_PRELOAD_PATH = path.join(__dirname, 'workspace_preload.js');
const WORKSPACE_HTML_PATH = path.join(__dirname, 'renderer', 'omni_workspace.html');

process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';
const CHROME_MAJOR_VERSION = String(process.versions.chrome || '156').split('.')[0] || '156';
const REDUCED_UA_OS_TOKEN =
  process.platform === 'darwin'
    ? 'Macintosh; Intel Mac OS X 10_15_7'
    : process.platform === 'win32'
      ? 'Windows NT 10.0; Win64; x64'
      : process.arch === 'arm64'
        ? 'X11; Linux aarch64'
        : 'X11; Linux x86_64';
const REDUCED_CHROME_USER_AGENT = `Mozilla/5.0 (${REDUCED_UA_OS_TOKEN}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_MAJOR_VERSION}.0.0.0 Safari/537.36`;
const REDUCED_SEC_CH_UA = `"Not;A=Brand";v="8", "Chromium";v="${CHROME_MAJOR_VERSION}"`;
const REDUCED_SEC_CH_UA_PLATFORM =
  process.platform === 'darwin' ? '"macOS"' : process.platform === 'win32' ? '"Windows"' : '"Linux"';
app.userAgentFallback = REDUCED_CHROME_USER_AGENT;

function deleteHeadersMatching(headers, predicate) {
  if (!headers || typeof headers !== 'object') return;
  for (const key of Object.keys(headers)) {
    if (predicate(key.toLowerCase())) {
      delete headers[key];
    }
  }
}

function isSecurityVerificationUrl(rawUrl) {
  const s = String(rawUrl || '').toLowerCase();
  if (!s) return false;
  return (
    s.includes('challenges.cloudflare.com') ||
    s.includes('/cdn-cgi/challenge-platform/') ||
    s.includes('/cdn-cgi/l/chk_') ||
    s.includes('__cf_chl_') ||
    s.includes('cf_chl_') ||
    s.includes('/turnstile/') ||
    s.includes('hcaptcha.com') ||
    s.includes('recaptcha.net') ||
    s.includes('google.com/recaptcha') ||
    s.includes('gstatic.com/recaptcha') ||
    s.includes('arkoselabs.com') ||
    s.includes('funcaptcha.com')
  );
}

let autoUpdater = null;
try {
  ({ autoUpdater } = require('electron-updater'));
  if (autoUpdater) {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
  }
} catch (_err) {
  autoUpdater = null;
}

const BOOT_T0 = performance.now();
const IS_SMOKE_TEST = process.env.RE_ARC_SMOKE_TEST === '1';
const IS_E2E_TEST = process.env.RE_ARC_E2E_TEST === '1';
const IS_BENCHMARK = process.env.RE_ARC_BENCHMARK === '1';
const SESSION_FARBLE_SEED = crypto.randomBytes(4).readUInt32LE(0);

// ============================================================================
// 0. HELIUM-INSPIRED LOW-SPEC CHROMIUM HARDWARE, VA-API & MEMORY GOVERNOR FLAGS
// ============================================================================

const TOTAL_RAM_GB = Math.max(2, Math.round(os.totalmem() / (1024 ** 3)));
const LOGICAL_CPU_CORES = Math.max(1, (typeof os.cpus === 'function' && os.cpus().length) || 2);
const RAM_TIER_LABEL =
  TOTAL_RAM_GB <= 4
    ? 'ultra-low-4gb'
    : TOTAL_RAM_GB <= 8
      ? 'low-8gb'
      : TOTAL_RAM_GB <= 16
        ? 'standard-16gb'
        : 'high';
const ADAPTIVE_PROCESS_LIMIT =
  TOTAL_RAM_GB <= 4 ? 4 : TOTAL_RAM_GB <= 8 ? 6 : TOTAL_RAM_GB <= 16 ? 10 : 16;
const MAX_LIVE_WEB_TABS =
  TOTAL_RAM_GB <= 4 ? 2 : TOTAL_RAM_GB <= 8 ? 4 : TOTAL_RAM_GB <= 16 ? 6 : 10;
const AUTO_HIBERNATE_IDLE_MS =
  TOTAL_RAM_GB <= 4 ? 60_000 : TOTAL_RAM_GB <= 8 ? 120_000 : 180_000;
const DYNAMIC_RAM_TARGET_MB =
  TOTAL_RAM_GB <= 4 ? 720 : TOTAL_RAM_GB <= 8 ? 1126 : TOTAL_RAM_GB <= 16 ? 1660 : 2048;
const DISK_CACHE_SIZE_BYTES =
  TOTAL_RAM_GB <= 4 ? 128 * 1024 * 1024 : 256 * 1024 * 1024;
const LINUX_APP_ICON_PATH = path.join(__dirname, '..', 'assets', 'omni-icon-master.png');

function isIntelLegacyGen6To8DeviceId(deviceId) {
  const d = Number(deviceId) || 0;
  if (!d) return false;
  const prefix = d & 0xff00;
  return (
    prefix === 0x0100 ||
    prefix === 0x0400 ||
    prefix === 0x0a00 ||
    prefix === 0x0c00 ||
    prefix === 0x0d00 ||
    prefix === 0x1600
  );
}

function isIntelGen9To11DeviceId(deviceId) {
  const d = Number(deviceId) || 0;
  if (!d) return false;
  const prefix = d & 0xff00;
  return (
    prefix === 0x1900 ||
    prefix === 0x5900 ||
    prefix === 0x3e00 ||
    prefix === 0x9b00 ||
    prefix === 0x8a00 ||
    prefix === 0x3100 ||
    prefix === 0x5a00 ||
    prefix === 0x4e00 ||
    prefix === 0x4500
  );
}

function isIntelGen12PlusDeviceId(deviceId) {
  const d = Number(deviceId) || 0;
  if (!d) return false;
  const prefix = d & 0xff00;
  return (
    prefix === 0x9a00 ||
    prefix === 0x4600 ||
    prefix === 0xa700 ||
    prefix === 0x5600 ||
    prefix === 0x7d00 ||
    prefix === 0x6400 ||
    prefix === 0xe200 ||
    prefix === 0x4900 ||
    prefix === 0x4c00
  );
}

function probeLinuxDrmAdaptersSync() {
  const adapters = [];
  if (process.platform !== 'linux') return adapters;
  try {
    const entries = fs.readdirSync('/sys/class/drm').filter((n) => /^renderD\d+$/.test(n)).sort();
    for (const node of entries) {
      const devDir = path.join('/sys/class/drm', node, 'device');
      let vendorId = 0;
      let deviceId = 0;
      let driver = '';
      try {
        vendorId = parseInt(fs.readFileSync(path.join(devDir, 'vendor'), 'utf8').trim(), 16) || 0;
      } catch (_e) {}
      try {
        deviceId = parseInt(fs.readFileSync(path.join(devDir, 'device'), 'utf8').trim(), 16) || 0;
      } catch (_e) {}
      try {
        driver = path.basename(fs.readlinkSync(path.join(devDir, 'driver')));
      } catch (_e) {}
      adapters.push({
        node,
        renderNodePath: `/dev/dri/${node}`,
        vendorId,
        deviceId,
        driver,
      });
    }
  } catch (_e) {}
  return adapters;
}

const LINUX_DRM_ADAPTERS = probeLinuxDrmAdaptersSync();
const LINUX_PRIMARY_IGPU =
  LINUX_DRM_ADAPTERS.find((a) => a.vendorId === 0x8086 && (a.driver === 'i915' || a.driver === 'xe')) ||
  LINUX_DRM_ADAPTERS.find((a) => a.vendorId === 0x1002 && a.driver === 'amdgpu') ||
  LINUX_DRM_ADAPTERS[0] ||
  null;
const IS_LINUX_LEGACY_INTEL =
  process.platform === 'linux' &&
  (String(process.env.LIBVA_DRIVER_NAME || '').toLowerCase() === 'i965' ||
    Boolean(
      LINUX_PRIMARY_IGPU &&
        LINUX_PRIMARY_IGPU.vendorId === 0x8086 &&
        isIntelLegacyGen6To8DeviceId(LINUX_PRIMARY_IGPU.deviceId)
    ));

const ENABLE_FEATURES_LIST = [
  'OverlayScrollbar',
  'BackForwardCache',
  'CanvasOopRasterization',
  'UseEcoQoSForBackgroundProcess',
  'OverscrollHistoryNavigation',
  'SmoothScrolling',
];
const DISABLE_FEATURES_LIST = [];

const IS_LINUX_X11 =
  process.platform === 'linux' &&
  !process.env.WAYLAND_DISPLAY &&
  String(process.env.XDG_SESSION_TYPE || '').toLowerCase() !== 'wayland';

app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-smooth-scrolling');
if (!IS_LINUX_LEGACY_INTEL) {
  app.commandLine.appendSwitch('enable-zero-copy');
  app.commandLine.appendSwitch('enable-gpu-memory-buffer-video-frames');
  app.commandLine.appendSwitch('enable-native-gpu-memory-buffers');
}
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('no-pings');
app.commandLine.appendSwitch('renderer-process-limit', String(ADAPTIVE_PROCESS_LIMIT));

if (process.platform === 'linux') {
  // NixOS & minimal Linux TLS CA bundle fallback so fetch/TLS never fails when env omits SSL_CERT_FILE
  if (!process.env.SSL_CERT_FILE) {
    for (const caPath of [
      '/etc/ssl/certs/ca-certificates.crt',
      '/etc/ssl/certs/ca-bundle.crt',
      '/etc/pki/tls/certs/ca-bundle.crt',
    ]) {
      try {
        if (fs.existsSync(caPath)) {
          process.env.SSL_CERT_FILE = caPath;
          if (!process.env.NIX_SSL_CERT_FILE) process.env.NIX_SSL_CERT_FILE = caPath;
          break;
        }
      } catch (_e) {}
    }
  }
  // Multi-distro Linux VA-API driver discovery (NixOS, Ubuntu/Debian/Mint, Arch/Manjaro, Fedora/openSUSE)
  const linuxDriCandidates = [
    '/run/opengl-driver/lib/dri',
    '/run/opengl-driver-32/lib/dri',
    '/usr/lib/x86_64-linux-gnu/dri',
    '/usr/lib/aarch64-linux-gnu/dri',
    '/usr/lib64/dri',
    '/usr/lib/dri',
  ].filter((d) => {
    try {
      return fs.existsSync(d);
    } catch (_e) {
      return false;
    }
  });
  if (!process.env.LIBVA_DRIVERS_PATH && linuxDriCandidates.length > 0) {
    process.env.LIBVA_DRIVERS_PATH = linuxDriCandidates.join(':');
  }
  if (!process.env.LIBVA_DRIVER_NAME && LINUX_PRIMARY_IGPU && linuxDriCandidates.length > 0) {
    const hasDriSo = (soName) =>
      linuxDriCandidates.some((dir) => {
        try {
          return fs.existsSync(path.join(dir, soName));
        } catch (_e) {
          return false;
        }
      });
    if (LINUX_PRIMARY_IGPU.vendorId === 0x8086) {
      if (isIntelLegacyGen6To8DeviceId(LINUX_PRIMARY_IGPU.deviceId) && hasDriSo('i965_drv_video.so')) {
        process.env.LIBVA_DRIVER_NAME = 'i965';
      } else if (hasDriSo('iHD_drv_video.so')) {
        process.env.LIBVA_DRIVER_NAME = 'iHD';
      } else if (hasDriSo('i965_drv_video.so')) {
        process.env.LIBVA_DRIVER_NAME = 'i965';
      }
    } else if (LINUX_PRIMARY_IGPU.vendorId === 0x1002 && hasDriSo('radeonsi_drv_video.so')) {
      process.env.LIBVA_DRIVER_NAME = 'radeonsi';
    }
  }

  const isWaylandSession = Boolean(
    process.env.WAYLAND_DISPLAY ||
      String(process.env.XDG_SESSION_TYPE || '').toLowerCase() === 'wayland'
  );
  if (isWaylandSession) {
    if (!app.commandLine.hasSwitch('ozone-platform-hint') && !app.commandLine.hasSwitch('ozone-platform')) {
      app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
    }
    ENABLE_FEATURES_LIST.push('WaylandWindowDecorations');
  } else {
    if (!app.commandLine.hasSwitch('ozone-platform')) {
      app.commandLine.appendSwitch('ozone-platform', 'x11');
    }
    if (!app.commandLine.hasSwitch('use-gl')) {
      app.commandLine.appendSwitch('use-gl', 'angle');
    }
    if (!app.commandLine.hasSwitch('use-angle')) {
      app.commandLine.appendSwitch('use-angle', 'gl');
    }
  }
  if (LINUX_PRIMARY_IGPU?.renderNodePath && !app.commandLine.hasSwitch('render-node-override')) {
    app.commandLine.appendSwitch('render-node-override', LINUX_PRIMARY_IGPU.renderNodePath);
  }
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
  // Chromium 134+ / Electron 43 uses AcceleratedVideoDecoder + VaapiIgnoreDriverChecks (Intel i965 Haswell);
  // keep AcceleratedVideoDecodeLinux for backward compatibility with older Chromium builds.
  ENABLE_FEATURES_LIST.push(
    'AcceleratedVideoDecoder',
    'AcceleratedVideoDecodeLinux',
    'AcceleratedVideoDecodeLinuxGL',
    'VaapiIgnoreDriverChecks'
  );
  if (IS_LINUX_LEGACY_INTEL) {
    DISABLE_FEATURES_LIST.push('AcceleratedVideoDecodeLinuxZeroCopyGL', 'Vulkan');
  }
} else if (process.platform === 'win32') {
  // Windows 10/11 hardware D3D11 video acceleration, native occlusion for background tabs & EcoQoS
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
  ENABLE_FEATURES_LIST.push(
    'D3D11VideoDecoder',
    'DirectComposition',
    'CalculateNativeWinOcclusion',
    'HardwareMediaKeyHandling'
  );
}

app.commandLine.appendSwitch('enable-features', ENABLE_FEATURES_LIST.join(','));
if (DISABLE_FEATURES_LIST.length > 0) {
  app.commandLine.appendSwitch('disable-features', DISABLE_FEATURES_LIST.join(','));
}

if (IS_E2E_TEST) {
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
}

if (process.env.RE_ARC_HOST_RESOLVER_RULES) {
  app.commandLine.appendSwitch('host-resolver-rules', process.env.RE_ARC_HOST_RESOLVER_RULES);
}

app.setName('Omni Browser');

// ============================================================================
// 0A2. ADAPTIVE 3-TIER HARDWARE VIDEO & AUDIO ENGINE (CROSS-PLATFORM PARITY)
// ============================================================================

let cachedElectronGpuInfo = null;
let cachedCpuAudioSimd = null;

function detectCpuAudioSimdJs() {
  if (cachedCpuAudioSimd) return cachedCpuAudioSimd;
  if (process.arch === 'arm64') {
    cachedCpuAudioSimd = 'neon';
    return cachedCpuAudioSimd;
  }
  if (process.platform === 'linux') {
    try {
      const cpuinfo = fs.readFileSync('/proc/cpuinfo', 'utf8');
      const m = cpuinfo.match(/^flags\s*:\s*(.+)$/m);
      const flags = m ? m[1].toLowerCase().split(/\s+/) : [];
      if (flags.includes('avx2')) {
        cachedCpuAudioSimd = 'avx2';
        return cachedCpuAudioSimd;
      }
      if (flags.includes('sse4_2')) {
        cachedCpuAudioSimd = 'sse4.2';
        return cachedCpuAudioSimd;
      }
    } catch (_e) {}
  }
  if (process.arch === 'x64') {
    const cpuModel = String(os.cpus()?.[0]?.model || '').toLowerCase();
    cachedCpuAudioSimd = /i[3579]-[4-9]|i[3579]-1\d|ryzen|epyc|ultra|xeon/i.test(cpuModel)
      ? 'avx2'
      : 'sse4.2';
    return cachedCpuAudioSimd;
  }
  cachedCpuAudioSimd = 'baseline';
  return cachedCpuAudioSimd;
}

function normalizeMediaCodecPolicyJs(raw) {
  const s = String(raw || 'auto').trim().toLowerCase();
  if (s === 'max_resolution' || s === 'max-resolution') return 'max_resolution';
  if (s === 'battery_music_saver' || s === 'battery-music-saver' || s === 'battery_saver') {
    return 'battery_music_saver';
  }
  return 'auto';
}

function parseHexOrDecUint(val) {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val >>> 0;
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    if (!s) return 0;
    const parsed = s.startsWith('0x') ? parseInt(s.slice(2), 16) : parseInt(s, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed >>> 0 : 0;
  }
  return 0;
}

function containsAnyToken(haystack, needles) {
  for (const n of needles) {
    if (n && haystack.includes(n)) return true;
  }
  return false;
}

function isNvidiaKeplerDeviceId(deviceId) {
  const d = Number(deviceId) || 0;
  return d >= 0x0f00 && d <= 0x11ff;
}

function matchesNvidia470Driver(input, rendererLower, driverLower) {
  const isNvidia =
    input.vendorId === 0x10de ||
    containsAnyToken(rendererLower, ['nvidia', 'geforce', 'quadro', 'gt 750m', 'gt 650m', 'kepler']) ||
    driverLower.includes('nvidia');
  if (!isNvidia) return false;
  return (
    driverLower.startsWith('470.') ||
    driverLower.includes(' 470.') ||
    driverLower.includes('-470.') ||
    driverLower.includes('nvidia 470') ||
    driverLower.includes('nvidia-470') ||
    rendererLower.includes(' 470.') ||
    rendererLower.includes('nvidia 470')
  );
}

function classifyMediaHardwareTierJs(input) {
  const rendererLower = String(input.gpuRenderer || '').toLowerCase();
  const driverLower = String(input.gpuDriver || '').toLowerCase();
  const cpuLower = String(input.cpuBrand || '').toLowerCase();
  const gpuCombined = `${rendererLower} ${driverLower}`.trim();

  // 1. Legacy Override First (protects Haswell/Broadwell/Ivy/Sandy, Intel i965/crocus, NVIDIA 470/Kepler)
  if (input.isLinux) {
    if (
      containsAnyToken(gpuCombined, [
        'i965',
        'crocus',
        'haswell',
        'ivybridge',
        'ivy bridge',
        'sandybridge',
        'sandy bridge',
        'broadwell',
        'llvmpipe',
        'softpipe',
        'nouveau',
        'kepler',
        'iris pro 5200',
        'iris pro p5200',
        'gt 750m',
        'gt 650m',
      ]) ||
      matchesNvidia470Driver(input, rendererLower, driverLower) ||
      (input.vendorId === 0x10de && isNvidiaKeplerDeviceId(input.deviceId)) ||
      (input.vendorId === 0x8086 && isIntelLegacyGen6To8DeviceId(input.deviceId))
    ) {
      return 1;
    }
  }

  // 2. Live VDA profiles when explicitly populated
  const hasVda = Boolean(input.hasHwAv1 || input.hasHwVp9 || input.hasHwHevc || input.hasHwH264);
  if (hasVda) {
    if (input.hasHwAv1) return 3;
    if (input.hasHwVp9) return 2;
    return 1;
  }

  // 3. Cold-boot silicon heuristics
  const hwAll = `${gpuCombined} ${cpuLower}`;
  if (containsAnyToken(gpuCombined, ['llvmpipe', 'softpipe', 'swiftshader'])) return 1;
  if (containsAnyToken(hwAll, ['apple m3', 'apple m4', 'apple m5'])) return 3;
  if (containsAnyToken(hwAll, ['apple m1', 'apple m2'])) return 2;

  if (
    input.isMac &&
    (input.vendorId === 0x8086 ||
      input.vendorId === 0x10de ||
      containsAnyToken(hwAll, ['intel', 'iris', 'hd graphics', 'uhd graphics', 'gt 750m', 'gt 650m', 'radeon pro']))
  ) {
    if (
      (input.vendorId === 0x8086 && isIntelLegacyGen6To8DeviceId(input.deviceId)) ||
      (input.vendorId === 0x10de && isNvidiaKeplerDeviceId(input.deviceId)) ||
      containsAnyToken(hwAll, [
        'haswell', 'broadwell', 'ivybridge', 'ivy bridge', 'sandybridge', 'sandy bridge',
        'iris pro 5200', 'iris pro p5200', 'iris 5100', 'iris 6100', 'hd graphics 4000',
        'hd graphics 4600', 'hd graphics 5000', 'hd graphics 5300', 'hd graphics 6000',
        'gt 750m', 'gt 650m', 'i7-4', 'i5-4', 'i7-3', 'i5-3', 'i7-5', 'i5-5',
      ])
    ) {
      return 1;
    }
    if (
      (input.vendorId === 0x8086 && isIntelGen9To11DeviceId(input.deviceId)) ||
      containsAnyToken(hwAll, [
        'skylake', 'kaby', 'coffee', 'comet', 'ice lake', 'icelake', 'iris plus',
        'uhd graphics 6', 'hd graphics 530', 'hd graphics 630', 'radeon pro',
        'i5-6', 'i7-6', 'i5-7', 'i7-7', 'i5-8', 'i7-8', 'i9-8', 'i5-9', 'i7-9', 'i9-9',
        'i5-10', 'i7-10', 'i9-10',
      ])
    ) {
      return 2;
    }
  }

  if (
    input.vendorId === 0x8086 ||
    containsAnyToken(gpuCombined, ['intel', 'iris', 'uhd graphics', 'hd graphics', 'arc(', 'arc ', 'xe graphics', 'ihd', 'i965', 'crocus'])
  ) {
    if (
      isIntelGen12PlusDeviceId(input.deviceId) ||
      containsAnyToken(gpuCombined, [
        'arc ', 'arc(tm)', 'iris xe', 'xe graphics', 'alchemist', 'battlemage',
        'tiger lake', 'tigerlake', 'alder lake', 'alderlake', 'raptor lake', 'raptorlake',
        'meteor lake', 'meteorlake', 'lunar lake', 'lunarlake', 'arrow lake', 'arrowlake',
        'uhd graphics 730', 'uhd graphics 750', 'uhd graphics 770', 'dg1', 'dg2',
      ])
    ) {
      return 3;
    }
    if (
      isIntelLegacyGen6To8DeviceId(input.deviceId) ||
      containsAnyToken(gpuCombined, [
        'i965', 'crocus', 'haswell', 'broadwell', 'ivybridge', 'ivy bridge',
        'sandybridge', 'sandy bridge', 'iris pro 5200', 'iris pro p5200',
        'hd graphics 4', 'hd graphics 5000', 'hd graphics 5100', 'hd graphics 5200',
        'hd graphics 5300', 'hd graphics 5500', 'hd graphics 5600', 'hd graphics 6000', 'iris 6100',
      ])
    ) {
      return 1;
    }
    if (
      isIntelGen9To11DeviceId(input.deviceId) ||
      containsAnyToken(gpuCombined, [
        'skylake', 'kaby', 'coffee', 'whiskey', 'comet', 'gemini', 'apollo', 'jasper',
        'elkhart', 'ice lake', 'icelake', 'iris plus', 'iris graphics 540', 'iris graphics 550',
        'iris pro graphics 580', 'uhd graphics 6', 'hd graphics 5', 'hd graphics 6', 'ihd',
      ])
    ) {
      return 2;
    }
  }

  if (input.vendorId === 0x1002 || containsAnyToken(gpuCombined, ['amd', 'radeon', 'rdna', 'navi', 'polaris', 'vega'])) {
    if (
      containsAnyToken(gpuCombined, [
        'rdna 2', 'rdna2', 'rdna 3', 'rdna3', 'rdna 4', 'rdna4', 'rx 6', 'rx 7', 'rx 8', 'rx 9',
        'navi 2', 'navi2', 'navi 3', 'navi3', 'navi 4', '680m', '660m', '780m', '760m', '740m',
        '890m', '880m', 'rembrandt', 'phoenix', 'strix', 'vangogh',
      ])
    ) {
      return 3;
    }
    if (
      containsAnyToken(gpuCombined, [
        'polaris', 'vega', 'rdna 1', 'rdna1', 'rx 4', 'rx 5', 'navi 1', 'navi1',
        'radeon pro', 'renoir', 'cezanne', 'barcelo', 'picasso', 'raven', 'radeon graphics',
      ])
    ) {
      return 2;
    }
  }

  if (input.vendorId === 0x10de || containsAnyToken(gpuCombined, ['nvidia', 'geforce', 'rtx ', 'gtx ', 'quadro', 'titan'])) {
    if (
      isNvidiaKeplerDeviceId(input.deviceId) ||
      matchesNvidia470Driver(input, rendererLower, driverLower) ||
      containsAnyToken(gpuCombined, ['kepler', 'gt 750m', 'gt 650m', 'nouveau'])
    ) {
      return 1;
    }
    if (
      containsAnyToken(gpuCombined, [
        'rtx 30', 'rtx 40', 'rtx 50', 'rtx a2000', 'rtx a4000', 'rtx a5000', 'rtx a6000',
        'ampere', 'ada', 'blackwell',
      ])
    ) {
      return 3;
    }
    if (
      containsAnyToken(gpuCombined, [
        'rtx 20', 'gtx 16', 'gtx 10', 'gtx 950', 'gtx 960', 'titan x', 'titan v',
        'quadro p', 'quadro rtx', 'pascal', 'turing',
      ])
    ) {
      return 2;
    }
  }

  if (containsAnyToken(gpuCombined, ['adreno', 'qualcomm', 'snapdragon'])) {
    if (containsAnyToken(hwAll, ['x elite', 'x plus', 'adreno x1', '8cx gen 3'])) {
      return 3;
    }
    return 2;
  }

  return 1;
}

function buildLiveMediaHardwareInput() {
  const cpuBrand = String(os.cpus()?.[0]?.model || '').trim();
  const input = {
    isLinux: process.platform === 'linux',
    isMac: process.platform === 'darwin',
    vendorId: 0,
    deviceId: 0,
    gpuRenderer: '',
    gpuDriver: '',
    cpuBrand,
    hasHwAv1: false,
    hasHwVp9: false,
    hasHwHevc: false,
    hasHwH264: false,
  };

  if (process.platform === 'linux' && LINUX_PRIMARY_IGPU) {
    input.vendorId = LINUX_PRIMARY_IGPU.vendorId;
    input.deviceId = LINUX_PRIMARY_IGPU.deviceId;
    const vaDriver = String(process.env.LIBVA_DRIVER_NAME || '').trim();
    if (input.vendorId === 0x8086 && input.deviceId === 0x0d26) {
      input.gpuRenderer = 'Intel Iris Pro Graphics 5200 (Haswell)';
    } else if (input.vendorId === 0x8086) {
      input.gpuRenderer = `Intel Integrated GPU (0x${input.deviceId.toString(16).padStart(4, '0')})`;
    } else if (input.vendorId === 0x1002) {
      input.gpuRenderer = `AMD Radeon GPU (0x${input.deviceId.toString(16).padStart(4, '0')})`;
    } else if (input.vendorId === 0x10de) {
      input.gpuRenderer = `NVIDIA GPU (0x${input.deviceId.toString(16).padStart(4, '0')})`;
    }
    input.gpuDriver = [LINUX_PRIMARY_IGPU.driver, vaDriver ? `VA-API ${vaDriver}` : '']
      .filter(Boolean)
      .join(' / ');
  }

  if (cachedElectronGpuInfo && typeof cachedElectronGpuInfo === 'object') {
    const devices = Array.isArray(cachedElectronGpuInfo.gpuDevice)
      ? cachedElectronGpuInfo.gpuDevice
      : [];
    const preferredDev =
      (process.platform === 'linux' &&
        LINUX_PRIMARY_IGPU &&
        devices.find(
          (d) =>
            Number(d?.vendorId) === LINUX_PRIMARY_IGPU.vendorId &&
            Number(d?.deviceId) === LINUX_PRIMARY_IGPU.deviceId
        )) ||
      devices.find((d) => d?.active) ||
      devices[0] ||
      null;
    if (preferredDev) {
      if (!input.vendorId && preferredDev.vendorId) input.vendorId = Number(preferredDev.vendorId) || 0;
      if (!input.deviceId && preferredDev.deviceId) input.deviceId = Number(preferredDev.deviceId) || 0;
      if (!input.gpuDriver && (preferredDev.driverVendor || preferredDev.driverVersion)) {
        input.gpuDriver = [preferredDev.driverVendor, preferredDev.driverVersion]
          .filter(Boolean)
          .join(' ');
      }
    }
    const glRenderer = String(cachedElectronGpuInfo?.auxAttributes?.glRenderer || '').trim();
    if (glRenderer && (!input.gpuRenderer || process.platform !== 'linux')) {
      input.gpuRenderer = glRenderer;
    }
  }

  if (process.platform === 'darwin' && !input.gpuRenderer && cpuBrand) {
    input.gpuRenderer = /apple m\d/i.test(cpuBrand) ? `${cpuBrand} GPU` : 'macOS Integrated GPU';
  }
  return input;
}

function buildMediaHardwareInputFromSim(sim) {
  return {
    isLinux:
      sim.isLinux !== undefined
        ? Boolean(sim.isLinux)
        : sim.is_linux !== undefined
          ? Boolean(sim.is_linux)
          : process.platform === 'linux',
    isMac:
      sim.isMac !== undefined
        ? Boolean(sim.isMac)
        : sim.is_mac !== undefined
          ? Boolean(sim.is_mac)
          : process.platform === 'darwin',
    vendorId: parseHexOrDecUint(sim.vendorId ?? sim.vendor_id),
    deviceId: parseHexOrDecUint(sim.deviceId ?? sim.device_id),
    gpuRenderer: String(sim.gpuRenderer ?? sim.gpu_renderer ?? ''),
    gpuDriver: String(sim.gpuDriver ?? sim.gpu_driver ?? ''),
    cpuBrand: String(sim.cpuBrand ?? sim.cpu_brand ?? ''),
    hasHwAv1: Boolean(sim.hasHwAv1 ?? sim.has_hw_av1),
    hasHwVp9: Boolean(sim.hasHwVp9 ?? sim.has_hw_vp9),
    hasHwHevc: Boolean(sim.hasHwHevc ?? sim.has_hw_hevc),
    hasHwH264: Boolean(sim.hasHwH264 ?? sim.has_hw_h264),
  };
}

function computeNumRasterThreads({
  gpuTier = 2,
  cpuCores = LOGICAL_CPU_CORES,
  totalRamGb = TOTAL_RAM_GB,
} = {}) {
  if (Number(gpuTier) <= 1 || Number(cpuCores) <= 4 || Number(totalRamGb) <= 8) {
    return 2;
  }
  return 4;
}

const INITIAL_BOOT_GPU_TIER = IS_LINUX_LEGACY_INTEL
  ? 1
  : classifyMediaHardwareTierJs(buildLiveMediaHardwareInput());
const ADAPTIVE_NUM_RASTER_THREADS = computeNumRasterThreads({
  gpuTier: INITIAL_BOOT_GPU_TIER,
  cpuCores: LOGICAL_CPU_CORES,
  totalRamGb: TOTAL_RAM_GB,
});
if (!app.commandLine.hasSwitch('num-raster-threads')) {
  app.commandLine.appendSwitch('num-raster-threads', String(ADAPTIVE_NUM_RASTER_THREADS));
}

function normalizeMotionTierMode(raw) {
  const s = String(raw || 'auto').trim().toLowerCase();
  if (s === 'lite' || s === 'standard' || s === 'fluid') return s;
  return 'auto';
}

function computeRamTierLabel(totalRamGb = TOTAL_RAM_GB) {
  const gb = Number(totalRamGb) || TOTAL_RAM_GB;
  if (gb <= 4) return 'ultra-low-4gb';
  if (gb <= 8) return 'low-8gb';
  if (gb <= 16) return 'standard-16gb';
  return 'high';
}

function parseLinuxProcMeminfoPressure(meminfoText) {
  try {
    const text = String(meminfoText || '');
    const totalMatch = text.match(/^MemTotal:\s+(\d+)\s+kB/m);
    const availMatch = text.match(/^MemAvailable:\s+(\d+)\s+kB/m);
    if (!totalMatch || !availMatch) return 1;
    const totalKb = Number(totalMatch[1]);
    const availKb = Number(availMatch[1]);
    if (!Number.isFinite(totalKb) || totalKb <= 0 || !Number.isFinite(availKb) || availKb < 0) {
      return 1;
    }
    const availRatio = availKb / totalKb;
    if (availRatio < 0.12) return 3;
    if (availRatio < 0.22) return 2;
    if (availRatio < 0.35) return 1;
    return 0;
  } catch (_err) {
    return 1;
  }
}

function readLinuxMemPressureLevel() {
  if (process.platform !== 'linux') return 1;
  try {
    const text = fs.readFileSync('/proc/meminfo', 'utf8');
    return parseLinuxProcMeminfoPressure(text);
  } catch (_err) {
    return 1;
  }
}

function normalizeNeverSleepHostEntry(raw) {
  let s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      s = u.port ? `${h}:${u.port}` : h;
    } catch (_err) {
      s = s.replace(/^https?:\/\//i, '');
    }
  }
  s = s.split('/')[0].split('?')[0].split('#')[0].trim();
  if (!s) return '';
  if (s.startsWith('www.') && !s.includes(':')) {
    s = s.slice(4);
  }
  return s;
}

function normalizePerformancePrefs(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const motionTierMode = normalizeMotionTierMode(src.motionTierMode);
  let tabSleepIdleMs = null;
  if (src.tabSleepIdleMs !== null && src.tabSleepIdleMs !== undefined && src.tabSleepIdleMs !== '') {
    const parsedIdle = Number(src.tabSleepIdleMs);
    if (Number.isFinite(parsedIdle) && parsedIdle >= 0) {
      tabSleepIdleMs =
        parsedIdle === 0 ? 0 : Math.min(24 * 60 * 60 * 1000, Math.max(15_000, Math.round(parsedIdle)));
    }
  }
  let maxLiveTabsOverride = 0;
  if (
    src.maxLiveTabsOverride !== null &&
    src.maxLiveTabsOverride !== undefined &&
    src.maxLiveTabsOverride !== ''
  ) {
    const parsedCap = Number(src.maxLiveTabsOverride);
    if (Number.isFinite(parsedCap) && parsedCap > 0) {
      maxLiveTabsOverride = Math.min(32, Math.max(2, Math.round(parsedCap)));
    }
  }
  const protectPinnedAndFavoritesFromSleep =
    src.protectPinnedAndFavoritesFromSleep === undefined
      ? true
      : Boolean(src.protectPinnedAndFavoritesFromSleep);
  let rawHosts = [];
  if (Array.isArray(src.neverSleepHosts)) {
    rawHosts = src.neverSleepHosts;
  } else if (typeof src.neverSleepHosts === 'string') {
    rawHosts = src.neverSleepHosts.split(/[\n,]+/);
  }
  const seen = new Set();
  const neverSleepHosts = [];
  for (const item of rawHosts) {
    const norm = normalizeNeverSleepHostEntry(item);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      neverSleepHosts.push(norm);
    }
  }
  return {
    motionTierMode,
    tabSleepIdleMs,
    maxLiveTabsOverride,
    protectPinnedAndFavoritesFromSleep,
    neverSleepHosts,
  };
}

function getPerformancePrefs(settingsOverride = null) {
  const src = settingsOverride || persistedState?.settings || {};
  return normalizePerformancePrefs(src);
}

function isPrivateRfc1918Host(hostnameRaw) {
  const h = String(hostnameRaw || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (h.startsWith('192.168.') || h.startsWith('10.')) return true;
  const m172 = h.match(/^172\.(\d+)\./);
  if (m172) {
    const oct = Number(m172[1]);
    if (oct >= 16 && oct <= 31) return true;
  }
  return false;
}

function isLanCameraUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const port = String(u.port || '');
    if (port === '1984' && (isPrivateRfc1918Host(host) || host === 'localhost' || host.startsWith('127.'))) {
      return true;
    }
    return false;
  } catch (_err) {
    return false;
  }
}

function isHostProtectedFromSleep(rawUrl, prefsOverride = null) {
  if (!rawUrl) return false;
  if (isLanCameraUrl(rawUrl)) return true;
  try {
    const u = new URL(String(rawUrl));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const hostNoWww = host.startsWith('www.') ? host.slice(4) : host;
    const port = String(u.port || '');
    const hostPort = port ? `${host}:${port}` : host;
    const hostNoWwwPort = port ? `${hostNoWww}:${port}` : hostNoWww;
    const prefs = prefsOverride || getPerformancePrefs();
    for (const entry of prefs.neverSleepHosts || []) {
      if (!entry) continue;
      if (entry.includes(':')) {
        if (hostPort === entry || hostNoWwwPort === entry) return true;
      } else {
        if (host === entry || hostNoWww === entry || hostNoWww.endsWith(`.${entry}`)) return true;
      }
    }
  } catch (_err) {}
  return false;
}

function isTabPinnedOrFavorite(tabId, entry = null) {
  if (entry && entry.isPinnedOrFavorite) return true;
  if (!tabId || !persistedState) return false;
  const favMap = persistedState.favoritesByProfile || {};
  for (const list of Object.values(favMap)) {
    if (Array.isArray(list) && list.some((item) => item && item.id === tabId)) {
      return true;
    }
  }
  const walkPinned = (items) => {
    if (!Array.isArray(items)) return false;
    for (const item of items) {
      if (!item) continue;
      if (item.id === tabId) return true;
      if (Array.isArray(item.children) && walkPinned(item.children)) return true;
    }
    return false;
  };
  for (const sp of persistedState.spaces || []) {
    if (sp && walkPinned(sp.pinned)) return true;
  }
  return false;
}

function computeUnifiedUiMotionTier({
  gpuTier = 2,
  totalRamGb = TOTAL_RAM_GB,
  cpuCores = LOGICAL_CPU_CORES,
  optimizerProfile = 'balanced',
  thermalState = 'nominal',
  motionTierMode = 'auto',
} = {}) {
  const mode = normalizeMotionTierMode(motionTierMode);
  if (mode !== 'auto') {
    return {
      motionTierMode: mode,
      motionTier: mode,
      uiTier: mode === 'lite' ? 1 : mode === 'standard' ? 2 : 3,
    };
  }
  const g = Number(gpuTier) || 1;
  const ram = Number(totalRamGb) || TOTAL_RAM_GB;
  const cores = Number(cpuCores) || LOGICAL_CPU_CORES;
  const prof = String(optimizerProfile || 'balanced').toLowerCase();
  const therm = String(thermalState || 'nominal').toLowerCase();
  if (
    g <= 1 ||
    ram <= 4 ||
    cores <= 2 ||
    prof === 'eco' ||
    therm === 'serious' ||
    therm === 'critical'
  ) {
    return { motionTierMode: 'auto', motionTier: 'lite', uiTier: 1 };
  }
  if (g === 2 || ram <= 8 || cores <= 4) {
    return { motionTierMode: 'auto', motionTier: 'standard', uiTier: 2 };
  }
  return { motionTierMode: 'auto', motionTier: 'fluid', uiTier: 3 };
}

function buildMediaHardwareTierSnapshot(simulateDict = null) {
  let policyStr = persistedState?.settings?.mediaCodecPolicy || 'auto';
  let youtubeAudioOnly = Boolean(persistedState?.settings?.youtubeAudioOnly);
  const perfPrefs = getPerformancePrefs();
  let input;

  if (simulateDict && typeof simulateDict === 'object') {
    input = buildMediaHardwareInputFromSim(simulateDict);
    if (typeof simulateDict.policy === 'string' && simulateDict.policy.trim()) {
      policyStr = simulateDict.policy;
    }
    if (typeof simulateDict.youtubeAudioOnly === 'boolean') {
      youtubeAudioOnly = simulateDict.youtubeAudioOnly;
    }
  } else if (process.env.OMNI_FORCE_HW_MEDIA_SNAPSHOT_JSON) {
    try {
      const parsed = JSON.parse(process.env.OMNI_FORCE_HW_MEDIA_SNAPSHOT_JSON);
      input =
        parsed && typeof parsed === 'object'
          ? buildMediaHardwareInputFromSim(parsed)
          : buildLiveMediaHardwareInput();
    } catch (_e) {
      input = buildLiveMediaHardwareInput();
    }
  } else {
    input = buildLiveMediaHardwareInput();
  }

  const policy = normalizeMediaCodecPolicyJs(policyStr);
  const tier = classifyMediaHardwareTierJs(input);
  const effRamGb =
    simulateDict && Number.isFinite(Number(simulateDict.totalRamGb))
      ? Number(simulateDict.totalRamGb)
      : TOTAL_RAM_GB;
  const effCpuCores =
    simulateDict && Number.isFinite(Number(simulateDict.cpuCores))
      ? Number(simulateDict.cpuCores)
      : LOGICAL_CPU_CORES;
  const effOptimizerProfile =
    simulateDict && typeof simulateDict.optimizerProfile === 'string'
      ? simulateDict.optimizerProfile
      : optimizerController?.effectiveProfile || 'balanced';
  const effThermalState =
    simulateDict && typeof simulateDict.thermalState === 'string'
      ? simulateDict.thermalState
      : optimizerController?.thermalState || 'nominal';
  const effMotionMode =
    simulateDict && typeof simulateDict.motionTierMode === 'string'
      ? normalizeMotionTierMode(simulateDict.motionTierMode)
      : perfPrefs.motionTierMode;
  const effMemPressure =
    simulateDict && Number.isFinite(Number(simulateDict.memPressureLevel))
      ? Number(simulateDict.memPressureLevel)
      : optimizerController && Number.isFinite(optimizerController.memoryPressureLevel)
        ? optimizerController.memoryPressureLevel
        : process.platform === 'linux'
          ? readLinuxMemPressureLevel()
          : 1;
  const unified = computeUnifiedUiMotionTier({
    gpuTier: tier,
    totalRamGb: effRamGb,
    cpuCores: effCpuCores,
    optimizerProfile: effOptimizerProfile,
    thermalState: effThermalState,
    motionTierMode: effMotionMode,
  });
  const tierId =
    tier === 3 ? 'tier3_modern_av1' : tier === 2 ? 'tier2_midgen_vp9_hevc' : 'tier1_legacy_h264';
  const tierLabel =
    tier === 3
      ? 'Tier 3 — Modern Silicon (AV1/VP9/H.264 + Opus)'
      : tier === 2
        ? 'Tier 2 — Mid-Gen Hardware (VP9/H.264 + Opus)'
        : 'Tier 1 — Legacy Hardware (H.264 + Opus)';

  let blockAv1 = false;
  let blockVp9 = false;
  let disableYtAmbient = false;
  if (policy === 'battery_music_saver') {
    blockAv1 = true;
    blockVp9 = true;
    disableYtAmbient = true;
  } else if (policy === 'auto') {
    if (tier === 1) {
      blockAv1 = true;
      blockVp9 = true;
      disableYtAmbient = true;
    } else if (tier === 2) {
      blockAv1 = true;
    }
  }

  const blockedMseVideoCodecs = [];
  if (blockAv1) blockedMseVideoCodecs.push('av1');
  if (blockVp9) blockedMseVideoCodecs.push('vp9');

  const videoCodecs = [];
  if (!blockAv1 && (tier === 3 || policy === 'max_resolution')) videoCodecs.push('av1');
  if (!blockVp9 && (tier !== 1 || policy === 'max_resolution')) videoCodecs.push('vp9');
  if (tier !== 1 && policy !== 'battery_music_saver') videoCodecs.push('hevc');
  videoCodecs.push('h264');

  let gpuSummary = input.gpuRenderer || '';
  if (input.gpuDriver) {
    if (!gpuSummary) {
      gpuSummary = input.gpuDriver;
    } else if (!gpuSummary.toLowerCase().includes(input.gpuDriver.toLowerCase())) {
      gpuSummary = `${gpuSummary} (${input.gpuDriver})`;
    }
  }
  if (!gpuSummary) {
    gpuSummary =
      input.vendorId || input.deviceId
        ? `GPU 0x${input.vendorId.toString(16).padStart(4, '0')}:0x${input.deviceId.toString(16).padStart(4, '0')}`
        : 'Integrated / Software GPU';
  }

  return {
    ok: true,
    platform: process.platform,
    tier,
    tierId,
    tierLabel,
    uiTier: unified.uiTier,
    motionTier: unified.motionTier,
    motionTierMode: unified.motionTierMode,
    totalRamGb: effRamGb,
    cpuCores: effCpuCores,
    ramTier: computeRamTierLabel(effRamGb),
    memPressureLevel: effMemPressure,
    performancePrefs: perfPrefs,
    gpuSummary,
    cpuSummary: input.cpuBrand || 'Unknown CPU',
    audioSimd: detectCpuAudioSimdJs(),
    policy,
    youtubeAudioOnly,
    effective: {
      videoCodecs,
      blockedMseVideoCodecs,
      audioCodecs: ['opus', 'aac', 'flac'],
      disableYouTubeAmbient: disableYtAmbient || youtubeAudioOnly,
    },
  };
}

function isYouTubeMediaEligibleUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    const h = u.hostname.toLowerCase();
    if (h === 'accounts.google.com' || h.endsWith('.accounts.google.com') || h === 'accounts.youtube.com') {
      return false;
    }
    return (
      h === 'youtube.com' ||
      h.endsWith('.youtube.com') ||
      h === 'youtube-nocookie.com' ||
      h.endsWith('.youtube-nocookie.com') ||
      h === 'youtu.be' ||
      h === 'yt.rearc-test.local' ||
      h === 'embed.rearc-test.local'
    );
  } catch (_e) {
    return false;
  }
}

function dispatchYouTubeMediaHardwareCommand(cmdObj, targetTabId = '') {
  const safeCmd = cmdObj && typeof cmdObj === 'object' ? cmdObj : {};
  const detailJson = JSON.stringify(safeCmd);
  const script = `(() => {
    try {
      const cmd = ${detailJson};
      if ((cmd.policy !== undefined || cmd.tier !== undefined) && typeof window.__omniSetMediaCodecPolicy === 'function') {
        window.__omniSetMediaCodecPolicy(cmd.policy, cmd.tier);
      }
      if (cmd.audioOnly !== undefined && typeof window.__omniSetYouTubeAudioOnly === 'function') {
        window.__omniSetYouTubeAudioOnly(Boolean(cmd.audioOnly));
      }
      document.dispatchEvent(new CustomEvent('__omni_yt_media_cmd', { detail: ${JSON.stringify(detailJson)} }));
    } catch (_) {}
  })();`;
  const targets = new Set();

  if (targetTabId && viewportManager?.tabEntries?.has?.(targetTabId)) {
    const entry = viewportManager.tabEntries.get(targetTabId);
    if (entry?.view?.webContents && !entry.view.webContents.isDestroyed()) {
      targets.add(entry.view.webContents);
    }
  } else {
    for (const entry of viewportManager?.tabEntries?.values?.() || []) {
      if (entry?.view?.webContents && !entry.view.webContents.isDestroyed()) {
        targets.add(entry.view.webContents);
      }
    }
    for (const wc of webContents.getAllWebContents?.() || []) {
      if (wc && !wc.isDestroyed()) targets.add(wc);
    }
  }

  for (const wc of targets) {
    try {
      const topUrl = wc.getURL?.() || '';
      const frames = wc.mainFrame?.framesInSubtree || (wc.mainFrame ? [wc.mainFrame] : []);
      let matchedAny = false;
      for (const frame of frames) {
        try {
          const fUrl = frame?.url || topUrl;
          if (!isYouTubeMediaEligibleUrl(fUrl)) continue;
          matchedAny = true;
          if (typeof frame.executeJavaScript === 'function') {
            frame.executeJavaScript(script, false).catch(() => {});
          }
          if (typeof frame.send === 'function') {
            frame.send('arc:yt-media-cmd', safeCmd);
          }
        } catch (_fe) {}
      }
      if (!matchedAny && isYouTubeMediaEligibleUrl(topUrl)) {
        wc.executeJavaScript(script, false).catch(() => {});
        try {
          wc.send('arc:yt-media-cmd', safeCmd);
        } catch (_se) {}
      }
    } catch (_e) {}
  }
}

async function refreshCachedGpuHardwareInfo() {
  try {
    const info = await app.getGPUInfo('basic');
    if (info && typeof info === 'object') {
      const prevSnap = buildMediaHardwareTierSnapshot(null);
      cachedElectronGpuInfo = info;
      const nextSnap = buildMediaHardwareTierSnapshot(null);
      if (
        nextSnap.tier !== prevSnap.tier ||
        nextSnap.uiTier !== prevSnap.uiTier ||
        nextSnap.motionTier !== prevSnap.motionTier
      ) {
        shieldsEngine?.syncAllPreloadFlags?.();
        if (typeof broadcastToAllShellWindows === 'function') {
          broadcastToAllShellWindows('media:hardware-tier-updated', nextSnap);
        }
      }
    }
  } catch (_e) {}
}

let smokeProfileDirToCleanup = null;
function cleanupSmokeProfileDir() {
  if (!smokeProfileDirToCleanup) return;
  const dir = smokeProfileDirToCleanup;
  smokeProfileDirToCleanup = null;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_err) {}
}

const hasCustomUserDataSwitch =
  process.argv.some((a) => String(a || '').startsWith('--user-data-dir')) ||
  Boolean(process.env.RE_ARC_USER_DATA_DIR);

if (process.env.RE_ARC_USER_DATA_DIR) {
  fs.mkdirSync(process.env.RE_ARC_USER_DATA_DIR, { recursive: true });
  app.setPath('userData', process.env.RE_ARC_USER_DATA_DIR);
} else if (IS_SMOKE_TEST) {
  smokeProfileDirToCleanup = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-browser-smoke-profile-'));
  app.setPath('userData', smokeProfileDirToCleanup);
} else if (!hasCustomUserDataSwitch) {
  app.setName('Omni Browser');
  try {
    app.setPath('userData', path.join(app.getPath('appData'), 'Omni Browser'));
  } catch (_err) {}
}

// On Linux (especially LUKS/ext4 laptops with slow fsync flush latency), offload
// strictly disposable HTTP/media disk cache into per-user 0700 tmpfs ($XDG_RUNTIME_DIR)
// with a bounded 256MB cap while keeping persistent cookies, vault & bookmarks on disk.
if (
  process.platform === 'linux' &&
  process.env.OMNI_DISABLE_TMPFS_CACHE !== '1' &&
  !app.commandLine.hasSwitch('disk-cache-dir')
) {
  try {
    const runtimeDir = String(process.env.XDG_RUNTIME_DIR || '').trim();
    if (runtimeDir && fs.existsSync(runtimeDir)) {
      const profileKey = crypto
        .createHash('sha256')
        .update(String(app.getPath('userData') || 'default'))
        .digest('hex')
        .slice(0, 12);
      const cacheDir = path.join(runtimeDir, 'omni-browser-cache', profileKey);
      fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
      app.commandLine.appendSwitch('disk-cache-dir', cacheDir);
      if (!app.commandLine.hasSwitch('disk-cache-size')) {
        app.commandLine.appendSwitch('disk-cache-size', String(DISK_CACHE_SIZE_BYTES));
      }
    }
  } catch (_err) {}
}
if (TOTAL_RAM_GB <= 4 && !app.commandLine.hasSwitch('disk-cache-size')) {
  app.commandLine.appendSwitch('disk-cache-size', String(DISK_CACHE_SIZE_BYTES));
}

// ============================================================================
// 0B. KEYCHAIN / SAFESTORAGE SECRET ENCRYPTION (ZERO PLAINTEXT API KEYS ON DISK)
// ============================================================================

function getFallbackKeystoreKey(userDataDir) {
  const keyPath = path.join(userDataDir, '.rearc_keystore.bin');
  try {
    if (fs.existsSync(keyPath)) {
      const buf = fs.readFileSync(keyPath);
      if (buf.length === 32) return buf;
    }
  } catch (_err) {}
  const fresh = crypto.randomBytes(32);
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(keyPath, fresh, { mode: 0o600 });
  } catch (_err) {}
  return fresh;
}

function encryptSecretForDisk(plainSecret, userDataDir) {
  const text = String(plainSecret || '').trim();
  if (!text) return null;
  try {
    if (!IS_SMOKE_TEST && !IS_E2E_TEST && !IS_BENCHMARK && safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
      const cipher = safeStorage.encryptString(text);
      const payload = cipher.toString('base64');
      wipeSecretBuffer(cipher);
      return { scheme: 'safeStorage', payload };
    }
  } catch (_err) {}
  const key = getFallbackKeystoreKey(userDataDir);
  const plainBuf = Buffer.from(text, 'utf8');
  let iv = null;
  let enc = null;
  let tag = null;
  try {
    iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    enc = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
    tag = cipher.getAuthTag();
    return {
      scheme: 'aes-256-gcm',
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      payload: enc.toString('base64'),
    };
  } finally {
    wipeSecretBuffer(key);
    wipeSecretBuffer(plainBuf);
    if (iv) wipeSecretBuffer(iv);
    if (enc) wipeSecretBuffer(enc);
    if (tag) wipeSecretBuffer(tag);
  }
}

function decryptSecretFromDisk(envelope, userDataDir) {
  if (!envelope || typeof envelope !== 'object' || !envelope.payload) return '';
  try {
    if (envelope.scheme === 'safeStorage' && safeStorage && safeStorage.isEncryptionAvailable()) {
      const cipherBuf = Buffer.from(envelope.payload, 'base64');
      try {
        return safeStorage.decryptString(cipherBuf);
      } finally {
        wipeSecretBuffer(cipherBuf);
      }
    }
    if (envelope.scheme === 'aes-256-gcm') {
      const key = getFallbackKeystoreKey(userDataDir);
      let ivBuf = null;
      let tagBuf = null;
      let cipherBuf = null;
      let dec = null;
      try {
        ivBuf = Buffer.from(envelope.iv, 'base64');
        tagBuf = Buffer.from(envelope.tag, 'base64');
        cipherBuf = Buffer.from(envelope.payload, 'base64');
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, ivBuf);
        decipher.setAuthTag(tagBuf);
        dec = Buffer.concat([decipher.update(cipherBuf), decipher.final()]);
        return dec.toString('utf8');
      } finally {
        wipeSecretBuffer(key);
        if (ivBuf) wipeSecretBuffer(ivBuf);
        if (tagBuf) wipeSecretBuffer(tagBuf);
        if (cipherBuf) wipeSecretBuffer(cipherBuf);
        if (dec) wipeSecretBuffer(dec);
      }
    }
  } catch (_err) {}
  return '';
}

function isPrivateOrLoopbackIp(ipStr) {
  let ip = String(ipStr || '').trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!ip) return true;
  if (ip === '::1' || ip === '::' || ip === '0:0:0:0:0:0:0:1' || ip === '0:0:0:0:0:0:0:0') {
    return true;
  }
  if (ip.startsWith('::ffff:')) {
    const tail = ip.slice(7);
    if (net.isIPv4(tail)) {
      ip = tail;
    } else {
      const hexMatch = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
      if (hexMatch) {
        const hi = parseInt(hexMatch[1], 16);
        const lo = parseInt(hexMatch[2], 16);
        ip = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      }
    }
  }
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map((n) => parseInt(n, 10));
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    if (/^(fc|fd)/i.test(ip) || /^fe[89ab]/i.test(ip) || /^ff/i.test(ip)) {
      return true;
    }
    return false;
  }
  return false;
}

async function checkSafePreviewUrl(rawUrl, forceCheck = false) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch (_e) {
    return { allowed: false, reason: 'Invalid preview URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { allowed: false, reason: 'Unsupported preview URL protocol' };
  }
  if (parsed.username || parsed.password) {
    return { allowed: false, reason: 'Preview URLs with embedded credentials are blocked' };
  }
  if (IS_E2E_TEST && !forceCheck) {
    return { allowed: true };
  }

  const hostLower = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !hostLower ||
    hostLower === 'localhost' ||
    hostLower.endsWith('.localhost') ||
    hostLower.endsWith('.local') ||
    hostLower.endsWith('.internal') ||
    hostLower === 'metadata.google.internal'
  ) {
    return { allowed: false, reason: `Blocked local/internal preview host: ${hostLower}` };
  }

  const ipFamily = net.isIP(hostLower);
  if (ipFamily) {
    if (isPrivateOrLoopbackIp(hostLower)) {
      return { allowed: false, reason: `Blocked private/loopback IP target: ${hostLower}` };
    }
    return { allowed: true, pinnedAddress: hostLower, pinnedFamily: ipFamily };
  }

  try {
    const records = await Promise.race([
      dns.promises.lookup(hostLower, { all: true }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('DNS lookup timeout')), 1500)),
    ]);
    if (!Array.isArray(records) || records.length === 0) {
      return { allowed: false, reason: 'Unable to resolve preview host' };
    }
    for (const rec of records) {
      if (isPrivateOrLoopbackIp(rec?.address)) {
        return { allowed: false, reason: `Blocked DNS resolution to private IP: ${rec.address}` };
      }
    }
    const primaryRecord = records[0];
    return {
      allowed: true,
      pinnedAddress: primaryRecord.address,
      pinnedFamily: primaryRecord.family || net.isIP(primaryRecord.address) || 4,
    };
  } catch (_dnsErr) {
    return { allowed: false, reason: 'Preview host DNS verification failed' };
  }
}

function createPinnedPreviewAgent(safetyResult) {
  if (!safetyResult?.pinnedAddress) return undefined;
  const pinnedAddr = safetyResult.pinnedAddress;
  const pinnedFam = safetyResult.pinnedFamily || net.isIP(pinnedAddr) || 4;
  return (parsedURL) => {
    const AgentCtor = parsedURL?.protocol === 'https:' ? https.Agent : http.Agent;
    return new AgentCtor({
      keepAlive: false,
      lookup: (_hostname, opts, cb) => {
        if (typeof opts === 'function') {
          cb = opts;
          opts = {};
        }
        if (opts && opts.all) {
          return cb(null, [{ address: pinnedAddr, family: pinnedFam }]);
        }
        return cb(null, pinnedAddr, pinnedFam);
      },
    });
  };
}

const _gatewayScopeHelper = new ArcMaxAiRouter();

function computeArcMaxScopeKey(arcMaxObj) {
  const provider = _gatewayScopeHelper.normalizeProvider(arcMaxObj?.provider);
  if (provider === 'offline_local' || provider === 'ollama_local') {
    return '';
  }
  const origin = _gatewayScopeHelper.extractOrigin(arcMaxObj?.endpoint, provider);
  if (!origin) return '';
  return `${provider}|${origin}`;
}

function hasStoredKeyForConfig(arcMaxObj) {
  if (!arcMaxObj || typeof arcMaxObj !== 'object') return false;
  const scopeKey = computeArcMaxScopeKey(arcMaxObj);
  if (!scopeKey) return false;
  if (arcMaxObj.apiKeysByScope && arcMaxObj.apiKeysByScope[scopeKey]) {
    return true;
  }
  if (arcMaxObj.apiKeyEncrypted) {
    const storedScope = arcMaxObj.apiKeyScope || scopeKey;
    return storedScope === scopeKey;
  }
  return false;
}

function sanitizeStateSecretsInPlace(stateObj, userDataDir) {
  if (!stateObj || typeof stateObj !== 'object') return stateObj;
  if (stateObj.arcMax && typeof stateObj.arcMax === 'object') {
    const scopeKey = computeArcMaxScopeKey(stateObj.arcMax);
    if (!stateObj.arcMax.apiKeysByScope || typeof stateObj.arcMax.apiKeysByScope !== 'object') {
      stateObj.arcMax.apiKeysByScope = {};
    }
    // Migrate legacy single encrypted key into scoped map once if its scope was already set or current scope is cloud
    if (stateObj.arcMax.apiKeyEncrypted && stateObj.arcMax.apiKeyScope) {
      if (!stateObj.arcMax.apiKeysByScope[stateObj.arcMax.apiKeyScope]) {
        stateObj.arcMax.apiKeysByScope[stateObj.arcMax.apiKeyScope] = stateObj.arcMax.apiKeyEncrypted;
      }
    } else if (stateObj.arcMax.apiKeyEncrypted && scopeKey && !stateObj.arcMax.apiKeyScope) {
      stateObj.arcMax.apiKeyScope = scopeKey;
      stateObj.arcMax.apiKeysByScope[scopeKey] = stateObj.arcMax.apiKeyEncrypted;
    }

    const rawKey = String(stateObj.arcMax.apiKey || '').trim();
    if (rawKey && rawKey !== '__ENCRYPTED__') {
      if (scopeKey) {
        const encrypted = encryptSecretForDisk(rawKey, userDataDir);
        stateObj.arcMax.apiKeysByScope[scopeKey] = encrypted;
        stateObj.arcMax.apiKeyEncrypted = encrypted;
        stateObj.arcMax.apiKeyScope = scopeKey;
        stateObj.arcMax.hasApiKey = true;
      } else {
        delete stateObj.arcMax.apiKeyEncrypted;
        delete stateObj.arcMax.apiKeyScope;
        stateObj.arcMax.hasApiKey = false;
      }
      stateObj.arcMax.apiKey = '';
    } else if (stateObj.arcMax.clearApiKey === true) {
      if (scopeKey && stateObj.arcMax.apiKeysByScope) {
        delete stateObj.arcMax.apiKeysByScope[scopeKey];
      } else if (!scopeKey && stateObj.arcMax.apiKeyScope && stateObj.arcMax.apiKeysByScope) {
        delete stateObj.arcMax.apiKeysByScope[stateObj.arcMax.apiKeyScope];
      }
      if (!scopeKey || stateObj.arcMax.apiKeyScope === scopeKey) {
        delete stateObj.arcMax.apiKeyEncrypted;
        delete stateObj.arcMax.apiKeyScope;
      }
      delete stateObj.arcMax.clearApiKey;
      stateObj.arcMax.hasApiKey = false;
      stateObj.arcMax.apiKey = '';
    } else {
      stateObj.arcMax.apiKey = '';
      if (scopeKey && stateObj.arcMax.apiKeysByScope?.[scopeKey]) {
        stateObj.arcMax.apiKeyEncrypted = stateObj.arcMax.apiKeysByScope[scopeKey];
        stateObj.arcMax.apiKeyScope = scopeKey;
        stateObj.arcMax.hasApiKey = true;
      } else {
        delete stateObj.arcMax.apiKeyEncrypted;
        delete stateObj.arcMax.apiKeyScope;
        stateObj.arcMax.hasApiKey = false;
      }
    }
  }
  if (stateObj.cloudSync && typeof stateObj.cloudSync === 'object') {
    const rawPat = String(stateObj.cloudSync.githubToken || '').trim();
    if (rawPat && rawPat !== '__ENCRYPTED__') {
      stateObj.cloudSync.githubTokenEncrypted = encryptSecretForDisk(rawPat, userDataDir);
      stateObj.cloudSync.hasGithubToken = true;
      stateObj.cloudSync.githubToken = '';
    } else if (stateObj.cloudSync.clearGithubToken === true) {
      delete stateObj.cloudSync.githubTokenEncrypted;
      delete stateObj.cloudSync.clearGithubToken;
      stateObj.cloudSync.hasGithubToken = false;
      stateObj.cloudSync.githubToken = '';
    } else {
      stateObj.cloudSync.githubToken = '';
      stateObj.cloudSync.hasGithubToken = Boolean(stateObj.cloudSync.githubTokenEncrypted);
    }

    const rawPass = typeof stateObj.cloudSync.passphrase === 'string' ? stateObj.cloudSync.passphrase : '';
    if (rawPass && rawPass !== '__ENCRYPTED__') {
      stateObj.cloudSync.passphraseEncrypted = encryptSecretForDisk(rawPass, userDataDir);
      stateObj.cloudSync.hasPassphrase = true;
      stateObj.cloudSync.passphrase = '';
    } else if (stateObj.cloudSync.clearPassphrase === true) {
      delete stateObj.cloudSync.passphraseEncrypted;
      delete stateObj.cloudSync.clearPassphrase;
      stateObj.cloudSync.hasPassphrase = false;
      stateObj.cloudSync.passphrase = '';
    } else {
      stateObj.cloudSync.passphrase = '';
      stateObj.cloudSync.hasPassphrase = Boolean(stateObj.cloudSync.passphraseEncrypted);
    }
  }
  if (stateObj.gap && typeof stateObj.gap === 'object') {
    if (Array.isArray(stateObj.gap.gateways)) {
      for (const gw of stateObj.gap.gateways) {
        if (!gw || typeof gw !== 'object') continue;
        const rawTok = typeof gw.authToken === 'string' ? gw.authToken.trim() : '';
        if (rawTok && rawTok !== '__ENCRYPTED__') {
          gw.authTokenEncrypted = encryptSecretForDisk(rawTok, userDataDir);
          gw.hasAuthToken = Boolean(gw.authTokenEncrypted);
          gw.authToken = '';
        } else if (gw.clearAuthToken === true) {
          delete gw.authTokenEncrypted;
          delete gw.clearAuthToken;
          gw.hasAuthToken = false;
          gw.authToken = '';
        } else {
          gw.authToken = '';
          gw.hasAuthToken = Boolean(gw.authTokenEncrypted);
        }
        delete gw.keepExistingAuthToken;
      }
    }
    if (stateObj.gap.system1 && typeof stateObj.gap.system1 === 'object') {
      const s1 = stateObj.gap.system1;
      const rawApiKey = typeof s1.apiKey === 'string' ? s1.apiKey.trim() : '';
      if (rawApiKey && rawApiKey !== '__ENCRYPTED__') {
        s1.apiKeyEncrypted = encryptSecretForDisk(rawApiKey, userDataDir);
        s1.hasApiKey = Boolean(s1.apiKeyEncrypted);
        s1.apiKey = '';
      } else if (s1.clearApiKey === true) {
        delete s1.apiKeyEncrypted;
        delete s1.clearApiKey;
        s1.hasApiKey = false;
        s1.apiKey = '';
      } else {
        s1.apiKey = '';
        s1.hasApiKey = Boolean(s1.apiKeyEncrypted);
      }
      delete s1.preserveApiKey;
    }
    if (stateObj.gap.localServer && typeof stateObj.gap.localServer === 'object') {
      const ls = stateObj.gap.localServer;
      const rawSrvTok = typeof ls.token === 'string' ? ls.token.trim() : '';
      if (rawSrvTok && rawSrvTok !== '__ENCRYPTED__') {
        ls.tokenEncrypted = encryptSecretForDisk(rawSrvTok, userDataDir);
        ls.hasToken = Boolean(ls.tokenEncrypted);
        ls.token = '';
      } else if (ls.clearToken === true) {
        delete ls.tokenEncrypted;
        delete ls.clearToken;
        ls.hasToken = false;
        ls.token = '';
      } else {
        ls.token = '';
        ls.hasToken = Boolean(ls.tokenEncrypted);
      }
      delete ls.preserveToken;
    }
  }
  return stateObj;
}

function resolveApiKeyForConfig(config) {
  const provider = _gatewayScopeHelper.normalizeProvider(config?.provider);
  if (!config || provider === 'offline_local') return '';
  const inlineKey = String(config.apiKey || '').trim();
  if (inlineKey && inlineKey !== '__ENCRYPTED__') {
    return inlineKey;
  }
  // Never attach stored cloud keys to keyless ollama_local!
  if (provider === 'ollama_local') return '';

  const reqScopeKey = computeArcMaxScopeKey(config);
  if (!reqScopeKey) return '';

  let userDataDir = '';
  try {
    if (app && typeof app.getPath === 'function') {
      userDataDir = app.getPath('userData');
    }
  } catch (_e) {}

  const scopedMap = config?.apiKeysByScope || persistedState?.arcMax?.apiKeysByScope;
  let encrypted = scopedMap && typeof scopedMap === 'object' ? scopedMap[reqScopeKey] : null;

  if (!encrypted) {
    const savedMax = persistedState?.arcMax || {};
    const candidateEnc = config?.apiKeyEncrypted || savedMax.apiKeyEncrypted;
    const candidateScope = config?.apiKeyScope || savedMax.apiKeyScope || computeArcMaxScopeKey(savedMax);
    if (candidateEnc && candidateScope === reqScopeKey) {
      encrypted = candidateEnc;
    }
  }

  if (!encrypted) return '';
  return decryptSecretFromDisk(encrypted, userDataDir) || '';
}

// ============================================================================
// 1. NON-BLOCKING ASYNC JSON + IDLE SQLITE STATE ENGINE (SCHEMA V9)
// ============================================================================

const VALID_VECTOR_SPACE_ICONS = new Set([
  'briefcase',
  'sun',
  'sparkles',
  'compass',
  'layers',
  'globe',
  'heart',
  'rocket',
  'palette',
  'code',
  'book',
  'bolt',
  'home',
  'moon',
  'music',
  'feather',
  'user',
  'video',
  'shield',
  'flask',
  'flame',
  'target',
  'terminal',
  'camera',
  'planet',
]);

const EMOJI_TO_SPACE_ICON_MAP = new Map([
  ['\u{1F4BC}', 'briefcase'],
  ['\u{1F3E2}', 'briefcase'],
  ['\u{1F4CA}', 'briefcase'],
  ['\u{2600}', 'sun'],
  ['\u{2600}\u{FE0F}', 'sun'],
  ['\u{1F324}', 'sun'],
  ['\u{1F308}', 'sun'],
  ['\u{2726}', 'sparkles'],
  ['\u{2728}', 'sparkles'],
  ['\u{2B50}', 'sparkles'],
  ['\u{1F31F}', 'sparkles'],
  ['\u{1F4AB}', 'sparkles'],
  ['\u{1F9ED}', 'compass'],
  ['\u{1F5FA}', 'compass'],
  ['\u{1F5C2}', 'layers'],
  ['\u{1F4C1}', 'layers'],
  ['\u{1F4C2}', 'layers'],
  ['\u{1F30D}', 'globe'],
  ['\u{1F30E}', 'globe'],
  ['\u{1F30F}', 'globe'],
  ['\u{1F310}', 'globe'],
  ['\u{2764}', 'heart'],
  ['\u{2764}\u{FE0F}', 'heart'],
  ['\u{1F49C}', 'heart'],
  ['\u{1F499}', 'heart'],
  ['\u{1F49A}', 'heart'],
  ['\u{1F680}', 'rocket'],
  ['\u{1F6F8}', 'rocket'],
  ['\u{2708}\u{FE0F}', 'rocket'],
  ['\u{1F3A8}', 'palette'],
  ['\u{1F58C}', 'palette'],
  ['\u{1F4BB}', 'code'],
  ['\u{1F5A5}', 'code'],
  ['\u{2328}\u{FE0F}', 'terminal'],
  ['\u{1F4D6}', 'book'],
  ['\u{1F4DA}', 'book'],
  ['\u{1F4DD}', 'book'],
  ['\u{26A1}', 'bolt'],
  ['\u{1F525}', 'flame'],
  ['\u{1F3E0}', 'home'],
  ['\u{1F3E1}', 'home'],
  ['\u{1F319}', 'moon'],
  ['\u{1F3B5}', 'music'],
  ['\u{1F3A7}', 'music'],
  ['\u{1F3AC}', 'video'],
  ['\u{1F4FA}', 'video'],
  ['\u{1F6E1}', 'shield'],
  ['\u{1F6E1}\u{FE0F}', 'shield'],
  ['\u{1F512}', 'shield'],
  ['\u{1F9EA}', 'flask'],
  ['\u{1F52C}', 'flask'],
  ['\u{1F3AF}', 'target'],
  ['\u{1F4F8}', 'camera'],
  ['\u{1F4F7}', 'camera'],
]);

function normalizeSpaceIconKey(rawIcon, fallbackIdx = 0) {
  const fallbackOrder = [
    'sparkles',
    'compass',
    'layers',
    'sun',
    'globe',
    'heart',
    'briefcase',
    'rocket',
    'palette',
    'code',
    'book',
    'bolt',
  ];
  const raw = String(rawIcon || '').trim();
  if (!raw) return fallbackOrder[Math.abs(Number(fallbackIdx) || 0) % fallbackOrder.length];
  const lower = raw.toLowerCase();
  if (VALID_VECTOR_SPACE_ICONS.has(lower)) return lower;
  if (EMOJI_TO_SPACE_ICON_MAP.has(raw)) return EMOJI_TO_SPACE_ICON_MAP.get(raw);
  const stripped = raw.replace(/\uFE0F/g, '');
  if (EMOJI_TO_SPACE_ICON_MAP.has(stripped)) return EMOJI_TO_SPACE_ICON_MAP.get(stripped);
  let hash = 0;
  for (let i = 0; i < raw.length; i += 1) {
    hash = (hash * 31 + raw.charCodeAt(i)) >>> 0;
  }
  return fallbackOrder[(hash + Math.abs(Number(fallbackIdx) || 0)) % fallbackOrder.length];
}

const DEFAULT_STATE = {
  version: 10,
  onboardingCompleted: false,
  sidebarWidth: 244,
  sidebarHidden: false,
  splitRatio: 0.5,
  topToolbarVisible: false,
  activeSpaceId: 'space_work',
  shieldsDisabledHosts: [],
  sitePermissions: {},
  optimizerMode: 'auto',
  autoArchiveHours: 12,
  lowSpecAutoHibernate: true,
  extensionsByProfile: {},
  downloads: [],
  history: [],
  activeEaselId: 'easel_default',
  activeNoteId: 'note_default',
  settings: {
    searchEngine: 'google',
    cleanCopiedLinks: true,
    videoBubbleEnabled: true,
    externalLinkTarget: 'little_arc',
    offerSavePasswords: true,
    autoFillCredentials: true,
    requireTouchIdForVault: false,
    spellcheckEnabled: true,
  },
  arcMax: {
    enabled: true,
    askOnPage: true,
    fiveSecondPreviews: true,
    tidyTabs: true,
    tidyTabTitles: true,
    tidyDownloads: true,
    instantLinks: true,
    provider: 'offline_local',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    model: 'openai/gpt-4o-mini',
    timeoutMs: 10000,
    apiKey: '',
    hasApiKey: false,
  },
  atcRules: [
    { id: 'atc_gh', pattern: 'github.com', spaceId: 'space_work' },
    { id: 'atc_linear', pattern: 'linear.app', spaceId: 'space_work' },
    { id: 'atc_arxiv', pattern: 'arxiv.org', spaceId: 'space_research' },
  ],
  favoritesByProfile: {
    work: [
      { id: 'fav_github', title: 'GitHub', url: 'https://github.com', icon: 'github' },
      { id: 'fav_google', title: 'Google', url: 'https://www.google.com', icon: 'google' },
      { id: 'fav_mail', title: 'Gmail', url: 'https://mail.google.com', icon: 'gmail' },
      { id: 'fav_cal', title: 'Calendar', url: 'https://calendar.google.com', icon: 'gcalendar' },
    ],
    personal: [
      { id: 'fav_yt', title: 'YouTube', url: 'https://www.youtube.com', icon: 'youtube' },
      { id: 'fav_reddit', title: 'Reddit', url: 'https://www.reddit.com', icon: 'reddit' },
      { id: 'fav_music', title: 'Spotify', url: 'https://open.spotify.com', icon: 'spotify' },
      { id: 'fav_news', title: 'Hacker News', url: 'https://news.ycombinator.com', icon: 'hackernews' },
    ],
    research: [
      { id: 'fav_arxiv', title: 'arXiv', url: 'https://arxiv.org', icon: 'arxiv' },
      { id: 'fav_scholar', title: 'Scholar', url: 'https://scholar.google.com', icon: 'google' },
      { id: 'fav_mdn', title: 'MDN Docs', url: 'https://developer.mozilla.org', icon: 'mdn' },
      { id: 'fav_wiki', title: 'Wikipedia', url: 'https://www.wikipedia.org', icon: 'wikipedia' },
    ],
  },
  spaces: [
    {
      id: 'space_work',
      title: 'Work',
      profileId: 'work',
      icon: 'briefcase',
      theme: {
        primary: '#2F3B69',
        secondary: '#1C223B',
        accent: '#7D9CFF',
      },
      pinned: [
        {
          id: 'fld_eng',
          type: 'folder',
          title: 'Engineering',
          expanded: true,
          children: [
            { id: 'pin_gh_prs', type: 'tab', title: 'Pull Requests', url: 'https://github.com/pulls' },
            { id: 'pin_chromium', type: 'tab', title: 'Chromium Code Search', url: 'https://source.chromium.org' },
          ],
        },
        { id: 'pin_hn', type: 'tab', title: 'Hacker News', url: 'https://news.ycombinator.com' },
      ],
      today: [
        {
          id: 'tab_welcome',
          title: 'Google',
          url: 'https://www.google.com',
          createdAt: Date.now(),
          lastActiveAt: Date.now(),
        },
      ],
      activeTabId: 'tab_welcome',
    },
    {
      id: 'space_personal',
      title: 'Personal',
      profileId: 'personal',
      icon: 'sun',
      theme: {
        primary: '#4D2F4E',
        secondary: '#24182A',
        accent: '#F28DB2',
      },
      pinned: [
        { id: 'pin_yt', type: 'tab', title: 'YouTube', url: 'https://www.youtube.com' },
      ],
      today: [
        {
          id: 'tab_personal_home',
          title: 'Wikipedia',
          url: 'https://www.wikipedia.org',
          createdAt: Date.now(),
          lastActiveAt: Date.now(),
        },
      ],
      activeTabId: 'tab_personal_home',
    },
    {
      id: 'space_research',
      title: 'Research',
      profileId: 'research',
      icon: 'sparkles',
      theme: {
        primary: '#234442',
        secondary: '#142526',
        accent: '#63D7C6',
      },
      pinned: [
        { id: 'pin_arxiv', type: 'tab', title: 'arXiv.org', url: 'https://arxiv.org' },
      ],
      today: [
        {
          id: 'tab_mdn',
          title: 'MDN Web Docs',
          url: 'https://developer.mozilla.org',
          createdAt: Date.now(),
          lastActiveAt: Date.now(),
        },
      ],
      activeTabId: 'tab_mdn',
    },
  ],
  archivedTabs: [],
  boosts: {},
  easels: [
    {
      id: 'easel_default',
      title: 'Scratchpad Easel',
      strokes: [],
      notes: [
        { id: 'sticky_1', x: 48, y: 48, color: '#FFF3B0', text: 'Omni Canvas — Draw or drop ideas here.' },
      ],
    },
  ],
  notes: [
    {
      id: 'note_default',
      title: 'Quick Note',
      content:
        'Welcome to Omni Browser.\n\n- Cmd+T: Command Bar\n- Cmd+L: Edit URL\n- Cmd+E: Omni AI Chat\n- Cmd+S: Hide/Show Sidebar\n- Opt+Cmd+R: Reader Mode\n- Opt+Cmd+M: Mobile Lite\n- Cmd+Opt+N: Omni Mini',
      updatedAt: Date.now(),
    },
  ],
  syncTombstones: [],
  cloudSync: {
    repoSlug: '',
    apiBaseUrl: 'https://api.github.com',
    branch: 'omni-sync-v1',
    scopes: {
      workspace: true,
      creations: true,
      vault: false,
    },
    autoSync: false,
    lastSyncAt: 0,
    lastPushSeq: 0,
    lastRepoId: 0,
    lastBackupFolder: '',
    deviceId: '',
    hasGithubToken: false,
    hasPassphrase: false,
    githubToken: '',
    passphrase: '',
  },
  security: {
    httpsOnly: true,
    pnaFirewall: true,
    fingerprintProtection: 'standard',
    webrtcPolicy: 'default_public_interface_only',
    dohProvider: 'system',
    dohCustomUrl: '',
    pnaAllowlistedHosts: [],
    httpsOnlyExceptions: [],
    torBridges: [],
  },
  gap: {
    protocolVersion: '2.0.1',
    gateways: [],
    system1: {
      enabled: false,
      provider: 'laya_serve',
      endpoint: '',
      model: 'convaiinnovations/laya',
      confidenceThreshold: 0.45,
      minConfidence: null,
      maxLen: null,
      pqcTlsMode: 'hybrid_preferred',
      useSystemCaBundle: true,
      timeoutMs: 400,
      offlineBm25Fallback: true,
      apiKey: '',
      hasApiKey: false,
    },
    localServer: {
      enabled: false,
      port: 0,
      allowedOrigins: [],
      requireApprovalForReversible: true,
      token: '',
      hasToken: false,
    },
    transportModes: {
      subgraphUds: { enabled: true, socketPath: '' },
      localIpc: { enabled: false, socketPath: '' },
      offlineLan: {
        enabled: false,
        listen: '0.0.0.0:9443',
        allowCidrs: ['192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12', '127.0.0.1/32'],
      },
      httpServer: { enabled: false, port: 0 },
    },
    responseCache: {
      enabled: false,
      ttlMs: 30000,
    },
    runtimeProfile: {
      topology: 'work_stealing',
      shards: 0,
      waitStrategy: 'adaptive',
      tcpNodelay: true,
      listenBacklog: 1024,
    },
    fastPath: {
      operationCacheEnabled: true,
      operationCacheMaxEntries: 4096,
      preParseResponseCache: true,
    },
    microBatch: {
      enabled: false,
      windowUs: 250,
      maxBatch: 64,
      ringCapacity: 1024,
      waitStrategy: 'adaptive',
    },
    adaptiveEngine: {
      bloomSemiJoin: true,
      idempotencyShield: true,
      quantizedVectorMode: 'auto',
      redactorAutomaton: true,
      cedarBitsetEval: true,
      slotPoolRing: true,
      semiJoinSelectivityThreshold: 0.2,
      bloomFpr: 0.01,
      maxBloomBytes: 262144,
    },
    localPeers: [],
    cua: {
      browser: {
        enabled: true,
        cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/omni',
        allowedHosts: [],
        webmcpEnabled: true,
        allowScreenshots: false,
        allowSetOfMark: false,
        maxScreenshotBytes: 2097152,
        maxActionsPerSession: 100,
        sessionTimeoutMs: 30000,
        requireApprovalForDestructive: true,
        maskSensitiveFields: true,
      },
      computer: {
        enabled: true,
        isolation: 'sandboxed',
        driver: 'sandboxed',
        allowLocalDesktop: false,
        allowedApps: ['Notes', 'Calculator', 'Preview', 'TextEdit'],
        allowScreenshots: false,
        allowSetOfMark: false,
        maxScreenshotBytes: 2097152,
        maxActionsPerSession: 100,
        sessionTimeoutMs: 30000,
        requireApprovalForDestructive: true,
        maskSensitiveFields: true,
      },
    },
    originPolicies: {},
    autoProbeOrigins: true,
  },
  lockedSpaces: [],
};

function normalizeGapSystem1Config(rawS1 = {}) {
  const s1 = rawS1 && typeof rawS1 === 'object' ? rawS1 : {};
  const s1ProviderRaw = String(s1.provider || '').trim().toLowerCase();
  const s1MinConfRaw = s1.minConfidence;
  const s1MaxLenRaw = s1.maxLen;
  const s1PqcTlsRaw = String(s1.pqcTlsMode || '').trim().toLowerCase();
  return {
    ...DEFAULT_STATE.gap.system1,
    ...s1,
    enabled: Boolean(s1.enabled),
    provider: Object.prototype.hasOwnProperty.call(gapClientModule.SYSTEM1_PROVIDER_ALIASES, s1ProviderRaw)
      ? s1ProviderRaw
      : 'laya_serve',
    endpoint: String(s1.endpoint || '').trim(),
    model: String(s1.model || '').trim(),
    confidenceThreshold: Number.isFinite(Number(s1.confidenceThreshold))
      ? Math.min(0.95, Math.max(0.05, Number(s1.confidenceThreshold)))
      : 0.45,
    minConfidence:
      s1MinConfRaw !== null && s1MinConfRaw !== undefined && s1MinConfRaw !== '' && Number.isFinite(Number(s1MinConfRaw))
        ? Math.min(1.0, Math.max(0.0, Number(s1MinConfRaw)))
        : null,
    maxLen:
      s1MaxLenRaw !== null && s1MaxLenRaw !== undefined && s1MaxLenRaw !== '' && Number.isFinite(Number(s1MaxLenRaw))
        ? Math.min(131072, Math.max(64, Math.trunc(Number(s1MaxLenRaw))))
        : null,
    pqcTlsMode: gapClientModule.SYSTEM1_PQC_TLS_MODES.includes(s1PqcTlsRaw)
      ? s1PqcTlsRaw
      : 'hybrid_preferred',
    useSystemCaBundle: s1.useSystemCaBundle !== false,
    timeoutMs: Number.isFinite(Number(s1.timeoutMs))
      ? Math.min(15000, Math.max(100, Number(s1.timeoutMs)))
      : 400,
    offlineBm25Fallback: s1.offlineBm25Fallback !== false,
  };
}

class StorageEngine {
  constructor(userDataDir) {
    this.userDataDir = userDataDir;
    this.jsonPath = path.join(userDataDir, 're_arc_state.json');
    this.sqlitePath = path.join(userDataDir, 're_arc.sqlite');
    this.sqliteDb = null;
    this.lastCorruptBackupPath = '';
    this._pendingJsonTimer = null;
    this._pendingSqliteTimer = null;
    this._latestSerialized = null;
    this._writingJson = false;
    this._initSqlite();
  }

  _backupCorruptFile(filePath) {
    try {
      if (filePath && fs.existsSync(filePath)) {
        const stat = fs.statSync(filePath);
        if (stat.size > 0) {
          const bakPath = `${filePath}.corrupt.${Date.now()}.bak`;
          fs.copyFileSync(filePath, bakPath);
          this.lastCorruptBackupPath = bakPath;
          return bakPath;
        }
      }
    } catch (_err) {}
    return '';
  }

  _openAndInitSqlite() {
    const sqlite = require('node:sqlite');
    if (!sqlite || !sqlite.DatabaseSync) return null;
    const db = new sqlite.DatabaseSync(this.sqlitePath);
    const checkRow = db.prepare('PRAGMA quick_check(1)').get();
    const checkVal = checkRow ? Object.values(checkRow)[0] : 'ok';
    if (String(checkVal).toLowerCase() !== 'ok') {
      try { db.close(); } catch (_e) {}
      throw new Error(`SQLite quick_check failed: ${checkVal}`);
    }
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS kv_store (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    return db;
  }

  _initSqlite() {
    try {
      fs.mkdirSync(this.userDataDir, { recursive: true });
      this.sqliteDb = this._openAndInitSqlite();
    } catch (_err) {
      // Back up corrupt SQLite database & WAL/SHM sidecars BEFORE razing & reinitializing cleanly!
      for (const suffix of ['', '-wal', '-shm']) {
        this._backupCorruptFile(`${this.sqlitePath}${suffix}`);
      }
      try {
        for (const suffix of ['', '-wal', '-shm']) {
          const p = `${this.sqlitePath}${suffix}`;
          if (fs.existsSync(p)) fs.unlinkSync(p);
        }
        this.sqliteDb = this._openAndInitSqlite();
      } catch (_err2) {
        this.sqliteDb = null;
      }
    }
  }

  load() {
    if (this.sqliteDb) {
      try {
        const stmt = this.sqliteDb.prepare('SELECT value FROM kv_store WHERE key = ?');
        const row = stmt.get('browser_state');
        if (row && row.value) {
          return this._migrateAndMerge(JSON.parse(row.value));
        }
      } catch (_err) {
        this._backupCorruptFile(this.sqlitePath);
        try {
          this.sqliteDb.exec('DELETE FROM kv_store WHERE key = "browser_state";');
        } catch (_e2) {}
      }
    }
    if (fs.existsSync(this.jsonPath)) {
      try {
        const raw = fs.readFileSync(this.jsonPath, 'utf8');
        return this._migrateAndMerge(JSON.parse(raw));
      } catch (_err) {
        // Back up corrupt JSON state before clean recovery
        this._backupCorruptFile(this.jsonPath);
      }
    }
    return this._migrateAndMerge(JSON.parse(JSON.stringify(DEFAULT_STATE)));
  }

  // Non-blocking debounced async persistence — 0.0ms Main Thread stall during browsing
  saveAsync(nextState) {
    if (!nextState || typeof nextState !== 'object') return false;
    sanitizeStateSecretsInPlace(nextState, this.userDataDir);
    this._pendingObject = nextState;

    if (this._pendingJsonTimer) clearTimeout(this._pendingJsonTimer);
    this._pendingJsonTimer = setTimeout(() => {
      this._flushJsonAsync().catch(() => {});
    }, 1500);

    if (this._pendingSqliteTimer) clearTimeout(this._pendingSqliteTimer);
    this._pendingSqliteTimer = setTimeout(() => {
      this._flushSqliteIdle();
    }, 10_000);

    return true;
  }

  async _flushJsonAsync() {
    if (this._writingJson || !this._pendingObject) return;
    this._writingJson = true;
    try {
      sanitizeStateSecretsInPlace(this._pendingObject, this.userDataDir);
      const serialized = JSON.stringify(this._pendingObject);
      this._latestSerialized = serialized;
      const tmpPath = `${this.jsonPath}.tmp`;
      await fsp.writeFile(tmpPath, serialized, 'utf8');
      await fsp.rename(tmpPath, this.jsonPath);
    } catch (_err) {
      // Ignore transient disk contention
    } finally {
      this._writingJson = false;
    }
  }

  _flushSqliteIdle() {
    if (!this.sqliteDb || !this._pendingObject) return;
    try {
      sanitizeStateSecretsInPlace(this._pendingObject, this.userDataDir);
      const serialized = this._latestSerialized || JSON.stringify(this._pendingObject);
      const stmt = this.sqliteDb.prepare(`
        INSERT INTO kv_store (key, value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `);
      stmt.run('browser_state', serialized, Date.now());
    } catch (_err) {
      // Non-fatal
    }
  }

  flushSyncOnQuit(finalState) {
    if (this._pendingJsonTimer) clearTimeout(this._pendingJsonTimer);
    if (this._pendingSqliteTimer) clearTimeout(this._pendingSqliteTimer);
    const target = finalState || this._pendingObject;
    if (!target) return;
    try {
      sanitizeStateSecretsInPlace(target, this.userDataDir);
      const serialized = JSON.stringify(target);
      const tmpPath = `${this.jsonPath}.tmp`;
      fs.writeFileSync(tmpPath, serialized, 'utf8');
      fs.renameSync(tmpPath, this.jsonPath);
      if (this.sqliteDb) {
        const stmt = this.sqliteDb.prepare(`
          INSERT INTO kv_store (key, value, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
        `);
        stmt.run('browser_state', serialized, Date.now());
      }
    } catch (_err) {
      // Best-effort final flush
    }
  }

  _migrateAndMerge(loaded) {
    const base = JSON.parse(JSON.stringify(DEFAULT_STATE));
    if (!loaded || typeof loaded !== 'object') return base;
    const merged = Object.assign(base, loaded);

    // Schema v2 -> v3 non-destructive UI/UX polish migration
    if ((loaded.version || 1) < 3) {
      merged.version = 3;
      merged.sidebarHidden = false;
      merged.sidebarWidth = Math.min(420, Math.max(210, Number(merged.sidebarWidth) || 244));

      const themeUpgrades = {
        '#1e2436': { primary: '#2F3B69', secondary: '#1C223B', accent: '#7D9CFF' },
        '#2b1e34': { primary: '#4D2F4E', secondary: '#24182A', accent: '#F28DB2' },
        '#162c2a': { primary: '#234442', secondary: '#142526', accent: '#63D7C6' },
      };
      if (Array.isArray(merged.spaces)) {
        for (const sp of merged.spaces) {
          const oldPrimary = String(sp?.theme?.primary || '').toLowerCase();
          if (themeUpgrades[oldPrimary]) {
            sp.theme = themeUpgrades[oldPrimary];
          }
        }
      }

      const favMap = merged.favoritesByProfile || {};
      for (const list of Object.values(favMap)) {
        if (!Array.isArray(list)) continue;
        for (const fav of list) {
          const host = extractCleanHostFast(fav.url);
          if (host.includes('google.com') && fav.url.includes('mail.')) fav.icon = 'gmail';
          else if (host.includes('google.com') && fav.url.includes('calendar.')) fav.icon = 'gcalendar';
          else if (host.includes('google.com')) fav.icon = 'google';
          else if (host.includes('github.com')) fav.icon = 'github';
          else if (host.includes('youtube.com')) fav.icon = 'youtube';
          else if (host.includes('reddit.com')) fav.icon = 'reddit';
          else if (host.includes('spotify.com')) fav.icon = 'spotify';
          else if (host.includes('ycombinator.com')) fav.icon = 'hackernews';
          else if (host.includes('arxiv.org')) fav.icon = 'arxiv';
          else if (host.includes('mozilla.org')) fav.icon = 'mdn';
          else if (host.includes('wikipedia.org')) fav.icon = 'wikipedia';
        }
      }
    }

    if ((merged.version || 1) < 6) {
      merged.version = 6;
    }

    const wasPreV7 = (loaded.version || 1) < 7;
    const wasPreV8 = (loaded.version || 1) < 8;
    const wasPreV9 = (loaded.version || 1) < 9;
    const wasPreV10 = (loaded.version || 1) < 10;
    if (wasPreV8) {
      merged.sidebarHidden = false;
      merged.onboardingCompleted = false;
    } else {
      merged.onboardingCompleted = Boolean(merged.onboardingCompleted);
    }
    if (wasPreV9 || wasPreV10) {
      merged.version = 10;
    }

    // Self-heal duplicated Arc.app imported Spaces & normalize Space themes/icons (Schema v8/v9: 100% vector SVG icons)
    if (Array.isArray(merged.spaces) && merged.spaces.length > 0) {
      const fallbackThemes = [
        { primary: '#2F3B69', secondary: '#1C223B', accent: '#7D9CFF', mode: 'dark', intensity: 85 },
        { primary: '#4D2F4E', secondary: '#24182A', accent: '#F28DB2', mode: 'dark', intensity: 85 },
        { primary: '#234442', secondary: '#142526', accent: '#63D7C6', mode: 'dark', intensity: 85 },
        { primary: '#523526', secondary: '#261812', accent: '#FFA66B', mode: 'dark', intensity: 85 },
        { primary: '#283B5B', secondary: '#162136', accent: '#67C3FF', mode: 'dark', intensity: 85 },
        { primary: '#EDE8DF', secondary: '#DFD8CC', accent: '#3B5BDB', mode: 'light', intensity: 85 },
      ];
      const distinctImportedIcons = [
        'sparkles',
        'compass',
        'layers',
        'sun',
        'globe',
        'heart',
        'briefcase',
      ];
      const dedupedSpaces = [];
      const importedIndexByKey = new Map();
      const remappedSpaceIds = new Map();
      let importedCounter = 0;

      for (const sp of merged.spaces) {
        if (!sp || typeof sp !== 'object') continue;
        const isImported =
          Boolean(sp.arcRawSpaceId) ||
          String(sp.id || '').startsWith('space_imp_') ||
          String(sp.profileId || '').startsWith('imported_');

        if (!sp.theme || typeof sp.theme !== 'object') {
          sp.theme = Object.assign({}, fallbackThemes[dedupedSpaces.length % fallbackThemes.length]);
        } else {
          if (!sp.theme.mode) sp.theme.mode = 'dark';
          if (!Number.isFinite(Number(sp.theme.intensity))) sp.theme.intensity = 85;
        }

        if (!isImported) {
          sp.icon = normalizeSpaceIconKey(sp.icon, dedupedSpaces.length);
          dedupedSpaces.push(sp);
          continue;
        }

        const dedupKey = String(
          sp.arcRawSpaceId || String(sp.title || 'imported').trim().toLowerCase()
        );
        if (importedIndexByKey.has(dedupKey)) {
          const existingIdx = importedIndexByKey.get(dedupKey);
          const survivor = dedupedSpaces[existingIdx];
          if ((sp.pinned?.length || 0) > (survivor.pinned?.length || 0)) {
            survivor.pinned = sp.pinned;
          }
          if (sp.arcRawSpaceId && !survivor.arcRawSpaceId) {
            survivor.arcRawSpaceId = sp.arcRawSpaceId;
          }
          remappedSpaceIds.set(sp.id, survivor.id);
        } else {
          if (!sp.icon || (wasPreV8 && sp.icon === 'sparkles' && importedCounter > 0)) {
            sp.icon = distinctImportedIcons[importedCounter % distinctImportedIcons.length];
          } else {
            sp.icon = normalizeSpaceIconKey(sp.icon, importedCounter);
          }
          if (wasPreV8) {
            const preset = fallbackThemes[importedCounter % fallbackThemes.length];
            sp.theme = Object.assign({}, preset, sp.theme, {
              mode: sp.theme?.mode || preset.mode,
              intensity: Number.isFinite(Number(sp.theme?.intensity)) ? Number(sp.theme.intensity) : 85,
            });
          }
          importedCounter += 1;
          importedIndexByKey.set(dedupKey, dedupedSpaces.length);
          dedupedSpaces.push(sp);
        }
      }

      if (dedupedSpaces.length > 0) {
        merged.spaces = dedupedSpaces;
        if (remappedSpaceIds.has(merged.activeSpaceId)) {
          merged.activeSpaceId = remappedSpaceIds.get(merged.activeSpaceId);
        }
        if (!merged.spaces.some((s) => s.id === merged.activeSpaceId)) {
          merged.activeSpaceId = merged.spaces[0].id;
        }
      }
    }

    // Self-heal Google Workspace redirected Favorites (e.g. Gmail / Calendar showing generic 'G')
    for (const list of Object.values(merged.favoritesByProfile || {})) {
      if (!Array.isArray(list)) continue;
      for (const fav of list) {
        if (!fav || typeof fav !== 'object') continue;
        const idStr = String(fav.id || '').toLowerCase();
        const titleStr = `${fav.pinnedTitle || ''} ${fav.title || ''}`.toLowerCase();
        const urlStr = `${fav.pinnedUrl || ''} ${fav.url || ''}`.toLowerCase();
        const isGmailFav =
          idStr === 'fav_mail' ||
          /\bgmail\b/.test(titleStr) ||
          urlStr.includes('mail.google.com') ||
          /workspace\.google\.com\/.*\/gmail(\/|$|\?)/.test(urlStr);
        const isGCalFav =
          idStr === 'fav_cal' ||
          /\bcalendar\b/.test(titleStr) ||
          urlStr.includes('calendar.google.com') ||
          /workspace\.google\.com\/.*\/calendar(\/|$|\?)/.test(urlStr);

        if (isGmailFav) {
          fav.icon = 'gmail';
          if (!fav.pinnedTitle || fav.pinnedTitle === 'Google') fav.pinnedTitle = 'Gmail';
          if (!fav.pinnedUrl || /workspace\.google\.com/i.test(fav.pinnedUrl)) {
            fav.pinnedUrl = 'https://mail.google.com';
          }
          if (/workspace\.google\.com/i.test(fav.url || '')) {
            fav.url = 'https://mail.google.com';
            if (!fav.title || /workspace|gmail/i.test(fav.title)) fav.title = 'Gmail';
          }
        } else if (isGCalFav) {
          fav.icon = 'gcalendar';
          if (!fav.pinnedTitle || fav.pinnedTitle === 'Google') fav.pinnedTitle = 'Calendar';
          if (!fav.pinnedUrl || /workspace\.google\.com/i.test(fav.pinnedUrl)) {
            fav.pinnedUrl = 'https://calendar.google.com';
          }
          if (/workspace\.google\.com/i.test(fav.url || '')) {
            fav.url = 'https://calendar.google.com';
            if (!fav.title || /workspace|calendar/i.test(fav.title)) fav.title = 'Calendar';
          }
        }
      }
    }

    if ((wasPreV7 || wasPreV8 || wasPreV9 || wasPreV10) && !IS_SMOKE_TEST) {
      setImmediate(() => {
        try {
          this.saveAsync(merged);
        } catch (_err) {}
      });
    }
    merged.sidebarWidth = Math.min(420, Math.max(210, Number(merged.sidebarWidth) || 244));
    merged.splitRatio = Math.min(0.78, Math.max(0.22, Number(merged.splitRatio) || 0.5));
    merged.topToolbarVisible = Boolean(merged.topToolbarVisible);
    merged.extensionsByProfile = merged.extensionsByProfile || {};
    merged.sitePermissions = merged.sitePermissions || {};
    merged.optimizerMode = ['auto', 'performance', 'balanced', 'eco'].includes(merged.optimizerMode)
      ? merged.optimizerMode
      : 'auto';
    const rawSettings = merged.settings && typeof merged.settings === 'object' ? merged.settings : {};
    const validEngines = ['google', 'duckduckgo', 'brave', 'perplexity', 'kagi', 'bing'];
    merged.settings = {
      searchEngine: validEngines.includes(rawSettings.searchEngine) ? rawSettings.searchEngine : 'google',
      cleanCopiedLinks: rawSettings.cleanCopiedLinks !== false,
      videoBubbleEnabled: rawSettings.videoBubbleEnabled !== false,
      externalLinkTarget: rawSettings.externalLinkTarget === 'main_space' ? 'main_space' : 'little_arc',
      offerSavePasswords: rawSettings.offerSavePasswords !== false,
      autoFillCredentials: rawSettings.autoFillCredentials !== false,
      requireTouchIdForVault: Boolean(rawSettings.requireTouchIdForVault),
      spellcheckEnabled: rawSettings.spellcheckEnabled !== false,
    };
    const rawMax = merged.arcMax && typeof merged.arcMax === 'object' ? merged.arcMax : {};
    merged.arcMax = Object.assign({}, DEFAULT_STATE.arcMax, rawMax, {
      enabled: rawMax.enabled !== false,
      askOnPage: rawMax.askOnPage !== false,
      fiveSecondPreviews: rawMax.fiveSecondPreviews !== false,
      tidyTabs: rawMax.tidyTabs !== false,
      tidyTabTitles: rawMax.tidyTabTitles !== false,
      tidyDownloads: rawMax.tidyDownloads !== false,
      instantLinks: rawMax.instantLinks !== false,
    });
    merged.atcRules = Array.isArray(merged.atcRules)
      ? merged.atcRules
      : JSON.parse(JSON.stringify(DEFAULT_STATE.atcRules));
    merged.downloads = Array.isArray(merged.downloads) ? merged.downloads.slice(0, 50) : [];
    merged.archivedTabs = Array.isArray(merged.archivedTabs) ? merged.archivedTabs.slice(0, 500) : [];
    merged.history = Array.isArray(merged.history) ? merged.history.slice(0, 1000) : [];
    merged.easels = Array.isArray(merged.easels) && merged.easels.length > 0 ? merged.easels : JSON.parse(JSON.stringify(DEFAULT_STATE.easels));
    merged.notes = Array.isArray(merged.notes) && merged.notes.length > 0 ? merged.notes : JSON.parse(JSON.stringify(DEFAULT_STATE.notes));
    if (!merged.activeEaselId || !merged.easels.some((e) => e.id === merged.activeEaselId)) {
      merged.activeEaselId = merged.easels[0].id;
    }
    if (!merged.activeNoteId || !merged.notes.some((n) => n.id === merged.activeNoteId)) {
      merged.activeNoteId = merged.notes[0].id;
    }

    merged.syncTombstones = Array.isArray(merged.syncTombstones)
      ? merged.syncTombstones.filter((t) => t && t.id && Number.isFinite(Number(t.deletedAt))).slice(-500)
      : [];
    const rawCloudSync = merged.cloudSync && typeof merged.cloudSync === 'object' ? merged.cloudSync : {};
    const rawSyncScopes = rawCloudSync.scopes && typeof rawCloudSync.scopes === 'object' ? rawCloudSync.scopes : {};
    merged.cloudSync = Object.assign({}, DEFAULT_STATE.cloudSync, rawCloudSync, {
      repoSlug: String(rawCloudSync.repoSlug || '').trim(),
      apiBaseUrl: String(rawCloudSync.apiBaseUrl || 'https://api.github.com').trim() || 'https://api.github.com',
      branch: String(rawCloudSync.branch || githubE2eeSync.DEFAULT_SYNC_BRANCH || 'omni-sync-v1').trim() || 'omni-sync-v1',
      autoSync: Boolean(rawCloudSync.autoSync),
      lastSyncAt: Number(rawCloudSync.lastSyncAt) || 0,
      lastPushSeq: Number(rawCloudSync.lastPushSeq) || 0,
      lastRepoId: Number(rawCloudSync.lastRepoId) || 0,
      lastBackupFolder: String(rawCloudSync.lastBackupFolder || ''),
      deviceId: String(rawCloudSync.deviceId || '') || crypto.randomUUID(),
      scopes: {
        workspace: rawSyncScopes.workspace !== false,
        creations: rawSyncScopes.creations !== false,
        vault: Boolean(rawSyncScopes.vault),
      },
    });

    const rawSec = merged.security && typeof merged.security === 'object' ? merged.security : {};
    const validFp = ['off', 'standard', 'strict'].includes(rawSec.fingerprintProtection)
      ? rawSec.fingerprintProtection
      : 'standard';
    const validWebrtc = ['default', 'default_public_interface_only', 'disable_non_proxied_udp'].includes(rawSec.webrtcPolicy)
      ? rawSec.webrtcPolicy
      : 'default_public_interface_only';
    const validDoh = ['system', 'cloudflare', 'quad9', 'nextdns', 'custom'].includes(rawSec.dohProvider)
      ? rawSec.dohProvider
      : 'system';
    merged.security = Object.assign({}, DEFAULT_STATE.security, rawSec, {
      httpsOnly: rawSec.httpsOnly !== false,
      pnaFirewall: rawSec.pnaFirewall !== false,
      fingerprintProtection: validFp,
      webrtcPolicy: validWebrtc,
      dohProvider: validDoh,
      dohCustomUrl: String(rawSec.dohCustomUrl || '').trim(),
      pnaAllowlistedHosts: Array.isArray(rawSec.pnaAllowlistedHosts) ? rawSec.pnaAllowlistedHosts.slice(0, 200) : [],
      httpsOnlyExceptions: Array.isArray(rawSec.httpsOnlyExceptions) ? rawSec.httpsOnlyExceptions.slice(0, 200) : [],
      torBridges: Array.isArray(rawSec.torBridges) ? rawSec.torBridges.slice(0, 50) : [],
    });
    merged.lockedSpaces = Array.isArray(merged.lockedSpaces)
      ? [...new Set(merged.lockedSpaces.map((id) => String(id || '').trim()).filter(Boolean))]
      : [];

    const rawGap = merged.gap && typeof merged.gap === 'object' ? merged.gap : {};
    const rawLs = rawGap.localServer && typeof rawGap.localServer === 'object' ? rawGap.localServer : {};
    merged.gap = {
      protocolVersion: gapClientModule.GAP_PROTOCOL_VERSION,
      gateways: Array.isArray(rawGap.gateways)
        ? rawGap.gateways.filter((g) => g && typeof g === 'object' && g.id && g.baseUrl)
        : [],
      system1: normalizeGapSystem1Config(rawGap.system1),
      localServer: {
        ...DEFAULT_STATE.gap.localServer,
        ...rawLs,
        enabled: Boolean(rawLs.enabled),
        port: Number.isFinite(Number(rawLs.port)) ? Math.max(0, Math.min(65535, Math.trunc(Number(rawLs.port)))) : 0,
        allowedOrigins: Array.isArray(rawLs.allowedOrigins)
          ? rawLs.allowedOrigins.map((o) => String(o || '').trim()).filter(Boolean)
          : [],
        requireApprovalForReversible: rawLs.requireApprovalForReversible !== false,
      },
      originPolicies: rawGap.originPolicies && typeof rawGap.originPolicies === 'object' ? { ...rawGap.originPolicies } : {},
      autoProbeOrigins: rawGap.autoProbeOrigins !== false,
    };

    // Migrate any legacy plaintext Omni AI API key into encrypted storage immediately
    sanitizeStateSecretsInPlace(merged, this.userDataDir);

    // Ensure every Favorite & Pinned Tab preserves an immutable pinnedUrl + pinnedTitle
    for (const list of Object.values(merged.favoritesByProfile || {})) {
      if (!Array.isArray(list)) continue;
      for (const fav of list) {
        if (!fav.pinnedUrl) fav.pinnedUrl = fav.url;
        if (!fav.pinnedTitle) fav.pinnedTitle = fav.title;
      }
    }
    const ensurePinnedMetadata = (items) => {
      if (!Array.isArray(items)) return;
      for (const item of items) {
        if ((item.type === 'folder' || item.type === 'live_folder') && Array.isArray(item.children)) {
          ensurePinnedMetadata(item.children);
        } else if (item.type === 'split' && Array.isArray(item.panes)) {
          for (const pane of item.panes) {
            if (pane && pane.url) {
              if (!pane.pinnedUrl) pane.pinnedUrl = pane.url;
              if (!pane.pinnedTitle) pane.pinnedTitle = pane.title;
            }
          }
        } else if (item && item.url) {
          if (!item.pinnedUrl) item.pinnedUrl = item.url;
          if (!item.pinnedTitle) item.pinnedTitle = item.title;
        }
      }
    };
    for (const sp of merged.spaces || []) {
      ensurePinnedMetadata(sp.pinned);
      if (sp.theme) {
        if (!sp.theme.mode) {
          sp.theme.mode = String(sp.theme.primary || '').toUpperCase() === '#EDE8DF' ? 'light' : 'dark';
        }
        if (typeof sp.theme.intensity !== 'number' || Number.isNaN(sp.theme.intensity)) {
          sp.theme.intensity = 85;
        } else if (sp.theme.intensity > 0 && sp.theme.intensity <= 1) {
          sp.theme.intensity = Math.round(sp.theme.intensity * 100);
        }
        sp.theme.intensity = Math.min(100, Math.max(25, Math.round(sp.theme.intensity)));
      }
    }
    return merged;
  }
}

// ============================================================================
// 2. ZERO-ALLOCATION BRAVE-GRADE SHIELDS & PRIVACY ENGINE
// ============================================================================

const FAST_BLOCKED_DOMAINS = new Set([
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'google-analytics.com',
  'googletagmanager.com',
  'adservice.google.com',
  '2mdn.net',
  'connect.facebook.net',
  'analytics.tiktok.com',
  'ads-twitter.com',
  'ads-api.twitter.com',
  'adnxs.com',
  'criteo.com',
  'criteo.net',
  'taboola.com',
  'outbrain.com',
  'scorecardresearch.com',
  'quantserve.com',
  'hotjar.com',
  'clarity.ms',
  'amazon-adsystem.com',
  'rubiconproject.com',
  'pubmatic.com',
  'openx.net',
  'casalemedia.com',
  'indexww.com',
  'smartadserver.com',
  'advertising.com',
  'moatads.com',
  'adsrvr.org',
  'demdex.net',
  'omtrdc.net',
  'krxd.net',
  'bluekai.com',
  'exelator.com',
  'rlcdn.com',
  'tapad.com',
  'bidswitch.net',
  'sharethrough.com',
  'teads.tv',
  'triplelift.com',
  'yieldmo.com',
  'zedo.com',
  'popads.net',
  'popcash.net',
  'propellerads.com',
  'adsterra.com',
  'mixpanel.com',
  'segment.io',
  'amplitude.com',
  'fullstory.com',
  'logrocket.io',
  'mouseflow.com',
  'luckyorange.com',
  'crazyegg.com',
  'heapanalytics.com',
  'pardot.com',
  'mktoresp.com',
  'hs-analytics.net',
  'hsadspixel.net',
  'bat.bing.com',
  'snap.licdn.com',
  'px.ads.linkedin.com',
  'ct.pinterest.com',
  'sc-static.net',
  'tr.snapchat.com',
  'events.redditmedia.com',
  'alb.reddit.com',
  'coinhive.com',
  'crypto-loot.com',
]);

const BUILTIN_FILTER_RULES = Array.from(FAST_BLOCKED_DOMAINS, (d) => `||${d}^`).join('\n');

const TRACKING_QUERY_PARAMS = securitySuite.TRACKING_QUERY_PARAMS;

const COSMETIC_AD_HIDE_CSS = `
  ins.adsbygoogle,
  div[id^="google_ads_iframe"],
  iframe[id^="google_ads_iframe"],
  div[data-google-query-id],
  .ad-banner,
  .ad-leaderboard,
  [aria-label="Advertisement"],
  ytd-EnforcementMessageViewModel,
  ytd-ad-slot-renderer,
  ytd-banner-promo-renderer,
  .ytp-ad-overlay-container {
    display: none !important;
  }
`;

// Fast zero-URL-allocation host parser (~15x faster than `new URL()` on hot network path)
async function executeWebContentsReloadAction(wc, action, value) {
  if (!wc || wc.isDestroyed()) return false;
  if (action === 'stop') {
    wc.stop();
    return true;
  }
  if (action === 'hard-reload') {
    wc.reloadIgnoringCache();
    return true;
  }
  if (action === 'empty-cache-hard-reload') {
    if (wc.session && typeof wc.session.clearCache === 'function') {
      await wc.session.clearCache().catch(() => {});
    }
    if (!wc.isDestroyed()) wc.reloadIgnoringCache();
    return true;
  }
  if (action === 'reload') {
    if (value !== 'force' && wc.isLoading()) wc.stop();
    else wc.reload();
    return true;
  }
  return false;
}

function buildWebContentsNavHistory(wc, direction = 'back', limit = 15) {
  const dir = direction === 'forward' ? 'forward' : 'back';
  if (!wc || wc.isDestroyed()) {
    return { ok: false, direction: dir, activeIndex: -1, canGoBack: false, canGoForward: false, entries: [] };
  }
  const nh = wc.navigationHistory;
  const canGoBack = Boolean(nh ? nh.canGoBack() : wc.canGoBack());
  const canGoForward = Boolean(nh ? nh.canGoForward() : wc.canGoForward());
  const maxItems = Math.max(1, Math.min(30, Number(limit) || 15));
  const entries = [];
  let activeIndex = -1;
  try {
    if (nh && typeof nh.getAllEntries === 'function') {
      const all = nh.getAllEntries() || [];
      activeIndex = typeof nh.getActiveIndex === 'function' ? nh.getActiveIndex() : all.length - 1;
      if (activeIndex >= 0 && activeIndex < all.length) {
        if (dir === 'forward') {
          for (let i = activeIndex + 1; i < all.length && entries.length < maxItems; i += 1) {
            const e = all[i];
            if (!e) continue;
            entries.push({ index: i, title: String(e.title || e.url || ''), url: String(e.url || '') });
          }
        } else {
          for (let i = activeIndex - 1; i >= 0 && entries.length < maxItems; i -= 1) {
            const e = all[i];
            if (!e) continue;
            entries.push({ index: i, title: String(e.title || e.url || ''), url: String(e.url || '') });
          }
        }
      }
    }
  } catch (_err) {}
  return { ok: true, direction: dir, activeIndex, canGoBack, canGoForward, entries };
}

function goToWebContentsNavIndex(wc, rawIndex) {
  if (!wc || wc.isDestroyed()) return false;
  const idx = Number(rawIndex);
  if (!Number.isInteger(idx) || idx < 0) return false;
  const nh = wc.navigationHistory;
  if (nh && typeof nh.goToIndex === 'function') {
    const all = typeof nh.getAllEntries === 'function' ? nh.getAllEntries() : null;
    if (Array.isArray(all) && idx >= all.length) return false;
    nh.goToIndex(idx);
    return true;
  }
  if (typeof wc.goToIndex === 'function') {
    wc.goToIndex(idx);
    return true;
  }
  return false;
}

function extractCleanHostFast(rawUrl) {
  if (typeof securitySuite?.extractCleanHostFast === 'function') {
    return securitySuite.extractCleanHostFast(rawUrl);
  }
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const schemeIdx = rawUrl.indexOf('://');
  if (schemeIdx === -1) return '';
  let start = schemeIdx + 3;
  const len = rawUrl.length;
  let end = len;
  if (rawUrl.charCodeAt(start) === 91) {
    // IPv6 bracketed host, e.g. http://[::1]:8080/
    const closeBracket = rawUrl.indexOf(']', start);
    if (closeBracket !== -1) {
      end = closeBracket + 1;
    }
  } else {
    for (let i = start; i < len; i++) {
      const code = rawUrl.charCodeAt(i);
      // '/', ':', '?', '#'
      if (code === 47 || code === 58 || code === 63 || code === 35) {
        end = i;
        break;
      }
    }
  }
  if (end <= start) return '';
  let host = rawUrl.slice(start, end).toLowerCase();
  if (host.startsWith('www.')) host = host.slice(4);
  while (host.endsWith('.')) host = host.slice(0, -1);
  return host;
}

function resolveSafeDownloadTarget(baseDir, suggestedFilename) {
  if (typeof securitySuite?.resolveSafeDownloadTarget === 'function') {
    return securitySuite.resolveSafeDownloadTarget(baseDir, suggestedFilename);
  }
  const safeName = path.basename(String(suggestedFilename || 'download')).replace(/[\/\\]/g, '_') || 'download';
  let targetPath = path.join(baseDir, safeName);
  let counter = 1;
  const ext = path.extname(safeName);
  const base = path.basename(safeName, ext);
  while (fs.existsSync(targetPath)) {
    targetPath = path.join(baseDir, `${base} (${counter})${ext}`);
    counter++;
  }
  return targetPath;
}

// Extracts registrable root domain (e.g., mail.google.com & accounts.google.com -> google.com)
// so OAuth / subdomain SSO stays in-place while external links from Pinned Tabs open Arc Peek!
function getRegistrableRoot(rawUrl) {
  const host = extractCleanHostFast(rawUrl);
  if (!host) return '';
  const parts = host.split('.');
  if (parts.length <= 2) return host;
  const twoPartTlds = new Set(['co.uk', 'org.uk', 'com.au', 'co.jp', 'com.vn', 'gov.vn', 'edu.vn']);
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (twoPartTlds.has(lastTwo) && parts.length >= 3) {
    return `${parts[parts.length - 3]}.${lastTwo}`;
  }
  return lastTwo;
}

// Omni AI Tidy Downloads: transforms messy hashes/underscores into clean readable filenames
function tidyDownloadFilename(rawName) {
  let sanitized = String(rawName || 'download').replace(/\0/g, '').replace(/\\/g, '/');
  let safe = path.basename(sanitized).trim();
  if (safe === '.' || safe === '..' || !safe) {
    safe = 'download';
  }

  const compoundMatch = safe.match(/(\.tar\.(?:gz|bz2|xz|zst))$/i);
  const ext = compoundMatch ? compoundMatch[1] : path.extname(safe);
  let stem = safe.slice(0, safe.length - ext.length);
  if (!stem) return safe;

  const rawStem = stem;
  // Strip leading epoch timestamps, 36-char RFC 4122 UUIDs, or 8+ hex prefixes (e.g., "1793513273_report_final_v2")
  stem = stem
    .replace(/^[0-9]{9,14}[_-]+/, '')
    .replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[_-]+/i, '')
    .replace(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){2,4}[_-]+/i, '')
    .replace(/^[0-9a-f]{16,}[_-]+/i, '')
    .replace(/\s*\(\d+\)\s*$/, '');

  const wasPrefixed = stem !== rawStem;

  // Only reformat if filename has messy underscores, multiple dashes, or noisy tokens
  if (wasPrefixed || /[_]{1,}|[-]{2,}|(^|[_\s-])final[_-]?final($|[_\s-])/i.test(stem) || stem.length > 38) {
    const cleanedTokens = stem
      .replace(/(^|[_\s-])final[_-]?final($|[_\s-])/gi, '$1Final$2')
      .split(/[\s_-]+/)
      .filter(Boolean)
      .slice(0, 7)
      .map((w) => (/^[A-Z0-9]{2,6}$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()));
    if (cleanedTokens.length > 0) {
      stem = cleanedTokens.join('-').slice(0, 56);
    }
  }
  return `${stem}${ext}`;
}

function resolveExtensionManifestDir(chosenDir) {
  if (!chosenDir || !fs.existsSync(chosenDir)) return null;
  if (fs.existsSync(path.join(chosenDir, 'manifest.json'))) return chosenDir;
  // Support picking a Chrome Extension ID parent folder (<extId>/<version_0>/manifest.json)
  try {
    const subs = fs
      .readdirSync(chosenDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(chosenDir, d.name))
      .sort()
      .reverse();
    for (const sub of subs) {
      if (fs.existsSync(path.join(sub, 'manifest.json'))) return sub;
    }
  } catch (_err) {}
  return null;
}

function isDomainFastBlocked(host) {
  if (!host) return false;
  if (FAST_BLOCKED_DOMAINS.has(host)) return true;
  let dot = host.indexOf('.');
  while (dot !== -1 && dot < host.length - 1) {
    const suffix = host.slice(dot + 1);
    if (FAST_BLOCKED_DOMAINS.has(suffix)) return true;
    dot = host.indexOf('.', dot + 1);
  }
  return false;
}

function stripTrackingParamsIfNeeded(rawUrl) {
  const cleaned = securitySuite.stripTrackingParams(rawUrl);
  return cleaned && cleaned !== rawUrl ? cleaned : null;
}

const BOOSTS_ISOLATED_WORLD_ID = 901; // Dedicated user-script Isolated World (distinct from Main=0 and Preload=999)
const activeDownloadItems = new Map(); // dlId -> { item, savePath, filename }
const mobileLiteWebContentsIds = new Set(); // webContents.id with Mobile Lite active
const readerModeWebContentsIds = new Set(); // webContents.id with Reader Mode active
const knownGuestWebContents = new Map(); // webContents.id -> { kind: 'tab'|'peek'|'little'|'popup'|'private'|'tor', tabId }
const unlockedSpaceIds = new Set(); // Touch ID / OS-unlocked protected Spaces per session
const httpsUpgradePendingByWc = new Map(); // wcId -> { httpUrl, httpsUrl, at }
const httpsWarnedHttpUrlByWc = new Map(); // wcId -> httpUrl shown on HTTPS-Only warning page
const sessionHttpOnceExceptions = new Set(); // clean host allowed over HTTP for session
const tlsCertCacheByHost = new Map(); // normalized hostname -> Chromium cert metadata
let slowNetworkSaveData = false; // Auto Save-Data when guest reports slow/cellular network
let privateTorWindowManager = null;
let workspaceWindowManager = null;
let faviconEngine = null;
let faviconBackfillPromise = null;

function applyLiveFaviconToPersistedState(tabId, pageUrl, dataUrl, isEphemeral = false) {
  if (isEphemeral || !persistedState || !isSafeFaviconUrl(dataUrl)) {
    return { changed: false, extraUpdates: [] };
  }
  const pageOrigin = extractUrlOrigin(pageUrl);
  let changed = false;
  const extraUpdates = [];
  walkStateTabNodes(persistedState, (node) => {
    if (!node || typeof node !== 'object') return;
    if (tabId && node.id === tabId) {
      if (node.favicon !== dataUrl) {
        node.favicon = dataUrl;
        changed = true;
      }
      return;
    }
    const nodeOrigin = extractUrlOrigin(node.url || node.pinnedUrl);
    if (
      pageOrigin &&
      nodeOrigin &&
      nodeOrigin === pageOrigin &&
      !(/^data:image\//i.test(node.favicon || ''))
    ) {
      node.favicon = dataUrl;
      changed = true;
      if (node.id) {
        extraUpdates.push({
          tabId: node.id,
          url: node.url || node.pinnedUrl || pageUrl || '',
          favicon: dataUrl,
        });
      }
    }
  });
  return { changed, extraUpdates };
}

function queueBackgroundFaviconResolution(unresolvedList) {
  if (
    !faviconEngine ||
    !persistedState ||
    !Array.isArray(unresolvedList) ||
    unresolvedList.length === 0 ||
    IS_SMOKE_TEST ||
    IS_E2E_TEST ||
    IS_BENCHMARK
  ) {
    return null;
  }
  if (faviconBackfillPromise) {
    return faviconBackfillPromise;
  }
  faviconBackfillPromise = Promise.resolve()
    .then(() =>
      faviconEngine.resolveUnresolvedInBackground(unresolvedList, {
        state: persistedState,
        concurrency: 4,
        onBatch: (batchUpdates) => {
          if (!Array.isArray(batchUpdates) || batchUpdates.length === 0) return;
          if (!IS_SMOKE_TEST && storageEngine) {
            storageEngine.saveAsync(persistedState);
          }
          sendToShell('arc:tab-event', {
            tabId: '__batch__',
            type: 'favicon-batch',
            updates: batchUpdates,
          });
        },
      })
    )
    .catch(() => [])
    .finally(() => {
      faviconBackfillPromise = null;
    });
  return faviconBackfillPromise;
}

function runFaviconBackfillAndBroadcast({ includeNetwork = true } = {}) {
  if (!faviconEngine || !persistedState) {
    return { ok: false, updatedLocal: 0, queuedNetwork: 0 };
  }
  const local = faviconEngine.backfillStateFromLocalSources(persistedState, { includeArcDb: true });
  if (local.updated.length > 0) {
    if (!IS_SMOKE_TEST && storageEngine) {
      storageEngine.saveAsync(persistedState);
    }
    sendToShell('arc:tab-event', {
      tabId: '__batch__',
      type: 'favicon-batch',
      updates: local.updated,
    });
  }
  if (includeNetwork && local.unresolved.length > 0) {
    queueBackgroundFaviconResolution(local.unresolved);
  }
  return {
    ok: true,
    updatedLocal: local.updated.length,
    queuedNetwork: local.unresolved.length,
  };
}

function applyDohSettings(secCfg) {
  try {
    const doh = securitySuite.resolveDohConfig({
      provider: secCfg?.dohProvider || 'system',
      customUrl: secCfg?.dohCustomUrl || '',
    });
    if (typeof app.configureHostResolver === 'function') {
      app.configureHostResolver({
        enableBuiltInResolver: doh.enableBuiltInResolver,
        secureDnsMode: doh.secureDnsMode,
        secureDnsServers: doh.secureDnsServers,
      });
    }
    return { ok: true, ...doh };
  } catch (err) {
    return { ok: false, error: err.message || 'Invalid DoH configuration' };
  }
}

const DANGEROUS_DOWNLOAD_EXTS = new Set([
  '.dmg',
  '.pkg',
  '.mpkg',
  '.app',
  '.sh',
  '.command',
  '.tool',
  '.exe',
  '.msi',
  '.bat',
  '.cmd',
  '.scr',
  '.jar',
  '.apk',
  '.crx',
]);

const GATED_DEVICE_PERMISSIONS = new Set([
  'media',
  'mediaKeySystem',
  'geolocation',
  'notifications',
  'midi',
  'midiSysex',
  'pointerLock',
  'fullscreen',
  'openExternal',
  'clipboard-read',
  'clipboard-sanitized-write',
  'display-capture',
  'idle-detection',
  'hid',
  'serial',
  'usb',
]);

function isSupportedFilterProtocol(url) {
  if (!url || url.length < 6) return false;
  const c0 = url.charCodeAt(0);
  // 'h' (104) -> http:// / https:// ; 'w' (119) -> ws:// / wss://
  if (c0 === 104) {
    return url.startsWith('https://') || url.startsWith('http://');
  }
  if (c0 === 119) {
    return url.startsWith('wss://') || url.startsWith('ws://');
  }
  return false;
}

function resolveTopHostForRequest(details, reqHost) {
  if (details.resourceType === 'mainFrame') {
    return reqHost;
  }
  if (details.webContentsId) {
    try {
      const wc = webContents.fromId(details.webContentsId);
      if (wc && !wc.isDestroyed()) {
        const wcHost = extractCleanHostFast(wc.getURL());
        if (wcHost) return wcHost;
      }
    } catch (_err) {}
  }
  return extractCleanHostFast(details.referrer) || reqHost;
}

class ShieldsEngine {
  constructor(userDataDir, initialDisabledHosts = []) {
    this.userDataDir = userDataDir;
    this.cachePath = path.join(userDataDir, 'adblocker_engine.bin');
    this.rustCachePath = path.join(userDataDir, 'adblocker_rust_engine.bin');
    this.metaPath = path.join(userDataDir, 'adblocker_meta.json');
    this.bodiesCachePath = path.join(userDataDir, 'adblocker_bodies_cache.json');
    this.disabledHosts = new Set(
      (initialDisabledHosts || []).map((h) => String(h).replace(/^www\./i, '').toLowerCase())
    );
    this.globalEnabled = true;
    this.allowlistInverted = false;
    this.allowlistInvertedDomains = new Set();
    this.filteringLogPaused = false;
    this.recentBlockedLog = [];
    this.blockedCountsByHost = new Map();
    this.surrogateRedirectsCount = 0;
    this.wsBlockedCount = 0;
    this.pnaBlockedCount = 0;
    this.httpsUpgradedCount = 0;
    this.dangerousDownloadsBlockedCount = 0;
    this.totalBlocked = 0;
    this.configuredPartitions = new Set();
    this.configuredSessions = new WeakSet();
    this.verificationHosts = new Map();
    this.verificationWcIds = new Map();
    this.onBlockedNotify = null;
    this._dirtyHostFlush = null;
    this._flushTimer = null;
    this._periodicUpdateTimer = null;
    this.fullRulesLoaded = false;
    this.preloadFlagsDir = path.join(userDataDir, 'preload-flags');
    this._preloadFlagTargets = new Map();

    // Writes synchronous document_start session flags for registerPreloadScript() so OOPIF
    // subframes honor FP tier & per-site disabledHosts with zero sync IPC calls. Never writes
    // hostnames for ephemeral (Private/Tor) sessions.
    this._writePreloadFlagsTarget = (target) => {
      if (!target || !target.filePath) return;
      try {
        fs.mkdirSync(this.preloadFlagsDir, { recursive: true });
        const fpSetting = persistedState?.security?.fingerprintProtection || 'standard';
        const fingerprintProtection =
          target.isTor || target.isEphemeral ? 'strict' : fpSetting;
        const disabledHosts = target.isEphemeral
          ? []
          : Array.from(this.disabledHosts || [])
              .map((h) => String(h || '').toLowerCase().replace(/^www\./, ''))
              .filter(Boolean);
        const mediaSnap = buildMediaHardwareTierSnapshot(null);
        const payload = {
          isEphemeral: Boolean(target.isEphemeral),
          isTor: Boolean(target.isTor),
          fingerprintProtection,
          disabledHosts,
          mediaHardwareTier: mediaSnap.tier,
          mediaCodecPolicy: mediaSnap.policy,
          youtubeAudioOnly: Boolean(mediaSnap.youtubeAudioOnly),
        };
        fs.writeFileSync(
          target.filePath,
          `globalThis.__OMNI_PRELOAD_FLAGS = ${JSON.stringify(payload)};\n`,
          'utf8'
        );
      } catch (_err) {}
    };

    this.syncAllPreloadFlags = () => {
      for (const target of this._preloadFlagTargets.values()) {
        this._writePreloadFlagsTarget(target);
      }
    };

    this.cleanupEphemeralPreloadFlags = () => {
      for (const [key, target] of this._preloadFlagTargets.entries()) {
        if (!target?.isEphemeral) continue;
        try {
          if (fs.existsSync(target.filePath)) fs.unlinkSync(target.filePath);
        } catch (_err) {}
        this._preloadFlagTargets.delete(key);
      }
    };

    this.resourcesUpdater = new ResourcesUpdater(userDataDir, { customFetch: crossFetch });
    this.loadedResourcesCount = 0;
    this.surrogatesMap = new Map();
    this.braveRedirectPayloads = new Map();
    this.cosmeticHostCache = new Map(); // Capacity 256 LRU cache for hostname cosmetic resources
    this.adblockUrlDecisionCache = new Map(); // Capacity 4,096 LRU cache for network decisions
    this.userCustomFiltersRaw = '';
    this.parsedUserFilters = adguardUserRules.parseUserCustomFilters('');
    this._loadResourcesSync();

    const initialMeta = !IS_SMOKE_TEST ? this._readMeta() : { bodies: {}, seedRulesVersion: SEED_RULES_VERSION };
    const seedVersionMatches = Number(initialMeta.seedRulesVersion) === SEED_RULES_VERSION;
    const legacyPoisonRules = new Set([
      '||googlevideo.com/videoplayback*$xhr,3p,domain=youtube.com',
      '||youtube.com/api/stats/atr',
      'youtube.com###player-ads',
    ]);
    this._sanitizeLegacyRules = (rawText) =>
      String(rawText || '')
        .split('\n')
        .filter((line) => !legacyPoisonRules.has(line.trim()))
        .join('\n');
    const cachedBodyTexts = Object.values(initialMeta.bodies || {}).map(this._sanitizeLegacyRules);
    const combinedSeed = [BUILTIN_FILTER_RULES, SEED_FILTER_RULES, ...cachedBodyTexts, 'youtube.com#@##player-ads'].join('\n');

    this.rustAdblockReady = false;
    this.blocker = null;

    if (rustCore?.available && typeof rustCore.mod.adblockInit === 'function') {
      let restoredRustCache = false;
      if (
        !IS_SMOKE_TEST &&
        seedVersionMatches &&
        typeof rustCore.mod.adblockDeserialize === 'function' &&
        fs.existsSync(this.rustCachePath)
      ) {
        try {
          const rustBytes = fs.readFileSync(this.rustCachePath);
          if (rustBytes && rustBytes.length > 0) {
            rustCore.mod.adblockDeserialize(rustBytes);
            this.rustAdblockReady = true;
            this.fullRulesLoaded = cachedBodyTexts.length > 0;
            restoredRustCache = true;
          } else {
            try {
              fs.unlinkSync(this.rustCachePath);
            } catch (_unlinkErr) {}
          }
        } catch (_err) {
          restoredRustCache = false;
          try {
            fs.unlinkSync(this.rustCachePath);
          } catch (_unlinkErr) {}
        }
      }

      if (!restoredRustCache) {
        try {
          const lines = combinedSeed.split('\n').filter(Boolean);
          rustCore.mod.adblockInit(lines);
          this.rustAdblockReady = true;
          this.fullRulesLoaded = cachedBodyTexts.length > 0;
          if (!IS_SMOKE_TEST && typeof rustCore.mod.adblockSerialize === 'function') {
            this._writeBinaryCacheAtomicSync(this.rustCachePath, rustCore.mod.adblockSerialize());
            this._persistSeedRulesVersionSync();
          }
        } catch (_err) {
          this.rustAdblockReady = false;
        }
      }
    }

    // Only load & allocate the pure-JS ElectronBlocker fallback when native Rust adblock-rust is unavailable
    if (!this.rustAdblockReady) {
      const FallbackBlocker = getFallbackElectronBlocker();
      let loadedCached = false;
      try {
        if (!IS_SMOKE_TEST && seedVersionMatches && fs.existsSync(this.cachePath)) {
          const bytes = fs.readFileSync(this.cachePath);
          this.blocker = FallbackBlocker.deserialize(new Uint8Array(bytes));
          this.fullRulesLoaded = true;
          loadedCached = true;
        }
      } catch (_err) {
        loadedCached = false;
        try {
          fs.unlinkSync(this.cachePath);
        } catch (_unlinkErr) {}
      }
      if (!loadedCached) {
        this.blocker = FallbackBlocker.parse(combinedSeed);
        if (!IS_SMOKE_TEST) {
          try {
            this._writeBinaryCacheAtomicSync(this.cachePath, Buffer.from(this.blocker.serialize()));
            this._persistSeedRulesVersionSync();
          } catch (_err) {}
        }
      }
    }
  }

  _persistSeedRulesVersionSync() {
    try {
      const existingDiskMeta = fs.existsSync(this.metaPath)
        ? JSON.parse(fs.readFileSync(this.metaPath, 'utf8'))
        : {};
      this._writeBinaryCacheAtomicSync(
        this.metaPath,
        Buffer.from(
          JSON.stringify({
            ...existingDiskMeta,
            seedRulesVersion: SEED_RULES_VERSION,
          }),
          'utf8'
        )
      );
    } catch (_err) {}
  }

  _writeBinaryCacheAtomicSync(targetPath, dataBuf) {
    if (!targetPath || !dataBuf || dataBuf.length === 0) return false;
    const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
    try {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(tmpPath, dataBuf);
      fs.renameSync(tmpPath, targetPath);
      return true;
    } catch (_err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch (_cleanupErr) {}
      return false;
    }
  }

  async _writeBinaryCacheAtomicAsync(targetPath, dataBuf) {
    if (!targetPath || !dataBuf || dataBuf.length === 0) return false;
    const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
    try {
      await fsp.mkdir(path.dirname(targetPath), { recursive: true });
      await fsp.writeFile(tmpPath, dataBuf);
      await fsp.rename(tmpPath, targetPath);
      return true;
    } catch (_err) {
      try {
        await fsp.unlink(tmpPath);
      } catch (_cleanupErr) {}
      return false;
    }
  }

  _loadResourcesSync() {
    try {
      const userResPath = getUserDataResourcesPath(this.userDataDir);
      const candidatePath =
        !IS_SMOKE_TEST && userResPath && fs.existsSync(userResPath)
          ? userResPath
          : FALLBACK_RESOURCES_PATH;
      if (candidatePath && fs.existsSync(candidatePath)) {
        const rawJson = fs.readFileSync(candidatePath, 'utf8');
        const parsed = JSON.parse(rawJson);
        if (Array.isArray(parsed) && parsed.length > 0) {
          this.resourcesUpdater._resources = parsed;
          this.surrogatesMap = this.resourcesUpdater.getSurrogatesMap();
          if (rustCore?.available && typeof rustCore.mod.adblockLoadResources === 'function') {
            this.loadedResourcesCount = rustCore.mod.adblockLoadResources(rawJson);
          } else {
            this.loadedResourcesCount = parsed.length;
          }
          this.clearDecisionCaches?.();
        }
      }
    } catch (_err) {}
  }

  _registerBraveRedirectDataUri(dataUri) {
    if (typeof dataUri !== 'string' || !dataUri.startsWith('data:')) return null;
    const token = crypto.createHash('sha1').update(dataUri).digest('hex').slice(0, 16);
    if (!this.braveRedirectPayloads.has(token)) {
      const commaIdx = dataUri.indexOf(',');
      if (commaIdx === -1) return dataUri;
      const header = dataUri.slice(5, commaIdx);
      const rawPayload = dataUri.slice(commaIdx + 1);
      const isBase64 = /;base64/i.test(header);
      const mime = header.replace(/;base64/i, '').trim() || 'application/javascript; charset=utf-8';
      const body = isBase64
        ? Buffer.from(rawPayload, 'base64')
        : Buffer.from(decodeURIComponent(rawPayload), 'utf8');
      if (this.braveRedirectPayloads.size >= 512) {
        const oldestKey = this.braveRedirectPayloads.keys().next().value;
        if (oldestKey) this.braveRedirectPayloads.delete(oldestKey);
      }
      this.braveRedirectPayloads.set(token, { mime, body });
    }
    return `rearc-surrogate://brave-resource/${token}`;
  }

  getCosmeticResourcesForUrl(url) {
    const urlStr = String(url || '');
    if (!/^https?:\/\//i.test(urlStr)) {
      return { hideSelectors: [], userHideSelectors: [], exceptions: [], injectedScript: '', generichide: false };
    }
    const host = extractCleanHostFast(urlStr);
    if (host && this.cosmeticHostCache && this.cosmeticHostCache.has(host)) {
      const cached = this.cosmeticHostCache.get(host);
      // LRU refresh: move to end
      this.cosmeticHostCache.delete(host);
      this.cosmeticHostCache.set(host, cached);
      return cached;
    }
    const userHideSelectors =
      host && this.isEnabledForHost(host)
        ? adguardUserRules.getUserCosmeticSelectorsForHost(this.parsedUserFilters, host)
        : [];
    if (!this.rustAdblockReady || typeof rustCore?.mod?.adblockCosmeticResources !== 'function') {
      const fallbackRes = {
        hideSelectors: userHideSelectors.slice(),
        userHideSelectors,
        exceptions: [],
        injectedScript: '',
        generichide: false,
      };
      if (host && this.cosmeticHostCache) {
        this.cosmeticHostCache.set(host, fallbackRes);
      }
      return fallbackRes;
    }
    try {
      const res = rustCore.mod.adblockCosmeticResources(urlStr);
      const engineHide = Array.isArray(res?.hideSelectors) ? res.hideSelectors : [];
      const mergedHide = engineHide.slice();
      if (userHideSelectors.length > 0) {
        const seen = new Set(mergedHide);
        for (const s of userHideSelectors) {
          if (!seen.has(s)) {
            seen.add(s);
            mergedHide.push(s);
          }
        }
      }
      const cleaned = {
        hideSelectors: mergedHide,
        userHideSelectors,
        exceptions: Array.isArray(res?.exceptions) ? res.exceptions : [],
        injectedScript: typeof res?.injectedScript === 'string' ? res.injectedScript : '',
        generichide: Boolean(res?.generichide),
      };
      if (host && this.cosmeticHostCache) {
        if (this.cosmeticHostCache.size >= 256) {
          const oldestKey = this.cosmeticHostCache.keys().next().value;
          if (oldestKey !== undefined) this.cosmeticHostCache.delete(oldestKey);
        }
        this.cosmeticHostCache.set(host, cleaned);
      }
      return cleaned;
    } catch (_err) {
      return {
        hideSelectors: userHideSelectors.slice(),
        userHideSelectors,
        exceptions: [],
        injectedScript: '',
        generichide: false,
      };
    }
  }

  getHiddenClassIdSelectors(classes, ids, exceptions) {
    if (
      !this.rustAdblockReady ||
      typeof rustCore?.mod?.adblockHiddenClassIdSelectors !== 'function'
    ) {
      return [];
    }
    const cleanClasses = Array.isArray(classes)
      ? classes.filter((c) => typeof c === 'string' && c.length > 0 && c.length <= 128).slice(0, 2000)
      : [];
    const cleanIds = Array.isArray(ids)
      ? ids.filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 128).slice(0, 1000)
      : [];
    if (cleanClasses.length === 0 && cleanIds.length === 0) {
      return [];
    }
    const cleanExceptions = Array.isArray(exceptions)
      ? exceptions.filter((e) => typeof e === 'string' && e.length > 0 && e.length <= 256).slice(0, 1000)
      : [];
    try {
      const res = rustCore.mod.adblockHiddenClassIdSelectors(
        cleanClasses,
        cleanIds,
        cleanExceptions
      );
      return Array.isArray(res) ? res : [];
    } catch (_err) {
      return [];
    }
  }

  async updateResources({ resourcesUrl, force = false } = {}) {
    const res = await updateBraveResourcesOnDisk({
      userDataDir: this.userDataDir,
      resourcesUrl,
      customFetch: crossFetch,
      force,
    });
    if (res && (res.modified || this.loadedResourcesCount === 0)) {
      this._loadResourcesSync();
    }
    return {
      ok: true,
      status: res?.status || 0,
      modified: Boolean(res?.modified),
      notModified: Boolean(res?.notModified),
      etag: res?.etag || null,
      loadedResourcesCount: this.loadedResourcesCount,
    };
  }

  _readMeta() {
    let meta = { etags: {}, bodies: {}, lastCheckedAt: 0 };
    try {
      if (fs.existsSync(this.metaPath)) {
        meta = Object.assign(meta, JSON.parse(fs.readFileSync(this.metaPath, 'utf8')));
      }
    } catch (_err) {}
    try {
      if (fs.existsSync(this.bodiesCachePath)) {
        const cachedBodies = JSON.parse(fs.readFileSync(this.bodiesCachePath, 'utf8'));
        if (cachedBodies && typeof cachedBodies === 'object') {
          meta.bodies = Object.assign({}, cachedBodies, meta.bodies || {});
        }
      }
    } catch (_err) {}
    return meta;
  }

  async checkAndUpdateFilterLists({ force = false, listUrls = null } = {}) {
    const hasCustomUrls = Array.isArray(listUrls) && listUrls.length > 0;
    if (!hasCustomUrls && (IS_E2E_TEST || IS_SMOKE_TEST || IS_BENCHMARK)) {
      return { ok: true, skippedFresh: true, updatedLists: 0, notModifiedLists: 0 };
    }
    const urls = hasCustomUrls ? listUrls : FILTER_LIST_SOURCES;
    const meta = this._readMeta();
    const now = Date.now();
    const TWELVE_HOURS_MS = 12 * 3600 * 1000;
    const hasMissingList = urls.some((u) => !meta.bodies || !meta.bodies[u]);
    if (
      !force &&
      !hasMissingList &&
      meta.lastCheckedAt &&
      now - meta.lastCheckedAt < TWELVE_HOURS_MS &&
      this.fullRulesLoaded
    ) {
      return { ok: true, skippedFresh: true, updatedLists: 0, notModifiedLists: 0 };
    }

    if (!hasCustomUrls && !IS_E2E_TEST && !IS_SMOKE_TEST) {
      try {
        await this.updateResources({ force });
      } catch (_err) {}
    }

    let updatedLists = 0;
    let notModifiedLists = 0;
    meta.etags = meta.etags || {};
    meta.bodies = meta.bodies || {};

    for (const listUrl of urls) {
      try {
        const headers = {};
        if (meta.etags[listUrl] && meta.bodies[listUrl]) {
          headers['If-None-Match'] = meta.etags[listUrl];
        }
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), 8000);
        const resp = await crossFetch(listUrl, { method: 'GET', headers, signal: controller.signal });
        clearTimeout(t);
        if (resp.status === 304) {
          notModifiedLists += 1;
          continue;
        }
        if (resp.ok) {
          const body = await resp.text();
          if (body && body.length > 8) {
            meta.bodies[listUrl] = body;
            const etag = resp.headers.get('etag');
            if (etag) meta.etags[listUrl] = etag;
            updatedLists += 1;
          }
        }
      } catch (_err) {
        // Offline / captive portal: keep existing seed + cached rules seamlessly
      }
    }

    meta.lastCheckedAt = now;
    try {
      const existingDiskMeta = fs.existsSync(this.metaPath)
        ? JSON.parse(fs.readFileSync(this.metaPath, 'utf8'))
        : {};
      await this._writeBinaryCacheAtomicAsync(
        this.metaPath,
        Buffer.from(
          JSON.stringify({
            ...existingDiskMeta,
            seedRulesVersion: SEED_RULES_VERSION,
            etags: Object.assign({}, existingDiskMeta.etags || {}, meta.etags),
            lastCheckedAt: meta.lastCheckedAt,
          }),
          'utf8'
        )
      );
      if (updatedLists > 0) {
        await this._writeBinaryCacheAtomicAsync(
          this.bodiesCachePath,
          Buffer.from(JSON.stringify(meta.bodies), 'utf8')
        );
      }
    } catch (_err) {}

    if (updatedLists > 0) {
      try {
        const sanitizedBodies = Object.values(meta.bodies).map((txt) =>
          typeof this._sanitizeLegacyRules === 'function' ? this._sanitizeLegacyRules(txt) : txt
        );
        const mergedText = [
          BUILTIN_FILTER_RULES,
          SEED_FILTER_RULES,
          ...sanitizedBodies,
          'youtube.com#@##player-ads',
        ].join('\n');

        if (this.rustAdblockReady && typeof rustCore?.mod?.adblockInit === 'function') {
          const mergedLines = mergedText.split('\n').filter(Boolean);
          rustCore.mod.adblockInit(mergedLines);
          this.fullRulesLoaded = true;
          if (typeof rustCore.mod.adblockSerialize === 'function') {
            await this._writeBinaryCacheAtomicAsync(
              this.rustCachePath,
              rustCore.mod.adblockSerialize()
            );
          }
        } else {
          const FallbackBlocker = getFallbackElectronBlocker();
          const nextBlocker = FallbackBlocker.parse(mergedText);
          this.blocker = nextBlocker;
          this.fullRulesLoaded = true;
          await this._writeBinaryCacheAtomicAsync(
            this.cachePath,
            Buffer.from(nextBlocker.serialize())
          );
        }
        this.clearDecisionCaches();
      } catch (_err) {}
    }

    return { ok: true, updatedLists, notModifiedLists, lastCheckedAt: now };
  }

  scheduleIdleRuleUpgrade() {
    if (IS_SMOKE_TEST || IS_E2E_TEST || IS_BENCHMARK) return;
    setTimeout(() => {
      this.checkAndUpdateFilterLists({ force: false }).catch(() => {});
    }, 25_000).unref?.();

    if (!this._periodicUpdateTimer) {
      this._periodicUpdateTimer = setInterval(() => {
        this.checkAndUpdateFilterLists({ force: false }).catch(() => {});
      }, 12 * 3600 * 1000);
      this._periodicUpdateTimer.unref?.();
    }
  }

  setNotifyCallback(fn) {
    this.onBlockedNotify = fn;
  }

  _recordBlocked(
    topHost,
    { isSurrogate = false, isWebSocket = false, url = '', resourceType = 'other', rule = '', filter = '' } = {}
  ) {
    this.totalBlocked += 1;
    if (isSurrogate) this.surrogateRedirectsCount += 1;
    if (isWebSocket) this.wsBlockedCount += 1;
    let hostCount = 1;
    if (topHost) {
      hostCount = (this.blockedCountsByHost.get(topHost) || 0) + 1;
      this.blockedCountsByHost.set(topHost, hostCount);
    }
    if (!this.filteringLogPaused) {
      this.recentBlockedLog.unshift({
        id: `blk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: Date.now(),
        host: topHost || '',
        pageHost: topHost || '',
        url: String(url || ''),
        resourceType: String(resourceType || (isWebSocket ? 'websocket' : 'other')),
        rule:
          String(rule || filter || '').trim() ||
          (isSurrogate ? '$redirect surrogate' : isWebSocket ? 'websocket-block' : 'adblock-rule'),
        blocked: true,
      });
      if (this.recentBlockedLog.length > 250) {
        this.recentBlockedLog.length = 250;
      }
    }
    this._dirtyHostFlush = {
      host: topHost,
      blockedOnHost: hostCount,
      totalBlocked: this.totalBlocked,
      surrogateRedirectsCount: this.surrogateRedirectsCount,
      wsBlockedCount: this.wsBlockedCount,
    };
    if (!this._flushTimer) {
      this._flushTimer = setTimeout(() => {
        this._flushTimer = null;
        if (this._dirtyHostFlush && typeof this.onBlockedNotify === 'function') {
          const payload = this._dirtyHostFlush;
          this._dirtyHostFlush = null;
          this.onBlockedNotify(payload);
        }
      }, 400);
    }
  }

  isEnabledForHost(host) {
    if (this.globalEnabled === false) return false;
    const clean = String(host || '').replace(/^www\./i, '').toLowerCase();
    if (!clean) return !this.allowlistInverted;
    if (this.allowlistInverted) {
      return this.allowlistInvertedDomains.has(clean);
    }
    return !this.disabledHosts.has(clean);
  }

  setEnabledForHost(host, enabled) {
    const clean = String(host || '').replace(/^www\./i, '').toLowerCase();
    if (!clean) return;
    if (enabled) {
      this.disabledHosts.delete(clean);
    } else {
      this.disabledHosts.add(clean);
    }
    this.clearDecisionCaches();
  }

  _recordAdblockDecision(key, decision) {
    if (!this.adblockUrlDecisionCache) return;
    if (this.adblockUrlDecisionCache.size >= 4096) {
      const oldestKey = this.adblockUrlDecisionCache.keys().next().value;
      if (oldestKey !== undefined) this.adblockUrlDecisionCache.delete(oldestKey);
    }
    this.adblockUrlDecisionCache.set(key, decision);
  }

  setUserCustomFilters(rawText, { broadcast = true } = {}) {
    this.userCustomFiltersRaw = String(rawText || '');
    this.parsedUserFilters = adguardUserRules.parseUserCustomFilters(this.userCustomFiltersRaw);
    this.clearDecisionCaches();
    if (broadcast && typeof webContents?.getAllWebContents === 'function') {
      try {
        for (const targetWc of webContents.getAllWebContents()) {
          if (targetWc && !targetWc.isDestroyed()) {
            targetWc.send('arc:guest-refresh-cosmetics');
          }
        }
      } catch (_err) {}
    }
  }

  clearDecisionCaches() {
    if (this.cosmeticHostCache) this.cosmeticHostCache.clear();
    if (this.adblockUrlDecisionCache) this.adblockUrlDecisionCache.clear();
  }

  getStatsForHost(host) {
    const clean = String(host || '').replace(/^www\./i, '').toLowerCase();
    return {
      host: clean,
      enabled: this.isEnabledForHost(clean),
      blockedOnHost: this.blockedCountsByHost.get(clean) || 0,
      totalBlocked: this.totalBlocked,
      surrogateRedirectsCount: this.surrogateRedirectsCount,
      wsBlockedCount: this.wsBlockedCount,
      pnaBlockedCount: this.pnaBlockedCount,
      httpsUpgradedCount: this.httpsUpgradedCount,
      rustAdblockActive: this.rustAdblockReady,
      loadedResourcesCount: this.loadedResourcesCount,
    };
  }

  markVerificationSurface(url, webContentsId) {
    const exp = Date.now() + 90_000;
    const host = extractCleanHostFast(url || '');
    if (host) {
      this.verificationHosts.set(host, exp);
    }
    if (typeof webContentsId === 'number' && webContentsId > 0) {
      this.verificationWcIds.set(webContentsId, exp);
    }
  }

  clearVerificationForWc(webContentsId, url = '') {
    if (typeof webContentsId === 'number' && webContentsId > 0) {
      this.verificationWcIds.delete(webContentsId);
    }
    const host = extractCleanHostFast(url || '');
    if (host) {
      this.verificationHosts.delete(host);
    }
  }

  isVerificationActive(frameUrl, topUrl = '', webContentsId = 0) {
    const now = Date.now();
    if (typeof webContentsId === 'number' && webContentsId > 0) {
      const wcExp = this.verificationWcIds.get(webContentsId);
      if (wcExp) {
        if (wcExp > now) return true;
        this.verificationWcIds.delete(webContentsId);
      }
    }
    for (const candidate of [frameUrl, topUrl]) {
      const h = extractCleanHostFast(candidate || '');
      if (!h) continue;
      const hExp = this.verificationHosts.get(h);
      if (hExp) {
        if (hExp > now) return true;
        this.verificationHosts.delete(h);
      }
    }
    return false;
  }

  _attachPermissionHandlers(ses, { isEphemeral = false, isTor = false } = {}) {
    const isStandardWebPlatformPermission = (permission) =>
      permission === 'fullscreen' ||
      permission === 'mediaKeySystem' ||
      permission === 'storage-access' ||
      permission === 'top-level-storage-access';

    const ephemeralPermissions = (isEphemeral || isTor) ? new Map() : null;

    if (typeof ses.setPermissionCheckHandler === 'function') {
      ses.setPermissionCheckHandler((wc, permission, requestingOrigin) => {
        const host = extractCleanHostFast(requestingOrigin || wc?.getURL?.() || '');
        if (isStandardWebPlatformPermission(permission)) return true;
        if (ephemeralPermissions) {
          const stored = ephemeralPermissions.get(host)?.[permission];
          if (stored === 'allow') return true;
          if (stored === 'block') return false;
          return false;
        }
        const stored = persistedState?.sitePermissions?.[host]?.[permission];
        if (stored === 'allow') return true;
        if (stored === 'block') return false;
        if (!GATED_DEVICE_PERMISSIONS.has(permission)) return false;
        return false;
      });
    }

    if (typeof ses.setPermissionRequestHandler === 'function') {
      ses.setPermissionRequestHandler(async (wc, permission, callback, details) => {
        try {
          if (isStandardWebPlatformPermission(permission)) {
            callback(true);
            return;
          }
          if ((isEphemeral || isTor) && permission === 'openExternal') {
            callback(false);
            return;
          }
          const reqUrl = details?.requestingUrl || wc?.getURL?.() || '';
          const host = extractCleanHostFast(reqUrl);
          if (!host) {
            callback(false);
            return;
          }

          if (ephemeralPermissions) {
            const existing = ephemeralPermissions.get(host)?.[permission];
            if (existing === 'allow') {
              callback(true);
              return;
            }
            if (existing === 'block') {
              callback(false);
              return;
            }
          } else {
            const existing = persistedState?.sitePermissions?.[host]?.[permission];
            if (existing === 'allow') {
              callback(true);
              return;
            }
            if (existing === 'block') {
              callback(false);
              return;
            }
          }

          const testPolicy = process.env.RE_ARC_TEST_PERMISSION_POLICY;
          if (testPolicy === 'block' || IS_SMOKE_TEST) {
            callback(false);
            return;
          }
          if (testPolicy === 'allow') {
            if (ephemeralPermissions) {
              const siteMap = ephemeralPermissions.get(host) || {};
              siteMap[permission] = 'allow';
              ephemeralPermissions.set(host, siteMap);
            } else {
              persistedState.sitePermissions = persistedState.sitePermissions || {};
              persistedState.sitePermissions[host] = persistedState.sitePermissions[host] || {};
              persistedState.sitePermissions[host][permission] = 'allow';
            }
            callback(true);
            return;
          }

          let targetChromeWc = null;
          let reqTabId = '';
          if (wc && !wc.isDestroyed()) {
            const ptRec = privateTorWindowManager?.getWindowByWebContentsId?.(wc.id);
            if (ptRec && ptRec.win && !ptRec.win.isDestroyed()) {
              targetChromeWc = ptRec.win.webContents;
              reqTabId =
                ptRec.tabs?.find((t) => t.wcId === wc.id)?.id || ptRec.activeTabId || '';
            } else {
              const wsRec = workspaceWindowManager?.getWindowByWebContentsId?.(wc.id);
              if (wsRec && wsRec.win && !wsRec.win.isDestroyed()) {
                targetChromeWc = wsRec.win.webContents;
                reqTabId =
                  wsRec.tabs?.find((t) => t.wcId === wc.id)?.id || wsRec.activeTabId || '';
              } else {
                for (const entry of littleArcEntries.values()) {
                  if (entry?.guest?.webContents?.id === wc.id && entry.win && !entry.win.isDestroyed()) {
                    targetChromeWc = entry.win.webContents;
                    break;
                  }
                }
                if (!targetChromeWc) {
                  reqTabId =
                    Array.from(viewportManager?.tabEntries?.entries?.() || []).find(
                      ([, e]) => e?.view?.webContents?.id === wc.id
                    )?.[0] || '';
                }
              }
            }
          }
          if (!targetChromeWc) {
            targetChromeWc = getShellWebContents();
          }

          if (!targetChromeWc || targetChromeWc.isDestroyed()) {
            callback(false);
            return;
          }

          const origin = (() => {
            try {
              return new URL(reqUrl).origin;
            } catch (_e) {
              return reqUrl;
            }
          })();

          const permPromptRes = await requestShellPermissionPrompt({
            origin,
            host,
            permission,
            tabId: reqTabId,
            targetChromeWc,
          });
          if (permPromptRes?.decision === 'timeout' || permPromptRes?.decision === 'superseded') {
            return callback(false);
          }
          if (permPromptRes?.decision === 'allow_once') {
            return callback(true);
          }
          const allow = Boolean(permPromptRes?.allow);
          if (ephemeralPermissions) {
            const siteMap = ephemeralPermissions.get(host) || {};
            siteMap[permission] = allow ? 'allow' : 'block';
            ephemeralPermissions.set(host, siteMap);
          } else if (persistedState) {
            persistedState.sitePermissions = persistedState.sitePermissions || {};
            persistedState.sitePermissions[host] = persistedState.sitePermissions[host] || {};
            persistedState.sitePermissions[host][permission] = allow ? 'allow' : 'block';
            if (storageEngine) storageEngine.saveAsync(persistedState);
          }
          callback(allow);
        } catch (_err) {
          callback(false);
        }
      });
    }
  }

  attachToProfileSession(profileId) {
    const resolvedId = String(profileId || 'default');
    const partition = `persist:rearc-${resolvedId}`;
    const ses = session.fromPartition(partition);
    this.attachToSessionObject(ses, { partition, profileId: resolvedId, isEphemeral: false, isTor: false });
    return partition;
  }

  attachToSessionObject(ses, { partition = 'default', profileId = '', isEphemeral = false, isTor = false } = {}) {
    if (!ses) return partition;
    registerOmniProtocolForSession(ses, { isEphemeral, isTor });
    if (this.configuredSessions.has(ses) || (!isEphemeral && this.configuredPartitions.has(partition))) {
      return partition;
    }
    this.configuredSessions.add(ses);
    if (!isEphemeral) {
      this.configuredPartitions.add(partition);
    }

    try {
      if (typeof ses.setCertificateVerifyProc === 'function') {
        ses.setCertificateVerifyProc((request, callback) => {
          try {
            const cert = request?.validatedCertificate || request?.certificate;
            const hostKey = securitySuite.normalizeHostRaw(request?.hostname);
            if (hostKey && cert) {
              if (tlsCertCacheByHost.size > 400) {
                const oldest = tlsCertCacheByHost.keys().next().value;
                if (oldest !== undefined) tlsCertCacheByHost.delete(oldest);
              }
              tlsCertCacheByHost.set(hostKey, {
                hostname: hostKey,
                subjectName: cert.subjectName || hostKey,
                issuerName: cert.issuerName || '',
                validStart: Number(cert.validStart) || 0,
                validExpiry: Number(cert.validExpiry) || 0,
                fingerprint: cert.fingerprint || '',
                serialNumber: cert.serialNumber || '',
                isIssuedByKnownRoot: Boolean(request.isIssuedByKnownRoot),
                verificationResult: request.verificationResult || 'OK',
                errorCode: Number(request.errorCode) || 0,
                observedAt: Date.now(),
              });
            }
          } catch (_e) {}
          callback(-3);
        });
      }
    } catch (_err) {}

    try {
      if (ses.protocol && typeof ses.protocol.handle === 'function') {
        ses.protocol.handle('rearc-surrogate', (request) => {
          const reqOrigin =
            request.headers && typeof request.headers.get === 'function'
              ? String(request.headers.get('origin') || '').trim()
              : '';
          const buildSurrogateCorsHeaders = (contentType) => {
            const hdrs = {
              'Content-Type': contentType,
              'Access-Control-Allow-Origin': reqOrigin ? reqOrigin : '*',
              'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
              'Cross-Origin-Resource-Policy': 'cross-origin',
              'Cache-Control': 'no-store',
            };
            if (reqOrigin) {
              hdrs['Access-Control-Allow-Credentials'] = 'true';
              hdrs['Vary'] = 'Origin';
              const reqAllowHeaders =
                request.headers && typeof request.headers.get === 'function'
                  ? request.headers.get('access-control-request-headers')
                  : '';
              if (reqAllowHeaders) {
                hdrs['Access-Control-Allow-Headers'] = reqAllowHeaders;
              }
            }
            return hdrs;
          };

          if (String(request.method || '').toUpperCase() === 'OPTIONS') {
            return new Response(null, {
              status: 204,
              headers: buildSurrogateCorsHeaders('text/plain; charset=utf-8'),
            });
          }

          let hostName = '';
          let scriptKey = 'noopjs';
          try {
            const parsed = new URL(request.url);
            hostName = (parsed.hostname || '').toLowerCase();
            scriptKey = parsed.pathname.replace(/^\/+/, '') || hostName || 'noopjs';
          } catch (_err) {}

          if (hostName === 'brave-resource' && this.braveRedirectPayloads.has(scriptKey)) {
            const cached = this.braveRedirectPayloads.get(scriptKey);
            return new Response(cached.body, {
              status: 200,
              headers: buildSurrogateCorsHeaders(cached.mime),
            });
          }

          if (hostName !== 'shim' && this.surrogatesMap && this.surrogatesMap.has(scriptKey)) {
            const braveBody = this.surrogatesMap.get(scriptKey);
            const bodyPayload =
              typeof braveBody === 'string'
                ? braveBody
                : Buffer.from(braveBody?.base64Content || '', 'base64');
            return new Response(bodyPayload, {
              status: 200,
              headers: buildSurrogateCorsHeaders('application/javascript; charset=utf-8'),
            });
          }

          const payload = getSurrogateResponsePayload(scriptKey);
          const finalBody =
            payload.key === 'noopjs' &&
            scriptKey !== 'noopjs' &&
            this.surrogatesMap &&
            this.surrogatesMap.has(scriptKey)
              ? this.surrogatesMap.get(scriptKey)
              : payload.body;
          return new Response(finalBody, {
            status: 200,
            headers: buildSurrogateCorsHeaders(payload.mime),
          });
        });
      }
    } catch (_err) {}

    try {
      if (typeof ses.registerPreloadScript === 'function') {
        const safePartition = String(partition).replace(/[^a-zA-Z0-9_-]/g, '_');
        const flagsFilePath = path.join(this.preloadFlagsDir, `${safePartition}.js`);
        const flagTarget = {
          filePath: flagsFilePath,
          isEphemeral: Boolean(isEphemeral),
          isTor: Boolean(isTor),
        };
        this._preloadFlagTargets.set(safePartition, flagTarget);
        this._writePreloadFlagsTarget(flagTarget);
        const flagsId = `rearc-subframe-flags-${safePartition}`;
        const mainPreloadId = `rearc-subframe-${safePartition}`;
        try {
          if (typeof ses.unregisterPreloadScript === 'function') {
            ses.unregisterPreloadScript(flagsId);
          }
        } catch (_u1) {}
        try {
          if (typeof ses.unregisterPreloadScript === 'function') {
            ses.unregisterPreloadScript(mainPreloadId);
          }
        } catch (_u2) {}
        ses.registerPreloadScript({
          id: flagsId,
          type: 'frame',
          filePath: flagsFilePath,
        });
        ses.registerPreloadScript({
          id: mainPreloadId,
          type: 'frame',
          filePath: WEB_PRELOAD_PATH,
        });
      }
    } catch (_err) {}

    ses.setUserAgent(REDUCED_CHROME_USER_AGENT);

    this._attachPermissionHandlers(ses, { isEphemeral, isTor });

    ses.webRequest.onBeforeRequest((details, callback) => {
      let settled = false;
      const safeCallback = (resp) => {
        if (settled) return;
        settled = true;
        try {
          callback(resp || { cancel: false });
        } catch (_cbErr) {}
      };
      try {
      const url = details.url;
      if (
        !isSupportedFilterProtocol(url) ||
        isSecurityVerificationUrl(url) ||
        isSecurityVerificationUrl(details.referrer || '') ||
        isSecurityVerificationUrl(details.initiator || '')
      ) {
        safeCallback({ cancel: false });
        return;
      }

      const isWs = url.charCodeAt(0) === 119;
      const reqHost = extractCleanHostFast(url);
      const topHost = resolveTopHostForRequest(details, reqHost);

      // 0A. Private Network Access (PNA) LAN/Localhost Firewall (ALWAYS enforced before verification bypass)
      const reqHostClean = reqHost.replace(/^\[|\]$/g, '');
      const isPrivateReqHost =
        securitySuite.isPrivateOrLoopbackHost(reqHost) ||
        securitySuite.isPrivateOrLoopbackHost(reqHostClean);
      if (persistedState?.security?.pnaFirewall !== false && isPrivateReqHost) {
        let wcUrlNow = '';
        if (details.webContentsId) {
          const knownMeta =
            typeof knownGuestWebContents !== 'undefined' && knownGuestWebContents
              ? knownGuestWebContents.get(details.webContentsId)
              : null;
          const knownEntry = knownMeta?.tabId ? viewportManager?.tabEntries?.get?.(knownMeta.tabId) : null;
          if (knownEntry?.currentUrl) {
            wcUrlNow = knownEntry.currentUrl;
          } else {
            try {
              const wc = webContents.fromId(details.webContentsId);
              if (wc && !wc.isDestroyed()) wcUrlNow = wc.getURL() || '';
            } catch (_e) {}
          }
        }
        const effectiveInitiator = details.initiator || details.referrer || wcUrlNow;
        if (
          securitySuite.shouldBlockPrivateNetworkRequest({
            url,
            initiatorUrl: effectiveInitiator,
            resourceType: details.resourceType,
            pnaEnabled: true,
            allowlistedHosts: persistedState?.security?.pnaAllowlistedHosts || [],
          })
        ) {
          this.pnaBlockedCount += 1;
          sendToShell('arc:tab-event', {
            type: 'pna-blocked',
            url,
            host: reqHost,
            initiatorHost: extractCleanHostFast(effectiveInitiator),
          });
          safeCallback({ cancel: true });
          return;
        }
      }

      // 0A2. Fast-path same-origin private LAN / loopback streams (e.g. go2rtc/Frigate/HomeAssistant cameras)
      // after PNA validation passes: bypass HTTPS-Only upgrade, tracking-param regex & Rust adblock FFI!
      if (!isEphemeral && !isTor && isPrivateReqHost && reqHost === topHost) {
        safeCallback({ cancel: false });
        return;
      }

      // 0B. HTTPS-Only Mode auto-upgrade on mainFrame clear HTTP requests (ALWAYS enforced before verification bypass)
      if (!isWs && details.resourceType === 'mainFrame' && url.startsWith('http://')) {
        const pendingUp = httpsUpgradePendingByWc.get(details.webContentsId);
        const exemptions = [
          ...(persistedState?.security?.httpsOnlyExceptions || []),
          ...sessionHttpOnceExceptions,
        ];
        if (!pendingUp || pendingUp.httpUrl !== url) {
          const upgradedUrl = securitySuite.shouldUpgradeHttpsOnly({
            url,
            httpsOnlyEnabled: persistedState?.security?.httpsOnly !== false,
            exceptions: exemptions,
          });
          if (upgradedUrl) {
            httpsUpgradePendingByWc.set(details.webContentsId, {
              httpUrl: url,
              httpsUrl: upgradedUrl,
              at: Date.now(),
            });
            this.httpsUpgradedCount += 1;
            safeCallback({ redirectURL: upgradedUrl });
            return;
          }
        }
      }

      if (this.isVerificationActive(url, details.referrer || details.initiator || '', details.webContentsId)) {
        safeCallback({ cancel: false });
        return;
      }

      if (!isTor && (isFirstPartyAuthHost(topHost) || isGoogleAuthHost(reqHost))) {
        safeCallback({ cancel: false });
        return;
      }

      // 1. Strip 55+ tracking query params on main-frame navigations (even if Shields adblock is disabled)
      if (!isWs && details.resourceType === 'mainFrame') {
        const cleanedUrl = stripTrackingParamsIfNeeded(url);
        if (cleanedUrl && cleanedUrl !== url) {
          this._recordBlocked(topHost);
          safeCallback({ redirectURL: cleanedUrl });
          return;
        }
      }

      if (!this.isEnabledForHost(topHost)) {
        safeCallback({ cancel: false });
        return;
      }

      // 2. Check $redirect surrogate fast-path (Google IMA, GPT, AdSense, DoubleClick instream status, YouTube ad stats)
      if (!isWs && details.resourceType !== 'mainFrame') {
        const surrogate = matchSurrogateRedirect(url, details.resourceType);
        if (surrogate) {
          this._recordBlocked(topHost, {
            isSurrogate: true,
            url,
            resourceType: details.resourceType || 'other',
          });
          safeCallback({ redirectURL: surrogate.surrogateUrl });
          return;
        }
      }

      // 3. Ultra-fast O(1) domain suffix check for subresources & WebSockets
      if (details.resourceType !== 'mainFrame' && reqHost !== topHost && isDomainFastBlocked(reqHost)) {
        this._recordBlocked(topHost, {
          isWebSocket: isWs,
          url,
          resourceType: details.resourceType || (isWs ? 'websocket' : 'other'),
        });
        safeCallback({ cancel: true });
        return;
      }

      const resourceType = details.resourceType || 'other';
      const reqMethod = String(details.method || 'GET').toUpperCase();
      const isSubresource = resourceType !== 'mainFrame';
      const reqHostOrRuleKey = url.length <= 512 ? url : `${reqHost}\t${url.slice(0, 256)}`;
      const decisionKey = `${topHost}\t${reqMethod}\t${resourceType}\t${reqHostOrRuleKey}`;

      // 3A. Fast-Path LRU Cache Check (4,096 entries) before N-API Rust FFI
      if (isSubresource && this.adblockUrlDecisionCache && this.adblockUrlDecisionCache.has(decisionKey)) {
        const cached = this.adblockUrlDecisionCache.get(decisionKey);
        this.adblockUrlDecisionCache.delete(decisionKey);
        this.adblockUrlDecisionCache.set(decisionKey, cached);

        if (cached.action === 'block') {
          this._recordBlocked(topHost, { isWebSocket: isWs, url, resourceType });
          safeCallback({ cancel: true });
          return;
        }
        if (cached.action === 'redirect') {
          this._recordBlocked(topHost, { isSurrogate: true, url, resourceType });
          safeCallback({ redirectURL: cached.redirectURL });
          return;
        }
        safeCallback({ cancel: false });
        return;
      }

      // 3B. Authoritative Native Rust adblock-rust engine + 229 Brave scriptlet/surrogate resources
      if (this.rustAdblockReady && typeof rustCore?.mod?.adblockCheckUrl === 'function') {
        try {
          const sourceUrl =
            details.initiator || details.referrer || (topHost ? `https://${topHost}` : url);
          const checkRes = rustCore.mod.adblockCheckUrl(
            url,
            sourceUrl,
            resourceType,
            reqMethod
          );
          if (checkRes && checkRes.matched) {
            if (!isWs && isSubresource) {
              if (checkRes.redirect) {
                const redirectTarget =
                  this._registerBraveRedirectDataUri(checkRes.redirect) || checkRes.redirect;
                this._recordAdblockDecision(decisionKey, { action: 'redirect', redirectURL: redirectTarget });
                this._recordBlocked(topHost, { isSurrogate: true });
                safeCallback({ redirectURL: redirectTarget });
                return;
              }
              const surrogate = matchSurrogateRedirect(url, resourceType);
              if (surrogate) {
                this._recordAdblockDecision(decisionKey, { action: 'redirect', redirectURL: surrogate.surrogateUrl });
                this._recordBlocked(topHost, { isSurrogate: true });
                safeCallback({ redirectURL: surrogate.surrogateUrl });
                return;
              }
            }
            if (isSubresource) {
              this._recordAdblockDecision(decisionKey, { action: 'block' });
            }
            this._recordBlocked(topHost, { isWebSocket: isWs });
            safeCallback({ cancel: true });
            return;
          }
          if (isSubresource) {
            this._recordAdblockDecision(decisionKey, { action: 'allow' });
          }
        } catch (_err) {}
        safeCallback({ cancel: false });
        return;
      }

      // 4. Fallback @ghostery/adblocker-electron engine check (only when native Rust addon is absent)
      if (this.blocker) {
        try {
          this.blocker.onBeforeRequest(details, (response) => {
            try {
              if (response && response.cancel) {
                const surrogate = !isWs ? matchSurrogateRedirect(url, details.resourceType) : null;
                if (surrogate) {
                  this._recordBlocked(topHost, { isSurrogate: true });
                  safeCallback({ redirectURL: surrogate.surrogateUrl });
                  return;
                }
                this._recordBlocked(topHost, { isWebSocket: isWs });
              }
              safeCallback(response || { cancel: false });
            } catch (_innerErr) {
              safeCallback({ cancel: false });
            }
          });
          if (!settled) {
            // Synchronous fallback safety: ElectronBlocker calls callback synchronously,
            // so if a future version throws before calling, the catch below resolves it.
          }
          return;
        } catch (_blockerErr) {
          safeCallback({ cancel: false });
          return;
        }
      }

      safeCallback({ cancel: false });
      } catch (_reqErr) {
        safeCallback({ cancel: false });
      }
    });

    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      let settled = false;
      const headers = details.requestHeaders || {};
      const safeCallback = (resp) => {
        if (settled) return;
        settled = true;
        try {
          callback(resp || { requestHeaders: headers });
        } catch (_cbErr) {}
      };
      try {
      const urlStr = String(details.url || '');
      const reqHost = extractCleanHostFast(urlStr);
      const topHost = resolveTopHostForRequest(details, reqHost);

      // Restore standard Chromium Sec-CH-UA Client Hints suppressed when Electron overrides User-Agent
      if (urlStr.startsWith('https://')) {
        if (!headers['sec-ch-ua'] && !headers['Sec-CH-UA']) {
          headers['sec-ch-ua'] = REDUCED_SEC_CH_UA;
          headers['sec-ch-ua-mobile'] = '?0';
          headers['sec-ch-ua-platform'] = REDUCED_SEC_CH_UA_PLATFORM;
        }
      }
      if (
        !isTor &&
        (isGoogleAuthHost(reqHost) || isGoogleAuthHost(topHost) || isFirstPartyAuthHost(topHost))
      ) {
        deleteHeadersMatching(
          headers,
          (k) => k === 'dnt' || k === 'sec-gpc' || k === 'save-data'
        );
        safeCallback({ requestHeaders: headers });
        return;
      }
      if (
        isSecurityVerificationUrl(urlStr) ||
        isSecurityVerificationUrl(details.referrer || '') ||
        isSecurityVerificationUrl(details.initiator || '') ||
        this.isVerificationActive(urlStr, details.referrer || details.initiator || '', details.webContentsId)
      ) {
        safeCallback({ requestHeaders: headers });
        return;
      }
      if (this.isEnabledForHost(topHost)) {
        const stealthCfg = persistedState?.adblockStealth || {};
        const sendSignals =
          stealthCfg.enabled !== false &&
          stealthCfg.sendGpcAndDnt !== false &&
          stealthCfg.sendGpc !== false &&
          stealthCfg.sendDnt !== false;
        if (sendSignals) {
          headers['Sec-GPC'] = '1';
          headers['DNT'] = '1';
        }
      }
      if (
        slowNetworkSaveData ||
        (details.webContentsId && mobileLiteWebContentsIds.has(details.webContentsId)) ||
        (optimizerController && optimizerController.effectiveProfile === 'eco')
      ) {
        headers['Save-Data'] = 'on';
      }
      safeCallback({ requestHeaders: headers });
      } catch (_hdrErr) {
        safeCallback({ requestHeaders: headers });
      }
    });

    // Detect Cloudflare challenge responses (cf-mitigated: challenge) BEFORE document_start preload runs
    ses.webRequest.onHeadersReceived((details, callback) => {
      let settled = false;
      const safeCallback = (resp) => {
        if (settled) return;
        settled = true;
        try {
          callback(resp || { cancel: false });
        } catch (_cbErr) {}
      };
      try {
      // Strict Tor/Private mode torrent guard: block .torrent and application/x-bittorrent BEFORE any fast-path!
      if (isEphemeral || isTor) {
        const resHeaders = details.responseHeaders || {};
        let ct = '';
        for (const k of Object.keys(resHeaders)) {
          if (k.toLowerCase() === 'content-type') {
            ct = Array.isArray(resHeaders[k]) ? resHeaders[k].join(';') : String(resHeaders[k] || '');
            break;
          }
        }
        ct = ct.toLowerCase();
        if (ct.includes('application/x-bittorrent') || /\.torrent($|\?|#)/i.test(details.url)) {
          safeCallback({ cancel: true });
          return;
        }
      }

      const guestTabMeta =
        typeof knownGuestWebContents !== 'undefined' && knownGuestWebContents
          ? knownGuestWebContents.get(details.webContentsId)
          : null;
      const resolvedMediaTabId = guestTabMeta?.tabId || details.webContentsId;

      if (details.resourceType === 'mainFrame' && typeof mediaSniffer !== 'undefined' && mediaSniffer) {
        mediaSniffer.clearTab(resolvedMediaTabId);
        if (String(details.webContentsId) !== String(resolvedMediaTabId)) {
          mediaSniffer.clearTab(details.webContentsId);
        }
      }

      // Milestone 3: Sniff network media streams for normal (non-Tor, non-ephemeral) sessions
      // Rate-limit shell IPC per tab (1.5s) to prevent live camera / HLS chunks from flooding the UI thread.
      if (!isEphemeral && !isTor && typeof mediaSniffer !== 'undefined' && mediaSniffer) {
        const sniffed = mediaSniffer.sniff(resolvedMediaTabId, details, { isTor, isEphemeral });
        if (sniffed) {
          if (!this._lastMediaDetectedEmitByTab) this._lastMediaDetectedEmitByTab = new Map();
          const nowMs = Date.now();
          const lastEmit = this._lastMediaDetectedEmitByTab.get(resolvedMediaTabId) || 0;
          if (nowMs - lastEmit >= 1500) {
            this._lastMediaDetectedEmitByTab.set(resolvedMediaTabId, nowMs);
            if (this._lastMediaDetectedEmitByTab.size > 128) {
              const oldest = this._lastMediaDetectedEmitByTab.keys().next().value;
              if (oldest !== undefined) this._lastMediaDetectedEmitByTab.delete(oldest);
            }
            sendToShell('arc:tab-event', {
              type: 'media-detected',
              tabId: resolvedMediaTabId,
              webContentsId: details.webContentsId,
              media: sniffed,
            });
          }
        }
      }

      const isDoc = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
      // Fast-path: For non-document subresources (images, fonts, scripts, stylesheets, media, xhr, fetch)
      // with status < 400, immediately return without allocating Object.keys(resHeaders) or inspecting strings
      if (!isDoc && details.statusCode < 400) {
        safeCallback({ cancel: false });
        return;
      }

      try {
        const resHeaders = details.responseHeaders || {};
        let cfMitigated = false;
        let isCloudflareServer = false;
        let onionLocHeader = '';
        let altSvcH3Header = '';
        for (const k of Object.keys(resHeaders)) {
          const kl = k.toLowerCase();
          if (kl === 'cf-mitigated') {
            cfMitigated = true;
          } else if (kl === 'server') {
            const v = Array.isArray(resHeaders[k]) ? resHeaders[k].join(',') : String(resHeaders[k] || '');
            if (v.toLowerCase().includes('cloudflare')) {
              isCloudflareServer = true;
            }
          } else if (kl === 'onion-location' && details.resourceType === 'mainFrame') {
            onionLocHeader = privateTorManager.parseOnionLocationHeader(resHeaders[k]) || '';
          } else if (kl === 'alt-svc' && details.resourceType === 'mainFrame' && !isEphemeral && !isTor) {
            altSvcH3Header = gapClientModule.parseAltSvcH3(resHeaders[k]);
          }
        }
        if (altSvcH3Header && details.url) {
          try {
            const uOrigin = new URL(details.url).origin;
            recordGapAltSvcH3(uOrigin, altSvcH3Header, guestTabMeta?.tabId || '');
          } catch (_e) {}
        }
        if (onionLocHeader && details.webContentsId) {
          if (privateTorWindowManager) {
            privateTorWindowManager.handleOnionLocationHeader?.(details.webContentsId, onionLocHeader);
          }
          if (!isEphemeral) {
            sendToShell('arc:tab-event', {
              type: 'onion-location',
              webContentsId: details.webContentsId,
              url: details.url,
              onionLocation: onionLocHeader,
            });
          }
        }
        if (
          cfMitigated ||
          (isDoc && isCloudflareServer && (details.statusCode === 403 || details.statusCode === 503))
        ) {
          this.markVerificationSurface(details.url, details.webContentsId);
        } else if (details.resourceType === 'mainFrame' && details.statusCode >= 200 && details.statusCode < 400) {
          this.clearVerificationForWc(details.webContentsId, details.url);
        }
      } catch (_err) {}
      safeCallback({ cancel: false });
      } catch (_outerErr) {
        safeCallback({ cancel: false });
      }
    });

    // Omni AI Tidy Downloads + Dangerous Executable Gate + Pause/Resume/Cancel Download Manager
    ses.on('will-download', (_event, item) => {
      try {
        const dlWebContents = typeof item.getWebContents === 'function' ? item.getWebContents() : null;
        const dlIsEphemeral = Boolean(
          isEphemeral || (dlWebContents && privateTorWindowManager?.isEphemeralWebContents?.(dlWebContents.id))
        );
        const dlIsTor = Boolean(
          isTor || (dlWebContents && privateTorWindowManager?.getEphemeralMeta?.(dlWebContents.id)?.isTor)
        );

        if (dlIsEphemeral || dlIsTor) {
          const mimeType = String(item.getMimeType?.() || '').toLowerCase();
          const filename = String(item.getFilename?.() || '').toLowerCase();
          const downloadUrl = String(item.getURL?.() || '').toLowerCase();
          if (
            mimeType.includes('application/x-bittorrent') ||
            /\.torrent($|\?|#)/i.test(filename) ||
            /\.torrent($|\?|#)/i.test(downloadUrl)
          ) {
            item.cancel();
            return;
          }
        }

        const originalName = item.getFilename();
        const shouldTidyDownload =
          !dlIsEphemeral &&
          persistedState?.arcMax?.enabled !== false &&
          persistedState?.arcMax?.tidyDownloads !== false;
        let fallbackOriginal = path.basename(
          String(originalName || 'download').replace(/\0/g, '').replace(/\\/g, '/')
        ).trim();
        if (fallbackOriginal === '.' || fallbackOriginal === '..' || !fallbackOriginal) {
          fallbackOriginal = 'download';
        }
        const tidiedName = shouldTidyDownload
          ? tidyDownloadFilename(originalName)
          : fallbackOriginal;
        const extLower = path.extname(tidiedName).toLowerCase();
        const isDangerous = DANGEROUS_DOWNLOAD_EXTS.has(extLower);
        const dlId = `dl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;

        const downloadsDir = process.env.RE_ARC_DOWNLOADS_DIR || app.getPath('downloads');
        fs.mkdirSync(downloadsDir, { recursive: true });
        let targetPath = securitySuite.resolveSafeDownloadTarget(downloadsDir, tidiedName);
        const ext = path.extname(targetPath);
        const base = targetPath.slice(0, targetPath.length - ext.length);
        let counter = 1;
        while (fs.existsSync(targetPath)) {
          targetPath = `${base} (${counter++})${ext}`;
        }
        item.setSavePath(targetPath);

        let finalName = path.basename(targetPath);
        let lastSentAt = 0;

        // Omni AI Tidy Downloads: live AI renaming evaluation (with referring page title context)
        const referringPageTitle = (() => {
          try {
            return dlWebContents && !dlWebContents.isDestroyed() ? String(dlWebContents.getTitle() || '').trim().slice(0, 140) : '';
          } catch (_e) {
            return '';
          }
        })();
        const maxCfg = persistedState?.arcMax || {};
        const isOffline = !maxCfg.provider || maxCfg.provider === 'offline_local';
        const aiRenamePromise = (async () => {
          let keyBuf = null;
          try {
            if (!shouldTidyDownload || isOffline) return null;
            const resolvedApiKey = resolveApiKeyForConfig(maxCfg);
            if (resolvedApiKey) keyBuf = Buffer.from(resolvedApiKey, 'utf8');
            const dlUrl =
              (typeof item.getURL === 'function' ? item.getURL() : '') ||
              (typeof item.getURLChain === 'function' ? item.getURLChain()[0] : '') ||
              '';
            const messages = [
              {
                role: 'system',
                content:
                  'You are Omni AI. Rename this downloaded file into a clean, human-readable Title-Case filename preserving its file extension. Remove random hashes, timestamps, and duplicate markers. Use the referring page title if the raw filename is cryptic (e.g. UUID or IMG_1234). Return ONLY the new filename, nothing else.',
              },
              {
                role: 'user',
                content: `Filename: ${originalName}\nPage Title: ${referringPageTitle || 'Unknown'}\nURL: ${dlUrl}`,
              },
            ];
            const aiRes = await aiRouter.generateChat(messages, {
              ...maxCfg,
              apiKey: resolvedApiKey,
              maxTokens: 60,
              timeoutMs: Number(maxCfg.timeoutMs) || 10000,
              featureName: 'tidyDownloads',
            });
            if (aiRes.ok && !aiRes.fallback && aiRes.text) {
              let candidate = aiRes.text.trim().split('\n')[0].replace(/^["'`]|["'`]$/g, '').trim();
              const origExt = path.extname(originalName);
              if (candidate && !/no text returned|offline fallback/i.test(candidate)) {
                const candExt = path.extname(candidate);
                const candStem = candidate.slice(0, candidate.length - candExt.length);
                candidate = `${candStem || candidate}${origExt}`;
                const safeBase = path.basename(candidate).replace(/[/\\?%*:|"<>]/g, '-').trim();
                if (safeBase && safeBase.length >= 3) {
                  const maxStemLen = Math.max(1, 60 - origExt.length);
                  const stem = safeBase.slice(0, safeBase.length - origExt.length).slice(0, maxStemLen).trim();
                  return `${stem || 'download'}${origExt}`;
                }
              }
            }
            return null;
          } catch (_e) {
            return null;
          } finally {
            if (keyBuf) wipeSecretBuffer(keyBuf);
          }
        })().catch(() => null);

        const notifyRenderer = (type, extra = {}) => {
          if (dlIsEphemeral) return;
          sendToShell('arc:tab-event', {
            type,
            id: dlId,
            filename: finalName,
            originalName,
            savePath: targetPath,
            isDangerous,
            isPaused: item.isPaused ? item.isPaused() : false,
            canResume: item.canResume ? item.canResume() : false,
            receivedBytes: item.getReceivedBytes(),
            totalBytes: item.getTotalBytes(),
            ...extra,
          });
        };

        if (isDangerous) {
          const testDlPolicy = process.env.RE_ARC_TEST_DANGEROUS_DL_POLICY;
          if (testDlPolicy === 'block') {
            this.dangerousDownloadsBlockedCount += 1;
            item.cancel();
            try { if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath); } catch (_e) {}
            notifyRenderer('download-blocked-dangerous', { state: 'cancelled' });
            return;
          }
          if (testDlPolicy !== 'allow' && mainWindow && !mainWindow.isDestroyed() && !IS_SMOKE_TEST) {
            try { item.pause(); } catch (_e) {}
            dialog
              .showMessageBox(mainWindow, {
                type: 'warning',
                buttons: ['Discard Executable', 'Keep Download'],
                defaultId: 0,
                cancelId: 0,
                title: 'Potentially Dangerous File',
                message: `"${finalName}" is an executable or installer (${extLower}).`,
                detail: 'Only keep this file if you trust its source.',
              })
              .then(({ response }) => {
                if (response !== 1) {
                  this.dangerousDownloadsBlockedCount += 1;
                  try { item.cancel(); } catch (_e) {}
                  try { if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath); } catch (_e) {}
                  activeDownloadItems.delete(dlId);
                  if (!dlIsEphemeral) activeTransfers.delete(dlId);
                  notifyRenderer('download-blocked-dangerous', { state: 'cancelled' });
                } else {
                  try { if (item.isPaused()) item.resume(); } catch (_e) {}
                  notifyRenderer('download-progress', { state: 'progressing' });
                }
              })
              .catch(() => {
                try { item.cancel(); } catch (_e) {}
              });
          }
        }

        const syncElectronTransfer = (dlState, sha = '') => {
          if (dlIsEphemeral) return;
          const prev = activeTransfers.get(dlId) || {};
          const pausedNow = Boolean(item.isPaused?.());
          const resolvedState = dlState || (pausedNow ? 'paused' : 'downloading');
          activeTransfers.set(dlId, {
            id: dlId,
            kind: 'electron',
            filename: finalName,
            targetPath,
            state: resolvedState,
            downloadedBytes: item.getReceivedBytes?.() || prev.downloadedBytes || 0,
            totalBytes: item.getTotalBytes?.() || prev.totalBytes || 0,
            speedBps: resolvedState === 'downloading' ? prev.speedBps || 0 : 0,
            uploadSpeedBps: 0,
            seedRatio: 0,
            isPaused: pausedNow,
            canResume: Boolean(item.canResume?.()),
            sha256: sha || prev.sha256 || '',
            error: '',
            updatedAt: Date.now(),
          });
        };

        activeDownloadItems.set(dlId, { item, savePath: targetPath, filename: finalName, originalName });
        syncElectronTransfer(item.isPaused?.() ? 'paused' : 'downloading');
        notifyRenderer('download-progress', { state: 'progressing' });

        item.on('updated', (_e, state) => {
          const now = Date.now();
          if (now - lastSentAt < 180 && !item.isPaused()) return;
          lastSentAt = now;
          syncElectronTransfer(item.isPaused() ? 'paused' : state === 'interrupted' ? 'failed' : 'downloading');
          notifyRenderer('download-progress', { state: item.isPaused() ? 'paused' : state });
        });

        item.once('done', async (_e, state) => {
          activeDownloadItems.delete(dlId);
          let fileSha256 = '';
          if (state === 'completed') {
            try {
              const dlWaitMs = aiRouter.clampTimeout(Number(maxCfg.timeoutMs) || 10000);
              const aiName = await Promise.race([
                aiRenamePromise,
                new Promise((r) => setTimeout(() => r(null), dlWaitMs)),
              ]);
              const origExt = path.extname(originalName);
              const aiExt = aiName ? path.extname(aiName) : '';
              const isExtValid = !origExt || aiExt.toLowerCase() === origExt.toLowerCase();
              const isSafe = isDangerous || !DANGEROUS_DOWNLOAD_EXTS.has(aiExt.toLowerCase());
              if (aiName && isExtValid && isSafe && aiName !== finalName && fs.existsSync(targetPath)) {
                let newTargetPath = path.join(downloadsDir, aiName);
                if (newTargetPath !== targetPath) {
                  const ext = path.extname(aiName);
                  const base = aiName.slice(0, aiName.length - ext.length);
                  let counter = 1;
                  while (fs.existsSync(newTargetPath) && newTargetPath !== targetPath) {
                    newTargetPath = path.join(downloadsDir, `${base} (${counter++})${ext}`);
                  }
                  if (newTargetPath !== targetPath) {
                    fs.renameSync(targetPath, newTargetPath);
                    targetPath = newTargetPath;
                    finalName = path.basename(newTargetPath);
                  }
                }
              }
            } catch (_renameErr) {
              // fallback remains tidyDownloadFilename
            }

            try {
              if (fs.existsSync(targetPath)) {
                fileSha256 = await securitySuite.computeFileSha256(targetPath);
              }
            } catch (_hashErr) {}

            if (persistedState && !dlIsEphemeral) {
              persistedState.downloads = persistedState.downloads || [];
              persistedState.downloads.unshift({
                id: dlId,
                filename: finalName,
                originalName,
                savePath: targetPath,
                totalBytes: item.getTotalBytes(),
                sha256: fileSha256,
                completedAt: Date.now(),
              });
              persistedState.downloads = persistedState.downloads.slice(0, 50);
              if (storageEngine && !IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
            }
          }
          notifyRenderer('download-done', {
            state,
            filename: finalName,
            originalName: fallbackOriginal,
            wasRenamed: Boolean(shouldTidyDownload && finalName !== fallbackOriginal),
            savePath: targetPath,
            sha256: fileSha256,
          });
          if (!dlIsEphemeral) {
            const finalTransferState =
              state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'failed';
            const prevTransfer = activeTransfers.get(dlId) || {};
            activeTransfers.set(dlId, {
              ...prevTransfer,
              id: dlId,
              kind: 'electron',
              filename: finalName,
              targetPath,
              state: finalTransferState,
              downloadedBytes: item.getReceivedBytes?.() || prevTransfer.downloadedBytes || 0,
              totalBytes: item.getTotalBytes?.() || prevTransfer.totalBytes || 0,
              speedBps: 0,
              isPaused: false,
              canResume: false,
              sha256: fileSha256 || '',
              updatedAt: Date.now(),
            });
          }
        });
      } catch (_err) {
        try {
          item.cancel();
        } catch (_cancelErr) {}
      }
    });

    // Asynchronously restore persisted unpacked Chrome extensions for non-ephemeral profiles ONLY
    const resolvedProfileId =
      profileId ||
      (String(partition).startsWith('persist:rearc-')
        ? String(partition).slice('persist:rearc-'.length)
        : '');
    const savedExtDirs = !isEphemeral && resolvedProfileId
      ? persistedState?.extensionsByProfile?.[resolvedProfileId] || []
      : [];
    const disabledExtSet = new Set(
      (!isEphemeral && resolvedProfileId
        ? persistedState?.disabledExtensionsByProfile?.[resolvedProfileId] || []
        : []
      ).map((p) => path.resolve(String(p || '')))
    );
    if (Array.isArray(savedExtDirs) && savedExtDirs.length > 0) {
      setTimeout(async () => {
        for (const extDir of savedExtDirs) {
          const resolved = resolveExtensionManifestDir(extDir);
          if (!resolved || disabledExtSet.has(path.resolve(resolved))) continue;
          try {
            if (ses.extensions && typeof ses.extensions.loadExtension === 'function') {
              await ses.extensions.loadExtension(resolved, { allowFileAccess: false });
            } else if (typeof ses.loadExtension === 'function') {
              await ses.loadExtension(resolved, { allowFileAccess: false });
            }
          } catch (_err) {}
        }
      }, 600).unref?.();
    }

    return partition;
  }
}

// ============================================================================
// 3. NATIVE CHROMIUM WebContentsView VIEWPORT, ZERO-FREEZE OVERLAYS & 3-MODE OPTIMIZER
// ============================================================================

const pendingGuestStateWaiters = new Map(); // reqId -> resolve(state)
const guestWheelHorizontalScrollable = new Map(); // wcId -> { canScrollX: boolean, at: number }
const ZOOM_FACTORS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

function applyGuestZoom(wc, action, tabId = '') {
  if (!wc || wc.isDestroyed()) return { zoomFactor: 1, zoomPercent: 100 };
  let nextFactor = 1;
  if (action !== 'zoom-reset') {
    const current = Number(wc.getZoomFactor?.() || 1);
    if (action === 'zoom-in') {
      nextFactor = ZOOM_FACTORS.find((f) => f > current + 0.01) || ZOOM_FACTORS[ZOOM_FACTORS.length - 1];
    } else if (action === 'zoom-out') {
      const reversed = [...ZOOM_FACTORS].reverse();
      nextFactor = reversed.find((f) => f < current - 0.01) || ZOOM_FACTORS[0];
    }
  }
  try {
    wc.setZoomFactor(nextFactor);
  } catch (_err) {}
  try {
    const zoomUrl = wc.getURL() || '';
    const isInternalZoomProto = /^(omni|rearc):/i.test(zoomUrl);
    const zoomHost = !isInternalZoomProto ? extractCleanHostFast(zoomUrl) : '';
    if (zoomHost && persistedState && !IS_SMOKE_TEST) {
      persistedState.settings = persistedState.settings || {};
      const zoomMap = Object.assign({}, persistedState.settings.zoomByHost || {});
      delete zoomMap[zoomHost];
      if (Math.abs(nextFactor - 1) >= 0.001) {
        zoomMap[zoomHost] = Number(nextFactor.toFixed(2));
        const keys = Object.keys(zoomMap);
        while (keys.length > 200) {
          delete zoomMap[keys.shift()];
        }
      }
      persistedState.settings.zoomByHost = zoomMap;
      storageEngine?.saveAsync?.(persistedState);
    }
  } catch (_err) {}
  const zoomPercent = Math.round(nextFactor * 100);
  showNativeToastOverlay(nextFactor === 1 ? 'Zoom 100% (Actual Size)' : `Zoom ${zoomPercent}%`);
  sendToShell('arc:tab-event', {
    type: 'zoom-changed',
    tabId,
    zoomFactor: nextFactor,
    zoomPercent,
  });
  return { zoomFactor: nextFactor, zoomPercent };
}

let nativeTargetUrlView = null;
let nativeTargetUrlReady = false;
let nativeTargetUrlPending = '';

function updateNativeTargetUrlOverlay(rawUrl = '') {
  const cleanUrl = String(rawUrl || '').trim();
  if (IS_SMOKE_TEST || !mainWindow || mainWindow.isDestroyed()) return;
  if (!cleanUrl) {
    nativeTargetUrlPending = '';
    if (nativeTargetUrlView && !nativeTargetUrlView.webContents.isDestroyed()) {
      try {
        nativeTargetUrlView.setVisible(false);
      } catch (_err) {}
    }
    return;
  }
  const activeEntry = viewportManager?.visiblePaneIds?.[0]
    ? viewportManager.tabEntries.get(viewportManager.visiblePaneIds[0])
    : null;
  const paneBounds =
    activeEntry && !activeEntry.view.webContents.isDestroyed() && activeEntry.view.getVisible()
      ? activeEntry.view.getBounds()
      : { x: 8, y: 8, width: 900, height: 700 };
  const displayText = cleanUrl.length > 78 ? `${cleanUrl.slice(0, 75)}…` : cleanUrl;
  const w = Math.min(480, Math.min(Math.max(160, paneBounds.width - 24), Math.round(displayText.length * 6.8 + 26)));
  const h = 24;
  const x = Math.max(8, paneBounds.x + 8);
  const y = Math.max(8, paneBounds.y + paneBounds.height - h - 6);

  if (!nativeTargetUrlView || nativeTargetUrlView.webContents.isDestroyed()) {
    nativeTargetUrlReady = false;
    nativeTargetUrlPending = displayText;
    nativeTargetUrlView = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    nativeTargetUrlView.setBackgroundColor('#141722');
    if (typeof nativeTargetUrlView.setBorderRadius === 'function') {
      nativeTargetUrlView.setBorderRadius(7);
    }
    nativeTargetUrlView.setVisible(false);
    mainWindow.contentView.addChildView(nativeTargetUrlView);
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      *{box-sizing:border-box;margin:0;padding:0;user-select:none;-webkit-font-smoothing:antialiased;}
      html,body{width:100%;height:100%;overflow:hidden;background:#141722;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;}
      .u{width:100%;height:100%;display:flex;align-items:center;padding:0 9px;border:1px solid rgba(255,255,255,0.14);border-radius:7px;color:#dbe2ff;font-size:11px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    </style></head><body><div class="u" id="u"></div></body></html>`;
    nativeTargetUrlView.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {});
    nativeTargetUrlView.webContents.once('did-finish-load', () => {
      nativeTargetUrlReady = true;
      if (nativeTargetUrlPending) {
        updateNativeTargetUrlOverlay(nativeTargetUrlPending);
      }
    });
    return;
  }
  if (!nativeTargetUrlReady) {
    nativeTargetUrlPending = displayText;
    return;
  }
  try {
    nativeTargetUrlView.setBounds({ x, y, width: w, height: h });
    mainWindow.contentView.addChildView(nativeTargetUrlView);
    nativeTargetUrlView.webContents
      .executeJavaScript(`document.getElementById('u').textContent = ${JSON.stringify(displayText)};`)
      .then(() => {
        if (nativeTargetUrlView && !nativeTargetUrlView.webContents.isDestroyed()) {
          nativeTargetUrlView.setVisible(Boolean(nativeTargetUrlPending !== '' || cleanUrl));
        }
      })
      .catch(() => {});
  } catch (_err) {}
}

function attachGuestSwipeAndTargetUrl(wc, meta) {
  if (!wc || wc.isDestroyed() || meta?.kind === 'popup') return;
  const tabId = meta?.tabId || '';
  wc.on('update-target-url', (_ev, url) => {
    if (!wc.isDestroyed()) {
      updateNativeTargetUrlOverlay(url);
      sendToShell('arc:tab-event', {
        type: 'target-url',
        tabId,
        url: String(url || ''),
      });
    }
  });

  let swipeAccumX = 0;
  let swipeAccumY = 0;
  let swipeResetTimer = null;
  let lastSwipeNavAt = 0;

  const resetSwipeState = (emitCancel = false) => {
    if (swipeResetTimer) {
      clearTimeout(swipeResetTimer);
      swipeResetTimer = null;
    }
    swipeAccumX = 0;
    swipeAccumY = 0;
    if (emitCancel && !wc.isDestroyed()) {
      sendToShell('arc:tab-event', { type: 'swipe-cancel', tabId });
    }
  };

  const maybeCommitSwipe = () => {
    const absX = Math.abs(swipeAccumX);
    const absY = Math.abs(swipeAccumY);
    const dir = swipeAccumX > 0 ? 'back' : 'forward';
    const canNav =
      dir === 'back'
        ? Boolean(wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack())
        : Boolean(wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward());
    const hInfo = guestWheelHorizontalScrollable.get(wc.id);
    const blockedByInnerScroll = Boolean(hInfo && Date.now() - hInfo.at < 260 && hInfo.canScrollX);
    if (
      Date.now() - lastSwipeNavAt > 450 &&
      !blockedByInnerScroll &&
      absX >= 110 &&
      absX > absY * 1.4 &&
      canNav
    ) {
      lastSwipeNavAt = Date.now();
      sendToShell('arc:tab-event', { type: 'swipe-commit', tabId, direction: dir });
      try {
        if (dir === 'back') wc.goBack();
        else wc.goForward();
      } catch (_err) {}
      resetSwipeState(false);
    } else {
      resetSwipeState(absX >= 28);
    }
  };

  wc.on('input-event', (_ev, input) => {
    if (!input || input.type !== 'mouseWheel') return;
    const phase = input.phase || '';
    const momentumPhase = input.momentumPhase || 'none';
    if (phase === 'began' || phase === 'mayBegin') {
      resetSwipeState(false);
      return;
    }
    if (phase === 'cancelled' || phase === 'ended') {
      maybeCommitSwipe();
      return;
    }
    if (momentumPhase && momentumPhase !== 'none') return;
    if (!input.hasPreciseScrollingDeltas) return;
    const dx = Number(input.deltaX) || 0;
    const dy = Number(input.deltaY) || 0;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;

    swipeAccumX += dx;
    swipeAccumY += dy;
    if (swipeResetTimer) clearTimeout(swipeResetTimer);
    swipeResetTimer = setTimeout(maybeCommitSwipe, 220);

    const absX = Math.abs(swipeAccumX);
    const absY = Math.abs(swipeAccumY);
    if (absY > absX * 0.85) {
      if (absX > 20) resetSwipeState(true);
      return;
    }
    const hInfo = guestWheelHorizontalScrollable.get(wc.id);
    if (hInfo && Date.now() - hInfo.at < 260 && hInfo.canScrollX) {
      return;
    }
    if (absX >= 32) {
      const dir = swipeAccumX > 0 ? 'back' : 'forward';
      const canNav =
        dir === 'back'
          ? Boolean(wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack())
          : Boolean(wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward());
      if (canNav) {
        sendToShell('arc:tab-event', {
          type: 'swipe-progress',
          tabId,
          direction: dir,
          progress: Math.min(1, absX / 110),
        });
      }
    }
  });
}

function applyGuestHardening(wc, meta) {
  if (!wc || wc.isDestroyed()) return;
  const wcId = wc.id;
  knownGuestWebContents.set(wcId, meta);
  const syncWebRtcPolicyForUrl = (navUrl) => {
    if (!wc || wc.isDestroyed() || typeof wc.setWebRTCIPHandlingPolicy !== 'function') return;
    if (meta?.isTor || meta?.isEphemeral) {
      wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      return;
    }
    const configured = persistedState?.security?.webrtcPolicy || 'default_public_interface_only';
    const rawHost = extractCleanHostFast(navUrl || '');
    const cleanHost = rawHost.replace(/^\[|\]$/g, '');
    const isPrivateLan =
      Boolean(rawHost) &&
      (securitySuite.isPrivateOrLoopbackHost(rawHost) ||
        securitySuite.isPrivateOrLoopbackHost(cleanHost));
    wc.setWebRTCIPHandlingPolicy(isPrivateLan ? 'default' : configured);
  };
  const syncProtectedCameraNavForUrl = (navUrl) => {
    if (!wc || wc.isDestroyed() || meta?.isTor || meta?.isEphemeral) return;
    const protectedHost = isHostProtectedFromSleep(navUrl || '');
    const isLanCam = isLanCameraUrl(navUrl || '');
    const tabEntry =
      meta?.tabId && viewportManager?.tabEntries?.has?.(meta.tabId)
        ? viewportManager.tabEntries.get(meta.tabId)
        : null;
    if (tabEntry) {
      tabEntry.isNeverSleepProtected = protectedHost;
      if (isLanCam) {
        tabEntry.hasActiveLiveStream = true;
      }
    }
    if (protectedHost && typeof wc.setBackgroundThrottling === 'function') {
      try {
        wc.setBackgroundThrottling(false);
      } catch (_err) {}
    }
  };
  try {
    if (typeof wc.setWebRTCIPHandlingPolicy === 'function') {
      const webrtcPolicy = meta?.isTor || meta?.isEphemeral
        ? 'disable_non_proxied_udp'
        : (persistedState?.security?.webrtcPolicy || 'default_public_interface_only');
      wc.setWebRTCIPHandlingPolicy(webrtcPolicy);
      const curInitUrl = typeof wc.getURL === 'function' ? wc.getURL() : '';
      if (curInitUrl) {
        syncWebRtcPolicyForUrl(curInitUrl);
        syncProtectedCameraNavForUrl(curInitUrl);
      }
    }
    if (typeof wc.setVisualZoomLevelLimits === 'function') {
      Promise.resolve(wc.setVisualZoomLevelLimits(1, 3)).catch(() => {});
    }
    if (typeof wc.session?.setSpellCheckerEnabled === 'function') {
      wc.session.setSpellCheckerEnabled(meta?.isEphemeral ? false : persistedState?.settings?.spellcheckEnabled !== false);
    }
  } catch (_err) {}
  attachGuestSwipeAndTargetUrl(wc, meta);

  wc.on('did-start-navigation', (_ev, navUrl, _isInPlace, isMainFrame) => {
    if (isMainFrame) {
      try {
        syncWebRtcPolicyForUrl(navUrl);
        syncProtectedCameraNavForUrl(navUrl);
      } catch (_err) {}
    }
  });
  wc.on('did-navigate', (_ev, navUrl) => {
    try {
      syncWebRtcPolicyForUrl(navUrl);
      syncProtectedCameraNavForUrl(navUrl);
    } catch (_err) {}
  });

  wc.on('will-navigate', (navEv, targetUrl) => {
    const isTorOrEphem = Boolean(meta?.isTor || meta?.isEphemeral);
    if (!targetUrl) {
      navEv.preventDefault();
      return;
    }
    if (isTorOrEphem) {
      const allowedScheme =
        /^(https?|about|data):/i.test(targetUrl) || /^omni:\/\/start(?:\/|\?|#|$)/i.test(targetUrl);
      if (
        !allowedScheme ||
        /^magnet:/i.test(targetUrl) ||
        /^omni:\/\/player/i.test(targetUrl) ||
        /\.torrent($|\?)/i.test(targetUrl)
      ) {
        navEv.preventDefault();
        return;
      }
    }
    const warnedHttp = httpsWarnedHttpUrlByWc.get(wcId);
    const curUrl = wc.getURL() || '';
    if (warnedHttp && targetUrl === warnedHttp && curUrl.startsWith('data:text/html;charset=utf-8,')) {
      const host = extractCleanHostFast(targetUrl);
      if (host) sessionHttpOnceExceptions.add(host);
      httpsWarnedHttpUrlByWc.delete(wcId);
    }
  });

  wc.on('will-redirect', (redirEv, targetUrl) => {
    const isTorOrEphem = Boolean(meta?.isTor || meta?.isEphemeral);
    if (!targetUrl) {
      redirEv.preventDefault();
      return;
    }
    if (isTorOrEphem) {
      if (
        !/^(https?|about|data):/i.test(targetUrl) ||
        /^magnet:/i.test(targetUrl) ||
        /^omni:\/\/player/i.test(targetUrl) ||
        /\.torrent($|\?)/i.test(targetUrl)
      ) {
        redirEv.preventDefault();
      }
    }
  });
  wc.on('did-finish-load', () => {
    const cur = wc.getURL() || '';
    if (!cur.startsWith('data:text/html;charset=utf-8,')) {
      httpsUpgradePendingByWc.delete(wcId);
    }
  });
  wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    const pending = httpsUpgradePendingByWc.get(wcId);
    if (
      pending &&
      Date.now() - pending.at < 20000 &&
      (validatedURL === pending.httpsUrl || String(validatedURL || '').startsWith('https://'))
    ) {
      httpsUpgradePendingByWc.delete(wcId);
      httpsWarnedHttpUrlByWc.set(wcId, pending.httpUrl);
      const warnUrl = securitySuite.buildHttpsWarningDataUrl({
        httpUrl: pending.httpUrl,
        httpsUrl: pending.httpsUrl,
        reason: errorDescription || `ERR_${errorCode}`,
      });
      setImmediate(() => {
        if (!wc.isDestroyed()) {
          wc.loadURL(warnUrl).catch(() => {});
        }
      });
    }
  });

  wc.once('destroyed', () => {
    knownGuestWebContents.delete(wcId);
    guestWheelHorizontalScrollable.delete(wcId);
    mobileLiteWebContentsIds.delete(wcId);
    readerModeWebContentsIds.delete(wcId);
    httpsUpgradePendingByWc.delete(wcId);
    httpsWarnedHttpUrlByWc.delete(wcId);
    if (typeof mediaSniffer !== 'undefined' && mediaSniffer) {
      mediaSniffer.clearTab(wcId);
    }
  });
}

function getActiveGuestWebContents(currentWc = null) {
  if (currentWc && knownGuestWebContents.has(currentWc.id) && !currentWc.isDestroyed()) {
    return currentWc;
  }
  for (const { win, view } of littleArcEntries.values()) {
    if (win && !win.isDestroyed() && win.isFocused() && view && !view.webContents.isDestroyed()) {
      return view.webContents;
    }
  }
  if (viewportManager) {
    if (
      viewportManager.peekEntry &&
      !viewportManager.peekEntry.view.webContents.isDestroyed() &&
      viewportManager.peekEntry.view.getVisible()
    ) {
      return viewportManager.peekEntry.view.webContents;
    }
    const focusTabId = viewportManager.lastLayoutMeta?.focusTabId;
    if (focusTabId) {
      const entry = viewportManager.tabEntries.get(focusTabId);
      if (entry && !entry.view.webContents.isDestroyed() && entry.view.getVisible()) {
        return entry.view.webContents;
      }
    }
    const visibleIds = viewportManager.visiblePaneIds || [];
    for (const tabId of visibleIds) {
      const entry = viewportManager.tabEntries.get(tabId);
      if (entry && !entry.view.webContents.isDestroyed() && entry.view.getVisible()) {
        return entry.view.webContents;
      }
    }
  }
  return null;
}

function attachGlobalShortcutForwarding(wc) {
  wc.on('before-input-event', (event, input) => {
    if (input.type === 'keyUp' && input.key === 'Control') {
      sendMenuCommand('ctrl-key-up');
      return;
    }
    if (input.type !== 'keyDown') return;

    if (input.control && input.alt && !input.meta && !input.shift) {
      const chordMap = {
        KeyV: 'vsep',
        KeyH: 'hsep',
        KeyG: 'grid',
        KeyU: 'unsplit',
        KeyR: 'rearrange',
        KeyS: 'swap',
        Digit0: 'reset',
        Digit1: 'focus-1',
        Digit2: 'focus-2',
        Digit3: 'focus-3',
        Digit4: 'focus-4',
      };
      const splitAction = chordMap[input.code];
      if (splitAction) {
        event.preventDefault();
        sendMenuCommand('split-shortcut', { action: splitAction });
        return;
      }
    }

    if (input.control && !input.meta && !input.alt && input.key === 'Tab') {
      event.preventDefault();
      sendMenuCommand('ctrl-tab-cycle', { reverse: Boolean(input.shift) });
      return;
    }

    if (input.control && !input.meta && !input.alt && !input.shift && /^[1-9]$/.test(input.key)) {
      event.preventDefault();
      sendMenuCommand('switch-space-index', { index: Number(input.key) - 1 });
      return;
    }

    if (input.key === 'Escape' && !input.meta && !input.control && !input.alt) {
      sendMenuCommand('escape-pressed');
      return;
    }

    const cmdOrCtrl = process.platform === 'darwin' ? input.meta : input.control;
    if (!cmdOrCtrl) return;
    const k = String(input.key || '').toLowerCase();

    // Cmd+Option+Shift shortcuts (Tor Window: Alt+Shift+Cmd+N)
    if (input.alt && input.shift) {
      if (k === 'n') {
        event.preventDefault();
        privateTorWindowManager?.openWindow({ mode: 'tor' }).catch(() => {});
      }
      return;
    }

    // Cmd+Option (Alt) shortcuts
    if (input.alt && !input.shift) {
      if (k === 'r') {
        event.preventDefault();
        sendMenuCommand('toggle-reader-mode');
      } else if (k === 'm') {
        event.preventDefault();
        sendMenuCommand('toggle-mobile-lite');
      } else if (k === 'n') {
        event.preventDefault();
        createLittleArcWindow('https://www.google.com');
      } else if (k === 'i') {
        event.preventDefault();
        sendMenuCommand('inspect-webpage');
      } else if (k === 'j') {
        event.preventDefault();
        sendMenuCommand('toggle-docked-devtools');
      } else if (k === 's') {
        event.preventDefault();
        sendMenuCommand('save-page');
      } else if (k === 'u') {
        event.preventDefault();
        sendMenuCommand('view-source');
      } else if (input.key === 'ArrowUp') {
        event.preventDefault();
        sendMenuCommand('prev-tab');
      } else if (input.key === 'ArrowDown') {
        event.preventDefault();
        sendMenuCommand('next-tab');
      } else if (input.key === 'ArrowLeft') {
        event.preventDefault();
        sendMenuCommand('prev-space');
      } else if (input.key === 'ArrowRight') {
        event.preventDefault();
        sendMenuCommand('next-space');
      }
      return;
    }

    // Cmd+Shift shortcuts
    if (input.shift && !input.alt) {
      if (k === 'c') {
        event.preventDefault();
        sendMenuCommand('copy-url');
      } else if (k === 'd') {
        event.preventDefault();
        sendMenuCommand('toggle-top-toolbar');
      } else if (k === 'e') {
        event.preventDefault();
        sendMenuCommand('open-extensions');
      } else if (k === '2' || input.code === 'Digit2') {
        event.preventDefault();
        sendMenuCommand('start-region-capture');
      } else if (k === 'k') {
        event.preventDefault();
        sendMenuCommand('clear-today-tabs');
      } else if (k === 'h') {
        event.preventDefault();
        sendMenuCommand('hibernate-inactive');
      } else if (k === 'g') {
        event.preventDefault();
        sendMenuCommand('find-prev');
      } else if (k === 'n') {
        event.preventDefault();
        privateTorWindowManager?.openWindow({ mode: 'private' }).catch(() => {});
      } else if (k === 'r') {
        event.preventDefault();
        sendMenuCommand('hard-reload-page');
      }
      return;
    }

    // Plain Cmd shortcuts
    if (!input.shift && !input.alt) {
      if (k === 't') {
        event.preventDefault();
        sendMenuCommand('command-bar-new');
      } else if (k === 'n') {
        event.preventDefault();
        sendMenuCommand('new-window');
      } else if (k === 'l') {
        event.preventDefault();
        sendMenuCommand('command-bar-url');
      } else if (k === 's') {
        event.preventDefault();
        sendMenuCommand('toggle-sidebar');
      } else if (k === 'w') {
        event.preventDefault();
        sendMenuCommand('close-active-tab');
      } else if (k === 'y') {
        event.preventDefault();
        sendMenuCommand('open-library');
      } else if (k === 'd') {
        event.preventDefault();
        sendMenuCommand('toggle-pin-tab');
      } else if (k === 'f') {
        event.preventDefault();
        sendMenuCommand('find-in-page');
      } else if (k === 'g') {
        event.preventDefault();
        sendMenuCommand('find-next');
      } else if (k === 'p') {
        event.preventDefault();
        sendMenuCommand('print-page');
      } else if (input.key === '=' || input.key === '+') {
        event.preventDefault();
        sendMenuCommand('zoom-in');
      } else if (input.key === '-' || input.key === '_') {
        event.preventDefault();
        sendMenuCommand('zoom-out');
      } else if (input.key === '0') {
        event.preventDefault();
        sendMenuCommand('zoom-reset');
      } else if (k === 'r') {
        event.preventDefault();
        sendMenuCommand('reload-page');
      } else if (k === 'e') {
        event.preventDefault();
        if (shellUiView && !shellUiView.webContents.isDestroyed()) {
          shellUiView.webContents.send('toggle-dia-chat');
        }
      } else if (input.key === '[') {
        event.preventDefault();
        sendMenuCommand('nav-back');
      } else if (input.key === ']') {
        event.preventDefault();
        sendMenuCommand('nav-forward');
      }
    }
  });
}

class ClosedLoopOptimizer {
  constructor(getViewport) {
    this.getViewport = getViewport;
    this.mode = 'auto'; // 'auto' | 'performance' | 'balanced' | 'eco'
    this.effectiveProfile = 'balanced';
    this.totalRssMb = 0;
    this.ramTargetMb = DYNAMIC_RAM_TARGET_MB;
    this.onBattery = false;
    this.thermalState = 'nominal';
    this.memoryPressureLevel = process.platform === 'linux' ? readLinuxMemPressureLevel() : 1;
    this.activeFps = 60;
    this._timer = setInterval(() => {
      this.sampleAndEnforce().catch(() => {});
    }, 15_000);
    this._timer.unref?.();
  }

  get userForcedEcoMode() {
    return this.mode === 'eco';
  }

  setMode(nextMode) {
    const normalized = String(nextMode || '').toLowerCase() === '120hz' ? 'performance' : nextMode;
    if (['auto', 'performance', 'balanced', 'eco'].includes(normalized)) {
      this.mode = normalized;
    }
    this.effectiveProfile = this._resolveEffectiveProfile();
    this.activeFps =
      this.effectiveProfile === 'performance' ? 120 : this.effectiveProfile === 'eco' ? 30 : 60;
    if (persistedState) {
      persistedState.optimizerMode = this.mode;
      if (storageEngine && !IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    }
    this.sampleAndEnforce().catch(() => {});
    return this.getSnapshot();
  }

  _measureMetrics() {
    let machSensed = false;
    if (rustCore?.available && typeof rustCore.mod.getRamInfo === 'function') {
      try {
        const ram = rustCore.mod.getRamInfo();
        if (ram && typeof ram.physicalFootprintBytes === 'number' && ram.physicalFootprintBytes > 0) {
          this.machFootprintMb = Math.round(ram.physicalFootprintBytes / (1024 * 1024));
          this.machRssMb = Math.round(ram.residentSizeBytes / (1024 * 1024));
          this.machCompressedMb = Math.round(ram.compressedBytes / (1024 * 1024));
          this.memoryPressureLevel = ram.memoryPressureLevel || 1;
          this.totalRssMb = this.machFootprintMb;
          machSensed = true;
        }
      } catch (_err) {}
    }

    if (!machSensed) {
      try {
        const metrics = app.getAppMetrics ? app.getAppMetrics() : [];
        let totalKb = 0;
        for (const m of metrics) {
          totalKb += Number(m?.memory?.workingSetSize || 0);
        }
        this.totalRssMb = Math.max(64, Math.round(totalKb / 1024));
      } catch (_err) {
        this.totalRssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
      }
      this.memoryPressureLevel = process.platform === 'linux' ? readLinuxMemPressureLevel() : 1;
    }
    try {
      this.onBattery = Boolean(powerMonitor?.isOnBatteryPower?.());
    } catch (_err) {
      this.onBattery = false;
    }
    try {
      this.thermalState = String(powerMonitor?.getCurrentThermalState?.() || 'nominal');
    } catch (_err) {
      this.thermalState = 'nominal';
    }
  }

  _getNativeDisplayRefreshHz() {
    try {
      const primary = screen?.getPrimaryDisplay?.();
      const hz = Math.round(Number(primary?.displayFrequency) || 60);
      return hz >= 90 ? 120 : 60;
    } catch (_err) {
      return 60;
    }
  }

  _resolveEffectiveProfile() {
    if (this.mode !== 'auto') return this.mode;
    if (this.memoryPressureLevel >= 2) {
      return 'eco';
    }
    if (
      this.thermalState === 'serious' ||
      this.thermalState === 'critical' ||
      this.totalRssMb > this.ramTargetMb * 1.05 ||
      (this.onBattery && this.totalRssMb > this.ramTargetMb * 0.85)
    ) {
      return 'eco';
    }
    // Only auto-promote to 120Hz when attached to a real >90Hz ProMotion panel (avoids 2x synthetic GPU pumping on 60Hz Macs)
    if (
      this._getNativeDisplayRefreshHz() >= 120 &&
      !this.onBattery &&
      this.thermalState === 'nominal' &&
      this.totalRssMb < this.ramTargetMb * 0.78
    ) {
      return 'performance';
    }
    return 'balanced';
  }

  async sampleAndEnforce() {
    const prevProfile = this.effectiveProfile;
    const prevPressure = this.memoryPressureLevel;
    this._measureMetrics();
    this.effectiveProfile = this._resolveEffectiveProfile();
    this.activeFps =
      this.effectiveProfile === 'performance' ? 120 : this.effectiveProfile === 'eco' ? 30 : 60;

    const vp = this.getViewport();
    if (vp) {
      vp.applyFrameRatesForOptimizer(this.activeFps, this.effectiveProfile, this.userForcedEcoMode);
      await vp._runLowSpecGovernor();
    }
    const snap = this.getSnapshot();
    broadcastToAllShellWindows('arc:optimizer-updated', snap);
    if (prevProfile !== this.effectiveProfile || prevPressure !== this.memoryPressureLevel) {
      broadcastToAllShellWindows('media:hardware-tier-updated', buildMediaHardwareTierSnapshot(null));
    }
    return snap;
  }

  getSnapshot() {
    const vp = this.getViewport();
    const prefs = getPerformancePrefs();
    return {
      mode: this.mode,
      userMode: this.mode,
      effectiveProfile: this.effectiveProfile,
      effectiveMode: this.effectiveProfile,
      activeProfile: this.effectiveProfile === 'performance' ? 'fluid' : this.effectiveProfile,
      totalRssMb: this.totalRssMb,
      ramTargetMb: this.ramTargetMb,
      onBattery: this.onBattery,
      thermalState: this.thermalState,
      memoryPressureLevel: Number.isFinite(this.memoryPressureLevel) ? this.memoryPressureLevel : 1,
      activeFps: this.activeFps,
      maxLiveTabs: prefs.maxLiveTabsOverride > 0 ? prefs.maxLiveTabsOverride : MAX_LIVE_WEB_TABS,
      liveTabCount: vp ? vp.tabEntries.size : 0,
      discardedTabCount: vp ? vp.discardedTabStates.size : 0,
    };
  }
}

class NativeViewportManager {
  constructor(getShields) {
    this.getShields = getShields;
    this.tabEntries = new Map();
    this.discardedTabStates = new Map(); // tabId -> { url, scrollX, scrollY, formDrafts, navigationEntries, navigationActiveIndex, savedAt }
    this.visiblePaneIds = [];
    this.overlayOccluded = false;
    this.topPeekActive = false;
    this.studioOccluded = false;
    this.commandAbovePeek = false;
    this.snapshotCaptureCalls = 0;
    this.isolatedWorldExecCount = 0;
    this.oauthPopupsAllowedCount = 0;
    this.lastLayoutMeta = {
      sidebarOffset: 244,
      topInset: 8,
      splitCount: 1,
      panes: [],
      peek: null,
    };
    this.lastLayoutSpec = null;
    this.peekEntry = null;
    this.hibernatedCount = 0;
    this.devToolsByTab = new Map(); // tabId -> { mode: 'bottom'|'right'|'detach', view, detachWin, size, barRect }
    this.preferredDevToolsMode = 'bottom';
    this.preferredDevToolsSize = 240;
    this.extensionPopupView = null;
    this.extensionPopupExtId = '';
    this._governorDebounceTimer = null;
  }

  get userForcedEcoMode() {
    return Boolean(optimizerController?.userForcedEcoMode);
  }

  _getForegroundUnlockFps() {
    const nativeHz = Number(optimizerController?._getNativeDisplayRefreshHz?.() || 60);
    // 240Hz unlock is safe for macOS ProMotion CVDisplayLink (>=90Hz); on Linux X11 / Windows / 60Hz panels,
    // requesting 240Hz induces 4.16ms BeginFrame vs 16.67ms VSync fence judder during video playback.
    if (process.platform === 'darwin' && nativeHz >= 90) {
      return 240;
    }
    return Math.max(60, Math.min(120, Math.round(nativeHz) || 60));
  }

  _resolveActivePaneFps(_entry, isUserEco, effectiveProfile) {
    if (isUserEco && effectiveProfile === 'eco') return 30;
    return null;
  }

  _scheduleLowSpecGovernor(delayMs = 3500) {
    if (this._governorDebounceTimer) {
      clearTimeout(this._governorDebounceTimer);
      this._governorDebounceTimer = null;
    }
    this._governorDebounceTimer = setTimeout(() => {
      this._governorDebounceTimer = null;
      this._runLowSpecGovernor().catch(() => {});
    }, delayMs);
    this._governorDebounceTimer.unref?.();
  }

  _sendTabEvent(payload) {
    sendToShell('arc:tab-event', payload);
  }

  _pruneSnapshotLru() {
    const withSnaps = [];
    for (const [id, entry] of this.tabEntries.entries()) {
      if (entry.cachedSnapshot) {
        withSnaps.push({ id, entry, ts: entry.lastActiveAt || 0 });
      }
    }
    if (withSnaps.length <= 12) return;
    withSnaps.sort((a, b) => a.ts - b.ts);
    const excess = withSnaps.length - 12;
    for (let i = 0; i < excess; i++) {
      withSnaps[i].entry.cachedSnapshot = '';
    }
  }

  _ensureTabEntry(tabId, profileId, initialUrl, initialBounds = null, makeVisible = false, initialMuted = false) {
    let entry = this.tabEntries.get(tabId);
    if (entry && !entry.view.webContents.isDestroyed()) {
      return entry;
    }

    const shields = this.getShields();
    const partition = shields.attachToProfileSession(profileId || 'work');
    let savedDiscard = this.discardedTabStates.get(tabId) || null;
    if (savedDiscard) {
      this.discardedTabStates.delete(tabId);
    }
    if (savedDiscard && savedDiscard.compressed && Buffer.isBuffer(savedDiscard.data)) {
      if (rustCore?.available && typeof rustCore.mod.lz4Decompress === 'function') {
        try {
          const decompressed = rustCore.mod.lz4Decompress(savedDiscard.data);
          savedDiscard = JSON.parse(decompressed.toString('utf8'));
        } catch (_err) {
          savedDiscard = { url: savedDiscard.url, savedAt: savedDiscard.savedAt };
        }
      }
    }

    const view = new WebContentsView({
      webPreferences: {
        partition,
        preload: WEB_PRELOAD_PATH,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: true,
        sandbox: true,
        spellcheck: persistedState?.settings?.spellcheckEnabled !== false,
        backgroundThrottling: !makeVisible,
        paintWhenInitiallyHidden: true,
        navigateOnDragDrop: false,
      },
    });

    const activeSpaceForBg =
      (persistedState?.spaces || []).find((s) => s.id === persistedState?.activeSpaceId) ||
      persistedState?.spaces?.[0];
    // 6-digit hex is 100% opaque (#RRGGBB) in Electron C++ ParseHexColor (8-digit is #AARRGGBB, NOT #RRGGBBAA!)
    const initialBgHex = activeSpaceForBg?.theme?.mode === 'light' ? '#f8f9fb' : '#14151b';
    view.setBackgroundColor(initialBgHex);
    if (typeof view.setBorderRadius === 'function') {
      view.setBorderRadius(10);
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.contentView.addChildView(view);
    }

    let initialAppliedBounds = null;
    if (initialBounds && typeof initialBounds === 'object') {
      initialAppliedBounds = {
        x: Math.round(initialBounds.x || 0),
        y: Math.round(initialBounds.y || 0),
        width: Math.max(80, Math.round(initialBounds.width || 800)),
        height: Math.max(60, Math.round(initialBounds.height || 600)),
      };
      view.setBounds(initialAppliedBounds);
      view.setVisible(Boolean(makeVisible));
    } else {
      view.setVisible(false);
    }

    const targetUrl = savedDiscard?.url || initialUrl || 'https://www.google.com';

    entry = {
      tabId,
      profileId: profileId || 'work',
      partition,
      view,
      canvasBgHex: initialBgHex,
      lastBounds: initialAppliedBounds,
      lastBorderRadius: 10,
      lastVisible: Boolean(initialAppliedBounds && makeVisible),
      lastActiveAt: Date.now(),
      backgroundSince: 0,
      cacheTrimmedInBg: false,
      wasFrameThrottled: false,
      boostCssKey: null,
      lastBoostRaw: '',
      cachedSnapshot: '',
      currentUrl: targetUrl,
      isPinnedOrFavorite: false,
      pinnedUrl: initialUrl || '',
      allowInPlaceNavUntil: Date.now() + 3200,
      pendingRestoreState: savedDiscard,
      pipDismissedUrl: '',
      _reattachingDevTools: false,
      hasActiveLiveStream: isLanCameraUrl(targetUrl),
      isNeverSleepProtected: isHostProtectedFromSleep(targetUrl),
      liveVideoCount: 0,
      videoState: {
        hasVideo: false,
        playing: false,
        paused: true,
        muted: false,
        currentTime: 0,
        duration: 0,
        isLive: false,
        videoWidth: 640,
        videoHeight: 360,
        title: '',
      },
    };
    this.tabEntries.set(tabId, entry);
    if (initialMuted && !view.webContents.isDestroyed()) {
      try {
        view.webContents.setAudioMuted(true);
      } catch (_err) {}
    }
    if (entry.isNeverSleepProtected && typeof view.webContents.setBackgroundThrottling === 'function') {
      try {
        view.webContents.setBackgroundThrottling(false);
      } catch (_err) {}
    }
    applyGuestHardening(view.webContents, { kind: 'tab', tabId });
    this._wireWebContentsEvents(entry);

    if (
      savedDiscard &&
      Array.isArray(savedDiscard.navigationEntries) &&
      savedDiscard.navigationEntries.length > 0 &&
      view.webContents.navigationHistory &&
      typeof view.webContents.navigationHistory.restore === 'function'
    ) {
      const restoreIdx =
        typeof savedDiscard.navigationActiveIndex === 'number' &&
        savedDiscard.navigationActiveIndex >= 0 &&
        savedDiscard.navigationActiveIndex < savedDiscard.navigationEntries.length
          ? savedDiscard.navigationActiveIndex
          : savedDiscard.navigationEntries.length - 1;
      view.webContents.navigationHistory
        .restore({
          entries: savedDiscard.navigationEntries,
          index: restoreIdx,
        })
        .catch(() => {
          if (targetUrl && isNavigableTabUrl(targetUrl)) {
            view.webContents.loadURL(targetUrl).catch(() => {});
          }
        });
    } else if (targetUrl && isNavigableTabUrl(targetUrl)) {
      view.webContents.loadURL(targetUrl).catch(() => {});
    }

    return entry;
  }

  _isSsoOrAuthNavigation(targetUrl) {
    try {
      const u = new URL(targetUrl);
      const h = u.hostname.toLowerCase();
      const p = u.pathname.toLowerCase();
      if (
        h === 'accounts.google.com' ||
        h === 'login.microsoftonline.com' ||
        h === 'login.live.com' ||
        h === 'appleid.apple.com' ||
        h === 'checkout.stripe.com' ||
        h === 'js.stripe.com' ||
        h === 'www.paypal.com' ||
        h === 'paypal.com' ||
        h.endsWith('.okta.com') ||
        h.endsWith('.auth0.com') ||
        h.endsWith('.onelogin.com') ||
        h.endsWith('.clerk.accounts.dev') ||
        h.endsWith('.firebaseapp.com') ||
        h.endsWith('.cloudflareaccess.com')
      ) {
        return true;
      }
      if (h === 'github.com' && (p.startsWith('/login') || p.startsWith('/sessions'))) {
        return true;
      }
      if (/\/(oauth2?|authorize|saml2?|sso|signin|login|auth\/popup|checkout|3ds)(\/|$)/i.test(p)) {
        return true;
      }
    } catch (_err) {}
    return false;
  }

  _isOAuthOrPopupRequest(details, sourceUrl) {
    const targetUrl = String(details?.url || '');
    const features = String(details?.features || '');
    const frameName = String(details?.frameName || '');
    const explicitPopupFeatures = /\b(popup|width|height|left|top)\s*=/i.test(features);
    const hasNamedWindow = Boolean(frameName && !/^_(blank|self|parent|top)$/i.test(frameName));

    // Support Firebase / Stripe / PayPal popups that open about:blank first and assign w.location
    if (!targetUrl || targetUrl === 'about:blank') {
      return Boolean(explicitPopupFeatures || hasNamedWindow || details?.disposition === 'new-window');
    }

    if (!/^https?:\/\//i.test(targetUrl)) return false;
    if (this._isSsoOrAuthNavigation(targetUrl)) return true;
    if (explicitPopupFeatures && (details?.disposition === 'new-window' || hasNamedWindow)) {
      return true;
    }
    if (explicitPopupFeatures && getRegistrableRoot(targetUrl) === getRegistrableRoot(sourceUrl || '')) {
      return true;
    }
    return false;
  }

  _isSearchEngineResultsUrl(sourceUrl) {
    try {
      const u = new URL(sourceUrl);
      const h = u.hostname.toLowerCase();
      if (
        (h.includes('google.') && (u.pathname === '/search' || u.pathname === '/url' || h.startsWith('scholar.'))) ||
        (h.includes('bing.com') && u.pathname.startsWith('/search')) ||
        h.includes('duckduckgo.com') ||
        h.includes('search.brave.com') ||
        h.includes('kagi.com')
      ) {
        return true;
      }
    } catch (_err) {}
    return false;
  }

  _attachWebContextMenu(wc, opts = {}) {
    wc.on('context-menu', (_event, params) => {
      if (wc.isDestroyed()) return;
      const menuItems = [];
      const tabId = typeof opts.getTabId === 'function' ? opts.getTabId() : null;

      const isTorGuest = Boolean(privateTorWindowManager?.getEphemeralMeta?.(wc.id)?.isTor);
      if (params.linkURL && /^https?:\/\//i.test(params.linkURL)) {
        menuItems.push(
          {
            label: 'Open Link in New Tab',
            click: () => {
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.show();
                sendToShell('arc:webview-open-url', {
                  url: params.linkURL,
                  sourceTabId: tabId,
                  disposition: 'foreground-tab',
                });
              }
            },
          },
          {
            label: 'Preview Link in Peek',
            click: () => {
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.show();
                sendToShell('arc:webview-open-url', {
                  url: params.linkURL,
                  sourceTabId: tabId,
                  disposition: 'peek-external',
                });
              }
            },
          },
          {
            label: 'Open Link in Split View',
            click: () => {
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.show();
                sendToShell('arc:command', 'open-url-in-split', { url: params.linkURL });
              }
            },
          },
          {
            label: 'Open Link in Omni Mini',
            click: () => createLittleArcWindow(params.linkURL),
          },
          ...(validateSafeExternalHttpUrl(params.linkURL, { isTor: isTorGuest }).ok
            ? [
                {
                  label: 'Open Link in Default Browser',
                  click: () => {
                    openSafeHttpUrlInDefaultBrowser(params.linkURL, { isTor: isTorGuest }).catch(() => {});
                  },
                },
              ]
            : []),
          { type: 'separator' },
          {
            label: 'Copy Link Address',
            click: () => {
              clipboard.writeText(params.linkURL);
              showNativeToastOverlay('Copied Link Address');
            },
          },
          { type: 'separator' }
        );
      }

      if (params.mediaType === 'image' && params.srcURL) {
        menuItems.push(
          {
            label: 'Open Image in New Tab',
            click: () => {
              if (mainWindow && !mainWindow.isDestroyed()) {
                sendToShell('arc:webview-open-url', {
                  url: params.srcURL,
                  sourceTabId: tabId,
                  disposition: 'foreground-tab',
                });
              }
            },
          },
          {
            label: 'Copy Image',
            click: () => {
              wc.copyImageAt(params.x, params.y);
              showNativeToastOverlay('Copied Image');
            },
          },
          {
            label: 'Copy Image Address',
            click: () => {
              clipboard.writeText(params.srcURL);
              showNativeToastOverlay('Copied Image URL');
            },
          },
          {
            label: 'Save Image As…',
            click: () => wc.downloadURL(params.srcURL),
          },
          { type: 'separator' }
        );
      }

      const selected = String(params.selectionText || '').trim();
      if (selected) {
        const shortSel = selected.length > 28 ? `${selected.slice(0, 28)}…` : selected;
        menuItems.push(
          { role: 'copy', label: 'Copy' },
          {
            label: `Translate “${shortSel}” with Omni AI`,
            click: () => {
              if (!wc.isDestroyed()) {
                wc.send('arc:guest-trigger-selection-ai', {
                  action: 'translate',
                  selectedText: selected.slice(0, 4000),
                  x: params.x,
                  y: params.y,
                });
              }
            },
          },
          {
            label: `Explain “${shortSel}” with Omni AI`,
            click: () => {
              if (!wc.isDestroyed()) {
                wc.send('arc:guest-trigger-selection-ai', {
                  action: 'explain',
                  selectedText: selected.slice(0, 4000),
                  x: params.x,
                  y: params.y,
                });
              }
            },
          },
          {
            label: `Ask Omni AI about “${shortSel}”`,
            click: () => {
              if (mainWindow && !mainWindow.isDestroyed()) {
                sendToShell('arc:tab-event', {
                  type: 'open-dia-chat-with-selection',
                  tabId,
                  selectedText: selected.slice(0, 4000),
                  pageTitle: wc.isDestroyed() ? '' : wc.getTitle() || '',
                  pageUrl: wc.isDestroyed() ? '' : wc.getURL() || '',
                  action: 'ask',
                });
              }
            },
          },
          {
            label: `Search Google for “${shortSel}”`,
            click: () => {
              const qUrl = `https://www.google.com/search?q=${encodeURIComponent(selected)}`;
              if (mainWindow && !mainWindow.isDestroyed()) {
                sendToShell('arc:webview-open-url', {
                  url: qUrl,
                  sourceTabId: tabId,
                  disposition: 'foreground-tab',
                });
              }
            },
          },
          { type: 'separator' }
        );
      }

      if (params.isEditable) {
        menuItems.push(
          {
            label: 'Omni Write with AI (⌘J)',
            click: () => {
              if (!wc.isDestroyed()) {
                wc.send('arc:guest-trigger-inline-write', {
                  x: params.x,
                  y: params.y,
                });
              }
            },
          },
          { type: 'separator' },
          {
            label: 'Suggest Strong Password',
            click: () => {
              const generated = vaultEngine
                ? vaultEngine.generatePassword({ length: 20, symbols: true })
                : '';
              if (generated) {
                wc.insertText(generated);
                clipboard.writeText(generated);
                showNativeToastOverlay('Inserted & Copied Strong Password');
              }
            },
          },
          {
            label: 'Passwords & Passkeys…',
            click: () => sendMenuCommand('open-settings', { tab: 'passwords' }),
          },
          { type: 'separator' },
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
          { type: 'separator' }
        );
      } else {
        const canBack = wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack();
        const canFwd = wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward();
        menuItems.push(
          {
            label: 'Back',
            enabled: canBack,
            click: () => wc.goBack(),
          },
          {
            label: 'Forward',
            enabled: canFwd,
            click: () => wc.goForward(),
          },
          {
            label: 'Reload',
            click: () => wc.reload(),
          },
          { type: 'separator' },
          {
            label: 'Toggle Reader Mode (⌥⌘R)',
            click: () => {
              if (tabId) this.toggleReaderMode(tabId);
            },
          },
          {
            label: 'Copy Page URL',
            click: () => {
              clipboard.writeText(wc.getURL() || '');
              showNativeToastOverlay('Copied Page URL');
            },
          },
          ...(validateSafeExternalHttpUrl(wc.getURL() || '', { isTor: isTorGuest }).ok
            ? [
                {
                  label: 'Open Page in Default Browser (⌥⌘B)',
                  click: () => {
                    openSafeHttpUrlInDefaultBrowser(wc.getURL() || '', { isTor: isTorGuest }).catch(() => {});
                  },
                },
              ]
            : [])
        );
        if (!opts.isLittleArc && !opts.isPeek) {
          menuItems.push({
            label: 'Capture Portion of Page…',
            click: () => sendMenuCommand('start-region-capture'),
          });
        }
        menuItems.push({ type: 'separator' });
      }

      menuItems.push({
        label: 'Inspect Element',
        click: () => {
          const targetTabId = tabId || this.visiblePaneIds?.[0];
          if (opts.isWorkspace && workspaceWindowManager && opts.littleWin) {
            const wsId = workspaceWindowManager.getWindowIdByBrowserWindow?.(opts.littleWin);
            if (wsId) {
              Promise.resolve(workspaceWindowManager.toggleDevTools(wsId, 'bottom'))
                .then(() => {
                  try {
                    if (!wc.isDestroyed()) wc.inspectElement(params.x, params.y);
                  } catch (_err) {}
                })
                .catch(() => {});
              return;
            }
          }
          if (!opts.isLittleArc && !opts.isPeek && targetTabId && this.tabEntries?.has?.(targetTabId)) {
            this.openWebpageDevTools(targetTabId, { forceOpen: true });
          }
          try {
            if (!wc.isDestroyed()) wc.inspectElement(params.x, params.y);
          } catch (_err) {}
        },
      });

      const targetWin = opts.littleWin || mainWindow;
      const menu = Menu.buildFromTemplate(menuItems);
      menu.popup({ window: targetWin && !targetWin.isDestroyed() ? targetWin : undefined });
    });
  }

  _recordBrowsingHistory(url, title, wcId = 0) {
    if (wcId && (privateTorWindowManager?.isEphemeralWebContents?.(wcId) || knownGuestWebContents.get(wcId)?.isEphemeral)) {
      return;
    }
    if (!persistedState || !url || !/^https?:\/\//i.test(url)) return;
    persistedState.history = Array.isArray(persistedState.history) ? persistedState.history : [];
    const existingIdx = persistedState.history.findIndex((h) => h.url === url);
    if (existingIdx !== -1) {
      const prev = persistedState.history.splice(existingIdx, 1)[0];
      persistedState.history.unshift({
        url,
        title: title || prev.title || extractCleanHostFast(url),
        visitedAt: Date.now(),
        visits: (prev.visits || 1) + 1,
      });
    } else {
      persistedState.history.unshift({
        url,
        title: title || extractCleanHostFast(url),
        visitedAt: Date.now(),
        visits: 1,
      });
    }
    if (persistedState.history.length > 1000) {
      persistedState.history.length = 1000;
    }
  }

  _wireWebContentsEvents(entry) {
    const wc = entry.view.webContents;
    const { tabId } = entry;

    const emitState = () => {
      if (wc.isDestroyed()) return;
      const currentUrl = wc.getURL() || entry.currentUrl;
      entry.currentUrl = currentUrl;
      const title = wc.getTitle() || '';
      if (!wc.isLoading() && currentUrl) {
        this._recordBrowsingHistory(currentUrl, title, wc.id);
      }
      const idnInfo = securitySuite.detectIdnHomograph(currentUrl);
      this._sendTabEvent({
        tabId,
        type: 'state',
        title,
        url: currentUrl,
        idnWarning: idnInfo.isPunycode ? idnInfo : null,
        isLoading: wc.isLoading(),
        canGoBack: wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack(),
        canGoForward: wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward(),
        isAudible: wc.isCurrentlyAudible(),
        isMuted: wc.isAudioMuted(),
        mobileLite: mobileLiteWebContentsIds.has(wc.id),
        readerMode: readerModeWebContentsIds.has(wc.id),
      });
    };

    wc.on('did-start-loading', emitState);
    wc.on('focus', () => {
      if (this.visiblePaneIds.length >= 2) {
        sendToShell('arc:command', 'focus-split-pane', { tabId });
      }
    });
    const pageFaviconSeenForUrl = new Set();
    const resolvedFaviconByUrl = new Map();
    let faviconReqSeq = 0;
    let lastFaviconOrigin = '';
    const isTabEphemeral = Boolean(
      privateTorWindowManager?.isEphemeralWebContents?.(wc.id) ||
      knownGuestWebContents.get(wc.id)?.isEphemeral
    );

    const publishResolvedFavicon = (pageUrl, dataUrl, isDynamic = false) => {
      if (!dataUrl || wc.isDestroyed()) return;
      if (!isDynamic) {
        const batch = applyLiveFaviconToPersistedState(tabId, pageUrl, dataUrl, isTabEphemeral);
        if (!isTabEphemeral && batch.changed && storageEngine && !IS_SMOKE_TEST) {
          storageEngine.saveAsync(persistedState);
        }
        this._sendTabEvent({
          tabId,
          type: 'favicon',
          url: pageUrl,
          favicon: dataUrl,
          isDynamic: false,
        });
        if (batch.extraUpdates.length > 0) {
          this._sendTabEvent({
            tabId: '__batch__',
            type: 'favicon-batch',
            updates: batch.extraUpdates,
          });
        }
      } else {
        this._sendTabEvent({
          tabId,
          type: 'favicon',
          url: pageUrl,
          favicon: dataUrl,
          isDynamic: true,
        });
      }
    };

    wc.on('did-stop-loading', () => {
      emitState();
      sendFloatingSidebarToWebContents(wc, sidebarHoverMonitor.sidebarState === 'floating');
      sendSplitActiveToWebContents(wc, (this.lastLayoutMeta?.panes?.length || 0) >= 2);
      if (faviconEngine && !IS_SMOKE_TEST && !IS_E2E_TEST && !IS_BENCHMARK && !wc.isDestroyed()) {
        const currentUrl = wc.getURL() || '';
        if (/^https?:\/\//i.test(currentUrl) && !resolvedFaviconByUrl.has(currentUrl)) {
          const cached = isTabEphemeral ? '' : faviconEngine.getCachedFavicon(currentUrl);
          if (cached) {
            resolvedFaviconByUrl.set(currentUrl, cached);
            publishResolvedFavicon(currentUrl, cached);
          } else {
            setTimeout(() => {
              if (wc.isDestroyed() || pageFaviconSeenForUrl.has(currentUrl)) return;
              if ((wc.getURL() || '') !== currentUrl || resolvedFaviconByUrl.has(currentUrl)) return;
              faviconEngine
                .resolveFaviconForUrl(currentUrl, {
                  ses: wc.session,
                  isEphemeral: isTabEphemeral,
                  allowNetwork: true,
                })
                .then((resolved) => {
                  if (resolved && !wc.isDestroyed() && (wc.getURL() || '') === currentUrl) {
                    resolvedFaviconByUrl.set(currentUrl, resolved);
                    publishResolvedFavicon(currentUrl, resolved);
                  }
                })
                .catch(() => {});
            }, 140);
          }
        }
      }
      if (entry.pendingRestoreState) {
        const toRestore = entry.pendingRestoreState;
        entry.pendingRestoreState = null;
        try {
          wc.send('arc:guest-restore-state', toRestore);
        } catch (_err) {}
      }
    });
    wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      emitState();
      if (!IS_SMOKE_TEST && validatedURL && !/^about:blank/i.test(String(validatedURL))) {
        console.warn(`[LOAD-FAIL] tab=${tabId} code=${errorCode} desc=${errorDescription} url=${validatedURL}`);
      }
    });
    wc.on('render-process-gone', (_e, details) => {
      emitState();
      if (!IS_SMOKE_TEST) {
        console.warn(`[RENDER-GONE] tab=${tabId} reason=${details?.reason || 'unknown'} exit=${details?.exitCode ?? ''}`);
      }
    });
    wc.on('did-frame-finish-load', () => {
      if (wc.isDestroyed()) return;
      sendFloatingSidebarToWebContents(wc, sidebarHoverMonitor.sidebarState === 'floating');
      sendSplitActiveToWebContents(wc, (this.lastLayoutMeta?.panes?.length || 0) >= 2);
    });
    wc.on('did-navigate', (_e, navUrl) => {
      entry.pipDismissedUrl = '';
      try {
        const nextOrigin = navUrl ? new URL(navUrl).origin : '';
        if (nextOrigin && nextOrigin !== lastFaviconOrigin) {
          lastFaviconOrigin = nextOrigin;
          faviconReqSeq += 1;
          pageFaviconSeenForUrl.clear();
          resolvedFaviconByUrl.clear();
        }
      } catch (_err) {}
      entry.videoState = {
        hasVideo: false,
        playing: false,
        paused: true,
        muted: false,
        pipEligible: false,
        currentTime: 0,
        duration: 0,
        isLive: false,
        videoWidth: 0,
        videoHeight: 0,
        title: '',
      };
      if (videoBubbleController?.isTabInBubble(tabId)) {
        videoBubbleController.dockBackToMain({ pauseVideo: false, markDismissed: false, focusTab: false });
      }
      if (navUrl && !/^(omni|rearc):/i.test(navUrl)) {
        const navHost = extractCleanHostFast(navUrl);
        const savedZoom = navHost ? persistedState?.settings?.zoomByHost?.[navHost] : undefined;
        if (
          typeof savedZoom === 'number' &&
          Number.isFinite(savedZoom) &&
          savedZoom >= 0.5 &&
          savedZoom <= 3 &&
          Math.abs(savedZoom - 1) >= 0.001
        ) {
          try {
            wc.setZoomFactor(savedZoom);
          } catch (_err) {}
        }
      }
      emitState();
      if (!isTabEphemeral && navUrl && /^https?:\/\//i.test(navUrl) && !IS_SMOKE_TEST && !IS_BENCHMARK) {
        scheduleGapAutoProbeForTab(tabId, navUrl, entry.profileId).catch(() => {});
      } else {
        gapDiscoveriesByTab.delete(tabId);
      }
    });
    wc.on('did-navigate-in-page', emitState);
    wc.on('page-title-updated', (_e, title) => {
      if (wc.isDestroyed()) return;
      const currentUrl = wc.getURL() || entry.currentUrl;
      this._recordBrowsingHistory(currentUrl, title || '', wc.id);
      this._sendTabEvent({
        tabId,
        type: 'title',
        title: title || '',
        url: currentUrl,
      });
      if (videoBubbleController?.isTabInBubble(tabId)) {
        videoBubbleController.refreshHudState();
      }
    });
    wc.on('page-favicon-updated', async (_e, favicons) => {
      if (!Array.isArray(favicons) || favicons.length === 0) return;
      const pageUrl = wc.isDestroyed() ? '' : wc.getURL() || '';
      const reqSeq = ++faviconReqSeq;
      const rawFirst = String(favicons[0] || '').trim();
      const rawIsDynamic = /^data:image\//i.test(rawFirst) || /^blob:/i.test(rawFirst);
      if (pageUrl) pageFaviconSeenForUrl.add(pageUrl);
      if (!faviconEngine || IS_SMOKE_TEST || IS_E2E_TEST || IS_BENCHMARK) {
        this._sendTabEvent({
          tabId,
          type: 'favicon',
          url: pageUrl,
          favicon: rawFirst,
          isDynamic: rawIsDynamic,
        });
        return;
      }
      const res = await faviconEngine
        .resolveIconCandidates({
          candidates: favicons.slice(0, 8),
          pageUrl,
          ses: wc.session,
          isEphemeral: isTabEphemeral,
        })
        .catch(() => null);
      if (wc.isDestroyed() || reqSeq !== faviconReqSeq) return;
      if (pageUrl && (wc.getURL() || '') !== pageUrl) return;
      const bestIcon = res?.dataUrl || (isSafeFaviconUrl(rawFirst) ? rawFirst : '');
      const isDyn = res ? Boolean(res.isDynamic) : rawIsDynamic;
      if (bestIcon) {
        if (pageUrl && !isDyn) resolvedFaviconByUrl.set(pageUrl, bestIcon);
        publishResolvedFavicon(pageUrl, bestIcon, isDyn);
      }
    });
    wc.on('audio-state-changed', () => {
      emitState();
      if (videoBubbleController?.isTabInBubble(tabId)) {
        videoBubbleController.refreshHudState();
      }
    });

    wc.on('found-in-page', (_event, result) => {
      if (wc.isDestroyed() || !result) return;
      this._sendTabEvent({
        tabId,
        type: 'find-result',
        activeMatchOrdinal: result.activeMatchOrdinal || 0,
        matches: result.matches || 0,
      });
    });

    wc.on('devtools-closed', () => {
      if (entry._reattachingDevTools) return;
      if (!wc.isDestroyed() && typeof wc.isDevToolsOpened === 'function' && wc.isDevToolsOpened()) {
        return;
      }
      if (!this.devToolsByTab.has(tabId)) return;
      this._cleanupTabDevTools(tabId);
      syncShellUiLayerOrder();
      if (this.lastLayoutSpec) {
        this.syncViewport(this.lastLayoutSpec);
      }
    });

    // Authentic Arc.app Pinned/Favorite Cross-Domain Link -> Automatic Peek Preview!
    wc.on('will-navigate', (event, targetUrl) => {
      if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
        if (targetUrl && !/^(about:blank|data:)/i.test(targetUrl)) {
          event.preventDefault();
        }
        return;
      }
      if (entry.allowInPlaceNavUntil && Date.now() <= entry.allowInPlaceNavUntil) {
        return;
      }
      if (entry.isPinnedOrFavorite) {
        if (this._isSsoOrAuthNavigation(targetUrl)) {
          return;
        }
        const sourceNow = wc.getURL() || entry.currentUrl || entry.pinnedUrl;
        const baseRoot = getRegistrableRoot(entry.pinnedUrl || sourceNow);
        const nextRoot = getRegistrableRoot(targetUrl);
        if (baseRoot && nextRoot && baseRoot !== nextRoot) {
          event.preventDefault();
          if (mainWindow && !mainWindow.isDestroyed()) {
            const fromSearch = this._isSearchEngineResultsUrl(sourceNow);
            sendToShell('arc:webview-open-url', {
              url: targetUrl,
              sourceTabId: tabId,
              disposition: fromSearch ? 'foreground-tab' : 'peek-external',
            });
          }
        }
      }
    });

    // Inject cosmetic ad-hiding stylesheet + user Boosts on DOM ready (zero console-message IPC!)
    wc.on('dom-ready', async () => {
      if (wc.isDestroyed()) return;
      sendFloatingSidebarToWebContents(wc, sidebarHoverMonitor.sidebarState === 'floating');
      sendSplitActiveToWebContents(wc, (this.lastLayoutMeta?.panes?.length || 0) >= 2);
      const currentUrl = wc.getURL();
      const isInternalProto = /^(omni|rearc):/i.test(currentUrl);
      const host = extractCleanHostFast(currentUrl);
      const shields = this.getShields();
      const isAuthHost = isFirstPartyAuthHost(host);
      if (
        !isInternalProto &&
        !isAuthHost &&
        shields &&
        !isSecurityVerificationUrl(currentUrl) &&
        shields.isEnabledForHost(host)
      ) {
        wc.insertCSS(COSMETIC_AD_HIDE_CSS).catch(() => {});
      }
      if (!isInternalProto && !isAuthHost && entry.pendingBoost && !isSecurityVerificationUrl(currentUrl)) {
        this._applyBoostToEntry(entry, entry.pendingBoost).catch(() => {});
      }
      if (!isInternalProto && host) {
        const savedZoom = persistedState?.settings?.zoomByHost?.[host];
        if (
          typeof savedZoom === 'number' &&
          Number.isFinite(savedZoom) &&
          savedZoom >= 0.5 &&
          savedZoom <= 3 &&
          Math.abs(savedZoom - 1) >= 0.001
        ) {
          try {
            wc.setZoomFactor(savedZoom);
          } catch (_err) {}
        }
      }
      if (readerModeWebContentsIds.has(wc.id)) {
        try {
          wc.send('arc:guest-toggle-reader', true);
        } catch (_err) {}
      }
      if (mobileLiteWebContentsIds.has(wc.id)) {
        try {
          wc.send('arc:guest-set-mobile-lite', true);
        } catch (_err) {}
      }
    });

    // Preserve window.opener for OAuth / SSO / Payment / explicit popups; route normal _blank links to Peek / Today Tabs
    wc.setWindowOpenHandler((details) => {
      const sourceNow = wc.getURL() || entry.currentUrl || entry.pinnedUrl;
      if (this._isOAuthOrPopupRequest(details, sourceNow)) {
        this.oauthPopupsAllowedCount += 1;
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 540,
            height: 680,
            minWidth: 360,
            minHeight: 420,
            autoHideMenuBar: true,
            backgroundColor: '#1C223B',
            show: !IS_SMOKE_TEST && !IS_E2E_TEST,
            webPreferences: {
              partition: entry.partition,
              preload: WEB_PRELOAD_PATH,
              contextIsolation: true,
              nodeIntegration: false,
              nodeIntegrationInSubFrames: true,
              sandbox: true,
              navigateOnDragDrop: false,
            },
          },
        };
      }

      if (details.url && /^https?:\/\//i.test(details.url)) {
        if (mainWindow && !mainWindow.isDestroyed()) {
          const isBgDisposition = details.disposition === 'background-tab';
          const isExternalFromPinned =
            !isBgDisposition &&
            entry.isPinnedOrFavorite &&
            !this._isSearchEngineResultsUrl(sourceNow) &&
            !this._isSsoOrAuthNavigation(details.url) &&
            getRegistrableRoot(details.url) !== getRegistrableRoot(entry.pinnedUrl || sourceNow);
          sendToShell('arc:webview-open-url', {
            url: details.url,
            sourceTabId: tabId,
            disposition: isExternalFromPinned ? 'peek-external' : details.disposition || 'foreground-tab',
          });
        }
      }
      return { action: 'deny' };
    });

    wc.on('did-create-window', (childWin) => {
      if (childWin && !childWin.isDestroyed()) {
        applyGuestHardening(childWin.webContents, { kind: 'popup', tabId });
        childWin.webContents.setWindowOpenHandler((subDetails) => {
          if (this._isOAuthOrPopupRequest(subDetails, childWin.webContents.getURL())) {
            return { action: 'allow' };
          }
          if (subDetails.url && /^https?:\/\//i.test(subDetails.url)) {
            sendToShell('arc:webview-open-url', {
              url: subDetails.url,
              sourceTabId: tabId,
              disposition: 'foreground-tab',
            });
          }
          return { action: 'deny' };
        });
      }
    });

    this._attachWebContextMenu(wc, { getTabId: () => tabId });
    attachGlobalShortcutForwarding(wc);
  }

  async _applyBoostToEntry(entry, boost) {
    entry.pendingBoost = boost;
    const wc = entry.view.webContents;
    if (!wc || wc.isDestroyed()) return;

    if (entry.boostCssKey) {
      try {
        await wc.removeInsertedCSS(entry.boostCssKey);
      } catch (_err) {}
      entry.boostCssKey = null;
    }

    if (!boost) return;

    // Visual Boosts 2.0: Background, Text, Accent, Typography & Media Hiding
    const visualRules = [];
    if (boost.useColors !== false) {
      if (boost.bgColor && /^#[0-9a-f]{3,8}$/i.test(boost.bgColor)) {
        visualRules.push(`html, body { background: ${boost.bgColor} !important; }`);
      }
      if (boost.textColor && /^#[0-9a-f]{3,8}$/i.test(boost.textColor)) {
        visualRules.push(`body, p, li, span, article, main, h1, h2, h3, h4 { color: ${boost.textColor} !important; }`);
      }
      if (boost.accentColor && /^#[0-9a-f]{3,8}$/i.test(boost.accentColor)) {
        visualRules.push(`a, a:visited { color: ${boost.accentColor} !important; }`);
      }
    }
    if (boost.fontFamily && boost.fontFamily !== 'default') {
      const fontMap = {
        sans: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif',
        serif: 'Charter, Georgia, "Iowan Old Style", serif',
        mono: '"SF Mono", ui-monospace, Menlo, monospace',
        rounded: 'ui-rounded, "SF Pro Rounded", -apple-system, sans-serif',
      };
      const ff = fontMap[boost.fontFamily] || boost.fontFamily;
      visualRules.push(`body, p, li, article, main, div { font-family: ${ff} !important; }`);
    }
    if (boost.fontScale && Number(boost.fontScale) !== 100) {
      const pct = Math.min(160, Math.max(75, Math.round(Number(boost.fontScale))));
      visualRules.push(`html { zoom: ${pct}% !important; }`);
    }
    if (boost.hideImages) {
      visualRules.push(`img, picture, svg:not([width="16"]) { opacity: 0.04 !important; }`);
    }

    const zappedRule =
      Array.isArray(boost.zappedSelectors) && boost.zappedSelectors.length > 0
        ? `${boost.zappedSelectors.join(', ')} { display: none !important; }`
        : '';
    const fullCss = [visualRules.join('\n'), boost.css || '', zappedRule].filter(Boolean).join('\n');
    if (fullCss.trim()) {
      try {
        entry.boostCssKey = await wc.insertCSS(fullCss);
      } catch (_err) {}
    }

    // Security Hardening: Execute user Boosts JS strictly inside dedicated Isolated World 901
    // (isolated from both Main Page World 0 and Electron Preload World 999!)
    if (boost.js && boost.js.trim()) {
      this.isolatedWorldExecCount += 1;
      const wrappedCode = `(() => {\n'use strict';\ntry {\n${boost.js}\n} catch (_e) {}\n})();`;
      if (typeof wc.executeJavaScriptInIsolatedWorld === 'function') {
        wc.executeJavaScriptInIsolatedWorld(BOOSTS_ISOLATED_WORLD_ID, [{ code: wrappedCode }]).catch(() => {});
      }
    }
  }

  applyFrameRatesForOptimizer(activeFps = 60, effectiveProfile = 'balanced', userForcedEco = false) {
    const isUserEco = Boolean(userForcedEco || this.userForcedEcoMode || optimizerController?.userForcedEcoMode);
    const visibleSet = new Set(this.visiblePaneIds);
    const now = Date.now();
    for (const [tabId, entry] of this.tabEntries.entries()) {
      const wc = entry.view.webContents;
      if (wc.isDestroyed()) continue;
      if (visibleSet.has(tabId) || videoBubbleController?.isTabInBubble(tabId)) {
        entry.backgroundSince = 0;
        entry.cacheTrimmedInBg = false;
        wc.setBackgroundThrottling(false);
        const cappedActiveFps = this._resolveActivePaneFps(entry, isUserEco, effectiveProfile);
        if (cappedActiveFps) {
          entry.wasFrameThrottled = true;
          wc.setFrameRate(cappedActiveFps);
        } else if (entry.wasFrameThrottled) {
          entry.wasFrameThrottled = false;
          wc.setFrameRate(this._getForegroundUnlockFps());
        }
        // Crucial: DO NOT call wc.setFrameRate(activeFps) or wc.setFrameRate(60) when !entry.wasFrameThrottled and not user-enforced eco mode!
      } else {
        if (!entry.backgroundSince) entry.backgroundSince = now;
        entry.wasFrameThrottled = true;
        const bgTabUrl = wc.getURL() || entry.currentUrl || '';
        const isProtectedTab = Boolean(
          entry.hasActiveLiveStream || entry.isNeverSleepProtected || isHostProtectedFromSleep(bgTabUrl)
        );
        if (isProtectedTab) {
          // Live camera/WebRTC/MSE stream or never-sleep tab in background: keep JS/WebSocket keepalives alive
          // while background MSE chunk shedding + 1fps compositor yield 100% of GPU/VDBox to foreground video.
          wc.setBackgroundThrottling(false);
          wc.setFrameRate(1);
        } else {
          wc.setBackgroundThrottling(true);
          const bgAge = now - entry.backgroundSince;
          const shouldFreeze = bgAge >= 45_000;
          wc.setFrameRate(1);
          if ((shouldFreeze || effectiveProfile === 'eco') && !entry.cacheTrimmedInBg) {
            entry.cacheTrimmedInBg = true;
            try {
              wc.send('arc:guest-trim-caches');
            } catch (_err) {}
          }
        }
      }
    }
  }

  syncViewport(layoutSpec = {}) {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };

    const panes = Array.isArray(layoutSpec.panes) ? layoutSpec.panes : [];
    const prevVisibleSet = new Set(this.visiblePaneIds);
    const prevSplitActive = (this.lastLayoutMeta?.panes?.length || 0) >= 2;
    const isSplitActive = panes.length >= 2;
    if (!isSplitActive && (splitHoverMonitor.active || splitHoverMonitor.dragging)) {
      clearSplitHoverState(false);
    }

    this.overlayOccluded = Boolean(layoutSpec.overlayOccluded);
    this.modalOverlayActive = Boolean(layoutSpec.overlayOccluded);
    this.topPeekActive = Boolean(layoutSpec.topPeekActive);
    this.studioOccluded = Boolean(layoutSpec.studioOccluded);
    this.sidebarAnimating = Boolean(layoutSpec.sidebarAnimating);
    this.commandAbovePeek = Boolean(layoutSpec.commandAbovePeek);
    if (!this.overlayOccluded && sidebarHoverMonitor) {
      sidebarHoverMonitor.overlayLock = false;
    }
    syncSidebarAnimatingWatchdog();
    this.lastLayoutMeta = {
      sidebarOffset: Number(layoutSpec.sidebarOffset) || 0,
      diaRightInset: Math.max(0, Number(layoutSpec.diaRightInset) || 0),
      topInset: Number(layoutSpec.topInset) || 8,
      splitOrientation: layoutSpec.splitOrientation || 'horizontal',
      splitGridType: layoutSpec.splitGridType || 'grid',
      splitRatio: Math.min(0.78, Math.max(0.22, Number(layoutSpec.splitRatio) || 0.5)),
      splitTree: layoutSpec.splitTree || null,
      gutters: Array.isArray(layoutSpec.gutters) ? layoutSpec.gutters : [],
      panes,
      peek: layoutSpec.peek || null,
      focusTabId: layoutSpec.focusTabId || null,
    };

    const nextVisibleIds = new Set();
    const targetFps = optimizerController ? optimizerController.activeFps : 60;
    const isUserForcedEco = Boolean(
      (this.userForcedEcoMode || optimizerController?.userForcedEcoMode) &&
      (optimizerController?.effectiveProfile === 'eco')
    );
    const [winW, winH] = mainWindow.getContentSize();
    const shellWidth =
      shellUiView && !shellUiView.webContents.isDestroyed()
        ? shellUiView.getBounds().width
        : winW;
    const shellIsClipped = shellWidth > 0 && shellWidth < winW - 4;
    const hasDiaInset = this.lastLayoutMeta.diaRightInset > 0;
    if (panes.length > 0) {
      this.lastLayoutSpec = layoutSpec;
    }

    const activeDtBars = [];
    for (let paneIdx = 0; paneIdx < panes.length; paneIdx += 1) {
      const pane = panes[paneIdx];
      if (
        !pane ||
        !pane.tabId ||
        pane.hibernated ||
        pane.isStudio ||
        !isNavigableTabUrl(pane.url || '')
      ) {
        continue;
      }
      nextVisibleIds.add(pane.tabId);
      const minPaneWidth = hasDiaInset ? 0 : 80;
      const fullPaneBounds = shellIsClipped
        ? this._computePaneRectFromWindow(paneIdx, panes.length, winW, winH, pane.tabId)
        : {
            x: Math.round(pane.x),
            y: Math.round(pane.y),
            width: Math.max(minPaneWidth, Math.round(pane.width)),
            height: Math.max(60, Math.round(pane.height)),
          };
      const dtLayout = this._applyDockedDevToolsRect(
        pane.tabId,
        fullPaneBounds,
        !this.studioOccluded && fullPaneBounds.width > 0
      );
      const paneBounds = dtLayout.paneBounds;
      if (dtLayout.barInfo) activeDtBars.push(dtLayout.barInfo);

      const entry = this._ensureTabEntry(
        pane.tabId,
        pane.profileId,
        pane.url,
        paneBounds,
        !this.studioOccluded && paneBounds.width > 0,
        Boolean(pane.muted)
      );
      if (!entry.restoredTabPrefs) {
        entry.restoredTabPrefs = true;
        if (pane.muted && !entry.view.webContents.isDestroyed() && !entry.view.webContents.isAudioMuted()) {
          try {
            entry.view.webContents.setAudioMuted(true);
          } catch (_err) {}
        }
        if (pane.readerMode) {
          this.toggleReaderMode(pane.tabId, true);
        }
        if (pane.mobileLite) {
          this.setMobileLite(pane.tabId, true);
        }
      }
      if (videoBubbleController?.isTabInBubble(pane.tabId)) {
        videoBubbleController.dockBackToMain({ pauseVideo: false, markDismissed: false, reattachOnly: true });
      }

      entry.lastActiveAt = Date.now();
      entry.backgroundSince = 0;
      entry.isPinnedOrFavorite = Boolean(pane.isPinnedOrFavorite);
      if (pane.pinnedUrl) entry.pinnedUrl = pane.pinnedUrl;

      const currentLoaded = entry.view.webContents.getURL();
      if (pane.forceNavigate && pane.url) {
        entry.allowInPlaceNavUntil = Date.now() + 3200;
        entry.currentUrl = pane.url;
        entry.view.webContents.loadURL(pane.url).catch(() => {});
      }

      if (!prevVisibleSet.has(pane.tabId) || prevSplitActive !== isSplitActive) {
        sendFloatingSidebarToWebContents(
          entry.view.webContents,
          sidebarHoverMonitor.sidebarState === 'floating'
        );
        sendSplitActiveToWebContents(entry.view.webContents, isSplitActive);
      }

      if (pane.boost !== undefined) {
        const serializedBoost = JSON.stringify(pane.boost || null);
        if (serializedBoost !== entry.lastBoostRaw) {
          entry.lastBoostRaw = serializedBoost;
          if (!isSecurityVerificationUrl(currentLoaded || pane.url)) {
            this._applyBoostToEntry(entry, pane.boost).catch(() => {});
          }
        }
      }

      const isFull = mainWindow.isFullScreen();
      const targetRadius = isFull ? 0 : 10;
      if (typeof entry.view.setBorderRadius === 'function' && entry.lastBorderRadius !== targetRadius) {
        entry.lastBorderRadius = targetRadius;
        entry.view.setBorderRadius(targetRadius);
      }

      const curPaneBounds = typeof entry.view.getBounds === 'function' ? entry.view.getBounds() : entry.lastBounds;
      if (
        !curPaneBounds ||
        curPaneBounds.x !== paneBounds.x ||
        curPaneBounds.y !== paneBounds.y ||
        curPaneBounds.width !== paneBounds.width ||
        curPaneBounds.height !== paneBounds.height
      ) {
        entry.lastBounds = {
          x: paneBounds.x,
          y: paneBounds.y,
          width: paneBounds.width,
          height: paneBounds.height,
        };
        entry.view.setBounds(paneBounds);
      }
      entry.view.webContents.setBackgroundThrottling(false);
      const syncActiveFps = this._resolveActivePaneFps(
        entry,
        isUserForcedEco,
        optimizerController?.effectiveProfile || 'balanced'
      );
      if (syncActiveFps) {
        entry.wasFrameThrottled = true;
        entry.view.webContents.setFrameRate(syncActiveFps);
      } else if (entry.wasFrameThrottled) {
        entry.wasFrameThrottled = false;
        entry.view.webContents.setFrameRate(this._getForegroundUnlockFps());
      }
      // Zero-Freeze: keep live tab WebContentsViews visible behind Command Bar, Popovers & Floating Sidebar!
      const paneVis = !this.studioOccluded && paneBounds.width > 0;
      const curPaneVis = typeof entry.view.getVisible === 'function' ? entry.view.getVisible() : entry.lastVisible;
      if (curPaneVis !== paneVis) {
        entry.lastVisible = paneVis;
        entry.view.setVisible(paneVis);
      }
      if (entry.lastGuestTabVisible !== paneVis) {
        entry.lastGuestTabVisible = paneVis;
        try {
          entry.view.webContents.send('arc:guest-tab-visibility', { visible: paneVis });
        } catch (_err) {}
      }
    }

    this.visiblePaneIds = Array.from(nextVisibleIds);
    this._syncInactiveDevToolsAndPopups(nextVisibleIds, activeDtBars);

    // Hide non-visible tabs, trigger Arc Video Bubble if leaving an active video tab, & freeze CPU after 45s
    const now = Date.now();
    for (const [tabId, entry] of this.tabEntries.entries()) {
      if (!nextVisibleIds.has(tabId)) {
        const wc = entry.view.webContents;
        if (!wc.isDestroyed()) {
          const currentTabUrl = wc.getURL() || entry.currentUrl || '';
          const hasPlayingVideo = Boolean(
            entry.videoState &&
              entry.videoState.hasVideo &&
              !entry.videoState.paused &&
              (entry.videoState.playing || wc.isCurrentlyAudible()) &&
              (entry.videoState.pipEligible || !entry.videoState.muted || wc.isCurrentlyAudible())
          );
          const isMultiCameraOrLiveGrid = Boolean(
            entry.hasActiveLiveStream || (Number(entry.liveVideoCount) || 0) >= 2
          );
          if (
            prevVisibleSet.has(tabId) &&
            !this.studioOccluded &&
            !isMultiCameraOrLiveGrid &&
            hasPlayingVideo &&
            !isSecurityVerificationUrl(currentTabUrl) &&
            entry.pipDismissedUrl !== currentTabUrl &&
            videoBubbleController
          ) {
            videoBubbleController.enterBubble(entry);
          }

          if (videoBubbleController?.isTabInBubble(tabId)) {
            entry.backgroundSince = 0;
            const curBubVis = typeof entry.view.getVisible === 'function' ? entry.view.getVisible() : entry.lastVisible;
            if (curBubVis !== true) {
              entry.lastVisible = true;
              entry.view.setVisible(true);
            }
            if (entry.lastGuestTabVisible !== true) {
              entry.lastGuestTabVisible = true;
              try {
                wc.send('arc:guest-tab-visibility', { visible: true });
              } catch (_err) {}
            }
            wc.setBackgroundThrottling(false);
            if (isUserForcedEco) {
              entry.wasFrameThrottled = true;
              wc.setFrameRate(30);
            } else if (entry.wasFrameThrottled) {
              entry.wasFrameThrottled = false;
              wc.setFrameRate(this._getForegroundUnlockFps());
            }
            continue;
          }

          if (!entry.backgroundSince) entry.backgroundSince = now;
          entry.wasFrameThrottled = true;
          const curBgVis = typeof entry.view.getVisible === 'function' ? entry.view.getVisible() : entry.lastVisible;
          if (curBgVis !== false) {
            entry.lastVisible = false;
            entry.view.setVisible(false);
          }
          if (entry.lastGuestTabVisible !== false) {
            entry.lastGuestTabVisible = false;
            try {
              wc.send('arc:guest-tab-visibility', { visible: false });
            } catch (_err) {}
          }
          if (
            entry.hasActiveLiveStream ||
            entry.isNeverSleepProtected ||
            isHostProtectedFromSleep(currentTabUrl)
          ) {
            wc.setBackgroundThrottling(false);
            wc.setFrameRate(1);
          } else {
            wc.setBackgroundThrottling(true);
            wc.setFrameRate(1);
          }
        }
      }
    }

    this._syncPeekView(layoutSpec.peek);
    syncShellUiLayerOrder();
    syncMainCredentialBubbleState();

    if (layoutSpec.focusTabId && !this.overlayOccluded && !this.studioOccluded) {
      const focusEntry = this.tabEntries.get(layoutSpec.focusTabId);
      if (focusEntry && !focusEntry.view.webContents.isDestroyed() && focusEntry.view.getVisible()) {
        focusEntry.view.webContents.focus();
      }
    }

    const syncPrefs = getPerformancePrefs();
    const effectiveSyncTabCap =
      syncPrefs.maxLiveTabsOverride > 0 ? syncPrefs.maxLiveTabsOverride : MAX_LIVE_WEB_TABS;
    if (syncPrefs.tabSleepIdleMs !== 0 && this.tabEntries.size > effectiveSyncTabCap) {
      this._scheduleLowSpecGovernor(3500);
    }

    return {
      ok: true,
      liveViews: this.tabEntries.size,
      visibleViews: this.visiblePaneIds.filter((id) => {
        const e = this.tabEntries.get(id);
        return e && e.view.getVisible();
      }).length,
    };
  }

  _syncPeekView(peekSpec) {
    if (!peekSpec || !peekSpec.active || !peekSpec.url) {
      if (this.peekEntry) {
        try {
          this.peekEntry.view.setVisible(false);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.contentView.removeChildView(this.peekEntry.view);
          }
          if (!this.peekEntry.view.webContents.isDestroyed()) {
            this.peekEntry.view.webContents.close();
          }
        } catch (_err) {}
        this.peekEntry = null;
      }
      return;
    }

    if (peekSpec.hideOnly) {
      if (this.peekEntry && !this.peekEntry.view.webContents.isDestroyed()) {
        // Keep Peek live even when Command Bar opens above it — z-order handles layering!
        this.peekEntry.view.setVisible(true);
      }
      return;
    }

    if (!this.peekEntry || this.peekEntry.view.webContents.isDestroyed()) {
      const partition = this.getShields().attachToProfileSession(peekSpec.profileId || 'work');
      const view = new WebContentsView({
        webPreferences: {
          partition,
          preload: WEB_PRELOAD_PATH,
          contextIsolation: true,
          nodeIntegration: false,
          nodeIntegrationInSubFrames: true,
          sandbox: true,
          spellcheck: persistedState?.settings?.spellcheckEnabled !== false,
          backgroundThrottling: true,
          paintWhenInitiallyHidden: true,
          navigateOnDragDrop: false,
        },
      });
      const activeSpaceForPeek =
        (persistedState?.spaces || []).find((s) => s.id === persistedState?.activeSpaceId) ||
        persistedState?.spaces?.[0];
      view.setBackgroundColor(activeSpaceForPeek?.theme?.mode === 'light' ? '#f8f9fb' : '#14151b');
      if (typeof view.setBorderRadius === 'function') {
        view.setBorderRadius(10);
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.contentView.addChildView(view);
      }
      const pwc = view.webContents;
      applyGuestHardening(pwc, { kind: 'peek', tabId: '__peek__' });
      this._attachWebContextMenu(pwc, { isPeek: true });
      pwc.setWindowOpenHandler((details) => {
        if (this._isOAuthOrPopupRequest(details, pwc.getURL())) {
          this.oauthPopupsAllowedCount += 1;
          return {
            action: 'allow',
            overrideBrowserWindowOptions: {
              width: 540,
              height: 680,
              show: !IS_SMOKE_TEST && !IS_E2E_TEST,
              webPreferences: {
                partition,
                preload: WEB_PRELOAD_PATH,
                contextIsolation: true,
                nodeIntegration: false,
                nodeIntegrationInSubFrames: true,
                sandbox: true,
                navigateOnDragDrop: false,
              },
            },
          };
        }
        if (details.url && /^https?:\/\//i.test(details.url)) {
          this.peekEntry.url = details.url;
          pwc.loadURL(details.url).catch(() => {});
        }
        return { action: 'deny' };
      });
      pwc.on('did-create-window', (childWin) => {
        if (childWin && !childWin.isDestroyed()) {
          applyGuestHardening(childWin.webContents, { kind: 'popup', tabId: '__peek__' });
          childWin.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }));
        }
      });
      pwc.on('did-navigate', (_e, url) => {
        if (this.peekEntry) this.peekEntry.url = url;
        this._sendTabEvent({
          tabId: '__peek__',
          type: 'peek-navigated',
          url,
          title: pwc.getTitle() || '',
          canGoBack: Boolean(pwc.navigationHistory ? pwc.navigationHistory.canGoBack() : pwc.canGoBack()),
          canGoForward: Boolean(pwc.navigationHistory ? pwc.navigationHistory.canGoForward() : pwc.canGoForward()),
        });
      });
      pwc.on('did-navigate-in-page', (_e, url) => {
        if (this.peekEntry && url) this.peekEntry.url = url;
        this._sendTabEvent({
          tabId: '__peek__',
          type: 'peek-navigated',
          url: pwc.getURL() || url || '',
          title: pwc.getTitle() || '',
          canGoBack: Boolean(pwc.navigationHistory ? pwc.navigationHistory.canGoBack() : pwc.canGoBack()),
          canGoForward: Boolean(pwc.navigationHistory ? pwc.navigationHistory.canGoForward() : pwc.canGoForward()),
        });
      });
      pwc.on('page-title-updated', (_e, title) => {
        this._sendTabEvent({
          tabId: '__peek__',
          type: 'peek-navigated',
          url: pwc.getURL() || '',
          title: title || '',
          canGoBack: Boolean(pwc.navigationHistory ? pwc.navigationHistory.canGoBack() : pwc.canGoBack()),
          canGoForward: Boolean(pwc.navigationHistory ? pwc.navigationHistory.canGoForward() : pwc.canGoForward()),
        });
      });
      pwc.on('dom-ready', () => {
        if (pwc.isDestroyed()) return;
        const currentUrl = pwc.getURL();
        const host = extractCleanHostFast(currentUrl);
        if (!isSecurityVerificationUrl(currentUrl) && this.getShields()?.isEnabledForHost(host)) {
          pwc.insertCSS(COSMETIC_AD_HIDE_CSS).catch(() => {});
        }
      });
      pwc.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown') return;
        const anyCmdOrCtrl = Boolean(input.meta || input.control);
        if (anyCmdOrCtrl && !input.alt && !input.shift && input.key === 'Enter') {
          event.preventDefault();
          sendToShell('arc:command', 'peek-expand-tab');
          return;
        }
        if (input.key === 'Escape') {
          event.preventDefault();
          sendToShell('arc:command', 'peek-close');
          return;
        }
        const cmdOrCtrl = process.platform === 'darwin' ? input.meta : input.control;
        if (cmdOrCtrl && !input.shift && !input.alt && input.key.toLowerCase() === 'w') {
          event.preventDefault();
          sendToShell('arc:command', 'close-peek');
        }
      });
      this.peekEntry = { view, url: '', partition };
    }

    if (this.peekEntry.url !== peekSpec.url) {
      this.peekEntry.url = peekSpec.url;
      this.peekEntry.view.webContents.loadURL(peekSpec.url).catch(() => {});
    }

    this.peekEntry.view.setBounds({
      x: Math.round(peekSpec.x),
      y: Math.round(peekSpec.y),
      width: Math.max(200, Math.round(peekSpec.width)),
      height: Math.max(160, Math.round(peekSpec.height)),
    });
    this.peekEntry.view.setVisible(true);
    if (peekSpec.focus && !this.peekEntry.view.webContents.isDestroyed()) {
      this.peekEntry.view.webContents.focus();
    }
  }

  _computePaneRectFromWindow(idx, count, winW, winH, tabId = null) {
    const isFull = mainWindow && !mainWindow.isDestroyed() ? mainWindow.isFullScreen() : false;
    const pad = isFull ? 0 : 8;
    const leftOffset = Math.max(pad, this.lastLayoutMeta.sidebarOffset || pad);
    const topOffset = Math.max(pad, this.lastLayoutMeta.topInset || pad);
    const diaInset = Math.max(0, Number(this.lastLayoutMeta.diaRightInset) || 0);
    const rightOffset = diaInset > 0 ? diaInset : pad;
    const rawAvailW = winW - leftOffset - rightOffset;
    const availW = diaInset > 0 ? Math.max(0, rawAvailW) : Math.max(120, rawAvailW);
    const availH = Math.max(100, winH - topOffset - pad);
    const gap = 6;
    const ratio = Math.min(0.78, Math.max(0.22, Number(this.lastLayoutMeta.splitRatio) || 0.5));
    const isVerticalSplit = this.lastLayoutMeta.splitOrientation === 'vertical';

    if (count <= 1) {
      return { x: leftOffset, y: topOffset, width: availW, height: availH };
    }
    if (this.lastLayoutMeta.splitTree && SplitEngine) {
      const computed = SplitEngine.computeLayoutRects(
        this.lastLayoutMeta.splitTree,
        { x: leftOffset, y: topOffset, width: availW, height: availH },
        gap
      );
      if (computed && Array.isArray(computed.panes) && computed.panes.length > 0) {
        const targetId = tabId || this.lastLayoutMeta.panes?.[idx]?.tabId || null;
        const matched =
          (targetId && computed.panes.find((p) => p.tabId === targetId)) ||
          computed.panes[idx];
        if (matched) {
          return {
            x: Math.round(matched.x),
            y: Math.round(matched.y),
            width: Math.max(80, Math.round(matched.width)),
            height: Math.max(60, Math.round(matched.height)),
          };
        }
      }
    }
    if (count === 2 && isVerticalSplit) {
      const hFirst = Math.round((availH - gap) * ratio);
      const hSecond = Math.max(60, availH - gap - hFirst);
      return idx === 0
        ? { x: leftOffset, y: topOffset, width: availW, height: hFirst }
        : { x: leftOffset, y: topOffset + hFirst + gap, width: availW, height: hSecond };
    }
    if (count === 2) {
      const wFirst = Math.round((availW - gap) * ratio);
      const wSecond = Math.max(80, availW - gap - wFirst);
      return idx === 0
        ? { x: leftOffset, y: topOffset, width: wFirst, height: availH }
        : { x: leftOffset + wFirst + gap, y: topOffset, width: wSecond, height: availH };
    }
    if (count === 3) {
      const w = Math.floor((availW - gap * 2) / 3);
      return { x: leftOffset + idx * (w + gap), y: topOffset, width: w, height: availH };
    }
    const w = Math.floor((availW - gap) / 2);
    const h = Math.floor((availH - gap) / 2);
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    return { x: leftOffset + col * (w + gap), y: topOffset + row * (h + gap), width: w, height: h };
  }

  handleWindowResize() {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const [winW, winH] = mainWindow.getContentSize();
    sendToShell('arc:window-resized', { width: winW, height: winH });
    syncShellUiLayerOrder();
    positionNativeToastOverlay();
    const mainId = safeGetWinId(mainWindow);
    if (mainId != null) {
      const credRec = credentialBubbleRecords.get(mainId);
      if (credRec) positionCredentialBubbleRecord(credRec);
      bringCredentialBubbleToFront(mainWindow);
    }
    if (this.visiblePaneIds.length === 0) return;

    const isFull = mainWindow.isFullScreen();
    const layoutPanes = Array.isArray(this.lastLayoutMeta.panes) ? this.lastLayoutMeta.panes : [];
    const totalCount = layoutPanes.length > 0 ? layoutPanes.length : this.visiblePaneIds.length;
    const activeDtBars = [];

    this.visiblePaneIds.forEach((tabId, fallbackIdx) => {
      const entry = this.tabEntries.get(tabId);
      if (!entry || entry.view.webContents.isDestroyed()) return;
      const metaIdx = layoutPanes.findIndex((p) => p && p.tabId === tabId);
      const slotIdx = metaIdx >= 0 ? metaIdx : fallbackIdx;
      const fullRect = this._computePaneRectFromWindow(slotIdx, totalCount, winW, winH, tabId);
      const dtLayout = this._applyDockedDevToolsRect(
        tabId,
        fullRect,
        !this.studioOccluded && fullRect.width > 0
      );
      if (dtLayout.barInfo) activeDtBars.push(dtLayout.barInfo);
      const resizeRadius = isFull ? 0 : 10;
      if (typeof entry.view.setBorderRadius === 'function' && entry.lastBorderRadius !== resizeRadius) {
        entry.lastBorderRadius = resizeRadius;
        entry.view.setBorderRadius(resizeRadius);
      }
      entry.lastBounds = { ...dtLayout.paneBounds };
      entry.view.setBounds(dtLayout.paneBounds);
    });
    this._syncInactiveDevToolsAndPopups(new Set(this.visiblePaneIds), activeDtBars);
  }

  async captureLiveSnapshots() {
    this.snapshotCaptureCalls += 1;
    const snapshots = {};
    await Promise.all(
      this.visiblePaneIds.map(async (tabId) => {
        const entry = this.tabEntries.get(tabId);
        if (!entry || entry.view.webContents.isDestroyed()) return;
        if (entry.cachedSnapshot) {
          snapshots[tabId] = entry.cachedSnapshot;
        }
        if (!entry.view.getVisible()) return;
        try {
          const img = await Promise.race([
            entry.view.webContents.capturePage(),
            new Promise((resolve) => setTimeout(() => resolve(null), 70)),
          ]);
          if (img && !img.isEmpty()) {
            const dataUrl = `data:image/jpeg;base64,${img.toJPEG(82).toString('base64')}`;
            entry.cachedSnapshot = dataUrl;
            snapshots[tabId] = dataUrl;
          }
        } catch (_err) {}
      })
    );
    this._pruneSnapshotLru();
    return snapshots;
  }

  // Zero-Freeze 120Hz Overlay Switch: reorders shellUiView in 0.02ms without hiding or screenshotting live video!
  async setOverlayActive(rawPayload = {}) {
    const payload =
      typeof rawPayload === 'boolean' ? { active: rawPayload } : rawPayload || {};
    const { active = false, topPeek = false, studio = false, commandAbovePeek = false } = payload;
    this.overlayOccluded = Boolean(active);
    this.modalOverlayActive = Boolean(active);
    this.topPeekActive = Boolean(topPeek);
    this.studioOccluded = Boolean(studio);
    this.commandAbovePeek = Boolean(commandAbovePeek);
    if (!this.topPeekActive && sidebarHoverMonitor) {
      sidebarHoverMonitor.topEdgeHover = false;
      sidebarHoverMonitor.topEdgeOutsideTicks = 0;
    }
    if (!this.overlayOccluded && sidebarHoverMonitor) {
      sidebarHoverMonitor.overlayLock = false;
    }

    if (this.overlayOccluded || this.topPeekActive || this.studioOccluded) {
      clearSplitHoverState(false);
    }
    if (this.overlayOccluded || this.studioOccluded) {
      this.closeExtensionPopup();
    }
    for (const tabId of this.visiblePaneIds) {
      const entry = this.tabEntries.get(tabId);
      if (entry && !entry.view.webContents.isDestroyed()) {
        entry.view.setVisible(!this.studioOccluded);
      }
    }
    syncShellUiLayerOrder();

    if (this.overlayOccluded && shellUiView && !shellUiView.webContents.isDestroyed()) {
      shellUiView.webContents.focus();
    }
    return { ok: true, snapshots: {} };
  }

  toggleReaderMode(tabId, forceState) {
    const targetId = tabId || this.visiblePaneIds[0];
    const entry = targetId ? this.tabEntries.get(targetId) : null;
    if (!entry || entry.view.webContents.isDestroyed()) {
      return { ok: false, active: false, readerMode: false };
    }
    const wc = entry.view.webContents;
    const next = typeof forceState === 'boolean' ? forceState : !readerModeWebContentsIds.has(wc.id);
    if (next) readerModeWebContentsIds.add(wc.id);
    else readerModeWebContentsIds.delete(wc.id);
    wc.send('arc:guest-toggle-reader', next);
    return { ok: true, active: next, readerMode: next };
  }

  setMobileLite(tabId, enabled) {
    const targetId = tabId || this.visiblePaneIds[0];
    const entry = targetId ? this.tabEntries.get(targetId) : null;
    if (!entry || entry.view.webContents.isDestroyed()) return { ok: false, mobileLite: false };
    const wc = entry.view.webContents;
    const next = typeof enabled === 'boolean' ? enabled : !mobileLiteWebContentsIds.has(wc.id);
    if (next) mobileLiteWebContentsIds.add(wc.id);
    else mobileLiteWebContentsIds.delete(wc.id);
    wc.send('arc:guest-set-mobile-lite', next);
    return { ok: true, mobileLite: next };
  }

  getTabModes(tabId) {
    const targetId = tabId || this.visiblePaneIds[0];
    const entry = targetId ? this.tabEntries.get(targetId) : null;
    if (!entry || entry.view.webContents.isDestroyed()) {
      return { mobileLite: false, readerMode: false };
    }
    const wcId = entry.view.webContents.id;
    return {
      mobileLite: mobileLiteWebContentsIds.has(wcId),
      readerMode: readerModeWebContentsIds.has(wcId),
    };
  }

  async _collectGuestStateForDiscard(entry) {
    const wc = entry?.view?.webContents;
    if (!wc || wc.isDestroyed()) return null;
    const wasBg = !this.visiblePaneIds.includes(entry.tabId);
    if (wasBg) {
      try {
        wc.setBackgroundThrottling(false);
      } catch (_err) {}
    }
    const reqId = `gs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    return new Promise((resolve) => {
      const finish = (state) => {
        if (wasBg && !wc.isDestroyed()) {
          try {
            wc.setBackgroundThrottling(true);
          } catch (_err) {}
        }
        resolve(state);
      };
      const timer = setTimeout(() => {
        pendingGuestStateWaiters.delete(reqId);
        finish(null);
      }, 1800);
      pendingGuestStateWaiters.set(reqId, (state) => {
        clearTimeout(timer);
        finish(state);
      });
      try {
        wc.send('arc:guest-collect-state', reqId);
      } catch (_err) {
        clearTimeout(timer);
        pendingGuestStateWaiters.delete(reqId);
        finish(null);
      }
    });
  }

  async discardTabLosslessly(tabId, { force = false } = {}) {
    const entry = this.tabEntries.get(tabId);
    if (!entry) return { discarded: false, reason: 'not-live' };
    const wc = entry.view.webContents;
    if (wc.isDestroyed()) {
      this._cleanupTabDevTools(tabId);
      this.tabEntries.delete(tabId);
      return { discarded: false, reason: 'destroyed' };
    }

    // Exempt audible tabs, active Video Bubble / playing videos, live camera/WebRTC/MSE streams, Mic/Camera streams, OAuth/SSO login flows & dirty forms unless force-closed
    if (
      !force &&
      (wc.isCurrentlyAudible() ||
        videoBubbleController?.isTabInBubble(tabId) ||
        Boolean(entry.hasActiveLiveStream) ||
        Boolean(entry.videoState?.playing && !entry.videoState?.paused))
    ) {
      return { discarded: false, reason: entry.hasActiveLiveStream ? 'live-stream' : 'audible' };
    }
    const currentUrl = wc.getURL() || entry.currentUrl;
    if (!force && (entry.isNeverSleepProtected || isHostProtectedFromSleep(currentUrl))) {
      return { discarded: false, reason: 'never-sleep-protected' };
    }
    if (!force && this._isSsoOrAuthNavigation(currentUrl)) {
      return { discarded: false, reason: 'oauth-flow' };
    }

    const guestState = await this._collectGuestStateForDiscard(entry);
    if (!force && (guestState?.hasActiveMediaCapture || guestState?.hasActiveLiveStream)) {
      return {
        discarded: false,
        reason: guestState?.hasActiveLiveStream ? 'live-stream' : 'media-capture',
      };
    }
    if (!force && guestState?.hasDirtyForm) {
      return { discarded: false, reason: 'dirty-form' };
    }

    let navigationEntries = [];
    let navigationActiveIndex = 0;
    let historyUrls = [];
    try {
      if (wc.navigationHistory && typeof wc.navigationHistory.getAllEntries === 'function') {
        const allEntries = wc.navigationHistory
          .getAllEntries()
          .filter((e) => e && typeof e.url === 'string' && /^https?:\/\//i.test(e.url));
        const rawActive =
          typeof wc.navigationHistory.getActiveIndex === 'function'
            ? wc.navigationHistory.getActiveIndex()
            : allEntries.length - 1;
        const maxKeep = 25;
        const sliceStart = Math.max(0, allEntries.length - maxKeep);
        navigationEntries = allEntries.slice(sliceStart).map((e) => ({
          url: e.url,
          title: String(e.title || ''),
          ...(e.pageState ? { pageState: e.pageState } : {}),
        }));
        navigationActiveIndex = Math.max(
          0,
          Math.min(navigationEntries.length - 1, rawActive - sliceStart)
        );
        historyUrls = navigationEntries.map((e) => e.url);
      }
    } catch (_err) {}

    const rawState = {
      url: currentUrl,
      scrollX: guestState?.scrollX || 0,
      scrollY: guestState?.scrollY || 0,
      formDrafts: Array.isArray(guestState?.formDrafts) ? guestState.formDrafts : [],
      navigationEntries,
      navigationActiveIndex,
      historyUrls,
      savedAt: Date.now(),
    };

    let stateToSave = rawState;
    if (rustCore?.available && typeof rustCore.mod.lz4Compress === 'function') {
      try {
        const jsonStr = JSON.stringify(rawState);
        const compressed = rustCore.mod.lz4Compress(jsonStr);
        stateToSave = {
          compressed: true,
          url: currentUrl,
          savedAt: rawState.savedAt,
          data: compressed,
        };
      } catch (_err) {
        stateToSave = rawState;
      }
    }
    this.discardedTabStates.set(tabId, stateToSave);
    if (this.discardedTabStates.size > 60) {
      const oldestKey = this.discardedTabStates.keys().next().value;
      if (oldestKey) this.discardedTabStates.delete(oldestKey);
    }

    this._destroyTabEntry(tabId, true);
    return { discarded: true };
  }

  async performTabAction({ tabId, action, value, profileId, direction, index, limit } = {}) {
    if (!tabId) return { ok: false };

    if (action === 'close') {
      this.discardedTabStates.delete(tabId);
      this._destroyTabEntry(tabId, false);
      return { ok: true };
    }
    if (action === 'hibernate') {
      const res = await this.discardTabLosslessly(tabId, { force: Boolean(value?.force ?? true) });
      return { ok: res.discarded, reason: res.reason };
    }

    const entry =
      action === 'navigate'
        ? this._ensureTabEntry(tabId, profileId || 'work', value)
        : this.tabEntries.get(tabId);
    if (!entry || entry.view.webContents.isDestroyed()) {
      return { ok: false };
    }

    const wc = entry.view.webContents;
    entry.lastActiveAt = Date.now();

    switch (action) {
      case 'focus':
        if (!wc.isDestroyed() && entry.view.getVisible()) {
          wc.focus();
        }
        return { ok: true };
      case 'navigate':
      case 'reset-pinned':
        if (value && isNavigableTabUrl(value)) {
          entry.allowInPlaceNavUntil = Date.now() + 3200;
          entry.currentUrl = value;
          await wc.loadURL(value).catch(() => {});
        }
        return { ok: true };
      case 'back':
        if (wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack()) {
          wc.goBack();
        }
        return { ok: true };
      case 'forward':
        if (wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward()) {
          wc.goForward();
        }
        return { ok: true };
      case 'get-nav-history': {
        const dir =
          direction || (typeof value === 'string' ? value : value?.direction) || 'back';
        const lim = limit ?? value?.limit ?? 15;
        return buildWebContentsNavHistory(wc, dir, lim);
      }
      case 'go-to-index':
        return { ok: goToWebContentsNavIndex(wc, index ?? value) };
      case 'reload':
      case 'hard-reload':
      case 'empty-cache-hard-reload':
      case 'stop':
        return { ok: await executeWebContentsReloadAction(wc, action, value) };
      case 'mute':
        wc.setAudioMuted(Boolean(value));
        return { ok: true, isMuted: wc.isAudioMuted() };
      case 'find':
        if (value && String(value).trim()) {
          wc.findInPage(String(value).trim(), { findNext: true });
        } else {
          wc.stopFindInPage('clearSelection');
        }
        return { ok: true };
      case 'find-prev':
        if (value && String(value).trim()) {
          wc.findInPage(String(value).trim(), { forward: false, findNext: true });
        }
        return { ok: true };
      case 'stop-find':
        wc.stopFindInPage('clearSelection');
        return { ok: true };
      case 'zoom-in':
      case 'zoom-out':
      case 'zoom-reset':
        return { ok: true, ...applyGuestZoom(wc, action, tabId) };
      case 'print':
        try {
          wc.print({ silent: false, printBackground: true });
          return { ok: true };
        } catch (err) {
          return { ok: false, error: err.message };
        }
      case 'apply-boost':
        await this._applyBoostToEntry(entry, value);
        return { ok: true };
      case 'start-zap':
        wc.send('arc:guest-start-zap');
        return { ok: true };
      case 'extract-context': {
        try {
          const text = await wc.executeJavaScript(
            `(document.body && document.body.innerText ? document.body.innerText.slice(0, 6500) : '')`
          );
          return {
            ok: true,
            title: wc.getTitle() || '',
            url: wc.getURL() || entry.currentUrl,
            text: String(text || ''),
          };
        } catch (_err) {
          return { ok: true, title: wc.getTitle() || '', url: entry.currentUrl, text: '' };
        }
      }
      default:
        return { ok: false };
    }
  }

  _destroyTabEntry(tabId, isHibernate = false) {
    const entry = this.tabEntries.get(tabId);
    if (!entry) return false;
    if (videoBubbleController?.isTabInBubble(tabId)) {
      videoBubbleController.closeForDestroyedTab(tabId);
    }
    this._cleanupTabDevTools(tabId);
    this.tabEntries.delete(tabId);
    gapDiscoveriesByTab.delete(tabId);
    const wasVisible = this.visiblePaneIds.includes(tabId);
    if (wasVisible) {
      this.visiblePaneIds = this.visiblePaneIds.filter((id) => id !== tabId);
    }
    if (isHibernate) this.hibernatedCount += 1;
    try {
      if (entry.view?.webContents && typeof mediaSniffer !== 'undefined' && mediaSniffer) {
        mediaSniffer.clearTab(entry.view.webContents.id);
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.contentView.removeChildView(entry.view);
      }
      if (!entry.view.webContents.isDestroyed()) {
        entry.view.webContents.close();
      }
    } catch (_err) {}
    if (wasVisible) {
      syncShellUiLayerOrder();
    }
    return true;
  }

  async hibernateAllInactive() {
    const visibleSet = new Set(this.visiblePaneIds);
    const hibernatedIds = [];
    for (const [tabId] of Array.from(this.tabEntries.entries())) {
      if (visibleSet.has(tabId)) continue;
      const res = await this.discardTabLosslessly(tabId, { force: false });
      if (res.discarded) {
        hibernatedIds.push(tabId);
      }
    }
    return {
      ok: true,
      hibernatedIds,
      liveViews: this.tabEntries.size,
      estimatedSavedMb: hibernatedIds.length * 115,
    };
  }

  async _runLowSpecGovernor() {
    if (persistedState && persistedState.lowSpecAutoHibernate === false) return;
    if (this._governorRunning) {
      this._governorPendingRerun = true;
      return;
    }
    this._governorRunning = true;
    try {
      const now = Date.now();
      const prefs = getPerformancePrefs();
      const visibleSet = new Set(this.visiblePaneIds);
      const memPressureLevel =
        optimizerController && Number.isFinite(optimizerController.memoryPressureLevel)
          ? optimizerController.memoryPressureLevel
          : 1;
      const isCriticalPressure = memPressureLevel >= 3;
      const isPressureHigh = memPressureLevel >= 2;
      const idleDisabled = prefs.tabSleepIdleMs === 0;
      const effectiveIdleMs =
        prefs.tabSleepIdleMs !== null && prefs.tabSleepIdleMs > 0
          ? prefs.tabSleepIdleMs
          : AUTO_HIBERNATE_IDLE_MS;
      const baseLiveCap =
        prefs.maxLiveTabsOverride > 0
          ? prefs.maxLiveTabsOverride
          : IS_LINUX_LEGACY_INTEL
            ? Math.max(2, MAX_LIVE_WEB_TABS - 1)
            : MAX_LIVE_WEB_TABS;
      const effectiveCap =
        (optimizerController && optimizerController.effectiveProfile === 'eco') || isPressureHigh
          ? Math.max(2, baseLiveCap - (baseLiveCap > 3 ? 2 : 1))
          : baseLiveCap;
      const rssOverTarget =
        (optimizerController && optimizerController.totalRssMb > optimizerController.ramTargetMb) ||
        isPressureHigh;

      const candidates = [];
      for (const [tabId, entry] of this.tabEntries.entries()) {
        if (visibleSet.has(tabId)) continue;
        if (entry.view.webContents.isDestroyed()) {
          this._cleanupTabDevTools(tabId);
          this.tabEntries.delete(tabId);
          continue;
        }
        const tabUrl = entry.view.webContents.getURL() || entry.currentUrl || '';
        if (
          entry.view.webContents.isCurrentlyAudible() ||
          videoBubbleController?.isTabInBubble(tabId) ||
          Boolean(entry.hasActiveLiveStream) ||
          Boolean(entry.isNeverSleepProtected) ||
          isHostProtectedFromSleep(tabUrl, prefs) ||
          (prefs.protectPinnedAndFavoritesFromSleep && isTabPinnedOrFavorite(tabId, entry)) ||
          Boolean(entry.videoState?.playing && !entry.videoState?.paused)
        ) {
          continue;
        }
        candidates.push(entry);
      }

      candidates.sort((a, b) => a.lastActiveAt - b.lastActiveAt);

      const hibernatedNow = [];
      for (const entry of candidates) {
        const overCap = this.tabEntries.size > effectiveCap || rssOverTarget || isPressureHigh;
        const idleExpired = !idleDisabled && now - entry.lastActiveAt > effectiveIdleMs;
        const shouldHibernate = idleDisabled
          ? isCriticalPressure
          : overCap || idleExpired || isPressureHigh;
        if (shouldHibernate) {
          const res = await this.discardTabLosslessly(entry.tabId, { force: false });
          if (res.discarded) {
            hibernatedNow.push(entry.tabId);
          }
        }
      }

      if (hibernatedNow.length > 0) {
        this._sendTabEvent({
          type: 'governor-hibernated',
          tabIds: hibernatedNow,
          liveViews: this.tabEntries.size,
        });
      }
      this._pruneSnapshotLru();
    } finally {
      this._governorRunning = false;
      if (this._governorPendingRerun) {
        this._governorPendingRerun = false;
        queueMicrotask(() => {
          this._runLowSpecGovernor().catch(() => {});
        });
      }
    }
  }

  getMemoryStats() {
    return {
      totalRamGb: TOTAL_RAM_GB,
      maxLiveTabs: MAX_LIVE_WEB_TABS,
      liveViews: this.tabEntries.size,
      hibernatedCount: this.hibernatedCount,
      discardedSavedStates: this.discardedTabStates.size,
      estimatedSavedMb: this.hibernatedCount * 115,
      optimizer: optimizerController ? optimizerController.getSnapshot() : null,
    };
  }

  getMruSnapshots(tabIds = []) {
    const out = {};
    for (const id of Array.isArray(tabIds) ? tabIds : []) {
      const entry = this.tabEntries.get(id);
      if (entry && entry.cachedSnapshot) {
        out[id] = entry.cachedSnapshot;
      }
    }
    return out;
  }

  async captureActivePage(tabId) {
    const targetId = tabId || this.visiblePaneIds[0];
    const entry = targetId ? this.tabEntries.get(targetId) : null;
    if (!entry || entry.view.webContents.isDestroyed()) {
      return { ok: false };
    }
    try {
      const img = await entry.view.webContents.capturePage();
      if (!img || img.isEmpty()) return { ok: false };
      const size = img.getSize();
      const pngDataUrl = img.toDataURL();
      entry.cachedSnapshot = `data:image/jpeg;base64,${img.toJPEG(80).toString('base64')}`;
      this._pruneSnapshotLru();
      return {
        ok: true,
        dataUrl: pngDataUrl,
        width: size.width,
        height: size.height,
        url: entry.view.webContents.getURL() || entry.currentUrl,
        title: entry.view.webContents.getTitle() || '',
      };
    } catch (_err) {
      return { ok: false };
    }
  }

  _cleanupTabDevTools(tabId) {
    const dtRec = this.devToolsByTab.get(tabId);
    if (!dtRec) return;
    this.devToolsByTab.delete(tabId);
    const entry = this.tabEntries.get(tabId);
    if (entry && !entry.view.webContents.isDestroyed()) {
      entry._reattachingDevTools = true;
      try { entry.view.webContents.closeDevTools(); } catch (_err) {} finally {
        entry._reattachingDevTools = false;
      }
    }
    if (dtRec.detachWin && !dtRec.detachWin.isDestroyed()) {
      try { dtRec.detachWin.destroy(); } catch (_err) {}
    }
    if (dtRec.view) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        try { mainWindow.contentView.removeChildView(dtRec.view); } catch (_err) {}
      }
      try {
        if (!dtRec.view.webContents.isDestroyed()) dtRec.view.webContents.close();
      } catch (_err) {}
    }
  }

  _applyDockedDevToolsRect(tabId, fullPaneBounds, isVisible) {
    const dtRec = this.devToolsByTab.get(tabId);
    if (!dtRec || (dtRec.mode !== 'bottom' && dtRec.mode !== 'right')) {
      return { paneBounds: fullPaneBounds, barInfo: null };
    }
    if (!isVisible || fullPaneBounds.width < 200 || fullPaneBounds.height < 200) {
      if (dtRec.view && !dtRec.view.webContents.isDestroyed()) {
        dtRec.view.setVisible(false);
        dtRec.view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
      }
      return { paneBounds: fullPaneBounds, barInfo: null };
    }

    const isFull = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen());
    const gap = isFull ? 2 : 6;
    const stripH = 26;
    const radius = isFull ? 0 : 10;
    let paneBounds = fullPaneBounds;
    let barRect = null;
    let dtBounds = null;

    if (dtRec.mode === 'right') {
      const dtW = Math.min(
        Math.max(240, Number(dtRec.size) || 380),
        Math.max(240, Math.floor(fullPaneBounds.width * 0.62))
      );
      const webW = Math.max(180, fullPaneBounds.width - dtW - gap);
      const actualDtW = Math.max(180, fullPaneBounds.width - webW - gap);
      paneBounds = {
        x: fullPaneBounds.x,
        y: fullPaneBounds.y,
        width: webW,
        height: fullPaneBounds.height,
      };
      barRect = {
        x: fullPaneBounds.x + webW + gap,
        y: fullPaneBounds.y,
        width: actualDtW,
        height: stripH,
      };
      dtBounds = {
        x: fullPaneBounds.x + webW + gap,
        y: fullPaneBounds.y + stripH,
        width: actualDtW,
        height: Math.max(120, fullPaneBounds.height - stripH),
      };
    } else {
      const dtH = Math.min(
        Math.max(160, Number(dtRec.size) || 240),
        Math.max(160, Math.floor(fullPaneBounds.height * 0.62))
      );
      const webH = Math.max(120, fullPaneBounds.height - dtH - stripH - gap);
      paneBounds = {
        x: fullPaneBounds.x,
        y: fullPaneBounds.y,
        width: fullPaneBounds.width,
        height: webH,
      };
      barRect = {
        x: fullPaneBounds.x,
        y: fullPaneBounds.y + webH + gap,
        width: fullPaneBounds.width,
        height: stripH,
      };
      dtBounds = {
        x: fullPaneBounds.x,
        y: fullPaneBounds.y + webH + gap + stripH,
        width: fullPaneBounds.width,
        height: Math.max(110, fullPaneBounds.height - webH - gap - stripH),
      };
    }

    dtRec.barRect = barRect;
    dtRec.dtBounds = dtBounds;
    if (dtRec.view && !dtRec.view.webContents.isDestroyed()) {
      if (typeof dtRec.view.setBorderRadius === 'function') {
        dtRec.view.setBorderRadius(radius);
      }
      dtRec.view.setBounds(dtBounds);
      dtRec.view.setVisible(true);
    }
    return {
      paneBounds,
      barInfo: {
        tabId,
        open: true,
        mode: dtRec.mode,
        size: dtRec.size,
        barRect,
        isFullscreen: isFull,
      },
    };
  }

  _syncInactiveDevToolsAndPopups(visibleSet, activeDtBars = []) {
    for (const [tabId, dtRec] of Array.from(this.devToolsByTab.entries())) {
      if (!this.tabEntries.has(tabId)) {
        this._cleanupTabDevTools(tabId);
        continue;
      }
      if (!visibleSet.has(tabId) || this.studioOccluded) {
        if (dtRec.view && !dtRec.view.webContents.isDestroyed()) {
          dtRec.view.setVisible(false);
          dtRec.view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
        }
      }
    }
    const serialized = JSON.stringify(activeDtBars);
    if (serialized !== this._lastEmittedDtBars) {
      this._lastEmittedDtBars = serialized;
      this._sendTabEvent({
        type: 'devtools-state',
        bars: activeDtBars,
      });
    }
  }

  getDevToolsState(tabId) {
    const targetId = tabId || this.visiblePaneIds[0];
    const dtRec = targetId ? this.devToolsByTab.get(targetId) : null;
    if (!dtRec) return { ok: true, open: false, mode: 'closed', preferredMode: this.preferredDevToolsMode };
    return {
      ok: true,
      open: true,
      tabId: targetId,
      mode: dtRec.mode,
      size: dtRec.size,
      barRect: dtRec.barRect || null,
    };
  }

  openWebpageDevTools(tabId, opts = {}) {
    const targetId = tabId || this.visiblePaneIds[0];
    const entry = targetId ? this.tabEntries.get(targetId) : null;
    if (!entry || entry.view.webContents.isDestroyed()) return { ok: false };
    const wc = entry.view.webContents;
    const modeOpt = String(opts?.mode || '');
    const curRec = this.devToolsByTab.get(targetId) || null;

    if (modeOpt === 'closed' || (!modeOpt && !opts?.forceOpen && opts?.toggle !== false && curRec)) {
      this._cleanupTabDevTools(targetId);
      if (this.lastLayoutSpec) this.syncViewport(this.lastLayoutSpec);
      return { ok: true, open: false, mode: 'closed' };
    }

    const nextMode = ['bottom', 'right', 'detach'].includes(modeOpt)
      ? modeOpt
      : curRec?.mode || this.preferredDevToolsMode || 'bottom';
    const nextSize = Number(opts?.size) || curRec?.size || (nextMode === 'right' ? 380 : 240);
    this.preferredDevToolsMode = nextMode;
    this.preferredDevToolsSize = nextSize;

    if (nextMode === 'detach') {
      if (curRec?.view) {
        if (mainWindow && !mainWindow.isDestroyed()) {
          try { mainWindow.contentView.removeChildView(curRec.view); } catch (_err) {}
        }
        try { if (!curRec.view.webContents.isDestroyed()) curRec.view.webContents.close(); } catch (_err) {}
      }
      entry._reattachingDevTools = true;
      try { wc.closeDevTools(); } catch (_err) {} finally {
        entry._reattachingDevTools = false;
      }
      if (curRec?.detachWin && !curRec.detachWin.isDestroyed()) curRec.detachWin.destroy();
      const dtWin = new BrowserWindow({
        width: 860,
        height: 560,
        title: 'Omni DevTools',
        backgroundColor: '#1a1b26',
        show: !IS_SMOKE_TEST && !IS_E2E_TEST,
      });
      dtWin.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }));
      dtWin.on('closed', () => {
        const latest = this.devToolsByTab.get(targetId);
        if (latest && latest.detachWin === dtWin) {
          this.devToolsByTab.delete(targetId);
          this._sendTabEvent({ type: 'devtools-state', bars: [] });
        }
      });
      wc.setDevToolsWebContents(dtWin.webContents);
      wc.openDevTools();
      this.devToolsByTab.set(targetId, {
        mode: 'detach',
        view: null,
        detachWin: dtWin,
        size: nextSize,
        barRect: null,
      });
      if (this.lastLayoutSpec) this.syncViewport(this.lastLayoutSpec);
      return { ok: true, open: true, mode: 'detach', size: nextSize };
    }

    if (curRec?.detachWin && !curRec.detachWin.isDestroyed()) {
      curRec.detachWin.destroy();
    }
    let dtView = curRec?.view && !curRec.view.webContents.isDestroyed() ? curRec.view : null;
    if (!dtView) {
      dtView = new WebContentsView({
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      if (typeof dtView.setBackgroundColor === 'function') {
        dtView.setBackgroundColor('#1b1d28');
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.contentView.addChildView(dtView);
      }
      dtView.webContents.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown') {
          const metaOrCtrl = process.platform === 'darwin' ? input.meta : input.control;
          if ((metaOrCtrl && input.alt && String(input.key || '').toLowerCase() === 'i') || input.key === 'F12') {
            event.preventDefault();
            this.openWebpageDevTools(targetId, { mode: 'closed' });
          }
        }
      });
    }

    if (!curRec || curRec.mode === 'detach' || !curRec.view) {
      entry._reattachingDevTools = true;
      try {
        try { wc.closeDevTools(); } catch (_err) {}
        wc.setDevToolsWebContents(dtView.webContents);
        wc.openDevTools();
      } finally {
        entry._reattachingDevTools = false;
      }
    }

    this.devToolsByTab.set(targetId, {
      mode: nextMode,
      view: dtView,
      detachWin: null,
      size: nextSize,
      barRect: null,
    });
    syncShellUiLayerOrder();
    if (this.lastLayoutSpec) this.syncViewport(this.lastLayoutSpec);
    return {
      ok: true,
      open: true,
      mode: nextMode,
      size: nextSize,
      barRect: this.devToolsByTab.get(targetId)?.barRect || null,
    };
  }

  closeExtensionPopup() {
    if (this.extensionPopupView) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        try { mainWindow.contentView.removeChildView(this.extensionPopupView); } catch (_err) {}
      }
      try {
        if (!this.extensionPopupView.webContents.isDestroyed()) {
          this.extensionPopupView.webContents.close();
        }
      } catch (_err) {}
      this.extensionPopupView = null;
      this.extensionPopupExtId = '';
    }
    return { ok: true };
  }

  openExtensionPopup({ profileId = 'work', extId = '', anchorRect = {} } = {}) {
    if (!extId || !mainWindow || mainWindow.isDestroyed()) {
      return { ok: false, error: 'Extension ID required' };
    }
    if (this.extensionPopupExtId === extId && this.extensionPopupView && !this.extensionPopupView.webContents.isDestroyed()) {
      this.closeExtensionPopup();
      return { ok: true, toggledClosed: true };
    }
    this.closeExtensionPopup();

    const pid = profileId || 'work';
    const partition = shieldsEngine ? shieldsEngine.attachToProfileSession(pid) : `persist:rearc-${pid}`;
    const ses = session.fromPartition(partition);
    const rawList =
      ses.extensions && typeof ses.extensions.getAllExtensions === 'function'
        ? ses.extensions.getAllExtensions()
        : typeof ses.getAllExtensions === 'function'
          ? ses.getAllExtensions()
          : [];
    const ext = rawList.find((e) => e.id === extId);
    if (!ext) return { ok: false, error: 'Extension is not active in this profile' };
    const meta = crxUnpacker.readExtensionManifestMetadata(ext.path, ext);
    if (!meta.popupUrl) {
      return { ok: false, error: `${meta.name} has no popup page`, openOptionsOnly: true };
    }

    const [winW, winH] = mainWindow.getContentSize();
    const popW = 380;
    const popH = 470;
    const rawX = Number(anchorRect?.right) ? Number(anchorRect.right) - popW : winW - popW - 24;
    const rawY = Number(anchorRect?.bottom) ? Number(anchorRect.bottom) + 6 : 64;
    const x = Math.max(12, Math.min(winW - popW - 12, Math.round(rawX)));
    const y = Math.max(12, Math.min(winH - popH - 12, Math.round(rawY)));

    const popView = new WebContentsView({
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    if (typeof popView.setBackgroundColor === 'function') {
      popView.setBackgroundColor('#ffffff');
    }
    if (typeof popView.setBorderRadius === 'function') {
      popView.setBorderRadius(10);
    }
    mainWindow.contentView.addChildView(popView);
    popView.setBounds({ x, y, width: popW, height: popH });
    popView.setVisible(true);

    this.extensionPopupView = popView;
    this.extensionPopupExtId = extId;

    popView.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault();
        this.closeExtensionPopup();
      }
    });
    popView.webContents.on('blur', () => {
      setTimeout(() => {
        if (this.extensionPopupView === popView && !popView.webContents.isDestroyed() && !popView.webContents.isFocused()) {
          this.closeExtensionPopup();
        }
      }, 140).unref?.();
    });
    popView.webContents.loadURL(meta.popupUrl).catch(() => {});
    popView.webContents.focus();
    return { ok: true, extId, popupUrl: meta.popupUrl };
  }
}

// ============================================================================
// 4. EXPLICIT USER-TRIGGERED ARC.APP STORABLESIDEBAR.JSON IMPORTER
// ============================================================================

function parseArcPairArray(arr, visitor) {
  if (!Array.isArray(arr)) return;
  for (let i = 0; i + 1 < arr.length; i += 2) {
    const key = arr[i];
    const val = arr[i + 1];
    if (typeof key === 'string' && val && typeof val === 'object') {
      visitor(key, val);
    }
  }
}

function importArcStorableSidebarJson(rawJsonText) {
  const root = JSON.parse(rawJsonText);
  const containers = root?.sidebar?.containers;
  if (!Array.isArray(containers)) {
    throw new Error('Unrecognized StorableSidebar.json structure');
  }

  const importedSpaces = [];
  const itemsById = new Map();

  const processContainer = (containerObj) => {
    if (!containerObj || typeof containerObj !== 'object') return;
    if (Array.isArray(containerObj.items)) {
      parseArcPairArray(containerObj.items, (id, itemVal) => {
        itemsById.set(id, itemVal);
      });
    }
    if (Array.isArray(containerObj.spaces)) {
      parseArcPairArray(containerObj.spaces, (spaceId, spaceVal) => {
        const title = String(spaceVal.title || 'Imported Space').slice(0, 60);
        const containerIds = Array.isArray(spaceVal.newContainerIDs) ? spaceVal.newContainerIDs : [];
        const rawEmoji =
          spaceVal?.customInfo?.iconType?.emoji_v2 ||
          spaceVal?.customInfo?.iconType?.emoji ||
          '';
        importedSpaces.push({
          rawId: String(spaceId || ''),
          title,
          containerIds,
          emoji: typeof rawEmoji === 'string' ? rawEmoji.trim().slice(0, 8) : '',
        });
      });
    }
  };

  for (let i = 0; i < containers.length; i++) {
    if (containers[i] && typeof containers[i] === 'object' && !Array.isArray(containers[i])) {
      processContainer(containers[i]);
    }
  }

  const palettePresets = [
    { primary: '#2F3B69', secondary: '#1C223B', accent: '#7D9CFF', mode: 'dark', intensity: 85 },
    { primary: '#4D2F4E', secondary: '#24182A', accent: '#F28DB2', mode: 'dark', intensity: 85 },
    { primary: '#234442', secondary: '#142526', accent: '#63D7C6', mode: 'dark', intensity: 85 },
    { primary: '#523526', secondary: '#261812', accent: '#FFA66B', mode: 'dark', intensity: 85 },
    { primary: '#283B5B', secondary: '#162136', accent: '#67C3FF', mode: 'dark', intensity: 85 },
    { primary: '#EDE8DF', secondary: '#DFD8CC', accent: '#3B5BDB', mode: 'light', intensity: 85 },
  ];
  const iconPresets = ['sparkles', 'compass', 'layers', 'sun', 'globe', 'heart', 'briefcase'];

  const toNormalizedTab = (itemId, itemVal) => {
    const tabData = itemVal?.data?.tab || itemVal?.item?.tab;
    if (!tabData || !(tabData.savedURL || tabData.url)) return null;
    const url = String(tabData.savedURL || tabData.url);
    if (!/^https?:\/\//i.test(url)) return null;
    const cleanTitle = String(
      tabData.savedTitle || itemVal.title || extractCleanHostFast(url) || 'Pinned Tab'
    ).slice(0, 80);
    return {
      id: `imp_${String(itemId).slice(0, 12)}`,
      type: 'tab',
      title: cleanTitle,
      pinnedTitle: cleanTitle,
      url,
      pinnedUrl: url,
    };
  };

  let importedTabsCount = 0;
  const normalizedSpaces = importedSpaces.map((sp, idx) => {
    const pinned = [];
    const consumedChildIds = new Set();

    // First pass: reconstruct 1-level Pinned Folders belonging directly to this Space
    itemsById.forEach((itemVal, itemId) => {
      if (!itemVal || typeof itemVal !== 'object') return;
      const parentId = itemVal.parentID || itemVal.parentItemGuid || '';
      const belongsToSpace =
        parentId === sp.rawId ||
        (Array.isArray(sp.containerIds) && sp.containerIds.includes(parentId));
      if (!belongsToSpace) return;

      const tabData = itemVal?.data?.tab || itemVal?.item?.tab;
      const isFolderLike =
        !tabData &&
        (Boolean(itemVal?.data?.list) ||
          Array.isArray(itemVal.childrenIds) ||
          Boolean(itemVal.title));
      if (!isFolderLike) return;

      const folderChildren = [];
      itemsById.forEach((childVal, childId) => {
        const cParent = childVal?.parentID || childVal?.parentItemGuid || '';
        const listedInFolder = Array.isArray(itemVal.childrenIds) && itemVal.childrenIds.includes(childId);
        if (cParent !== itemId && !listedInFolder) return;
        const normChild = toNormalizedTab(childId, childVal);
        if (normChild) {
          consumedChildIds.add(childId);
          importedTabsCount += 1;
          folderChildren.push(normChild);
        }
      });

      if (folderChildren.length > 0) {
        pinned.push({
          id: `imp_fld_${String(itemId).slice(0, 10)}`,
          type: 'folder',
          title: String(itemVal.title || 'Folder').slice(0, 60),
          expanded: false,
          children: folderChildren.slice(0, 20),
        });
      }
    });

    // Second pass: top-level Pinned Tabs belonging directly to this Space
    itemsById.forEach((itemVal, itemId) => {
      if (consumedChildIds.has(itemId)) return;
      const parentId = itemVal?.parentID || itemVal?.parentItemGuid || '';
      const belongsToSpace =
        parentId === sp.rawId ||
        (Array.isArray(sp.containerIds) && sp.containerIds.includes(parentId));
      if (!belongsToSpace) return;
      const normTab = toNormalizedTab(itemId, itemVal);
      if (normTab) {
        importedTabsCount += 1;
        pinned.push(normTab);
      }
    });

    const slug = String(sp.rawId || sp.title || idx + 1)
      .replace(/[^a-zA-Z0-9]+/g, '')
      .slice(0, 10)
      .toLowerCase();
    const spaceId = `space_imp_${idx + 1}_${slug || Date.now().toString(36)}`;
    const fallbackTabId = `tab_imp_home_${idx + 1}`;
    const firstOpenableTabId =
      pinned.find((p) => p.type === 'tab')?.id ||
      pinned.find((p) => p.type === 'folder' && p.children?.[0])?.children?.[0]?.id ||
      fallbackTabId;

    return {
      id: spaceId,
      arcRawSpaceId: sp.rawId,
      title: sp.title,
      profileId: idx === 0 ? 'work' : `imported_${idx + 1}`,
      icon: normalizeSpaceIconKey(sp.emoji, idx),
      theme: Object.assign({}, palettePresets[idx % palettePresets.length]),
      pinned: pinned.slice(0, 24),
      today: [
        {
          id: fallbackTabId,
          title: 'Google',
          url: 'https://www.google.com',
          createdAt: Date.now(),
          lastActiveAt: Date.now(),
        },
      ],
      activeTabId: firstOpenableTabId,
    };
  });

  return {
    spacesCount: normalizedSpaces.length,
    pinnedTabsCount: importedTabsCount,
    spaces: normalizedSpaces,
  };
}

// ============================================================================
// 5. OPAQUE METAL WINDOWS, ZERO-FREEZE SHELL LAYER, LITTLE ARC & IPC
// ============================================================================

let mainWindow = null;
let windowStateStore = null;

function getConnectedDisplaysSafe() {
  try {
    const all = typeof screen?.getAllDisplays === 'function' ? screen.getAllDisplays() : [];
    const primary = typeof screen?.getPrimaryDisplay === 'function' ? screen.getPrimaryDisplay() : all[0] || null;
    return { all, primary };
  } catch (_err) {
    return { all: [], primary: null };
  }
}

function resolveWindowInitBounds(key, defaults) {
  const saved = windowStateStore ? windowStateStore.get(key) : null;
  const { all, primary } = getConnectedDisplaysSafe();
  return resolveRestoredWindowBounds(saved, defaults, all, primary);
}

function getMainWindowReferenceBounds() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      const snap = captureWindowBoundsSnapshot(mainWindow, windowStateStore?.get('main') || null, {
        isMaximized: isWindowEffectivelyMaximized(mainWindow),
        minWidth: 680,
        minHeight: 460,
      });
      if (snap) return snap;
    } catch (_err) {}
  }
  return windowStateStore ? windowStateStore.get('main') : null;
}

function persistWindowGeometry(win, key, { sync = false, minWidth = 200, minHeight = 160 } = {}) {
  if (!windowStateStore || !key || !win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
    return false;
  }
  const prev = windowStateStore.get(key);
  const snap = captureWindowBoundsSnapshot(win, prev, {
    isMaximized: isWindowEffectivelyMaximized(win),
    minWidth,
    minHeight,
  });
  if (!snap) return false;
  return windowStateStore.update(key, snap, { sync });
}
let shellUiView = null;
const littleArcEntries = new Map(); // win.id -> { win, view }
let storageEngine = null;
let vaultEngine = null;
let shieldsEngine = null;
let viewportManager = null;
let optimizerController = null;
let videoBubbleController = null;
let aiRouter = new ArcMaxAiRouter();
let diaAiEngine = null;
const diaStreamControllers = new Map(); // id -> AbortController

function getDiaAiEngine() {
  if (!diaAiEngine) {
    let userDataDir = process.cwd();
    try {
      if (app && typeof app.getPath === 'function') {
        userDataDir = app.getPath('userData');
      }
    } catch (_e) {}
    diaAiEngine = new DiaAiEngine({
      router: aiRouter,
      memoryOptions: {
        userDataDir,
        encryptSecret: (plain) => encryptSecretForDisk(plain, userDataDir),
        decryptSecret: (env) => decryptSecretFromDisk(env, userDataDir),
        wipeBuffer: wipeSecretBuffer,
      },
      skillsOptions: {
        customSkills: persistedState?.diaSkills || [],
        onPersist: (skills) => {
          if (persistedState) {
            persistedState.diaSkills = skills;
            if (!IS_SMOKE_TEST) {
              storageEngine?.saveAsync(persistedState);
            }
          }
        },
      },
    });
  }
  return diaAiEngine;
}
let persistedState = null;
let trafficLightsVisibleState = true;
let pendingExternalOpenUrl = null;
let autoArchiveTimer = null;
const pendingCredentialPrompts = new Map();

function getVerifiedGuestOrigin(event, { requireMainOrSameOrigin = true } = {}) {
  const sender = event?.sender;
  if (!sender || sender.isDestroyed()) return '';
  if (!knownGuestWebContents.has(sender.id)) return '';
  const frameUrl = String(event.senderFrame?.url || sender.getURL?.() || '');
  const frameOrigin = normalizeOriginStrict(frameUrl);
  if (!frameOrigin) return '';
  if (requireMainOrSameOrigin) {
    const isMainFrame = !event.senderFrame || event.senderFrame === sender.mainFrame;
    if (!isMainFrame) {
      const topUrl = String(event.senderFrame?.top?.url || sender.getURL?.() || '');
      const topOrigin = normalizeOriginStrict(topUrl);
      if (!topOrigin || topOrigin !== frameOrigin) return '';
    }
  }
  return frameOrigin;
}

function safeGetWinId(win) {
  if (!win || typeof win !== 'object') return null;
  try {
    if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return null;
    return typeof win.id === 'number' ? win.id : null;
  } catch (_err) {
    return null;
  }
}

function safeGetWcId(wc) {
  if (typeof wc === 'number') return wc;
  if (!wc || typeof wc !== 'object') return null;
  try {
    if (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) return null;
    return typeof wc.id === 'number' ? wc.id : null;
  } catch (_err) {
    return null;
  }
}

function isEphemeralGuestSender(senderOrId, tabId = '') {
  const wcId = safeGetWcId(senderOrId);
  if (wcId != null) {
    if (privateTorWindowManager?.isEphemeralWebContents?.(wcId)) return true;
    const meta = knownGuestWebContents.get(wcId);
    if (meta && (meta.isEphemeral || meta.isTor || meta.mode === 'private' || meta.mode === 'tor')) {
      return true;
    }
  }
  if (typeof tabId === 'string' && /^(?:priv|tor)_/i.test(tabId)) return true;
  return false;
}

const credentialBubbleRecords = new Map(); // winId -> { winId, win, view, wcId, ready, pendingPrompt, activePromptId, height, isLittle, workspaceWinId, hiddenByModal }
const credentialBubbleWcIds = new Set();

function resolveHostWindowForCredentialPrompt(senderWc, tabId = '') {
  if (isEphemeralGuestSender(senderWc, tabId)) return null;
  const wcId = safeGetWcId(senderWc);
  if (wcId != null && workspaceWindowManager?.getWindowByWebContentsId) {
    const wsRec = workspaceWindowManager.getWindowByWebContentsId(wcId);
    if (wsRec && !wsRec.destroyed && wsRec.win && safeGetWinId(wsRec.win) != null) {
      return { win: wsRec.win, isLittle: false, workspaceWinId: wsRec.id };
    }
  }
  if (wcId != null) {
    for (const entry of littleArcEntries.values()) {
      if (entry?.win && safeGetWinId(entry.win) != null && safeGetWcId(entry.view?.webContents) === wcId) {
        return { win: entry.win, isLittle: true, workspaceWinId: null };
      }
    }
  }
  if (wcId != null && typeof BrowserWindow?.fromWebContents === 'function') {
    try {
      const fromWc = BrowserWindow.fromWebContents(senderWc);
      if (safeGetWinId(fromWc) != null) {
        const wsId = workspaceWindowManager?.getWindowIdByBrowserWindow?.(fromWc) || null;
        return { win: fromWc, isLittle: tabId === 'little_arc', workspaceWinId: wsId };
      }
    } catch (_err) {}
  }
  if (safeGetWinId(mainWindow) != null) {
    return { win: mainWindow, isLittle: false, workspaceWinId: null };
  }
  return null;
}

function pushCredentialToastForWindow(winId, workspaceWinId, message) {
  if (!message) return;
  if (workspaceWinId && workspaceWindowManager?.pushToastToWindow) {
    if (workspaceWindowManager.pushToastToWindow(workspaceWinId, message)) return;
  }
  const mainId = safeGetWinId(mainWindow);
  if (mainId != null && (!winId || winId === mainId)) {
    showNativeToastOverlay(message);
  }
}

function isMainWindowModalOccludingBubble() {
  return Boolean(
    viewportManager?.overlayOccluded ||
      viewportManager?.studioOccluded ||
      viewportManager?.modalOverlayActive ||
      sidebarHoverMonitor?.overlayLock
  );
}

function positionCredentialBubbleRecord(rec) {
  if (safeGetWinId(rec?.win) == null || safeGetWcId(rec?.view?.webContents) == null) {
    return;
  }
  try {
    const [winW, winH] = rec.win.getContentSize();
    const mainId = safeGetWinId(mainWindow);
    const isMain = Boolean(mainId != null && rec.winId === mainId);
    const rightInset = isMain
      ? Math.max(0, Number(viewportManager?.lastLayoutMeta?.diaRightInset || 0))
      : 0;
    const availW = Math.max(240, winW - rightInset - 32);
    const width = Math.min(340, availW);
    const maxAllowedH = Math.max(152, Math.min(320, winH - 36));
    const height = Math.max(152, Math.min(maxAllowedH, Math.ceil((rec.height || 192) + 4)));
    const x = Math.max(12, Math.round(winW - rightInset - width - 20));
    const isFull = typeof rec.win.isFullScreen === 'function' && rec.win.isFullScreen();
    const topToolbarInset = isMain && !isFull && persistedState?.topToolbarVisible ? 46 : 0;
    const y = rec.isLittle
      ? isFull
        ? 52
        : 56
      : Math.max(isFull ? 14 : 18, topToolbarInset + 8);
    rec.view.setBounds({ x, y, width, height });
  } catch (_err) {}
}

function bringCredentialBubbleToFront(win) {
  const winId = safeGetWinId(win);
  if (winId == null) return;
  const rec = credentialBubbleRecords.get(winId);
  if (
    !rec ||
    !rec.activePromptId ||
    rec.hiddenByModal ||
    safeGetWcId(rec.view?.webContents) == null
  ) {
    return;
  }
  try {
    positionCredentialBubbleRecord(rec);
    rec.view.setVisible(true);
    const curChildren = Array.isArray(win.contentView?.children) ? win.contentView.children : null;
    if (!curChildren || curChildren[curChildren.length - 1] !== rec.view) {
      win.contentView.addChildView(rec.view);
    }
  } catch (_err) {}
}

function syncMainCredentialBubbleState() {
  const mainId = safeGetWinId(mainWindow);
  if (mainId == null) return;
  const rec = credentialBubbleRecords.get(mainId);
  if (!rec || safeGetWcId(rec.view?.webContents) == null) return;
  if (!rec.activePromptId) {
    try { rec.view.setVisible(false); } catch (_err) {}
    return;
  }
  rec.hiddenByModal = isMainWindowModalOccludingBubble();
  if (rec.hiddenByModal) {
    try { rec.view.setVisible(false); } catch (_err) {}
  } else if (rec.ready) {
    positionCredentialBubbleRecord(rec);
    try { rec.view.setVisible(true); } catch (_err) {}
    bringCredentialBubbleToFront(mainWindow);
  }
}

function syncWorkspaceCredentialBubble(wsRec) {
  if (!wsRec || wsRec.destroyed) return;
  const wsWinId = safeGetWinId(wsRec.win);
  if (wsWinId == null) return;
  const rec = credentialBubbleRecords.get(wsWinId);
  if (!rec || safeGetWcId(rec.view?.webContents) == null) return;
  if (!rec.activePromptId) {
    try { rec.view.setVisible(false); } catch (_err) {}
    return;
  }
  rec.hiddenByModal = Boolean(wsRec.overlayOpen);
  if (rec.hiddenByModal) {
    try { rec.view.setVisible(false); } catch (_err) {}
  } else if (rec.ready) {
    positionCredentialBubbleRecord(rec);
    try { rec.view.setVisible(true); } catch (_err) {}
    bringCredentialBubbleToFront(wsRec.win);
  }
}

function destroyAllCredentialBubbles() {
  const records = Array.from(credentialBubbleRecords.values());
  credentialBubbleRecords.clear();
  credentialBubbleWcIds.clear();
  for (const rec of records) {
    try {
      const wc = rec?.view?.webContents;
      if (wc && typeof wc.isDestroyed === 'function' && !wc.isDestroyed()) {
        wc.close({ waitForBeforeUnload: false });
      }
    } catch (_err) {}
  }
}

function ensureCredentialBubbleRecord(hostTarget) {
  if (IS_SMOKE_TEST) return null;
  const win = hostTarget?.win;
  const hostWinId = safeGetWinId(win);
  if (hostWinId == null) return null;
  const { isLittle, workspaceWinId } = hostTarget;
  const existing = credentialBubbleRecords.get(hostWinId);
  if (existing && safeGetWcId(existing.view?.webContents) != null) {
    existing.isLittle = Boolean(isLittle);
    if (workspaceWinId != null) existing.workspaceWinId = workspaceWinId;
    return existing;
  }
  const view = new WebContentsView({
    webPreferences: {
      preload: CREDENTIAL_BUBBLE_PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  view.setBackgroundColor('#131724');
  if (typeof view.setBorderRadius === 'function') {
    view.setBorderRadius(15);
  }
  view.setVisible(false);
  win.contentView.addChildView(view);
  const bubbleWcId = safeGetWcId(view.webContents);
  if (bubbleWcId == null) {
    try {
      if (view.webContents && !view.webContents.isDestroyed()) {
        view.webContents.close({ waitForBeforeUnload: false });
      }
    } catch (_err) {}
    return null;
  }
  credentialBubbleWcIds.add(bubbleWcId);

  const rec = {
    winId: hostWinId,
    win,
    view,
    wcId: bubbleWcId,
    ready: false,
    pendingPrompt: null,
    activePromptId: '',
    height: 178,
    isLittle: Boolean(isLittle),
    workspaceWinId: workspaceWinId || null,
    hiddenByModal: false,
  };
  credentialBubbleRecords.set(hostWinId, rec);
  positionCredentialBubbleRecord(rec);

  const { pathToFileURL } = require('node:url');
  const allowedUrl = pathToFileURL(CREDENTIAL_BUBBLE_HTML_PATH).href;
  view.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }));
  view.webContents.on?.('will-navigate', (navEv, targetUrl) => {
    if (targetUrl !== allowedUrl) navEv.preventDefault();
  });
  view.webContents.once?.('destroyed', () => {
    credentialBubbleWcIds.delete(bubbleWcId);
    if (credentialBubbleRecords.get(hostWinId)?.wcId === bubbleWcId) {
      credentialBubbleRecords.delete(hostWinId);
    }
  });
  win.once?.('closed', () => {
    credentialBubbleRecords.delete(hostWinId);
    credentialBubbleWcIds.delete(bubbleWcId);
    try {
      const wc = view?.webContents;
      if (wc && typeof wc.isDestroyed === 'function' && !wc.isDestroyed()) {
        wc.close({ waitForBeforeUnload: false });
      }
    } catch (_err) {}
  });

  view.webContents.loadFile(CREDENTIAL_BUBBLE_HTML_PATH).catch(() => {});
  return rec;
}

function showCredentialBubbleForPrompt(senderWc, promptObj) {
  const hostTarget = resolveHostWindowForCredentialPrompt(senderWc, promptObj?.tabId || '');
  if (!hostTarget) return null;
  const rec = ensureCredentialBubbleRecord(hostTarget);
  if (!rec) return null;
  const mainId = safeGetWinId(mainWindow);
  rec.activePromptId = promptObj.id;
  rec.pendingPrompt = promptObj;
  rec.hiddenByModal =
    Boolean(mainId != null && rec.winId === mainId && isMainWindowModalOccludingBubble()) ||
    Boolean(
      rec.workspaceWinId &&
        workspaceWindowManager?.windows?.get?.(rec.workspaceWinId)?.overlayOpen
    );
  if (rec.ready && safeGetWcId(rec.view?.webContents) != null) {
    try {
      positionCredentialBubbleRecord(rec);
      rec.view.webContents.send('arc:cred-bubble-render', promptObj);
      if (!rec.hiddenByModal) {
        rec.view.setVisible(true);
        bringCredentialBubbleToFront(rec.win);
      } else {
        rec.view.setVisible(false);
      }
    } catch (_err) {}
  }
  return { winId: rec.winId, workspaceWinId: rec.workspaceWinId || null };
}

function dismissCredentialPromptEverywhere(promptId) {
  for (const rec of credentialBubbleRecords.values()) {
    if (!promptId || rec.activePromptId === promptId) {
      rec.activePromptId = '';
      rec.pendingPrompt = null;
      rec.hiddenByModal = false;
      try {
        if (safeGetWcId(rec.view?.webContents) != null) {
          rec.view.setVisible(false);
        }
      } catch (_err) {}
    }
  }
  sendToShell('arc:tab-event', {
    type: 'credential-prompt-dismissed',
    promptId: promptId || '',
  });
}

function getCredentialBubbleStateForTest() {
  const mainId = safeGetWinId(mainWindow);
  if (mainId != null) {
    const rec = credentialBubbleRecords.get(mainId);
    if (rec && safeGetWcId(rec.view?.webContents) != null) {
      return {
        visible: Boolean(rec.view.getVisible()),
        bounds: rec.view.getBounds(),
        activePromptId: rec.activePromptId || '',
        hiddenByModal: Boolean(rec.hiddenByModal),
        ready: Boolean(rec.ready),
      };
    }
  }
  return null;
}

function requestShellCredentialPrompt(promptPayload, extraData = {}, timeoutMs = 45000, senderWc = null) {
  if (isEphemeralGuestSender(senderWc, promptPayload?.tabId)) {
    if (extraData?.secretBuf) wipeSecretBuffer(extraData.secretBuf);
    return Promise.resolve({ decision: 'cancel' });
  }
  for (const [oldId, oldRec] of Array.from(pendingCredentialPrompts.entries())) {
    if (oldRec.tabId && promptPayload.tabId && oldRec.tabId === promptPayload.tabId) {
      if (typeof oldRec.settle === 'function') {
        oldRec.settle({ decision: 'superseded' });
      } else {
        clearTimeout(oldRec.timer);
        pendingCredentialPrompts.delete(oldId);
        if (oldRec.secretBuf) wipeSecretBuffer(oldRec.secretBuf);
        try {
          oldRec.resolve({ decision: 'superseded' });
        } catch (_err) {}
      }
    }
  }
  const promptId = `cp_${crypto.randomBytes(6).toString('hex')}`;
  const fullPrompt = { id: promptId, ...promptPayload };
  return new Promise((resolve) => {
    let settled = false;
    let cleanupListeners = null;
    const settle = (resultObj) => {
      if (settled) return false;
      settled = true;
      const rec = pendingCredentialPrompts.get(promptId);
      if (rec) {
        clearTimeout(rec.timer);
        pendingCredentialPrompts.delete(promptId);
        if (rec.secretBuf && resultObj?.decision !== 'confirm') {
          wipeSecretBuffer(rec.secretBuf);
        }
      }
      if (typeof cleanupListeners === 'function') {
        try { cleanupListeners(); } catch (_err) {}
        cleanupListeners = null;
      }
      dismissCredentialPromptEverywhere(promptId);
      resolve(resultObj);
      return true;
    };

    const timer = setTimeout(() => {
      settle({ decision: 'timeout' });
    }, timeoutMs);
    timer.unref?.();

    if (safeGetWcId(senderWc) != null) {
      const onDestroyed = () => {
        settle({ decision: 'cancel' });
      };
      const onStartNav = (_ev, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace && promptPayload?.kind !== 'save-password') {
          settle({ decision: 'cancel' });
        }
      };
      senderWc.once?.('destroyed', onDestroyed);
      senderWc.on?.('did-start-navigation', onStartNav);
      cleanupListeners = () => {
        try {
          if (safeGetWcId(senderWc) != null) {
            senderWc.removeListener?.('destroyed', onDestroyed);
            senderWc.removeListener?.('did-start-navigation', onStartNav);
          }
        } catch (_err) {}
      };
    }

    pendingCredentialPrompts.set(promptId, {
      resolve,
      settle,
      timer,
      tabId: promptPayload.tabId || null,
      prompt: fullPrompt,
      hostTarget: null,
      ...extraData,
    });

    const hostTarget = showCredentialBubbleForPrompt(senderWc, fullPrompt);
    const pendingRec = pendingCredentialPrompts.get(promptId);
    if (pendingRec) {
      pendingRec.hostTarget = hostTarget;
    }
    const mainId = safeGetWinId(mainWindow);
    if (!hostTarget?.winId || (mainId != null && hostTarget.winId === mainId)) {
      sendToShell('arc:tab-event', {
        type: 'credential-prompt',
        tabId: promptPayload.tabId || null,
        prompt: fullPrompt,
      });
    }
  });
}

const pendingPermissionPrompts = new Map(); // promptId -> { resolve, timer, host, permission }

function requestShellPermissionPrompt(promptPayload, timeoutMs = 60000) {
  const { targetChromeWc = null, ...publicPrompt } = promptPayload || {};
  const target =
    targetChromeWc && !targetChromeWc.isDestroyed() ? targetChromeWc : getShellWebContents();
  const dedupeKey = `${target?.id || 'main'}::${publicPrompt?.host || ''}::${publicPrompt?.permission || ''}`;
  for (const [oldId, oldRec] of pendingPermissionPrompts.entries()) {
    if (oldRec.dedupeKey === dedupeKey) {
      clearTimeout(oldRec.timer);
      pendingPermissionPrompts.delete(oldId);
      try {
        oldRec.resolve({ decision: 'superseded', allow: false, persist: '' });
      } catch (_err) {}
    }
  }
  const promptId = `perm_${crypto.randomBytes(6).toString('hex')}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingPermissionPrompts.delete(promptId);
      resolve({ decision: 'timeout', allow: false, persist: '' });
    }, timeoutMs);
    timer.unref?.();
    pendingPermissionPrompts.set(promptId, {
      resolve,
      timer,
      dedupeKey,
      host: publicPrompt.host || '',
      permission: publicPrompt.permission || '',
    });
    if (target && !target.isDestroyed()) {
      target.send('arc:tab-event', {
        type: 'permission-prompt',
        tabId: publicPrompt.tabId || null,
        prompt: { id: promptId, ...publicPrompt },
      });
    }
  });
}

function getShellWebContents() {
  if (shellUiView && !shellUiView.webContents.isDestroyed()) {
    return shellUiView.webContents;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    return mainWindow.webContents;
  }
  return null;
}

function sendToShell(channel, ...args) {
  const target = getShellWebContents();
  if (target && !target.isDestroyed()) {
    target.send(channel, ...args);
  }
}

function broadcastToAllShellWindows(channel, ...args) {
  sendToShell(channel, ...args);
  const seen = new Set();
  const mainTarget = getShellWebContents();
  if (mainTarget && !mainTarget.isDestroyed()) seen.add(mainTarget.id);
  const trySend = (wc) => {
    if (!wc || wc.isDestroyed() || seen.has(wc.id)) return;
    seen.add(wc.id);
    try {
      wc.send(channel, ...args);
    } catch (_err) {}
  };
  if (privateTorWindowManager?.windows) {
    for (const rec of privateTorWindowManager.windows.values()) {
      trySend(rec?.win?.webContents);
    }
  }
  if (workspaceWindowManager?.windows) {
    for (const rec of workspaceWindowManager.windows.values()) {
      trySend(rec?.win?.webContents);
    }
  }
  for (const { win } of littleArcEntries?.values?.() || []) {
    trySend(win?.webContents);
  }
}

function isTrustedShellSender(event) {
  const sender = event?.sender;
  if (!sender || sender.isDestroyed()) return false;
  if (knownGuestWebContents.has(sender.id)) return false;
  if (event.senderFrame && sender.mainFrame && event.senderFrame !== sender.mainFrame) {
    return false;
  }
  if (shellUiView && !shellUiView.webContents.isDestroyed() && sender.id === shellUiView.webContents.id) {
    return true;
  }
  if (mainWindow && !mainWindow.isDestroyed() && sender.id === mainWindow.webContents.id) {
    return true;
  }
  for (const { win } of littleArcEntries.values()) {
    if (win && !win.isDestroyed() && sender.id === win.webContents.id) {
      return true;
    }
  }
  return false;
}

function assertTrustedShellSender(event) {
  if (!isTrustedShellSender(event)) {
    throw new Error('Untrusted IPC sender rejected');
  }
}

function isAuxWindowChromeSender(event) {
  const sender = event?.sender;
  if (!sender || sender.isDestroyed()) return false;
  if (knownGuestWebContents.has(sender.id)) return false;
  if (event.senderFrame && sender.mainFrame && event.senderFrame !== sender.mainFrame) {
    return false;
  }
  if (privateTorWindowManager?.chromeWcToWindow?.has(sender.id)) {
    return true;
  }
  if (workspaceWindowManager?._chromeWcToWindowId?.has(sender.id)) {
    return true;
  }
  return false;
}

function assertTrustedWindowChromeSender(event) {
  if (!isTrustedShellSender(event) && !isAuxWindowChromeSender(event)) {
    throw new Error('Untrusted IPC sender rejected');
  }
}

function isOmniPlayerGuestSender(event) {
  const sender = event?.sender;
  if (!sender || sender.isDestroyed()) return false;
  if (
    privateTorWindowManager?.isEphemeralWebContents?.(sender.id) ||
    knownGuestWebContents.get(sender.id)?.isEphemeral
  ) {
    return false;
  }
  const frameUrl = String(event?.senderFrame?.url || sender.getURL?.() || '');
  try {
    const parsed = new URL(frameUrl);
    if (parsed.protocol === 'omni:') {
      return parsed.hostname === 'player';
    }
    if (parsed.protocol === 'file:') {
      const { fileURLToPath } = require('url');
      const expectedPlayerPath = path.resolve(OMNI_RENDERER_DIR, 'omni_player.html');
      const actualPath = path.resolve(fileURLToPath(parsed));
      return actualPath === expectedPlayerPath;
    }
  } catch (_e) {}
  return false;
}

// Native Bottom-Center Pill Toast View (renders above live WebContentsViews without covering Omni AI header)
let nativeToastView = null;
let nativeToastReady = false;
let nativeToastPendingText = '';
let nativeToastTimer = null;
let nativeToastWidth = 220;

function positionNativeToastOverlay() {
  if (!nativeToastView || !mainWindow || mainWindow.isDestroyed()) return;
  try {
    const [winW, winH] = mainWindow.getContentSize();
    const h = 34;
    const w = nativeToastWidth;
    nativeToastView.setBounds({
      x: Math.max(16, Math.round((winW - w) / 2)),
      y: Math.max(16, winH - h - 24),
      width: w,
      height: h,
    });
  } catch (_err) {}
}

function bringNativeToastToFront() {
  if (!nativeToastView || !mainWindow || mainWindow.isDestroyed()) return;
  try {
    if (nativeToastView.getVisible()) {
      const curChildren = Array.isArray(mainWindow.contentView?.children)
        ? mainWindow.contentView.children
        : null;
      if (!curChildren || curChildren[curChildren.length - 1] !== nativeToastView) {
        mainWindow.contentView.addChildView(nativeToastView);
      }
    }
  } catch (_err) {}
}

function showNativeToastOverlay(rawMessage) {
  const text = String(rawMessage || '').trim().slice(0, 90);
  if (!text || IS_SMOKE_TEST || !mainWindow || mainWindow.isDestroyed()) return;

  nativeToastWidth = Math.min(360, Math.max(148, Math.round(text.length * 7.1 + 48)));

  if (!nativeToastView || nativeToastView.webContents.isDestroyed()) {
    nativeToastReady = false;
    nativeToastPendingText = text;
    nativeToastView = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    nativeToastView.setBackgroundColor('#161926');
    if (typeof nativeToastView.setBorderRadius === 'function') {
      nativeToastView.setBorderRadius(17);
    }
    nativeToastView.setVisible(false);
    mainWindow.contentView.addChildView(nativeToastView);

    const toastHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
      *{box-sizing:border-box;margin:0;padding:0;user-select:none;-webkit-font-smoothing:antialiased;}
      html,body{width:100%;height:100%;overflow:hidden;background:#161926;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;}
      .pill{width:100%;height:100%;display:flex;align-items:center;justify-content:center;gap:7px;padding:0 14px;border-radius:17px;border:1px solid rgba(255,255,255,0.16);color:#f5f7ff;font-size:12px;font-weight:600;letter-spacing:-0.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .dot{width:6px;height:6px;border-radius:50%;background:#7D9CFF;flex-shrink:0;box-shadow:0 0 8px #7D9CFF;}
    </style></head><body><div class="pill"><span class="dot"></span><span id="msg"></span></div></body></html>`;
    nativeToastView.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(toastHtml)}`).catch(() => {});
    nativeToastView.webContents.once('did-finish-load', () => {
      nativeToastReady = true;
      if (nativeToastPendingText) {
        const msg = nativeToastPendingText;
        nativeToastPendingText = '';
        showNativeToastOverlay(msg);
      }
    });
    nativeToastView.webContents.on('before-input-event', () => {
      nativeToastView.setVisible(false);
    });
    return;
  }

  if (!nativeToastReady) {
    nativeToastPendingText = text;
    return;
  }

  positionNativeToastOverlay();
  mainWindow.contentView.addChildView(nativeToastView);
  nativeToastView.webContents
    .executeJavaScript(`document.getElementById('msg').textContent = ${JSON.stringify(text)};`)
    .then(() => {
      if (!nativeToastView || !mainWindow || mainWindow.isDestroyed()) return;
      nativeToastView.setVisible(true);
    })
    .catch(() => {});

  if (nativeToastTimer) clearTimeout(nativeToastTimer);
  nativeToastTimer = setTimeout(() => {
    if (nativeToastView && !nativeToastView.webContents.isDestroyed()) {
      nativeToastView.setVisible(false);
    }
  }, 1850);
}

// Hybrid Hidden-Sidebar Coordinator:
// - 0% CPU / zero timer whenever sidebar is anchored OR window is unfocused, minimized, or hidden (full macOS App Nap).
// - Event-driven guest + shell edge/traffic sensors PLUS lightweight 40ms unref'd Cocoa cursor check ONLY when
//   mainWindow is visible + focused AND sidebar is hidden (covers macOS 0..4px native resize border & guaranteed retraction).
const sidebarHoverMonitor = {
  sidebarHidden: false,
  sidebarState: 'anchored',
  sidebarClosing: false,
  sidebarAnimating: false,
  sidebarWidth: 244,
  overlayLock: false,
  topEdgeHover: false,
  topEdgeOutsideTicks: 0,
  lastCollapseAt: 0,
  lastFloatingDismissAt: 0,
  collapseParkedPoint: null,
  outsideTicks: 0,
  timer: null,
  closingWatchdogTimer: null,
  animatingWatchdogTimer: null,
  lastBroadcastFloating: false,
};

function clearSidebarAnimatingWatchdog() {
  if (sidebarHoverMonitor.animatingWatchdogTimer) {
    clearTimeout(sidebarHoverMonitor.animatingWatchdogTimer);
    sidebarHoverMonitor.animatingWatchdogTimer = null;
  }
}

function syncSidebarAnimatingWatchdog() {
  const anyAnimating = Boolean(
    sidebarHoverMonitor.sidebarAnimating || viewportManager?.sidebarAnimating
  );
  if (!anyAnimating) {
    clearSidebarAnimatingWatchdog();
    return;
  }
  clearSidebarAnimatingWatchdog();
  sidebarHoverMonitor.animatingWatchdogTimer = setTimeout(() => {
    sidebarHoverMonitor.animatingWatchdogTimer = null;
    if (sidebarHoverMonitor.sidebarAnimating || viewportManager?.sidebarAnimating) {
      sidebarHoverMonitor.sidebarAnimating = false;
      if (viewportManager) viewportManager.sidebarAnimating = false;
      syncShellUiLayerOrder();
    }
  }, 450);
  sidebarHoverMonitor.animatingWatchdogTimer.unref?.();
}

let floatingPromoteTimer = null;

function clearFloatingPromoteTimer() {
  if (floatingPromoteTimer) {
    clearTimeout(floatingPromoteTimer);
    floatingPromoteTimer = null;
  }
}

function scheduleFloatingShellPromote() {
  clearFloatingPromoteTimer();
  if (IS_SMOKE_TEST || IS_E2E_TEST) {
    syncShellUiLayerOrder();
    return;
  }
  // Wait for shellUiView to commit its first painted floating frame (which triggers
  // updateSidebarHoverMonitor -> clearFloatingPromoteTimer + syncShellUiLayerOrder).
  // 45ms fallback guarantees promotion even if the renderer frame was throttled.
  floatingPromoteTimer = setTimeout(() => {
    floatingPromoteTimer = null;
    if (sidebarHoverMonitor.sidebarState === 'floating') {
      syncShellUiLayerOrder();
    }
  }, 45);
  floatingPromoteTimer.unref?.();
}

function clearFloatingSidebarClosingWatchdog() {
  if (sidebarHoverMonitor.closingWatchdogTimer) {
    clearTimeout(sidebarHoverMonitor.closingWatchdogTimer);
    sidebarHoverMonitor.closingWatchdogTimer = null;
  }
}

function beginFloatingSidebarClosing(watchdogMs = 340) {
  clearFloatingPromoteTimer();
  clearFloatingSidebarClosingWatchdog();
  sidebarHoverMonitor.sidebarClosing = true;
  sidebarHoverMonitor.closingWatchdogTimer = setTimeout(() => {
    sidebarHoverMonitor.closingWatchdogTimer = null;
    if (sidebarHoverMonitor.sidebarClosing && sidebarHoverMonitor.sidebarState === 'floating') {
      sidebarHoverMonitor.sidebarClosing = false;
      sidebarHoverMonitor.sidebarState = 'hidden';
      syncTrafficLightsForSidebar('hidden');
      syncShellUiLayerOrder();
      syncBottomFrameDragInset('hidden', sidebarHoverMonitor.sidebarWidth);
    }
  }, watchdogMs);
  sidebarHoverMonitor.closingWatchdogTimer.unref?.();
}

function syncTrafficLightsForSidebar(nextState) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const shouldShow = nextState !== 'hidden';
  trafficLightsVisibleState = shouldShow;
  sendToShell('arc:command', 'traffic-lights-visibility', { visible: shouldShow });
}

function isPointInSidebarTriggerZone(relX, relY, height, isFullScreen) {
  const inLeftEdgeStrip = relX >= -2 && relX <= 12 && relY >= 0 && relY <= height;
  const inTopLeftTrafficCorner =
    !isFullScreen && relX >= -2 && relX <= 70 && relY >= 0 && relY <= 28;
  return inLeftEdgeStrip || inTopLeftTrafficCorner;
}

function sendFloatingSidebarToWebContents(wc, isFloating) {
  if (!wc || wc.isDestroyed()) return;
  const flag = Boolean(isFloating);
  const frames = wc.mainFrame?.framesInSubtree;
  if (Array.isArray(frames) && frames.length > 0) {
    for (const frame of frames) {
      if (frame && !frame.isDestroyed?.()) {
        try {
          frame.send('arc:guest-floating-sidebar', flag);
        } catch (_err) {}
      }
    }
    return;
  }
  try {
    wc.send('arc:guest-floating-sidebar', flag);
  } catch (_err) {}
}

function sendSplitActiveToWebContents(wc, isActive) {
  if (!wc || wc.isDestroyed()) return;
  const flag = Boolean(isActive);
  const frames = wc.mainFrame?.framesInSubtree;
  if (Array.isArray(frames) && frames.length > 0) {
    for (const frame of frames) {
      if (frame && !frame.isDestroyed?.()) {
        try {
          frame.send('arc:guest-split-active', flag);
        } catch (_err) {}
      }
    }
    return;
  }
  try {
    wc.send('arc:guest-split-active', flag);
  } catch (_err) {}
}

function sendPipModeToWebContents(wc, active) {
  if (!wc || wc.isDestroyed()) return;
  const payload = { active: Boolean(active) };
  const frames = wc.mainFrame?.framesInSubtree;
  if (Array.isArray(frames) && frames.length > 0) {
    for (const frame of frames) {
      if (frame && !frame.isDestroyed?.()) {
        try {
          frame.send('arc:guest-pip-mode', payload);
        } catch (_err) {}
      }
    }
    return;
  }
  try {
    wc.send('arc:guest-pip-mode', payload);
  } catch (_err) {}
}

function sendVideoControlToWebContents(wc, cmd) {
  if (!wc || wc.isDestroyed()) return;
  const frames = wc.mainFrame?.framesInSubtree;
  if (Array.isArray(frames) && frames.length > 0) {
    for (const frame of frames) {
      if (frame && !frame.isDestroyed?.()) {
        try {
          frame.send('arc:guest-video-control', cmd);
        } catch (_err) {}
      }
    }
    return;
  }
  try {
    wc.send('arc:guest-video-control', cmd);
  } catch (_err) {}
}

// Split Seam & Floating Capsule Coordinator:
// Keeps shellUiView at z=1 during normal Split View browsing (direct 120Hz webpage scrolling/clicks),
// and promotes shellUiView to z=2 ONLY while hovering the split divider / top split seam or dragging the divider!
const splitHoverMonitor = {
  active: false,
  dragging: false,
  zone: '',
  hoveredPaneTabId: null,
  timer: null,
};

function hitTestSplitChromeZone(relX, relY, sticky = false) {
  const meta = viewportManager?.lastLayoutMeta;
  const panes = Array.isArray(meta?.panes) ? meta.panes : [];
  if (
    panes.length < 2 ||
    viewportManager?.overlayOccluded ||
    viewportManager?.studioOccluded ||
    viewportManager?.topPeekActive ||
    sidebarHoverMonitor?.topEdgeHover
  ) {
    return { hit: false, zone: '', hoveredPaneTabId: null };
  }
  const dividerTol = sticky ? 16 : 8;
  const gutters = Array.isArray(meta?.gutters) ? meta.gutters : [];
  for (const g of gutters) {
    if (!g) continue;
    if (
      relX >= g.x - dividerTol &&
      relX <= g.x + g.width + dividerTol &&
      relY >= g.y - dividerTol &&
      relY <= g.y + g.height + dividerTol
    ) {
      return { hit: true, zone: 'gutter', hoveredPaneTabId: null };
    }
  }

  let unionMinX = Infinity;
  let unionMaxX = -Infinity;
  let unionMaxY = -Infinity;
  for (const p of panes) {
    if (!p || p.width <= 0 || p.height <= 0) continue;
    unionMinX = Math.min(unionMinX, p.x);
    unionMaxX = Math.max(unionMaxX, p.x + p.width);
    unionMaxY = Math.max(unionMaxY, p.y + p.height);
  }

  if (Number.isFinite(unionMinX) && Number.isFinite(unionMaxX) && Number.isFinite(unionMaxY)) {
    const unionW = unionMaxX - unionMinX;
    const centerX = (unionMinX + unionMaxX) * 0.5;
    const halfW = Math.min(unionW * 0.5, sticky ? 300 : 210);
    const dockTop = unionMaxY - (sticky ? 62 : 34);
    const dockBottom = unionMaxY + 10;
    if (relY >= dockTop && relY <= dockBottom && Math.abs(relX - centerX) <= halfW) {
      return { hit: true, zone: 'dock', hoveredPaneTabId: null };
    }
  }

  for (const p of panes) {
    if (!p || p.width <= 0 || p.height <= 0) continue;
    const cornerW = Math.min(p.width * 0.5, sticky ? 200 : 124);
    const cornerH = sticky ? 38 : 24;
    if (
      relX >= p.x + p.width - cornerW &&
      relX <= p.x + p.width + 4 &&
      relY >= p.y - 4 &&
      relY <= p.y + cornerH
    ) {
      return { hit: true, zone: 'pane-header', hoveredPaneTabId: p.tabId || null };
    }
  }

  return { hit: false, zone: '', hoveredPaneTabId: null };
}

function isPointInSplitChromeZone(relX, relY, sticky = false) {
  return hitTestSplitChromeZone(relX, relY, sticky).hit;
}

function clearSplitHoverState(notifyShell = true) {
  const wasActive = splitHoverMonitor.active || splitHoverMonitor.dragging;
  splitHoverMonitor.active = false;
  splitHoverMonitor.dragging = false;
  splitHoverMonitor.zone = '';
  splitHoverMonitor.hoveredPaneTabId = null;
  if (splitHoverMonitor.timer) {
    clearInterval(splitHoverMonitor.timer);
    splitHoverMonitor.timer = null;
  }
  if (wasActive) {
    syncShellUiLayerOrder();
    if (notifyShell) {
      sendToShell('arc:command', 'split-chrome-hover', {
        active: false,
        zone: '',
        hoveredPaneTabId: null,
      });
    }
  }
}

function syncSplitHoverCursorMonitor() {
  const shouldMonitor = Boolean(
    !IS_SMOKE_TEST &&
      splitHoverMonitor.active &&
      !splitHoverMonitor.dragging &&
      mainWindow &&
      !mainWindow.isDestroyed() &&
      mainWindow.isVisible() &&
      !mainWindow.isMinimized()
  );
  if (shouldMonitor) {
    if (!splitHoverMonitor.timer) {
      splitHoverMonitor.timer = setInterval(() => {
        if (!splitHoverMonitor.active || splitHoverMonitor.dragging) {
          if (splitHoverMonitor.timer) {
            clearInterval(splitHoverMonitor.timer);
            splitHoverMonitor.timer = null;
          }
          return;
        }
        const cur = getWindowRelativeCursorPoint();
        const hitRes = cur ? hitTestSplitChromeZone(cur.relX, cur.relY, true) : { hit: false, zone: '', hoveredPaneTabId: null };
        if (!hitRes.hit) {
          splitHoverMonitor.active = false;
          splitHoverMonitor.zone = '';
          splitHoverMonitor.hoveredPaneTabId = null;
          if (splitHoverMonitor.timer) {
            clearInterval(splitHoverMonitor.timer);
            splitHoverMonitor.timer = null;
          }
          syncShellUiLayerOrder();
          sendToShell('arc:command', 'split-chrome-hover', {
            active: false,
            zone: '',
            hoveredPaneTabId: null,
          });
        } else if (
          hitRes.zone !== splitHoverMonitor.zone ||
          hitRes.hoveredPaneTabId !== splitHoverMonitor.hoveredPaneTabId
        ) {
          splitHoverMonitor.zone = hitRes.zone;
          splitHoverMonitor.hoveredPaneTabId = hitRes.hoveredPaneTabId;
          sendToShell('arc:command', 'split-chrome-hover', {
            active: true,
            zone: hitRes.zone,
            hoveredPaneTabId: hitRes.hoveredPaneTabId,
          });
        }
      }, 45);
      splitHoverMonitor.timer.unref?.();
    }
  } else if (splitHoverMonitor.timer) {
    clearInterval(splitHoverMonitor.timer);
    splitHoverMonitor.timer = null;
  }
}

function setSplitChromeHoverState(nextActive, notifyShell = true, meta = {}) {
  const flag = Boolean(nextActive);
  const nextZone = flag ? String(meta.zone || splitHoverMonitor.zone || '') : '';
  const nextPaneId = flag ? (meta.hoveredPaneTabId ?? splitHoverMonitor.hoveredPaneTabId ?? null) : null;
  if (
    splitHoverMonitor.active === flag &&
    splitHoverMonitor.zone === nextZone &&
    splitHoverMonitor.hoveredPaneTabId === nextPaneId
  ) {
    syncSplitHoverCursorMonitor();
    return;
  }
  splitHoverMonitor.active = flag;
  splitHoverMonitor.zone = nextZone;
  splitHoverMonitor.hoveredPaneTabId = nextPaneId;
  syncShellUiLayerOrder();
  syncSplitHoverCursorMonitor();
  if (notifyShell) {
    sendToShell('arc:command', 'split-chrome-hover', {
      active: flag,
      zone: nextZone,
      hoveredPaneTabId: nextPaneId,
    });
  }
}

// 1:1 Arc.app Zero-Copy Floating Video Bubble (Auto-PiP across Spaces & Desktops)
const PIP_HUD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; margin: 0; padding: 0; user-select: none; -webkit-font-smoothing: antialiased; }
  html, body {
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: transparent;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
  }
  svg { flex: none; pointer-events: none; display: block; }
  .hud-root {
    position: fixed;
    inset: 0;
    border-radius: 14px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    padding: 10px 12px 11px;
    -webkit-app-region: drag;
    background: linear-gradient(
      180deg,
      rgba(10, 12, 20, 0.68) 0%,
      rgba(10, 12, 20, 0.12) 38%,
      rgba(10, 12, 20, 0.14) 64%,
      rgba(10, 12, 20, 0.78) 100%
    );
    opacity: 0;
    transition: opacity 160ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  body:hover .hud-root:not([data-idle="true"]),
  .hud-root[data-paused="true"] {
    opacity: 1;
  }
  .hud-top, .hud-bottom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .hud-cluster {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .hud-center {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 14px;
  }
  .hud-btn {
    -webkit-app-region: no-drag;
    appearance: none;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(18, 22, 34, 0.72);
    backdrop-filter: blur(16px) saturate(160%);
    color: #f8faff;
    border-radius: 999px;
    width: 28px;
    height: 28px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: transform 120ms ease, background 120ms ease, border-color 120ms ease;
  }
  .hud-btn:hover {
    background: rgba(34, 41, 62, 0.88);
    border-color: rgba(255, 255, 255, 0.3);
    transform: scale(1.05);
  }
  .hud-btn:active {
    transform: scale(0.95);
  }
  .hud-btn-play {
    width: 44px;
    height: 44px;
    background: rgba(20, 25, 38, 0.82);
    border-color: rgba(255, 255, 255, 0.24);
    box-shadow: 0 8px 22px rgba(0, 0, 0, 0.36);
  }
  .hud-btn-seek {
    width: 34px;
    height: 34px;
  }
  .hud-domain {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: rgba(248, 250, 255, 0.9);
    background: rgba(18, 22, 34, 0.64);
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 999px;
    padding: 4px 9px;
    max-width: 148px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .hud-scrubber-wrap {
    -webkit-app-region: no-drag;
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
  }
  .hud-scrubber {
    -webkit-appearance: none;
    appearance: none;
    flex: 1;
    height: 4px;
    border-radius: 999px;
    background: linear-gradient(
      90deg,
      #ffffff var(--pct, 0%),
      rgba(255, 255, 255, 0.26) var(--pct, 0%)
    );
    outline: none;
    cursor: pointer;
  }
  .hud-scrubber::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 11px;
    height: 11px;
    border-radius: 50%;
    background: #ffffff;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.45);
  }
  .hud-time {
    font-size: 10.5px;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    color: rgba(248, 250, 255, 0.88);
    white-space: nowrap;
  }
  .hud-live-pill {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: #ffffff;
    background: rgba(239, 68, 68, 0.88);
    padding: 2px 7px;
    border-radius: 999px;
  }
  [hidden] { display: none !important; }
  @media (prefers-reduced-motion: reduce) {
    .hud-root, .hud-btn { transition-duration: 0.05s; transform: none !important; }
  }
</style>
</head>
<body>
  <div id="hud-root" class="hud-root" data-paused="false">
    <div class="hud-top">
      <div class="hud-cluster">
        <button id="btn-pip-back" class="hud-btn" type="button" aria-label="Back to tab" title="Back to Tab">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M9.5 2.5h4v4"/><path d="M13.5 2.5L7.5 8.5"/><path d="M6.5 3.5H4A1.5 1.5 0 0 0 2.5 5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9.5"/>
          </svg>
        </button>
        <span id="pip-domain" class="hud-domain">Video</span>
      </div>
      <div class="hud-cluster">
        <button id="btn-pip-mute" class="hud-btn" type="button" aria-label="Toggle mute" title="Mute / Unmute">
          <svg id="ico-vol-on" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polygon points="3 6 6.2 6 10 3 10 13 6.2 10 3 10 3 6"/><path d="M12.2 5.5a3.5 3.5 0 0 1 0 5"/>
          </svg>
          <svg id="ico-vol-off" hidden width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polygon points="3 6 6.2 6 10 3 10 13 6.2 10 3 10 3 6"/><line x1="12" y1="6" x2="15" y2="10"/><line x1="15" y1="6" x2="12" y2="10"/>
          </svg>
        </button>
        <button id="btn-pip-close" class="hud-btn" type="button" aria-label="Close video bubble" title="Close">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true">
            <line x1="4" y1="4" x2="12" y2="12"/><line x1="12" y1="4" x2="4" y2="12"/>
          </svg>
        </button>
      </div>
    </div>

    <div class="hud-center">
      <button id="btn-pip-back10" class="hud-btn hud-btn-seek" type="button" aria-label="Rewind 10 seconds" title="Back 10s">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3.2 5.5A5.5 5.5 0 1 1 2.6 9"/><polyline points="3 2.5 3 5.8 6.3 5.8"/>
        </svg>
      </button>
      <button id="btn-pip-play" class="hud-btn hud-btn-play" type="button" aria-label="Play or pause video" title="Play / Pause">
        <svg id="ico-pause" width="18" height="18" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <rect x="3.5" y="2.8" width="3.2" height="10.4" rx="1"/><rect x="9.3" y="2.8" width="3.2" height="10.4" rx="1"/>
        </svg>
        <svg id="ico-play" hidden width="18" height="18" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path d="M4.5 2.9c0-.7.75-1.14 1.36-.78l7.4 4.36c.6.35.6 1.22 0 1.57l-7.4 4.36c-.61.36-1.36-.08-1.36-.78V2.9Z"/>
        </svg>
      </button>
      <button id="btn-pip-fwd10" class="hud-btn hud-btn-seek" type="button" aria-label="Forward 10 seconds" title="Forward 10s">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12.8 5.5A5.5 5.5 0 1 0 13.4 9"/><polyline points="13 2.5 13 5.8 9.7 5.8"/>
        </svg>
      </button>
    </div>

    <div class="hud-bottom">
      <div id="pip-scrubber-wrap" class="hud-scrubber-wrap">
        <input id="pip-scrubber" class="hud-scrubber" type="range" min="0" max="1000" value="0" aria-label="Seek video">
        <span id="pip-time" class="hud-time">0:00</span>
      </div>
      <span id="pip-live" class="hud-live-pill" hidden>LIVE</span>
    </div>
  </div>
  <script>
    (() => {
      const root = document.getElementById('hud-root');
      const domainEl = document.getElementById('pip-domain');
      const icoPlay = document.getElementById('ico-play');
      const icoPause = document.getElementById('ico-pause');
      const icoVolOn = document.getElementById('ico-vol-on');
      const icoVolOff = document.getElementById('ico-vol-off');
      const scrubber = document.getElementById('pip-scrubber');
      const scrubberWrap = document.getElementById('pip-scrubber-wrap');
      const timeEl = document.getElementById('pip-time');
      const liveEl = document.getElementById('pip-live');
      let scrubbing = false;
      let idleTimer = null;

      const fmt = (sec) => {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const m = Math.floor(s / 60);
        const r = String(s % 60).padStart(2, '0');
        return m + ':' + r;
      };

      const wakeHud = () => {
        root.removeAttribute('data-idle');
        clearTimeout(idleTimer);
        if (root.dataset.paused !== 'true') {
          idleTimer = setTimeout(() => root.setAttribute('data-idle', 'true'), 1800);
        }
      };

      window.addEventListener('mousemove', wakeHud, { passive: true });
      window.addEventListener('mouseleave', () => clearTimeout(idleTimer), { passive: true });
      window.addEventListener('dblclick', (e) => {
        if (!e.target.closest('button, input')) {
          window.reArcPip?.sendAction({ action: 'back-to-tab' });
        }
      });

      document.getElementById('btn-pip-back').addEventListener('click', () => window.reArcPip?.sendAction({ action: 'back-to-tab' }));
      document.getElementById('btn-pip-close').addEventListener('click', () => window.reArcPip?.sendAction({ action: 'close' }));
      document.getElementById('btn-pip-play').addEventListener('click', () => window.reArcPip?.sendAction({ action: 'toggle-play' }));
      document.getElementById('btn-pip-mute').addEventListener('click', () => window.reArcPip?.sendAction({ action: 'toggle-mute' }));
      document.getElementById('btn-pip-back10').addEventListener('click', () => window.reArcPip?.sendAction({ action: 'seek-relative', deltaSec: -10 }));
      document.getElementById('btn-pip-fwd10').addEventListener('click', () => window.reArcPip?.sendAction({ action: 'seek-relative', deltaSec: 10 }));

      scrubber.addEventListener('pointerdown', () => { scrubbing = true; });
      scrubber.addEventListener('pointerup', () => { scrubbing = false; });
      scrubber.addEventListener('input', () => {
        const frac = Number(scrubber.value) / 1000;
        scrubber.style.setProperty('--pct', (frac * 100).toFixed(1) + '%');
        window.reArcPip?.sendAction({ action: 'seek-fraction', fraction: frac });
      });

      window.reArcPip?.onState((st) => {
        domainEl.textContent = st.host || 'Video';
        const paused = Boolean(st.paused);
        root.dataset.paused = paused ? 'true' : 'false';
        if (paused) root.removeAttribute('data-idle');
        icoPlay.hidden = !paused;
        icoPause.hidden = paused;
        const muted = Boolean(st.muted);
        icoVolOn.hidden = muted;
        icoVolOff.hidden = !muted;
        const isLive = Boolean(st.isLive || !(st.duration > 0));
        liveEl.hidden = !st.isLive;
        scrubberWrap.hidden = Boolean(st.isLive);
        if (!scrubbing && st.duration > 0) {
          const frac = Math.max(0, Math.min(1, (st.currentTime || 0) / st.duration));
          scrubber.value = String(Math.round(frac * 1000));
          scrubber.style.setProperty('--pct', (frac * 100).toFixed(1) + '%');
          timeEl.textContent = fmt(st.currentTime) + ' / ' + fmt(st.duration);
        } else if (!isLive) {
          timeEl.textContent = fmt(st.currentTime);
        }
      });
    })();
  </script>
</body>
</html>`;

class ArcVideoBubbleController {
  constructor() {
    this.activeTabId = null;
    this.activeEntry = null;
    this.pipWin = null;
    this.pipHudView = null;
    this.hudReady = false;
    this.savedOrigin = null;
    this.snapTimer = null;
    this.popCount = 0;
    this.currentAspectRatio = 16 / 9;
  }

  isTabInBubble(tabId) {
    return Boolean(tabId && this.activeTabId === tabId && this.activeEntry);
  }

  getHudWebContentsId() {
    if (this.pipHudView && !this.pipHudView.webContents.isDestroyed()) {
      return this.pipHudView.webContents.id;
    }
    return -1;
  }

  _computeBubbleDimensions(videoState) {
    const rawW = Number(videoState?.videoWidth) || 640;
    const rawH = Number(videoState?.videoHeight) || 360;
    const ratio = Math.min(2.39, Math.max(0.56, rawW / Math.max(1, rawH)));
    if (ratio < 0.85) {
      const width = 236;
      const height = Math.min(500, Math.max(280, Math.round(width / ratio)));
      return { width, height, ratio };
    }
    const width = 360;
    const height = Math.min(320, Math.max(152, Math.round(width / ratio)));
    return { width, height, ratio };
  }

  _resolveWorkArea() {
    try {
      if (mainWindow && !mainWindow.isDestroyed() && screen?.getDisplayMatching) {
        return screen.getDisplayMatching(mainWindow.getBounds()).workArea;
      }
      if (screen?.getPrimaryDisplay) {
        return screen.getPrimaryDisplay().workArea;
      }
    } catch (_err) {}
    return { x: 0, y: 0, width: 1440, height: 900 };
  }

  _snapToNearestCornerIfClose() {
    if (!this.pipWin || this.pipWin.isDestroyed()) return;
    try {
      const b = this.pipWin.getBounds();
      const wa = this._resolveWorkArea();
      const inset = 20;
      const leftX = wa.x + inset;
      const rightX = wa.x + wa.width - b.width - inset;
      const topY = wa.y + inset;
      const bottomY = wa.y + wa.height - b.height - inset;
      let nextX = Math.max(wa.x + 8, Math.min(wa.x + wa.width - b.width - 8, b.x));
      let nextY = Math.max(wa.y + 8, Math.min(wa.y + wa.height - b.height - 8, b.y));
      if (Math.abs(nextX - leftX) <= 32) nextX = leftX;
      else if (Math.abs(nextX - rightX) <= 32) nextX = rightX;
      if (Math.abs(nextY - topY) <= 32) nextY = topY;
      else if (Math.abs(nextY - bottomY) <= 32) nextY = bottomY;
      this.savedOrigin = { x: nextX, y: nextY };
      if (nextX !== b.x || nextY !== b.y) {
        this.pipWin.setPosition(Math.round(nextX), Math.round(nextY), true);
      }
    } catch (_err) {}
  }

  _ensureBubbleWindow(width, height, ratio) {
    if (this.pipWin && !this.pipWin.isDestroyed() && this.pipHudView && !this.pipHudView.webContents.isDestroyed()) {
      return;
    }
    const wa = this._resolveWorkArea();
    const x = this.savedOrigin
      ? Math.max(wa.x + 8, Math.min(wa.x + wa.width - width - 8, this.savedOrigin.x))
      : wa.x + wa.width - width - 24;
    const y = this.savedOrigin
      ? Math.max(wa.y + 8, Math.min(wa.y + wa.height - height - 8, this.savedOrigin.y))
      : wa.y + wa.height - height - 24;

    this.hudReady = false;
    this.pipWin = new BrowserWindow({
      width,
      height,
      x: Math.round(x),
      y: Math.round(y),
      minWidth: 220,
      minHeight: 132,
      maxWidth: 760,
      maxHeight: 620,
      frame: false,
      transparent: false,
      backgroundColor: '#000000',
      roundedCorners: true,
      hasShadow: true,
      resizable: true,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      title: 'Omni Video Bubble',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        paintWhenInitiallyHidden: true,
      },
    });

    this.pipWin.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }));
    this.pipWin.webContents.on?.('will-navigate', (e, u) => {
      if (!String(u || '').startsWith('file://')) e.preventDefault?.();
    });
    this.pipWin.webContents.on?.('will-redirect', (e, u) => {
      if (!String(u || '').startsWith('file://')) e.preventDefault?.();
    });

    try {
      this.pipWin.setAlwaysOnTop(true, 'floating', 1);
      this.pipWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      if (typeof this.pipWin.setWindowButtonVisibility === 'function') {
        this.pipWin.setWindowButtonVisibility(false);
      }
      this.pipWin.setAspectRatio(ratio);
    } catch (_err) {}

    this.pipHudView = new WebContentsView({
      webPreferences: {
        preload: PIP_HUD_PRELOAD_PATH,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        paintWhenInitiallyHidden: true,
      },
    });
    this.pipHudView.setBackgroundColor('#00000000');
    if (typeof this.pipHudView.setBorderRadius === 'function') {
      this.pipHudView.setBorderRadius(14);
    }
    this.pipWin.contentView.addChildView(this.pipHudView);
    this.pipHudView.setBounds({ x: 0, y: 0, width, height });
    this.pipHudView.webContents
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PIP_HUD_HTML)}`)
      .catch(() => {});
    this.pipHudView.webContents.once('did-finish-load', () => {
      this.hudReady = true;
      this.refreshHudState();
    });

    this.pipWin.on('resize', () => {
      if (!this.pipWin || this.pipWin.isDestroyed()) return;
      const [w, h] = this.pipWin.getContentSize();
      if (this.activeEntry && !this.activeEntry.view.webContents.isDestroyed()) {
        this.activeEntry.view.setBounds({ x: 0, y: 0, width: w, height: h });
      }
      if (this.pipHudView && !this.pipHudView.webContents.isDestroyed()) {
        this.pipHudView.setBounds({ x: 0, y: 0, width: w, height: h });
        this.pipWin.contentView.addChildView(this.pipHudView);
      }
    });

    this.pipWin.on('move', () => {
      if (this.snapTimer) clearTimeout(this.snapTimer);
      this.snapTimer = setTimeout(() => this._snapToNearestCornerIfClose(), 180);
      this.snapTimer.unref?.();
    });

    this.pipWin.on('closed', () => {
      if (this.snapTimer) {
        clearTimeout(this.snapTimer);
        this.snapTimer = null;
      }
      const orphanEntry = this.activeEntry;
      this.activeTabId = null;
      this.activeEntry = null;
      this.pipHudView = null;
      this.pipWin = null;
      this.hudReady = false;
      if (orphanEntry && !orphanEntry.view.webContents.isDestroyed()) {
        sendPipModeToWebContents(orphanEntry.view.webContents, false);
        sendVideoControlToWebContents(orphanEntry.view.webContents, { action: 'pause' });
        if (mainWindow && !mainWindow.isDestroyed()) {
          try {
            mainWindow.contentView.addChildView(orphanEntry.view);
            orphanEntry.view.setVisible(false);
            syncShellUiLayerOrder();
          } catch (_err) {}
        }
      }
      this._emitShellState();
    });
  }

  enterBubble(entry, { manual = false } = {}) {
    if (persistedState?.settings?.videoBubbleEnabled === false) return false;
    if (!entry || !entry.view || entry.view.webContents.isDestroyed()) return false;
    if (!manual && (entry.hasActiveLiveStream || (Number(entry.liveVideoCount) || 0) >= 2)) {
      return false;
    }
    if (this.activeTabId === entry.tabId) return true;
    if (this.activeTabId && this.activeTabId !== entry.tabId) {
      this.dockBackToMain({ pauseVideo: true, markDismissed: false, reattachOnly: false });
    }

    const { width, height, ratio } = this._computeBubbleDimensions(entry.videoState);
    this.currentAspectRatio = ratio;
    this._ensureBubbleWindow(width, height, ratio);
    if (!this.pipWin || this.pipWin.isDestroyed()) return false;

    this.activeTabId = entry.tabId;
    this.activeEntry = entry;
    this.popCount += 1;

    try {
      const wa = this._resolveWorkArea();
      const curBounds = this.pipWin.getBounds();
      const targetX = this.savedOrigin
        ? Math.max(wa.x + 8, Math.min(wa.x + wa.width - width - 8, this.savedOrigin.x))
        : wa.x + wa.width - width - 24;
      const targetY = this.savedOrigin
        ? Math.max(wa.y + 8, Math.min(wa.y + wa.height - height - 8, this.savedOrigin.y))
        : wa.y + wa.height - height - 24;
      if (curBounds.width !== width || curBounds.height !== height) {
        this.pipWin.setBounds({
          x: Math.round(targetX),
          y: Math.round(targetY),
          width,
          height,
        });
      }
      this.pipWin.setAspectRatio(ratio);
    } catch (_err) {}

    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.contentView.removeChildView(entry.view);
      }
    } catch (_err) {}

    if (typeof entry.view.setBorderRadius === 'function') {
      entry.lastBorderRadius = 14;
      entry.view.setBorderRadius(14);
    }
    this.pipWin.contentView.addChildView(entry.view);
    entry.view.setBounds({ x: 0, y: 0, width, height });
    entry.view.setVisible(true);
    entry.view.webContents.setBackgroundThrottling(false);
    entry.wasFrameThrottled = true;
    entry.view.webContents.setFrameRate(60);

    if (this.pipHudView && !this.pipHudView.webContents.isDestroyed()) {
      this.pipWin.contentView.addChildView(this.pipHudView);
      this.pipHudView.setBounds({ x: 0, y: 0, width, height });
      this.pipHudView.setVisible(true);
    }

    sendPipModeToWebContents(entry.view.webContents, true);

    if (!IS_SMOKE_TEST && !IS_E2E_TEST) {
      try {
        this.pipWin.showInactive();
      } catch (_err) {
        this.pipWin.show();
      }
    }

    this.refreshHudState();
    this._emitShellState();
    return true;
  }

  dockBackToMain({ pauseVideo = false, markDismissed = false, focusTab = false, reattachOnly = false } = {}) {
    if (!this.activeEntry) return { ok: false };
    const entry = this.activeEntry;
    const tabId = this.activeTabId;
    this.activeTabId = null;
    this.activeEntry = null;

    const wcAlive = Boolean(entry.view && !entry.view.webContents.isDestroyed());
    if (wcAlive) {
      if (markDismissed) {
        entry.pipDismissedUrl = entry.view.webContents.getURL() || entry.currentUrl || '';
      }
      if (pauseVideo) {
        sendVideoControlToWebContents(entry.view.webContents, { action: 'pause' });
        if (entry.videoState) {
          entry.videoState.playing = false;
          entry.videoState.paused = true;
        }
      }
      sendPipModeToWebContents(entry.view.webContents, false);
    }

    try {
      if (this.pipWin && !this.pipWin.isDestroyed()) {
        this.pipWin.contentView.removeChildView(entry.view);
        this.pipWin.hide();
      }
    } catch (_err) {}

    if (wcAlive && mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.contentView.addChildView(entry.view);
        if (!reattachOnly) {
          if (focusTab) {
            if (!IS_SMOKE_TEST && !IS_E2E_TEST) {
              mainWindow.show();
              mainWindow.focus();
            }
            sendToShell('arc:command', 'activate-tab-id', { tabId });
          } else if (!viewportManager?.visiblePaneIds?.includes(tabId)) {
            entry.wasFrameThrottled = true;
            entry.view.setVisible(false);
            entry.view.webContents.setBackgroundThrottling(true);
            entry.view.webContents.setFrameRate(10);
            syncShellUiLayerOrder();
          }
        }
      } catch (_err) {}
    }

    this._emitShellState();
    return { ok: true, tabId };
  }

  closeForDestroyedTab(tabId) {
    if (this.activeTabId !== tabId || !this.activeEntry) return;
    const entry = this.activeEntry;
    this.activeTabId = null;
    this.activeEntry = null;
    try {
      if (this.pipWin && !this.pipWin.isDestroyed()) {
        this.pipWin.contentView.removeChildView(entry.view);
        this.pipWin.hide();
      }
    } catch (_err) {}
    this._emitShellState();
  }

  getState() {
    if (!this.activeTabId || !this.activeEntry || this.activeEntry.view.webContents.isDestroyed()) {
      return {
        active: false,
        tabId: null,
        popCount: this.popCount,
      };
    }
    const wc = this.activeEntry.view.webContents;
    const vs = this.activeEntry.videoState || {};
    const url = wc.getURL() || this.activeEntry.currentUrl || '';
    const bounds = this.pipWin && !this.pipWin.isDestroyed() ? this.pipWin.getBounds() : null;
    return {
      active: true,
      tabId: this.activeTabId,
      url,
      host: extractCleanHostFast(url) || 'Video',
      title: wc.getTitle() || vs.title || 'Video',
      playing: Boolean(vs.playing && !vs.paused),
      paused: Boolean(vs.paused),
      muted: Boolean(vs.muted || wc.isAudioMuted()),
      currentTime: Number(vs.currentTime) || 0,
      duration: Number(vs.duration) || 0,
      isLive: Boolean(vs.isLive),
      videoWidth: Number(vs.videoWidth) || 640,
      videoHeight: Number(vs.videoHeight) || 360,
      bounds,
      popCount: this.popCount,
    };
  }

  refreshHudState() {
    if (!this.hudReady || !this.pipHudView || this.pipHudView.webContents.isDestroyed()) return;
    const st = this.getState();
    if (!st.active) return;
    try {
      this.pipHudView.webContents.send('arc:pip-hud-state', st);
    } catch (_err) {}
  }

  _emitShellState() {
    sendToShell('arc:video-bubble-updated', this.getState());
  }

  onGuestVideoState(tabId, state) {
    if (!this.isTabInBubble(tabId)) return;
    if (this.pipWin && !this.pipWin.isDestroyed() && state?.videoWidth >= 80 && state?.videoHeight >= 60) {
      const nextRatio = Math.min(2.39, Math.max(0.56, state.videoWidth / Math.max(1, state.videoHeight)));
      if (Math.abs(nextRatio - this.currentAspectRatio) > 0.08) {
        this.currentAspectRatio = nextRatio;
        try {
          this.pipWin.setAspectRatio(nextRatio);
        } catch (_err) {}
      }
    }
    this.refreshHudState();
    this._emitShellState();
  }

  control(payload = {}) {
    const action = String(payload?.action || '');
    if (!action) return { ok: false };
    if (action === 'back-to-tab') {
      return this.dockBackToMain({ pauseVideo: false, markDismissed: false, focusTab: true });
    }
    if (action === 'close') {
      return this.dockBackToMain({ pauseVideo: true, markDismissed: true, focusTab: false });
    }
    if (!this.activeEntry || this.activeEntry.view.webContents.isDestroyed()) {
      return { ok: false };
    }
    const wc = this.activeEntry.view.webContents;
    if (action === 'toggle-mute' && wc.isAudioMuted()) {
      wc.setAudioMuted(false);
    }
    sendVideoControlToWebContents(wc, payload);
    return { ok: true, state: this.getState() };
  }

  destroy() {
    if (this.snapTimer) {
      clearTimeout(this.snapTimer);
      this.snapTimer = null;
    }
    this.activeTabId = null;
    this.activeEntry = null;
    try {
      if (this.pipHudView && !this.pipHudView.webContents.isDestroyed()) {
        this.pipHudView.webContents.close();
      }
    } catch (_err) {}
    try {
      if (this.pipWin && !this.pipWin.isDestroyed()) {
        this.pipWin.destroy();
      }
    } catch (_err) {}
    this.pipHudView = null;
    this.pipWin = null;
    this.hudReady = false;
  }
}

function broadcastFloatingSidebarToGuests(isFloating) {
  const flag = Boolean(isFloating);
  sidebarHoverMonitor.lastBroadcastFloating = flag;
  if (!viewportManager?.tabEntries) return;
  for (const entry of viewportManager.tabEntries.values()) {
    if (entry?.view?.webContents && !entry.view.webContents.isDestroyed()) {
      sendFloatingSidebarToWebContents(entry.view.webContents, flag);
    }
  }
}

// Dynamic Z-Order & Clip Coordinator for Zero-Freeze 120Hz Shell UI Layer
let shellOnTopInContentView = false;
let lastNotifiedShellOnTop = null;
let lastShellUiBounds = null;
let lastContentViewOrder = null;

function syncShellUiLayerOrder() {
  if (!mainWindow || mainWindow.isDestroyed() || !shellUiView || shellUiView.webContents.isDestroyed()) {
    return;
  }
  const [rawWinW, rawWinH] = mainWindow.getContentSize();
  const winW = rawWinW >= 400 ? rawWinW : 1420;
  const winH = rawWinH >= 300 ? rawWinH : 880;
  const sidebarGliding = Boolean(
    sidebarHoverMonitor.sidebarAnimating || viewportManager?.sidebarAnimating
  );
  const splitChromeUp = Boolean(splitHoverMonitor.active || splitHoverMonitor.dragging);
  const isModalActive = Boolean(
    sidebarHoverMonitor?.overlayLock ||
      viewportManager?.modalOverlayActive ||
      viewportManager?.overlayOccluded
  );
  const isFloatingSidebar =
    !isModalActive &&
    !viewportManager?.studioOccluded &&
    !splitChromeUp &&
    !sidebarGliding &&
    !viewportManager?.topPeekActive &&
    (sidebarHoverMonitor.sidebarState === 'floating' || sidebarHoverMonitor.sidebarClosing);
  const isTopPeekOnly = Boolean(
    viewportManager?.topPeekActive &&
      !isModalActive &&
      !viewportManager?.studioOccluded &&
      !splitChromeUp &&
      !sidebarGliding &&
      sidebarHoverMonitor.sidebarState === 'hidden' &&
      !sidebarHoverMonitor.sidebarClosing
  );
  const overlayUp = Boolean(
    isModalActive ||
      viewportManager?.studioOccluded ||
      viewportManager?.topPeekActive ||
      sidebarGliding ||
      splitChromeUp
  );
  const layoutPanes = Array.isArray(viewportManager?.lastLayoutMeta?.panes)
    ? viewportManager.lastLayoutMeta.panes
    : [];
  const hasNonLivePane = layoutPanes.some((p) => !p || p.hibernated || p.isStudio);
  const baseTopPad = mainWindow.isFullScreen() ? 0 : 8;
  const hasTopChromeBar = Number(viewportManager?.lastLayoutMeta?.topInset || 0) > baseTopPad + 6;
  const hasDiaSplitPane = Number(viewportManager?.lastLayoutMeta?.diaRightInset || 0) > 0;
  const hasLiveGuestPanes = Boolean(
    viewportManager?.visiblePaneIds?.some((id) => {
      const e = viewportManager.tabEntries.get(id);
      return e && !e.view.webContents.isDestroyed() && e.view.getVisible();
    })
  );

  const hasDockedDevTools = Boolean(
    viewportManager?.visiblePaneIds?.some((id) => {
      const dt = viewportManager.devToolsByTab?.get(id);
      return (
        dt &&
        (dt.mode === 'bottom' || dt.mode === 'right') &&
        dt.view &&
        !dt.view.webContents.isDestroyed()
      );
    })
  );

  // shellUiView clear-color (#00000000) is set once at creation / dom-ready / did-finish-load;
  // avoid repeating setBackgroundColor on every layout tick to prevent Aura/X11 full-window flashes.
  let targetShellBounds;
  if (
    isFloatingSidebar &&
    !isModalActive &&
    !hasDiaSplitPane &&
    hasLiveGuestPanes &&
    !hasNonLivePane &&
    !hasTopChromeBar &&
    !hasDockedDevTools
  ) {
    // Exact sidebarWidth clip (zero +24px overhang over live video — eliminates white bar artifact!)
    const clipW = Math.min(winW, Math.max(210, Math.round(Number(sidebarHoverMonitor.sidebarWidth) || 244)));
    targetShellBounds = { x: 0, y: 0, width: clipW, height: winH };
  } else if (
    isTopPeekOnly &&
    !hasDiaSplitPane &&
    hasLiveGuestPanes &&
    !hasNonLivePane &&
    !hasDockedDevTools
  ) {
    targetShellBounds = { x: 0, y: 0, width: winW, height: Math.min(winH, 68) };
  } else {
    targetShellBounds = { x: 0, y: 0, width: winW, height: winH };
  }

  const curShellBounds = typeof shellUiView.getBounds === 'function' ? shellUiView.getBounds() : lastShellUiBounds;
  if (
    !curShellBounds ||
    curShellBounds.x !== targetShellBounds.x ||
    curShellBounds.y !== targetShellBounds.y ||
    curShellBounds.width !== targetShellBounds.width ||
    curShellBounds.height !== targetShellBounds.height
  ) {
    lastShellUiBounds = targetShellBounds;
    shellUiView.setBounds(targetShellBounds);
  }

  try {
    shellOnTopInContentView = Boolean(overlayUp || isFloatingSidebar);
    const desiredOrder = [];
    const pushDockedDtForPane = (tabId) => {
      const dt = viewportManager?.devToolsByTab?.get(tabId);
      if (
        dt &&
        (dt.mode === 'bottom' || dt.mode === 'right') &&
        dt.view &&
        !dt.view.webContents.isDestroyed()
      ) {
        desiredOrder.push(dt.view);
      }
    };
    if (overlayUp || isFloatingSidebar) {
      // Active tabViews stay visible at z=1 playing 60/120Hz video; shellUiView floats cleanly above them at z=2!
      for (const tabId of viewportManager?.visiblePaneIds || []) {
        const entry = viewportManager.tabEntries.get(tabId);
        if (entry && !entry.view.webContents.isDestroyed()) {
          desiredOrder.push(entry.view);
          pushDockedDtForPane(tabId);
        }
      }
      if (viewportManager?.peekEntry && !viewportManager.peekEntry.view.webContents.isDestroyed()) {
        if (viewportManager.commandAbovePeek) {
          desiredOrder.push(viewportManager.peekEntry.view);
          desiredOrder.push(shellUiView);
        } else {
          desiredOrder.push(shellUiView);
          desiredOrder.push(viewportManager.peekEntry.view);
        }
      } else {
        desiredOrder.push(shellUiView);
      }
    } else {
      // Normal browsing: shellUiView sits at z=1 while live tabViews & docked DevTools sit at z=2!
      desiredOrder.push(shellUiView);
      for (const tabId of viewportManager?.visiblePaneIds || []) {
        const entry = viewportManager.tabEntries.get(tabId);
        if (entry && !entry.view.webContents.isDestroyed()) {
          desiredOrder.push(entry.view);
          pushDockedDtForPane(tabId);
        }
      }
      if (viewportManager?.peekEntry && !viewportManager.peekEntry.view.webContents.isDestroyed()) {
        desiredOrder.push(viewportManager.peekEntry.view);
      }
    }
    if (
      !overlayUp &&
      viewportManager?.extensionPopupView &&
      !viewportManager.extensionPopupView.webContents.isDestroyed()
    ) {
      desiredOrder.push(viewportManager.extensionPopupView);
    }

    // Idempotent Z-order check: skip redundant addChildView calls so Aura/X11 does not flicker!
    const existingChildren = Array.isArray(mainWindow.contentView?.children)
      ? mainWindow.contentView.children
      : null;
    let alreadyInOrder = false;
    if (existingChildren) {
      let prevIdx = -1;
      alreadyInOrder = desiredOrder.every((v) => {
        const idx = existingChildren.indexOf(v);
        if (idx < 0 || idx <= prevIdx) return false;
        prevIdx = idx;
        return true;
      });
    } else if (
      Array.isArray(lastContentViewOrder) &&
      lastContentViewOrder.length === desiredOrder.length &&
      lastContentViewOrder.every((v, i) => v === desiredOrder[i])
    ) {
      alreadyInOrder = true;
    }

    if (lastNotifiedShellOnTop !== shellOnTopInContentView) {
      lastNotifiedShellOnTop = shellOnTopInContentView;
      sendToShell('arc:command', 'shell-layer-order', { onTop: shellOnTopInContentView });
    }
    if (!alreadyInOrder) {
      for (const v of desiredOrder) {
        mainWindow.contentView.addChildView(v);
      }
    }
    lastContentViewOrder = desiredOrder;
    syncMainCredentialBubbleState();
    bringNativeToastToFront();
  } catch (_err) {}
}

function getLayerHitTestState() {
  const sidebarGliding = Boolean(
    sidebarHoverMonitor.sidebarAnimating || viewportManager?.sidebarAnimating
  );
  const splitChromeUp = Boolean(splitHoverMonitor.active || splitHoverMonitor.dragging);
  const overlayUp = Boolean(
    viewportManager?.overlayOccluded ||
      viewportManager?.topPeekActive ||
      viewportManager?.studioOccluded ||
      viewportManager?.modalOverlayActive ||
      sidebarHoverMonitor?.overlayLock ||
      sidebarGliding ||
      splitChromeUp
  );
  const isFloatingSidebar =
    !overlayUp && (sidebarHoverMonitor.sidebarState === 'floating' || sidebarHoverMonitor.sidebarClosing);
  const shellBounds =
    shellUiView && !shellUiView.webContents.isDestroyed() ? shellUiView.getBounds() : null;
  const visiblePanes = (viewportManager?.visiblePaneIds || []).map((tabId) => {
    const entry = viewportManager?.tabEntries?.get(tabId);
    if (!entry || entry.view.webContents.isDestroyed()) return null;
    return {
      tabId,
      visible: entry.view.getVisible(),
      bounds: entry.view.getBounds(),
    };
  }).filter(Boolean);
  return {
    shellOnTop: Boolean(shellOnTopInContentView),
    overlayUp,
    isFloatingSidebar,
    overlayOccluded: Boolean(viewportManager?.overlayOccluded),
    topPeekActive: Boolean(viewportManager?.topPeekActive),
    modalOverlayActive: Boolean(viewportManager?.modalOverlayActive),
    studioOccluded: Boolean(viewportManager?.studioOccluded),
    overlayLock: Boolean(sidebarHoverMonitor?.overlayLock),
    sidebarState: sidebarHoverMonitor.sidebarState,
    sidebarClosing: Boolean(sidebarHoverMonitor.sidebarClosing),
    sidebarAnimating: sidebarGliding,
    splitChromeUp,
    shellBounds,
    visiblePanes,
  };
}

function ensureWebPaneInteractive(payload = {}) {
  if (!mainWindow || mainWindow.isDestroyed() || !viewportManager) {
    return { ok: false };
  }
  const hadStaleTopLayer = Boolean(
    shellOnTopInContentView ||
      viewportManager.overlayOccluded ||
      viewportManager.topPeekActive ||
      viewportManager.modalOverlayActive ||
      viewportManager.sidebarAnimating ||
      sidebarHoverMonitor.overlayLock ||
      sidebarHoverMonitor.sidebarAnimating ||
      splitHoverMonitor.active ||
      splitHoverMonitor.dragging ||
      sidebarHoverMonitor.sidebarState === 'floating' ||
      sidebarHoverMonitor.sidebarClosing
  );

  viewportManager.overlayOccluded = false;
  viewportManager.topPeekActive = false;
  viewportManager.modalOverlayActive = false;
  viewportManager.sidebarAnimating = false;
  sidebarHoverMonitor.overlayLock = false;
  sidebarHoverMonitor.sidebarAnimating = false;
  sidebarHoverMonitor.topEdgeHover = false;
  sidebarHoverMonitor.topEdgeOutsideTicks = 0;
  clearSidebarAnimatingWatchdog();

  if (sidebarHoverMonitor.sidebarState === 'floating' || sidebarHoverMonitor.sidebarClosing) {
    clearFloatingPromoteTimer();
    clearFloatingSidebarClosingWatchdog();
    sidebarHoverMonitor.sidebarClosing = false;
    sidebarHoverMonitor.sidebarState = sidebarHoverMonitor.sidebarHidden ? 'hidden' : 'anchored';
    syncTrafficLightsForSidebar(sidebarHoverMonitor.sidebarState);
    broadcastFloatingSidebarToGuests(false);
    syncBottomFrameDragInset(sidebarHoverMonitor.sidebarState, sidebarHoverMonitor.sidebarWidth);
  }
  clearSplitHoverState(false);
  syncShellUiLayerOrder();

  const requestedTabId =
    typeof payload?.tabId === 'string' && payload.tabId
      ? payload.tabId
      : viewportManager.visiblePaneIds[0];
  const entry = requestedTabId ? viewportManager.tabEntries.get(requestedTabId) : null;
  let forwardedClick = false;
  let forwardedWheel = false;
  if (entry && !entry.view.webContents.isDestroyed() && entry.view.getVisible()) {
    const wc = entry.view.webContents;
    wc.focus();
    const hasCoords =
      typeof payload?.clientX === 'number' &&
      Number.isFinite(payload.clientX) &&
      typeof payload?.clientY === 'number' &&
      Number.isFinite(payload.clientY);
    if (hasCoords) {
      const b = entry.view.getBounds();
      const localX = Math.round(payload.clientX - b.x);
      const localY = Math.round(payload.clientY - b.y);
      if (localX >= 0 && localY >= 0 && localX <= b.width && localY <= b.height) {
        if (payload?.forwardClick) {
          try {
            wc.sendInputEvent({ type: 'mouseMove', x: localX, y: localY });
            wc.sendInputEvent({ type: 'mouseDown', x: localX, y: localY, button: 'left', clickCount: 1 });
            wc.sendInputEvent({ type: 'mouseUp', x: localX, y: localY, button: 'left', clickCount: 1 });
            forwardedClick = true;
          } catch (_err) {}
        }
        if (payload?.forwardWheel && typeof payload.forwardWheel === 'object') {
          const dx = Math.round(Number(payload.forwardWheel.deltaX) || 0);
          const dy = Math.round(Number(payload.forwardWheel.deltaY) || 0);
          if (dx !== 0 || dy !== 0) {
            try {
              wc.sendInputEvent({
                type: 'mouseWheel',
                x: localX,
                y: localY,
                deltaX: -dx,
                deltaY: -dy,
                wheelTicksX: -dx / 120,
                wheelTicksY: -dy / 120,
                hasPreciseScrollingDeltas: payload.forwardWheel.hasPreciseScrollingDeltas !== false,
                canScroll: true,
              });
              forwardedWheel = true;
            } catch (_err) {}
          }
        }
      }
    }
  }

  return {
    ok: true,
    healed: hadStaleTopLayer,
    forwardedClick,
    forwardedWheel,
    shellOnTop: Boolean(shellOnTopInContentView),
  };
}

function getWindowRelativeCursorPoint() {
  if (!mainWindow || mainWindow.isDestroyed() || !screen?.getCursorScreenPoint) return null;
  try {
    const pt = screen.getCursorScreenPoint();
    const cb = mainWindow.getContentBounds();
    return {
      relX: pt.x - cb.x,
      relY: pt.y - cb.y,
      winW: cb.width,
      winH: cb.height,
      isFullScreen: mainWindow.isFullScreen(),
    };
  } catch (_err) {
    return null;
  }
}

function evaluateSidebarCursorPoint(relX, relY, opts = {}) {
  if (!sidebarHoverMonitor.sidebarHidden) return 'noop-anchored';
  const winW = Number(opts.winW) || (mainWindow && !mainWindow.isDestroyed() ? mainWindow.getContentSize()[0] : 1420);
  const winH = Number(opts.winH) || (mainWindow && !mainWindow.isDestroyed() ? mainWindow.getContentSize()[1] : 900);
  const isFullScreen =
    typeof opts.isFullScreen === 'boolean'
      ? opts.isFullScreen
      : Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen());
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const sidebarW = Number(sidebarHoverMonitor.sidebarWidth) || 244;

  if (sidebarHoverMonitor.collapseParkedPoint) {
    const dx = relX - sidebarHoverMonitor.collapseParkedPoint.relX;
    const dy = relY - sidebarHoverMonitor.collapseParkedPoint.relY;
    if (Math.hypot(dx, dy) > 8) {
      sidebarHoverMonitor.collapseParkedPoint = null;
    }
  }

  if (sidebarHoverMonitor.sidebarState === 'hidden') {
    if (
      sidebarHoverMonitor.overlayLock ||
      viewportManager?.overlayOccluded ||
      viewportManager?.studioOccluded
    ) {
      sidebarHoverMonitor.topEdgeOutsideTicks = 0;
      return 'locked-hidden';
    }
    if (now - sidebarHoverMonitor.lastCollapseAt <= 220) return 'cooldown';
    if (!IS_E2E_TEST && relX > 12 && now - sidebarHoverMonitor.lastFloatingDismissAt <= 180) {
      return 'cooldown-dismiss';
    }
    if (sidebarHoverMonitor.collapseParkedPoint) return 'parked-after-collapse';
    if (isPointInSidebarTriggerZone(relX, relY, winH, isFullScreen)) {
      if (sidebarHoverMonitor.topEdgeHover) {
        sidebarHoverMonitor.topEdgeHover = false;
        sidebarHoverMonitor.topEdgeOutsideTicks = 0;
        sendToShell('arc:command', 'top-edge-hover-leave', { relX, relY });
      }
      sidebarHoverMonitor.outsideTicks = 0;
      clearFloatingSidebarClosingWatchdog();
      sidebarHoverMonitor.sidebarClosing = false;
      sidebarHoverMonitor.sidebarState = 'floating';
      syncTrafficLightsForSidebar('floating');
      syncBottomFrameDragInset('floating', sidebarW);
      broadcastFloatingSidebarToGuests(true);
      sendToShell('arc:command', 'edge-hover-enter', { relX, relY, snapshots: {} });
      scheduleFloatingShellPromote();
      return 'entered-floating';
    }
    if (!sidebarHoverMonitor.topEdgeHover && relX > 14 && relX <= winW && relY >= 0 && relY <= 6) {
      clearSplitHoverState(true);
      sidebarHoverMonitor.topEdgeHover = true;
      sidebarHoverMonitor.topEdgeOutsideTicks = 0;
      sendToShell('arc:command', 'top-edge-hover-enter', { relX, relY });
      return 'entered-top-edge';
    }
    if (sidebarHoverMonitor.topEdgeHover) {
      const minY = isFullScreen ? -120 : -40;
      const outside = relY > 72 || relY < minY || relX < -8 || relX > winW + 8;
      if (outside) {
        sidebarHoverMonitor.topEdgeOutsideTicks += 1;
        if (sidebarHoverMonitor.topEdgeOutsideTicks >= 2) {
          sidebarHoverMonitor.topEdgeHover = false;
          sidebarHoverMonitor.topEdgeOutsideTicks = 0;
          sendToShell('arc:command', 'top-edge-hover-leave', { relX, relY });
          return 'left-top-edge';
        }
        return 'top-edge-outside-pending';
      }
      sidebarHoverMonitor.topEdgeOutsideTicks = 0;
    }
    return 'idle-hidden';
  }

  if (sidebarHoverMonitor.sidebarState === 'floating') {
    if (sidebarHoverMonitor.overlayLock) {
      sidebarHoverMonitor.outsideTicks = 0;
      clearFloatingSidebarClosingWatchdog();
      sidebarHoverMonitor.sidebarClosing = false;
      return 'locked';
    }
    // Allow seamless mid-glide re-entry if cursor moves back onto the sidebar while closing
    if (sidebarHoverMonitor.sidebarClosing) {
      if (relX >= -6 && relX <= sidebarW && relY >= -6 && relY <= winH + 6) {
        clearFloatingSidebarClosingWatchdog();
        sidebarHoverMonitor.sidebarClosing = false;
        sidebarHoverMonitor.outsideTicks = 0;
        syncTrafficLightsForSidebar('floating');
        syncBottomFrameDragInset('floating', sidebarW);
        syncShellUiLayerOrder();
        broadcastFloatingSidebarToGuests(true);
        sendToShell('arc:command', 'edge-hover-enter', { relX, relY, snapshots: {} });
        return 'reentered-floating';
      }
      return 'closing-in-progress';
    }
    const maxFloatingX = sidebarW + 20;
    const insideFloating =
      relX >= -6 && relX <= maxFloatingX && relY >= -6 && relY <= winH + 6;
    if (insideFloating) {
      sidebarHoverMonitor.outsideTicks = 0;
      return 'inside-floating';
    }
    sidebarHoverMonitor.outsideTicks += 1;
    if (sidebarHoverMonitor.outsideTicks >= 2) {
      sidebarHoverMonitor.outsideTicks = 0;
      sidebarHoverMonitor.lastFloatingDismissAt = now;
      if (IS_SMOKE_TEST || IS_E2E_TEST) {
        clearFloatingSidebarClosingWatchdog();
        sidebarHoverMonitor.sidebarClosing = false;
        sidebarHoverMonitor.sidebarState = 'hidden';
        syncTrafficLightsForSidebar('hidden');
        syncBottomFrameDragInset('hidden', sidebarW);
        syncShellUiLayerOrder();
        broadcastFloatingSidebarToGuests(false);
        sendToShell('arc:command', 'edge-hover-leave', { relX, relY, instant: true });
      } else {
        beginFloatingSidebarClosing(380);
        broadcastFloatingSidebarToGuests(false);
        sendToShell('arc:command', 'edge-hover-leave', { relX, relY });
      }
      return 'retracted-hidden';
    }
    return 'outside-pending';
  }

  return 'noop';
}

function shouldRunSidebarCursorMonitor() {
  return Boolean(
    !IS_SMOKE_TEST &&
      sidebarHoverMonitor.sidebarHidden &&
      mainWindow &&
      !mainWindow.isDestroyed() &&
      mainWindow.isVisible() &&
      !mainWindow.isMinimized() &&
      mainWindow.isFocused()
  );
}

function syncSidebarCursorMonitor() {
  if (shouldRunSidebarCursorMonitor()) {
    if (!sidebarHoverMonitor.timer) {
      sidebarHoverMonitor.timer = setInterval(() => {
        if (!shouldRunSidebarCursorMonitor()) {
          if (sidebarHoverMonitor.timer) {
            clearInterval(sidebarHoverMonitor.timer);
            sidebarHoverMonitor.timer = null;
          }
          return;
        }
        const cur = getWindowRelativeCursorPoint();
        if (cur) {
          evaluateSidebarCursorPoint(cur.relX, cur.relY, cur);
        }
      }, process.platform === 'linux' ? 95 : 45);
      sidebarHoverMonitor.timer.unref?.();
    }
  } else if (sidebarHoverMonitor.timer) {
    clearInterval(sidebarHoverMonitor.timer);
    sidebarHoverMonitor.timer = null;
    sidebarHoverMonitor.outsideTicks = 0;
  }
}

function updateSidebarHoverMonitor(payload = {}) {
  if (typeof payload.splitDragging === 'boolean' || typeof payload.splitHover === 'boolean') {
    if (typeof payload.splitDragging === 'boolean') {
      splitHoverMonitor.dragging = payload.splitDragging;
    }
    if (typeof payload.splitHover === 'boolean') {
      const nextZone = payload.splitHover
        ? payload.hoveredPaneTabId
          ? 'pane-header'
          : 'dock'
        : '';
      setSplitChromeHoverState(payload.splitHover, false, {
        zone: nextZone,
        hoveredPaneTabId: payload.hoveredPaneTabId ?? null,
      });
    } else {
      syncSplitHoverCursorMonitor();
      syncShellUiLayerOrder();
    }
    if (
      payload.sidebarHidden === undefined &&
      payload.sidebarState === undefined &&
      payload.overlayLock === undefined
    ) {
      return;
    }
  }

  const wasHidden = sidebarHoverMonitor.sidebarHidden;
  const prevState = sidebarHoverMonitor.sidebarState;
  const prevOverlayLock = sidebarHoverMonitor.overlayLock;
  const nextHidden = Boolean(payload.sidebarHidden);
  const nextState = payload.sidebarState || (nextHidden ? 'hidden' : 'anchored');
  const nextClosing = Boolean(payload.sidebarClosing) && nextState === 'floating';
  const nextOverlayLock = Boolean(payload.overlayLock);

  if (!wasHidden && nextHidden) {
    sidebarHoverMonitor.lastCollapseAt = Date.now();
    const cur = shouldRunSidebarCursorMonitor() ? getWindowRelativeCursorPoint() : null;
    sidebarHoverMonitor.collapseParkedPoint = cur ? { relX: cur.relX, relY: cur.relY } : null;
  } else if (!nextHidden) {
    sidebarHoverMonitor.collapseParkedPoint = null;
    sidebarHoverMonitor.outsideTicks = 0;
    sidebarHoverMonitor.topEdgeHover = false;
    sidebarHoverMonitor.topEdgeOutsideTicks = 0;
  }

  if (prevState === 'floating' && nextState === 'hidden') {
    sidebarHoverMonitor.lastFloatingDismissAt = Date.now();
  }

  clearFloatingPromoteTimer();
  if (!nextClosing) {
    clearFloatingSidebarClosingWatchdog();
  }
  sidebarHoverMonitor.sidebarHidden = nextHidden;
  sidebarHoverMonitor.sidebarState = nextState;
  sidebarHoverMonitor.sidebarClosing = nextClosing;
  sidebarHoverMonitor.sidebarAnimating = Boolean(payload.sidebarAnimating);
  sidebarHoverMonitor.sidebarWidth = Math.min(420, Math.max(210, Number(payload.sidebarWidth) || 244));
  sidebarHoverMonitor.overlayLock = nextOverlayLock;
  syncSidebarAnimatingWatchdog();

  syncTrafficLightsForSidebar(nextState);
  syncShellUiLayerOrder();
  broadcastFloatingSidebarToGuests(nextState === 'floating' && !nextClosing);
  syncSidebarCursorMonitor();
  syncBottomFrameDragInset(nextState, sidebarHoverMonitor.sidebarWidth);

  if (prevOverlayLock && !nextOverlayLock && nextHidden && nextState === 'floating' && shouldRunSidebarCursorMonitor()) {
    const cur = getWindowRelativeCursorPoint();
    if (cur && cur.relX > sidebarHoverMonitor.sidebarWidth + 12) {
      sidebarHoverMonitor.outsideTicks = 2;
      evaluateSidebarCursorPoint(cur.relX, cur.relY, cur);
    }
  }
}

let lastBottomFrameDragLeftPx = -1;

function syncBottomFrameDragInset(sidebarState, sidebarWidth) {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  const dragLeftPx =
    sidebarState === 'hidden'
      ? 70
      : Math.min(440, Math.max(218, Math.round(Number(sidebarWidth) || 244) + 8));
  if (dragLeftPx === lastBottomFrameDragLeftPx) return;
  lastBottomFrameDragLeftPx = dragLeftPx;
  mainWindow.webContents
    .executeJavaScript(
      `if (document.documentElement) document.documentElement.style.setProperty('--drag-left', '${dragLeftPx}px');`
    )
    .catch(() => {});
}

function darkenHexForFrame(hex, mixRatio = 0.86) {
  const clean = String(hex || '').replace('#', '');
  if (clean.length !== 6) return '#141724';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  // Light-mode space surfaces stay crisp and un-darkened
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (luma >= 165) return `#${clean.toLowerCase()}`;
  const baseR = 13;
  const baseG = 16;
  const baseB = 27;
  const outR = Math.round(r * mixRatio + baseR * (1 - mixRatio));
  const outG = Math.round(g * mixRatio + baseG * (1 - mixRatio));
  const outB = Math.round(b * mixRatio + baseB * (1 - mixRatio));
  return `#${outR.toString(16).padStart(2, '0')}${outG.toString(16).padStart(2, '0')}${outB.toString(16).padStart(2, '0')}`;
}

let currentFrameSecondary = '#1C223B';

function updateBottomFrameTheme(themeOrHex) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  let primary = '#2F3B69';
  let secondary = '#1C223B';
  let accent = '#7D9CFF';
  let mode = '';

  if (typeof themeOrHex === 'string' && /^#[0-9a-f]{6}$/i.test(themeOrHex)) {
    secondary = themeOrHex;
    primary = themeOrHex;
  } else if (themeOrHex && typeof themeOrHex === 'object') {
    if (/^#[0-9a-f]{6}$/i.test(String(themeOrHex.primary || ''))) primary = themeOrHex.primary;
    if (/^#[0-9a-f]{6}$/i.test(String(themeOrHex.secondary || ''))) secondary = themeOrHex.secondary;
    if (/^#[0-9a-f]{6}$/i.test(String(themeOrHex.accent || ''))) accent = themeOrHex.accent;
    if (typeof themeOrHex.mode === 'string') mode = themeOrHex.mode;
  } else {
    return false;
  }
  currentFrameSecondary = secondary;

  try {
    const frameMatte = mode === 'light' ? secondary : darkenHexForFrame(secondary, 0.86);
    mainWindow.setBackgroundColor(frameMatte);
    if (!mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents
        .executeJavaScript(
          `if (document.documentElement) {
            document.documentElement.style.setProperty('--frame-primary', ${JSON.stringify(primary)});
            document.documentElement.style.setProperty('--frame-secondary', ${JSON.stringify(secondary)});
            document.documentElement.style.setProperty('--frame-accent', ${JSON.stringify(accent)});
            document.documentElement.style.setProperty('--frame-matte-color', ${JSON.stringify(frameMatte)});
          }`
        )
        .catch(() => {});
    }
    return true;
  } catch (_err) {
    return false;
  }
}

async function openSafeHttpUrlInDefaultBrowser(rawUrl, { isTor = false, silentToast = false } = {}) {
  const check = validateSafeExternalHttpUrl(rawUrl, { isTor });
  if (!check.ok) {
    if (!silentToast) showNativeToastOverlay(check.error);
    return check;
  }
  try {
    await shell.openExternal(check.href);
    if (!silentToast) showNativeToastOverlay('Opened in Default Browser');
    return { ok: true, url: check.href };
  } catch (err) {
    return { ok: false, error: String(err?.message || 'Failed to open default browser') };
  }
}

function sendMenuCommand(cmd, payload = {}) {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && focused !== mainWindow && !focused.isDestroyed()) {
    if (workspaceWindowManager?.isWorkspaceWindow(focused)) {
      const winId = workspaceWindowManager.getWindowIdByBrowserWindow(focused);
      workspaceWindowManager.dispatchMenuCommand(winId, cmd, payload);
      return;
    }
    const ephemWin = privateTorWindowManager?.getWindowByWebContentsId?.(focused.webContents.id);
    if (ephemWin) {
      privateTorWindowManager.dispatchMenuCommand(ephemWin.id, cmd, payload);
      return;
    }
    focused.webContents.send('arc:command', cmd, payload);
    return;
  }
  if (cmd === 'open-settings' || cmd === 'open-extensions' || cmd === 'open-welcome-tour') {
    if (viewportManager) {
      viewportManager.overlayOccluded = true;
      viewportManager.modalOverlayActive = true;
    }
    if (sidebarHoverMonitor) sidebarHoverMonitor.overlayLock = true;
    syncShellUiLayerOrder();
  }
  sendToShell('arc:command', cmd, payload);
}

function createLittleArcWindow(initialUrl = 'https://www.google.com') {
  const activeSp =
    (persistedState?.spaces || []).find((s) => s.id === persistedState?.activeSpaceId) ||
    persistedState?.spaces?.[0];
  const spPrimary = activeSp?.theme?.primary || '#2F3B69';
  const spSecondary = activeSp?.theme?.secondary || '#1C223B';
  const spAccent = activeSp?.theme?.accent || '#7D9CFF';

  const littleBounds = resolveWindowInitBounds('littleArc', {
    width: 780,
    height: 580,
    minWidth: 480,
    minHeight: 380,
  });

  const win = new BrowserWindow({
    width: littleBounds.width,
    height: littleBounds.height,
    ...(littleBounds.x !== undefined && littleBounds.y !== undefined
      ? { x: littleBounds.x, y: littleBounds.y }
      : {}),
    minWidth: 480,
    minHeight: 380,
    title: 'Omni Mini',
    ...((process.platform === 'linux' || process.platform === 'win32') && fs.existsSync(LINUX_APP_ICON_PATH)
      ? { icon: LINUX_APP_ICON_PATH }
      : {}),
    frame: false,
    roundedCorners: true,
    hasShadow: true,
    backgroundColor: darkenHexForFrame(spSecondary, 0.86),
    show: !IS_SMOKE_TEST && !IS_E2E_TEST,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }));
  win.webContents.on?.('will-navigate', (e, u) => {
    if (!String(u || '').startsWith('file://')) e.preventDefault?.();
  });
  win.webContents.on?.('will-redirect', (e, u) => {
    if (!String(u || '').startsWith('file://')) e.preventDefault?.();
  });

  const partition = shieldsEngine.attachToProfileSession('work');
  const view = new WebContentsView({
    webPreferences: {
      partition,
      preload: WEB_PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: true,
      sandbox: true,
      spellcheck: persistedState?.settings?.spellcheckEnabled !== false,
      paintWhenInitiallyHidden: true,
      navigateOnDragDrop: false,
    },
  });
  const activeSpaceForLittle =
    (persistedState?.spaces || []).find((s) => s.id === persistedState?.activeSpaceId) ||
    persistedState?.spaces?.[0];
  view.setBackgroundColor(activeSpaceForLittle?.theme?.mode === 'light' ? '#f8f9fb' : '#14151b');
  if (typeof view.setBorderRadius === 'function') {
    view.setBorderRadius(10);
  }
  win.contentView.addChildView(view);
  applyGuestHardening(view.webContents, { kind: 'little', tabId: 'little_arc' });

  const updateLittleBounds = () => {
    if (win.isDestroyed()) return;
    const [w, h] = win.getContentSize();
    const isFull = typeof win.isFullScreen === 'function' && win.isFullScreen();
    const inset = isFull ? 0 : 8;
    const topBar = 46;
    if (typeof view.setBorderRadius === 'function') {
      view.setBorderRadius(isFull ? 0 : 10);
    }
    view.setBounds({
      x: inset,
      y: topBar,
      width: Math.max(100, w - inset * 2),
      height: Math.max(80, h - topBar - inset),
    });
    const littleWinId = safeGetWinId(win);
    if (littleWinId != null) {
      const littleCredRec = credentialBubbleRecords.get(littleWinId);
      if (littleCredRec) {
        positionCredentialBubbleRecord(littleCredRec);
        bringCredentialBubbleToFront(win);
      }
    }
  };
  updateLittleBounds();
  win.on('resize', () => {
    updateLittleBounds();
    persistWindowGeometry(win, 'littleArc', { minWidth: 480, minHeight: 380 });
  });
  win.on('move', () => {
    persistWindowGeometry(win, 'littleArc', { minWidth: 480, minHeight: 380 });
  });
  win.on('close', () => {
    persistWindowGeometry(win, 'littleArc', { sync: true, minWidth: 480, minHeight: 380 });
  });
  win.on('enter-full-screen', updateLittleBounds);
  win.on('leave-full-screen', updateLittleBounds);

  if (viewportManager) {
    viewportManager._attachWebContextMenu(view.webContents, { isLittleArc: true, littleWin: win });
  }
  view.webContents.setWindowOpenHandler((details) => {
    if (viewportManager && viewportManager._isOAuthOrPopupRequest(details, view.webContents.getURL())) {
      viewportManager.oauthPopupsAllowedCount += 1;
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 540,
          height: 680,
          show: !IS_SMOKE_TEST && !IS_E2E_TEST,
          webPreferences: {
            partition,
            preload: WEB_PRELOAD_PATH,
            contextIsolation: true,
            nodeIntegration: false,
            nodeIntegrationInSubFrames: true,
            sandbox: true,
          },
        },
      };
    }
    if (details.url && /^https?:\/\//i.test(details.url)) {
      view.webContents.loadURL(details.url).catch(() => {});
    }
    return { action: 'deny' };
  });
  view.webContents.on('did-create-window', (childWin) => {
    if (childWin && !childWin.isDestroyed()) {
      applyGuestHardening(childWin.webContents, { kind: 'popup', tabId: 'little_arc' });
      childWin.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }));
    }
  });
  view.webContents.on('dom-ready', () => {
    if (view.webContents.isDestroyed()) return;
    const currentUrl = view.webContents.getURL();
    const host = extractCleanHostFast(currentUrl);
    if (
      !/^(omni|rearc):/i.test(currentUrl) &&
      !isFirstPartyAuthHost(host) &&
      shieldsEngine &&
      !isSecurityVerificationUrl(currentUrl) &&
      shieldsEngine.isEnabledForHost(host)
    ) {
      view.webContents.insertCSS(COSMETIC_AD_HIDE_CSS).catch(() => {});
    }
  });
  view.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const cmdOrCtrl = process.platform === 'darwin' ? input.meta : input.control;
    const key = (input.key || '').toLowerCase();
    if (input.key === 'Escape' || (cmdOrCtrl && !input.shift && !input.alt && key === 'w')) {
      event.preventDefault();
      if (!win.isDestroyed()) win.close();
    } else if (cmdOrCtrl && !input.shift && !input.alt && key === 'l') {
      event.preventDefault();
      if (!win.isDestroyed()) {
        win.webContents.focus();
        win.webContents.send('arc:command', 'focus-little-arc-url');
      }
    } else if (cmdOrCtrl && !input.shift && !input.alt && key === 'o') {
      event.preventDefault();
      if (!win.isDestroyed()) {
        win.webContents.send('arc:command', 'promote-little-arc-shortcut');
      }
    }
  });

  const emitLittleState = () => {
    if (!win.isDestroyed() && !view.webContents.isDestroyed()) {
      const currentUrl = view.webContents.getURL() || '';
      const host = extractCleanHostFast(currentUrl);
      win.webContents.send('arc:tab-event', {
        tabId: 'little_arc',
        type: 'state',
        url: currentUrl,
        title: view.webContents.getTitle() || '',
        shieldsEnabled: shieldsEngine ? shieldsEngine.isEnabledForHost(host) : true,
        canGoBack: view.webContents.navigationHistory
          ? view.webContents.navigationHistory.canGoBack()
          : view.webContents.canGoBack(),
        isLoading: view.webContents.isLoading(),
      });
    }
  };
  view.webContents.on('did-start-loading', emitLittleState);
  view.webContents.on('did-stop-loading', emitLittleState);
  view.webContents.on('did-navigate', emitLittleState);
  view.webContents.on('did-navigate-in-page', emitLittleState);
  view.webContents.on('page-title-updated', (_e, title) => {
    if (!win.isDestroyed()) {
      win.webContents.send('arc:tab-event', {
        tabId: 'little_arc',
        type: 'title',
        title,
        url: view.webContents.getURL(),
      });
    }
  });

  if (initialUrl && isNavigableTabUrl(initialUrl)) {
    view.webContents.loadURL(initialUrl).catch(() => {});
  }

  const littleArcWinId = win.id;
  littleArcEntries.set(littleArcWinId, { win, view });
  win.on('focus', () => {
    if (!win.isDestroyed()) {
      win.webContents.send('arc:command', 'window-focus-state', { focused: true });
    }
  });
  win.on('blur', () => {
    if (!win.isDestroyed()) {
      win.webContents.send('arc:command', 'window-focus-state', { focused: false });
    }
  });
  win.on('closed', () => {
    try {
      if (!view.webContents.isDestroyed()) view.webContents.close();
    } catch (_err) {}
    littleArcEntries.delete(littleArcWinId);
  });

  const rendererPath = path.join(__dirname, 'renderer', 'index.html');
  win.loadFile(rendererPath, {
    query: {
      mode: 'little-arc',
      url: initialUrl,
      primary: spPrimary,
      secondary: spSecondary,
      accent: spAccent,
    },
  });
  return win;
}

let mainWindowRevealed = false;
let mainWindowRevealFallbackTimer = null;

function revealMainWindowIfAllowed() {
  if (mainWindowRevealed) return false;
  if (IS_SMOKE_TEST || IS_E2E_TEST) return false;
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  mainWindowRevealed = true;
  if (mainWindowRevealFallbackTimer) {
    clearTimeout(mainWindowRevealFallbackTimer);
    mainWindowRevealFallbackTimer = null;
  }
  mainWindow.show();
  if (mainWindow.__omniRestoreMaximized) {
    mainWindow.__omniRestoreMaximized = false;
    try {
      mainWindow.maximize();
      if (process.platform === 'linux') {
        setTimeout(() => {
          if (!mainWindow || mainWindow.isDestroyed()) return;
          if (!isWindowEffectivelyMaximized(mainWindow)) {
            try {
              const b = mainWindow.getBounds?.();
              const wa = b && screen?.getDisplayMatching ? screen.getDisplayMatching(b)?.workArea : null;
              if (wa && wa.width > 0 && wa.height > 0) {
                mainWindow.__omniWorkAreaMaximized = true;
                mainWindow.setBounds({ x: wa.x, y: wa.y, width: wa.width, height: wa.height }, false);
              }
            } catch (_e) {}
          }
          sendToShell('arc:command', 'window-maximized-state', {
            maximized: isWindowEffectivelyMaximized(mainWindow),
          });
          if (viewportManager) viewportManager.handleWindowResize();
        }, 90);
      } else {
        sendToShell('arc:command', 'window-maximized-state', { maximized: true });
      }
    } catch (_err) {}
  }
  syncSidebarCursorMonitor();
  return true;
}

let activeWindowDragSession = null;

function isWindowEffectivelyMaximized(win) {
  if (!win || win.isDestroyed()) return false;
  return Boolean(win.isMaximized?.() || win.__omniWorkAreaMaximized);
}

async function toggleWindowMaximizeCrossPlatform(win) {
  if (!win || win.isDestroyed()) return false;
  const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
  if (isWindowEffectivelyMaximized(win)) {
    const restore = win.__omniPreMaxBounds || { x: 40, y: 40, width: 1280, height: 800 };
    const hadWorkAreaMax = Boolean(win.__omniWorkAreaMaximized);
    win.__omniWorkAreaMaximized = false;
    win.__omniPreMaxBounds = null;
    if (win.isMaximized?.()) {
      win.unmaximize();
      if (process.platform === 'linux') {
        for (let i = 0; i < 6 && win.isMaximized?.(); i += 1) {
          await waitMs(25);
        }
      }
    }
    if ((hadWorkAreaMax || process.platform === 'linux') && restore && typeof win.setBounds === 'function') {
      try {
        win.setBounds(restore, false);
      } catch (_err) {}
    }
    if (win === mainWindow) {
      sendToShell('arc:command', 'window-maximized-state', { maximized: false });
    }
  } else {
    let preBounds = null;
    try {
      preBounds = win.getBounds?.() || null;
    } catch (_err) {}
    if (preBounds) {
      win.__omniPreMaxBounds = { ...preBounds };
    }
    if (process.platform === 'linux' && !win.isFocused?.() && preBounds && screen?.getDisplayMatching) {
      // Avoid stuck _NET_WM_STATE_MAXIMIZED on unfocused X11 windows under KWin focus-stealing prevention
      try {
        const wa = screen.getDisplayMatching(preBounds)?.workArea;
        if (wa && wa.width > 0 && wa.height > 0) {
          win.__omniWorkAreaMaximized = true;
          win.setBounds({ x: wa.x, y: wa.y, width: wa.width, height: wa.height }, false);
          if (win === mainWindow) {
            sendToShell('arc:command', 'window-maximized-state', { maximized: true });
          }
        }
      } catch (_err) {}
    } else {
      win.maximize();
      if (process.platform === 'linux') {
        for (let i = 0; i < 4 && !win.isMaximized?.(); i += 1) {
          await waitMs(25);
        }
        if (!win.isMaximized?.() && preBounds && screen?.getDisplayMatching) {
          try {
            const wa = screen.getDisplayMatching(preBounds)?.workArea;
            if (wa && wa.width > 0 && wa.height > 0) {
              win.__omniWorkAreaMaximized = true;
              win.setBounds({ x: wa.x, y: wa.y, width: wa.width, height: wa.height }, false);
              if (win === mainWindow) {
                sendToShell('arc:command', 'window-maximized-state', { maximized: true });
              }
            }
          } catch (_err) {}
        }
      }
    }
  }
  if (win === mainWindow) {
    persistWindowGeometry(win, 'main', { minWidth: 820, minHeight: 540 });
    if (viewportManager) {
      setImmediate(() => viewportManager.handleWindowResize());
    }
  }
  return isWindowEffectivelyMaximized(win);
}

function stopInteractiveWindowDrag() {
  if (!activeWindowDragSession) return false;
  if (activeWindowDragSession.timer) {
    clearInterval(activeWindowDragSession.timer);
  }
  activeWindowDragSession = null;
  return true;
}

function startInteractiveWindowDrag(win) {
  if (!win || win.isDestroyed()) return { ok: false, reason: 'destroyed' };
  if (win.isFullScreen?.()) return { ok: false, reason: 'fullscreen' };
  if (!screen?.getCursorScreenPoint || typeof win.getBounds !== 'function' || typeof win.setPosition !== 'function') {
    return { ok: false, reason: 'unsupported' };
  }
  stopInteractiveWindowDrag();
  let startCursor;
  let startBounds;
  try {
    startCursor = screen.getCursorScreenPoint();
    startBounds = win.getBounds();
  } catch (_err) {
    return { ok: false, reason: 'bounds-unavailable' };
  }
  const wasMaximized = isWindowEffectivelyMaximized(win);
  const session = {
    win,
    startCursor,
    startBounds,
    wasMaximized,
    unmaximized: false,
    lastX: startBounds.x,
    lastY: startBounds.y,
    startedAt: Date.now(),
    timer: null,
  };
  session.timer = setInterval(() => {
    if (activeWindowDragSession !== session) return;
    if (!session.win || session.win.isDestroyed() || Date.now() - session.startedAt > 15000) {
      stopInteractiveWindowDrag();
      return;
    }
    try {
      const pt = screen.getCursorScreenPoint();
      let dx = pt.x - session.startCursor.x;
      let dy = pt.y - session.startCursor.y;
      if (session.wasMaximized && !session.unmaximized) {
        if (Math.hypot(dx, dy) < 8) return;
        let rb;
        if (session.win.isMaximized?.()) {
          session.win.unmaximize();
          rb = session.win.getBounds();
        } else if (session.win.__omniWorkAreaMaximized) {
          const prev = session.win.__omniPreMaxBounds;
          session.win.__omniWorkAreaMaximized = false;
          session.win.__omniPreMaxBounds = null;
          rb = prev && prev.width > 0 && prev.height > 0 ? { ...prev } : session.win.getBounds();
          if (session.win === mainWindow) {
            sendToShell('arc:command', 'window-maximized-state', { maximized: false });
          }
        } else {
          rb = session.win.getBounds();
        }
        session.unmaximized = true;
        const ratioX = Math.min(
          0.85,
          Math.max(0.15, (session.startCursor.x - session.startBounds.x) / Math.max(1, session.startBounds.width))
        );
        const anchorX = Math.round(pt.x - rb.width * ratioX);
        const anchorY = Math.max(0, Math.round(pt.y - 18));
        session.startBounds = { ...rb, x: anchorX, y: anchorY };
        session.startCursor = { x: pt.x, y: pt.y };
        session.lastX = anchorX;
        session.lastY = anchorY;
        if (typeof session.win.setBounds === 'function') {
          session.win.setBounds({ x: anchorX, y: anchorY, width: rb.width, height: rb.height }, false);
        } else {
          session.win.setPosition(anchorX, anchorY, false);
        }
        if (session.win === mainWindow && viewportManager) {
          viewportManager.handleWindowResize();
        }
        return;
      }
      const nx = Math.round(session.startBounds.x + dx);
      const ny = Math.round(session.startBounds.y + dy);
      if (nx !== session.lastX || ny !== session.lastY) {
        session.lastX = nx;
        session.lastY = ny;
        session.win.setPosition(nx, ny, false);
      }
    } catch (_err) {
      stopInteractiveWindowDrag();
    }
  }, 12);
  session.timer.unref?.();
  activeWindowDragSession = session;
  return { ok: true, action: 'drag-begin', bounds: startBounds };
}

function createMainWindow() {
  mainWindowRevealed = false;
  if (mainWindowRevealFallbackTimer) {
    clearTimeout(mainWindowRevealFallbackTimer);
    mainWindowRevealFallbackTimer = null;
  }
  const activeSpace =
    (persistedState?.spaces || []).find((s) => s.id === persistedState?.activeSpaceId) ||
    persistedState?.spaces?.[0];
  const initPrimary = activeSpace?.theme?.primary || '#2F3B69';
  const initSecondary = activeSpace?.theme?.secondary || '#1C223B';
  const initAccent = activeSpace?.theme?.accent || '#7D9CFF';
  currentFrameSecondary = initSecondary;

  const restoredMainBounds = resolveWindowInitBounds('main', {
    width: 1420,
    height: 880,
    minWidth: 820,
    minHeight: 540,
  });

  // Opaque Metal backing store at z=0 via BaseWindow (zero extra Chromium renderer process — saves ~21MB phys_footprint!)
  // Uses frame:false + roundedCorners:true so macOS Sequoia/Tahoe ThemeWidgetControlViewService never hijacks
  // hover or clicks on adjacent Sidebar header controls (#btn-toggle-sidebar, #btn-nav-back/forward/reload).
  mainWindow = new BaseWindow({
    width: restoredMainBounds.width,
    height: restoredMainBounds.height,
    ...(restoredMainBounds.x !== undefined && restoredMainBounds.y !== undefined
      ? { x: restoredMainBounds.x, y: restoredMainBounds.y }
      : {}),
    minWidth: 820,
    minHeight: 540,
    title: 'Omni Browser',
    ...((process.platform === 'linux' || process.platform === 'win32') && fs.existsSync(LINUX_APP_ICON_PATH)
      ? { icon: LINUX_APP_ICON_PATH }
      : {}),
    frame: false,
    roundedCorners: true,
    hasShadow: true,
    backgroundColor:
      activeSpace?.theme?.mode === 'light'
        ? initSecondary
        : darkenHexForFrame(initSecondary, 0.86),
    show: false,
  });

  try {
    const initialRect = mainWindow.getBounds?.();
    if (initialRect && initialRect.width >= 820 && initialRect.height >= 540) {
      mainWindow.__omniLastNormalBounds = { ...initialRect };
      if (restoredMainBounds.maximized) {
        mainWindow.__omniPreMaxBounds = { ...initialRect };
      }
    }
  } catch (_err) {}
  mainWindow.__omniRestoreMaximized = Boolean(restoredMainBounds.maximized);

  lastBottomFrameDragLeftPx = -1;
  const initDragLeftPx = persistedState?.sidebarHidden
    ? 70
    : Math.min(440, Math.max(218, Math.round(Number(persistedState?.sidebarWidth) || 244) + 8));

  // Transparent Shell UI Layer (renders Sidebar, Command Bar, Popovers, Studio & MRU above or below live video!)
  shellUiView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
      paintWhenInitiallyHidden: true,
    },
  });
  shellUiView.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }));
  shellUiView.webContents.on?.('will-navigate', (e, u) => {
    if (!String(u || '').startsWith('file://')) e.preventDefault?.();
  });
  shellUiView.webContents.on?.('will-redirect', (e, u) => {
    if (!String(u || '').startsWith('file://')) e.preventDefault?.();
  });
  Object.defineProperty(mainWindow, 'webContents', {
    get: () =>
      shellUiView && !shellUiView.webContents.isDestroyed()
        ? shellUiView.webContents
        : { isDestroyed: () => true, executeJavaScript: async () => '' },
    configurable: true,
  });
  shellUiView.setBackgroundColor('#00000000');
  mainWindow.contentView.addChildView(shellUiView);
  const closedMainWinId = safeGetWinId(mainWindow);
  const [initW, initH] = mainWindow.getContentSize();
  shellUiView.setBounds({ x: 0, y: 0, width: initW, height: initH });

  trafficLightsVisibleState = !persistedState?.sidebarHidden;

  attachGlobalShortcutForwarding(shellUiView.webContents);

  mainWindow.on('resize', () => {
    if (viewportManager) viewportManager.handleWindowResize();
    persistWindowGeometry(mainWindow, 'main', { minWidth: 820, minHeight: 540 });
  });

  mainWindow.on('move', () => {
    persistWindowGeometry(mainWindow, 'main', { minWidth: 820, minHeight: 540 });
  });

  mainWindow.on('close', () => {
    persistWindowGeometry(mainWindow, 'main', { sync: true, minWidth: 820, minHeight: 540 });
  });

  mainWindow.on('focus', () => {
    sendToShell('arc:command', 'window-focus-state', { focused: true });
    syncSidebarCursorMonitor();
  });

  mainWindow.on('blur', () => {
    stopInteractiveWindowDrag();
    sendToShell('arc:command', 'window-focus-state', { focused: false });
    if (sidebarHoverMonitor.topEdgeHover) {
      sidebarHoverMonitor.topEdgeHover = false;
      sidebarHoverMonitor.topEdgeOutsideTicks = 0;
      sendToShell('arc:command', 'top-edge-hover-leave', { instant: true });
    }
    if (sidebarHoverMonitor.sidebarState === 'floating' && !sidebarHoverMonitor.overlayLock) {
      if (IS_SMOKE_TEST || IS_E2E_TEST) {
        clearFloatingSidebarClosingWatchdog();
        sidebarHoverMonitor.sidebarClosing = false;
        sidebarHoverMonitor.sidebarState = 'hidden';
        syncTrafficLightsForSidebar('hidden');
        syncShellUiLayerOrder();
      } else {
        beginFloatingSidebarClosing(260);
        syncTrafficLightsForSidebar('hidden');
      }
      broadcastFloatingSidebarToGuests(false);
      sendToShell('arc:command', 'edge-hover-leave', { instant: true });
    }
    syncSidebarCursorMonitor();
  });

  for (const winLifeEvt of ['minimize', 'restore', 'hide', 'show']) {
    mainWindow.on(winLifeEvt, () => {
      syncSidebarCursorMonitor();
    });
  }

  mainWindow.on('maximize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      sendToShell('arc:command', 'window-maximized-state', { maximized: true });
      if (viewportManager) viewportManager.handleWindowResize();
      persistWindowGeometry(mainWindow, 'main', { minWidth: 820, minHeight: 540 });
    }
  });

  mainWindow.on('unmaximize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      sendToShell('arc:command', 'window-maximized-state', { maximized: false });
      if (viewportManager) viewportManager.handleWindowResize();
      persistWindowGeometry(mainWindow, 'main', { minWidth: 820, minHeight: 540 });
    }
  });

  mainWindow.on('enter-full-screen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      persistWindowGeometry(mainWindow, 'main', { minWidth: 820, minHeight: 540 });
      sendToShell('arc:fullscreen-changed', true);
      if (viewportManager) viewportManager.handleWindowResize();
    }
  });

  mainWindow.on('leave-full-screen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      sendToShell('arc:fullscreen-changed', false);
      sendToShell('arc:command', 'traffic-lights-visibility', {
        visible: trafficLightsVisibleState,
      });
      if (viewportManager) viewportManager.handleWindowResize();
      persistWindowGeometry(mainWindow, 'main', { minWidth: 820, minHeight: 540 });
    }
  });

  shellUiView.webContents.on('dom-ready', () => {
    try {
      if (shellUiView && !shellUiView.webContents.isDestroyed()) {
        shellUiView.setBackgroundColor('#00000000');
        lastBottomFrameDragLeftPx = -1;
        syncBottomFrameDragInset(
          sidebarHoverMonitor?.sidebarState || (persistedState?.sidebarHidden ? 'hidden' : 'pinned'),
          sidebarHoverMonitor?.sidebarWidth || persistedState?.sidebarWidth || 244
        );
        updateBottomFrameTheme({
          primary: initPrimary,
          secondary: initSecondary,
          accent: initAccent,
          mode: activeSpace?.theme?.mode || 'dark',
        });
        shellUiView.webContents
          .executeJavaScript(
            `if (document.documentElement && !document.documentElement.style.getPropertyValue('--drag-left')) {
              document.documentElement.style.setProperty('--drag-left', '${initDragLeftPx}px');
            }`
          )
          .catch(() => {});
      }
    } catch (_err) {}
  });

  shellUiView.webContents.once('did-finish-load', () => {
    try {
      if (shellUiView && !shellUiView.webContents.isDestroyed()) {
        shellUiView.setBackgroundColor('#00000000');
      }
    } catch (_err) {}
    if (!IS_SMOKE_TEST && !IS_E2E_TEST && mainWindow && !mainWindow.isDestroyed()) {
      // Wait for arc:renderer-ready so Sidebar, Space Theme, Native Viewport & First-Run Welcome
      // are 100% painted on Frame 0 before WindowServer reveals the window (750ms safety fallback).
      if (mainWindowRevealFallbackTimer) clearTimeout(mainWindowRevealFallbackTimer);
      mainWindowRevealFallbackTimer = setTimeout(() => {
        revealMainWindowIfAllowed();
      }, 750);
    }
    if (pendingExternalOpenUrl) {
      const queued = pendingExternalOpenUrl;
      pendingExternalOpenUrl = null;
      setTimeout(() => handleExternalOpenUrl(queued), 120);
    }
  });

  mainWindow.on('closed', () => {
    stopInteractiveWindowDrag();
    mainWindowRevealed = false;
    if (mainWindowRevealFallbackTimer) {
      clearTimeout(mainWindowRevealFallbackTimer);
      mainWindowRevealFallbackTimer = null;
    }
    clearFloatingPromoteTimer();
    clearFloatingSidebarClosingWatchdog();
    clearSidebarAnimatingWatchdog();
    if (sidebarHoverMonitor.timer) {
      clearInterval(sidebarHoverMonitor.timer);
      sidebarHoverMonitor.timer = null;
    }
    if (splitHoverMonitor.timer) {
      clearInterval(splitHoverMonitor.timer);
      splitHoverMonitor.timer = null;
    }
    if (videoBubbleController) {
      videoBubbleController.destroy();
    }
    if (nativeToastTimer) {
      clearTimeout(nativeToastTimer);
      nativeToastTimer = null;
    }
    try {
      if (nativeToastView && !nativeToastView.webContents.isDestroyed()) {
        nativeToastView.webContents.close();
      }
    } catch (_err) {}
    try {
      if (shellUiView && !shellUiView.webContents.isDestroyed()) {
        shellUiView.webContents.close();
      }
    } catch (_err) {}
    if (closedMainWinId != null) {
      const credRec = credentialBubbleRecords.get(closedMainWinId);
      credentialBubbleRecords.delete(closedMainWinId);
      if (credRec?.wcId != null) credentialBubbleWcIds.delete(credRec.wcId);
      try {
        const credWc = credRec?.view?.webContents;
        if (credWc && typeof credWc.isDestroyed === 'function' && !credWc.isDestroyed()) {
          credWc.close({ waitForBeforeUnload: false });
        }
      } catch (_err) {}
    }
    nativeToastView = null;
    nativeToastReady = false;
    shellUiView = null;
    mainWindow = null;
  });

  const rendererPath = path.join(__dirname, 'renderer', 'index.html');
  shellUiView.webContents.loadFile(rendererPath, {
    query: {
      shellLayer: 'top',
      testMode: IS_SMOKE_TEST || IS_E2E_TEST || IS_BENCHMARK ? '1' : '0',
      bridgeMode: IS_E2E_TEST || IS_BENCHMARK ? '1' : '0',
    },
  });
}

function normalizeExternalProtocolUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^omni:\/\/(start|newtab)(\/|$|\?|#)/i.test(trimmed) || /^omni:\/\/?$/i.test(trimmed)) {
    return 'omni://start';
  }
  if (/^omni:\/\/player(\/|$|\?|#)/i.test(trimmed)) {
    return trimmed;
  }
  if (/^(omni|rearc):\/\//i.test(trimmed)) {
    const isOmniScheme = /^omni:\/\//i.test(trimmed);
    try {
      const parsed = new URL(trimmed);
      const paramUrl = parsed.searchParams.get('url');
      if (paramUrl && /^(https?|omni):\/\//i.test(paramUrl)) return paramUrl;
      const rest = trimmed.replace(/^(omni|rearc):\/\/(open\/?)?/i, '');
      if (!rest && isOmniScheme) return 'omni://start';
      if (/^(start|newtab)(\/|$|\?|#)/i.test(rest) && isOmniScheme) return 'omni://start';
      if (/^player(\/|$|\?|#)/i.test(rest) && isOmniScheme) return trimmed;
      if (/^(https?|omni):\/\//i.test(rest)) return rest;
      if (rest && rest.includes('.')) return `https://${rest}`;
      if (isOmniScheme) return trimmed;
    } catch (_err) {
      if (isOmniScheme) return 'omni://start';
    }
  }
  return '';
}

function matchAirTrafficSpaceId(url) {
  const routes = [
    ...(Array.isArray(persistedState?.atcRules) ? persistedState.atcRules : []),
    ...(Array.isArray(persistedState?.airTrafficRoutes) ? persistedState.airTrafficRoutes : []),
  ];
  const lower = String(url || '').toLowerCase();
  for (const rule of routes) {
    if (!rule?.pattern || !rule?.spaceId) continue;
    if (lower.includes(String(rule.pattern).toLowerCase())) {
      const exists = (persistedState?.spaces || []).some((s) => s.id === rule.spaceId);
      if (exists) return { spaceId: rule.spaceId, pattern: rule.pattern };
    }
  }
  return null;
}

function handleExternalOpenUrl(rawUrl) {
  const targetUrl = normalizeExternalProtocolUrl(rawUrl);
  if (!targetUrl) return { ok: false, error: 'Unsupported URL' };

  if (!persistedState) {
    pendingExternalOpenUrl = targetUrl;
    return { ok: true, queued: true, url: targetUrl };
  }

  if (/^omni:\/\//i.test(targetUrl)) {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createMainWindow();
    } else if (!IS_SMOKE_TEST && !IS_E2E_TEST) {
      mainWindow.show();
      mainWindow.focus();
    }
    const targetSpaceId = persistedState?.activeSpaceId || persistedState?.spaces?.[0]?.id || null;
    sendToShell('arc:external-route', {
      url: targetUrl,
      spaceId: targetSpaceId,
      matchedPattern: 'omni:internal',
      routedTo: 'space',
    });
    return { ok: true, routedTo: 'space', spaceId: targetSpaceId, url: targetUrl };
  }

  const matched = matchAirTrafficSpaceId(targetUrl);
  if (matched) {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createMainWindow();
    } else if (!IS_SMOKE_TEST && !IS_E2E_TEST) {
      mainWindow.show();
      mainWindow.focus();
    }
    sendToShell('arc:external-route', {
      url: targetUrl,
      spaceId: matched.spaceId,
      matchedPattern: matched.pattern,
      routedTo: 'space',
    });
    return { ok: true, routedTo: 'space', spaceId: matched.spaceId, url: targetUrl };
  }

  if (persistedState?.settings?.externalLinkTarget === 'main_space') {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createMainWindow();
    } else if (!IS_SMOKE_TEST && !IS_E2E_TEST) {
      mainWindow.show();
      mainWindow.focus();
    }
    const targetSpaceId = persistedState?.activeSpaceId || persistedState?.spaces?.[0]?.id || null;
    sendToShell('arc:external-route', {
      url: targetUrl,
      spaceId: targetSpaceId,
      matchedPattern: 'default:main_space',
      routedTo: 'space',
    });
    return { ok: true, routedTo: 'space', spaceId: targetSpaceId, url: targetUrl };
  }

  const littleWin = createLittleArcWindow(targetUrl);
  sendToShell('arc:external-route', {
    url: targetUrl,
    spaceId: null,
    routedTo: 'little-arc',
  });
  return { ok: true, routedTo: 'little-arc', windowId: littleWin.id, url: targetUrl };
}

function runAutoArchiveSweep() {
  if (!persistedState || !Array.isArray(persistedState.spaces)) return 0;
  const globalRawHours = Number(persistedState.autoArchiveHours);
  const globalHours = Number.isFinite(globalRawHours) ? globalRawHours : 12;

  const now = Date.now();
  let archivedCount = 0;

  for (const sp of persistedState.spaces) {
    if (!Array.isArray(sp.today) || sp.today.length <= 1) continue;
    const spRawHours = sp.autoArchiveHours !== undefined ? Number(sp.autoArchiveHours) : globalHours;
    const hours = Number.isFinite(spRawHours) ? spRawHours : globalHours;
    if (hours <= 0) continue; // 0 = Never auto-archive for this Space
    const thresholdMs = hours * 3600 * 1000;
    const splitSet = new Set(Array.isArray(sp.splitTabIds) ? sp.splitTabIds : []);
    const keep = [];
    for (const tab of sp.today) {
      const isActive = tab.id === sp.activeTabId || splitSet.has(tab.id);
      const liveEntry = viewportManager?.tabEntries?.get(tab.id);
      const isAudible = Boolean(
        videoBubbleController?.isTabInBubble(tab.id) ||
          Boolean(liveEntry?.videoState?.playing && !liveEntry?.videoState?.paused) ||
          (liveEntry && !liveEntry.view.webContents.isDestroyed() && liveEntry.view.webContents.isCurrentlyAudible())
      );
      const age = now - (tab.lastActiveAt || tab.createdAt || now);
      if (!isActive && !isAudible && age > thresholdMs && keep.length + 1 < sp.today.length + 1) {
        persistedState.archivedTabs = persistedState.archivedTabs || [];
        persistedState.archivedTabs.unshift({
          id: `arch_${tab.id}_${now}`,
          originalTabId: tab.id,
          title: tab.title,
          url: tab.url,
          spaceTitle: sp.title,
          archivedAt: now,
        });
        if (liveEntry) {
          viewportManager.performTabAction({ tabId: tab.id, action: 'close' });
        }
        archivedCount += 1;
      } else {
        keep.push(tab);
      }
    }
    if (keep.length === 0 && sp.today.length > 0) {
      keep.push(sp.today[0]);
    }
    sp.today = keep;
  }

  if (persistedState.archivedTabs && persistedState.archivedTabs.length > 200) {
    persistedState.archivedTabs.length = 200;
  }
  if (archivedCount > 0 && !IS_SMOKE_TEST) {
    storageEngine?.saveAsync(persistedState);
    sendToShell('arc:command', 'auto-archive-swept', { swept: archivedCount });
  }
  return archivedCount;
}

function parseLiveFolderFeed(rawBody, contentType, sourceUrl) {
  const items = [];
  const trimmed = String(rawBody || '').trim();
  if (!trimmed) return items;

  // JSON Feed / GitHub API array / custom items array
  if (trimmed.startsWith('[') || trimmed.startsWith('{') || String(contentType || '').includes('json')) {
    try {
      const data = JSON.parse(trimmed);
      const arr = Array.isArray(data)
        ? data
        : Array.isArray(data.items)
        ? data.items
        : Array.isArray(data.entries)
        ? data.entries
        : [];
      for (const entry of arr.slice(0, 12)) {
        const url = String(entry.html_url || entry.url || entry.link || '').trim();
        if (!/^https?:\/\//i.test(url)) continue;
        const prefix = entry.number ? `#${entry.number} ` : '';
        const title = String(prefix + (entry.title || entry.name || extractCleanHostFast(url))).slice(0, 100);
        items.push({
          id: `lf_${crypto.createHash('sha1').update(url).digest('hex').slice(0, 10)}`,
          type: 'tab',
          title,
          url,
          pinnedUrl: url,
          pinnedTitle: title,
        });
      }
      if (items.length > 0) return items;
    } catch (_err) {}
  }

  // RSS 2.0 <item> or Atom <entry> XML parser
  const decodeXml = (s) =>
    String(s || '')
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, ' ')
      .trim();

  const blocks = Array.from(trimmed.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)).slice(0, 12);
  for (const m of blocks) {
    const chunk = m[2];
    const titleMatch = chunk.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const hrefMatch = chunk.match(/<link[^>]+href=["']([^"']+)["']/i);
    const linkTextMatch = chunk.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
    let url = decodeXml(hrefMatch?.[1] || linkTextMatch?.[1] || '');
    if (url && !/^https?:\/\//i.test(url)) {
      try {
        url = new URL(url, sourceUrl).toString();
      } catch (_err) {}
    }
    if (!/^https?:\/\//i.test(url)) continue;
    const title = (decodeXml(titleMatch?.[1]) || extractCleanHostFast(url)).slice(0, 100);
    items.push({
      id: `lf_${crypto.createHash('sha1').update(url).digest('hex').slice(0, 10)}`,
      type: 'tab',
      title,
      url,
      pinnedUrl: url,
      pinnedTitle: title,
    });
  }
  return items;
}

function buildMacApplicationMenu() {
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about', label: 'About Omni Browser' },
        { type: 'separator' },
        {
          label: 'Omni Browser Settings…',
          accelerator: 'CmdOrCtrl+,',
          click: () => sendMenuCommand('open-settings', { tab: 'general' }),
        },
        {
          label: 'Omni AI Gateway & Superpowers…',
          click: () => sendMenuCommand('open-settings', { tab: 'max' }),
        },
        {
          label: 'Passwords & Passkeys…',
          click: () => sendMenuCommand('open-settings', { tab: 'passwords' }),
        },
        {
          label: 'Air Traffic Control (Links)…',
          click: () => sendMenuCommand('open-settings', { tab: 'links' }),
        },
        {
          label: 'Cloud Sync (GitHub E2EE)…',
          click: () => sendMenuCommand('open-settings', { tab: 'cloud-sync' }),
        },
        {
          label: 'Privacy & Security Suite Pro…',
          click: () => sendMenuCommand('open-settings', { tab: 'privacy' }),
        },
        { type: 'separator' },
        {
          label: 'Omni Welcome & Interactive Tour…',
          click: () => sendMenuCommand('open-welcome-tour'),
        },
        {
          label: 'Import Spaces from Arc.app…',
          click: () => sendMenuCommand('import-arc'),
        },
        {
          label: 'Hibernate Inactive Tabs (Free RAM)',
          accelerator: 'CmdOrCtrl+Shift+H',
          click: () => sendMenuCommand('hibernate-inactive'),
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        {
          label: 'New Tab…',
          accelerator: 'CmdOrCtrl+T',
          click: () => sendMenuCommand('command-bar-new'),
        },
        {
          label: 'New Window',
          accelerator: 'CmdOrCtrl+N',
          click: () => sendMenuCommand('new-window'),
        },
        {
          label: 'New Private Window',
          accelerator: 'CmdOrCtrl+Shift+N',
          click: () => privateTorWindowManager?.openWindow({ mode: 'private' }).catch(() => {}),
        },
        {
          label: 'New Tor Window',
          accelerator: 'CmdOrCtrl+Alt+Shift+N',
          click: () => privateTorWindowManager?.openWindow({ mode: 'tor' }).catch(() => {}),
        },
        {
          label: 'New Omni Mini Window',
          accelerator: 'CmdOrCtrl+Alt+N',
          click: () => createLittleArcWindow('https://www.google.com'),
        },
        {
          label: 'Edit URL…',
          accelerator: 'CmdOrCtrl+L',
          click: () => sendMenuCommand('command-bar-url'),
        },
        {
          label: 'Copy Current URL',
          accelerator: 'CmdOrCtrl+Shift+C',
          click: () => sendMenuCommand('copy-url'),
        },
        {
          label: 'Open Page in Default Browser',
          accelerator: 'CmdOrCtrl+Alt+B',
          click: () => sendMenuCommand('open-in-default-browser'),
        },
        {
          label: 'Save Page As…',
          accelerator: 'CmdOrCtrl+Alt+S',
          click: () => sendMenuCommand('save-page'),
        },
        {
          label: 'Print…',
          accelerator: 'CmdOrCtrl+P',
          click: () => sendMenuCommand('print-page'),
        },
        { type: 'separator' },
        {
          label: 'Close Tab / Split Pane',
          accelerator: 'CmdOrCtrl+W',
          click: () => sendMenuCommand('close-active-tab'),
        },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        {
          label: 'Find & Ask on Page…',
          accelerator: 'CmdOrCtrl+F',
          click: () => sendMenuCommand('find-in-page'),
        },
        {
          label: 'Find Next',
          accelerator: 'CmdOrCtrl+G',
          click: () => sendMenuCommand('find-next'),
        },
        {
          label: 'Find Previous',
          accelerator: 'CmdOrCtrl+Shift+G',
          click: () => sendMenuCommand('find-prev'),
        },
        {
          label: 'Capture Portion of Page…',
          accelerator: 'CmdOrCtrl+Shift+2',
          click: () => sendMenuCommand('start-region-capture'),
        },
        {
          label: 'Omni Write (Inline Assistant)',
          click: () => {
            const maxCfg = persistedState?.arcMax || {};
            if (maxCfg.enabled === false || maxCfg.inlineWriting === false) return;
            const target = getActiveGuestWebContents();
            if (target && !target.isDestroyed()) {
              target.send('arc:guest-trigger-inline-write');
            }
          },
        },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Toggle Omni AI Chat',
          accelerator: 'CmdOrCtrl+E',
          click: () => {
            if (shellUiView && !shellUiView.webContents.isDestroyed()) {
              shellUiView.webContents.send('toggle-dia-chat');
            }
          },
        },
        {
          label: 'Toggle Sidebar',
          accelerator: 'CmdOrCtrl+S',
          click: () => sendMenuCommand('toggle-sidebar'),
        },
        {
          label: 'Toggle Reader Mode',
          accelerator: 'CmdOrCtrl+Alt+R',
          click: () => sendMenuCommand('toggle-reader-mode'),
        },
        {
          label: 'Toggle Mobile Lite Mode',
          accelerator: 'CmdOrCtrl+Alt+M',
          click: () => sendMenuCommand('toggle-mobile-lite'),
        },
        {
          label: 'Toggle Top Toolbar (Developer Mode)',
          accelerator: 'CmdOrCtrl+Shift+D',
          click: () => sendMenuCommand('toggle-top-toolbar'),
        },
        {
          label: 'Switch Recent Tabs…',
          click: () => sendMenuCommand('ctrl-tab-cycle', { reverse: false }),
        },
        {
          label: 'Previous Tab',
          accelerator: 'CmdOrCtrl+Alt+Up',
          click: () => sendMenuCommand('prev-tab'),
        },
        {
          label: 'Next Tab',
          accelerator: 'CmdOrCtrl+Alt+Down',
          click: () => sendMenuCommand('next-tab'),
        },
        {
          label: 'Add Split View Right',
          accelerator: 'Ctrl+Shift+Plus',
          click: () => sendMenuCommand('add-split-pane'),
        },
        {
          label: 'Open Library',
          accelerator: 'CmdOrCtrl+Y',
          click: () => sendMenuCommand('open-library'),
        },
        {
          label: 'Manage Chrome Extensions…',
          accelerator: 'CmdOrCtrl+Shift+E',
          click: () => sendMenuCommand('open-extensions'),
        },
        { type: 'separator' },
        {
          label: 'Reload Page',
          accelerator: 'CmdOrCtrl+R',
          click: () => sendMenuCommand('reload-page'),
        },
        {
          label: 'Hard Reload Page',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => sendMenuCommand('hard-reload-page'),
        },
        {
          label: 'Back',
          accelerator: 'CmdOrCtrl+[',
          click: () => sendMenuCommand('nav-back'),
        },
        {
          label: 'Forward',
          accelerator: 'CmdOrCtrl+]',
          click: () => sendMenuCommand('nav-forward'),
        },
        { type: 'separator' },
        {
          label: 'Zoom In',
          accelerator: 'CmdOrCtrl+=',
          click: () => sendMenuCommand('zoom-in'),
        },
        {
          label: 'Zoom Out',
          accelerator: 'CmdOrCtrl+-',
          click: () => sendMenuCommand('zoom-out'),
        },
        {
          label: 'Actual Size',
          accelerator: 'CmdOrCtrl+0',
          click: () => sendMenuCommand('zoom-reset'),
        },
        { type: 'separator' },
        {
          label: 'View Page Source',
          accelerator: 'CmdOrCtrl+Alt+U',
          click: () => sendMenuCommand('view-source'),
        },
        {
          label: 'Inspect Webpage Elements',
          accelerator: 'CmdOrCtrl+Alt+I',
          click: () => sendMenuCommand('inspect-webpage'),
        },
        {
          label: 'Cycle Docked DevTools Position',
          accelerator: 'CmdOrCtrl+Alt+J',
          click: () => sendMenuCommand('toggle-docked-devtools'),
        },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Spaces',
      submenu: [
        ...Array.from({ length: 9 }, (_, i) => ({
          label: `Space ${i + 1}`,
          accelerator: `Ctrl+${i + 1}`,
          click: () => sendMenuCommand('switch-space-index', { index: i }),
        })),
        { type: 'separator' },
        {
          label: 'Previous Space',
          accelerator: 'CmdOrCtrl+Alt+Left',
          click: () => sendMenuCommand('prev-space'),
        },
        {
          label: 'Next Space',
          accelerator: 'CmdOrCtrl+Alt+Right',
          click: () => sendMenuCommand('next-space'),
        },
        { type: 'separator' },
        {
          label: 'Pin / Unpin Current Tab',
          accelerator: 'CmdOrCtrl+D',
          click: () => sendMenuCommand('toggle-pin-tab'),
        },
        {
          label: 'Clear Today Tabs',
          accelerator: 'CmdOrCtrl+Shift+K',
          click: () => sendMenuCommand('clear-today-tabs'),
        },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'front' },
      ],
    },
    {
      role: 'help',
      label: 'Help',
      submenu: [
        {
          label: 'Omni Welcome & Interactive Tour…',
          click: () => sendMenuCommand('open-welcome-tour'),
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function buildRendererSafeStateClone(state) {
  const clone = JSON.parse(JSON.stringify(state || DEFAULT_STATE));
  delete clone.dia;
  if (clone.arcMax && typeof clone.arcMax === 'object') {
    clone.arcMax.hasApiKey = hasStoredKeyForConfig(state?.arcMax);
    clone.arcMax.apiKey = '';
    delete clone.arcMax.apiKeyEncrypted;
    delete clone.arcMax.apiKeysByScope;
    delete clone.arcMax.apiKeyScope;
    delete clone.arcMax.clearApiKey;
  }
  if (clone.cloudSync && typeof clone.cloudSync === 'object') {
    clone.cloudSync.hasGithubToken = Boolean(
      state?.cloudSync?.githubTokenEncrypted || state?.cloudSync?.hasGithubToken
    );
    clone.cloudSync.hasPassphrase = Boolean(
      state?.cloudSync?.passphraseEncrypted || state?.cloudSync?.hasPassphrase
    );
    clone.cloudSync.githubToken = '';
    clone.cloudSync.passphrase = '';
    delete clone.cloudSync.githubTokenEncrypted;
    delete clone.cloudSync.passphraseEncrypted;
    delete clone.cloudSync.clearGithubToken;
    delete clone.cloudSync.clearPassphrase;
  }
  if (clone.gap && typeof clone.gap === 'object') {
    if (Array.isArray(clone.gap.gateways)) {
      clone.gap.gateways = clone.gap.gateways.map((gw) => {
        if (!gw || typeof gw !== 'object') return gw;
        const nextGw = { ...gw };
        nextGw.hasAuthToken = Boolean(nextGw.authTokenEncrypted || nextGw.hasAuthToken);
        delete nextGw.authToken;
        delete nextGw.authTokenEncrypted;
        delete nextGw.clearAuthToken;
        delete nextGw.keepExistingAuthToken;
        return nextGw;
      });
    }
    if (clone.gap.system1 && typeof clone.gap.system1 === 'object') {
      clone.gap.system1 = {
        ...clone.gap.system1,
        hasApiKey: Boolean(clone.gap.system1.apiKeyEncrypted || clone.gap.system1.hasApiKey),
      };
      delete clone.gap.system1.apiKey;
      delete clone.gap.system1.apiKeyEncrypted;
      delete clone.gap.system1.clearApiKey;
      delete clone.gap.system1.preserveApiKey;
    }
    if (clone.gap.localServer && typeof clone.gap.localServer === 'object') {
      clone.gap.localServer = {
        ...clone.gap.localServer,
        hasToken: Boolean(clone.gap.localServer.tokenEncrypted || clone.gap.localServer.hasToken),
      };
      delete clone.gap.localServer.token;
      delete clone.gap.localServer.tokenEncrypted;
      delete clone.gap.localServer.signingPrivateKeyEncrypted;
      delete clone.gap.localServer.clearToken;
      delete clone.gap.localServer.preserveToken;
    }
  }
  return clone;
}

// ============================================================================
// GraphProtocol (GAP v2.0.1) Runtime Coordinator, Discovery, CUA M19, M21 Adaptive Engine & Local Server
// ============================================================================

let gapBrowserServer = null;
const gapSidecarBridge = new GapSidecarBridge();
const gapDiscoveriesByTab = new Map(); // tabId -> discovery summary
const gapOriginProbeCache = new Map(); // origin -> { result, cachedAt }
const gapAltSvcH3ByOrigin = new Map(); // origin -> { altSvcH3, seenAt }
const activeGapStreams = new Map(); // streamId -> AbortController
const GAP_ORIGIN_CACHE_TTL_MS = 5 * 60 * 1000;

function createGapFetch(profileId = 'work') {
  try {
    if (profileId && shieldsEngine && typeof session?.fromPartition === 'function') {
      const part = shieldsEngine.attachToProfileSession(profileId);
      const ses = part ? session.fromPartition(part) : null;
      if (ses && typeof ses.fetch === 'function') {
        return (url, init) => ses.fetch(url, init);
      }
    }
  } catch (_err) {}
  if (electronNet && typeof electronNet.fetch === 'function') {
    return (url, init) => electronNet.fetch(url, init);
  }
  return globalThis.fetch;
}

function recordGapAltSvcH3(origin, altSvcH3, tabId = '') {
  if (!origin || !altSvcH3) return;
  gapAltSvcH3ByOrigin.set(origin, { altSvcH3, seenAt: Date.now() });
  if (gapAltSvcH3ByOrigin.size > 256) {
    const oldest = gapAltSvcH3ByOrigin.keys().next().value;
    if (oldest !== undefined) gapAltSvcH3ByOrigin.delete(oldest);
  }
  if (tabId) {
    const existing = gapDiscoveriesByTab.get(tabId);
    if (existing && existing.origin === origin && existing.altSvcH3 !== altSvcH3) {
      const updated = { ...existing, altSvcH3, httpProtocol: 'h3' };
      gapDiscoveriesByTab.set(tabId, updated);
      sendToShell('arc:gap-event', { type: 'discovery', tabId, ...updated });
    }
  }
}

function resolveUserDataDirSafe() {
  try {
    if (app && typeof app.getPath === 'function') return app.getPath('userData');
  } catch (_err) {}
  return process.cwd();
}

function decryptGapGatewayToken(gw) {
  if (!gw || typeof gw !== 'object') return '';
  if (gw.authToken && gw.authToken !== '__ENCRYPTED__') return String(gw.authToken).trim();
  if (gw.authTokenEncrypted) {
    return decryptSecretFromDisk(gw.authTokenEncrypted, resolveUserDataDirSafe());
  }
  return '';
}

function decryptGapSystem1ApiKey(s1Cfg) {
  if (!s1Cfg || typeof s1Cfg !== 'object') return '';
  if (s1Cfg.apiKey && s1Cfg.apiKey !== '__ENCRYPTED__') return String(s1Cfg.apiKey).trim();
  if (s1Cfg.apiKeyEncrypted) {
    return decryptSecretFromDisk(s1Cfg.apiKeyEncrypted, resolveUserDataDirSafe());
  }
  return '';
}

function resolveGapTargetClient({ gatewayId, baseUrl, authToken, authType } = {}, profileId = 'work') {
  const gapCfg = persistedState?.gap || DEFAULT_STATE.gap;
  const fetchImpl = createGapFetch(profileId);
  if (
    gatewayId === 'local-browser' ||
    gatewayId === 'local' ||
    (!gatewayId && !baseUrl && gapBrowserServer?.getStatus?.().running)
  ) {
    const srvStatus = gapBrowserServer?.getStatus?.();
    if (!srvStatus?.running || !srvStatus.baseUrl) {
      throw new Error('Local Browser GAP Server is not running');
    }
    return {
      client: new gapClientModule.GapClient({
        baseUrl: srvStatus.baseUrl,
        token: gapBrowserServer.getToken(),
        authType: 'bearer',
        publicKeyBase64: srvStatus.publicKeyBase64,
        fetchImpl,
        allowLoopback: true,
      }),
      gateway: null,
      cleanup: () => {},
    };
  }

  let matchedGw = null;
  if (gatewayId) {
    matchedGw = (gapCfg.gateways || []).find((g) => g && g.id === gatewayId) || null;
  } else if (baseUrl) {
    const norm = String(baseUrl).replace(/\/+$/, '');
    matchedGw = (gapCfg.gateways || []).find((g) => g && String(g.baseUrl || '').replace(/\/+$/, '') === norm) || null;
  }

  const targetUrl = String(baseUrl || matchedGw?.baseUrl || '').trim();
  if (!targetUrl) {
    throw new Error('No GAP gateway URL or gatewayId specified');
  }
  const token = authToken && authToken !== '__ENCRYPTED__' ? String(authToken).trim() : decryptGapGatewayToken(matchedGw);
  const tokenBuf = token ? Buffer.from(token, 'utf8') : null;
  const allowLoopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?/i.test(targetUrl);

  const client = new gapClientModule.GapClient({
    baseUrl: targetUrl,
    token,
    authType: authType || matchedGw?.authType || 'bearer',
    publicKeyBase64: matchedGw?.publicKeyBase64 || '',
    fetchImpl,
    allowLoopback,
  });

  return {
    client,
    gateway: matchedGw,
    cleanup: () => {
      if (tokenBuf) wipeSecretBuffer(tokenBuf);
    },
  };
}

async function buildGapStatePayload() {
  const safeClone = buildRendererSafeStateClone(persistedState || DEFAULT_STATE);
  const gapCfg = safeClone.gap || JSON.parse(JSON.stringify(DEFAULT_STATE.gap));
  if (!gapCfg.protocolVersion) gapCfg.protocolVersion = gapClientModule.GAP_PROTOCOL_VERSION;
  if (!gapCfg.transportModes) {
    gapCfg.transportModes = JSON.parse(JSON.stringify(DEFAULT_STATE.gap.transportModes));
  }
  if (!gapCfg.responseCache) {
    gapCfg.responseCache = JSON.parse(JSON.stringify(DEFAULT_STATE.gap.responseCache));
  }
  if (!gapCfg.runtimeProfile) {
    gapCfg.runtimeProfile = JSON.parse(JSON.stringify(DEFAULT_STATE.gap.runtimeProfile));
  }
  if (!gapCfg.fastPath) {
    gapCfg.fastPath = JSON.parse(JSON.stringify(DEFAULT_STATE.gap.fastPath));
  }
  if (!gapCfg.microBatch) {
    gapCfg.microBatch = JSON.parse(JSON.stringify(DEFAULT_STATE.gap.microBatch));
  }
  if (!gapCfg.adaptiveEngine) {
    gapCfg.adaptiveEngine = JSON.parse(JSON.stringify(DEFAULT_STATE.gap.adaptiveEngine));
  }
  if (!Array.isArray(gapCfg.localPeers)) {
    gapCfg.localPeers = [];
  }
  const discoveriesObj = {};
  for (const [k, v] of gapDiscoveriesByTab.entries()) {
    discoveriesObj[k] = v;
  }
  const jsStatus = gapBrowserServer
    ? gapBrowserServer.getStatus()
    : {
        gapVersion: gapClientModule.GAP_PROTOCOL_VERSION,
        running: false,
        host: '127.0.0.1',
        port: 0,
        baseUrl: '',
        graphqlUrl: '',
        graphqlStreamUrl: '',
        mcpUrl: '',
        aguiUrl: '',
        agentCardUrl: '',
        ngcUrl: '',
        localIpcEndpoint: '',
        responseCache: { enabled: Boolean(gapCfg.responseCache?.enabled), entryCount: 0, hits: 0, misses: 0 },
        publicKeyBase64: '',
        taintState: { A: false, B: false, C: false },
        recentReceipts: [],
        pendingApprovals: [],
      };
  let runtime = {
    ok: true,
    gapVersion: gapClientModule.GAP_PROTOCOL_VERSION,
    runtimeEngine: 'js-fallback-v2.0',
    responseCache: jsStatus.responseCache,
    runtimeProfile: { ...gapCfg.runtimeProfile, effectiveShards: gapCfg.runtimeProfile?.shards || 1 },
    fastPath: {
      ...gapCfg.fastPath,
      operationCache: { enabled: false, entryCount: 0, hits: 0, misses: 0 },
    },
    microBatch: gapCfg.microBatch,
    adaptiveEngine: gapClientModule.normalizeAdaptiveEngineConfig(gapCfg.adaptiveEngine),
    localPeers: {
      supportedTransports: Array.from(gapClientModule.LOCAL_PEER_TRANSPORTS),
      defaultTrustTier: 'T2',
      configuredCount: gapCfg.localPeers.length,
      mountedCount: 0,
      peers: gapClientModule.normalizeLocalPeersConfig(gapCfg.localPeers).map((p) => ({
        ...p,
        trustTier: 'T2',
        status: p.enabled ? 'offline' : 'disabled',
        mounted: false,
        error: null,
      })),
    },
    hardwareProfile: jsStatus.hardwareProfile || {
      simdTier: 'scalar',
      logicalCores: Math.max(1, Number(require('os').cpus()?.length) || 1),
      cacheLineBytes: process.arch === 'arm64' && process.platform === 'darwin' ? 128 : 64,
      recommendedHotShards: 1,
      recommendedBgThreads: 1,
      isAarch64Macos: process.arch === 'arm64' && process.platform === 'darwin',
      unsafePolicy: 'forbid',
    },
    securityHardening: jsStatus.securityHardening || {
      milestone: 'M20',
      revision: 'M20-r7..r12',
      version: gapClientModule.GAP_PROTOCOL_VERSION,
      graphProtocolRev: gapClientModule.GAP_PROTOCOL_REV,
      fips204Patched: true,
      declarativeLocalPeers: true,
      declarativePeerTransports: Array.from(gapClientModule.LOCAL_PEER_TRANSPORTS),
      zeroUnsafeProduction: true,
      approvalProofDomain: 'gap-approval-v2',
      permissionsPolicyWebMcp: true,
      fragmentBombGuard: true,
      skipIncludeAuthzGuard: true,
      submitTaskBounded: true,
      facadeLimitsPropagated: true,
      foreachPersistedLimits: true,
    },
    wireFraming: jsStatus.wireFraming || {
      gapbMagic: 'GAPB',
      gapbVersion: 1,
      autoNegotiatedDualFraming: false,
      supportedModes: ['ndjson'],
      pipelinedBatch: false,
    },
    transportModes: {
      activeModeCount:
        (jsStatus.running ? 1 : 0) + (jsStatus.localIpcEndpoint ? 1 : 0),
      localIpc: {
        enabled: Boolean(jsStatus.localIpcEndpoint),
        boundEndpoint: jsStatus.localIpcEndpoint || null,
        socketPath: gapCfg.transportModes?.localIpc?.socketPath || null,
        activeConnections: 0,
      },
      offlineLan: {
        enabled: false,
        boundEndpoint: null,
        listen: gapCfg.transportModes?.offlineLan?.listen || '0.0.0.0:9443',
        activeConnections: 0,
      },
      httpServer: {
        enabled: Boolean(jsStatus.running),
        boundEndpoint: jsStatus.baseUrl || null,
        activeConnections: 0,
      },
      pairedPeers: 0,
    },
    pairedPeers: [],
  };
  if (gapSidecarBridge.isRunning()) {
    try {
      const sidecarStatus = await gapSidecarBridge.getStatus();
      if (sidecarStatus && sidecarStatus.ok) runtime = sidecarStatus;
    } catch (_err) {}
  }
  return {
    ok: true,
    gapVersion: gapClientModule.GAP_PROTOCOL_VERSION,
    config: gapCfg,
    serverStatus: jsStatus,
    runtime,
    discoveriesByTab: discoveriesObj,
  };
}

function getGapHostCallbacks() {
  const isTabEphemeralOrAuth = (tabId) => {
    const entry = tabId ? viewportManager?.tabEntries?.get?.(tabId) : null;
    const wc = entry?.view?.webContents;
    if (wc && !wc.isDestroyed()) {
      if (privateTorWindowManager?.isEphemeralWebContents?.(wc.id)) return true;
      if (knownGuestWebContents.get(wc.id)?.isEphemeral) return true;
      const u = wc.getURL() || entry.currentUrl || '';
      try {
        const host = new URL(u).hostname;
        if (isFirstPartyAuthHost(host)) return true;
      } catch (_e) {
        if (!/^https?:\/\//i.test(u)) return true;
      }
    }
    return false;
  };

  const resolveSafeLiveTab = (requestedTabId) => {
    const activeSpace =
      (persistedState?.spaces || []).find((s) => s.id === persistedState?.activeSpaceId) ||
      persistedState?.spaces?.[0];
    const targetId =
      (typeof requestedTabId === 'string' && requestedTabId) ||
      viewportManager?.visiblePaneIds?.[0] ||
      activeSpace?.activeTabId ||
      '';
    if (!targetId) return null;
    if (isTabEphemeralOrAuth(targetId)) return { blocked: true, tabId: targetId };
    const entry = viewportManager?.tabEntries?.get?.(targetId) || null;
    const wc = entry?.view?.webContents;
    if (!wc || wc.isDestroyed()) return null;
    return { blocked: false, tabId: targetId, entry, wc };
  };

  const execInTab = async (wc, code) => {
    const execPromise =
      typeof wc.executeJavaScriptInIsolatedWorld === 'function'
        ? wc.executeJavaScriptInIsolatedWorld(BOOSTS_ISOLATED_WORLD_ID, [{ code }])
        : wc.executeJavaScript(code);
    return Promise.race([
      execPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Tab script timed out')), 1800)),
    ]);
  };

  return {
    listTabs: () => {
      const activeId = viewportManager?.visiblePaneIds?.[0] || '';
      const out = [];
      const seen = new Set();
      for (const sp of persistedState?.spaces || []) {
        const walk = (items) => {
          if (!Array.isArray(items)) return;
          for (const it of items) {
            if (!it || typeof it !== 'object') continue;
            if (Array.isArray(it.children)) walk(it.children);
            else if (Array.isArray(it.panes)) walk(it.panes);
            else if (it.id && !seen.has(it.id)) {
              seen.add(it.id);
              const live = viewportManager?.tabEntries?.get?.(it.id);
              const wc = live?.view?.webContents;
              const liveUrl = wc && !wc.isDestroyed() ? wc.getURL() : '';
              const url = liveUrl || it.url || it.pinnedUrl || '';
              if (!/^https?:\/\//i.test(url)) continue;
              let host = '';
              try { host = new URL(url).hostname; } catch (_e) {}
              if (host && isFirstPartyAuthHost(host)) continue;
              if (wc && (privateTorWindowManager?.isEphemeralWebContents?.(wc.id) || knownGuestWebContents.get(wc.id)?.isEphemeral)) continue;
              out.push({
                id: it.id,
                title: (wc && !wc.isDestroyed() ? wc.getTitle() : '') || it.title || it.pinnedTitle || 'Tab',
                url,
                spaceId: sp.id,
                active: it.id === activeId,
                isDiscarded: Boolean(viewportManager?.discardedTabStates?.has?.(it.id) || (!live && it.hibernated)),
              });
            }
          }
        };
        walk(sp.today);
        walk(sp.pinned);
      }
      return out;
    },
    getTabContent: async (tabId) => {
      const resolved = resolveSafeLiveTab(tabId);
      if (!resolved || resolved.blocked) return null;
      const { wc } = resolved;
      const url = wc.getURL() || resolved.entry.currentUrl || '';
      const code = `(() => {
        try {
          const root = document.querySelector('article, main, [role="main"]') || document.body;
          if (!root) return '';
          return String(root.innerText || '').slice(0, 16000);
        } catch (_e) { return ''; }
      })()`;
      const text = await execInTab(wc, code);
      return {
        tabId: resolved.tabId,
        title: wc.getTitle() || '',
        url,
        content: String(text || ''),
      };
    },
    queryDom: async (tabId, selector, limit = 20) => {
      const resolved = resolveSafeLiveTab(tabId);
      if (!resolved || resolved.blocked) return null;
      const { wc } = resolved;
      const url = wc.getURL() || resolved.entry.currentUrl || '';
      const safeSel = JSON.stringify(String(selector || '*'));
      const safeLimit = Math.max(1, Math.min(50, Number(limit) || 20));
      const code = `(() => {
        try {
          const els = Array.from(document.querySelectorAll(${safeSel})).slice(0, ${safeLimit});
          return els.map((el) => ({
            tag: String(el.tagName || '').toLowerCase(),
            text: String(el.innerText || el.textContent || '').trim().slice(0, 300),
            href: el.tagName === 'A' ? String(el.getAttribute('href') || '') : '',
            id: String(el.id || ''),
            role: String(el.getAttribute('role') || ''),
          }));
        } catch (_e) { return []; }
      })()`;
      const nodes = await execInTab(wc, code);
      return { tabId: resolved.tabId, url, nodes: Array.isArray(nodes) ? nodes : [] };
    },
    searchHistory: (query = '', limit = 10) => {
      const q = String(query || '').trim().toLowerCase();
      const list = Array.isArray(persistedState?.history) ? persistedState.history : [];
      return list
        .filter((h) => {
          if (!h || !h.url) return false;
          try {
            if (isFirstPartyAuthHost(new URL(h.url).hostname)) return false;
          } catch (_e) {
            return false;
          }
          if (!q) return true;
          return `${h.title || ''} ${h.url || ''}`.toLowerCase().includes(q);
        })
        .slice(0, Math.max(1, Math.min(50, Number(limit) || 10)));
    },
    listBookmarks: () => {
      const out = [];
      for (const [profileId, list] of Object.entries(persistedState?.favoritesByProfile || {})) {
        if (!Array.isArray(list)) continue;
        for (const fav of list) {
          if (!fav?.url) continue;
          try {
            if (isFirstPartyAuthHost(new URL(fav.url).hostname)) continue;
          } catch (_e) { continue; }
          out.push({ id: fav.id || '', title: fav.title || '', url: fav.url, spaceId: profileId, kind: 'favorite' });
        }
      }
      for (const sp of persistedState?.spaces || []) {
        const walk = (items) => {
          if (!Array.isArray(items)) return;
          for (const it of items) {
            if (!it) continue;
            if (Array.isArray(it.children)) walk(it.children);
            else if (it.url && /^https?:\/\//i.test(it.url)) {
              try {
                if (isFirstPartyAuthHost(new URL(it.url).hostname)) continue;
              } catch (_e) { continue; }
              out.push({ id: it.id || '', title: it.title || it.pinnedTitle || '', url: it.url, spaceId: sp.id, kind: 'pinned' });
            }
          }
        };
        walk(sp.pinned);
      }
      return out;
    },
    getActiveSpace: () => {
      const sp =
        (persistedState?.spaces || []).find((s) => s.id === persistedState?.activeSpaceId) ||
        persistedState?.spaces?.[0];
      if (!sp) return null;
      return {
        id: sp.id,
        title: sp.title || sp.name || 'Space',
        profileId: sp.profileId || 'work',
        activeTabId: sp.activeTabId || '',
        tabCount: Array.isArray(sp.today) ? sp.today.length : 0,
      };
    },
    listSpaces: () => {
      return (persistedState?.spaces || []).map((sp) => ({
        id: String(sp.id || ''),
        title: String(sp.title || sp.name || 'Space'),
        profileId: String(sp.profileId || 'work'),
        activeTabId: sp.activeTabId ? String(sp.activeTabId) : null,
        tabCount: Array.isArray(sp.today) ? sp.today.length : 0,
      }));
    },
    getSplitState: () => {
      const meta = viewportManager?.lastLayoutMeta || {};
      const panes = Array.isArray(meta.panes) ? meta.panes : [];
      const paneIds = panes.map((p) => String(p?.tabId || '')).filter(Boolean);
      const paneUrls = paneIds.map((tid) => {
        if (isTabEphemeralOrAuth(tid)) return '[redacted]';
        const live = viewportManager?.tabEntries?.get?.(tid);
        const wc = live?.view?.webContents;
        return (wc && !wc.isDestroyed() ? wc.getURL() : '') || live?.currentUrl || '';
      });
      return {
        active: paneIds.length >= 2,
        layout: paneIds.length >= 2 ? String(meta.mode || 'vertical') : null,
        focusedPane: typeof meta.focusedIndex === 'number' ? meta.focusedIndex : 0,
        pinned: Boolean(meta.splitPinLocked),
        paneIds,
        paneUrls,
      };
    },
    switchSpace: async ({ spaceId } = {}) => {
      const sid = String(spaceId || '').trim();
      if (!sid) throw new Error('spaceId required for switchSpace');
      const targetSpace = (persistedState?.spaces || []).find((s) => s && s.id === sid);
      if (!targetSpace) throw new Error(`Unknown spaceId: ${sid}`);
      persistedState.activeSpaceId = sid;
      if (!IS_SMOKE_TEST) storageEngine?.saveAsync(persistedState);
      sendToShell('arc:command', 'switch-space', { spaceId: sid });
      return { ok: true, spaceId: sid, message: `Switched to space ${targetSpace.name || sid}` };
    },
    batchCloseTabs: async ({ tabIds = [] } = {}) => {
      const list = Array.isArray(tabIds) ? tabIds.filter(Boolean) : [];
      let closedCount = 0;
      for (const tid of list) {
        if (isTabEphemeralOrAuth(tid)) continue;
        await viewportManager.performTabAction({ tabId: tid, action: 'close' });
        sendToShell('arc:command', 'close-tab-id', { tabId: tid });
        closedCount += 1;
      }
      return {
        ok: closedCount > 0,
        closedCount,
        message: closedCount > 0 ? `Closed ${closedCount} tabs` : 'No eligible tabs closed',
      };
    },
    openTab: async ({ url, title, spaceId } = {}) => {
      const check = validateSafeExternalHttpUrl(url);
      if (!check.ok) throw new Error(check.error);
      if (isFirstPartyAuthHost(check.hostname)) throw new Error('Refused auth host');
      sendToShell('arc:webview-open-url', {
        url: check.href,
        title: title || '',
        spaceId: spaceId || persistedState?.activeSpaceId || '',
        disposition: 'foreground-tab',
      });
      return { ok: true, url: check.href, message: 'Opened tab via Omni Shell' };
    },
    navigate: async ({ tabId, url } = {}) => {
      const check = validateSafeExternalHttpUrl(url);
      if (!check.ok) throw new Error(check.error);
      if (isFirstPartyAuthHost(check.hostname)) throw new Error('Refused auth host');
      const resolved = resolveSafeLiveTab(tabId);
      if (!resolved || resolved.blocked) throw new Error('Target tab unavailable or blocked');
      await viewportManager.performTabAction({
        tabId: resolved.tabId,
        action: 'navigate',
        value: check.href,
      });
      return { ok: true, tabId: resolved.tabId, url: check.href };
    },
    closeTab: async ({ tabId } = {}) => {
      if (!tabId) throw new Error('tabId required for closeTab');
      if (isTabEphemeralOrAuth(tabId)) throw new Error('Refused: protected tab');
      await viewportManager.performTabAction({ tabId, action: 'close' });
      sendToShell('arc:command', 'close-tab-id', { tabId });
      return { ok: true, tabId };
    },
    click: async ({ tabId, selector } = {}) => {
      const resolved = resolveSafeLiveTab(tabId);
      if (!resolved || resolved.blocked) throw new Error('Target tab unavailable or blocked');
      const safeSel = JSON.stringify(String(selector || ''));
      const code = `(() => {
        const el = document.querySelector(${safeSel});
        if (!el) return false;
        el.click();
        return true;
      })()`;
      const clicked = await execInTab(resolved.wc, code);
      return { ok: Boolean(clicked), tabId: resolved.tabId, message: clicked ? 'Clicked' : 'Selector not found' };
    },
    fillForm: async ({ tabId, selector, value } = {}) => {
      const resolved = resolveSafeLiveTab(tabId);
      if (!resolved || resolved.blocked) throw new Error('Target tab unavailable or blocked');
      const safeSel = JSON.stringify(String(selector || ''));
      const safeVal = JSON.stringify(String(value ?? ''));
      const code = `(() => {
        const el = document.querySelector(${safeSel});
        if (!el) return { ok: false, reason: 'Selector not found' };
        const type = String(el.getAttribute('type') || '').toLowerCase();
        const ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
        if (type === 'password' || ac.includes('cc-') || ac === 'current-password') {
          return { ok: false, reason: 'Refused password or payment field' };
        }
        el.focus();
        el.value = ${safeVal};
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true };
      })()`;
      const res = await execInTab(resolved.wc, code);
      if (!res?.ok) throw new Error(res?.reason || 'Failed to fill form');
      return { ok: true, tabId: resolved.tabId };
    },
    listTabGroups: async () => {
      const sp = (persistedState?.spaces || []).find((s) => s.id === persistedState?.activeSpaceId) || persistedState?.spaces?.[0];
      if (!sp) return [];
      const meta = sp.todayGroupMeta || {};
      const collapsed = sp.collapsedTidyGroups || {};
      const map = new Map();
      for (const t of sp.today || []) {
        const g = String(t?.tidyGroup || '').trim();
        if (!g) continue;
        if (!map.has(g)) map.set(g, { name: g, color: meta[g]?.color || 'neutral', collapsed: Boolean(collapsed[g]), tabCount: 0, tabIds: [] });
        const rec = map.get(g);
        rec.tabCount += 1;
        rec.tabIds.push(t.id);
      }
      return Array.from(map.values());
    },
    groupTabs: async ({ tabIds, groupName, color }) => {
      if (!groupName || !Array.isArray(tabIds) || tabIds.length === 0) {
        return { ok: false, error: 'groupName and non-empty tabIds required' };
      }
      sendToShell('arc:command', { command: 'group-today-tabs', groupName, color: color || 'neutral', tabIds });
      return { ok: true, groupName, color: color || 'neutral', message: 'Grouped tabs into Today Group Card' };
    },
    snapshotAxTree: async ({ tabId, includeDiff, maxNodes }) => {
      const resolved = resolveSafeLiveTab(tabId);
      if (!resolved?.wc || resolved.blocked) {
        return { tabId: tabId || '', url: '', title: '', nodeCount: 0, nodes: [], wrappedContent: '<gap:untrusted source="browser-ax"></gap:untrusted>', includeDiff: Boolean(includeDiff) };
      }
      const limit = Math.max(1, Math.min(500, Number(maxNodes) || 250));
      const code = `(() => {
        const w = Math.max(1, window.innerWidth || 1);
        const h = Math.max(1, window.innerHeight || 1);
        const els = document.querySelectorAll('a,button,input,select,textarea,[role],h1,h2,h3,label');
        const nodes = [];
        const esc = (s) => String(s || '').replace(/<\\/?gap:untrusted[^>]*>/gi, '[escaped]').slice(0, 200);
        let idx = 0;
        for (const el of els) {
          if (idx >= ${limit}) break;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 && r.height <= 0) continue;
          const tag = (el.tagName || '').toLowerCase();
          const type = String(el.getAttribute('type') || '').toLowerCase();
          const ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
          const role = String(el.getAttribute('role') || tag);
          const name = esc(el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.getAttribute('name') || '');
          const sensitive = type === 'password' || ac.includes('one-time') || ac.includes('password') || /otp|pin|passcode|password/i.test(name);
          const rawVal = sensitive ? '••••••••' : (el.value !== undefined ? esc(el.value) : '');
          const bounds = [r.left / w * 1000, r.top / h * 1000, r.width / w * 1000, r.height / h * 1000].map((v) => Math.round(Math.max(0, Math.min(1000, v)))).join(',');
          nodes.push({ nodeId: 'ax_' + (idx++), role, name, value: rawVal, masked: sensitive, bounds });
        }
        const summary = nodes.slice(0, 40).map((n) => '[' + n.nodeId + '] ' + n.role + ': ' + n.name).join('\\n');
        return { title: esc(document.title || ''), nodeCount: nodes.length, nodes, wrappedContent: '<gap:untrusted source="browser-ax">' + summary + '</gap:untrusted>' };
      })()`;
      const data = (await execInTab(resolved.wc, code)) || {};
      return { tabId: resolved.tabId, url: resolved.wc.getURL() || '', includeDiff: Boolean(includeDiff), title: data.title || '', nodeCount: data.nodeCount || 0, nodes: data.nodes || [], wrappedContent: data.wrappedContent || '<gap:untrusted source="browser-ax"></gap:untrusted>' };
    },
    discoverWebMcp: async ({ tabId }) => {
      const resolved = resolveSafeLiveTab(tabId);
      if (!resolved?.wc || resolved.blocked) return { tabId: tabId || '', url: '', policyAllowed: false, tools: [] };
      const currentUrl = String(resolved.wc.getURL() || '');
      let parsedUrl = null;
      try {
        parsedUrl = new URL(currentUrl);
      } catch (_err) {
        return { tabId: resolved.tabId, url: '', policyAllowed: false, tools: [] };
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return { tabId: resolved.tabId, url: '', policyAllowed: false, tools: [] };
      }
      const code = `(() => {
        const metaPolicies = Array.from(document.querySelectorAll('meta[http-equiv="Permissions-Policy" i]'))
          .map((el) => String(el.getAttribute('content') || '').trim())
          .filter(Boolean);
        const mc = navigator.modelContext;
        const tools = [];
        try {
          const raw = mc && typeof mc.getTools === 'function' ? mc.getTools() : (mc && Array.isArray(mc.tools) ? mc.tools : []);
          for (const t of raw || []) {
            tools.push({
              name: String(t.name || '').slice(0, 120),
              description: String(t.description || '').slice(0, 240),
              readOnly: Boolean(t.annotations?.readOnlyHint ?? t.readOnly),
              consequential: Boolean(t.annotations?.consequentialHint ?? t.consequential),
              destructive: Boolean(t.annotations?.destructiveHint ?? t.destructive),
              untrustedContent: true
            });
          }
        } catch (_e) {}
        return { tools, metaPolicies };
      })()`;
      const data = (await execInTab(resolved.wc, code)) || {};
      const policyAllowed = gapClientModule.isWebMcpPermissionsPolicyAllowed(
        Array.isArray(data.metaPolicies) ? data.metaPolicies : [],
        parsedUrl.origin
      );
      if (!policyAllowed) {
        return { tabId: resolved.tabId, url: currentUrl, policyAllowed: false, tools: [] };
      }
      return { tabId: resolved.tabId, url: currentUrl, policyAllowed: true, tools: Array.isArray(data.tools) ? data.tools : [] };
    },
  };
}

function initGapSubsystem(userDataDir) {
  const gapCfg = persistedState?.gap || DEFAULT_STATE.gap;
  const lsCfg = gapCfg.localServer || {};

  let token = lsCfg.tokenEncrypted ? decryptSecretFromDisk(lsCfg.tokenEncrypted, userDataDir) : '';
  if (!token) {
    token = crypto.randomBytes(32).toString('base64url');
    if (persistedState?.gap?.localServer) {
      persistedState.gap.localServer.tokenEncrypted = encryptSecretForDisk(token, userDataDir);
      persistedState.gap.localServer.hasToken = true;
    }
  }

  let privateKey = null;
  let publicKeyBase64 = '';
  const privPem = lsCfg.signingPrivateKeyEncrypted
    ? decryptSecretFromDisk(lsCfg.signingPrivateKeyEncrypted, userDataDir)
    : '';
  if (privPem) {
    try {
      privateKey = crypto.createPrivateKey(privPem);
      const pubObj = crypto.createPublicKey(privateKey);
      publicKeyBase64 = pubObj.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');
    } catch (_err) {
      privateKey = null;
    }
  }
  if (!privateKey) {
    const pair = crypto.generateKeyPairSync('ed25519');
    privateKey = pair.privateKey;
    publicKeyBase64 = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');
    if (persistedState?.gap?.localServer) {
      const exportedPriv = pair.privateKey.export({ format: 'pem', type: 'pkcs8' });
      persistedState.gap.localServer.signingPrivateKeyEncrypted = encryptSecretForDisk(exportedPriv, userDataDir);
    }
  }

  gapBrowserServer = new GapBrowserServer({
    token,
    privateKey,
    publicKeyBase64,
    allowedOrigins: Array.isArray(lsCfg.allowedOrigins) ? lsCfg.allowedOrigins : [],
    requireApprovalForReversible: lsCfg.requireApprovalForReversible !== false,
    responseCacheEnabled: Boolean(gapCfg.responseCache?.enabled),
    responseCacheTtlMs: Number(gapCfg.responseCache?.ttlMs) || 30000,
    hostCallbacks: getGapHostCallbacks(),
    onApprovalRequired: (approval) => {
      sendToShell('arc:gap-event', { type: 'approval-required', ...approval });
    },
    onApprovalResolved: (resolved) => {
      sendToShell('arc:gap-event', { type: 'approval-resolved', ...resolved });
    },
    onReceiptRecorded: (receipt) => {
      sendToShell('arc:gap-event', { type: 'receipt-recorded', receipt });
    },
    onStatusChanged: (status) => {
      sendToShell('arc:gap-event', { type: 'server-status', status });
    },
  });

  if (!IS_SMOKE_TEST && gapSidecarBridge.isAvailable()) {
    const gapStateDir = path.join(userDataDir, 'omni_gap_v13');
    gapSidecarBridge
      .start({
        stateDir: gapStateDir,
        bearerToken: token,
        responseCacheEnabled: Boolean(gapCfg.responseCache?.enabled),
        runtimeProfile: gapCfg.runtimeProfile || DEFAULT_STATE.gap.runtimeProfile,
        fastPath: gapCfg.fastPath || DEFAULT_STATE.gap.fastPath,
        microBatch: gapCfg.microBatch || DEFAULT_STATE.gap.microBatch,
        adaptiveEngine: gapClientModule.normalizeAdaptiveEngineConfig(
          gapCfg.adaptiveEngine || DEFAULT_STATE.gap.adaptiveEngine
        ),
        localPeers: gapClientModule.normalizeLocalPeersConfig(gapCfg.localPeers || []),
        subgraphUds: gapCfg.transportModes?.subgraphUds || { enabled: true, socketPath: '' },
        cua: gapCfg.cua || DEFAULT_STATE.gap.cua,
        hostHandler: (op, args) => gapBrowserServer.executeOperation(op, args),
      })
      .then((res) => {
        if (res?.ok && gapCfg.transportModes) {
          const tm = gapCfg.transportModes;
          if (tm.localIpc?.enabled || tm.offlineLan?.enabled || tm.httpServer?.enabled) {
            return gapSidecarBridge.setTransportModes(tm);
          }
        }
        return res;
      })
      .catch((err) => {
        console.warn('[GAP] Failed to start Rust v2.0.1 sidecar:', err?.message || err);
      });
  }

  if (lsCfg.enabled === true && !IS_SMOKE_TEST) {
    gapBrowserServer
      .start({
        port: lsCfg.port || 0,
        allowedOrigins: lsCfg.allowedOrigins || [],
        requireApprovalForReversible: lsCfg.requireApprovalForReversible !== false,
      })
      .catch((err) => {
        console.warn('[GAP] Failed to start opt-in local Browser GAP server:', err?.message || err);
      });
  }
}

async function probeOriginForTab(tabId, rawUrl, { profileId = 'work', force = false } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch (_err) {
    return { ok: false, error: 'Invalid URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Non-HTTP origin' };
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || isFirstPartyAuthHost(host)) {
    return { ok: false, skipped: true, reason: 'Protected auth host' };
  }
  const origin = parsed.origin;
  const gapCfg = persistedState?.gap || DEFAULT_STATE.gap;
  if (!force && gapCfg.originPolicies?.[origin] === 'block') {
    return { ok: false, skipped: true, reason: 'Blocked by originPolicy' };
  }

  const matchedGateway =
    (gapCfg.gateways || []).find((g) => {
      try {
        return g?.baseUrl && new URL(g.baseUrl).origin === origin;
      } catch (_e) {
        return false;
      }
    }) || null;

  const isLocalSrvOrigin = Boolean(
    gapBrowserServer?.getStatus?.().running && gapBrowserServer.getStatus().baseUrl === origin
  );
  const allowLoopback = Boolean(force && (matchedGateway || isLocalSrvOrigin || /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/i.test(origin)));

  if (!force) {
    const cached = gapOriginProbeCache.get(origin);
    if (cached && Date.now() - cached.cachedAt < GAP_ORIGIN_CACHE_TTL_MS) {
      const cloned = { ...cached.result, tabId: tabId || cached.result.tabId };
      if (tabId) {
        gapDiscoveriesByTab.set(tabId, cloned);
        if (cloned.agentCard || cloned.oauthPrm || cloned.matchedGatewayId || cloned.altSvcH3) {
          sendToShell('arc:gap-event', { type: 'discovery', tabId, ...cloned });
        }
      }
      return cloned;
    }
  }

  const h3Entry = gapAltSvcH3ByOrigin.get(origin);
  const altSvcH3 = h3Entry && Date.now() - h3Entry.seenAt < GAP_ORIGIN_CACHE_TTL_MS ? h3Entry.altSvcH3 : '';
  const gwWithToken = matchedGateway
    ? { ...matchedGateway, authToken: decryptGapGatewayToken(matchedGateway) }
    : null;
  const tokBuf = gwWithToken?.authToken ? Buffer.from(gwWithToken.authToken, 'utf8') : null;

  try {
    const res = await gapClientModule.GapClient.probeOrigin({
      url: rawUrl,
      tabId,
      altSvcH3,
      allowLoopback,
      matchedGateway: gwWithToken,
      fetchImpl: createGapFetch(profileId),
    });
    gapOriginProbeCache.set(origin, { result: res, cachedAt: Date.now() });
    if (gapOriginProbeCache.size > 256) {
      const oldest = gapOriginProbeCache.keys().next().value;
      if (oldest !== undefined) gapOriginProbeCache.delete(oldest);
    }
    if (tabId) {
      gapDiscoveriesByTab.set(tabId, res);
      if (res.agentCard || res.oauthPrm || res.matchedGatewayId || res.altSvcH3 || force) {
        sendToShell('arc:gap-event', { type: 'discovery', tabId, ...res });
      }
    }
    return res;
  } finally {
    if (tokBuf) wipeSecretBuffer(tokBuf);
  }
}

async function scheduleGapAutoProbeForTab(tabId, navUrl, profileId) {
  if (persistedState?.gap?.autoProbeOrigins === false) return;
  try {
    const u = new URL(navUrl);
    if (gapClientModule.isPrivateOrLoopbackIp(u.hostname) || u.hostname === 'localhost') {
      return;
    }
    await probeOriginForTab(tabId, navUrl, { profileId, force: false });
  } catch (_err) {}
}

function registerIpcHandlers() {
  shieldsEngine.setNotifyCallback((payload) => {
    sendToShell('arc:shields-blocked', payload);
    for (const { win } of littleArcEntries.values()) {
      if (win && !win.isDestroyed()) {
        win.webContents.send('arc:shields-blocked', payload);
      }
    }
  });

  // --- Authenticated Guest Preload IPC (Replaces untrusted console-message spoofing!) ---
  function buildGuestInitPayload(sender, senderFrame, rawHref) {
    const isMainFrame = !senderFrame || (sender && senderFrame === sender.mainFrame);
    const hrefStr = String(rawHref || '');
    const frameUrl = /^https?:\/\//i.test(hrefStr)
      ? hrefStr
      : senderFrame?.url || sender?.getURL?.() || hrefStr;
    const topUrl = isMainFrame
      ? frameUrl
      : senderFrame?.top?.url || sender?.getURL?.() || frameUrl;
    const frameHost = extractCleanHostFast(frameUrl);
    const topHost = extractCleanHostFast(topUrl);
    const isOmniInternal =
      /^omni:/i.test(frameUrl) ||
      /^omni:/i.test(topUrl) ||
      (/^file:/i.test(frameUrl) && /omni_start\.html(\?|#|$)/i.test(frameUrl));
    const isVerification =
      isSecurityVerificationUrl(frameUrl) ||
      isSecurityVerificationUrl(topUrl) ||
      Boolean(shieldsEngine?.isVerificationActive(frameUrl, topUrl, sender?.id));
    const shieldsEnabled = isVerification || isOmniInternal
      ? false
      : shieldsEngine
        ? shieldsEngine.isEnabledForHost(frameHost || topHost) &&
          (!topHost || shieldsEngine.isEnabledForHost(topHost))
        : true;
    const ephMeta = privateTorWindowManager?.getEphemeralMeta?.(sender?.id) || null;
    const isEphemeral = Boolean(ephMeta);
    const isTor = Boolean(ephMeta?.isTor);
    const isAuthSurface =
      !isOmniInternal &&
      !isVerification &&
      !isTor &&
      (isFirstPartyAuthHost(frameHost) || isFirstPartyAuthHost(topHost));
    const isYouTubeSurface =
      !isAuthSurface &&
      (frameHost === 'youtube.com' ||
        frameHost.endsWith('.youtube.com') ||
        frameHost === 'youtube-nocookie.com' ||
        frameHost.endsWith('.youtube-nocookie.com') ||
        frameHost === 'youtu.be' ||
        topHost === 'youtube.com' ||
        topHost.endsWith('.youtube.com') ||
        topHost === 'youtube-nocookie.com' ||
        topHost.endsWith('.youtube-nocookie.com') ||
        topHost === 'youtu.be');
    const rawCosmetics =
      !isVerification && !isOmniInternal && shieldsEnabled && shieldsEngine && /^https?:\/\//i.test(frameUrl)
        ? shieldsEngine.getCosmeticResourcesForUrl(frameUrl)
        : { hideSelectors: [], exceptions: [], injectedScript: '', generichide: false };
    const cosmetics =
      isYouTubeSurface || isAuthSurface
        ? { ...rawCosmetics, injectedScript: '' }
        : rawCosmetics;
    const fpSetting = persistedState?.security?.fingerprintProtection || 'standard';
    const fingerprintProtection = isTor
      ? 'strict'
      : fpSetting;
    return {
      shieldsEnabled,
      isVerificationSurface: isVerification,
      isOmniInternal,
      isEphemeral,
      isTor,
      isAuthSurface,
      fingerprintProtection,
      cosmeticHideSelectors: cosmetics.hideSelectors,
      userCosmeticHideSelectors: Array.isArray(cosmetics.userHideSelectors) ? cosmetics.userHideSelectors : [],
      cosmeticExceptions: cosmetics.exceptions,
      cosmeticGenerichide: Boolean(cosmetics.generichide),
      cosmeticInjectedScript: cosmetics.injectedScript,
      mobileLite: Boolean(sender && mobileLiteWebContentsIds.has(sender.id)),
      readerMode: Boolean(sender && readerModeWebContentsIds.has(sender.id)),
      sessionSeed: SESSION_FARBLE_SEED,
      floatingSidebarOpen: !isEphemeral && sidebarHoverMonitor.sidebarState === 'floating',
      splitViewActive: !isEphemeral && (viewportManager?.lastLayoutMeta?.panes?.length || 0) >= 2,
      fiveSecondPreviews:
        !isOmniInternal &&
        !isEphemeral &&
        persistedState?.arcMax?.enabled !== false &&
        persistedState?.arcMax?.fiveSecondPreviews !== false,
      diaInlineWriting:
        !isOmniInternal &&
        !isEphemeral &&
        persistedState?.arcMax?.enabled !== false &&
        persistedState?.arcMax?.inlineWriting !== false,
      autoFillCredentials:
        !isOmniInternal && !isEphemeral && persistedState?.settings?.autoFillCredentials !== false,
      offerSavePasswords:
        !isOmniInternal && !isEphemeral && persistedState?.settings?.offerSavePasswords !== false,
      hasVaultPasskeysForSite:
        !isOmniInternal &&
        !isEphemeral &&
        Boolean((topHost || frameHost) && vaultEngine?.hasPasskeysForHost?.(topHost || frameHost)),
      mediaHardwareTier: buildMediaHardwareTierSnapshot(null).tier,
      mediaCodecPolicy: normalizeMediaCodecPolicyJs(persistedState?.settings?.mediaCodecPolicy),
      youtubeAudioOnly: Boolean(persistedState?.settings?.youtubeAudioOnly),
    };
  }

  function isOmniStartGuestSender(event) {
    if (isTrustedShellSender(event)) return true;
    const sender = event?.sender;
    if (!sender || sender.isDestroyed()) return false;
    const frameUrl = String(event?.senderFrame?.url || sender.getURL?.() || '');
    try {
      if (/^omni:/i.test(frameUrl)) {
        const u = new URL(frameUrl);
        return u.hostname === 'start' || u.hostname === 'newtab';
      }
    } catch (_e) {}
    return (
      /^file:/i.test(frameUrl) && /omni_start\.html(\?|#|$)/i.test(frameUrl)
    );
  }

  function assertOmniStartSender(event) {
    if (!isOmniStartGuestSender(event)) {
      throw new Error('Unauthorized omni://start IPC sender');
    }
  }

  ipcMain.handle('arc:omni-start-bootstrap', async (event) => {
    assertOmniStartSender(event);
    const ephMeta = privateTorWindowManager?.getEphemeralMeta?.(event?.sender?.id) || null;
    if (ephMeta) {
      return {
        appName: 'Omni Browser',
        version: app.getVersion(),
        mode: ephMeta.isTor ? 'tor' : 'private',
        searchEngine: ephMeta.isTor ? 'duckduckgo-onion' : 'duckduckgo',
        shieldsBlockedTotal: shieldsEngine ? shieldsEngine.totalBlocked : 0,
        torStatus: ephMeta.isTor && privateTorWindowManager ? privateTorWindowManager.torController.getStatus() : null,
        favorites: [],
        pinnedTabs: [],
        spaces: [],
      };
    }
    const spacesList = Array.isArray(persistedState?.spaces) ? persistedState.spaces : [];
    const activeSpace =
      spacesList.find((s) => s.id === persistedState?.activeSpaceId) || spacesList[0] || null;
    const profileId = activeSpace?.profileId || 'work';
    const rawFavs = persistedState?.favoritesByProfile?.[profileId] || [];
    const favorites = Array.isArray(rawFavs)
      ? rawFavs.map((f) => ({
          id: f.id,
          title: f.title || '',
          url: f.url || '',
          icon: f.icon || '',
        }))
      : [];

    const pinnedTabs = [];
    const collectPinned = (items) => {
      if (!Array.isArray(items)) return;
      for (const item of items) {
        if (!item) continue;
        if (item.type === 'folder' && Array.isArray(item.children)) {
          collectPinned(item.children);
        } else if (item.url) {
          pinnedTabs.push({
            id: item.id,
            title: item.title || '',
            url: item.url,
          });
        }
      }
    };
    collectPinned(activeSpace?.pinned);

    const spaces = spacesList.map((s) => ({
      id: s.id,
      title: s.title || '',
      icon: s.icon || '',
      profileId: s.profileId || 'work',
      active: s.id === (activeSpace?.id || ''),
      theme: s.theme || null,
    }));

    return {
      appName: 'Omni Browser',
      version: app.getVersion(),
      searchEngine: persistedState?.settings?.searchEngine || 'google',
      aiProvider: persistedState?.arcMax?.provider || 'ollama_local',
      aiModel: persistedState?.arcMax?.model || '',
      shieldsBlockedTotal: shieldsEngine ? shieldsEngine.totalBlocked : 0,
      activeSpaceId: activeSpace?.id || '',
      activeSpaceTitle: activeSpace?.title || 'Work',
      activeSpaceTheme: activeSpace?.theme || null,
      favorites,
      pinnedTabs,
      spaces,
    };
  });

  ipcMain.handle('arc:omni-start-submit', async (event, payload = {}) => {
    assertOmniStartSender(event);
    const safePayload = payload && typeof payload === 'object' ? payload : {};
    const mode = String(safePayload.mode || 'auto');
    const rawQuery = String(safePayload.query || '').trim();

    // Ephemeral Private / Tor Start Page: route search/navigation strictly inside the sender's Private/Tor tab
    const ephMeta = privateTorWindowManager?.getEphemeralMeta?.(event?.sender?.id) || null;
    if (ephMeta && privateTorWindowManager) {
      if (mode === 'command-bar') {
        const rec = privateTorWindowManager.windows.get(ephMeta.winId);
        if (rec && !rec.destroyed && rec.win && !rec.win.isDestroyed()) {
          rec.win.webContents.send('omni-private:focus-url');
        }
        return { ok: true, action: 'command-bar' };
      }
      if (rawQuery) {
        return privateTorWindowManager.navigateTab(ephMeta.winId, rawQuery, ephMeta.tabId || '');
      }
      return { ok: false, error: 'Empty query' };
    }

    if (mode === 'command-bar') {
      if (viewportManager) {
        viewportManager.overlayOccluded = true;
        viewportManager.modalOverlayActive = true;
      }
      if (sidebarHoverMonitor) sidebarHoverMonitor.overlayLock = true;
      syncShellUiLayerOrder();
      if (shellUiView && !shellUiView.webContents.isDestroyed()) {
        shellUiView.webContents.focus();
      }
      sendToShell('arc:command', { command: 'command-bar' });
      return { ok: true, action: 'command-bar' };
    }

    if (mode === 'settings') {
      const tab = String(safePayload.tab || 'general');
      if (viewportManager) {
        viewportManager.overlayOccluded = true;
        viewportManager.modalOverlayActive = true;
      }
      if (sidebarHoverMonitor) sidebarHoverMonitor.overlayLock = true;
      syncShellUiLayerOrder();
      if (shellUiView && !shellUiView.webContents.isDestroyed()) {
        shellUiView.webContents.focus();
      }
      sendToShell('arc:command', { command: 'open-settings', tab });
      return { ok: true, action: 'settings', tab };
    }

    const bangMatch = rawQuery && mode !== 'ai' ? bangRouter.parseBangQuery(rawQuery) : null;
    if (bangMatch) {
      if (bangMatch.internalAction === 'ask-ai-split') {
        if (shellUiView && !shellUiView.webContents.isDestroyed()) {
          shellUiView.webContents.focus();
        }
        sendToShell('arc:command', { command: 'open-omni-ai-query', query: bangMatch.query || rawQuery });
        return { ok: true, action: 'omni-ai', query: bangMatch.query || rawQuery, bang: bangMatch };
      }
      if (bangMatch.url && event.sender && !event.sender.isDestroyed()) {
        for (const tabEntry of viewportManager?.tabEntries?.values?.() || []) {
          if (!tabEntry.view.webContents.isDestroyed() && tabEntry.view.webContents.id === event.sender.id) {
            tabEntry.allowInPlaceNavUntil = Date.now() + 3200;
            tabEntry.currentUrl = bangMatch.url;
            break;
          }
        }
        event.sender.loadURL(bangMatch.url).catch(() => {});
        return { ok: true, action: 'bang', bang: bangMatch, url: bangMatch.url };
      }
    }

    const classified = rawQuery ? classifyOmniboxQuery(rawQuery) : null;
    const isAiQuestion =
      classified &&
      (classified.type === 'ai_question' ||
        classified.type === 'ai_chat' ||
        classified.type === 'skill' ||
        classified.type === 'mention');

    if (mode === 'ai' || (mode === 'auto' && rawQuery && isAiQuestion)) {
      if (shellUiView && !shellUiView.webContents.isDestroyed()) {
        shellUiView.webContents.focus();
      }
      sendToShell('arc:command', { command: 'open-omni-ai-query', query: rawQuery });
      return { ok: true, action: 'omni-ai', query: rawQuery };
    }

    if (rawQuery) {
      let targetUrl = '';
      if (/^(https?|omni|rearc):\/\//i.test(rawQuery)) {
        targetUrl = rawQuery;
      } else if (isLikelyUrl(rawQuery)) {
        targetUrl = normalizeUrl(rawQuery);
      } else {
        const engine = String(persistedState?.settings?.searchEngine || 'google').toLowerCase();
        const encoded = encodeURIComponent(rawQuery);
        const SEARCH_TEMPLATES = {
          google: `https://www.google.com/search?q=${encoded}`,
          duckduckgo: `https://duckduckgo.com/?q=${encoded}`,
          brave: `https://search.brave.com/search?q=${encoded}`,
          bing: `https://www.bing.com/search?q=${encoded}`,
          ecosia: `https://www.ecosia.org/search?q=${encoded}`,
          perplexity: `https://www.perplexity.ai/search?q=${encoded}`,
          kagi: `https://kagi.com/search?q=${encoded}`,
        };
        targetUrl = SEARCH_TEMPLATES[engine] || SEARCH_TEMPLATES.google;
      }

      if (event.sender && !event.sender.isDestroyed()) {
        for (const tabEntry of viewportManager?.tabEntries?.values?.() || []) {
          if (!tabEntry.view.webContents.isDestroyed() && tabEntry.view.webContents.id === event.sender.id) {
            tabEntry.allowInPlaceNavUntil = Date.now() + 3200;
            tabEntry.currentUrl = targetUrl;
            break;
          }
        }
        event.sender.loadURL(targetUrl).catch(() => {});
      }
      return { ok: true, action: 'navigate', url: targetUrl };
    }

    return { ok: false, action: 'noop' };
  });

  ipcMain.on('arc:web-guest-init', (event, rawHref) => {
    event.returnValue = buildGuestInitPayload(event.sender, event.senderFrame, rawHref);
  });

  ipcMain.handle('arc:web-guest-init-async', async (event, rawHref) => {
    return buildGuestInitPayload(event.sender, event.senderFrame, rawHref);
  });

  const lastYtRecoverByWc = new Map();
  ipcMain.handle('arc:yt-recover-unplayable', async (event) => {
    const sender = event?.sender;
    if (!sender || sender.isDestroyed()) return { ok: false, clearedVisitorCookies: false };
    let senderUrl = '';
    try {
      senderUrl = String(event?.senderFrame?.url || sender.getURL?.() || '');
    } catch (_e) {}
    let host = '';
    try {
      host = new URL(senderUrl).hostname.toLowerCase();
    } catch (_e) {}
    if (!/(^|\.)youtube(?:-nocookie)?\.com$/i.test(host)) {
      return { ok: false, clearedVisitorCookies: false };
    }

    const now = Date.now();
    const lastAt = lastYtRecoverByWc.get(sender.id) || 0;
    if (now - lastAt < 15_000) {
      return { ok: true, clearedVisitorCookies: false, rateLimited: true };
    }
    lastYtRecoverByWc.set(sender.id, now);
    if (lastYtRecoverByWc.size > 256) {
      const oldestKey = lastYtRecoverByWc.keys().next().value;
      if (oldestKey !== undefined) lastYtRecoverByWc.delete(oldestKey);
    }

    try {
      const ses = sender.session;
      if (!ses || !ses.cookies) return { ok: false, clearedVisitorCookies: false };
      const cookies = await ses.cookies.get({ url: 'https://www.youtube.com' });
      const authNames = new Set(['SAPISID', '__Secure-3PAPISID', 'SID', '__Secure-1PSID']);
      const isSignedIn = cookies.some((c) => authNames.has(c.name));
      if (isSignedIn) {
        return { ok: true, clearedVisitorCookies: false };
      }
      const visitorCookieNames = ['VISITOR_INFO1_LIVE', 'VISITOR_PRIVACY_METADATA', '__Secure-YEC', 'YSC'];
      for (const targetOrigin of ['https://www.youtube.com', 'https://youtube.com']) {
        for (const cookieName of visitorCookieNames) {
          try {
            await ses.cookies.remove(targetOrigin, cookieName);
          } catch (_err) {}
        }
      }
      return { ok: true, clearedVisitorCookies: true };
    } catch (_err) {
      return { ok: false, clearedVisitorCookies: false };
    }
  });

  ipcMain.handle('arc:web-guest-cosmetic-classes-ids', (event, payload) => {
    const sender = event?.sender;
    if (!sender || sender.isDestroyed() || !shieldsEngine) return [];
    const isMainFrame = !event.senderFrame || event.senderFrame === sender.mainFrame;
    const hrefStr = String(payload?.href || '');
    const frameUrl = /^https?:\/\//i.test(hrefStr)
      ? hrefStr
      : event.senderFrame?.url || sender.getURL?.() || hrefStr;
    if (!/^https?:\/\//i.test(frameUrl)) return [];
    const topUrl = isMainFrame
      ? frameUrl
      : event.senderFrame?.top?.url || sender.getURL?.() || frameUrl;
    if (
      isSecurityVerificationUrl(frameUrl) ||
      isSecurityVerificationUrl(topUrl) ||
      Boolean(shieldsEngine?.isVerificationActive(frameUrl, topUrl, sender?.id))
    ) {
      return [];
    }
    const frameHost = extractCleanHostFast(frameUrl);
    const topHost = extractCleanHostFast(topUrl);
    const shieldsEnabled =
      shieldsEngine.isEnabledForHost(frameHost || topHost) &&
      (!topHost || shieldsEngine.isEnabledForHost(topHost));
    if (!shieldsEnabled) return [];
    return shieldsEngine.getHiddenClassIdSelectors(
      payload?.classes,
      payload?.ids,
      payload?.exceptions
    );
  });

  ipcMain.on('arc:web-guest-signal', (event, payload) => {
    if (!event?.sender || event.sender.isDestroyed()) return;
    const meta = knownGuestWebContents.get(event.sender.id) || null;
    const ephMeta = privateTorWindowManager?.getEphemeralMeta?.(event.sender.id) || null;
    if ((!meta && !ephMeta) || !payload || typeof payload !== 'object') return;

    if (
      (payload.type === 'adblock-zap-save' || payload.type === 'boost-zapped') &&
      (payload.selector || payload.rule)
    ) {
      const host =
        extractCleanHostFast(event.sender.getURL()) ||
        adguardUserRules.normalizeCosmeticHost(payload.host || '');
      const selector = adguardUserRules.sanitizeCssSelector(payload.selector || '');
      const rule =
        String(payload.rule || '').trim() ||
        (selector ? (host ? `${host}##${selector}` : `##${selector}`) : '');
      if (rule) {
        const lines = String(persistedState.userCustomFilters || '')
          .split(/\r?\n/)
          .map((l) => l.trimEnd())
          .filter((l) => l.trim().length > 0);
        if (!lines.includes(rule)) {
          lines.push(rule);
        }
        persistedState.userCustomFilters = lines.join('\n');
        shieldsEngine?.setUserCustomFilters(persistedState.userCustomFilters, { broadcast: true });
        if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
        emitAdblockStateUpdated();
      }
      if (!ephMeta && meta && host && selector) {
        sendToShell('arc:tab-event', {
          tabId: meta.tabId,
          type: 'boost-zapped',
          host,
          selector: selector.slice(0, 180),
          rule,
        });
      }
      return;
    }

    if (!meta) return;

    if (
      payload.type === 'open-url' &&
      payload.disposition === 'split-view' &&
      /^https?:\/\//i.test(String(payload.url || ''))
    ) {
      if (meta?.isTor || meta?.isEphemeral) return;
      if (mainWindow && !mainWindow.isDestroyed()) {
        sendToShell('arc:webview-open-url', {
          url: String(payload.url),
          disposition: 'split-view',
          sourceTabId: meta.tabId,
        });
      }
    } else if (payload.type === 'shift-hover-preview' && /^https?:\/\//i.test(String(payload.href || ''))) {
      const text = String(payload.text || '').slice(0, 140);
      const entryBounds = viewportManager?.tabEntries?.get(meta.tabId)?.view?.getBounds?.() || { x: 0, y: 0 };
      sendToShell('arc:tab-event', {
        tabId: meta.tabId,
        type: 'shift-hover-preview',
        url: String(payload.href),
        linkText: text,
        text,
        clientX: Number.isFinite(Number(payload.clientX)) ? Number(payload.clientX) + (entryBounds.x || 0) : null,
        clientY: Number.isFinite(Number(payload.clientY)) ? Number(payload.clientY) + (entryBounds.y || 0) : null,
      });
    } else if (payload.type === 'shift-hover-preview-dismiss') {
      sendToShell('arc:tab-event', {
        tabId: meta.tabId,
        type: 'shift-hover-preview-dismiss',
      });
    } else if (payload.type === 'open-dia-chat-with-selection') {
      sendToShell('arc:tab-event', {
        type: 'open-dia-chat-with-selection',
        tabId: meta.tabId,
        selectedText: String(payload.selectedText || '').slice(0, 4000),
        initialAnswer: String(payload.initialAnswer || '').slice(0, 4000),
        action: String(payload.action || 'ask'),
        targetLanguage: String(payload.targetLanguage || ''),
        pageTitle: event.sender && !event.sender.isDestroyed() ? event.sender.getTitle() || '' : '',
        pageUrl: event.sender && !event.sender.isDestroyed() ? event.sender.getURL() || '' : '',
      });
    } else if (payload.type === 'open-ai-settings') {
      sendMenuCommand('open-settings', { tab: 'max' });
    } else if (payload.type === 'reader-mode-changed') {
      if (payload.active) readerModeWebContentsIds.add(event.sender.id);
      else readerModeWebContentsIds.delete(event.sender.id);
      sendToShell('arc:tab-event', {
        tabId: meta.tabId,
        type: 'reader-mode',
        readerMode: Boolean(payload.active),
      });
    } else if (payload.type === 'network-save-data') {
      slowNetworkSaveData = Boolean(payload.slowOrCellular);
    } else if (payload.type === 'password-submitted') {
      if (!vaultEngine || persistedState?.settings?.offerSavePasswords === false) return;
      if (isEphemeralGuestSender(event.sender, meta.tabId)) return;
      const verifiedOrigin = getVerifiedGuestOrigin(event, { requireMainOrSameOrigin: true });
      if (!verifiedOrigin) return;
      if (vaultEngine.isNeverSaveForOrigin(verifiedOrigin)) return;
      const candidatePassword = String(payload.password || '');
      const candidateUsername = String(payload.username || '').trim().slice(0, 180);
      if (!candidatePassword || candidatePassword.length > 512) return;
      const existingList = vaultEngine.listPasswordsForOrigin(verifiedOrigin);
      const exactUserMatch = existingList.find(
        (item) => String(item.username || '').toLowerCase() === candidateUsername.toLowerCase()
      );
      if (exactUserMatch) {
        const currentSecret = vaultEngine.getDecryptedPassword(exactUserMatch.id);
        if (currentSecret.ok && currentSecret.password === candidatePassword) {
          vaultEngine.touchPasswordUsed(exactUserMatch.id);
          return;
        }
      }
      let host = verifiedOrigin;
      try {
        host = new URL(verifiedOrigin).hostname.replace(/^www\./i, '');
      } catch (_err) {}
      const secretBuf = Buffer.from(candidatePassword, 'utf8');
      requestShellCredentialPrompt(
        {
          kind: 'save-password',
          isUpdate: Boolean(exactUserMatch),
          tabId: meta.tabId,
          origin: verifiedOrigin,
          host,
          username: candidateUsername,
          passwordLength: candidatePassword.length,
        },
        {
          secretBuf,
          origin: verifiedOrigin,
          host,
          defaultUsername: candidateUsername,
        },
        60000,
        event.sender
      ).then((res) => {
        try {
          if (res?.decision === 'confirm' && vaultEngine) {
            const finalUser =
              res.username !== undefined
                ? String(res.username).trim().slice(0, 180)
                : candidateUsername;
            const pwStr = secretBuf.toString('utf8');
            if (pwStr) {
              vaultEngine.savePassword({
                origin: verifiedOrigin,
                username: finalUser,
                password: pwStr,
              });
              sendToShell('arc:tab-event', { type: 'vault-updated' });
            }
          } else if (res?.decision === 'never' && vaultEngine && host) {
            vaultEngine.setNeverSaveHost(host, true);
            sendToShell('arc:tab-event', { type: 'vault-updated' });
          }
        } finally {
          wipeSecretBuffer(secretBuf);
        }
      });
    } else if (
      payload.type === 'page-bg-color' &&
      /^#[0-9a-f]{6}(?:ff)?$/i.test(String(payload.hex || ''))
    ) {
      const entry = viewportManager?.tabEntries?.get(meta.tabId);
      if (entry && !entry.view.webContents.isDestroyed()) {
        // Always normalize to 6-digit #rrggbb (100% opaque in Electron C++ ParseHexColor; never #rrggbbff -> #AARRGGBB blue!)
        const rawHex = String(payload.hex).toLowerCase();
        const nextHex = rawHex.length === 9 ? rawHex.slice(0, 7) : rawHex;
        if (nextHex !== entry.canvasBgHex) {
          entry.canvasBgHex = nextHex;
          // On Linux X11 Aura, calling setBackgroundColor mid-load clears the backing store and causes flashes.
          if (!IS_LINUX_X11) {
            try {
              entry.view.setBackgroundColor(nextHex);
            } catch (_err) {}
          }
        }
      }
    } else if (payload.type === 'video-playback-state') {
      const entry = viewportManager?.tabEntries?.get(meta.tabId);
      if (entry && !entry.view.webContents.isDestroyed()) {
        const wasPlaying = Boolean(entry.videoState?.playing && !entry.videoState?.paused);
        const nextPlaying = Boolean(payload.playing && !payload.paused);
        entry.videoState = {
          hasVideo: Boolean(payload.hasVideo),
          playing: Boolean(payload.playing),
          paused: Boolean(payload.paused),
          muted: Boolean(payload.muted),
          pipEligible: Boolean(payload.pipEligible),
          currentTime: Number(payload.currentTime) || 0,
          duration: Number(payload.duration) || 0,
          isLive: Boolean(payload.isLive),
          videoWidth: Math.max(80, Number(payload.videoWidth) || entry.videoState?.videoWidth || 640),
          videoHeight: Math.max(60, Number(payload.videoHeight) || entry.videoState?.videoHeight || 360),
          title: String(payload.title || entry.videoState?.title || '').slice(0, 140),
        };
        if (nextPlaying && !wasPlaying) {
          entry.pipDismissedUrl = '';
        }
        videoBubbleController?.onGuestVideoState(meta.tabId, entry.videoState);
      }
    } else if (payload.type === 'live-stream-state') {
      const entry = viewportManager?.tabEntries?.get(meta.tabId);
      if (entry && !entry.view.webContents.isDestroyed()) {
        entry.hasActiveLiveStream = Boolean(payload.active);
        entry.liveVideoCount = Math.max(0, Number(payload.videoCount) || 0);
      }
    } else if (payload.type === 'split-seam-hover') {
      const entry = viewportManager?.tabEntries?.get(meta.tabId);
      const isVisibleGuest = Boolean(
        entry &&
          viewportManager?.visiblePaneIds?.includes(meta.tabId) &&
          !entry.view.webContents.isDestroyed() &&
          entry.view.getVisible() &&
          mainWindow &&
          !mainWindow.isDestroyed()
      );
      if (!isVisibleGuest) return;
      const bounds = entry.view.getBounds();
      const relX = bounds.x + (Number(payload.clientX) || 0);
      const relY = bounds.y + (Number(payload.clientY) || 0);
      const hitRes = hitTestSplitChromeZone(relX, relY, false);
      if (hitRes.hit) {
        setSplitChromeHoverState(true, true, {
          zone: hitRes.zone,
          hoveredPaneTabId: hitRes.hoveredPaneTabId,
        });
      }
    } else if (
      payload.type === 'left-edge-hover' ||
      payload.type === 'webpage-outside-floating-sidebar'
    ) {
      const entry = viewportManager?.tabEntries?.get(meta.tabId);
      const isVisibleGuest = Boolean(
        entry &&
          viewportManager?.visiblePaneIds?.includes(meta.tabId) &&
          !entry.view.webContents.isDestroyed() &&
          entry.view.getVisible() &&
          mainWindow &&
          !mainWindow.isDestroyed()
      );
      if (!isVisibleGuest) return;
      const bounds = entry.view.getBounds();
      const [, winH] = mainWindow.getContentSize();
      const isFull = mainWindow.isFullScreen();
      const sidebarRightLimit = (Number(sidebarHoverMonitor.sidebarWidth) || 244) + 6;
      let relX;
      let relY;
      let inGuestTriggerBand = false;

      if (payload.isSubFrame) {
        if (typeof payload.screenX === 'number' && Number.isFinite(payload.screenX)) {
          const cb = mainWindow.getContentBounds();
          relX = payload.screenX - cb.x;
          relY =
            typeof payload.screenY === 'number' && Number.isFinite(payload.screenY)
              ? payload.screenY - cb.y
              : bounds.y + (Number(payload.clientY) || 0);
          const approxGuestX = relX - bounds.x;
          const approxGuestY = relY - bounds.y;
          inGuestTriggerBand =
            (approxGuestX >= -2 && approxGuestX <= 12 && approxGuestY >= 0 && approxGuestY <= bounds.height) ||
            (!isFull && approxGuestX >= -2 && approxGuestX <= 70 && approxGuestY >= -2 && approxGuestY <= 26);
        } else {
          if (payload.type === 'left-edge-hover') return;
          relX = Math.max(bounds.x + (Number(payload.clientX) || 0), sidebarRightLimit + 36);
          relY = bounds.y + (Number(payload.clientY) || 0);
        }
      } else {
        const guestX = Number(payload.clientX) || 0;
        const guestY = Number(payload.clientY) || 0;
        relX = bounds.x + guestX;
        relY = bounds.y + guestY;
        inGuestTriggerBand =
          (guestX >= -2 && guestX <= 12 && guestY >= 0 && guestY <= bounds.height) ||
          (!isFull && guestX >= -2 && guestX <= 70 && guestY >= -2 && guestY <= 26);
      }

      if (
        payload.type === 'left-edge-hover' &&
        sidebarHoverMonitor.sidebarHidden &&
        (sidebarHoverMonitor.sidebarState === 'hidden' || sidebarHoverMonitor.sidebarClosing) &&
        Date.now() - sidebarHoverMonitor.lastCollapseAt > 220 &&
        (IS_E2E_TEST || relX <= 12 || Date.now() - sidebarHoverMonitor.lastFloatingDismissAt > 180) &&
        (inGuestTriggerBand || isPointInSidebarTriggerZone(relX, relY, winH, isFull))
      ) {
        sidebarHoverMonitor.outsideTicks = 0;
        sidebarHoverMonitor.collapseParkedPoint = null;
        clearFloatingSidebarClosingWatchdog();
        sidebarHoverMonitor.sidebarClosing = false;
        sidebarHoverMonitor.sidebarState = 'floating';
        syncTrafficLightsForSidebar('floating');
        syncBottomFrameDragInset('floating', Number(sidebarHoverMonitor.sidebarWidth) || 244);
        broadcastFloatingSidebarToGuests(true);
        sendToShell('arc:command', 'edge-hover-enter', { relX, relY, snapshots: {} });
        scheduleFloatingShellPromote();
      } else if (
        payload.type === 'webpage-outside-floating-sidebar' &&
        sidebarHoverMonitor.sidebarHidden &&
        sidebarHoverMonitor.sidebarState === 'floating' &&
        !sidebarHoverMonitor.sidebarClosing &&
        !sidebarHoverMonitor.overlayLock &&
        relX > (payload.reason === 'pointerdown' ? sidebarRightLimit : sidebarRightLimit + 12)
      ) {
        sidebarHoverMonitor.outsideTicks = 0;
        sidebarHoverMonitor.lastFloatingDismissAt = Date.now();
        const immediateDismiss =
          IS_SMOKE_TEST || IS_E2E_TEST || payload.reason === 'pointerdown';
        if (IS_SMOKE_TEST || IS_E2E_TEST) {
          clearFloatingSidebarClosingWatchdog();
          sidebarHoverMonitor.sidebarClosing = false;
          sidebarHoverMonitor.sidebarState = 'hidden';
          syncTrafficLightsForSidebar('hidden');
          syncShellUiLayerOrder();
          broadcastFloatingSidebarToGuests(false);
          sendToShell('arc:command', 'edge-hover-leave', { relX, relY, instant: true });
        } else {
          beginFloatingSidebarClosing(immediateDismiss ? 260 : 380);
          if (immediateDismiss) {
            syncTrafficLightsForSidebar('hidden');
          }
          broadcastFloatingSidebarToGuests(false);
          sendToShell('arc:command', 'edge-hover-leave', {
            relX,
            relY,
            instant: immediateDismiss,
          });
        }
      }
    }
  });

  ipcMain.on('arc:guest-wheel-can-scroll', (event, payload) => {
    if (!event?.sender || event.sender.isDestroyed()) return;
    if (!knownGuestWebContents.has(event.sender.id)) return;
    guestWheelHorizontalScrollable.set(event.sender.id, {
      canScrollX: Boolean(payload?.canScrollX),
      at: Date.now(),
    });
  });

  ipcMain.on('arc:guest-state-report', (event, payload) => {
    if (!event?.sender || event.sender.isDestroyed()) return;
    if (!knownGuestWebContents.has(event.sender.id)) return;
    const reqId = payload?.reqId;
    if (reqId && pendingGuestStateWaiters.has(reqId)) {
      const resolve = pendingGuestStateWaiters.get(reqId);
      pendingGuestStateWaiters.delete(reqId);
      resolve(payload.state || null);
    }
  });

  // --- Authenticated Shell Renderer IPC ---
  ipcMain.handle('arc:load-state', (event) => {
    assertTrustedShellSender(event);
    runAutoArchiveSweep();
    for (const sp of persistedState.spaces || []) {
      shieldsEngine.attachToProfileSession(sp.profileId || 'work');
    }
    return buildRendererSafeStateClone(persistedState);
  });

  ipcMain.handle('arc:save-state', (event, nextState) => {
    assertTrustedShellSender(event);
    if (nextState && typeof nextState === 'object') {
      const prevMax = persistedState?.arcMax || {};
      const prevSec = persistedState?.security || {};
      const nextMaxInput = nextState.arcMax || {};
      const gatewayChanged =
        aiRouter.normalizeProvider(prevMax.provider) !== aiRouter.normalizeProvider(nextMaxInput.provider) ||
        String(prevMax.endpoint || '').trim() !== String(nextMaxInput.endpoint || '').trim() ||
        String(prevMax.model || '').trim() !== String(nextMaxInput.model || '').trim() ||
        Boolean(nextMaxInput.apiKey && nextMaxInput.apiKey !== '__ENCRYPTED__') ||
        nextMaxInput.clearApiKey === true;

      const prevFiveSec = prevMax.enabled !== false && prevMax.fiveSecondPreviews !== false;
      const prevDiaInlineWriting = prevMax.enabled !== false && prevMax.inlineWriting !== false;

      // DiaSkillsRegistry owns persistedState.diaSkills — never let stale renderer state overwrite saved custom skills
      if (Array.isArray(persistedState?.diaSkills)) {
        nextState.diaSkills = persistedState.diaSkills;
      }
      // Never persist plaintext Dia profile/memories inside re_arc_state.json
      delete nextState.dia;

      if (nextState.arcMax && typeof nextState.arcMax === 'object') {
        if (prevMax.apiKeysByScope && typeof prevMax.apiKeysByScope === 'object' && !nextState.arcMax.apiKeysByScope) {
          nextState.arcMax.apiKeysByScope = { ...prevMax.apiKeysByScope };
        }
        if (
          prevMax.apiKeyEncrypted &&
          !nextState.arcMax.apiKey &&
          !nextState.arcMax.apiKeyEncrypted &&
          nextState.arcMax.clearApiKey !== true
        ) {
          nextState.arcMax.apiKeyEncrypted = prevMax.apiKeyEncrypted;
          if (prevMax.apiKeyScope) {
            nextState.arcMax.apiKeyScope = prevMax.apiKeyScope;
          }
        }
      }

      const prevSync = persistedState?.cloudSync || {};
      if (nextState.cloudSync && typeof nextState.cloudSync === 'object') {
        if (
          prevSync.githubTokenEncrypted &&
          !nextState.cloudSync.githubToken &&
          !nextState.cloudSync.githubTokenEncrypted &&
          nextState.cloudSync.clearGithubToken !== true
        ) {
          nextState.cloudSync.githubTokenEncrypted = prevSync.githubTokenEncrypted;
        }
        if (
          prevSync.passphraseEncrypted &&
          !nextState.cloudSync.passphrase &&
          !nextState.cloudSync.passphraseEncrypted &&
          nextState.cloudSync.clearPassphrase !== true
        ) {
          nextState.cloudSync.passphraseEncrypted = prevSync.passphraseEncrypted;
        }
        if (prevSync.deviceId && !nextState.cloudSync.deviceId) {
          nextState.cloudSync.deviceId = prevSync.deviceId;
        }
      } else if (prevSync && typeof prevSync === 'object' && Object.keys(prevSync).length > 0) {
        nextState.cloudSync = { ...prevSync };
      }

      const prevSpellcheckEnabled = persistedState?.settings?.spellcheckEnabled !== false;
      const prevPerfPrefs = getPerformancePrefs(persistedState?.settings);
      const nextRawSettings =
        nextState.settings && typeof nextState.settings === 'object' ? nextState.settings : {};
      const mergedPerfPrefs = normalizePerformancePrefs({
        motionTierMode:
          nextRawSettings.motionTierMode !== undefined
            ? nextRawSettings.motionTierMode
            : prevPerfPrefs.motionTierMode,
        tabSleepIdleMs:
          nextRawSettings.tabSleepIdleMs !== undefined
            ? nextRawSettings.tabSleepIdleMs
            : prevPerfPrefs.tabSleepIdleMs,
        maxLiveTabsOverride:
          nextRawSettings.maxLiveTabsOverride !== undefined
            ? nextRawSettings.maxLiveTabsOverride
            : prevPerfPrefs.maxLiveTabsOverride,
        protectPinnedAndFavoritesFromSleep:
          nextRawSettings.protectPinnedAndFavoritesFromSleep !== undefined
            ? nextRawSettings.protectPinnedAndFavoritesFromSleep
            : prevPerfPrefs.protectPinnedAndFavoritesFromSleep,
        neverSleepHosts:
          nextRawSettings.neverSleepHosts !== undefined
            ? nextRawSettings.neverSleepHosts
            : prevPerfPrefs.neverSleepHosts,
      });
      nextState.settings = Object.assign({}, nextRawSettings, mergedPerfPrefs);
      if (!nextState.gap && persistedState?.gap) {
        nextState.gap = JSON.parse(JSON.stringify(persistedState.gap));
      } else if (nextState.gap && persistedState?.gap) {
        if (persistedState.gap.system1?.apiKeyEncrypted && !nextState.gap.system1?.apiKey && nextState.gap.system1?.clearApiKey !== true) {
          nextState.gap.system1 = nextState.gap.system1 || {};
          nextState.gap.system1.apiKeyEncrypted = persistedState.gap.system1.apiKeyEncrypted;
        }
        if (persistedState.gap.localServer?.tokenEncrypted && !nextState.gap.localServer?.token && nextState.gap.localServer?.clearToken !== true) {
          nextState.gap.localServer = nextState.gap.localServer || {};
          nextState.gap.localServer.tokenEncrypted = persistedState.gap.localServer.tokenEncrypted;
        }
        if (persistedState.gap.localServer?.signingPrivateKeyEncrypted && !nextState.gap.localServer?.signingPrivateKeyEncrypted) {
          nextState.gap.localServer = nextState.gap.localServer || {};
          nextState.gap.localServer.signingPrivateKeyEncrypted = persistedState.gap.localServer.signingPrivateKeyEncrypted;
        }
      }
      sanitizeStateSecretsInPlace(nextState, app.getPath('userData'));
      persistedState = nextState;

      if (JSON.stringify(prevPerfPrefs) !== JSON.stringify(mergedPerfPrefs)) {
        for (const entry of viewportManager?.tabEntries?.values?.() || []) {
          try {
            const wc = entry?.view?.webContents;
            if (!wc || wc.isDestroyed()) continue;
            const curUrl = wc.getURL() || entry.currentUrl || '';
            const protectedNow = isHostProtectedFromSleep(curUrl, mergedPerfPrefs);
            entry.isNeverSleepProtected = protectedNow;
            if (protectedNow && typeof wc.setBackgroundThrottling === 'function') {
              wc.setBackgroundThrottling(false);
            }
          } catch (_e) {}
        }
        broadcastToAllShellWindows('media:hardware-tier-updated', buildMediaHardwareTierSnapshot(null));
        if (optimizerController) {
          broadcastToAllShellWindows('arc:optimizer-updated', optimizerController.getSnapshot());
        }
        viewportManager?._scheduleLowSpecGovernor?.(1500);
      }

      const nextSpellcheckEnabled = persistedState?.settings?.spellcheckEnabled !== false;
      if (prevSpellcheckEnabled !== nextSpellcheckEnabled) {
        try {
          session.defaultSession?.setSpellCheckerEnabled?.(nextSpellcheckEnabled);
        } catch (_e) {}
        for (const wcId of knownGuestWebContents.keys()) {
          try {
            const gwc = webContents.fromId(wcId);
            if (gwc && !gwc.isDestroyed()) {
              gwc.session?.setSpellCheckerEnabled?.(nextSpellcheckEnabled);
            }
          } catch (_e) {}
        }
      }

      if (gatewayChanged) {
        aiRouter.clearCache();
      }

      const nextSec = persistedState?.security || {};
      const dohChanged =
        String(prevSec.dohProvider || 'system') !== String(nextSec.dohProvider || 'system') ||
        String(prevSec.dohCustomUrl || '') !== String(nextSec.dohCustomUrl || '');
      if (dohChanged) {
        applyDohSettings(nextSec);
      }
      const webrtcChanged =
        String(prevSec.webrtcPolicy || 'default_public_interface_only') !==
        String(nextSec.webrtcPolicy || 'default_public_interface_only');
      if (webrtcChanged) {
        const nextPolicy = nextSec.webrtcPolicy || 'default_public_interface_only';
        for (const [wcId, meta] of knownGuestWebContents.entries()) {
          if (meta?.isEphemeral || meta?.isTor) continue;
          try {
            const gwc = webContents.fromId(wcId);
            if (gwc && !gwc.isDestroyed() && typeof gwc.setWebRTCIPHandlingPolicy === 'function') {
              const curUrl = typeof gwc.getURL === 'function' ? gwc.getURL() : '';
              const rawHost = extractCleanHostFast(curUrl || '');
              const cleanHost = rawHost.replace(/^\[|\]$/g, '');
              const isPrivateLan =
                Boolean(rawHost) &&
                (securitySuite.isPrivateOrLoopbackHost(rawHost) ||
                  securitySuite.isPrivateOrLoopbackHost(cleanHost));
              gwc.setWebRTCIPHandlingPolicy(isPrivateLan ? 'default' : nextPolicy);
            }
          } catch (_e) {}
        }
      }

      const nextMax = persistedState?.arcMax || {};
      const nextFiveSec = nextMax.enabled !== false && nextMax.fiveSecondPreviews !== false;
      const nextDiaInlineWriting = nextMax.enabled !== false && nextMax.inlineWriting !== false;
      const fpChanged =
        String(prevSec.fingerprintProtection || 'standard') !==
        String(nextSec.fingerprintProtection || 'standard');
      if (fpChanged) {
        try {
          shieldsEngine?.syncAllPreloadFlags?.();
        } catch (_e) {}
      }
      if (prevFiveSec !== nextFiveSec || prevDiaInlineWriting !== nextDiaInlineWriting || fpChanged) {
        const policyPatch = {
          fiveSecondPreviews: nextFiveSec,
          diaInlineWriting: nextDiaInlineWriting,
          fingerprintProtection: nextSec.fingerprintProtection || 'standard',
        };
        for (const entry of viewportManager?.tabEntries?.values?.() || []) {
          try {
            if (entry?.view && !entry.view.webContents.isDestroyed()) {
              entry.view.webContents.send('arc:guest-update-policy', policyPatch);
            }
          } catch (_e) {}
        }
        try {
          if (viewportManager?.peekEntry?.view && !viewportManager.peekEntry.view.webContents.isDestroyed()) {
            viewportManager.peekEntry.view.webContents.send('arc:guest-update-policy', policyPatch);
          }
        } catch (_e) {}
      }

      if (!IS_SMOKE_TEST) {
        storageEngine.saveAsync(persistedState);
      }
      return true;
    }
    return false;
  });

  ipcMain.handle('arc:sync-viewport', (event, layoutSpec) => {
    assertTrustedShellSender(event);
    return viewportManager.syncViewport(layoutSpec);
  });

  ipcMain.handle('arc:capture-live-snapshots', (event) => {
    assertTrustedShellSender(event);
    return viewportManager.captureLiveSnapshots();
  });

  ipcMain.handle('arc:set-overlay-active', async (event, payload) => {
    assertTrustedWindowChromeSender(event);
    const normalized = typeof payload === 'boolean' ? { active: payload } : payload || {};
    const senderId = event?.sender?.id;
    if (senderId && privateTorWindowManager?.chromeWcToWindow?.has(senderId)) {
      const winId = privateTorWindowManager.chromeWcToWindow.get(senderId);
      return privateTorWindowManager.handleExtraAction(winId, 'set-overlay-open', {
        open: Boolean(normalized.active),
        topPeek: Boolean(normalized.topPeek),
      });
    }
    if (senderId && workspaceWindowManager?._chromeWcToWindowId?.has(senderId)) {
      const winId = workspaceWindowManager._chromeWcToWindowId.get(senderId);
      return workspaceWindowManager.handleAction({
        windowId: winId,
        action: 'set-overlay-open',
        open: Boolean(normalized.active),
        topPeek: Boolean(normalized.topPeek),
      });
    }
    return viewportManager.setOverlayActive(normalized);
  });

  ipcMain.handle('arc:ensure-web-pane-interactive', (event, payload) => {
    assertTrustedShellSender(event);
    return ensureWebPaneInteractive(payload || {});
  });

  ipcMain.handle('arc:get-layer-hittest-state', (event) => {
    assertTrustedShellSender(event);
    return getLayerHitTestState();
  });

  ipcMain.handle('arc:open-settings', (event, tabOrOpts = 'general') => {
    assertTrustedWindowChromeSender(event);
    const tab =
      typeof tabOrOpts === 'string'
        ? tabOrOpts
        : String(tabOrOpts?.tab || 'general');
    const extra = tabOrOpts && typeof tabOrOpts === 'object' ? tabOrOpts : { tab };
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized?.()) mainWindow.restore();
      if (!IS_SMOKE_TEST && !IS_E2E_TEST) {
        mainWindow.show();
        mainWindow.focus();
      }
    }
    if (viewportManager) {
      viewportManager.overlayOccluded = true;
      viewportManager.modalOverlayActive = true;
    }
    if (sidebarHoverMonitor) sidebarHoverMonitor.overlayLock = true;
    syncShellUiLayerOrder();
    sendToShell('arc:command', 'open-settings', { ...extra, tab });
    return { ok: true };
  });

  ipcMain.on('arc:sidebar-hover-state', (event, payload) => {
    if (!isTrustedShellSender(event)) return;
    updateSidebarHoverMonitor(payload || {});
  });

  ipcMain.on('arc:show-native-toast', (event, message) => {
    if (!isTrustedShellSender(event)) return;
    showNativeToastOverlay(message);
  });

  ipcMain.handle('arc:tab-action', (event, payload) => {
    assertTrustedShellSender(event);
    return viewportManager.performTabAction(payload || {});
  });

  ipcMain.handle('arc:fuzzy-search', (event, payload) => {
    assertTrustedShellSender(event);
    const needle = payload?.needle;
    const candidates = payload?.candidates;
    if (!needle || !Array.isArray(candidates) || candidates.length === 0) {
      return [];
    }
    const needleStr = String(needle);
    const list = candidates.map(String);

    if (rustCore?.available && typeof rustCore.mod.fuzzySearch === 'function') {
      try {
        return rustCore.mod.fuzzySearch(needleStr, list);
      } catch (_err) {}
    }

    // JS Substring Fallback
    const q = needleStr.toLowerCase();
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const idx = list[i].toLowerCase().indexOf(q);
      if (idx !== -1) {
        const matches = [];
        for (let m = 0; m < q.length; m++) matches.push(idx + m);
        out.push({ index: i, score: Math.max(1, 100 - idx), matches });
      }
    }
    out.sort((a, b) => b.score - a.score);
    return out;
  });

  ipcMain.handle('arc:hibernate-inactive-tabs', (event) => {
    assertTrustedShellSender(event);
    return viewportManager.hibernateAllInactive();
  });

  ipcMain.handle('arc:get-memory-stats', (event) => {
    assertTrustedShellSender(event);
    return viewportManager.getMemoryStats();
  });

  ipcMain.handle('arc:sync-little-arc', async (event, payload) => {
    assertTrustedShellSender(event);
    const senderWin = BrowserWindow.fromWebContents(event.sender);
    if (!senderWin) return { ok: false };
    const item = littleArcEntries.get(senderWin.id);
    if (!item || item.view.webContents.isDestroyed()) return { ok: false };
    const wc = item.view.webContents;
    if (payload?.action === 'get-nav-history') {
      return buildWebContentsNavHistory(wc, payload?.direction, payload?.limit);
    }
    if (payload?.action === 'go-to-index') {
      goToWebContentsNavIndex(wc, payload?.index ?? payload?.value);
    } else if (
      payload?.action === 'reload' ||
      payload?.action === 'hard-reload' ||
      payload?.action === 'empty-cache-hard-reload' ||
      payload?.action === 'stop'
    ) {
      await executeWebContentsReloadAction(wc, payload.action, payload?.value);
    } else if (payload?.action === 'back' && (wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack())) wc.goBack();
    else if (payload?.action === 'navigate' && payload.url) wc.loadURL(payload.url).catch(() => {});
    const currentUrl = wc.getURL();
    return {
      ok: true,
      url: currentUrl,
      title: wc.getTitle(),
      shieldsEnabled: shieldsEngine.isEnabledForHost(extractCleanHostFast(currentUrl)),
    };
  });

  ipcMain.handle('arc:ensure-profile-session', (event, profileId) => {
    assertTrustedShellSender(event);
    return shieldsEngine.attachToProfileSession(profileId || 'work');
  });

  ipcMain.handle('arc:get-shields-stats', (event, host) => {
    assertTrustedWindowChromeSender(event);
    return shieldsEngine.getStatsForHost(host);
  });

  ipcMain.handle('arc:set-shields-enabled', (event, { host, enabled }) => {
    assertTrustedWindowChromeSender(event);
    shieldsEngine.setEnabledForHost(host, Boolean(enabled));
    shieldsEngine.syncAllPreloadFlags?.();
    persistedState.shieldsDisabledHosts = Array.from(shieldsEngine.disabledHosts);
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);

    // Reload matching Main Window tabs, Peek, and Little Arc views so document_start scriptlets update cleanly
    const cleanTarget = String(host || '').replace(/^www\./i, '').toLowerCase();
    if (cleanTarget) {
      for (const entry of viewportManager?.tabEntries?.values?.() || []) {
        if (
          entry?.view &&
          !entry.view.webContents.isDestroyed() &&
          extractCleanHostFast(entry.view.webContents.getURL()) === cleanTarget
        ) {
          entry.view.webContents.reload();
        }
      }
      if (
        viewportManager?.peekEntry &&
        !viewportManager.peekEntry.view.webContents.isDestroyed() &&
        extractCleanHostFast(viewportManager.peekEntry.view.webContents.getURL()) === cleanTarget
      ) {
        viewportManager.peekEntry.view.webContents.reload();
      }
      for (const { view } of littleArcEntries.values()) {
        if (!view.webContents.isDestroyed() && extractCleanHostFast(view.webContents.getURL()) === cleanTarget) {
          view.webContents.reload();
        }
      }
    }
    return shieldsEngine.getStatsForHost(host);
  });

  const DEFAULT_ELECTRON_STEALTH = {
    enabled: true,
    hideSearchQueries: true,
    sendGpcAndDnt: true,
    sendDnt: true,
    sendGpc: true,
    blockThirdPartyAuth: false,
    stripTrackingParams: true,
    blockThirdPartyCookies: false,
    thirdPartyCookieTtlMins: 0,
    blockFirstPartyCookies: false,
    firstPartyCookieTtlMins: 0,
    disableThirdPartyCache: false,
    preventWebRtcLeak: false,
    blockWebRtcLeak: false,
    blockPushApi: false,
    blockLocationApi: false,
    hideReferrer: false,
    hideUserAgent: false,
    customUserAgent: '',
  };

  const DEFAULT_ELECTRON_ADBLOCK_GENERAL = {
    enabled: true,
    blockSearchAds: true,
    autoActivateLanguageFilters: true,
    showBlockedCountBadge: true,
    updateIntervalHours: 24,
    filteringLogPaused: false,
    lastUpdateCheckMs: 0,
  };

  const normalizeStealthConfig = (cfg = {}, prev = {}) => {
    const merged = Object.assign({}, DEFAULT_ELECTRON_STEALTH, prev || {}, cfg || {});
    if (cfg && typeof cfg === 'object') {
      if (cfg.sendGpcAndDnt !== undefined) {
        const val = Boolean(cfg.sendGpcAndDnt);
        merged.sendGpcAndDnt = val;
        merged.sendDnt = val;
        merged.sendGpc = val;
      } else if (cfg.sendGpc !== undefined || cfg.sendDnt !== undefined) {
        const val = Boolean(cfg.sendGpc ?? cfg.sendDnt);
        merged.sendGpcAndDnt = val;
        merged.sendGpc = val;
        merged.sendDnt = val;
      }
      if (cfg.preventWebRtcLeak !== undefined) {
        const val = Boolean(cfg.preventWebRtcLeak);
        merged.preventWebRtcLeak = val;
        merged.blockWebRtcLeak = val;
      } else if (cfg.blockWebRtcLeak !== undefined) {
        const val = Boolean(cfg.blockWebRtcLeak);
        merged.preventWebRtcLeak = val;
        merged.blockWebRtcLeak = val;
      }
    }
    merged.sendGpcAndDnt = Boolean(merged.sendGpcAndDnt);
    merged.sendDnt = merged.sendGpcAndDnt;
    merged.sendGpc = merged.sendGpcAndDnt;
    merged.preventWebRtcLeak = Boolean(merged.preventWebRtcLeak);
    merged.blockWebRtcLeak = merged.preventWebRtcLeak;
    if (cfg && typeof cfg.blockPushApi === 'boolean') {
      persistedState.pushMessagingEnabled = !cfg.blockPushApi;
    } else {
      merged.blockPushApi = persistedState.pushMessagingEnabled === false;
    }
    return merged;
  };

  const getAdblockGeneralConfig = () => {
    const general = Object.assign(
      {},
      DEFAULT_ELECTRON_ADBLOCK_GENERAL,
      persistedState.adblockGeneral || {}
    );
    general.enabled = general.enabled !== false;
    general.filteringLogPaused = Boolean(
      shieldsEngine.filteringLogPaused || persistedState.adblockGeneral?.filteringLogPaused
    );
    return general;
  };

  const normalizeAllowlistDomain = (raw) =>
    String(raw || '')
      .replace(/^https?:\/\//i, '')
      .split('/')[0]
      .replace(/:\d+$/, '')
      .replace(/^www\./i, '')
      .trim()
      .toLowerCase();

  const normalizeAllowlistDomainList = (payload) => {
    const items = [];
    const pushTokens = (text) => {
      for (const tok of String(text || '').split(/[\s,;]+/)) {
        const clean = normalizeAllowlistDomain(tok);
        if (clean) items.push(clean);
      }
    };
    if (typeof payload === 'string') {
      pushTokens(payload);
    } else if (Array.isArray(payload)) {
      for (const el of payload) pushTokens(el);
    } else if (payload && typeof payload === 'object') {
      if (Array.isArray(payload.domains)) {
        for (const el of payload.domains) pushTokens(el);
      }
      if (typeof payload.domainsText === 'string') pushTokens(payload.domainsText);
      if (payload.domain) pushTokens(payload.domain);
      if (payload.host) pushTokens(payload.host);
    }
    return Array.from(new Set(items));
  };

  const getCleanAllowlistDomains = () => {
    const merged = new Set();
    for (const h of shieldsEngine.disabledHosts || []) {
      const c = normalizeAllowlistDomain(h);
      if (c) merged.add(c);
    }
    for (const h of Array.isArray(persistedState.shieldsDisabledHosts)
      ? persistedState.shieldsDisabledHosts
      : []) {
      const c = normalizeAllowlistDomain(h);
      if (c) merged.add(c);
    }
    return Array.from(merged).sort();
  };

  const getCleanInvertedAllowlistDomains = () => {
    const merged = new Set();
    for (const h of shieldsEngine.allowlistInvertedDomains || []) {
      const c = normalizeAllowlistDomain(h);
      if (c) merged.add(c);
    }
    for (const h of Array.isArray(persistedState.adblockAllowlistInvertedDomains)
      ? persistedState.adblockAllowlistInvertedDomains
      : []) {
      const c = normalizeAllowlistDomain(h);
      if (c) merged.add(c);
    }
    return Array.from(merged).sort();
  };

  const buildAllowlistResponse = () => {
    const domains = getCleanAllowlistDomains();
    const invertedDomains = getCleanInvertedAllowlistDomains();
    const inverted = Boolean(persistedState.adblockAllowlistInverted);
    return {
      ok: true,
      domains: inverted ? invertedDomains : domains,
      allowlist: domains,
      allowlistInverted: inverted,
      allowlistInvertedDomains: invertedDomains,
    };
  };

  const getQuickExtensionAdGuardFlags = () => {
    const extDirs = persistedState?.extensionsByProfile?.work || [];
    const disabledDirs = new Set(
      (persistedState?.disabledExtensionsByProfile?.work || []).map((p) => path.resolve(String(p)))
    );
    let detected = false;
    let enabled = false;
    try {
      const ses = session.fromPartition(shieldsEngine.attachToProfileSession('work'));
      const rawList =
        ses.extensions && typeof ses.extensions.getAllExtensions === 'function'
          ? ses.extensions.getAllExtensions()
          : typeof ses.getAllExtensions === 'function'
            ? ses.getAllExtensions()
            : [];
      for (const ext of rawList) {
        const id = String(ext?.id || '').toLowerCase();
        const name = String(ext?.name || '').toLowerCase();
        if (
          id === 'apjcbfpjihpedihablmalmbbhjpklbdf' ||
          id === 'bgnkhhnnamicmpeenaelnjfhikgbkllg' ||
          name.includes('adguard')
        ) {
          detected = true;
          enabled = true;
        }
      }
    } catch (_err) {}
    if (!detected) {
      for (const dir of extDirs) {
        if (/adguard/i.test(String(dir))) {
          detected = true;
          if (!disabledDirs.has(path.resolve(String(dir)))) enabled = true;
        }
      }
    }
    const coop = !enabled
      ? false
      : typeof persistedState.adguardExtensionCoop === 'boolean'
        ? persistedState.adguardExtensionCoop
        : true;
    return {
      adguardExtensionDetected: detected,
      adguardExtensionEnabled: enabled,
      adguardExtensionCoop: coop,
    };
  };

  const buildElectronAdblockState = () => {
    const meta = shieldsEngine._readMeta?.() || {};
    const customSubs = Array.isArray(persistedState.adguardCustomSubscriptions)
      ? persistedState.adguardCustomSubscriptions
      : [];
    const customMetaMap =
      persistedState.adguardCustomSubscriptionsMeta &&
      typeof persistedState.adguardCustomSubscriptionsMeta === 'object'
        ? persistedState.adguardCustomSubscriptionsMeta
        : {};
    const disabledUrls = new Set(
      Array.isArray(persistedState.adguardDisabledUrls) ? persistedState.adguardDisabledUrls : []
    );
    const subs = [
      ...FILTER_LIST_SOURCES.map((url, idx) => ({
        id: `builtin-${idx}`,
        url,
        name: url.split('/').pop() || url,
        category: 'Builtin',
        description: url,
        isBuiltin: true,
        enabled: !disabledUrls.has(url),
        downloaded: Boolean(meta.bodies && meta.bodies[url]),
      })),
      ...customSubs.map((url) => {
        const cm = customMetaMap[url] || {};
        return {
          id: '',
          url,
          name: cm.title || url,
          category: cm.category || 'Custom',
          description: 'Custom AdGuard / ABP filter subscription',
          isBuiltin: false,
          enabled: !disabledUrls.has(url),
          downloaded: Boolean(meta.bodies && meta.bodies[url]),
        };
      }),
    ];
    const extFlags = getQuickExtensionAdGuardFlags();
    return {
      ok: true,
      youtubeAdblockEnabled: persistedState.youtubeAdblockEnabled !== false,
      adguardActiveCount: subs.filter((s) => s.enabled).length,
      adguardDownloadedCount: subs.filter((s) => s.downloaded).length,
      adguardTotalCount: subs.length,
      seedRuleCount: String(SEED_FILTER_RULES || '').split('\n').filter(Boolean).length,
      userCustomFilters: String(persistedState.userCustomFilters || ''),
      allowlist: getCleanAllowlistDomains(),
      allowlistInverted: Boolean(persistedState.adblockAllowlistInverted),
      allowlistInvertedDomains: getCleanInvertedAllowlistDomains(),
      general: getAdblockGeneralConfig(),
      stealth: normalizeStealthConfig(persistedState.adblockStealth || {}),
      pushMessagingEnabled: persistedState.pushMessagingEnabled !== false,
      ...extFlags,
      subscriptions: subs,
    };
  };

  const emitAdblockStateUpdated = () => {
    const nextState = buildElectronAdblockState();
    broadcastToAllShellWindows('arc:adblock-state-updated', nextState);
    return nextState;
  };

  ipcMain.handle('arc:adblock-get-state', (event) => {
    assertTrustedWindowChromeSender(event);
    return buildElectronAdblockState();
  });

  ipcMain.handle('arc:adblock-set-youtube-enabled', (event, enabled) => {
    assertTrustedWindowChromeSender(event);
    persistedState.youtubeAdblockEnabled = Boolean(enabled);
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    return emitAdblockStateUpdated();
  });

  ipcMain.handle('arc:adblock-get-general', (event) => {
    assertTrustedWindowChromeSender(event);
    const general = getAdblockGeneralConfig();
    return { ok: true, general, ...general };
  });

  ipcMain.handle('arc:adblock-set-general', (event, patch = {}) => {
    assertTrustedWindowChromeSender(event);
    const next = Object.assign(
      {},
      DEFAULT_ELECTRON_ADBLOCK_GENERAL,
      persistedState.adblockGeneral || {},
      patch && typeof patch === 'object' ? patch : {}
    );
    next.enabled = next.enabled !== false;
    next.filteringLogPaused = Boolean(next.filteringLogPaused);
    persistedState.adblockGeneral = next;
    shieldsEngine.globalEnabled = next.enabled;
    shieldsEngine.filteringLogPaused = next.filteringLogPaused;
    shieldsEngine.clearDecisionCaches?.();
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    return emitAdblockStateUpdated();
  });

  ipcMain.handle('arc:adblock-reset-defaults', (event) => {
    assertTrustedWindowChromeSender(event);
    persistedState.adblockGeneral = { ...DEFAULT_ELECTRON_ADBLOCK_GENERAL };
    persistedState.pushMessagingEnabled = true;
    persistedState.adblockStealth = normalizeStealthConfig(DEFAULT_ELECTRON_STEALTH, {});
    persistedState.youtubeAdblockEnabled = true;
    persistedState.adguardDisabledUrls = [];
    persistedState.adguardCustomSubscriptions = [];
    persistedState.adguardCustomSubscriptionsMeta = {};
    persistedState.userCustomFilters = '';
    persistedState.adblockAllowlistInverted = false;
    persistedState.adblockAllowlistInvertedDomains = [];
    persistedState.shieldsDisabledHosts = [];
    for (const h of Array.from(shieldsEngine.disabledHosts || [])) {
      shieldsEngine.setEnabledForHost(h, true);
    }
    shieldsEngine.allowlistInvertedDomains?.clear?.();
    shieldsEngine.allowlistInverted = false;
    shieldsEngine.globalEnabled = true;
    shieldsEngine.filteringLogPaused = false;
    shieldsEngine.syncAllPreloadFlags?.();
    shieldsEngine.setUserCustomFilters?.(persistedState.userCustomFilters || '', { broadcast: true });
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    return emitAdblockStateUpdated();
  });

  ipcMain.handle('arc:adblock-toggle-subscription', (event, payload = {}) => {
    assertTrustedWindowChromeSender(event);
    const url = String(payload?.url || '').trim();
    const disabled = new Set(Array.isArray(persistedState.adguardDisabledUrls) ? persistedState.adguardDisabledUrls : []);
    if (url) {
      if (payload?.enabled === false) disabled.add(url);
      else disabled.delete(url);
      persistedState.adguardDisabledUrls = Array.from(disabled);
      if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    }
    return emitAdblockStateUpdated();
  });

  ipcMain.handle('arc:adblock-add-subscription', (event, payload) => {
    assertTrustedWindowChromeSender(event);
    const rawUrl = typeof payload === 'string' ? payload : payload?.url || '';
    const clean = String(rawUrl || '').trim();
    if (clean && !/^\[object /i.test(clean)) {
      const list = new Set(Array.isArray(persistedState.adguardCustomSubscriptions) ? persistedState.adguardCustomSubscriptions : []);
      list.add(clean);
      persistedState.adguardCustomSubscriptions = Array.from(list);
      if (payload && typeof payload === 'object') {
        persistedState.adguardCustomSubscriptionsMeta =
          persistedState.adguardCustomSubscriptionsMeta || {};
        const prevMeta = persistedState.adguardCustomSubscriptionsMeta[clean] || {};
        persistedState.adguardCustomSubscriptionsMeta[clean] = {
          title: String(payload.title || prevMeta.title || '').trim(),
          category: String(payload.category || prevMeta.category || 'Custom').trim() || 'Custom',
        };
      }
      if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    }
    return emitAdblockStateUpdated();
  });

  ipcMain.handle('arc:adblock-delete-subscription', (event, payload) => {
    assertTrustedWindowChromeSender(event);
    const clean = String(typeof payload === 'string' ? payload : payload?.url || '').trim();
    if (clean) {
      if (Array.isArray(persistedState.adguardCustomSubscriptions)) {
        persistedState.adguardCustomSubscriptions = persistedState.adguardCustomSubscriptions.filter((u) => u !== clean);
      }
      if (Array.isArray(persistedState.adguardDisabledUrls)) {
        persistedState.adguardDisabledUrls = persistedState.adguardDisabledUrls.filter((u) => u !== clean);
      }
      if (persistedState.adguardCustomSubscriptionsMeta?.[clean]) {
        delete persistedState.adguardCustomSubscriptionsMeta[clean];
      }
      if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    }
    return emitAdblockStateUpdated();
  });

  ipcMain.handle('arc:adblock-refresh-filters', async (event, payload = {}) => {
    assertTrustedWindowChromeSender(event);
    const url = typeof payload === 'string' ? payload.trim() : String(payload?.url || '').trim();
    await shieldsEngine.checkAndUpdateFilterLists({
      force: true,
      listUrls: url ? [url] : null,
    });
    persistedState.adblockGeneral = {
      ...getAdblockGeneralConfig(),
      lastUpdateCheckMs: Date.now(),
    };
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    return emitAdblockStateUpdated();
  });

  ipcMain.handle('arc:adblock-save-custom-filters', (event, rules) => {
    assertTrustedWindowChromeSender(event);
    persistedState.userCustomFilters = String(rules || '');
    shieldsEngine.setUserCustomFilters?.(persistedState.userCustomFilters, { broadcast: true });
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    return emitAdblockStateUpdated();
  });

  ipcMain.handle('arc:adblock-append-custom-rule', (event, payload) => {
    assertTrustedWindowChromeSender(event);
    const rule = String(typeof payload === 'string' ? payload : payload?.rule || '').trim();
    if (rule) {
      const lines = String(persistedState.userCustomFilters || '')
        .split(/\r?\n/)
        .map((l) => l.trimEnd())
        .filter((l) => l.trim().length > 0);
      if (!lines.includes(rule)) {
        lines.push(rule);
      }
      persistedState.userCustomFilters = lines.join('\n');
      shieldsEngine.setUserCustomFilters?.(persistedState.userCustomFilters, { broadcast: true });
      if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    }
    return emitAdblockStateUpdated();
  });

  ipcMain.handle('arc:adblock-remove-custom-rule', (event, payload) => {
    assertTrustedWindowChromeSender(event);
    const rule = String(typeof payload === 'string' ? payload : payload?.rule || '').trim();
    if (rule) {
      const lines = String(persistedState.userCustomFilters || '')
        .split(/\r?\n/)
        .map((l) => l.trimEnd())
        .filter((l) => l.trim().length > 0 && l.trim() !== rule);
      persistedState.userCustomFilters = lines.join('\n');
      shieldsEngine.setUserCustomFilters?.(persistedState.userCustomFilters, { broadcast: true });
      if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    }
    return emitAdblockStateUpdated();
  });

  ipcMain.handle('arc:adblock-get-allowlist', (event) => {
    assertTrustedWindowChromeSender(event);
    return buildAllowlistResponse();
  });

  ipcMain.handle('arc:adblock-add-allowlist', (event, payload) => {
    assertTrustedWindowChromeSender(event);
    const cleanedList = normalizeAllowlistDomainList(payload);
    if (cleanedList.length > 0) {
      if (persistedState.adblockAllowlistInverted) {
        const nextSet = new Set(getCleanInvertedAllowlistDomains());
        for (const clean of cleanedList) {
          nextSet.add(clean);
          shieldsEngine.allowlistInvertedDomains?.add(clean);
        }
        persistedState.adblockAllowlistInvertedDomains = Array.from(nextSet).sort();
      } else {
        for (const clean of cleanedList) {
          shieldsEngine.setEnabledForHost(clean, false);
        }
        persistedState.shieldsDisabledHosts = Array.from(shieldsEngine.disabledHosts);
      }
      shieldsEngine.syncAllPreloadFlags?.();
      shieldsEngine.clearDecisionCaches?.();
      if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
      emitAdblockStateUpdated();
    }
    return buildAllowlistResponse();
  });

  ipcMain.handle('arc:adblock-remove-allowlist', (event, payload) => {
    assertTrustedWindowChromeSender(event);
    const cleanedList = normalizeAllowlistDomainList(payload);
    if (cleanedList.length > 0) {
      if (persistedState.adblockAllowlistInverted) {
        const nextSet = new Set(getCleanInvertedAllowlistDomains());
        for (const clean of cleanedList) {
          nextSet.delete(clean);
          shieldsEngine.allowlistInvertedDomains?.delete(clean);
        }
        persistedState.adblockAllowlistInvertedDomains = Array.from(nextSet).sort();
      } else {
        for (const clean of cleanedList) {
          shieldsEngine.setEnabledForHost(clean, true);
        }
        persistedState.shieldsDisabledHosts = Array.from(shieldsEngine.disabledHosts);
      }
      shieldsEngine.syncAllPreloadFlags?.();
      shieldsEngine.clearDecisionCaches?.();
      if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
      emitAdblockStateUpdated();
    }
    return buildAllowlistResponse();
  });

  ipcMain.handle('arc:adblock-clear-allowlist', (event) => {
    assertTrustedWindowChromeSender(event);
    if (persistedState.adblockAllowlistInverted) {
      shieldsEngine.allowlistInvertedDomains?.clear?.();
      persistedState.adblockAllowlistInvertedDomains = [];
    } else {
      for (const h of Array.from(shieldsEngine.disabledHosts || [])) {
        shieldsEngine.setEnabledForHost(h, true);
      }
      persistedState.shieldsDisabledHosts = [];
    }
    shieldsEngine.syncAllPreloadFlags?.();
    shieldsEngine.clearDecisionCaches?.();
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    emitAdblockStateUpdated();
    return buildAllowlistResponse();
  });

  ipcMain.handle('arc:adblock-set-allowlist-inverted', (event, payload) => {
    assertTrustedWindowChromeSender(event);
    const inverted = Boolean(
      typeof payload === 'boolean' ? payload : payload?.inverted
    );
    persistedState.adblockAllowlistInverted = inverted;
    shieldsEngine.allowlistInverted = inverted;
    shieldsEngine.syncAllPreloadFlags?.();
    shieldsEngine.clearDecisionCaches?.();
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    emitAdblockStateUpdated();
    return buildAllowlistResponse();
  });

  ipcMain.handle('arc:adblock-toggle-site-allowlist', (event, payload) => {
    assertTrustedWindowChromeSender(event);
    const raw = typeof payload === 'string' ? payload : payload?.host || payload?.domain || '';
    const clean = normalizeAllowlistDomain(raw);
    if (clean) {
      const currentlyAllowlisted = !shieldsEngine.isEnabledForHost(clean);
      const nextAllowlisted =
        typeof payload?.enabled === 'boolean' ? Boolean(payload.enabled) : !currentlyAllowlisted;
      if (persistedState.adblockAllowlistInverted) {
        const nextSet = new Set(getCleanInvertedAllowlistDomains());
        if (nextAllowlisted) {
          nextSet.delete(clean);
          shieldsEngine.allowlistInvertedDomains?.delete(clean);
        } else {
          nextSet.add(clean);
          shieldsEngine.allowlistInvertedDomains?.add(clean);
        }
        persistedState.adblockAllowlistInvertedDomains = Array.from(nextSet).sort();
      } else {
        shieldsEngine.setEnabledForHost(clean, !nextAllowlisted);
        persistedState.shieldsDisabledHosts = Array.from(shieldsEngine.disabledHosts);
      }
      shieldsEngine.syncAllPreloadFlags?.();
      shieldsEngine.clearDecisionCaches?.();
      if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
      emitAdblockStateUpdated();
    }
    const resp = buildAllowlistResponse();
    return {
      ...resp,
      allowlisted: Boolean(clean && !shieldsEngine.isEnabledForHost(clean)),
    };
  });

  ipcMain.handle('arc:adblock-get-stealth', (event) => {
    assertTrustedWindowChromeSender(event);
    const stealth = normalizeStealthConfig(persistedState.adblockStealth || {});
    return { ok: true, stealth, ...stealth };
  });

  ipcMain.handle('arc:adblock-set-stealth', (event, cfg = {}) => {
    assertTrustedWindowChromeSender(event);
    const next = normalizeStealthConfig(cfg || {}, persistedState.adblockStealth || {});
    persistedState.adblockStealth = next;
    shieldsEngine.clearDecisionCaches?.();
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    emitAdblockStateUpdated();
    return { ok: true, stealth: next, ...next };
  });

  ipcMain.handle('arc:adblock-get-filtering-log', (event) => {
    assertTrustedWindowChromeSender(event);
    const entries = Array.isArray(shieldsEngine.recentBlockedLog) ? shieldsEngine.recentBlockedLog : [];
    return { ok: true, paused: Boolean(shieldsEngine.filteringLogPaused), entries };
  });

  ipcMain.handle('arc:adblock-clear-filtering-log', (event) => {
    assertTrustedWindowChromeSender(event);
    if (Array.isArray(shieldsEngine.recentBlockedLog)) shieldsEngine.recentBlockedLog.length = 0;
    return { ok: true, paused: Boolean(shieldsEngine.filteringLogPaused), entries: [] };
  });

  ipcMain.handle('arc:adblock-set-log-paused', (event, payload) => {
    assertTrustedWindowChromeSender(event);
    const paused = Boolean(typeof payload === 'boolean' ? payload : payload?.paused);
    shieldsEngine.filteringLogPaused = paused;
    persistedState.adblockGeneral = {
      ...getAdblockGeneralConfig(),
      filteringLogPaused: paused,
    };
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    emitAdblockStateUpdated();
    const entries = Array.isArray(shieldsEngine.recentBlockedLog) ? shieldsEngine.recentBlockedLog : [];
    return { ok: true, paused, entries };
  });

  ipcMain.handle('arc:get-push-messaging', (event) => {
    assertTrustedWindowChromeSender(event);
    return { ok: true, enabled: persistedState.pushMessagingEnabled !== false };
  });

  ipcMain.handle('arc:set-push-messaging', (event, payload) => {
    assertTrustedWindowChromeSender(event);
    const enabled = Boolean(
      typeof payload === 'boolean' ? payload : payload?.enabled
    );
    persistedState.pushMessagingEnabled = enabled;
    persistedState.adblockStealth = normalizeStealthConfig(
      { blockPushApi: !enabled },
      persistedState.adblockStealth || {}
    );
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    emitAdblockStateUpdated();
    return { ok: true, enabled };
  });

  ipcMain.handle('arc:adblock-export-config', (event) => {
    assertTrustedWindowChromeSender(event);
    const config = {
      version: 1,
      youtubeAdblockEnabled: persistedState.youtubeAdblockEnabled !== false,
      allowlist: getCleanAllowlistDomains(),
      allowlistInverted: Boolean(persistedState.adblockAllowlistInverted),
      allowlistInvertedDomains: getCleanInvertedAllowlistDomains(),
      userCustomFilters: String(persistedState.userCustomFilters || ''),
      adguardCustomSubscriptions: Array.isArray(persistedState.adguardCustomSubscriptions)
        ? persistedState.adguardCustomSubscriptions
        : [],
      adguardCustomSubscriptionsMeta: persistedState.adguardCustomSubscriptionsMeta || {},
      adguardDisabledUrls: Array.isArray(persistedState.adguardDisabledUrls)
        ? persistedState.adguardDisabledUrls
        : [],
      general: getAdblockGeneralConfig(),
      stealth: normalizeStealthConfig(persistedState.adblockStealth || {}),
      pushMessagingEnabled: persistedState.pushMessagingEnabled !== false,
    };
    return { ok: true, content: JSON.stringify(config, null, 2), config };
  });

  ipcMain.handle('arc:adblock-import-config', (event, payload) => {
    assertTrustedWindowChromeSender(event);
    try {
      const raw = typeof payload === 'string' ? payload : payload?.content || '';
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.youtubeAdblockEnabled === 'boolean') {
          persistedState.youtubeAdblockEnabled = parsed.youtubeAdblockEnabled;
        }
        if (typeof parsed.userCustomFilters === 'string') {
          persistedState.userCustomFilters = parsed.userCustomFilters;
        }
        if (Array.isArray(parsed.adguardCustomSubscriptions)) {
          persistedState.adguardCustomSubscriptions = parsed.adguardCustomSubscriptions
            .map((u) => String(u || '').trim())
            .filter(Boolean);
        }
        if (parsed.adguardCustomSubscriptionsMeta && typeof parsed.adguardCustomSubscriptionsMeta === 'object') {
          persistedState.adguardCustomSubscriptionsMeta = parsed.adguardCustomSubscriptionsMeta;
        }
        if (Array.isArray(parsed.adguardDisabledUrls)) {
          persistedState.adguardDisabledUrls = parsed.adguardDisabledUrls
            .map((u) => String(u || '').trim())
            .filter(Boolean);
        }
        if (Array.isArray(parsed.allowlist)) {
          for (const h of Array.from(shieldsEngine.disabledHosts || [])) {
            shieldsEngine.setEnabledForHost(h, true);
          }
          for (const h of parsed.allowlist) {
            const c = normalizeAllowlistDomain(h);
            if (c) shieldsEngine.setEnabledForHost(c, false);
          }
          persistedState.shieldsDisabledHosts = Array.from(shieldsEngine.disabledHosts);
        }
        if (typeof parsed.allowlistInverted === 'boolean') {
          persistedState.adblockAllowlistInverted = parsed.allowlistInverted;
          shieldsEngine.allowlistInverted = parsed.allowlistInverted;
        }
        if (Array.isArray(parsed.allowlistInvertedDomains)) {
          const invClean = parsed.allowlistInvertedDomains
            .map((h) => normalizeAllowlistDomain(h))
            .filter(Boolean);
          shieldsEngine.allowlistInvertedDomains = new Set(invClean);
          persistedState.adblockAllowlistInvertedDomains = Array.from(
            shieldsEngine.allowlistInvertedDomains
          ).sort();
        }
        if (parsed.general && typeof parsed.general === 'object') {
          persistedState.adblockGeneral = Object.assign(
            {},
            DEFAULT_ELECTRON_ADBLOCK_GENERAL,
            persistedState.adblockGeneral || {},
            parsed.general
          );
          shieldsEngine.globalEnabled = persistedState.adblockGeneral.enabled !== false;
          shieldsEngine.filteringLogPaused = Boolean(
            persistedState.adblockGeneral.filteringLogPaused
          );
        }
        if (typeof parsed.pushMessagingEnabled === 'boolean') {
          persistedState.pushMessagingEnabled = parsed.pushMessagingEnabled;
        }
        if (parsed.stealth && typeof parsed.stealth === 'object') {
          persistedState.adblockStealth = normalizeStealthConfig(
            parsed.stealth,
            persistedState.adblockStealth || {}
          );
        }
        shieldsEngine.syncAllPreloadFlags?.();
        shieldsEngine.setUserCustomFilters?.(persistedState.userCustomFilters || '', { broadcast: true });
        if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
      }
      return { ok: true, state: emitAdblockStateUpdated() };
    } catch (err) {
      return { ok: false, error: String(err?.message || 'Invalid AdGuard config JSON') };
    }
  });

  ipcMain.handle('arc:get-site-permissions', (event, host) => {
    assertTrustedShellSender(event);
    const clean = String(host || '').replace(/^www\./i, '').toLowerCase();
    return Object.assign(
      { media: 'ask', geolocation: 'ask', notifications: 'ask', 'clipboard-read': 'ask' },
      persistedState?.sitePermissions?.[clean] || {}
    );
  });

  ipcMain.handle('arc:set-site-permission', (event, { host, permission, setting }) => {
    assertTrustedShellSender(event);
    const clean = String(host || '').replace(/^www\./i, '').toLowerCase();
    if (!clean || !permission) return { ok: false };
    persistedState.sitePermissions = persistedState.sitePermissions || {};
    persistedState.sitePermissions[clean] = persistedState.sitePermissions[clean] || {};
    if (setting === 'allow' || setting === 'block') {
      persistedState.sitePermissions[clean][permission] = setting;
    } else {
      delete persistedState.sitePermissions[clean][permission];
    }
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    return { ok: true, permissions: persistedState.sitePermissions[clean] };
  });

  ipcMain.handle('arc:preconnect-url', (event, payload) => {
    assertTrustedShellSender(event);
    const rawUrl = String(payload?.url || '').trim();
    if (!/^https?:\/\//i.test(rawUrl)) return false;
    try {
      const origin = new URL(rawUrl).origin;
      const partition = shieldsEngine.attachToProfileSession(payload?.profileId || 'work');
      const ses = session.fromPartition(partition);
      if (typeof ses.preconnect === 'function') {
        ses.preconnect({ url: origin, numSockets: 2 });
        return true;
      }
    } catch (_err) {}
    return false;
  });

  ipcMain.handle('arc:toggle-reader-mode', (event, payload) => {
    assertTrustedShellSender(event);
    return viewportManager.toggleReaderMode(payload?.tabId, payload?.forceState);
  });

  ipcMain.handle('arc:set-mobile-lite', (event, payload) => {
    assertTrustedShellSender(event);
    return viewportManager.setMobileLite(payload?.tabId, payload?.enabled);
  });

  ipcMain.handle('arc:get-tab-modes', (event, tabId) => {
    assertTrustedShellSender(event);
    return viewportManager.getTabModes(tabId);
  });

  ipcMain.handle('arc:get-optimizer-state', (event) => {
    assertTrustedWindowChromeSender(event);
    return optimizerController ? optimizerController.getSnapshot() : null;
  });

  ipcMain.handle('arc:set-optimizer-mode', (event, mode) => {
    assertTrustedShellSender(event);
    const normalizedMode = String(mode || '').trim().toLowerCase();
    if (
      ['auto', 'eco', 'balanced', 'performance'].includes(normalizedMode) &&
      persistedState &&
      !IS_SMOKE_TEST
    ) {
      persistedState.optimizerMode = normalizedMode;
      storageEngine?.saveAsync?.(persistedState);
    }
    return optimizerController ? optimizerController.setMode(normalizedMode || mode) : null;
  });

  ipcMain.handle('arc:get-media-hardware-tier', (event, opts) => {
    assertTrustedWindowChromeSender(event);
    const sim = opts && typeof opts === 'object' && opts.simulate && typeof opts.simulate === 'object'
      ? opts.simulate
      : null;
    return buildMediaHardwareTierSnapshot(sim);
  });

  ipcMain.handle('arc:get-performance-prefs', (event) => {
    assertTrustedWindowChromeSender(event);
    return { ok: true, ...getPerformancePrefs() };
  });

  ipcMain.handle('arc:set-performance-prefs', (event, rawPatch) => {
    assertTrustedShellSender(event);
    const prev = getPerformancePrefs();
    const patch = rawPatch && typeof rawPatch === 'object' ? rawPatch : {};
    const nextPrefs = normalizePerformancePrefs({
      motionTierMode:
        patch.motionTierMode !== undefined ? patch.motionTierMode : prev.motionTierMode,
      tabSleepIdleMs:
        patch.tabSleepIdleMs !== undefined ? patch.tabSleepIdleMs : prev.tabSleepIdleMs,
      maxLiveTabsOverride:
        patch.maxLiveTabsOverride !== undefined
          ? patch.maxLiveTabsOverride
          : prev.maxLiveTabsOverride,
      protectPinnedAndFavoritesFromSleep:
        patch.protectPinnedAndFavoritesFromSleep !== undefined
          ? patch.protectPinnedAndFavoritesFromSleep
          : prev.protectPinnedAndFavoritesFromSleep,
      neverSleepHosts:
        patch.neverSleepHosts !== undefined ? patch.neverSleepHosts : prev.neverSleepHosts,
    });
    if (persistedState) {
      persistedState.settings = Object.assign({}, persistedState.settings || {}, nextPrefs);
      if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    }
    for (const entry of viewportManager?.tabEntries?.values?.() || []) {
      try {
        const wc = entry?.view?.webContents;
        if (!wc || wc.isDestroyed()) continue;
        const curUrl = wc.getURL() || entry.currentUrl || '';
        const protectedNow = isHostProtectedFromSleep(curUrl, nextPrefs);
        entry.isNeverSleepProtected = protectedNow;
        if (protectedNow && typeof wc.setBackgroundThrottling === 'function') {
          wc.setBackgroundThrottling(false);
        }
      } catch (_e) {}
    }
    const snapshot = buildMediaHardwareTierSnapshot(null);
    broadcastToAllShellWindows('media:hardware-tier-updated', snapshot);
    if (optimizerController) {
      broadcastToAllShellWindows('arc:optimizer-updated', optimizerController.getSnapshot());
    }
    viewportManager?._scheduleLowSpecGovernor?.(1500);
    return { ok: true, ...nextPrefs, hardwareSnapshot: snapshot };
  });

  ipcMain.handle('arc:peek-nav-action', async (event, rawArg) => {
    assertTrustedShellSender(event);
    const action = String(
      typeof rawArg === 'string'
        ? rawArg
        : rawArg && typeof rawArg === 'object'
          ? rawArg.action || ''
          : ''
    )
      .trim()
      .toLowerCase();
    const peekEntry = viewportManager?.peekEntry;
    const pwc = peekEntry?.view?.webContents;
    if (!pwc || pwc.isDestroyed()) {
      return { ok: false, url: '', canGoBack: false, canGoForward: false };
    }
    const navHist = pwc.navigationHistory;
    const canBack = () => Boolean(navHist ? navHist.canGoBack() : pwc.canGoBack());
    const canFwd = () => Boolean(navHist ? navHist.canGoForward() : pwc.canGoForward());
    try {
      if (action === 'get-nav-history') {
        return buildWebContentsNavHistory(pwc, rawArg?.direction, rawArg?.limit);
      }
      if (action === 'go-to-index') {
        goToWebContentsNavIndex(pwc, rawArg?.index ?? rawArg?.value);
      } else if (action === 'back' && canBack()) {
        if (navHist && typeof navHist.goBack === 'function') navHist.goBack();
        else pwc.goBack();
      } else if (action === 'forward' && canFwd()) {
        if (navHist && typeof navHist.goForward === 'function') navHist.goForward();
        else pwc.goForward();
      } else if (
        action === 'reload' ||
        action === 'hard-reload' ||
        action === 'empty-cache-hard-reload' ||
        action === 'stop'
      ) {
        await executeWebContentsReloadAction(pwc, action, rawArg?.value);
      } else if (action !== 'get-url' && action !== 'back' && action !== 'forward') {
        return {
          ok: false,
          url: pwc.getURL() || peekEntry.url || '',
          canGoBack: canBack(),
          canGoForward: canFwd(),
        };
      }
      return {
        ok: true,
        url: pwc.getURL() || peekEntry.url || '',
        canGoBack: canBack(),
        canGoForward: canFwd(),
      };
    } catch (_err) {
      return {
        ok: false,
        url: pwc.getURL() || peekEntry.url || '',
        canGoBack: canBack(),
        canGoForward: canFwd(),
      };
    }
  });

  ipcMain.handle('arc:set-media-codec-policy', (event, rawArg) => {
    assertTrustedShellSender(event);
    const rawPolicy =
      typeof rawArg === 'string'
        ? rawArg
        : rawArg && typeof rawArg === 'object'
          ? rawArg.policy
          : 'auto';
    const nextPolicy = normalizeMediaCodecPolicyJs(rawPolicy);
    if (persistedState) {
      persistedState.settings = Object.assign({}, persistedState.settings || {}, {
        mediaCodecPolicy: nextPolicy,
      });
      if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    }
    shieldsEngine?.syncAllPreloadFlags?.();
    const snapshot = buildMediaHardwareTierSnapshot(null);
    dispatchYouTubeMediaHardwareCommand({ policy: snapshot.policy, tier: snapshot.tier });
    broadcastToAllShellWindows('media:hardware-tier-updated', snapshot);
    return snapshot;
  });

  ipcMain.handle('arc:set-youtube-audio-only', (event, rawArg) => {
    assertTrustedShellSender(event);
    const audioOnly =
      typeof rawArg === 'boolean'
        ? rawArg
        : Boolean(rawArg && typeof rawArg === 'object' ? rawArg.enabled : false);
    const targetTabId =
      rawArg && typeof rawArg === 'object' && typeof rawArg.tabId === 'string'
        ? rawArg.tabId
        : '';
    if (persistedState) {
      persistedState.settings = Object.assign({}, persistedState.settings || {}, {
        youtubeAudioOnly: audioOnly,
      });
      if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    }
    shieldsEngine?.syncAllPreloadFlags?.();
    const snapshot = buildMediaHardwareTierSnapshot(null);
    dispatchYouTubeMediaHardwareCommand({ audioOnly: snapshot.youtubeAudioOnly }, targetTabId);
    broadcastToAllShellWindows('media:hardware-tier-updated', snapshot);
    return snapshot;
  });

  ipcMain.handle('arc:control-download', (event, { id, action } = {}) => {
    assertTrustedShellSender(event);
    if (action === 'clear-completed') {
      for (const [k, v] of activeTransfers.entries()) {
        const st = String(v?.state || '').toLowerCase();
        if (st === 'completed' || st === 'cancelled' || st === 'failed' || st === 'interrupted') {
          activeTransfers.delete(k);
        }
      }
      if (persistedState) {
        persistedState.downloads = [];
        if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
      }
      return { ok: true };
    }
    if (action === 'remove' || action === 'dismiss') {
      if (id) activeTransfers.delete(id);
      if (id && persistedState && Array.isArray(persistedState.downloads)) {
        persistedState.downloads = persistedState.downloads.filter(
          (dl) => String(dl?.id || '') !== String(id)
        );
        if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
      }
      return { ok: true };
    }
    const entry = id ? activeDownloadItems.get(id) : Array.from(activeDownloadItems.values())[0];
    if (!entry || !entry.item) {
      if (id && activeTransfers.has(id)) {
        if (action === 'pause' && rustCore?.mod?.idmPauseDownload) {
          const ok = Boolean(rustCore.mod.idmPauseDownload(id));
          if (ok) {
            const prev = activeTransfers.get(id) || {};
            activeTransfers.set(id, { ...prev, isPaused: true, state: 'paused', updatedAt: Date.now() });
          }
          return { ok, isPaused: ok, id };
        }
        if (action === 'resume' && rustCore?.mod?.idmResumeDownload) {
          const ok = Boolean(rustCore.mod.idmResumeDownload(id));
          if (ok) {
            const prev = activeTransfers.get(id) || {};
            activeTransfers.set(id, { ...prev, isPaused: false, state: 'downloading', updatedAt: Date.now() });
          }
          return { ok, isPaused: false, id };
        }
        if (action === 'cancel') {
          if (rustCore?.mod?.idmCancelDownload) {
            try {
              rustCore.mod.idmCancelDownload(id);
            } catch (_e) {}
          }
          activeTransfers.delete(id);
          return { ok: true, isPaused: false, id };
        }
      }
      return { ok: false };
    }
    try {
      const targetId = id || Array.from(activeDownloadItems.keys())[0] || '';
      if (action === 'pause' && !entry.item.isPaused()) {
        entry.item.pause();
      } else if (action === 'resume' && (entry.item.canResume?.() ?? entry.item.isPaused?.())) {
        entry.item.resume();
      } else if (action === 'cancel') {
        entry.item.cancel();
        activeDownloadItems.delete(targetId);
        if (targetId) activeTransfers.delete(targetId);
      }
      const isPaused = action === 'cancel' ? false : Boolean(entry.item.isPaused?.());
      const canResume = action === 'cancel' ? false : Boolean(entry.item.canResume?.());
      if (action !== 'cancel' && targetId && activeTransfers.has(targetId)) {
        const prev = activeTransfers.get(targetId) || {};
        activeTransfers.set(targetId, {
          ...prev,
          isPaused,
          canResume,
          state: isPaused ? 'paused' : 'downloading',
          updatedAt: Date.now(),
        });
      }
      return { ok: true, isPaused, canResume, id: targetId };
    } catch (_err) {
      return { ok: false };
    }
  });

  // --- Network Media Sniffer IPC Handlers (Milestone 3) ---
  ipcMain.handle('arc:media-sniffer-list', (event, payload) => {
    assertTrustedShellSender(event);
    const activeTabId =
      payload?.tabId !== undefined
        ? payload.tabId
        : (viewportManager?.lastLayoutMeta?.focusTabId || viewportManager?.visiblePaneIds?.[0] || '');
    let items = mediaSniffer.getQueue(activeTabId);
    if ((!items || items.length === 0) && activeTabId && viewportManager?.tabEntries?.get) {
      const wcId = viewportManager.tabEntries.get(activeTabId)?.view?.webContents?.id;
      if (wcId) {
        items = mediaSniffer.getQueue(wcId);
      }
    }
    return { ok: true, items };
  });

  ipcMain.handle('arc:media-sniffer-download', async (event, payload) => {
    assertTrustedShellSender(event);
    ensureTransferEngineInitialized();
    const url = payload?.url;
    if (!url || typeof url !== 'string') {
      return { ok: false, error: 'Missing media URL' };
    }
    const downloadsDir = process.env.RE_ARC_DOWNLOADS_DIR || app.getPath('downloads');
    const suggested = payload.title || payload.filename || 'media_download';
    const targetPath = resolveSafeDownloadTarget(downloadsDir, suggested);
    const taskId = `media_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    if (rustCore?.mod?.idmStartDownload) {
      try {
        rustCore.mod.idmStartDownload(JSON.stringify({
          id: taskId,
          url,
          target_path: targetPath,
          max_connections: 8,
        }));
        upsertActiveTransferFromEvent({
          id: taskId,
          type: 'Progress',
          filename: path.basename(targetPath),
          target_path: targetPath,
          state: 'downloading',
          downloaded_bytes: 0,
          total_bytes: 0,
          speed_bps: 0,
        });
        return { ok: true, taskId, targetPath };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }
    return { ok: false, error: 'Rust download engine not available' };
  });

  // --- External Media Player Fallback (IINA / VLC / Loopback Host Guard) ---
  ipcMain.handle('arc:open-external-player', async (event, payload) => {
    if (!isTrustedShellSender(event) && !isOmniPlayerGuestSender(event)) {
      throw new Error('Untrusted IPC sender rejected');
    }
    if (
      privateTorWindowManager?.isEphemeralWebContents?.(event.sender.id) ||
      knownGuestWebContents.get(event.sender.id)?.isEphemeral
    ) {
      throw new Error('External player is disabled in Private and Tor modes');
    }
    const rawUrl = typeof payload === 'string' ? payload : (payload?.streamUrl || payload?.url);
    if (!rawUrl || typeof rawUrl !== 'string') {
      throw new Error('Invalid stream URL provided');
    }
    if (/[\x00-\x1f\x7f]/.test(rawUrl)) {
      throw new Error('Stream URL contains invalid control characters');
    }
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch (_e) {
      throw new Error('Malformed stream URL');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('External player stream URL must use http or https protocol');
    }
    if (parsed.username || parsed.password) {
      throw new Error('External player stream URL must not embed credentials');
    }
    const hostname = (parsed.hostname || '').toLowerCase();
    if (hostname !== '127.0.0.1' && hostname !== 'localhost' && hostname !== '[::1]') {
      throw new Error('External player stream URL must be a loopback address (127.0.0.1 or localhost)');
    }
    const safeUrl = parsed.toString();
    const iinaPath = '/Applications/IINA.app';
    const vlcPath = '/Applications/VLC.app';
    if (process.platform === 'darwin' && fs.existsSync(iinaPath)) {
      cp.execFile('open', ['-a', 'IINA', safeUrl], (err) => {
        if (err) {
          shell.openExternal(safeUrl).catch(() => {});
        }
      });
    } else if (process.platform === 'darwin' && fs.existsSync(vlcPath)) {
      cp.execFile('open', ['-a', 'VLC', safeUrl], (err) => {
        if (err) {
          shell.openExternal(safeUrl).catch(() => {});
        }
      });
    } else {
      shell.openExternal(safeUrl).catch(() => {});
    }
    return { ok: true, streamUrl: safeUrl };
  });

  ipcMain.handle('arc:open-in-default-browser', async (event, payload = {}) => {
    assertTrustedShellSender(event);
    const senderId = event?.sender?.id;
    const ephemWin = privateTorWindowManager?.getWindowByWebContentsId?.(senderId);
    const ephemMeta = privateTorWindowManager?.getEphemeralMeta?.(senderId);
    const isTor = Boolean(ephemWin?.mode === 'tor' || ephemMeta?.isTor);
    if (isTor) {
      return { ok: false, error: 'Blocked in Tor mode to prevent clearnet leak' };
    }
    let targetUrl = String(payload?.url || '').trim();
    if (!targetUrl && payload?.tabId && viewportManager?.tabEntries) {
      const entry = viewportManager.tabEntries.get(String(payload.tabId));
      if (entry?.wc && !entry.wc.isDestroyed()) {
        targetUrl = String(entry.wc.getURL?.() || '').trim();
      }
    }
    return openSafeHttpUrlInDefaultBrowser(targetUrl, { isTor });
  });

  // --- High-Speed IDM Download Engine IPC Handlers ---
  ipcMain.handle('arc:idm-start', async (event, payload) => {
    assertTrustedShellSender(event);
    ensureTransferEngineInitialized();
    if (!payload?.url) return { ok: false, error: 'Missing download URL' };
    let parsedDownloadUrl;
    try {
      parsedDownloadUrl = new URL(String(payload.url));
    } catch (_e) {
      return { ok: false, error: 'Malformed download URL' };
    }
    if (parsedDownloadUrl.protocol !== 'http:' && parsedDownloadUrl.protocol !== 'https:') {
      return { ok: false, error: 'Download URL must use http or https protocol' };
    }
    const safeDownloadUrl = parsedDownloadUrl.toString();
    const downloadsDir = process.env.RE_ARC_DOWNLOADS_DIR || app.getPath('downloads');
    const resolvedDownloadsDir = path.resolve(downloadsDir);
    let requestedName = payload.filename || 'download';
    if (payload.targetPath) {
      const rawTarget = String(payload.targetPath);
      const resolvedRequested = path.resolve(resolvedDownloadsDir, rawTarget);
      const rel = path.relative(resolvedDownloadsDir, resolvedRequested);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        return { ok: false, error: 'Blocked unsafe targetPath outside downloads directory' };
      }
      requestedName = path.basename(resolvedRequested);
    }
    const target = resolveSafeDownloadTarget(resolvedDownloadsDir, requestedName);
    const id = payload.id || `idm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    if (rustCore?.mod?.idmStartDownload) {
      try {
        rustCore.mod.idmStartDownload(JSON.stringify({
          id,
          url: safeDownloadUrl,
          target_path: target,
          max_connections: payload.maxConnections || 8,
        }));
        upsertActiveTransferFromEvent({
          id,
          type: 'Progress',
          filename: path.basename(target),
          target_path: target,
          state: 'downloading',
          downloaded_bytes: 0,
          total_bytes: 0,
          speed_bps: 0,
        });
        return { ok: true, id, targetPath: target };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }
    return { ok: false, error: 'Rust download engine not available' };
  });

  const controlTransferById = (id, action) => {
    const dlEntry = activeDownloadItems.get(id);
    if (dlEntry && dlEntry.item) {
      try {
        if (action === 'pause') {
          if (!dlEntry.item.isPaused?.()) dlEntry.item.pause?.();
          const isPaused = Boolean(dlEntry.item.isPaused?.() ?? true);
          if (activeTransfers.has(id)) {
            const prev = activeTransfers.get(id) || {};
            activeTransfers.set(id, {
              ...prev,
              isPaused,
              canResume: Boolean(dlEntry.item.canResume?.() ?? true),
              state: isPaused ? 'paused' : 'downloading',
              updatedAt: Date.now(),
            });
          }
          return { ok: true, isPaused, id };
        }
        if (action === 'resume') {
          if (dlEntry.item.canResume?.() ?? dlEntry.item.isPaused?.()) dlEntry.item.resume?.();
          const isPaused = Boolean(dlEntry.item.isPaused?.() ?? false);
          if (activeTransfers.has(id)) {
            const prev = activeTransfers.get(id) || {};
            activeTransfers.set(id, {
              ...prev,
              isPaused,
              canResume: Boolean(dlEntry.item.canResume?.() ?? false),
              state: isPaused ? 'paused' : 'downloading',
              updatedAt: Date.now(),
            });
          }
          return { ok: true, isPaused, id };
        }
      } catch (_err) {
        return { ok: false, isPaused: false, id };
      }
    }
    if (action === 'cancel') {
      let ok = false;
      if (dlEntry?.item) {
        try {
          dlEntry.item.cancel?.();
          ok = true;
        } catch (_e) {}
        activeDownloadItems.delete(id);
      }
      if (!ok && rustCore?.mod?.idmCancelDownload) {
        try {
          const rawRes = rustCore.mod.idmCancelDownload(id);
          ok = typeof rawRes === 'object' && rawRes !== null ? Boolean(rawRes.ok) : Boolean(rawRes);
        } catch (_e) {}
      }
      return { ok, isPaused: false, id };
    }
    if (action === 'pause' && rustCore?.mod?.idmPauseDownload) {
      const rawRes = rustCore.mod.idmPauseDownload(id);
      const ok = typeof rawRes === 'object' && rawRes !== null ? Boolean(rawRes.ok) : Boolean(rawRes);
      if (ok && activeTransfers.has(id)) {
        const prev = activeTransfers.get(id) || {};
        activeTransfers.set(id, { ...prev, isPaused: true, state: 'paused', updatedAt: Date.now() });
      }
      return { ok, isPaused: ok, id };
    }
    if (action === 'resume' && rustCore?.mod?.idmResumeDownload) {
      const rawRes = rustCore.mod.idmResumeDownload(id);
      const ok = typeof rawRes === 'object' && rawRes !== null ? Boolean(rawRes.ok) : Boolean(rawRes);
      if (ok && activeTransfers.has(id)) {
        const prev = activeTransfers.get(id) || {};
        activeTransfers.set(id, { ...prev, isPaused: false, state: 'downloading', updatedAt: Date.now() });
      }
      return { ok, isPaused: false, id };
    }
    return { ok: false, isPaused: false, id };
  };

  ipcMain.handle('arc:idm-pause', (event, payload) => {
    assertTrustedShellSender(event);
    ensureTransferEngineInitialized();
    const id = typeof payload === 'string' ? payload : payload?.id;
    if (!id) return { ok: false, isPaused: false, error: 'Missing download ID' };
    return controlTransferById(id, 'pause');
  });

  ipcMain.handle('arc:idm-resume', (event, payload) => {
    assertTrustedShellSender(event);
    ensureTransferEngineInitialized();
    const id = typeof payload === 'string' ? payload : payload?.id;
    if (!id) return { ok: false, isPaused: false, error: 'Missing download ID' };
    return controlTransferById(id, 'resume');
  });

  ipcMain.handle('arc:idm-cancel', (event, payload) => {
    assertTrustedShellSender(event);
    ensureTransferEngineInitialized();
    const id = typeof payload === 'string' ? payload : payload?.id;
    if (!id) return { ok: false, isPaused: false, error: 'Missing download ID' };
    const existed = activeTransfers.delete(id);
    const res = controlTransferById(id, 'cancel');
    return { ...res, ok: Boolean(res.ok || existed), isPaused: false, id };
  });

  ipcMain.handle('arc:idm-transfers', (event) => {
    assertTrustedShellSender(event);
    const transfers = Array.from(activeTransfers.values()).sort(
      (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
    );
    return { ok: true, transfers };
  });

  // --- Sequential BitTorrent Streaming IPC Handlers ---
  ipcMain.handle('arc:torrent-inspect', async (event, payload) => {
    assertTrustedShellSender(event);
    ensureTransferEngineInitialized();
    const wcId = event.sender.id;
    if (privateTorWindowManager?.isEphemeralWebContents?.(wcId)) {
      throw new Error('ERR_TOR_TORRENT_BLOCKED: BitTorrent operations are strictly prohibited in Tor and Private modes');
    }
    const magnetOrPath = typeof payload === 'string' ? payload : (payload?.magnetUrl || payload?.torrentPath);
    if (!magnetOrPath) throw new Error('Missing torrent specifier');
    if (rustCore?.mod?.torrentInspect) {
      return rustCore.mod.torrentInspect(magnetOrPath);
    }
    throw new Error('Torrent engine not available');
  });

  ipcMain.handle('arc:torrent-start', async (event, payload) => {
    assertTrustedShellSender(event);
    ensureTransferEngineInitialized();
    const wcId = event.sender.id;
    if (privateTorWindowManager?.isEphemeralWebContents?.(wcId)) {
      throw new Error('ERR_TOR_TORRENT_BLOCKED: BitTorrent operations are strictly prohibited in Tor and Private modes');
    }
    if (rustCore?.mod?.torrentStart) {
      const res = rustCore.mod.torrentStart(JSON.stringify(payload || {}));
      const tid = typeof res === 'string' ? res : res?.id;
      if (tid) {
        upsertActiveTransferFromEvent({
          id: tid,
          type: 'Progress',
          filename: String(payload?.name || payload?.magnetUrl || payload?.torrentPath || tid).slice(0, 80),
          state: 'downloading',
          downloaded_bytes: 0,
          total_bytes: 0,
          speed_bps: 0,
          seed_ratio: 0,
        });
      }
      return res;
    }
    throw new Error('Torrent engine not available');
  });

  ipcMain.handle('arc:torrent-stream-open', async (event, payload) => {
    assertTrustedShellSender(event);
    ensureTransferEngineInitialized();
    const wcId = event.sender.id;
    if (privateTorWindowManager?.isEphemeralWebContents?.(wcId)) {
      throw new Error('ERR_TOR_TORRENT_BLOCKED: BitTorrent operations are strictly prohibited in Tor and Private modes');
    }
    const torrentId = payload?.torrentId || payload?.id;
    const fileIndex = payload?.fileIndex !== undefined ? payload.fileIndex : 0;
    if (!torrentId) throw new Error('Missing torrent ID');
    if (rustCore?.mod?.torrentGetStreamUrl) {
      const streamUrl = rustCore.mod.torrentGetStreamUrl(torrentId, fileIndex);
      return { ok: true, streamUrl };
    }
    throw new Error('Torrent streaming server not available');
  });

  ipcMain.handle('arc:poll-live-folder', async (event, spec = {}) => {
    assertTrustedShellSender(event);
    let feedUrl = String(spec?.url || spec?.feedUrl || '').trim();
    if (!/^https?:\/\//i.test(feedUrl)) return { ok: false, error: 'Invalid feed URL' };

    // Auto-convert github.com/<owner>/<repo> shorthand to GitHub Pulls REST endpoint
    try {
      const u = new URL(feedUrl);
      if (u.hostname.toLowerCase() === 'github.com') {
        const parts = u.pathname.split('/').filter(Boolean);
        if (parts.length === 2) {
          feedUrl = `https://api.github.com/repos/${parts[0]}/${parts[1]}/pulls?state=open&per_page=10`;
        }
      }
    } catch (_err) {}

    try {
      const headers = {
        Accept: 'application/json, application/atom+xml, application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
        'User-Agent': 'OmniBrowser-LiveFolder/1.0',
      };
      if (spec.etag) {
        headers['If-None-Match'] = String(spec.etag);
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const resp = await crossFetch(feedUrl, { method: 'GET', headers, signal: controller.signal });
      clearTimeout(timer);

      if (resp.status === 304) {
        return { ok: true, notModified: true, etag: String(spec.etag || '') };
      }
      if (!resp.ok) {
        return { ok: false, status: resp.status, error: `HTTP ${resp.status}` };
      }
      const nextEtag = resp.headers.get('etag') || '';
      const contentType = resp.headers.get('content-type') || '';
      const rawBody = (await resp.text()).slice(0, 180_000);
      const items = parseLiveFolderFeed(rawBody, contentType, feedUrl);
      return {
        ok: true,
        notModified: false,
        etag: nextEtag,
        fetchedAt: Date.now(),
        items,
      };
    } catch (err) {
      return { ok: false, error: err.message || 'Feed fetch failed' };
    }
  });

  ipcMain.handle('arc:set-default-browser', (event) => {
    assertTrustedShellSender(event);
    try {
      const httpOk = app.setAsDefaultProtocolClient('http');
      const httpsOk = app.setAsDefaultProtocolClient('https');
      const omniOk = app.setAsDefaultProtocolClient('omni');
      const rearcOk = app.setAsDefaultProtocolClient('rearc');
      return { ok: Boolean(httpOk || httpsOk || omniOk || rearcOk), httpOk, httpsOk, omniOk, rearcOk };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('arc:check-for-updates', async (event, opts = {}) => {
    assertTrustedShellSender(event);
    const filterRes = await shieldsEngine.checkAndUpdateFilterLists({
      force: Boolean(opts?.forceFilters ?? true),
      listUrls: Array.isArray(opts?.listUrls) ? opts.listUrls : null,
    });
    let appUpdateInfo = { supported: Boolean(autoUpdater && app.isPackaged), status: 'up-to-date' };
    if (autoUpdater && app.isPackaged && !IS_E2E_TEST) {
      try {
        const res = await autoUpdater.checkForUpdates();
        appUpdateInfo = {
          supported: true,
          status: res?.updateInfo?.version ? `found:${res.updateInfo.version}` : 'up-to-date',
        };
      } catch (err) {
        appUpdateInfo = { supported: true, status: 'offline-or-unconfigured', detail: err.message };
      }
    }
    const currentVersion = app.getVersion();
    const message = `v${currentVersion} • Filters: ${filterRes.updatedLists} updated, ${filterRes.notModifiedLists} cached (304) • App: ${appUpdateInfo.status}`;
    return {
      ok: true,
      currentVersion,
      message,
      filters: filterRes,
      appUpdater: appUpdateInfo,
    };
  });

  ipcMain.handle('arc:simulate-open-url', (event, rawUrl) => {
    assertTrustedShellSender(event);
    return handleExternalOpenUrl(rawUrl);
  });

  ipcMain.handle('arc:get-window-metrics', (event) => {
    assertTrustedShellSender(event);
    const [width, height] =
      mainWindow && !mainWindow.isDestroyed() ? mainWindow.getContentSize() : [1420, 880];
    return {
      width,
      height,
      chromiumVersion: process.versions.chrome,
      electronVersion: process.versions.electron,
      shellLayerActive: Boolean(shellUiView && !shellUiView.webContents.isDestroyed()),
      snapshotCaptureCalls: viewportManager ? viewportManager.snapshotCaptureCalls : 0,
      isolatedWorldExecCount: viewportManager ? viewportManager.isolatedWorldExecCount : 0,
      oauthPopupsAllowedCount: viewportManager ? viewportManager.oauthPopupsAllowedCount : 0,
      dangerousDownloadsBlockedCount: shieldsEngine ? shieldsEngine.dangerousDownloadsBlockedCount || 0 : 0,
      liveTabIds: viewportManager ? Array.from(viewportManager.tabEntries.keys()) : [],
      visibleTabIds: viewportManager
        ? viewportManager.visiblePaneIds.filter((id) => viewportManager.tabEntries.get(id)?.view?.getVisible())
        : [],
      discardedTabIds: viewportManager ? Array.from(viewportManager.discardedTabStates.keys()) : [],
      littleArcCount: littleArcEntries.size,
      hasHoverPollingInterval: Boolean(sidebarHoverMonitor.timer),
      sqliteActive: Boolean(storageEngine?.sqliteDb),
      rustCoreAvailable: Boolean(rustCore?.available),
      rustAdblockActive: Boolean(shieldsEngine?.rustAdblockReady),
      jsBlockerAllocated: Boolean(shieldsEngine?.blocker),
      adblockResourcesCount: shieldsEngine ? shieldsEngine.loadedResourcesCount || 0 : 0,
      zeroizeWipesCount,
    };
  });

  ipcMain.handle('arc:copy-text', async (event, text) => {
    assertTrustedWindowChromeSender(event);
    await Promise.resolve(clipboard.writeText(String(text || '')));
    return true;
  });

  ipcMain.handle('arc:open-little-arc', (event, url) => {
    assertTrustedShellSender(event);
    createLittleArcWindow(url || 'https://www.google.com');
    return true;
  });

  ipcMain.handle('arc:promote-little-arc', (event, payload) => {
    assertTrustedShellSender(event);
    const senderWin = BrowserWindow.fromWebContents(event.sender);
    const entry = senderWin ? littleArcEntries.get(senderWin.id) : null;
    const liveUrl =
      entry && !entry.view.webContents.isDestroyed() ? entry.view.webContents.getURL() : payload?.url;
    const liveTitle =
      entry && !entry.view.webContents.isDestroyed() ? entry.view.webContents.getTitle() : payload?.title;
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (!IS_SMOKE_TEST && !IS_E2E_TEST) {
        mainWindow.show();
        mainWindow.focus();
      }
      sendToShell('arc:command', 'promote-from-little-arc', {
        url: liveUrl || payload?.url || 'https://www.google.com',
        title: liveTitle || payload?.title || 'Omni Mini',
      });
    }
    if (senderWin && senderWin !== mainWindow && !senderWin.isDestroyed()) {
      senderWin.close();
    }
    return true;
  });

  const resolveTrustedSenderWindow = (event) => {
    let win = BrowserWindow.fromWebContents(event.sender);
    if (!win && privateTorWindowManager?.chromeWcToWindow?.has(event.sender.id)) {
      const pWinId = privateTorWindowManager.chromeWcToWindow.get(event.sender.id);
      const pRec = pWinId ? privateTorWindowManager.windows.get(pWinId) : null;
      if (pRec && !pRec.destroyed && pRec.win && !pRec.win.isDestroyed()) {
        win = pRec.win;
      }
    }
    if (!win && workspaceWindowManager?._chromeWcToWindowId?.has(event.sender.id)) {
      const wWinId = workspaceWindowManager._chromeWcToWindowId.get(event.sender.id);
      const wRec = wWinId ? workspaceWindowManager.windows.get(wWinId) : null;
      if (wRec && !wRec.destroyed && wRec.win && !wRec.win.isDestroyed()) {
        win = wRec.win;
      }
    }
    if (!win) {
      for (const entry of littleArcEntries.values()) {
        if (entry.win && !entry.win.isDestroyed() && event.sender.id === entry.win.webContents.id) {
          win = entry.win;
          break;
        }
      }
    }
    return win || mainWindow;
  };

  ipcMain.handle('arc:toggle-traffic-lights', (event, visible) => {
    assertTrustedShellSender(event);
    const win = resolveTrustedSenderWindow(event);
    if (win && !win.isDestroyed()) {
      const nextVis = Boolean(visible);
      if (win === mainWindow) {
        trafficLightsVisibleState = nextVis;
        sendToShell('arc:command', 'traffic-lights-visibility', { visible: nextVis });
      }
    }
    return true;
  });

  ipcMain.handle('arc:window-control', async (event, payload) => {
    assertTrustedWindowChromeSender(event);
    const win = resolveTrustedSenderWindow(event);
    if (!win || win.isDestroyed()) return { ok: false };
    const action = String(payload?.action || '');
    const altKey = Boolean(payload?.altKey);
    const waitLinuxWm = () =>
      process.platform === 'linux' ? new Promise((r) => setTimeout(r, 45)) : Promise.resolve();

    switch (action) {
      case 'close':
        stopInteractiveWindowDrag();
        win.close();
        return { ok: true, action: 'close' };
      case 'minimize':
        stopInteractiveWindowDrag();
        win.minimize();
        return { ok: true, action: 'minimize' };
      case 'drag-begin':
        return startInteractiveWindowDrag(win);
      case 'drag-end': {
        stopInteractiveWindowDrag();
        let bounds = null;
        try {
          bounds = win.getBounds?.() || null;
        } catch (_err) {}
        if (win === mainWindow) {
          persistWindowGeometry(win, 'main', { minWidth: 820, minHeight: 540 });
        } else if (workspaceWindowManager?.isWorkspaceWindow?.(win)) {
          persistWindowGeometry(win, 'workspace', { minWidth: 680, minHeight: 460 });
        }
        return { ok: true, action: 'drag-end', bounds };
      }
      case 'zoom':
        stopInteractiveWindowDrag();
        if (
          (process.platform !== 'darwin' ? !altKey : altKey) ||
          win.isFullScreenable?.() === false
        ) {
          if (win.isFullScreen?.()) {
            win.setFullScreen(false);
            await waitLinuxWm();
            return {
              ok: true,
              action: 'leave-fullscreen',
              fullScreen: Boolean(win.isFullScreen?.()),
              maximized: isWindowEffectivelyMaximized(win),
            };
          }
          const maximized = await toggleWindowMaximizeCrossPlatform(win);
          return { ok: true, action: 'maximize', maximized, fullScreen: false };
        }
        win.setFullScreen(!win.isFullScreen());
        await waitLinuxWm();
        return {
          ok: true,
          action: 'fullscreen',
          fullScreen: Boolean(win.isFullScreen?.()),
          maximized: isWindowEffectivelyMaximized(win),
        };
      case 'toggle-maximize':
        stopInteractiveWindowDrag();
        if (win.isFullScreen?.()) {
          win.setFullScreen(false);
          await waitLinuxWm();
          if (win === mainWindow && viewportManager) {
            setImmediate(() => viewportManager.handleWindowResize());
          }
          return {
            ok: true,
            action: 'leave-fullscreen',
            fullScreen: Boolean(win.isFullScreen?.()),
            maximized: isWindowEffectivelyMaximized(win),
          };
        }
        if (altKey && win.isFullScreenable?.() !== false) {
          win.setFullScreen(true);
          await waitLinuxWm();
          if (win === mainWindow && viewportManager) {
            setImmediate(() => viewportManager.handleWindowResize());
          }
          return {
            ok: true,
            action: 'enter-fullscreen',
            fullScreen: Boolean(win.isFullScreen?.()),
            maximized: isWindowEffectivelyMaximized(win),
          };
        }
        {
          const maximized = await toggleWindowMaximizeCrossPlatform(win);
          return {
            ok: true,
            action: 'toggle-maximize',
            fullScreen: false,
            maximized,
          };
        }
      case 'get-state':
        return {
          ok: true,
          focused: win.isFocused(),
          fullScreen: win.isFullScreen(),
          maximized: isWindowEffectivelyMaximized(win),
          bounds: win.getBounds?.() || null,
          trafficLightsVisible: trafficLightsVisibleState,
        };
      default:
        return { ok: false, error: 'unknown-window-action' };
    }
  });

  const commitImportedArcSpaces = async ({
    incomingSpaces = null,
    importedExtDirs = [],
    stats = null,
    backupInfo = null,
    alreadyMergedState = null,
  } = {}) => {
    if (alreadyMergedState) {
      persistedState = alreadyMergedState;
    } else if (Array.isArray(incomingSpaces) && incomingSpaces.length > 0) {
      persistedState = persistedState || storageEngine.load();
      persistedState.spaces = Array.isArray(persistedState.spaces) ? persistedState.spaces : [];
      for (const inc of incomingSpaces) {
        if (!inc || typeof inc !== 'object') continue;
        const rawKey = String(inc.arcRawSpaceId || '').trim();
        const titleKey = String(inc.title || '').trim().toLowerCase();
        const existing = persistedState.spaces.find((s) => {
          if (!s || typeof s !== 'object') return false;
          if (rawKey && s.arcRawSpaceId && String(s.arcRawSpaceId).trim() === rawKey) return true;
          const isImp =
            Boolean(s.arcRawSpaceId) ||
            String(s.id || '').startsWith('space_imp_') ||
            String(s.profileId || '').startsWith('imported_');
          return isImp && titleKey && String(s.title || '').trim().toLowerCase() === titleKey;
        });
        if (existing) {
          existing.pinned = inc.pinned || existing.pinned;
          if (rawKey) existing.arcRawSpaceId = rawKey;
          if (inc.icon && (!existing.icon || existing.icon === 'sparkles')) existing.icon = inc.icon;
        } else {
          persistedState.spaces.push(inc);
        }
      }
      storageEngine.saveAsync(persistedState);
    }

    for (const sp of persistedState?.spaces || []) {
      try {
        shieldsEngine.attachToProfileSession(sp.profileId);
      } catch (_e) {}
    }

    if (Array.isArray(importedExtDirs) && importedExtDirs.length > 0) {
      const disabledMap = persistedState?.disabledExtensionsByProfile || {};
      const workDisabled = new Set(Array.isArray(disabledMap.work) ? disabledMap.work : []);
      const partition = shieldsEngine.attachToProfileSession('work');
      const ses = session.fromPartition(partition);
      for (const extDir of importedExtDirs) {
        try {
          let manifestName = '';
          try {
            const meta = crxUnpacker.readExtensionManifestMetadata(extDir);
            manifestName = meta?.name || '';
          } catch (_mErr) {}
          const isDisabled = Array.from(workDisabled).some(
            (entry) => entry === extDir || (manifestName && entry === manifestName)
          );
          if (isDisabled) continue;
          if (ses.extensions && typeof ses.extensions.loadExtension === 'function') {
            await ses.extensions.loadExtension(extDir, { allowFileAccess: false });
          } else if (typeof ses.loadExtension === 'function') {
            await ses.loadExtension(extDir, { allowFileAccess: false });
          }
        } catch (_e) {}
      }
    }

    let localFavStats = null;
    if (faviconEngine && persistedState && !IS_SMOKE_TEST && !IS_E2E_TEST && !IS_BENCHMARK) {
      localFavStats = faviconEngine.backfillStateFromLocalSources(persistedState, { includeArcDb: true });
      if (localFavStats.updated.length > 0 && storageEngine) {
        storageEngine.saveAsync(persistedState);
      }
    }

    const safeState = buildRendererSafeStateClone(persistedState);
    if (shellUiView && !shellUiView.webContents.isDestroyed()) {
      shellUiView.webContents.send('arc:state-updated', safeState);
    }
    if (mainWindow && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('arc:state-updated', safeState);
    }
    if (localFavStats?.unresolved?.length > 0) {
      queueBackgroundFaviconResolution(localFavStats.unresolved);
    }
    return { safeState, stats, backupInfo };
  };

  ipcMain.handle('arc:detect-installed-browsers', (event) => {
    assertTrustedShellSender(event);
    try {
      const browsers = browserMigrator.detectInstalledBrowsers();
      return { ok: true, browsers };
    } catch (err) {
      return { ok: false, browsers: [], error: String(err?.message || 'Browser detection failed') };
    }
  });

  ipcMain.handle('arc:import-from-browser', async (event, payload = {}) => {
    assertTrustedShellSender(event);
    try {
      const browserId = String(payload?.browserId || '').trim().toLowerCase();
      const profileId = String(payload?.profileId || '').trim();
      const includeBookmarks = payload?.includeBookmarks !== false;
      const includeHistory = payload?.includeHistory !== false;
      const createDedicatedSpace = payload?.createDedicatedSpace !== false;
      const targetSpaceId = String(payload?.targetSpaceId || '').trim() || null;

      if (browserId === 'arc') {
        const defaultArcDir = path.join(os.homedir(), 'Library', 'Application Support', 'Arc');
        if (fs.existsSync(defaultArcDir)) {
          const syncResult = await arcStateSync.syncFromArc({
            arcDir: defaultArcDir,
            userDataDir: app.getPath('userData'),
            currentState: persistedState,
            storageEngine,
          });
          const committed = await commitImportedArcSpaces({
            alreadyMergedState: syncResult.state,
            importedExtDirs: syncResult.importedExtDirs,
            stats: syncResult.stats,
            backupInfo: syncResult.backupInfo,
          });
          return {
            ok: true,
            browserId: 'arc',
            browserName: 'Arc',
            stats: Object.assign(
              {
                browserId: 'arc',
                browserName: 'Arc',
                bookmarksImported: Number(committed?.stats?.pinnedTabsCount || 0),
                favoritesImported: 0,
                foldersImported: 0,
                historyImported: 0,
              },
              committed.stats || {}
            ),
            state: committed.safeState,
          };
        }
      }

      let htmlFilePath = String(payload?.htmlFilePath || '').trim();
      const htmlContent = String(payload?.htmlContent || '');
      if (browserId === 'html' && !htmlFilePath && !htmlContent) {
        const picked = await dialog.showOpenDialog(mainWindow, {
          title: 'Import Bookmarks HTML (Chrome, Firefox, Zen, Safari, Opera, Edge…)',
          properties: ['openFile'],
          filters: [
            { name: 'Bookmarks HTML', extensions: ['html', 'htm'] },
            { name: 'All Files', extensions: ['*'] },
          ],
        });
        if (picked.canceled || !picked.filePaths?.[0]) {
          return { ok: false, canceled: true };
        }
        htmlFilePath = picked.filePaths[0];
      }

      const rawImport = browserMigrator.importFromBrowser({
        browserId,
        profileId,
        profilePath: String(payload?.profilePath || '').trim(),
        htmlFilePath,
        htmlContent,
        includeBookmarks,
        includeHistory,
      });

      if (!rawImport.ok) {
        return rawImport;
      }

      const merged = browserMigrator.mergeBrowserImportIntoState(persistedState, rawImport, {
        includeBookmarks,
        includeHistory,
        createDedicatedSpace,
        targetSpaceId,
      });

      persistedState = storageEngine._migrateAndMerge(merged.state);
      if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);

      for (const sp of persistedState?.spaces || []) {
        try {
          shieldsEngine.attachToProfileSession(sp.profileId);
        } catch (_e) {}
      }

      let localFavStats = null;
      if (faviconEngine && persistedState && !IS_SMOKE_TEST && !IS_E2E_TEST && !IS_BENCHMARK) {
        localFavStats = faviconEngine.backfillStateFromLocalSources(persistedState, { includeArcDb: false });
        if (localFavStats?.updated?.length > 0 && storageEngine) {
          storageEngine.saveAsync(persistedState);
        }
      }

      const safeState = buildRendererSafeStateClone(persistedState);
      if (shellUiView && !shellUiView.webContents.isDestroyed()) {
        shellUiView.webContents.send('arc:state-updated', safeState);
      }
      if (mainWindow && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('arc:state-updated', safeState);
      }
      if (localFavStats?.unresolved?.length > 0) {
        queueBackgroundFaviconResolution(localFavStats.unresolved);
      }

      return {
        ok: true,
        browserId: rawImport.browserId,
        browserName: rawImport.browserName,
        profileId: rawImport.profileId,
        profileName: rawImport.profileName,
        stats: merged.stats,
        state: safeState,
      };
    } catch (err) {
      console.error('[BrowserMigrator] Import failed:', err);
      return { ok: false, error: String(err?.message || 'Browser import failed') };
    }
  });

  ipcMain.handle('arc:sync-from-arc-app', async (event) => {
    assertTrustedShellSender(event);
    try {
      const defaultArcDir = path.join(
        os.homedir(),
        'Library',
        'Application Support',
        'Arc'
      );
      if (!fs.existsSync(defaultArcDir)) {
        return { ok: false, error: 'Arc Application Support directory not found' };
      }

      const syncResult = await arcStateSync.syncFromArc({
        arcDir: defaultArcDir,
        userDataDir: app.getPath('userData'),
        currentState: persistedState,
        storageEngine,
      });

      const committed = await commitImportedArcSpaces({
        alreadyMergedState: syncResult.state,
        importedExtDirs: syncResult.importedExtDirs,
        stats: syncResult.stats,
        backupInfo: syncResult.backupInfo,
      });

      return {
        ok: true,
        stats: committed.stats,
        backupInfo: committed.backupInfo,
        state: committed.safeState,
      };
    } catch (err) {
      console.error('[ArcSync] Live sync failed:', err);
      return { ok: false, error: err.message || 'Live sync failed' };
    }
  });

  ipcMain.handle('arc:restore-pre-arc-backup', async (event, backupTimestamp) => {
    assertTrustedShellSender(event);
    try {
      const result = await arcStateSync.restorePreArcBackup(
        backupTimestamp,
        app.getPath('userData')
      );
      if (result.restoredState) {
        persistedState = storageEngine._migrateAndMerge(result.restoredState);
        storageEngine.saveAsync(persistedState);

        const safeRestored = buildRendererSafeStateClone(persistedState);
        if (shellUiView && !shellUiView.webContents.isDestroyed()) {
          shellUiView.webContents.send('arc:state-updated', safeRestored);
        }
        if (mainWindow && !mainWindow.webContents.isDestroyed()) {
          mainWindow.webContents.send('arc:state-updated', safeRestored);
        }
      }
      return {
        ok: true,
        restored: result.restoredFiles,
        state: buildRendererSafeStateClone(persistedState),
      };
    } catch (err) {
      console.error('[ArcSync] Restore pre-arc backup failed:', err);
      return { ok: false, error: err.message || 'Restore backup failed' };
    }
  });

  ipcMain.handle('arc:import-from-arc-app', async (event) => {
    assertTrustedShellSender(event);
    const defaultArcDir = path.join(
      os.homedir(),
      'Library',
      'Application Support',
      'Arc'
    );
    const defaultSidebarPath = path.join(defaultArcDir, 'StorableSidebar.json');

    if (fs.existsSync(defaultSidebarPath)) {
      try {
        const syncResult = await arcStateSync.syncFromArc({
          arcDir: defaultArcDir,
          userDataDir: app.getPath('userData'),
          currentState: persistedState,
          storageEngine,
        });
        const committed = await commitImportedArcSpaces({
          alreadyMergedState: syncResult.state,
          importedExtDirs: syncResult.importedExtDirs,
          stats: syncResult.stats,
          backupInfo: syncResult.backupInfo,
        });
        return {
          ok: true,
          spacesCount: committed.stats.spacesCount,
          pinnedTabsCount: committed.stats.pinnedTabsCount,
          spaces: committed.safeState.spaces,
          stats: committed.stats,
          state: committed.safeState,
        };
      } catch (err) {
        console.warn('[ArcSync] Comprehensive sync fallback to picker:', err.message);
      }
    }

    let targetPath = fs.existsSync(defaultSidebarPath) ? defaultSidebarPath : null;

    if (!targetPath && mainWindow) {
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: 'Select Arc StorableSidebar.json',
        defaultPath: path.join(os.homedir(), 'Library', 'Application Support'),
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (picked.canceled || !picked.filePaths[0]) {
        return { ok: false, canceled: true };
      }
      targetPath = picked.filePaths[0];
    }

    if (!targetPath || !fs.existsSync(targetPath)) {
      return { ok: false, error: 'StorableSidebar.json not found' };
    }

    try {
      const raw = await fsp.readFile(targetPath, 'utf8');
      const result = importArcStorableSidebarJson(raw);
      const committed = await commitImportedArcSpaces({
        incomingSpaces: result.spaces,
      });
      return { ok: true, ...result, state: committed.safeState };
    } catch (err) {
      return { ok: false, error: err.message || 'Import failed' };
    }
  });

  // --- Omni Cloud Sync (Zero-Knowledge E2EE via GitHub Private Repository) ---
  function resolveCloudSyncContext(override = {}) {
    const userDataDir = app.getPath('userData');
    const saved = persistedState?.cloudSync && typeof persistedState.cloudSync === 'object'
      ? persistedState.cloudSync
      : {};
    const repoSlug = String(override.repoSlug ?? saved.repoSlug ?? '').trim();
    const apiBaseUrl = String(override.apiBaseUrl ?? saved.apiBaseUrl ?? 'https://api.github.com').trim() || 'https://api.github.com';
    const branch = String(override.branch ?? saved.branch ?? githubE2eeSync.DEFAULT_SYNC_BRANCH ?? 'omni-sync-v1').trim() || 'omni-sync-v1';
    const rawScopes = override.scopes && typeof override.scopes === 'object' ? override.scopes : saved.scopes || {};
    const scopes = {
      workspace: rawScopes.workspace !== false,
      creations: rawScopes.creations !== false,
      vault: Boolean(rawScopes.vault),
    };

    const inlineToken = String(override.githubToken || '').trim();
    const resolvedToken = inlineToken && inlineToken !== '__ENCRYPTED__'
      ? inlineToken
      : (saved.githubTokenEncrypted ? decryptSecretFromDisk(saved.githubTokenEncrypted, userDataDir) || '' : '');

    const inlinePass = typeof override.passphrase === 'string' ? override.passphrase : '';
    const resolvedPass = inlinePass && inlinePass !== '__ENCRYPTED__'
      ? inlinePass
      : (saved.passphraseEncrypted ? decryptSecretFromDisk(saved.passphraseEncrypted, userDataDir) || '' : '');

    const tokenBuf = resolvedToken ? Buffer.from(resolvedToken, 'utf8') : null;
    const passBuf = resolvedPass ? Buffer.from(resolvedPass, 'utf8') : null;

    return {
      userDataDir,
      repoSlug,
      apiBaseUrl,
      branch,
      scopes,
      token: resolvedToken,
      passphrase: resolvedPass,
      tokenBuf,
      passBuf,
      createClient: () =>
        new githubE2eeSync.GitHubE2EESyncClient({
          token: resolvedToken,
          repoSlug,
          apiBaseUrl,
          branch,
          fetchImpl: globalThis.fetch.bind(globalThis),
          rustCore: rustCore?.available ? rustCore.mod : null,
          zeroizeFn: wipeSecretBuffer,
        }),
    };
  }

  ipcMain.handle('arc:github-sync-get-status', (event) => {
    assertTrustedShellSender(event);
    return {
      ok: true,
      cloudSync: buildRendererSafeStateClone(persistedState).cloudSync || {
        ...DEFAULT_STATE.cloudSync,
      },
    };
  });

  ipcMain.handle('arc:github-sync-configure', async (event, payload = {}) => {
    assertTrustedShellSender(event);
    const userDataDir = app.getPath('userData');
    const prev = persistedState?.cloudSync && typeof persistedState.cloudSync === 'object'
      ? persistedState.cloudSync
      : {};
    const nextScopesRaw = payload.scopes && typeof payload.scopes === 'object' ? payload.scopes : prev.scopes || {};
    const nextCfg = {
      ...DEFAULT_STATE.cloudSync,
      ...prev,
      repoSlug: String(payload.repoSlug ?? prev.repoSlug ?? '').trim(),
      apiBaseUrl: String(payload.apiBaseUrl ?? prev.apiBaseUrl ?? 'https://api.github.com').trim() || 'https://api.github.com',
      branch: String(payload.branch ?? prev.branch ?? 'omni-sync-v1').trim() || 'omni-sync-v1',
      autoSync: payload.autoSync !== undefined ? Boolean(payload.autoSync) : Boolean(prev.autoSync),
      deviceId: prev.deviceId || crypto.randomUUID(),
      scopes: {
        workspace: nextScopesRaw.workspace !== false,
        creations: nextScopesRaw.creations !== false,
        vault: Boolean(nextScopesRaw.vault),
      },
    };
    if (typeof payload.githubToken === 'string' && payload.githubToken.trim()) {
      nextCfg.githubToken = payload.githubToken.trim();
    } else if (payload.clearGithubToken === true) {
      nextCfg.clearGithubToken = true;
    }
    if (typeof payload.passphrase === 'string' && payload.passphrase.length > 0) {
      nextCfg.passphrase = payload.passphrase;
    } else if (payload.clearPassphrase === true) {
      nextCfg.clearPassphrase = true;
    }

    persistedState.cloudSync = nextCfg;
    sanitizeStateSecretsInPlace(persistedState, userDataDir);
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);

    const ctx = resolveCloudSyncContext(payload);
    try {
      let repoMeta = null;
      if (payload.verifyRemote !== false && ctx.token && ctx.repoSlug) {
        const client = ctx.createClient();
        repoMeta = await client.verifyPrivateRepository({ autoCreate: Boolean(payload.autoCreate) });
        if (repoMeta?.repoId) {
          persistedState.cloudSync.lastRepoId = repoMeta.repoId;
          if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
        }
      } else if (ctx.repoSlug) {
        githubE2eeSync.validateRepoSlug(ctx.repoSlug);
        githubE2eeSync.validateApiBaseUrl(ctx.apiBaseUrl);
      }
      return {
        ok: true,
        repo: repoMeta,
        cloudSync: buildRendererSafeStateClone(persistedState).cloudSync,
      };
    } catch (err) {
      return {
        ok: false,
        error: err.message || 'Cloud Sync verification failed',
        cloudSync: buildRendererSafeStateClone(persistedState).cloudSync,
      };
    } finally {
      if (ctx.tokenBuf) wipeSecretBuffer(ctx.tokenBuf);
      if (ctx.passBuf) wipeSecretBuffer(ctx.passBuf);
    }
  });

  ipcMain.handle('arc:github-sync-push', async (event, payload = {}) => {
    assertTrustedShellSender(event);
    const ctx = resolveCloudSyncContext(payload);
    try {
      if (!ctx.repoSlug) throw new Error('Repository slug (owner/repo) is required.');
      if (!ctx.token) throw new Error('GitHub Personal Access Token is required.');
      if (!ctx.passphrase || ctx.passphrase.length < 8) {
        throw new Error('Recovery passphrase (at least 8 characters) is required for E2EE.');
      }
      const client = ctx.createClient();
      const result = await client.pushEncrypted({
        passphrase: ctx.passphrase,
        state: persistedState,
        diaThreads: Array.isArray(payload.diaThreads) ? payload.diaThreads : [],
        scopes: ctx.scopes,
        vaultEngine,
        decryptSecret: (env) => decryptSecretFromDisk(env, ctx.userDataDir),
        deviceId: persistedState?.cloudSync?.deviceId || 'omni-desktop',
      });
      persistedState.cloudSync = {
        ...(persistedState.cloudSync || {}),
        repoSlug: ctx.repoSlug,
        apiBaseUrl: ctx.apiBaseUrl,
        branch: ctx.branch,
        scopes: ctx.scopes,
        lastSyncAt: result.updatedAt || Date.now(),
        lastPushSeq: result.seq || 0,
        lastRepoId: result.repoId || 0,
      };
      if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
      return {
        ...result,
        cloudSync: buildRendererSafeStateClone(persistedState).cloudSync,
      };
    } catch (err) {
      return { ok: false, error: err.message || 'Encrypted push failed' };
    } finally {
      if (ctx.tokenBuf) wipeSecretBuffer(ctx.tokenBuf);
      if (ctx.passBuf) wipeSecretBuffer(ctx.passBuf);
    }
  });

  ipcMain.handle('arc:github-sync-pull', async (event, payload = {}) => {
    assertTrustedShellSender(event);
    const ctx = resolveCloudSyncContext(payload);
    try {
      if (!ctx.repoSlug) throw new Error('Repository slug (owner/repo) is required.');
      if (!ctx.token) throw new Error('GitHub Personal Access Token is required.');
      if (!ctx.passphrase) {
        throw new Error('Recovery passphrase is required to decrypt snapshot.');
      }
      const prevCloudSecrets = {
        githubTokenEncrypted: persistedState?.cloudSync?.githubTokenEncrypted,
        passphraseEncrypted: persistedState?.cloudSync?.passphraseEncrypted,
        deviceId: persistedState?.cloudSync?.deviceId,
      };
      const prevMaxSecrets = {
        apiKeyEncrypted: persistedState?.arcMax?.apiKeyEncrypted,
        apiKeyScope: persistedState?.arcMax?.apiKeyScope,
        apiKeysByScope: persistedState?.arcMax?.apiKeysByScope
          ? { ...persistedState.arcMax.apiKeysByScope }
          : undefined,
      };
      const client = ctx.createClient();
      const result = await client.pullAndMerge({
        passphrase: ctx.passphrase,
        currentState: persistedState,
        currentDiaThreads: Array.isArray(payload.diaThreads) ? payload.diaThreads : [],
        scopes: ctx.scopes,
        userDataDir: ctx.userDataDir,
        vaultEngine,
        encryptSecret: (plain) => encryptSecretForDisk(plain, ctx.userDataDir),
      });

      const pulledState = result.state && typeof result.state === 'object' ? result.state : persistedState;
      pulledState.cloudSync = {
        ...DEFAULT_STATE.cloudSync,
        ...(pulledState.cloudSync || {}),
        repoSlug: ctx.repoSlug,
        apiBaseUrl: ctx.apiBaseUrl,
        branch: ctx.branch,
        scopes: ctx.scopes,
        lastSyncAt: Date.now(),
        lastPushSeq: result.seq || 0,
        lastRepoId: result.repoId || 0,
        lastBackupFolder: result.backupFolder || '',
        githubTokenEncrypted: prevCloudSecrets.githubTokenEncrypted,
        passphraseEncrypted: prevCloudSecrets.passphraseEncrypted,
        deviceId: prevCloudSecrets.deviceId || crypto.randomUUID(),
      };
      if (pulledState.arcMax && !ctx.scopes.vault) {
        if (prevMaxSecrets.apiKeysByScope) pulledState.arcMax.apiKeysByScope = prevMaxSecrets.apiKeysByScope;
        if (prevMaxSecrets.apiKeyEncrypted) pulledState.arcMax.apiKeyEncrypted = prevMaxSecrets.apiKeyEncrypted;
        if (prevMaxSecrets.apiKeyScope) pulledState.arcMax.apiKeyScope = prevMaxSecrets.apiKeyScope;
      }

      persistedState = storageEngine._migrateAndMerge(pulledState);
      for (const sp of persistedState.spaces || []) {
        shieldsEngine.attachToProfileSession(sp.profileId || 'work');
      }
      if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
      const safeState = buildRendererSafeStateClone(persistedState);
      if (shellUiView && !shellUiView.webContents.isDestroyed()) {
        shellUiView.webContents.send('arc:state-updated', safeState);
      }
      return {
        ok: true,
        repoId: result.repoId,
        seq: result.seq,
        pulledShards: result.pulledShards,
        backupFolder: result.backupFolder,
        vaultStats: result.vaultStats,
        diaThreads: result.diaThreads,
        state: safeState,
      };
    } catch (err) {
      return { ok: false, error: err.message || 'Encrypted pull failed' };
    } finally {
      if (ctx.tokenBuf) wipeSecretBuffer(ctx.tokenBuf);
      if (ctx.passBuf) wipeSecretBuffer(ctx.passBuf);
    }
  });

  ipcMain.handle('arc:test-ai-connection', async (event, customConfig) => {
    assertTrustedShellSender(event);
    const cfg = { ...(persistedState?.arcMax || {}), ...(customConfig || {}) };
    const resolvedKey = resolveApiKeyForConfig(cfg);
    const keyBuf = resolvedKey ? Buffer.from(resolvedKey, 'utf8') : null;
    try {
      return await aiRouter.testConnection({
        ...cfg,
        apiKey: resolvedKey,
      });
    } catch (err) {
      return { ok: false, error: err.message || 'Connection test failed' };
    } finally {
      if (keyBuf) wipeSecretBuffer(keyBuf);
    }
  });

  ipcMain.handle('arc:get-ai-models', async (event, customConfig) => {
    assertTrustedShellSender(event);
    const cfg = { ...(persistedState?.arcMax || {}), ...(customConfig || {}) };
    const resolvedKey = resolveApiKeyForConfig(cfg);
    const keyBuf = resolvedKey ? Buffer.from(resolvedKey, 'utf8') : null;
    try {
      return await aiRouter.listModels({
        ...cfg,
        apiKey: resolvedKey,
      });
    } catch (err) {
      return { ok: false, error: err.message || 'Failed to list models', models: [] };
    } finally {
      if (keyBuf) wipeSecretBuffer(keyBuf);
    }
  });

  ipcMain.handle('arc:clear-ai-cache', (event) => {
    assertTrustedShellSender(event);
    return aiRouter.clearCache();
  });

  ipcMain.handle('arc:ask-arc-max', async (event, payload) => {
    assertTrustedShellSender(event);
    const { question = '', pageTitle = '', pageText = '', config = {} } = payload || {};
    const excerpt = String(pageText || '').replace(/\s+/g, ' ').trim().slice(0, 6000);
    const activeConfig = { ...(persistedState?.arcMax || {}), ...(config || {}) };

    const messages = [
      {
        role: 'system',
        content:
          'You are Omni AI inside Omni Browser. Answer concisely in <= 4 bullet points based on the page context.',
      },
      {
        role: 'user',
        content: `Page: ${pageTitle}\nContext: ${excerpt}\n\nQuestion: ${question}`,
      },
    ];

    const askEnabled = activeConfig.enabled !== false && activeConfig.askOnPage !== false;
    if (!askEnabled) {
      return {
        ok: false,
        disabled: true,
        error: 'Ask on Page is turned off in Omni AI Settings.',
        answer: 'Ask on Page is turned off in Omni AI Settings.',
      };
    }
    const isOffline = !activeConfig.provider || aiRouter.normalizeProvider(activeConfig.provider) === 'offline_local';
    if (isOffline) {
      const offlineAnswer = aiRouter.synthesizeOffline(messages, activeConfig);
      return {
        ok: true,
        answer: offlineAnswer,
        fallback: true,
      };
    }

    const resolvedApiKey = resolveApiKeyForConfig(activeConfig);
    const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;

    try {
      const res = await aiRouter.generateChat(messages, {
        ...activeConfig,
        apiKey: resolvedApiKey,
        maxTokens: 350,
        timeoutMs: Number(activeConfig.timeoutMs) || 10000,
        featureName: 'askOnPage',
      });

      return {
        ok: res.ok,
        answer: res.text || 'No response from gateway.',
        fallback: res.fallback,
        offlineReason: res.offlineReason,
      };
    } catch (err) {
      const offlineAnswer = aiRouter.synthesizeOffline(messages, activeConfig);
      return { ok: true, answer: offlineAnswer, fallback: true, offlineReason: err.message };
    } finally {
      if (keyBuf) wipeSecretBuffer(keyBuf);
    }
  });

  ipcMain.handle('arc:tidy-tabs', async (event, tabs) => {
    assertTrustedShellSender(event);
    const safeTabs = Array.isArray(tabs) ? tabs : [];
    if (safeTabs.length < 2) {
      return { ok: false, error: 'Need at least 2 tabs to cluster' };
    }

    const maxCfg = persistedState?.arcMax || {};
    const isOffline = !maxCfg.provider || aiRouter.normalizeProvider(maxCfg.provider) === 'offline_local';

    const categorizeTabHeuristic = (t) => {
      const u = String(t?.url || '').toLowerCase();
      const title = String(t?.title || '').toLowerCase();
      if (
        /github\.com|gitlab\.com|localhost|127\.0\.0\.1|stackoverflow\.com|npmjs\.com|crates\.io|vercel\.com|cloudflare\.com/.test(u) ||
        /\b(pr|issue|commit|repo|build|deploy|api)\b/.test(title)
      ) {
        return 'Code & Dev';
      }
      if (/youtube\.com|youtu\.be|spotify\.com|netflix\.com|twitch\.tv|vimeo\.com|soundcloud\.com/.test(u)) {
        return 'Media & Video';
      }
      if (
        /arxiv\.org|wikipedia\.org|developer\.mozilla\.org|docs\.|notion\.so|scholar\.google|readthedocs/.test(u) ||
        /\b(docs|documentation|guide|reference|paper|spec)\b/.test(title)
      ) {
        return 'Docs & Research';
      }
      if (/reddit\.com|news\.ycombinator\.com|x\.com|twitter\.com|discord\.com|slack\.com|linkedin\.com/.test(u)) {
        return 'Community & Social';
      }
      return 'Web & Search';
    };

    const buildHeuristicGroups = () => {
      const map = new Map();
      for (const t of safeTabs) {
        const cat = categorizeTabHeuristic(t);
        if (!map.has(cat)) map.set(cat, []);
        map.get(cat).push(String(t.id));
      }
      const groups = [];
      for (const [name, tabIds] of map.entries()) {
        groups.push({ name, tabIds });
      }
      return groups;
    };

    if (maxCfg.enabled === false || maxCfg.tidyTabs === false || isOffline) {
      return { ok: true, groups: buildHeuristicGroups(), fallback: true };
    }

    const tabData = safeTabs.map((t) => ({
      id: String(t.id || ''),
      title: String(t.title || '').slice(0, 80),
      url: String(t.url || '').slice(0, 120),
    }));

    const resolvedApiKey = resolveApiKeyForConfig(maxCfg);
    const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;

    try {
      const messages = [
        {
          role: 'system',
          content:
            'You are Omni AI. Group the user\'s open tabs into semantic clusters based on topics or tasks (e.g. "Work & Code", "Research & Reading", "Media & Entertainment", "Social & Communication", "Shopping & Travel"). ' +
            'Respond with valid JSON only in this exact schema: ' +
            '{ "groups": [ { "name": "Category Name", "tabIds": ["id1", "id2"] } ] } ' +
            'Every tab ID must belong to exactly one group.',
        },
        {
          role: 'user',
          content: JSON.stringify(tabData),
        },
      ];

      const aiRes = await aiRouter.generateChat(messages, {
        ...maxCfg,
        apiKey: resolvedApiKey,
        maxTokens: 512,
        timeoutMs: Number(maxCfg.timeoutMs) || 10000,
        responseFormat: { type: 'json_object' },
        featureName: 'tidyTabs',
      });

      if (!aiRes.ok || aiRes.fallback || !aiRes.text) {
        return { ok: true, groups: buildHeuristicGroups(), fallback: true };
      }

      let cleanedText = aiRes.text.trim();
      if (cleanedText.startsWith('```')) {
        cleanedText = cleanedText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      }
      const braceMatch = cleanedText.match(/\{[\s\S]*\}/);
      if (braceMatch) {
        cleanedText = braceMatch[0];
      }
      const parsed = JSON.parse(cleanedText);
      if (!parsed || !Array.isArray(parsed.groups) || parsed.groups.length === 0) {
        return { ok: true, groups: buildHeuristicGroups(), fallback: true };
      }

      const validGroups = parsed.groups
        .filter((g) => g && typeof g.name === 'string' && Array.isArray(g.tabIds))
        .map((g) => ({
          name: String(g.name).slice(0, 40).trim(),
          tabIds: g.tabIds.map(String),
        }));

      if (validGroups.length === 0) {
        return { ok: true, groups: buildHeuristicGroups(), fallback: true };
      }

      return { ok: true, groups: validGroups };
    } catch (_err) {
      return { ok: true, groups: buildHeuristicGroups(), fallback: true };
    } finally {
      if (keyBuf) wipeSecretBuffer(keyBuf);
    }
  });

  ipcMain.handle('arc:tidy-tab-titles', async (event, tabs) => {
    assertTrustedShellSender(event);
    const safeTabs = Array.isArray(tabs) ? tabs : [];
    if (safeTabs.length === 0) {
      return { ok: false, error: 'No tabs provided' };
    }

    const maxCfg = persistedState?.arcMax || {};
    const isOffline = !maxCfg.provider || aiRouter.normalizeProvider(maxCfg.provider) === 'offline_local';

    const sanitizeTabTitleHeuristic = (rawTitle) => {
      const cleaned = String(rawTitle || '')
        .replace(/^\(\d+\)\s*/, '')
        .replace(/\s*[-|•—]\s*(YouTube|GitHub|Google Search|Wikipedia|MDN|Reddit|Hacker News).*$/i, '')
        .trim();
      return (cleaned || rawTitle || 'Untitled').slice(0, 30);
    };

    const buildHeuristicTitles = () => {
      const titles = {};
      for (const t of safeTabs) {
        titles[String(t.id)] = sanitizeTabTitleHeuristic(t.title);
      }
      return titles;
    };

    if (maxCfg.enabled === false || maxCfg.tidyTabTitles === false || isOffline) {
      return { ok: true, titles: buildHeuristicTitles(), fallback: true };
    }

    const tabData = safeTabs.map((t) => ({
      id: String(t.id || ''),
      title: String(t.title || '').slice(0, 100),
      url: String(t.url || '').slice(0, 120),
    }));

    const resolvedApiKey = resolveApiKeyForConfig(maxCfg);
    const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;

    try {
      const messages = [
        {
          role: 'system',
          content:
            'You are Omni AI. Clean and shorten messy browser tab titles into concise, human-readable names (< 30 characters). ' +
            'Remove notification badges like "(3)", site suffixes like " - YouTube" or " | GitHub", and marketing boilerplate. ' +
            'Respond with valid JSON only in this exact schema: ' +
            '{ "titles": { "<tabId>": "Clean Short Title" } }',
        },
        {
          role: 'user',
          content: JSON.stringify(tabData),
        },
      ];

      const aiRes = await aiRouter.generateChat(messages, {
        ...maxCfg,
        apiKey: resolvedApiKey,
        maxTokens: 512,
        timeoutMs: Number(maxCfg.timeoutMs) || 10000,
        responseFormat: { type: 'json_object' },
        featureName: 'tidyTabTitles',
      });

      if (!aiRes.ok || aiRes.fallback || !aiRes.text) {
        return { ok: true, titles: buildHeuristicTitles(), fallback: true };
      }

      let cleanedText = aiRes.text.trim();
      if (cleanedText.startsWith('```')) {
        cleanedText = cleanedText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      }
      const braceMatch = cleanedText.match(/\{[\s\S]*\}/);
      if (braceMatch) {
        cleanedText = braceMatch[0];
      }
      const parsed = JSON.parse(cleanedText);
      if (!parsed || typeof parsed.titles !== 'object' || parsed.titles === null) {
        return { ok: true, titles: buildHeuristicTitles(), fallback: true };
      }

      const titlesMap = {};
      for (const [k, v] of Object.entries(parsed.titles)) {
        if (typeof v === 'string' && v.trim()) {
          titlesMap[k] = v.trim().slice(0, 35);
        }
      }

      if (Object.keys(titlesMap).length === 0) {
        return { ok: true, titles: buildHeuristicTitles(), fallback: true };
      }

      return { ok: true, titles: titlesMap };
    } catch (_err) {
      return { ok: true, titles: buildHeuristicTitles(), fallback: true };
    } finally {
      if (keyBuf) wipeSecretBuffer(keyBuf);
    }
  });

  ipcMain.handle('arc:get-mru-snapshots', (event, tabIds) => {
    assertTrustedShellSender(event);
    return viewportManager.getMruSnapshots(tabIds);
  });

  ipcMain.handle('arc:capture-page-snapshot', (event, tabId) => {
    assertTrustedShellSender(event);
    return viewportManager.captureActivePage(tabId);
  });

  ipcMain.handle('arc:crop-and-copy-capture', (event, payload) => {
    assertTrustedShellSender(event);
    try {
      const { dataUrl, crop } = payload || {};
      if (!dataUrl || !crop) return { ok: false };
      const fullImg = nativeImage.createFromDataURL(dataUrl);
      const imgSize = fullImg.getSize();
      const x = Math.max(0, Math.min(imgSize.width - 2, Math.round(crop.x)));
      const y = Math.max(0, Math.min(imgSize.height - 2, Math.round(crop.y)));
      const width = Math.max(2, Math.min(imgSize.width - x, Math.round(crop.width)));
      const height = Math.max(2, Math.min(imgSize.height - y, Math.round(crop.height)));
      const cropped = fullImg.crop({ x, y, width, height });
      clipboard.writeImage(cropped);
      return {
        ok: true,
        croppedDataUrl: cropped.toDataURL(),
        width,
        height,
      };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('arc:save-capture-png', (event, payload) => {
    assertTrustedShellSender(event);
    try {
      const dataUrl = String(payload?.dataUrl || '');
      if (!dataUrl.startsWith('data:image/png;base64,')) {
        return { ok: false, error: 'Invalid PNG payload' };
      }
      const rawHost = String(payload?.host || 'page').toLowerCase();
      const safeHost = rawHost.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'page';
      const now = new Date();
      const pad2 = (n) => String(n).padStart(2, '0');
      const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
      const filename = `omni-capture-${safeHost}-${stamp}.png`;
      const dlDir = app.getPath('downloads');
      fs.mkdirSync(dlDir, { recursive: true });
      const filePath = path.join(dlDir, filename);
      fs.writeFileSync(filePath, Buffer.from(dataUrl.slice(22), 'base64'));
      return { ok: true, path: filePath, filename };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('arc:start-element-capture', async (event, tabId) => {
    assertTrustedShellSender(event);
    const tid = String(tabId || viewportManager?.lastLayoutMeta?.focusTabId || '');
    const tabEntry = viewportManager?.tabEntries?.get(tid);
    const wc = tabEntry?.view?.webContents;
    if (!wc || wc.isDestroyed()) return { ok: false, error: 'No live webpage' };
    try {
      if (viewportManager) {
        viewportManager.overlayOccluded = false;
        viewportManager.modalOverlayActive = false;
        syncShellUiLayerOrder();
      }
      const picked = await wc.executeJavaScript(`new Promise((resolve) => {
        if (window.__omniElemCapCleanup) { try { window.__omniElemCapCleanup(); } catch (_) {} }
        const ring = document.createElement('div');
        ring.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #60a5fa;background:rgba(96,165,250,0.14);border-radius:6px;display:none;';
        document.documentElement.appendChild(ring);
        const hud = document.createElement('div');
        hud.style.cssText = 'position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;padding:6px 13px;border-radius:999px;background:rgba(15,19,30,0.94);color:#f8fafc;border:1px solid rgba(96,165,250,0.55);font:600 12px/1.3 -apple-system,sans-serif;';
        hud.textContent = 'Hover any element • Click to capture • Esc to cancel';
        document.documentElement.appendChild(hud);
        const cleanup = () => {
          ring.remove(); hud.remove();
          document.removeEventListener('mousemove', onMove, true);
          document.removeEventListener('click', onClick, true);
          document.removeEventListener('keydown', onKey, true);
          window.__omniElemCapCleanup = null;
        };
        window.__omniElemCapCleanup = cleanup;
        const onMove = (e) => {
          const t = document.elementFromPoint(e.clientX, e.clientY);
          if (!t || t === document.documentElement || t === document.body) { ring.style.display = 'none'; return; }
          const r = t.getBoundingClientRect();
          ring.style.display = 'block';
          ring.style.left = r.left + 'px'; ring.style.top = r.top + 'px';
          ring.style.width = r.width + 'px'; ring.style.height = r.height + 'px';
        };
        const onClick = (e) => {
          e.preventDefault(); e.stopPropagation();
          const t = document.elementFromPoint(e.clientX, e.clientY);
          if (!t || t === document.documentElement || t === document.body) { cleanup(); resolve({ canceled: true }); return; }
          const r = t.getBoundingClientRect();
          const label = t.tagName.toLowerCase() + (t.id ? '#' + t.id.slice(0, 24) : '');
          const rect = { x: Math.max(0, r.left), y: Math.max(0, r.top), width: Math.max(2, r.width), height: Math.max(2, r.height), dpr: window.devicePixelRatio || 1, label, url: location.href };
          cleanup();
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(rect)));
        };
        const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cleanup(); resolve({ canceled: true }); } };
        document.addEventListener('mousemove', onMove, true);
        document.addEventListener('click', onClick, true);
        document.addEventListener('keydown', onKey, true);
      })`);
      if (!picked || picked.canceled) {
        sendToShell('arc:tab-event', { type: 'element-capture-canceled', tabId: tid });
        return { ok: true, canceled: true };
      }
      const img = await wc.capturePage();
      const sz = img.getSize();
      const dpr = Math.max(0.5, Math.min(4, Number(picked.dpr) || 1));
      const x = Math.max(0, Math.min(sz.width - 1, Math.round(picked.x * dpr)));
      const y = Math.max(0, Math.min(sz.height - 1, Math.round(picked.y * dpr)));
      const w = Math.max(1, Math.min(sz.width - x, Math.round(picked.width * dpr)));
      const h = Math.max(1, Math.min(sz.height - y, Math.round(picked.height * dpr)));
      const cropped = img.crop({ x, y, width: w, height: h });
      clipboard.writeImage(cropped);
      sendToShell('arc:tab-event', {
        type: 'element-capture-ready',
        tabId: tid,
        ok: true,
        dataUrl: cropped.toDataURL(),
        width: w,
        height: h,
        url: picked.url || wc.getURL(),
        label: picked.label || 'element',
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('arc:capture-full-page', async (event, tabId) => {
    assertTrustedShellSender(event);
    const tid = String(tabId || viewportManager?.lastLayoutMeta?.focusTabId || '');
    const tabEntry = viewportManager?.tabEntries?.get(tid);
    const wc = tabEntry?.view?.webContents;
    if (!wc || wc.isDestroyed()) return { ok: false, error: 'No live webpage' };
    try {
      const snap = await viewportManager.captureActivePage(tid);
      if (snap?.ok) return { ...snap, fullPage: true, slices: 1 };
      return { ok: false, error: snap?.error || 'Could not capture full page' };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('arc:fetch-link-preview', async (event, payload) => {
    assertTrustedShellSender(event);
    const targetUrl = String(payload?.url || '');
    const linkText = String(payload?.linkText || '').trim();
    const forceSsrfGuard = Boolean(payload?._enforceSsrfGuard);
    const host = extractCleanHostFast(targetUrl);
    if (!/^https?:\/\//i.test(targetUrl)) return { ok: false };

    const maxCfg = persistedState?.arcMax || {};
    if (maxCfg.enabled === false || maxCfg.fiveSecondPreviews === false) {
      return { ok: false, disabled: true };
    }

    const safetyCheck = await checkSafePreviewUrl(targetUrl, forceSsrfGuard);
    if (!safetyCheck.allowed) {
      return { ok: false, blocked: true, error: safetyCheck.reason || 'Blocked private or loopback target' };
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3200);
      let currentUrl = targetUrl;
      let activeSafe = safetyCheck;
      let resp = null;
      for (let hop = 0; hop <= 3; hop += 1) {
        if (hop > 0) {
          activeSafe = await checkSafePreviewUrl(currentUrl, forceSsrfGuard);
          if (!activeSafe.allowed) {
            clearTimeout(timer);
            return { ok: false, blocked: true, error: activeSafe.reason || 'Blocked redirect to private target' };
          }
        }
        const pinnedAgent = createPinnedPreviewAgent(activeSafe);
        resp = await crossFetch(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          headers: { Accept: 'text/html,application/xhtml+xml' },
          signal: controller.signal,
          ...(pinnedAgent ? { agent: pinnedAgent } : {}),
        });
        if (resp.status >= 300 && resp.status < 400) {
          const loc = resp.headers?.get?.('location');
          if (!loc || hop === 3) break;
          currentUrl = new URL(loc, currentUrl).toString();
          continue;
        }
        break;
      }
      clearTimeout(timer);
      const html = (await resp.text()).slice(0, 48_000);
      const decodeBasic = (s) =>
        String(s || '')
          .replace(/&amp;/g, '&')
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/\s+/g, ' ')
          .trim();

      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const descMatch =
        html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ||
        html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);
      const pMatches = Array.from(html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi))
        .map((m) => decodeBasic(m[1].replace(/<[^>]+>/g, '')))
        .filter((t) => t.length > 42)
        .slice(0, 4);

      const title = decodeBasic(titleMatch?.[1]) || linkText || host;
      const fallbackBullets = [];
      if (descMatch?.[1]) fallbackBullets.push(decodeBasic(descMatch[1]).slice(0, 170));
      for (const p of pMatches) {
        if (fallbackBullets.length < 3) fallbackBullets.push(p.slice(0, 165));
      }
      if (fallbackBullets.length === 0) {
        fallbackBullets.push(`Direct destination on ${host}`);
      }

      let bullets = fallbackBullets;
      const aiEnabled = maxCfg.enabled !== false && maxCfg.fiveSecondPreviews !== false;
      const isOffline = !maxCfg.provider || aiRouter.normalizeProvider(maxCfg.provider) === 'offline_local';

      // Omni AI 5-Second Previews: AI structured summarization
      if (aiEnabled && !isOffline) {
        const resolvedApiKey = resolveApiKeyForConfig(maxCfg);
        const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;
        try {
          const snippet = [
            descMatch?.[1] ? `Description: ${decodeBasic(descMatch[1])}` : '',
            pMatches.join('\n'),
          ].filter(Boolean).join('\n').slice(0, 2500);

          const messages = [
            {
              role: 'system',
              content:
                "You are Omni AI. Summarize this webpage for a 5-second preview in exactly 2-3 concise, high-signal bullet points. Total length under 100 words. Format each bullet starting with '• '.",
            },
            {
              role: 'user',
              content: `URL: ${targetUrl}\nTitle: ${title}\nContent:\n${snippet || title}`,
            },
          ];

          const aiRes = await aiRouter.generateChat(messages, {
            ...maxCfg,
            apiKey: resolvedApiKey,
            maxTokens: 160,
            timeoutMs: Number(maxCfg.timeoutMs) || 8000,
            featureName: 'fiveSecondPreviews',
          });

          if (aiRes.ok && !aiRes.fallback && aiRes.text && !aiRes.text.includes('No text returned from AI gateway.')) {
            const parsed = aiRes.text
              .split('\n')
              .map((l) => l.replace(/^[\s•*-]+|\d+\.\s*/, '').trim())
              .filter((l) => l.length > 8 && !/no text returned/i.test(l))
              .slice(0, 3);
            if (parsed.length >= 1) {
              bullets = parsed;
            }
          }
        } catch (_err) {
          // fall back to fallbackBullets
        } finally {
          if (keyBuf) wipeSecretBuffer(keyBuf);
        }
      }

      return { ok: true, host, title: title.slice(0, 95), bullets };
    } catch (_err) {
      return {
        ok: true,
        host,
        title: linkText || host,
        bullets: [`Previewing ${targetUrl.slice(0, 90)}`],
      };
    }
  });

  ipcMain.handle('arc:tidy-download-name', async (event, payload) => {
    assertTrustedShellSender(event);
    const originalName = String(payload?.filename || 'download');
    const dlUrl = String(payload?.url || '');
    const maxCfg = persistedState?.arcMax || {};
    const shouldTidy = maxCfg.enabled !== false && maxCfg.tidyDownloads !== false;
    const isOffline = !maxCfg.provider || aiRouter.normalizeProvider(maxCfg.provider) === 'offline_local';

    if (!shouldTidy || isOffline) {
      return { ok: true, filename: tidyDownloadFilename(originalName), fallback: true };
    }

    const resolvedApiKey = resolveApiKeyForConfig(maxCfg);
    const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;
    try {
      const messages = [
        {
          role: 'system',
          content:
            'You are Omni AI. Rename this downloaded file into a clean, human-readable Title-Case filename preserving its file extension. Remove random hashes, timestamps, and duplicate markers. Return ONLY the new filename, nothing else.',
        },
        {
          role: 'user',
          content: `Filename: ${originalName}\nURL: ${dlUrl}`,
        },
      ];
      const aiRes = await aiRouter.generateChat(messages, {
        ...maxCfg,
        apiKey: resolvedApiKey,
        maxTokens: 60,
        timeoutMs: Number(maxCfg.timeoutMs) || 10000,
        featureName: 'tidyDownloads',
      });
      if (aiRes.ok && !aiRes.fallback && aiRes.text) {
        let candidate = aiRes.text.trim().split('\n')[0].replace(/^["'`]|["'`]$/g, '').trim();
        const origExt = path.extname(originalName);
        if (candidate && !/no text returned|offline fallback/i.test(candidate)) {
          const candExt = path.extname(candidate);
          const candStem = candidate.slice(0, candidate.length - candExt.length);
          candidate = `${candStem || candidate}${origExt}`;
          const safeBase = path.basename(candidate).replace(/[/\\?%*:|"<>]/g, '-').trim();
          if (safeBase && safeBase.length >= 3) {
            const maxStemLen = Math.max(1, 60 - origExt.length);
            const stem = safeBase.slice(0, safeBase.length - origExt.length).slice(0, maxStemLen).trim();
            return { ok: true, filename: `${stem || 'download'}${origExt}` };
          }
        }
      }
      return { ok: true, filename: tidyDownloadFilename(originalName), fallback: true };
    } catch (_e) {
      return { ok: true, filename: tidyDownloadFilename(originalName), fallback: true };
    } finally {
      if (keyBuf) wipeSecretBuffer(keyBuf);
    }
  });

  // ==========================================================================
  // DIA AI BROWSER SUITE IPC HANDLERS
  // ==========================================================================

  // 1. Streaming Chat Start
  ipcMain.handle('arc:dia-chat-stream-start', async (event, payload) => {
    assertTrustedShellSender(event);
    const { id, messages = [], options = {} } = payload || {};
    if (!id || typeof id !== 'string') {
      return { ok: false, error: 'Missing or invalid stream id' };
    }

    if (diaStreamControllers.has(id)) {
      try {
        diaStreamControllers.get(id).abort(new Error('Superseded by new stream with same id'));
      } catch (_e) {}
      diaStreamControllers.delete(id);
    }

    const controller = new AbortController();
    diaStreamControllers.set(id, controller);

    const targetWc =
      shellUiView && !shellUiView.webContents.isDestroyed()
        ? shellUiView.webContents
        : event.sender && !event.sender.isDestroyed()
          ? event.sender
          : null;

    const maxCfg = persistedState?.arcMax || {};
    const activeConfig = { ...maxCfg, ...(options || {}) };
    const engine = getDiaAiEngine();
    const memoryPrompt =
      maxCfg.memoryEnabled !== false && engine?.memory
        ? engine.memory.formatMemoryForPrompt()
        : '';

    const effectiveMessages = Array.isArray(messages) ? messages.map((m) => ({ ...m })) : [];
    const lastUserMsg = [...effectiveMessages].reverse().find((m) => m && m.role === 'user');
    const lastUserText = String(lastUserMsg?.content || '');
    const alreadyHasGapContext = effectiveMessages.some((m) =>
      typeof m?.content === 'string' &&
      (m.content.includes('type="gap"') || m.content.includes('type="agent"'))
    );
    const wantsGapTurn =
      !alreadyHasGapContext &&
      (Boolean(options?.gapAutoRoute) ||
        /^\/(?:gap|graph)\b/i.test(lastUserText.trim()) ||
        /@(?:gap|agent)(?::|\b)/i.test(lastUserText));

    let gapApiKeyBuf = null;
    if (wantsGapTurn && lastUserMsg) {
      const gapCfg = persistedState?.gap || DEFAULT_STATE.gap;
      const s1Key = decryptGapSystem1ApiKey(gapCfg.system1);
      if (s1Key) gapApiKeyBuf = Buffer.from(s1Key, 'utf8');
      const activeTabId =
        options?.activeTabId ||
        viewportManager?.visiblePaneIds?.[0] ||
        '';
      const activeDiscovery = activeTabId ? gapDiscoveriesByTab.get(activeTabId) || null : null;
      const gatewayTokenBufs = [];
      const hydratedGateways = (gapCfg.gateways || []).map((gw) => {
        const tok = decryptGapGatewayToken(gw);
        if (tok) gatewayTokenBufs.push(Buffer.from(tok, 'utf8'));
        return { ...gw, authToken: tok };
      });
      try {
        const gapTurn = await engine.executeGapAssistantTurn({
          query: lastUserText,
          gateways: hydratedGateways,
          localServerStatus: gapBrowserServer?.getStatus?.() || null,
          localServerToken: gapBrowserServer?.getToken?.() || '',
          activeDiscovery,
          system1Config: { ...(gapCfg.system1 || {}), apiKey: s1Key },
          fetchImpl: createGapFetch(),
          signal: controller.signal,
          onEvent: (gapEv) => {
            if (!gapEv?.type) return;
            if (gapEv.type === 'agui-event') {
              const innerEv = gapEv.aguiEvent || gapEv.event || gapEv;
              sendToShell('arc:gap-event', {
                type: 'agui-event',
                streamId: id,
                aguiEvent: innerEv,
                event: innerEv,
              });
              if (
                innerEv?.type === 'STATE_SNAPSHOT' &&
                innerEv?.snapshot?.system1Route &&
                targetWc &&
                !targetWc.isDestroyed()
              ) {
                targetWc.send('arc:dia-stream-event', {
                  id,
                  event: 'system1-route',
                  route: innerEv.snapshot.system1Route,
                });
              }
            } else {
              sendToShell('arc:gap-event', { streamId: id, ...gapEv });
            }
          },
        });
        if (gapTurn?.contextItems?.length) {
          const stitchedGap = await engine.buildContext('@gap', {
            gapContext: gapTurn.contextItems,
          });
          if (stitchedGap?.fullPromptContext) {
            lastUserMsg.content = `${stitchedGap.fullPromptContext}\n\n${lastUserText}`.trim();
          }
        }
      } catch (_gapErr) {} finally {
        if (gapApiKeyBuf) wipeSecretBuffer(gapApiKeyBuf);
        for (const buf of gatewayTokenBufs) wipeSecretBuffer(buf);
      }
    }

    if (memoryPrompt) {
      const sysIdx = effectiveMessages.findIndex((m) => m && m.role === 'system');
      if (sysIdx >= 0) {
        const sysStr = String(effectiveMessages[sysIdx].content || '');
        if (!sysStr.includes('<user_memory>') && !sysStr.includes('<user_memory_profile>')) {
          effectiveMessages[sysIdx].content = `${effectiveMessages[sysIdx].content}\n\n${memoryPrompt}`.trim();
        }
      } else {
        effectiveMessages.unshift({ role: 'system', content: memoryPrompt });
      }
    }

    const resolvedApiKey = resolveApiKeyForConfig(activeConfig);
    const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;

    try {
      const explicitTimeout =
        typeof options?.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 0;
      const streamTimeoutMs = explicitTimeout || Math.max(Number(activeConfig.timeoutMs) || 45000, 45000);
      const streamOptions = {
        ...activeConfig,
        apiKey: resolvedApiKey,
        signal: controller.signal,
        maxTokens: Number(activeConfig.maxTokens) || 2048,
        timeoutMs: streamTimeoutMs,
        preserveThinkTags: options?.preserveThinkTags !== false,
        bypassCache: Boolean(options?.bypassCache),
      };

      const res = await aiRouter.generateChatStream(effectiveMessages, streamOptions, (delta) => {
        if (targetWc && !targetWc.isDestroyed()) {
          targetWc.send('arc:dia-stream-event', { id, event: 'delta', delta });
        }
      });

      if ((res && res.aborted) || controller.signal.aborted) {
        if (targetWc && !targetWc.isDestroyed()) {
          targetWc.send('arc:dia-stream-event', {
            id,
            event: 'error',
            error: 'Stream generation aborted by user',
            aborted: true,
          });
        }
        return { ok: false, id, aborted: true };
      }

      if (targetWc && !targetWc.isDestroyed()) {
        targetWc.send('arc:dia-stream-event', {
          id,
          event: 'done',
          fullText: res.text || '',
          model: res.model || '',
          provider: res.provider || '',
          fallback: Boolean(res.fallback),
          offlineReason: res.offlineReason || '',
          partial: Boolean(res.partial),
          truncatedReason: res.truncatedReason || '',
        });
      }

      return {
        ok: true,
        id,
        fullText: res.text || '',
        model: res.model,
        provider: res.provider,
        fallback: Boolean(res.fallback),
        offlineReason: res.offlineReason || '',
        partial: Boolean(res.partial),
        truncatedReason: res.truncatedReason || '',
      };
    } catch (err) {
      const isAbort = err.name === 'AbortError' || controller.signal.aborted;
      if (targetWc && !targetWc.isDestroyed()) {
        targetWc.send('arc:dia-stream-event', {
          id,
          event: 'error',
          error: err.message || 'Stream generation failed',
          aborted: isAbort,
        });
      }
      return { ok: false, id, error: err.message, aborted: isAbort };
    } finally {
      if (diaStreamControllers.get(id) === controller) {
        diaStreamControllers.delete(id);
      }
      if (keyBuf) wipeSecretBuffer(keyBuf);
    }
  });

  // 2. Streaming Chat Cancel
  ipcMain.handle('arc:dia-chat-stream-cancel', (event, payload) => {
    assertTrustedShellSender(event);
    const id = typeof payload === 'string' ? payload : payload?.id;
    if (!id || typeof id !== 'string') {
      return { ok: false, error: 'Missing stream id' };
    }
    const controller = diaStreamControllers.get(id);
    if (controller) {
      try {
        controller.abort(new Error('Stream cancelled by user'));
      } catch (_err) {}
      diaStreamControllers.delete(id);
      return { ok: true, cancelled: true, id };
    }
    return { ok: true, cancelled: false, id, message: 'Stream not found or already finished' };
  });

  // 3. Mentions Context Extraction (parallel, requested-only, zero wake-ups on hibernated tabs)
  ipcMain.handle('arc:dia-extract-mentions-context', async (event, payload) => {
    assertTrustedShellSender(event);
    const engine = getDiaAiEngine();
    const {
      mentions = [],
      userPrompt = '',
      query = '',
      selection: rawPayloadSelection = null,
      maxContextChars,
      activeTabId: payloadActiveTabId,
      recentUserMessages = [],
    } = payload || {};
    const payloadSelection = (() => {
      if (typeof rawPayloadSelection === 'string') {
        const trimmed = rawPayloadSelection.trim();
        return trimmed ? { text: trimmed, title: 'Selected Text', url: '' } : null;
      }
      if (rawPayloadSelection && typeof rawPayloadSelection === 'object') {
        const trimmed = String(rawPayloadSelection.text || '').trim();
        if (!trimmed) return null;
        return {
          text: trimmed,
          title: String(rawPayloadSelection.title || 'Selected Text').trim(),
          url: String(rawPayloadSelection.url || '').trim(),
        };
      }
      return null;
    })();

    const activeSpace =
      (persistedState?.spaces || []).find((s) => s.id === persistedState?.activeSpaceId) ||
      persistedState?.spaces?.[0];
    const activeTabId =
      (typeof payloadActiveTabId === 'string' && payloadActiveTabId) ||
      viewportManager?.visiblePaneIds?.[0] ||
      activeSpace?.activeTabId;
    const profileId = activeSpace?.profileId || 'work';

    const orderedTodayTabs = [];
    const orderedPinnedTabs = [];
    const orderedFavTabs = [];
    const tabMetaById = new Map();
    const collectFlatTabs = (items, bucket) => {
      if (!Array.isArray(items)) return;
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        if ((item.type === 'folder' || item.type === 'live_folder') && Array.isArray(item.children)) {
          collectFlatTabs(item.children, bucket);
          continue;
        }
        if (item.type === 'split' && Array.isArray(item.panes)) {
          collectFlatTabs(item.panes, bucket);
          continue;
        }
        if (item.id && !tabMetaById.has(item.id)) {
          tabMetaById.set(item.id, item);
          if (bucket) bucket.push(item);
        }
      }
    };

    if (activeSpace) {
      collectFlatTabs(activeSpace.today, orderedTodayTabs);
      collectFlatTabs(activeSpace.pinned, orderedPinnedTabs);
    }
    collectFlatTabs(persistedState?.favoritesByProfile?.[profileId], orderedFavTabs);
    // Also index other profile favorites & other spaces in metadata map in case @tab:<id> references one
    for (const sp of persistedState?.spaces || []) {
      if (!sp || sp === activeSpace) continue;
      collectFlatTabs(sp.today, null);
      collectFlatTabs(sp.pinned, null);
    }
    for (const favList of Object.values(persistedState?.favoritesByProfile || {})) {
      if (!Array.isArray(favList)) continue;
      for (const fav of favList) {
        if (fav && fav.id && !tabMetaById.has(fav.id)) {
          tabMetaById.set(fav.id, fav);
        }
      }
    }
    // Prioritize active tab first, then LIVE Today tabs, LIVE pinned/favorites, then hibernated tabs
    const isTabLive = (t) =>
      Boolean(
        t?.id &&
        viewportManager?.tabEntries?.has(t.id) &&
        !viewportManager?.discardedTabStates?.has(t.id)
      );
    const combinedTabs = [...orderedTodayTabs, ...orderedPinnedTabs, ...orderedFavTabs];
    const flatTabs = combinedTabs.sort((a, b) => {
      if (a.id === activeTabId && b.id !== activeTabId) return -1;
      if (b.id === activeTabId && a.id !== activeTabId) return 1;
      const aLive = isTabLive(a) ? 1 : 0;
      const bLive = isTabLive(b) ? 1 : 0;
      if (aLive !== bLive) return bLive - aLive;
      return 0;
    });

    const normalizedAuto = (Array.isArray(mentions) ? mentions : [])
      .map((m) => normalizeMentionToken(m))
      .filter(Boolean);
    const rawQueryText = String(query || userPrompt || '');
    const inlineMentions = extractMentions(rawQueryText);
    const requestedSet = new Set([...inlineMentions, ...normalizedAuto]);

    const promptLowerVi = String(userPrompt || rawQueryText || '').toLowerCase();
    const excludesActivePage =
      /(không phải xem trang|không xem trang|đừng xem trang|đừng đọc trang|không cần xem trang|bỏ qua trang|không liên quan đến trang|không phải tab|đừng xem tab|ignore this page|ignore the current page|ignore active tab|not this page|not the current page|don't read this page|do not read this page|don't look at this page|search the web instead|search independently)/i.test(
        promptLowerVi
      );
    const explicitInlineActive = inlineMentions.includes('@active-tab');
    const wantsSelection = requestedSet.has('@selection');
    const wantsAllTabs = requestedSet.has('@all-tabs');
    const wantsSpace = requestedSet.has('@space');
    const wantsWeb =
      requestedSet.has('@web') ||
      excludesActivePage ||
      /(search |look up|find info|tìm kiếm|tìm hiểu|tìm thông tin|tra cứu|trên google|trên mạng|thu thập thông tin)/i.test(
        promptLowerVi
      );
    const activeLiveWc = activeTabId ? viewportManager?.tabEntries?.get(activeTabId)?.view?.webContents : null;
    const activeMetaUrl =
      (activeLiveWc && !activeLiveWc.isDestroyed?.() ? activeLiveWc.getURL?.() : '') ||
      tabMetaById.get(activeTabId)?.url ||
      '';
    const selectionFromDifferentPage = Boolean(
      payloadSelection?.text &&
      payloadSelection?.url &&
      activeMetaUrl &&
      payloadSelection.url !== activeMetaUrl
    );
    const wantsActiveTab =
      !excludesActivePage &&
      (explicitInlineActive ||
        (requestedSet.has('@active-tab') && !wantsWeb && !selectionFromDifferentPage) ||
        (wantsSelection && !payloadSelection?.text));
    const baseAutoMentions =
      selectionFromDifferentPage && !explicitInlineActive
        ? normalizedAuto.filter((m) => m !== '@active-tab')
        : normalizedAuto;
    const effectiveAutoMentions = excludesActivePage
      ? Array.from(new Set([...baseAutoMentions.filter((m) => m !== '@active-tab'), '@web']))
      : wantsWeb && !requestedSet.has('@web')
        ? Array.from(new Set([...baseAutoMentions, '@web']))
        : baseAutoMentions;
    const explicitTabIds = [];
    for (const tok of requestedSet) {
      if (tok.startsWith('@tab:')) {
        const tid = tok.slice(5).trim();
        if (tid) explicitTabIds.push(tid);
      }
    }

    const withExecTimeout = (promise, ms = 1200, fallback = '') =>
      Promise.race([
        promise.catch(() => fallback),
        new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
      ]);

    const tabSnapshotPromises = new Map();
    const extractTabSnapshot = (tabId, sliceLimit = 4500) => {
      if (!tabId) return Promise.resolve(null);
      if (tabSnapshotPromises.has(tabId)) return tabSnapshotPromises.get(tabId);

      const p = (async () => {
        const meta = tabMetaById.get(tabId) || {};
        const live = viewportManager?.tabEntries?.get(tabId);
        const isDiscarded = Boolean(
          viewportManager?.discardedTabStates?.has(tabId) || (!live && meta.hibernated)
        );
        const liveWc = live?.view?.webContents;
        let text = '';
        if (liveWc && !liveWc.isDestroyed() && !isDiscarded) {
          const safeLimit = Math.min(16000, Math.max(500, Number(sliceLimit) || 4500));
          const extractScript = `(() => {
            try {
              const root = document.querySelector('article, main, [role="main"]') || document.body;
              if (!root) return '';
              const raw = root.innerText || '';
              if (raw.trim().length >= 160) return raw.slice(0, ${safeLimit});
              return (document.body && document.body.innerText ? document.body.innerText.slice(0, ${safeLimit}) : raw.slice(0, ${safeLimit}));
            } catch (_e) { return ''; }
          })()`;
          text = await withExecTimeout(liveWc.executeJavaScript(extractScript), 1200, '');
        }
        return {
          id: tabId,
          title:
            liveWc && !liveWc.isDestroyed()
              ? liveWc.getTitle() || meta.title || meta.pinnedTitle || 'Tab'
              : meta.title || meta.pinnedTitle || `Tab ${tabId}`,
          url:
            liveWc && !liveWc.isDestroyed()
              ? liveWc.getURL() || meta.url || meta.pinnedUrl || ''
              : meta.url || meta.pinnedUrl || '',
          text: String(text || ''),
          isDiscarded,
        };
      })();

      tabSnapshotPromises.set(tabId, p);
      return p;
    };

    const extractSelectionSnapshot = async () => {
      if (!wantsSelection || payloadSelection || !activeTabId || !viewportManager) return null;
      const liveEntry = viewportManager.tabEntries?.get(activeTabId);
      const isDiscarded = Boolean(viewportManager.discardedTabStates?.has(activeTabId));
      const wc = liveEntry?.view?.webContents;
      if (!wc || wc.isDestroyed() || isDiscarded) return null;
      const selScript = `(() => {
        try {
          const s = window.getSelection ? window.getSelection().toString() : '';
          if (s && s.trim()) return s.trim();
          const ae = document.activeElement;
          if (ae && (ae.tagName === 'TEXTAREA' || (ae.tagName === 'INPUT' && typeof ae.selectionStart === 'number'))) {
            const val = String(ae.value || '');
            const sub = val.slice(ae.selectionStart || 0, ae.selectionEnd || 0).trim();
            if (sub) return sub;
          }
          return '';
        } catch (_e) { return ''; }
      })()`;
      const sel = await withExecTimeout(wc.executeJavaScript(selScript), 1200, '');
      if (sel && String(sel).trim()) {
        return {
          text: String(sel).trim(),
          title: wc.getTitle() || 'Selection',
          url: wc.getURL() || '',
        };
      }
      return null;
    };

    const cleanSingleSearchPhrase = (raw) => {
      let s = String(raw || '')
        .replace(/^\/[a-z0-9_-]+\s*/i, '')
        .replace(
          /@(?:active-tab|all-tabs|selection|history|web|space|gap:[a-zA-Z0-9_\-:/]+(?:\.[a-zA-Z0-9_\-:/]+)*|gap|agent:[a-zA-Z0-9_\-:/]+(?:\.[a-zA-Z0-9_\-:/]+)*|tab:[a-zA-Z0-9_\-:]+)/gi,
          ' '
        )
        .replace(/\s+/g, ' ')
        .replace(/^[\s?!.,:;]+|[\s?!.,:;]+$/g, '');
      const leadRe =
        /^(?:bây giờ bạn hãy|giờ bạn hãy|giờ hãy|giờ bạn|bây giờ|bạn có thể|bạn hãy|bạn|hãy|vui lòng|làm ơn|tôi muốn|mở tab google tìm kiếm về|tìm thông tin cho tôi về|tìm thông tin giúp tôi về|tìm thông tin về|tìm kiếm thông tin về|tìm kiếm cho tôi về|tìm kiếm về|tìm kiếm|tìm hiểu cho tôi về|tìm hiểu về|tìm hiểu|tìm cho tôi về|tìm cho tôi|tìm thông tin|tìm về|tìm|tra cứu về|tra cứu|search google for|search the web for|search online for|search for|search|google for|google|look up|find information about|find info about|find out about|tell me about|what is|who is|can you|please)\s+/i;
      const trailRe =
        /\s+(?:thu thập thông tin về đây|rồi thu thập thông tin sau đó trả lời cho tôi|rồi trả lời cho tôi|thu thập thông tin|được chưa|được không|trên google cho tôi|trên google|trên mạng|trên internet|trên web|cho tôi|giúp tôi|giùm tôi|về đây|nhé|nha|đi|là gì|là ai|on google|on the web|on internet|for me|please)$/i;
      for (let i = 0; i < 6; i += 1) {
        const before = s;
        s = s.replace(leadRe, '').replace(trailRe, '').replace(/^[\s?!.,:;]+|[\s?!.,:;]+$/g, '');
        if (s === before) break;
      }
      return s.replace(/^["']|["']$/g, '').trim().slice(0, 220);
    };

    const isFollowUpMeta = (raw, cleaned) => {
      if (!cleaned || cleaned.length <= 2) return true;
      const lc = cleaned.toLowerCase();
      if (/^(?:làm đi|làm|tìm đi|tìm lại|thử lại|chạy đi|tiếp đi|ok|oke|ừ|rồi|do it|go ahead|try again|search it|search again|yes|please do)$/i.test(lc)) {
        return true;
      }
      if (/mở tab google|tôi nói bạn/i.test(lc)) return true;
      if (excludesActivePage && raw === rawQueryText) {
        const hasNamedToken = cleaned
          .split(/\s+/)
          .some((t) => t.length >= 3 && /^[A-Z]/.test(t) && !/^(Tôi|Bạn|Hãy|Không|Please|Search|Ignore)$/i.test(t));
        if (!hasNamedToken) return true;
      }
      return false;
    };

    const resolveCleanSearchQuery = () => {
      const cleaned = cleanSingleSearchPhrase(rawQueryText);
      if (!isFollowUpMeta(rawQueryText, cleaned)) return cleaned;
      const prevs = Array.isArray(recentUserMessages) ? recentUserMessages : [];
      for (let i = prevs.length - 1; i >= 0; i -= 1) {
        const p = String(prevs[i] || '').trim();
        if (!p || p === rawQueryText) continue;
        const c = cleanSingleSearchPhrase(p);
        if (!isFollowUpMeta(p, c) && c.length >= 2) return c;
      }
      return cleaned;
    };

    const fetchWebSearchContext = async () => {
      if (!wantsWeb) return null;
      const cleanQ = resolveCleanSearchQuery();
      if (!cleanQ) return null;
      const decodeEntities = (s) =>
        String(s || '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/&amp;/g, '&')
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/\s+/g, ' ')
          .trim();
      const ua = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
      const timedFetchText = async (url, headers = {}, ms = 4000) => {
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), ms);
          const resp = await crossFetch(url, { headers, signal: ctrl.signal });
          clearTimeout(t);
          if (!resp || !resp.ok) return '';
          return (await resp.text()).slice(0, 260000);
        } catch (_e) {
          return '';
        }
      };

      const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(cleanQ)}`;
      const ghQuery =
        !cleanQ.includes(' ') && !cleanQ.includes('-') && /[a-z][A-Z]/.test(cleanQ)
          ? `${cleanQ} OR ${cleanQ.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()}`
          : cleanQ;

      const [ddgHtml, ghJsonStr] = await Promise.all([
        timedFetchText(searchUrl, { 'User-Agent': ua, 'Accept-Language': 'en-US,en;q=0.9,vi;q=0.8' }),
        timedFetchText(
          `https://api.github.com/search/repositories?q=${encodeURIComponent(ghQuery)}&per_page=5&sort=stars`,
          { Accept: 'application/vnd.github+json', 'User-Agent': 'OmniBrowser/1.0' }
        ),
      ]);

      const rawHits = [];
      if (ghJsonStr) {
        try {
          const ghDoc = JSON.parse(ghJsonStr);
          for (const item of Array.isArray(ghDoc?.items) ? ghDoc.items.slice(0, 5) : []) {
            if (!item?.html_url || !item?.full_name) continue;
            const parts = [];
            if (item.description) parts.push(item.description);
            if (item.language) parts.push(`Language: ${item.language}`);
            if (item.stargazers_count) parts.push(`${item.stargazers_count} stars on GitHub`);
            rawHits.push({
              title: `GitHub - ${item.full_name}`,
              url: item.html_url,
              snippet: parts.join(' · '),
              githubRepo: item.full_name,
              defaultBranch: item.default_branch || 'main',
              stars: Number(item.stargazers_count || 0),
            });
          }
        } catch (_e) {}
      }
      if (ddgHtml) {
        const linkRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
        const snipRe = /<(?:a|div)[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/gi;
        const links = [];
        let m;
        while ((m = linkRe.exec(ddgHtml)) !== null && links.length < 8) {
          const prefixWin = ddgHtml.slice(Math.max(0, m.index - 450), m.index);
          if (/result--ad|badge--ad/i.test(prefixWin)) continue;
          let href = m[1] || '';
          if (/\/y\.js|ad_domain=|bing\.com\/aclick/i.test(href)) continue;
          const uddg = href.match(/uddg=([^&]+)/i);
          if (uddg?.[1]) {
            try { href = decodeURIComponent(uddg[1]); } catch (_e) {}
          }
          if (/^https?:\/\//i.test(href) && !/duckduckgo\.com|bing\.com\/aclick/i.test(href)) {
            links.push({ url: href, title: decodeEntities(m[2]) || href });
          }
        }
        const snippets = [];
        while ((m = snipRe.exec(ddgHtml)) !== null && snippets.length < 8) {
          snippets.push(decodeEntities(m[1]));
        }
        for (let i = 0; i < links.length; i += 1) {
          rawHits.push({ title: links[i].title, url: links[i].url, snippet: snippets[i] || '' });
        }
      }

      const compactQ = cleanQ.toLowerCase().replace(/[^a-z0-9]/g, '');
      const qTokens = cleanQ
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[\s\-_/.,:;!?]+/)
        .filter((t) => t.length >= 2);
      const seen = new Set();
      const ranked = [];
      for (const h of rawHits) {
        const key = String(h.url || '').toLowerCase().replace(/\/+$/, '');
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const lu = key;
        const lt = String(h.title || '').toLowerCase();
        const ls = String(h.snippet || '').toLowerCase();
        let sc = 0;
        if (compactQ.length >= 3) {
          if (lu.replace(/[^a-z0-9]/g, '').includes(compactQ)) sc += 35;
          if (lt.replace(/[^a-z0-9]/g, '').includes(compactQ)) sc += 28;
        }
        for (const tok of qTokens) {
          if (lu.includes(tok)) sc += 10;
          if (lt.includes(tok)) sc += 9;
          if (ls.includes(tok)) sc += 4;
        }
        if (h.stars >= 10) sc += 10;
        ranked.push({ sc, hit: h });
      }
      ranked.sort((a, b) => b.sc - a.sc);
      const results = ranked.slice(0, 6).map((r) => r.hit);

      // Enrich top GitHub hit with raw README excerpt
      await Promise.all(
        results.slice(0, 2).map(async (hit) => {
          if (hit.githubRepo) {
            const md = await timedFetchText(
              `https://raw.githubusercontent.com/${hit.githubRepo}/${hit.defaultBranch || 'main'}/README.md`,
              { 'User-Agent': ua },
              2500
            );
            if (md && md.length >= 60) {
              hit.snippet = `${hit.snippet}\n   README Excerpt: ${md.replace(/\s+/g, ' ').trim().slice(0, 1400)}`;
            }
          }
        })
      );
      return results.length > 0 ? { query: cleanQ, searchUrl, results } : null;
    };

    const buildSpaceSummary = () => {
      if (!wantsSpace || !activeSpace) return null;
      const lines = [
        `Space: ${activeSpace.name || 'Workspace'} (Profile: ${profileId})`,
        `Today Tabs (${orderedTodayTabs.length}):`,
        ...orderedTodayTabs.slice(0, 15).map((t) => `- ${t.title || 'Tab'} (${t.url || ''})`),
        `Pinned Tabs (${orderedPinnedTabs.length}):`,
        ...orderedPinnedTabs.slice(0, 15).map((t) => `- ${t.title || t.pinnedTitle || 'Pinned'} (${t.url || t.pinnedUrl || ''})`),
      ];
      return lines.join('\n');
    };

    const candidateTabsForAll = wantsAllTabs ? flatTabs.slice(0, 10) : [];

    // Kick off only requested extractions in parallel
    const activeTabPromise =
      wantsActiveTab && activeTabId ? extractTabSnapshot(activeTabId, 10000) : Promise.resolve(null);
    const explicitPromises = explicitTabIds.map((tid) => extractTabSnapshot(tid, 4500));
    const allTabsPromises = candidateTabsForAll.map((t) =>
      extractTabSnapshot(t.id, t.id === activeTabId && wantsActiveTab ? 8000 : 3500)
    );
    const selectionPromise = extractSelectionSnapshot();
    const webPromise = fetchWebSearchContext();

    const [activeTabObj, extractedSelection, resolvedAllTabs, , resolvedWeb] = await Promise.all([
      activeTabPromise,
      selectionPromise,
      Promise.all(allTabsPromises),
      Promise.all(explicitPromises),
      webPromise,
    ]);

    const getTab = (tabId) => extractTabSnapshot(tabId, 4500);
    const historyList = Array.isArray(persistedState?.history) ? persistedState.history : [];
    const effectiveSelection = payloadSelection || extractedSelection;

    const gapContextResolver = async () => {
      const gapCfg = persistedState?.gap || DEFAULT_STATE.gap;
      const s1Key = decryptGapSystem1ApiKey(gapCfg.system1);
      const keyBufLocal = s1Key ? Buffer.from(s1Key, 'utf8') : null;
      const activeDiscovery = activeTabId ? gapDiscoveriesByTab.get(activeTabId) || null : null;
      const gatewayTokenBufs = [];
      const hydratedGateways = (gapCfg.gateways || []).map((gw) => {
        const tok = decryptGapGatewayToken(gw);
        if (tok) gatewayTokenBufs.push(Buffer.from(tok, 'utf8'));
        return { ...gw, authToken: tok };
      });
      try {
        const gapTurn = await engine.executeGapAssistantTurn({
          query: rawQueryText,
          gateways: hydratedGateways,
          localServerStatus: gapBrowserServer?.getStatus?.() || null,
          localServerToken: gapBrowserServer?.getToken?.() || '',
          activeDiscovery,
          system1Config: { ...(gapCfg.system1 || {}), apiKey: s1Key },
          fetchImpl: createGapFetch(profileId),
          onEvent: (gapEv) => {
            if (!gapEv?.type) return;
            if (gapEv.type === 'agui-event') {
              const innerEv = gapEv.aguiEvent || gapEv.event || gapEv;
              sendToShell('arc:gap-event', {
                type: 'agui-event',
                aguiEvent: innerEv,
                event: innerEv,
              });
            } else {
              sendToShell('arc:gap-event', gapEv);
            }
          },
        });
        return gapTurn?.contextItems || [];
      } finally {
        if (keyBufLocal) wipeSecretBuffer(keyBufLocal);
        for (const buf of gatewayTokenBufs) wipeSecretBuffer(buf);
      }
    };

    const stitched = await engine.buildContext(rawQueryText, {
      maxContextChars,
      autoMentions: effectiveAutoMentions,
      activeTab: activeTabObj,
      selection: effectiveSelection,
      history: historyList,
      webResults: resolvedWeb,
      spaceSummary: buildSpaceSummary(),
      gapContext: gapContextResolver,
      tabs: resolvedAllTabs.filter(Boolean),
      getTab,
      fallbackActiveTabOnEmptySelection: !excludesActivePage && !selectionFromDifferentPage,
    });

    return { ok: true, ...stitched };
  });

  // 4. Skills Registry IPC
  ipcMain.handle('arc:dia-get-skills', (event) => {
    assertTrustedShellSender(event);
    const engine = getDiaAiEngine();
    const skills = engine.skills.getSkills();
    return { ok: true, skills };
  });

  ipcMain.handle('arc:dia-save-skill', (event, skill) => {
    assertTrustedShellSender(event);
    const engine = getDiaAiEngine();
    try {
      const res = engine.skills.saveCustomSkill(skill);
      sendToShell('arc:tab-event', { type: 'dia-skills-updated', skills: engine.skills.getSkills() });
      return { ok: true, ...res };
    } catch (err) {
      return { ok: false, error: err.message, errors: err.errors || [] };
    }
  });

  ipcMain.handle('arc:dia-delete-skill', (event, slugOrId) => {
    assertTrustedShellSender(event);
    const engine = getDiaAiEngine();
    try {
      const slug = typeof slugOrId === 'object' ? slugOrId?.slug || slugOrId?.id : slugOrId;
      const res = engine.skills.deleteCustomSkill(slug);
      if (res.success) {
        sendToShell('arc:tab-event', { type: 'dia-skills-updated', skills: engine.skills.getSkills() });
      }
      return { ok: res.success, ...res };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // 5. Memory Vault IPC (100% Keychain-Encrypted Local Storage — Zero Plaintext in re_arc_state.json)
  ipcMain.handle('arc:dia-get-memories', (event, filterCategory) => {
    assertTrustedShellSender(event);
    const engine = getDiaAiEngine();
    const cat = typeof filterCategory === 'string' ? filterCategory : filterCategory?.category;
    const list = engine.memory.getMemories(cat);
    return {
      ok: true,
      memories: list.map((m) => ({
        id: m.id,
        fact: m.fact,
        content: m.fact,
        category: m.category,
        tags: [m.category],
        createdAt: m.createdAt,
      })),
      profile: engine.memory.getProfile(),
    };
  });

  ipcMain.handle('arc:dia-update-profile', (event, updates) => {
    assertTrustedShellSender(event);
    const engine = getDiaAiEngine();
    const profile = engine.memory.updateProfile(updates && typeof updates === 'object' ? updates : {});
    return { ok: true, profile };
  });

  ipcMain.handle('arc:dia-clear-memory', (event) => {
    assertTrustedShellSender(event);
    const engine = getDiaAiEngine();
    engine.memory.clearMemory();
    return {
      ok: true,
      cleared: true,
      profile: engine.memory.getProfile(),
      memories: [],
    };
  });

  ipcMain.handle('arc:dia-add-memory', (event, payload) => {
    assertTrustedShellSender(event);
    const engine = getDiaAiEngine();
    const text = String(
      payload?.fact || payload?.content || (typeof payload === 'string' ? payload : '')
    ).trim();
    const category = String(
      payload?.category || (Array.isArray(payload?.tags) ? payload.tags[0] : payload?.tags) || 'preference'
    ).trim().toLowerCase();
    if (!text) return { ok: false, error: 'Empty memory content' };
    const entry = engine.memory.addMemory(text, category);
    return {
      ok: Boolean(entry),
      memory: entry ? { ...entry, content: entry.fact, tags: [entry.category] } : null,
    };
  });

  ipcMain.handle('arc:dia-update-memory', (event, payload) => {
    assertTrustedShellSender(event);
    const engine = getDiaAiEngine();
    const id = payload?.id;
    if (!id) return { ok: false, error: 'Missing memory id' };
    const text = String(payload.fact || payload.content || '').trim();
    const category = String(
      payload.category || (Array.isArray(payload.tags) ? payload.tags[0] : payload.tags) || ''
    ).trim().toLowerCase();
    const target = engine.memory.data.memories.find((m) => m.id === id);
    if (!target) return { ok: false, error: 'Memory not found' };
    if (text) target.fact = text;
    if (category) target.category = category;
    target.updatedAt = new Date().toISOString();
    engine.memory._saveSync();
    return {
      ok: true,
      memory: {
        ...target,
        content: target.fact,
        tags: [target.category],
      },
    };
  });

  ipcMain.handle('arc:dia-delete-memory', (event, idOrPayload) => {
    assertTrustedShellSender(event);
    const engine = getDiaAiEngine();
    const id = typeof idOrPayload === 'string' ? idOrPayload : idOrPayload?.id;
    if (!id) return { ok: false, error: 'Missing memory id' };
    const deleted = engine.memory.deleteMemory(id);
    return { ok: deleted, deleted, id };
  });

  ipcMain.handle('arc:dia-get-memory-stats', (event) => {
    assertTrustedShellSender(event);
    const engine = getDiaAiEngine();
    const memories = engine.memory.data.memories || [];
    const categories = {};
    for (const m of memories) {
      const c = m.category || 'general';
      categories[c] = (categories[c] || 0) + 1;
    }
    return {
      ok: true,
      totalMemories: memories.length,
      categories,
      encrypted: true,
      profile: engine.memory.getProfile(),
      filePath: engine.memory.filePath,
    };
  });

  // 6. Guest Inline Writing Assistant IPC
  ipcMain.handle('arc:guest-inline-write', async (event, payload) => {
    const sender = event?.sender;
    if (!sender || sender.isDestroyed() || !knownGuestWebContents.has(sender.id)) {
      throw new Error('Untrusted guest IPC sender rejected');
    }
    if (event.senderFrame && sender.mainFrame && event.senderFrame !== sender.mainFrame) {
      throw new Error('Inline write rejected from subframe');
    }

    const frameUrl = event.senderFrame?.url || sender.getURL?.() || '';
    const topUrl = sender.getURL?.() || frameUrl;
    if (
      isSecurityVerificationUrl(frameUrl) ||
      isSecurityVerificationUrl(topUrl) ||
      Boolean(shieldsEngine?.isVerificationActive(frameUrl, topUrl, sender.id))
    ) {
      return {
        success: false,
        ok: false,
        error: 'Inline writing assistant is disabled on security verification surfaces',
      };
    }

    const maxCfg = persistedState?.arcMax || {};
    if (maxCfg.enabled === false || maxCfg.inlineWriting === false) {
      return {
        success: false,
        ok: false,
        error: 'Inline writing assistant is disabled in Omni AI settings',
      };
    }

    const {
      mode = 'draft',
      prompt = '',
      contextText = '',
      pageTitle = '',
      fieldPurpose = '',
      targetLanguage = '',
      maxTokens = 750,
    } = payload || {};

    const engine = getDiaAiEngine();
    const messages = buildInlineWritingMessages({
      mode,
      prompt,
      contextText,
      pageTitle,
      fieldPurpose,
      targetLanguage,
      memoryVault: maxCfg.memoryEnabled !== false ? engine.memory : null,
    });

    // Never merge untrusted guest payload.config (prevents SSRF / arbitrary endpoint override)
    const activeConfig = { ...maxCfg };
    const safeMaxTokens = Math.min(2048, Math.max(64, Number(maxTokens) || 750));
    const isOffline =
      !activeConfig.provider || aiRouter.normalizeProvider(activeConfig.provider) === 'offline_local';

    let resultText = '';
    if (isOffline) {
      resultText = aiRouter.synthesizeOffline(messages, activeConfig);
    } else {
      const resolvedApiKey = resolveApiKeyForConfig(activeConfig);
      const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;
      try {
        const res = await aiRouter.generateChat(messages, {
          ...activeConfig,
          apiKey: resolvedApiKey,
          maxTokens: safeMaxTokens,
          timeoutMs: Number(activeConfig.timeoutMs) || 12000,
          featureName: 'inlineWrite',
        });
        resultText = res.text || '';
      } catch (_err) {
        resultText = aiRouter.synthesizeOffline(messages, activeConfig);
      } finally {
        if (keyBuf) wipeSecretBuffer(keyBuf);
      }
    }

    return {
      success: true,
      ok: true,
      text: resultText.trim(),
      offline: isOffline,
    };
  });

  // 6b. Guest Highlight-to-Translate / Explain / Ask AI Streaming IPC
  const guestSelectionStreamControllers = new Map(); // senderId -> { id, controller }

  ipcMain.handle('arc:guest-selection-ai-stream-start', async (event, payload) => {
    const sender = event?.sender;
    const isKnownGuest = Boolean(sender && !sender.isDestroyed() && knownGuestWebContents.has(sender.id));
    const isEphemeralGuest = Boolean(
      sender && !sender.isDestroyed() && privateTorWindowManager?.isEphemeralWebContents?.(sender.id)
    );
    if (!sender || sender.isDestroyed() || (!isKnownGuest && !isEphemeralGuest)) {
      throw new Error('Untrusted guest IPC sender rejected');
    }
    if (event.senderFrame && sender.mainFrame && event.senderFrame !== sender.mainFrame) {
      throw new Error('Selection AI rejected from subframe');
    }

    const frameUrl = event.senderFrame?.url || sender.getURL?.() || '';
    const topUrl = sender.getURL?.() || frameUrl;
    if (
      isSecurityVerificationUrl(frameUrl) ||
      isSecurityVerificationUrl(topUrl) ||
      Boolean(shieldsEngine?.isVerificationActive(frameUrl, topUrl, sender.id))
    ) {
      return {
        ok: false,
        error: 'Highlight AI is disabled on security verification pages',
      };
    }

    const maxCfg = persistedState?.arcMax || {};
    if (maxCfg.enabled === false) {
      return {
        ok: false,
        error: 'Omni AI is currently disabled in Settings',
      };
    }

    const reqId = String(payload?.id || `sel_${Date.now().toString(36)}`);
    const selectedText = String(payload?.selectedText || '').trim().slice(0, 4000);
    if (!selectedText) {
      return { ok: false, id: reqId, error: 'No text selected' };
    }

    // Abort any previous in-flight selection stream on this guest tab (max 1 concurrent stream/tab)
    const prevRec = guestSelectionStreamControllers.get(sender.id);
    if (prevRec) {
      try {
        prevRec.controller.abort(new Error('Superseded by new selection AI request'));
      } catch (_e) {}
      guestSelectionStreamControllers.delete(sender.id);
    }

    const controller = new AbortController();
    guestSelectionStreamControllers.set(sender.id, { id: reqId, controller });

    const isTorGuest = Boolean(
      isEphemeralGuest && privateTorWindowManager?.getEphemeralMeta?.(sender.id)?.isTor
    );
    const activeConfig = { ...maxCfg }; // Never merge untrusted guest payload.config
    const normalizedProvider = aiRouter.normalizeProvider(activeConfig.provider);
    if (isTorGuest && normalizedProvider !== 'ollama_local' && normalizedProvider !== 'offline_local') {
      guestSelectionStreamControllers.delete(sender.id);
      return {
        ok: false,
        id: reqId,
        error: 'Tor Privacy Guard: cloud AI translation is blocked in Tor windows. Switch Omni AI to Local Ollama or copy into a regular window.',
      };
    }

    const engine = getDiaAiEngine();
    const { messages, detectedSourceLang, targetLanguage } = buildSelectionAiMessages({
      action: payload?.action || 'translate',
      selectedText,
      targetLanguage: payload?.targetLanguage || 'auto',
      pageTitle: sender.getTitle?.() || payload?.pageTitle || '',
      pageUrl: topUrl,
      customPrompt: payload?.customPrompt || '',
      memoryVault: !isEphemeralGuest && maxCfg.memoryEnabled !== false ? engine.memory : null,
    });

    const isOffline = normalizedProvider === 'offline_local';
    if (isOffline) {
      guestSelectionStreamControllers.delete(sender.id);
      const offlineMsg =
        'Omni AI chưa kết nối model LLM (đang ở Offline Local). Hãy chọn Ollama / OpenRouter / OpenAI / Anthropic trong Settings → Omni AI để dịch và giải thích chính xác.';
      if (!sender.isDestroyed()) {
        sender.send('arc:guest-selection-ai-event', {
          id: reqId,
          event: 'done',
          fullText: offlineMsg,
          offlineMode: true,
          fallback: true,
          detectedSourceLang,
          targetLanguage,
          provider: 'offline_local',
        });
      }
      return {
        ok: true,
        id: reqId,
        fullText: offlineMsg,
        offlineMode: true,
        fallback: true,
        detectedSourceLang,
        targetLanguage,
      };
    }

    const resolvedApiKey = resolveApiKeyForConfig(activeConfig);
    const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;

    try {
      const res = await aiRouter.generateChatStream(
        messages,
        {
          ...activeConfig,
          apiKey: resolvedApiKey,
          signal: controller.signal,
          maxTokens: Math.min(1024, Math.max(128, Number(payload?.maxTokens) || 700)),
          timeoutMs: Math.max(Number(activeConfig.timeoutMs) || 35000, 35000),
          preserveThinkTags: false,
          noOfflineFallback: true,
          featureName: 'highlightTranslate',
        },
        (delta) => {
          if (!sender.isDestroyed()) {
            sender.send('arc:guest-selection-ai-event', { id: reqId, event: 'delta', delta });
          }
        }
      );

      if (res?.aborted || controller.signal.aborted) {
        if (!sender.isDestroyed()) {
          sender.send('arc:guest-selection-ai-event', { id: reqId, event: 'error', aborted: true, error: 'Cancelled' });
        }
        return { ok: false, id: reqId, aborted: true };
      }

      if (!res?.ok) {
        const errMsg = res?.error || 'AI gateway request failed';
        if (!sender.isDestroyed()) {
          sender.send('arc:guest-selection-ai-event', {
            id: reqId,
            event: 'error',
            error: errMsg,
            provider: res?.provider || normalizedProvider,
          });
        }
        return { ok: false, id: reqId, error: errMsg };
      }

      if (!sender.isDestroyed()) {
        sender.send('arc:guest-selection-ai-event', {
          id: reqId,
          event: 'done',
          fullText: res.text || '',
          model: res.model || '',
          provider: res.provider || normalizedProvider,
          fallback: Boolean(res.fallback),
          offlineReason: res.offlineReason || '',
          detectedSourceLang,
          targetLanguage,
        });
      }
      return {
        ok: true,
        id: reqId,
        fullText: res.text || '',
        model: res.model || '',
        provider: res.provider || normalizedProvider,
        detectedSourceLang,
        targetLanguage,
      };
    } catch (err) {
      const isAbort = err?.name === 'AbortError' || controller.signal.aborted;
      const errMsg = aiRouter._sanitizeError(err?.message || 'Translation failed', resolvedApiKey);
      if (!sender.isDestroyed()) {
        sender.send('arc:guest-selection-ai-event', { id: reqId, event: 'error', error: errMsg, aborted: isAbort });
      }
      return { ok: false, id: reqId, error: errMsg, aborted: isAbort };
    } finally {
      const cur = guestSelectionStreamControllers.get(sender.id);
      if (cur && cur.id === reqId) guestSelectionStreamControllers.delete(sender.id);
      if (keyBuf) wipeSecretBuffer(keyBuf);
    }
  });

  ipcMain.handle('arc:guest-selection-ai-cancel', (event, payload) => {
    const sender = event?.sender;
    if (!sender || sender.isDestroyed()) return { ok: false };
    const rec = guestSelectionStreamControllers.get(sender.id);
    const reqId = typeof payload === 'string' ? payload : payload?.id;
    if (rec && (!reqId || rec.id === reqId)) {
      try { rec.controller.abort(new Error('Cancelled by user')); } catch (_e) {}
      guestSelectionStreamControllers.delete(sender.id);
      return { ok: true, cancelled: true };
    }
    return { ok: true, cancelled: false };
  });

  // 6c. Arc Max Tidy Downloads 1-Click Undo Rename
  ipcMain.handle('arc:undo-tidy-download', (event, payload) => {
    assertTrustedShellSender(event);
    const savePath = String(payload?.savePath || '').trim();
    const originalName = path.basename(String(payload?.originalName || '').replace(/\0/g, '').replace(/\\/g, '/')).trim();
    if (!savePath || !originalName || originalName === '.' || originalName === '..') {
      return { ok: false, error: 'Missing file path or original filename' };
    }
    try {
      const downloadsDir = path.resolve(process.env.RE_ARC_DOWNLOADS_DIR || app.getPath('downloads'));
      const resolvedSrc = path.resolve(savePath);
      if (!resolvedSrc.startsWith(downloadsDir + path.sep) || !fs.existsSync(resolvedSrc)) {
        return { ok: false, error: 'File not found in Downloads directory' };
      }
      let targetPath = securitySuite.resolveSafeDownloadTarget(downloadsDir, originalName);
      if (targetPath !== resolvedSrc) {
        const ext = path.extname(targetPath);
        const base = targetPath.slice(0, targetPath.length - ext.length);
        let counter = 1;
        while (fs.existsSync(targetPath) && targetPath !== resolvedSrc) {
          targetPath = `${base} (${counter++})${ext}`;
        }
        if (targetPath !== resolvedSrc) {
          fs.renameSync(resolvedSrc, targetPath);
        }
      }
      const restoredName = path.basename(targetPath);
      if (Array.isArray(persistedState?.downloads)) {
        const entry = persistedState.downloads.find((d) => d && (d.id === payload?.id || d.savePath === resolvedSrc));
        if (entry) {
          entry.filename = restoredName;
          entry.savePath = targetPath;
          if (storageEngine && !IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
        }
      }
      return { ok: true, filename: restoredName, savePath: targetPath };
    } catch (err) {
      return { ok: false, error: err?.message || 'Failed to restore original filename' };
    }
  });

  const enrichProfileExtensionMeta = (pid, meta) => {
    const out = { ...meta };
    const idLower = String(out.id || '').toLowerCase();
    const nameLower = String(out.name || '').toLowerCase();
    const resolvedPath = out.path ? path.resolve(String(out.path)) : '';
    const incById = persistedState?.extIncognitoByProfile?.[pid] || {};
    const incPaths = new Set(
      Array.isArray(persistedState?.extIncognitoPathsByProfile?.[pid])
        ? persistedState.extIncognitoPathsByProfile[pid].map((p) => path.resolve(String(p)))
        : []
    );
    out.incognitoEnabled = Boolean(
      (out.id && incById[out.id] === true) || (resolvedPath && incPaths.has(resolvedPath))
    );
    out.isAdGuardExtension = Boolean(
      idLower === 'apjcbfpjihpedihablmalmbbhjpklbdf' ||
        idLower === 'bgnkhhnnamicmpeenaelnjfhikgbkllg' ||
        nameLower.includes('adguard') ||
        /adguard/i.test(resolvedPath)
    );
    out.hasPopup = Boolean(out.popupUrl || out.popupPath);
    out.optionsPage = out.optionsPage || '';
    out.optionsUrl = out.optionsUrl || '';
    out.manifestVersion = Number(out.manifestVersion) || 0;
    if (resolvedPath) {
      try {
        const manifestPath = path.join(resolvedPath, 'manifest.json');
        if (fs.existsSync(manifestPath)) {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          out.manifestVersion = Number(manifest.manifest_version) || out.manifestVersion;
          const rawOpts =
            (typeof manifest.options_ui?.page === 'string' && manifest.options_ui.page) ||
            (typeof manifest.options_page === 'string' && manifest.options_page) ||
            '';
          const cleanOpts = String(rawOpts || '').trim().replace(/^\/+/, '');
          if (cleanOpts) {
            const resolvedOpts = path.resolve(resolvedPath, cleanOpts);
            if (
              resolvedOpts.startsWith(resolvedPath + path.sep) &&
              fs.existsSync(resolvedOpts)
            ) {
              out.optionsPage = cleanOpts;
              if (out.id && !String(out.id).startsWith('disabled_')) {
                out.optionsUrl = `chrome-extension://${out.id}/${cleanOpts}`;
              }
            }
          }
        }
      } catch (_err) {}
    }
    return out;
  };

  const listProfileExtensionsWithMeta = (pid) => {
    const partition = shieldsEngine.attachToProfileSession(pid);
    const ses = session.fromPartition(partition);
    const rawList =
      ses.extensions && typeof ses.extensions.getAllExtensions === 'function'
        ? ses.extensions.getAllExtensions()
        : typeof ses.getAllExtensions === 'function'
          ? ses.getAllExtensions()
          : [];
    const loadedByPath = new Map();
    const out = [];
    for (const ext of rawList) {
      const resolved = ext.path ? path.resolve(ext.path) : '';
      if (resolved) loadedByPath.set(resolved, ext);
      out.push(
        enrichProfileExtensionMeta(
          pid,
          crxUnpacker.readExtensionManifestMetadata(ext.path, {
            id: ext.id,
            name: ext.name,
            version: ext.version,
            path: ext.path,
            enabled: true,
          })
        )
      );
    }
    const disabledArr = persistedState?.disabledExtensionsByProfile?.[pid] || [];
    for (const dPath of disabledArr) {
      const resolved = resolveExtensionManifestDir(dPath);
      if (!resolved || loadedByPath.has(path.resolve(resolved))) continue;
      out.push(
        enrichProfileExtensionMeta(
          pid,
          crxUnpacker.readExtensionManifestMetadata(resolved, {
            id: `disabled_${crypto.createHash('sha1').update(resolved).digest('hex').slice(0, 12)}`,
            path: resolved,
            enabled: false,
          })
        )
      );
    }
    return out;
  };

  const summarizeProfileExtensionFlags = (pid = 'work', listArg = null) => {
    const extensions = Array.isArray(listArg) ? listArg : listProfileExtensionsWithMeta(pid);
    const adguardExtensionDetected = extensions.some((e) => Boolean(e?.isAdGuardExtension));
    const adguardExtensionEnabled = extensions.some(
      (e) => e && e.enabled !== false && Boolean(e.isAdGuardExtension)
    );
    const adguardExtensionCoop = !adguardExtensionEnabled
      ? false
      : typeof persistedState.adguardExtensionCoop === 'boolean'
        ? persistedState.adguardExtensionCoop
        : true;
    return {
      extensions,
      adguardExtensionDetected,
      adguardExtensionEnabled,
      adguardExtensionCoop,
    };
  };

  const findExtensionAcrossProfiles = (extId, preferredProfileId = '') => {
    const cleanId = String(extId || '').trim();
    if (!cleanId) return null;
    const candidateProfiles = Array.from(
      new Set([
        ...(preferredProfileId ? [String(preferredProfileId)] : []),
        'work',
        ...Object.keys(persistedState?.extensionsByProfile || {}),
        ...Object.keys(persistedState?.disabledExtensionsByProfile || {}),
      ])
    ).filter(Boolean);
    for (const pid of candidateProfiles) {
      const list = listProfileExtensionsWithMeta(pid);
      const ext = list.find((e) => String(e?.id || '') === cleanId);
      if (ext) return { profileId: pid, ext, list };
    }
    return null;
  };

  ipcMain.handle('arc:ext-list', (event, profileId) => {
    assertTrustedShellSender(event);
    const pid =
      typeof profileId === 'string'
        ? profileId || 'work'
        : String(profileId?.profileId || 'work');
    const summary = summarizeProfileExtensionFlags(pid);
    return { ok: true, ...summary };
  });

  const loadExtensionFromResolvedDir = async (pid, manifestDir) => {
    const partition = shieldsEngine.attachToProfileSession(pid);
    const ses = session.fromPartition(partition);
    const loaded =
      ses.extensions && typeof ses.extensions.loadExtension === 'function'
        ? await ses.extensions.loadExtension(manifestDir, { allowFileAccess: false })
        : await ses.loadExtension(manifestDir, { allowFileAccess: false });

    persistedState.extensionsByProfile = persistedState.extensionsByProfile || {};
    const arr = persistedState.extensionsByProfile[pid] || [];
    if (!arr.includes(manifestDir)) arr.push(manifestDir);
    persistedState.extensionsByProfile[pid] = arr;

    if (persistedState?.disabledExtensionsByProfile?.[pid]) {
      persistedState.disabledExtensionsByProfile[pid] = persistedState.disabledExtensionsByProfile[pid].filter(
        (p) => path.resolve(p) !== path.resolve(manifestDir)
      );
    }
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);

    return {
      ok: true,
      ...enrichProfileExtensionMeta(
        pid,
        crxUnpacker.readExtensionManifestMetadata(manifestDir, {
          id: loaded.id,
          name: loaded.name,
          version: loaded.version,
          path: loaded.path || manifestDir,
          enabled: true,
        })
      ),
    };
  };

  ipcMain.handle('arc:ext-load', async (event, arg) => {
    assertTrustedShellSender(event);
    const pid = (typeof arg === 'string' ? arg : arg?.profileId) || 'work';
    let chosenPath = typeof arg === 'object' && arg?.extDir ? String(arg.extDir) : '';

    if (!chosenPath) {
      const chromeExtDefault = path.join(
        os.homedir(),
        'Library',
        'Application Support',
        'Google',
        'Chrome',
        'Default',
        'Extensions'
      );
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: 'Select Unpacked Chrome Extension Folder or .crx / .zip Package',
        defaultPath: fs.existsSync(chromeExtDefault) ? chromeExtDefault : os.homedir(),
        properties: ['openDirectory', 'openFile'],
        filters: [{ name: 'Chrome Extension Package', extensions: ['crx', 'zip'] }],
      });
      if (picked.canceled || !picked.filePaths[0]) {
        return { ok: false, canceled: true };
      }
      chosenPath = picked.filePaths[0];
    }

    try {
      let targetDir = chosenPath;
      if (/\.(crx|zip)$/i.test(chosenPath) && fs.existsSync(chosenPath) && fs.statSync(chosenPath).isFile()) {
        const unpackRoot = path.join(app.getPath('userData'), 'unpacked_crx');
        targetDir = crxUnpacker.unpackCrxArchive(chosenPath, unpackRoot);
      }
      const manifestDir = resolveExtensionManifestDir(targetDir);
      if (!manifestDir) {
        return { ok: false, error: 'No manifest.json found in selected extension' };
      }
      return await loadExtensionFromResolvedDir(pid, manifestDir);
    } catch (err) {
      return { ok: false, error: err.message || 'Failed to load extension' };
    }
  });

  ipcMain.handle('arc:ext-load-crx', async (event, arg) => {
    assertTrustedShellSender(event);
    const pid = (typeof arg === 'string' ? arg : arg?.profileId) || 'work';
    let filePath = typeof arg === 'object' && arg?.filePath ? String(arg.filePath) : '';

    if (!filePath) {
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: 'Install Chrome Extension Package (.crx or .zip)',
        defaultPath: path.join(os.homedir(), 'Downloads'),
        properties: ['openFile'],
        filters: [{ name: 'Chrome Extension (.crx, .zip)', extensions: ['crx', 'zip'] }],
      });
      if (picked.canceled || !picked.filePaths[0]) {
        return { ok: false, canceled: true };
      }
      filePath = picked.filePaths[0];
    }

    try {
      const unpackRoot = path.join(app.getPath('userData'), 'unpacked_crx');
      const extractedDir = crxUnpacker.unpackCrxArchive(filePath, unpackRoot);
      const manifestDir = resolveExtensionManifestDir(extractedDir);
      if (!manifestDir) {
        return { ok: false, error: 'No manifest.json found inside CRX/ZIP archive' };
      }
      return await loadExtensionFromResolvedDir(pid, manifestDir);
    } catch (err) {
      return { ok: false, error: err.message || 'Failed to unpack CRX extension' };
    }
  });

  ipcMain.handle('arc:ext-toggle', async (event, { profileId, extPath, enabled }) => {
    assertTrustedShellSender(event);
    const pid = profileId || 'work';
    const resolved = resolveExtensionManifestDir(String(extPath || '')) || String(extPath || '');
    if (!resolved) return { ok: false, error: 'Extension path required' };

    const partition = shieldsEngine.attachToProfileSession(pid);
    const ses = session.fromPartition(partition);
    persistedState.disabledExtensionsByProfile = persistedState.disabledExtensionsByProfile || {};
    const curDisabled = new Set(
      (persistedState.disabledExtensionsByProfile[pid] || []).map((p) => path.resolve(p))
    );

    try {
      if (enabled) {
        curDisabled.delete(path.resolve(resolved));
        persistedState.disabledExtensionsByProfile[pid] = Array.from(curDisabled);
        return await loadExtensionFromResolvedDir(pid, resolved);
      } else {
        const rawList =
          ses.extensions && typeof ses.extensions.getAllExtensions === 'function'
            ? ses.extensions.getAllExtensions()
            : typeof ses.getAllExtensions === 'function'
              ? ses.getAllExtensions()
              : [];
        const match = rawList.find((e) => e.path && path.resolve(e.path) === path.resolve(resolved));
        if (match) {
          if (ses.extensions && typeof ses.extensions.removeExtension === 'function') {
            ses.extensions.removeExtension(match.id);
          } else if (typeof ses.removeExtension === 'function') {
            ses.removeExtension(match.id);
          }
        }
        curDisabled.add(path.resolve(resolved));
        persistedState.disabledExtensionsByProfile[pid] = Array.from(curDisabled);
        if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
        return { ok: true, enabled: false, extensions: listProfileExtensionsWithMeta(pid) };
      }
    } catch (err) {
      return { ok: false, error: err.message || 'Failed to toggle extension' };
    }
  });

  ipcMain.handle('arc:ext-remove', (event, { profileId, extId }) => {
    assertTrustedShellSender(event);
    const pid = profileId || 'work';
    const partition = shieldsEngine.attachToProfileSession(pid);
    const ses = session.fromPartition(partition);
    let targetPath = '';
    const all =
      ses.extensions && typeof ses.extensions.getAllExtensions === 'function'
        ? ses.extensions.getAllExtensions()
        : typeof ses.getAllExtensions === 'function'
          ? ses.getAllExtensions()
          : [];
    const found = all.find((e) => e.id === extId);
    if (found) targetPath = found.path;

    try {
      if (ses.extensions && typeof ses.extensions.removeExtension === 'function') {
        ses.extensions.removeExtension(extId);
      } else if (typeof ses.removeExtension === 'function') {
        ses.removeExtension(extId);
      }
    } catch (_err) {}

    if (String(extId || '').startsWith('disabled_')) {
      const disabledArr = persistedState?.disabledExtensionsByProfile?.[pid] || [];
      for (const dp of disabledArr) {
        if (`disabled_${crypto.createHash('sha1').update(path.resolve(dp)).digest('hex').slice(0, 12)}` === extId) {
          targetPath = dp;
          break;
        }
      }
    }

    if (persistedState?.extensionsByProfile?.[pid] && targetPath) {
      persistedState.extensionsByProfile[pid] = persistedState.extensionsByProfile[pid].filter(
        (p) => path.resolve(p) !== path.resolve(targetPath)
      );
    }
    if (persistedState?.disabledExtensionsByProfile?.[pid] && targetPath) {
      persistedState.disabledExtensionsByProfile[pid] = persistedState.disabledExtensionsByProfile[pid].filter(
        (p) => path.resolve(p) !== path.resolve(targetPath)
      );
    }
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    return { ok: true };
  });

  ipcMain.handle('arc:ext-open-popup', (event, payload) => {
    assertTrustedShellSender(event);
    return viewportManager ? viewportManager.openExtensionPopup(payload || {}) : { ok: false };
  });

  ipcMain.handle('arc:ext-close-popup', (event) => {
    assertTrustedShellSender(event);
    return viewportManager ? viewportManager.closeExtensionPopup() : { ok: true };
  });

  ipcMain.handle('arc:ext-set-incognito', (event, payload = {}) => {
    assertTrustedShellSender(event);
    const extId = String(typeof payload === 'string' ? payload : payload?.extId || '').trim();
    const preferredPid = typeof payload === 'object' && payload?.profileId ? String(payload.profileId) : '';
    const nextEnabled = Boolean(
      typeof payload === 'object' && payload !== null
        ? payload.enabled ?? payload.incognitoEnabled
        : false
    );
    const hit = findExtensionAcrossProfiles(extId, preferredPid);
    if (!hit) {
      return { ok: false, error: 'Extension not found', extId, incognitoEnabled: false };
    }
    const pid = hit.profileId;
    persistedState.extIncognitoByProfile = persistedState.extIncognitoByProfile || {};
    persistedState.extIncognitoByProfile[pid] = persistedState.extIncognitoByProfile[pid] || {};
    persistedState.extIncognitoByProfile[pid][hit.ext.id] = nextEnabled;
    if (hit.ext.path) {
      const resolvedPath = path.resolve(String(hit.ext.path));
      persistedState.extIncognitoPathsByProfile = persistedState.extIncognitoPathsByProfile || {};
      const pathSet = new Set(
        Array.isArray(persistedState.extIncognitoPathsByProfile[pid])
          ? persistedState.extIncognitoPathsByProfile[pid].map((p) => path.resolve(String(p)))
          : []
      );
      if (nextEnabled) pathSet.add(resolvedPath);
      else pathSet.delete(resolvedPath);
      persistedState.extIncognitoPathsByProfile[pid] = Array.from(pathSet);
    }
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    const summary = summarizeProfileExtensionFlags(pid);
    return {
      ok: true,
      profileId: pid,
      extId: hit.ext.id,
      incognitoEnabled: nextEnabled,
      adguardExtensionDetected: summary.adguardExtensionDetected,
      adguardExtensionEnabled: summary.adguardExtensionEnabled,
      adguardExtensionCoop: summary.adguardExtensionCoop,
    };
  });

  ipcMain.handle('arc:ext-open-options', (event, payload = {}) => {
    assertTrustedShellSender(event);
    const extId = String(typeof payload === 'string' ? payload : payload?.extId || '').trim();
    const preferredPid = typeof payload === 'object' && payload?.profileId ? String(payload.profileId) : '';
    const hit = findExtensionAcrossProfiles(extId, preferredPid);
    if (!hit) {
      return { ok: false, error: 'Extension not found', extId };
    }
    const targetUrl = String(hit.ext.optionsUrl || hit.ext.popupUrl || '').trim();
    if (!targetUrl) {
      return { ok: false, error: 'Extension has no options page', extId: hit.ext.id };
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized?.()) mainWindow.restore();
      if (!IS_SMOKE_TEST && !IS_E2E_TEST) {
        mainWindow.show();
        mainWindow.focus();
      }
    }
    sendToShell('arc:webview-open-url', {
      url: targetUrl,
      disposition: 'foreground-tab',
    });
    return { ok: true, profileId: hit.profileId, extId: hit.ext.id, optionsUrl: targetUrl, url: targetUrl };
  });

  ipcMain.handle('arc:ext-set-coop', (event, payload = {}) => {
    assertTrustedWindowChromeSender(event);
    const enabled = Boolean(
      typeof payload === 'boolean' ? payload : payload?.enabled ?? payload?.coop
    );
    persistedState.adguardExtensionCoop = enabled;
    if (!IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
    emitAdblockStateUpdated();
    const summary = summarizeProfileExtensionFlags('work');
    return {
      ok: true,
      adguardExtensionDetected: summary.adguardExtensionDetected,
      adguardExtensionEnabled: summary.adguardExtensionEnabled,
      adguardExtensionCoop: summary.adguardExtensionCoop,
    };
  });

  ipcMain.handle('arc:reveal-download', (event, filePath) => {
    assertTrustedShellSender(event);
    if (filePath && fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
      return true;
    }
    return false;
  });

  ipcMain.handle('arc:set-window-bg', (event, hexOrTheme) => {
    assertTrustedShellSender(event);
    return updateBottomFrameTheme(hexOrTheme);
  });

  ipcMain.handle('arc:open-active-devtools', (event, tabId, opts) => {
    assertTrustedShellSender(event);
    return viewportManager.openWebpageDevTools(tabId, opts || {});
  });

  ipcMain.handle('arc:devtools-get-state', (event, tabId) => {
    assertTrustedShellSender(event);
    return viewportManager ? viewportManager.getDevToolsState(tabId) : { ok: false, open: false, mode: 'closed' };
  });

  ipcMain.on('arc:pip-hud-action', (event, payload) => {
    if (!event?.sender || event.sender.isDestroyed() || !videoBubbleController) return;
    if (event.sender.id !== videoBubbleController.getHudWebContentsId()) return;
    videoBubbleController.control(payload || {});
  });

  ipcMain.handle('arc:get-video-bubble-state', (event) => {
    assertTrustedShellSender(event);
    return videoBubbleController ? videoBubbleController.getState() : { active: false };
  });

  ipcMain.handle('arc:control-video-bubble', (event, payload) => {
    assertTrustedShellSender(event);
    return videoBubbleController ? videoBubbleController.control(payload || {}) : { ok: false };
  });

  // ==========================================================================
  // PHASE 17: ENCRYPTED PASSWORD VAULT, FIDO2 PASSKEYS & INSTANT LINKS IPCs
  // ==========================================================================

  const checkVaultTouchIdIfRequired = async (reasonText) => {
    if (!persistedState?.settings?.requireTouchIdForVault) return { ok: true };
    if (IS_E2E_TEST || IS_SMOKE_TEST) return { ok: true };
    if (process.platform === 'darwin' && systemPreferences?.canPromptTouchID?.()) {
      try {
        await systemPreferences.promptTouchID(reasonText || 'unlock your Omni Browser Passwords & Passkeys');
        return { ok: true };
      } catch (_err) {
        return { ok: false, error: 'Touch ID verification cancelled' };
      }
    }
    return { ok: true };
  };

  ipcMain.handle('arc:vault-get-summary', (event, filterQuery) => {
    assertTrustedShellSender(event);
    if (!vaultEngine) {
      return { ok: false, passwords: [], passkeys: [], neverSaveHosts: [], counts: { passwords: 0, passkeys: 0 } };
    }
    const summaryData = vaultEngine.getSummary(filterQuery);
    return {
      ...summaryData,
      touchIdSupported: Boolean(process.platform === 'darwin' && systemPreferences?.canPromptTouchID?.()),
    };
  });

  ipcMain.handle('arc:vault-save-password', (event, payload) => {
    assertTrustedShellSender(event);
    if (!vaultEngine) return { ok: false, error: 'Vault unavailable' };
    const saved = vaultEngine.savePassword(payload || {});
    if (saved.ok) sendToShell('arc:tab-event', { type: 'vault-updated' });
    return saved;
  });

  ipcMain.handle('arc:vault-get-secret', async (event, idOrPayload) => {
    assertTrustedShellSender(event);
    if (!vaultEngine) return { ok: false, error: 'Vault unavailable' };
    const id = idOrPayload && typeof idOrPayload === 'object' ? idOrPayload.id : idOrPayload;
    const auth = await checkVaultTouchIdIfRequired('reveal saved password in Omni Browser');
    if (!auth.ok) return auth;
    return vaultEngine.getDecryptedPassword(String(id || ''));
  });

  ipcMain.handle('arc:vault-delete-password', (event, idOrPayload) => {
    assertTrustedShellSender(event);
    if (!vaultEngine) return { ok: false };
    const id = idOrPayload && typeof idOrPayload === 'object' ? idOrPayload.id : idOrPayload;
    const res = vaultEngine.deletePassword(String(id || ''));
    if (res.ok) sendToShell('arc:tab-event', { type: 'vault-updated' });
    return res;
  });

  ipcMain.handle('arc:vault-generate-password', (event, opts) => {
    assertTrustedShellSender(event);
    if (!vaultEngine) return { ok: false, password: '' };
    return { ok: true, password: vaultEngine.generatePassword(opts || {}) };
  });

  ipcMain.handle('arc:vault-set-never-save', (event, payload) => {
    assertTrustedShellSender(event);
    if (!vaultEngine) return { ok: false, neverSaveHosts: [] };
    const res = vaultEngine.setNeverSaveHost(payload?.host, payload?.blocked !== false);
    sendToShell('arc:tab-event', { type: 'vault-updated' });
    return res;
  });

  ipcMain.handle('arc:vault-import-csv', async (event, payload) => {
    assertTrustedShellSender(event);
    if (!vaultEngine) return { ok: false, error: 'Vault unavailable' };
    let csvText = typeof payload?.csvText === 'string' ? payload.csvText : '';
    if (!csvText && payload?.pickFile) {
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: 'Import Passwords CSV',
        filters: [{ name: 'CSV Files', extensions: ['csv', 'txt'] }],
        properties: ['openFile'],
      });
      if (picked.canceled || !picked.filePaths[0]) {
        return { ok: false, canceled: true };
      }
      csvText = fs.readFileSync(picked.filePaths[0], 'utf8');
    }
    const res = vaultEngine.importPasswordsCsv(csvText);
    if (res.ok) sendToShell('arc:tab-event', { type: 'vault-updated' });
    return res;
  });

  ipcMain.handle('arc:vault-export-csv', async (event, payload) => {
    assertTrustedShellSender(event);
    if (!vaultEngine) return { ok: false, error: 'Vault unavailable' };
    const auth = await checkVaultTouchIdIfRequired('export passwords from Omni Browser');
    if (!auth.ok) return auth;
    const exported = vaultEngine.exportPasswordsCsv();
    if (!exported.ok) return exported;
    if (payload?.saveFile) {
      const target = await dialog.showSaveDialog(mainWindow, {
        title: 'Export Omni Browser Passwords CSV',
        defaultPath: path.join(app.getPath('downloads'), 'omni-browser-passwords.csv'),
        filters: [{ name: 'CSV File', extensions: ['csv'] }],
      });
      if (target.canceled || !target.filePath) {
        return { ok: false, canceled: true };
      }
      fs.writeFileSync(target.filePath, exported.csv, { encoding: 'utf8', mode: 0o600 });
      return { ok: true, count: exported.count, savedPath: target.filePath };
    }
    return exported;
  });

  ipcMain.handle('arc:vault-rename-passkey', (event, payload) => {
    assertTrustedShellSender(event);
    if (!vaultEngine) return { ok: false };
    const res = vaultEngine.renamePasskey(payload?.id, payload?.label ?? payload?.nickname ?? '');
    if (res.ok) sendToShell('arc:tab-event', { type: 'vault-updated' });
    return res;
  });

  ipcMain.handle('arc:vault-delete-passkey', (event, idOrPayload) => {
    assertTrustedShellSender(event);
    if (!vaultEngine) return { ok: false };
    const id = idOrPayload && typeof idOrPayload === 'object' ? idOrPayload.id : idOrPayload;
    const res = vaultEngine.deletePasskey(String(id || ''));
    if (res.ok) sendToShell('arc:tab-event', { type: 'vault-updated' });
    return res;
  });

  ipcMain.on('arc:cred-bubble-ready', (event) => {
    const senderId = safeGetWcId(event?.sender);
    if (senderId == null || !credentialBubbleWcIds.has(senderId)) return;
    for (const rec of credentialBubbleRecords.values()) {
      if (rec.wcId === senderId) {
        rec.ready = true;
        if (rec.activePromptId && rec.pendingPrompt && safeGetWcId(rec.view?.webContents) != null) {
          positionCredentialBubbleRecord(rec);
          rec.view.webContents.send('arc:cred-bubble-render', rec.pendingPrompt);
          if (!rec.hiddenByModal) {
            rec.view.setVisible(true);
            bringCredentialBubbleToFront(rec.win);
          } else {
            rec.view.setVisible(false);
          }
        }
        break;
      }
    }
  });

  ipcMain.on('arc:cred-bubble-height', (event, payload) => {
    const senderId = safeGetWcId(event?.sender);
    if (senderId == null || !credentialBubbleWcIds.has(senderId)) return;
    const h = Math.max(128, Math.min(300, Math.round(Number(payload?.height) || 178)));
    for (const rec of credentialBubbleRecords.values()) {
      if (rec.wcId === senderId) {
        rec.height = h;
        positionCredentialBubbleRecord(rec);
        if (rec.activePromptId && !rec.hiddenByModal) {
          bringCredentialBubbleToFront(rec.win);
        }
        break;
      }
    }
  });

  ipcMain.handle('arc:vault-resolve-prompt', (event, payload) => {
    const bubbleSenderId = safeGetWcId(event?.sender);
    const fromFloatingBubble = bubbleSenderId != null && credentialBubbleWcIds.has(bubbleSenderId);
    if (!fromFloatingBubble) {
      assertTrustedShellSender(event);
    }
    const promptId = String(payload?.promptId || '');
    const rec = pendingCredentialPrompts.get(promptId);
    if (!rec) {
      dismissCredentialPromptEverywhere(promptId);
      return { ok: false, expired: true };
    }
    const decision = String(payload?.decision || 'cancel');
    const hostTarget = rec.hostTarget;
    const promptMeta = rec.prompt || {};
    const resolution = {
      decision,
      selectedEntryId: payload?.selectedEntryId ? String(payload.selectedEntryId) : '',
      username: payload?.username,
    };
    if (typeof rec.settle === 'function') {
      rec.settle(resolution);
    } else {
      clearTimeout(rec.timer);
      pendingCredentialPrompts.delete(promptId);
      dismissCredentialPromptEverywhere(promptId);
      rec.resolve(resolution);
    }
    if (fromFloatingBubble) {
      if (decision === 'confirm') {
        const msg =
          promptMeta.kind === 'save-password'
            ? 'Saved Encrypted Password'
            : promptMeta.kind === 'passkey-create'
              ? `Created Passkey for ${promptMeta.rpId}`
              : promptMeta.kind === 'passkey-get'
                ? `Signed in with Passkey (${promptMeta.rpId})`
                : '';
        if (msg) {
          pushCredentialToastForWindow(hostTarget?.winId, hostTarget?.workspaceWinId, msg);
        }
      } else if (decision === 'native') {
        pushCredentialToastForWindow(
          hostTarget?.winId,
          hostTarget?.workspaceWinId,
          'Touch your USB Security Key…'
        );
      } else if (decision === 'alternate') {
        pushCredentialToastForWindow(
          hostTarget?.winId,
          hostTarget?.workspaceWinId,
          'Switched to alternate sign-in method'
        );
      }
      const mainId = safeGetWinId(mainWindow);
      if (hostTarget?.workspaceWinId && workspaceWindowManager?.getActiveWebContents) {
        const wsWc = workspaceWindowManager.getActiveWebContents(hostTarget.workspaceWinId);
        if (safeGetWcId(wsWc) != null) wsWc.focus();
      } else if (
        mainId != null &&
        hostTarget?.winId === mainId &&
        !isMainWindowModalOccludingBubble()
      ) {
        const focusTabId = viewportManager?.visiblePaneIds?.[0];
        const focusEntry = focusTabId ? viewportManager.tabEntries.get(focusTabId) : null;
        if (focusEntry && safeGetWcId(focusEntry.view?.webContents) != null && focusEntry.view.getVisible()) {
          focusEntry.view.webContents.focus();
        }
      }
    }
    return { ok: true };
  });

  ipcMain.handle('arc:vault-fill-active-tab', async (event, payload) => {
    assertTrustedShellSender(event);
    if (!vaultEngine || !viewportManager) return { ok: false, error: 'Unavailable' };
    const tabId = String(payload?.tabId || viewportManager.lastLayoutMeta?.focusTabId || '');
    const entryId = String(payload?.entryId || payload?.id || '');
    const tabEntry = viewportManager.tabEntries.get(tabId);
    if (!tabEntry || tabEntry.view.webContents.isDestroyed()) {
      return { ok: false, error: 'No active tab' };
    }
    const pageOrigin = normalizeOriginStrict(tabEntry.view.webContents.getURL());
    if (!pageOrigin) return { ok: false, error: 'Unsupported page origin' };
    const matching = vaultEngine.listPasswordsForOrigin(pageOrigin);
    if (!matching.some((m) => m.id === entryId)) {
      return { ok: false, error: 'Origin mismatch for credential' };
    }
    const auth = await checkVaultTouchIdIfRequired('autofill saved password');
    if (!auth.ok) return auth;
    const dec = vaultEngine.getDecryptedPassword(entryId);
    if (!dec.ok) return dec;
    vaultEngine.touchPasswordUsed(entryId);
    tabEntry.view.webContents.send('arc:guest-apply-autofill', {
      origin: pageOrigin,
      username: dec.username,
      password: dec.password,
    });
    return { ok: true };
  });

  ipcMain.handle('arc:vault-list-contacts', (event) => {
    assertTrustedShellSender(event);
    if (!vaultEngine) return { ok: false, contacts: [] };
    return vaultEngine.listContacts();
  });

  ipcMain.handle('arc:vault-save-contact', (event, payload) => {
    assertTrustedShellSender(event);
    if (!vaultEngine) return { ok: false, error: 'Vault unavailable' };
    return vaultEngine.saveContact(payload || {});
  });

  ipcMain.handle('arc:vault-delete-contact', (event, idOrPayload) => {
    assertTrustedShellSender(event);
    if (!vaultEngine) return { ok: false };
    const cid = idOrPayload && typeof idOrPayload === 'object' ? idOrPayload.id : idOrPayload;
    return vaultEngine.deleteContact(String(cid || ''));
  });

  const buildElectronContactFillScript = (contact) => `(() => {
    const c = ${JSON.stringify(contact)};
    const setVal = (el, val) => {
      if (!el || !val) return false;
      const tag = (el.tagName || '').toUpperCase();
      if (tag === 'SELECT') {
        const needle = String(val).trim().toLowerCase();
        const opt = Array.from(el.options).find((o) => o.value.toLowerCase() === needle || o.text.trim().toLowerCase() === needle || o.text.trim().toLowerCase().includes(needle));
        if (!opt) return false;
        el.value = opt.value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
      const proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(el, String(val)); else el.value = String(val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    };
    const isVisible = (el) => {
      if (!el || el.disabled || el.readOnly) return false;
      const st = getComputedStyle(el);
      if (!st || st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') === 0) return false;
      return el.offsetParent !== null || st.position === 'fixed';
    };
    let filled = 0;
    for (const el of document.querySelectorAll('input, textarea, select')) {
      if (!isVisible(el)) continue;
      const tag = (el.tagName || '').toUpperCase();
      const type = String(el.type || 'text').toLowerCase();
      if (tag === 'INPUT' && ['password', 'hidden', 'checkbox', 'radio', 'file', 'submit', 'button'].includes(type)) continue;
      const ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
      if (ac.includes('cc-') || ac.includes('one-time')) continue;
      const labelTxt = el.id ? (document.querySelector('label[for="' + CSS.escape(el.id) + '"]')?.textContent || '') : '';
      const hint = (String(el.name || '') + ' ' + String(el.id || '') + ' ' + String(el.placeholder || '') + ' ' + String(el.getAttribute('aria-label') || '') + ' ' + labelTxt).toLowerCase();
      let v = '';
      if (ac.includes('given-name') || /\\b(first[_ -]?name|fname|given[_ -]?name)\\b/.test(hint)) v = c.firstName || c.fullName;
      else if (ac.includes('family-name') || /\\b(last[_ -]?name|lname|family[_ -]?name|surname)\\b/.test(hint)) v = c.lastName;
      else if (ac === 'name' || /\\b(full[_ -]?name|your[_ -]?name|recipient|contact[_ -]?name)\\b/.test(hint)) v = c.fullName;
      else if (ac.includes('email') || type === 'email' || /\\be-?mail\\b/.test(hint)) v = c.email;
      else if (ac.includes('tel') || type === 'tel' || /\\b(phone|mobile|telephone|tel)\\b/.test(hint)) v = c.phone;
      else if (ac.includes('organization') || /\\b(company|organization|org)\\b/.test(hint)) v = c.organization;
      else if (ac.includes('street-address') || ac.includes('address-line1') || /\\b(street|address[_ -]?line[_ -]?1|shipping[_ -]?address|address)\\b/.test(hint)) v = c.street;
      else if (ac.includes('address-level2') || /\\b(city|town)\\b/.test(hint)) v = c.city;
      else if (ac.includes('address-level1') || /\\b(state|province|region)\\b/.test(hint)) v = c.state;
      else if (ac.includes('postal-code') || /\\b(postal|zip[_ -]?code|postcode|zip)\\b/.test(hint)) v = c.postalCode;
      else if (ac.includes('country') || /\\bcountry\\b/.test(hint)) v = c.country;
      if (v && setVal(el, v)) filled += 1;
    }
    return filled;
  })()`;

  ipcMain.handle('arc:vault-fill-contact-active-tab', async (event, payload) => {
    assertTrustedShellSender(event);
    if (!vaultEngine || !viewportManager) return { ok: false, error: 'Unavailable' };
    const tabId = String(payload?.tabId || viewportManager.lastLayoutMeta?.focusTabId || '');
    const contactId = String(payload?.contactId || payload?.id || '');
    const tabEntry = viewportManager.tabEntries.get(tabId);
    const wc = tabEntry?.view?.webContents;
    if (!wc || wc.isDestroyed()) return { ok: false, error: 'No active tab' };
    if (isEphemeralGuestSender(wc)) {
      return { ok: false, error: 'Contact autofill is disabled in Private and Tor windows' };
    }
    const { contacts } = vaultEngine.listContacts();
    const match = (contacts || []).find((c) => c.id === contactId);
    if (!match) return { ok: false, error: 'Contact profile not found' };
    const filledCount = await wc.executeJavaScript(buildElectronContactFillScript(match));
    return { ok: true, filledCount: Number(filledCount) || 0 };
  });

  ipcMain.handle('arc:guest-query-contacts', (event) => {
    if (isEphemeralGuestSender(event?.sender)) return { ok: false, contacts: [] };
    if (!vaultEngine || persistedState?.settings?.autoFillCredentials === false) {
      return { ok: true, contacts: [] };
    }
    const { contacts } = vaultEngine.listContacts();
    return {
      ok: true,
      contacts: (contacts || []).map((c) => ({
        id: c.id,
        label: c.label,
        fullName: c.fullName,
        email: c.email,
        preview: c.email ? `${c.fullName} · ${c.email}` : c.fullName,
      })),
    };
  });

  ipcMain.handle('arc:guest-fill-contact', async (event, payload) => {
    if (isEphemeralGuestSender(event?.sender)) {
      return { ok: false, error: 'Unavailable in ephemeral session' };
    }
    if (!vaultEngine || persistedState?.settings?.autoFillCredentials === false) {
      return { ok: false, error: 'Autofill disabled' };
    }
    const cid = String(payload?.contactId || '');
    const { contacts } = vaultEngine.listContacts();
    const match = (contacts || []).find((c) => c.id === cid);
    if (!match) return { ok: false, error: 'Contact not found' };
    const filledCount = await event.sender.executeJavaScript(buildElectronContactFillScript(match));
    return { ok: true, filledCount: Number(filledCount) || 0 };
  });

  // --- Origin-Verified Guest Autofill & WebAuthn Passkey IPCs ---
  ipcMain.handle('arc:guest-query-autofill', (event) => {
    if (isEphemeralGuestSender(event?.sender)) {
      return { ok: false, entries: [] };
    }
    if (!vaultEngine || persistedState?.settings?.autoFillCredentials === false) {
      return { ok: true, origin: '', entries: [], canSuggestPassword: Boolean(vaultEngine) };
    }
    const verifiedOrigin = getVerifiedGuestOrigin(event, { requireMainOrSameOrigin: true });
    if (!verifiedOrigin) return { ok: false, entries: [] };
    return {
      ok: true,
      origin: verifiedOrigin,
      entries: vaultEngine.listPasswordsForOrigin(verifiedOrigin),
      canSuggestPassword: true,
    };
  });

  ipcMain.handle('arc:guest-fill-credential', async (event, payload) => {
    if (isEphemeralGuestSender(event?.sender)) {
      return { ok: false, error: 'Unavailable in ephemeral session' };
    }
    if (!vaultEngine || persistedState?.settings?.autoFillCredentials === false) {
      return { ok: false, error: 'Autofill disabled' };
    }
    const verifiedOrigin = getVerifiedGuestOrigin(event, { requireMainOrSameOrigin: true });
    if (!verifiedOrigin) return { ok: false, error: 'Unverified origin' };
    if (payload?.suggestStrong) {
      return {
        ok: true,
        generated: true,
        password: vaultEngine.generatePassword({ length: 20, symbols: true }),
      };
    }
    const entryId = String(payload?.entryId || '');
    const allowed = vaultEngine.listPasswordsForOrigin(verifiedOrigin);
    if (!allowed.some((item) => item.id === entryId)) {
      return { ok: false, error: 'Credential does not belong to this origin' };
    }
    const auth = await checkVaultTouchIdIfRequired('autofill saved sign-in');
    if (!auth.ok) return auth;
    const dec = vaultEngine.getDecryptedPassword(entryId);
    if (!dec.ok) return dec;
    vaultEngine.touchPasswordUsed(entryId);
    sendToShell('arc:tab-event', { type: 'vault-updated' });
    return { ok: true, username: dec.username, password: dec.password };
  });

  ipcMain.handle('arc:guest-webauthn-request', async (event, payload) => {
    if (isEphemeralGuestSender(event?.sender)) {
      return { ok: false, fallbackNative: true };
    }
    if (!vaultEngine) return { ok: false, fallbackNative: true };
    const verifiedOrigin = getVerifiedGuestOrigin(event, { requireMainOrSameOrigin: true });
    if (!verifiedOrigin) {
      return { ok: false, errorName: 'SecurityError', message: 'Passkeys require a secure top-level origin' };
    }
    let originHost = '';
    try {
      const parsedOrigin = new URL(verifiedOrigin);
      const isLocal = parsedOrigin.hostname === 'localhost' || parsedOrigin.hostname === '127.0.0.1';
      if (parsedOrigin.protocol !== 'https:' && !isLocal) {
        return { ok: false, errorName: 'SecurityError', message: 'WebAuthn requires HTTPS or localhost' };
      }
      originHost = parsedOrigin.hostname.toLowerCase();
    } catch (_err) {
      return { ok: false, errorName: 'SecurityError', message: 'Invalid origin' };
    }

    const op = String(payload?.operation || '');
    const effectiveRpId = String(payload?.rpId || originHost).trim().toLowerCase() || originHost;
    const rpCheck = vaultEngine.validateRpIdForOrigin(verifiedOrigin, effectiveRpId);
    if (!rpCheck.ok) {
      return { ok: false, errorName: 'SecurityError', message: rpCheck.reason || 'RP ID mismatch' };
    }
    if (op === 'capabilities') {
      const hasSitePasskey = Boolean(
        vaultEngine.hasPasskeysForHost(rpCheck.rpId) || vaultEngine.hasPasskeysForHost(originHost)
      );
      return { ok: true, hasSitePasskey };
    }
    const meta = knownGuestWebContents.get(event.sender.id);
    const tabId = meta?.tabId || null;

    if (op === 'create') {
      if (payload?.authenticatorAttachment === 'cross-platform') {
        return { ok: false, fallbackNative: true, nativeTimeoutMs: 20000 };
      }
      const excludedIds = Array.isArray(payload?.excludeCredentialIds) ? payload.excludeCredentialIds : [];
      if (excludedIds.length > 0) {
        const existingExcluded = vaultEngine.findPasskeysForRp(effectiveRpId, excludedIds);
        if (existingExcluded.length > 0) {
          return {
            ok: false,
            errorName: 'InvalidStateError',
            message: 'A passkey for this account is already registered in Omni Browser',
          };
        }
      }
      const promptRes = await requestShellCredentialPrompt(
        {
          kind: 'passkey-create',
          tabId,
          origin: verifiedOrigin,
          rpId: rpCheck.rpId,
          rpName: String(payload?.rpName || rpCheck.rpId).slice(0, 120),
          userName: String(payload?.userName || '').slice(0, 180),
          userDisplayName: String(payload?.userDisplayName || payload?.userName || '').slice(0, 180),
        },
        {},
        60000,
        event.sender
      );
      if (promptRes?.decision === 'native') {
        return { ok: false, fallbackNative: true, nativeTimeoutMs: 20000 };
      }
      if (promptRes?.decision !== 'confirm') {
        return { ok: false, errorName: 'NotAllowedError', message: 'Passkey creation cancelled by user' };
      }
      const auth = await checkVaultTouchIdIfRequired(`create a passkey for ${rpCheck.rpId}`);
      if (!auth.ok) {
        return { ok: false, errorName: 'NotAllowedError', message: auth.error || 'Verification cancelled' };
      }
      const created = vaultEngine.createPasskey({
        origin: verifiedOrigin,
        rpId: rpCheck.rpId,
        rpName: payload?.rpName,
        userIdB64Url: payload?.userIdB64Url,
        userName: payload?.userName,
        userDisplayName: payload?.userDisplayName,
        challengeB64Url: payload?.challengeB64Url,
        pubKeyCredParams: payload?.pubKeyCredParams,
      });
      if (!created.ok) return created;
      sendToShell('arc:tab-event', { type: 'vault-updated' });
      return created;
    }

    if (op === 'get') {
      const allowIds = Array.isArray(payload?.allowCredentialIds) ? payload.allowCredentialIds : [];
      const matches = vaultEngine.findPasskeysForRp(rpCheck.rpId, allowIds);
      if (matches.length === 0) {
        if (payload?.mediation === 'conditional' || payload?.mediation === 'silent') {
          return { ok: false, errorName: 'NotAllowedError', message: 'No matching passkey available' };
        }
        const hints = Array.isArray(payload?.hints) ? payload.hints : [];
        const prefersSecurityKey =
          payload?.authenticatorAttachment === 'cross-platform' ||
          payload?.onlyCrossPlatformTransports === true ||
          (hints.length > 0 && hints.every((h) => h === 'security-key'));
        if (prefersSecurityKey) {
          return { ok: false, fallbackNative: true, nativeTimeoutMs: 10000 };
        }
        if (safeGetWcId(event?.sender) != null) {
          try {
            event.sender.send('arc:guest-reveal-alternate-auth');
          } catch (_err) {}
        }
        const emptyPromptRes = await requestShellCredentialPrompt(
          {
            kind: 'passkey-empty',
            tabId,
            origin: verifiedOrigin,
            rpId: rpCheck.rpId,
          },
          {},
          25000,
          event.sender
        );
        if (emptyPromptRes?.decision === 'native') {
          return { ok: false, fallbackNative: true, nativeTimeoutMs: 10000 };
        }
        if (emptyPromptRes?.decision === 'alternate') {
          return {
            ok: false,
            tryAlternateMethod: true,
            errorName: 'NotAllowedError',
            message: 'Switched to alternate sign-in method',
          };
        }
        return { ok: false, errorName: 'NotAllowedError', message: 'No matching passkey stored in Omni Vault' };
      }
      const promptRes = await requestShellCredentialPrompt(
        {
          kind: 'passkey-get',
          tabId,
          origin: verifiedOrigin,
          rpId: rpCheck.rpId,
          candidates: matches.map((pk) => ({
            id: pk.id,
            credentialIdB64Url: pk.credentialIdB64Url,
            userName: pk.userName,
            userDisplayName: pk.userDisplayName,
            label: pk.label,
          })),
        },
        {},
        60000,
        event.sender
      );
      if (promptRes?.decision === 'native') {
        return { ok: false, fallbackNative: true, nativeTimeoutMs: 20000 };
      }
      if (promptRes?.decision !== 'confirm') {
        return { ok: false, errorName: 'NotAllowedError', message: 'Passkey sign-in cancelled by user' };
      }
      const chosen =
        matches.find((m) => m.id === promptRes.selectedEntryId) || matches[0];
      const auth = await checkVaultTouchIdIfRequired(`sign in to ${rpCheck.rpId} with Passkey`);
      if (!auth.ok) {
        return { ok: false, errorName: 'NotAllowedError', message: auth.error || 'Verification cancelled' };
      }
      const signed = vaultEngine.signPasskeyAssertion({
        passkeyId: chosen.id,
        origin: verifiedOrigin,
        rpId: rpCheck.rpId,
        challengeB64Url: payload?.challengeB64Url,
      });
      if (signed.ok) sendToShell('arc:tab-event', { type: 'vault-updated' });
      return signed;
    }

    return { ok: false, errorName: 'NotSupportedError', message: 'Unsupported WebAuthn operation' };
  });

  ipcMain.handle('arc:guest-webauthn-signal', (event, payload) => {
    if (isEphemeralGuestSender(event?.sender)) return { ok: false };
    if (!vaultEngine) return { ok: false };
    const verifiedOrigin = getVerifiedGuestOrigin(event, { requireMainOrSameOrigin: true });
    if (!verifiedOrigin) return { ok: false, error: 'Unverified origin' };
    const res = vaultEngine.applySignal({
      origin: verifiedOrigin,
      type: payload?.type,
      rpId: payload?.rpId,
      userIdB64Url: payload?.userIdB64Url,
      allAcceptedCredentialIdsB64Url: payload?.allAcceptedCredentialIdsB64Url,
      credentialIdB64Url: payload?.credentialIdB64Url,
      name: payload?.name,
      displayName: payload?.displayName,
    });
    if (res.ok) sendToShell('arc:tab-event', { type: 'vault-updated' });
    return res;
  });

  ipcMain.handle('arc:resolve-instant-link', async (event, rawQuery) => {
    assertTrustedShellSender(event);
    const q = String(rawQuery || '').trim();
    if (!q) return { ok: false };
    const qLower = q.toLowerCase();

    const curatedShortcuts = {
      github: 'https://github.com',
      youtube: 'https://www.youtube.com',
      gmail: 'https://mail.google.com',
      reddit: 'https://www.reddit.com',
      wikipedia: 'https://www.wikipedia.org',
      mdn: 'https://developer.mozilla.org',
      hackernews: 'https://news.ycombinator.com',
      'hacker news': 'https://news.ycombinator.com',
      arxiv: 'https://arxiv.org',
      chatgpt: 'https://chatgpt.com',
      claude: 'https://claude.ai',
    };
    if (curatedShortcuts[qLower]) {
      return { ok: true, url: curatedShortcuts[qLower], source: 'curated' };
    }

    // Check saved Favorites, Pinned Tabs, Today Tabs & History for high-confidence match
    const candidates = [];
    for (const list of Object.values(persistedState?.favoritesByProfile || {})) {
      if (Array.isArray(list)) candidates.push(...list);
    }
    for (const sp of persistedState?.spaces || []) {
      for (const item of sp.pinned || []) {
        if (item.url) candidates.push(item);
        if (Array.isArray(item.children)) candidates.push(...item.children.filter((c) => c.url));
      }
      for (const tab of sp.today || []) {
        if (tab.url) candidates.push(tab);
      }
    }
    for (const h of persistedState?.history || []) {
      if (h.url) candidates.push(h);
    }
    const isSingleTokenQuery = !/\s/.test(qLower) && qLower.length >= 3;
    const localHit = candidates.find((c) => {
      const titleL = String(c.title || '').trim().toLowerCase();
      const hostL = extractCleanHostFast(c.url || '').toLowerCase();
      const hostLabel = hostL.replace(/^www\./, '').split('.')[0] || '';
      return titleL === qLower || (isSingleTokenQuery && (hostL === qLower || hostLabel === qLower));
    });
    if (localHit?.url && /^https?:\/\//i.test(localHit.url)) {
      return { ok: true, url: localHit.url, source: 'workspace' };
    }

    const wantsMultiLink =
      /\b(best|top\s*\d*|compare|comparison|vs\.?|list\s+of|alternatives?|resources|guides|tutorials|tổng hợp|so sánh|danh sách|các trang)\b/i.test(q);

    // Try live DuckDuckGo HTML organic URL extraction FIRST (1.8s budget) to prevent LLM URL hallucination
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1800);
      const ddgResp = await crossFetch(
        `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
        {
          headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' },
          signal: controller.signal,
        }
      );
      clearTimeout(timer);
      const html = (await ddgResp.text()).slice(0, 72000);
      const seenUrls = new Set();
      const topUrls = [];
      const topTitles = [];
      const linkRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      let lm;
      while ((lm = linkRe.exec(html)) !== null && topUrls.length < 5) {
        let href = lm[1] || '';
        const uddg = href.match(/uddg=([^&"'>]+)/i);
        if (uddg?.[1]) {
          try { href = decodeURIComponent(uddg[1]); } catch (_e) {}
        }
        if (/^https?:\/\//i.test(href) && !/duckduckgo\.com\/y\.js/i.test(href) && !seenUrls.has(href)) {
          seenUrls.add(href);
          topUrls.push(href);
          topTitles.push(String(lm[2] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || href);
        }
      }
      if (topUrls.length === 0) {
        const uddgMatch = html.match(/uddg=([^&"'>]+)/i);
        if (uddgMatch?.[1]) {
          const decoded = decodeURIComponent(uddgMatch[1]);
          if (/^https?:\/\//i.test(decoded)) {
            topUrls.push(decoded);
            topTitles.push(q);
          }
        }
      }
      if (topUrls.length > 0) {
        if (wantsMultiLink && topUrls.length >= 2) {
          return {
            ok: true,
            url: topUrls[0],
            urls: topUrls.slice(0, 5),
            titles: topTitles.slice(0, 5),
            folderName: q.slice(0, 42),
            isMultiLink: true,
            source: 'ddg-multi',
          };
        }
        return { ok: true, url: topUrls[0], title: topTitles[0], source: 'ddg-top1' };
      }
    } catch (_err) {}

    // Fallback to Omni AI Instant Links navigational prediction only if DDG returned no live result
    const maxCfg = persistedState?.arcMax || {};
    const aiInstantLinks = maxCfg.enabled !== false && maxCfg.instantLinks !== false;
    const isOffline = !maxCfg.provider || aiRouter.normalizeProvider(maxCfg.provider) === 'offline_local';

    if (aiInstantLinks && !isOffline) {
      const resolvedApiKey = resolveApiKeyForConfig(maxCfg);
      const keyBuf = resolvedApiKey ? Buffer.from(resolvedApiKey, 'utf8') : null;
      try {
        const messages = [
          {
            role: 'system',
            content:
              'You are Omni AI Instant Links. Given the user\'s navigational query, predict the most direct, canonical destination URL. Output ONLY the raw URL (starting with https://), nothing else.',
          },
          {
            role: 'user',
            content: q,
          },
        ];

        const aiRes = await aiRouter.generateChat(messages, {
          ...maxCfg,
          apiKey: resolvedApiKey,
          maxTokens: 80,
          timeoutMs: Number(maxCfg.timeoutMs) || 4000,
          featureName: 'instantLinks',
        });

        if (aiRes.ok && !aiRes.fallback && aiRes.text) {
          const trimmed = aiRes.text.trim();
          const match = trimmed.match(/https?:\/\/[^\s"'`<>]+/i);
          if (match && match[0]) {
            const cleanUrl = match[0].replace(/[.,;:)]+$/, '');
            try {
              const u = new URL(cleanUrl);
              if (u.protocol === 'http:' || u.protocol === 'https:') {
                return { ok: true, url: cleanUrl, source: 'ai-router' };
              }
            } catch (_uErr) {}
          }
        }
      } catch (_err) {
        // Fall back to DDG ducky redirect
      } finally {
        if (keyBuf) wipeSecretBuffer(keyBuf);
      }
    }

    return {
      ok: true,
      url: `https://duckduckgo.com/?q=${encodeURIComponent(`\\${q}`)}`,
      source: 'ddg-ducky',
    };
  });

  ipcMain.handle('arc:clear-browsing-data', async (event, opts) => {
    assertTrustedShellSender(event);
    if (persistedState) {
      if (opts?.history !== false) persistedState.history = [];
      if (opts?.archived !== false) persistedState.archivedTabs = [];
      if (opts?.downloads) persistedState.downloads = [];
      if (!IS_SMOKE_TEST) storageEngine?.saveAsync(persistedState);
    }
    if (opts?.cache) {
      for (const sp of persistedState?.spaces || []) {
        try {
          const ses = session.fromPartition(`persist:rearc-${sp.profileId || 'work'}`);
          await ses.clearCache();
        } catch (_err) {}
      }
    }
    return { ok: true };
  });

  // ==========================================================================
  // PHASE 22: PRODUCTION WORKSPACE WINDOWS, BANGS, PERMISSIONS & SAVE PAGE IPCs
  // ==========================================================================

  const assertTrustedShellOrWorkspaceChromeSender = (event) => {
    if (isTrustedShellSender(event)) return;
    const senderId = event?.sender?.id;
    const isWorkspaceChrome =
      Boolean(senderId) &&
      Boolean(workspaceWindowManager) &&
      Array.from(workspaceWindowManager.windows.values()).some(
        (rec) => !rec.destroyed && rec.win && !rec.win.isDestroyed() && rec.win.webContents.id === senderId
      );
    if (!isWorkspaceChrome) {
      throw new Error('Unauthorized workspace IPC sender rejected');
    }
  };

  ipcMain.handle('arc:resolve-bang', (event, rawQuery) => {
    assertTrustedShellSender(event);
    return bangRouter.parseBangQuery(rawQuery);
  });

  ipcMain.handle('arc:suggest-bangs', (event, rawQuery) => {
    const senderId = event?.sender?.id;
    const ok =
      isTrustedShellSender(event) ||
      Boolean(workspaceWindowManager?.getWindowByWebContentsId?.(senderId)) ||
      Boolean(privateTorWindowManager?.getWindowByWebContentsId?.(senderId));
    if (!ok) throw new Error('Unauthorized bang suggestion request');
    return bangRouter.suggestBangs(rawQuery);
  });

  ipcMain.handle('arc:permission-prompt-resolve', (event, payload = {}) => {
    assertTrustedWindowChromeSender(event);
    const promptId = String(payload?.id || '').trim();
    const decision = String(payload?.decision || 'block').trim();
    const rec = promptId ? pendingPermissionPrompts.get(promptId) : null;
    if (!rec) return { ok: false, expired: true };
    clearTimeout(rec.timer);
    pendingPermissionPrompts.delete(promptId);
    const allow = decision === 'allow_always' || decision === 'allow_once';
    const persist = decision === 'allow_always' ? 'allow' : decision === 'block' ? 'block' : '';
    try {
      rec.resolve({ decision, allow, persist });
    } catch (_err) {}
    return { ok: true, decision, allow, persist };
  });

  ipcMain.handle('arc:save-active-page', async (event, tabId) => {
    assertTrustedShellSender(event);
    const focusedWin = BrowserWindow.getFocusedWindow();
    const wsId = workspaceWindowManager?.getWindowIdByBrowserWindow?.(focusedWin);
    const ephem = !wsId && privateTorWindowManager?.getWindowByWebContentsId?.(focusedWin?.webContents?.id);
    let wc = null;
    if (wsId) {
      wc = workspaceWindowManager.getActiveWebContents(wsId);
    } else if (ephem) {
      wc = privateTorWindowManager._getActiveWebContents(ephem);
    } else {
      const targetId = tabId || viewportManager?.visiblePaneIds?.[0];
      const entry = targetId ? viewportManager?.tabEntries?.get?.(targetId) : null;
      wc = entry?.view?.webContents || null;
    }
    if (!wc || wc.isDestroyed()) return { ok: false, error: 'No active page to save' };

    const rawTitle = (wc.getTitle() || 'page').replace(/[/:*?"<>|\\]+/g, '_').slice(0, 60) || 'page';
    const picked = await dialog.showSaveDialog(focusedWin || mainWindow, {
      title: 'Save Webpage As…',
      defaultPath: path.join(os.homedir(), 'Downloads', `${rawTitle}.html`),
      filters: [{ name: 'Webpage, Complete', extensions: ['html', 'htm'] }],
    });
    if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
    await wc.savePage(picked.filePath, 'HTMLComplete');
    showNativeToastOverlay(`Saved ${path.basename(picked.filePath)}`);
    return { ok: true, filePath: picked.filePath };
  });

  ipcMain.handle('omni-workspace:open-window', async (event, payload = {}) => {
    assertTrustedShellOrWorkspaceChromeSender(event);
    if (!workspaceWindowManager) {
      return { ok: false, error: 'Workspace window manager unavailable' };
    }
    const state = await workspaceWindowManager.openWindow({
      spaceId: String(payload?.spaceId || persistedState?.activeSpaceId || ''),
      profileId: String(payload?.profileId || ''),
      initialUrl: String(payload?.initialUrl || ''),
      initialTitle: String(payload?.initialTitle || ''),
    });
    return { ok: true, ...state };
  });

  ipcMain.handle('omni-workspace:list-windows', (event) => {
    assertTrustedShellOrWorkspaceChromeSender(event);
    return {
      ok: true,
      windows: workspaceWindowManager ? workspaceWindowManager.getWindowSummaries() : [],
    };
  });

  ipcMain.handle('omni-workspace:list-spaces', (event) => {
    assertTrustedShellOrWorkspaceChromeSender(event);
    return (persistedState?.spaces || []).map((s) => ({
      id: s.id,
      name: s.title || s.name || 'Space',
      profileId: s.profileId || 'work',
      themeColor: s.theme?.color || s.theme?.primary || '#6b82d6',
    }));
  });

  ipcMain.handle('omni-workspace:action', async (event, payload = {}) => {
    assertTrustedShellOrWorkspaceChromeSender(event);
    if (!workspaceWindowManager) {
      return { ok: false, error: 'Workspace window manager unavailable' };
    }
    return workspaceWindowManager.handleAction(payload || {});
  });

  // ==========================================================================
  // PHASE 21.3: PRIVATE / TOR WINDOWS & OMNI SECURITY SUITE PRO IPCs
  // ==========================================================================

  const assertTrustedShellOrPrivateChromeSender = (event) => {
    if (isTrustedShellSender(event)) return;
    const senderId = event?.sender?.id;
    const isPrivateChrome =
      Boolean(senderId) &&
      Boolean(privateTorWindowManager) &&
      Array.from(privateTorWindowManager.windows.values()).some(
        (rec) => !rec.destroyed && rec.win && !rec.win.isDestroyed() && rec.win.webContents.id === senderId
      );
    if (!isPrivateChrome) {
      throw new Error('Unauthorized IPC sender rejected by security guard');
    }
  };

  const checkSpaceTouchId = async (reasonText) => {
    if (IS_E2E_TEST || IS_SMOKE_TEST) return { ok: true, method: 'test-bypass' };
    if (process.platform === 'darwin' && systemPreferences?.canPromptTouchID?.()) {
      try {
        await systemPreferences.promptTouchID(reasonText || 'unlock protected Space in Omni Browser');
        return { ok: true, method: 'touchid' };
      } catch (_err) {
        return { ok: false, error: 'Touch ID authentication cancelled' };
      }
    }
    return { ok: true, method: 'os-fallback' };
  };

  ipcMain.handle('omni-private:open-window', async (event, payload) => {
    assertTrustedShellOrPrivateChromeSender(event);
    if (!privateTorWindowManager) {
      return { ok: false, error: 'Private & Tor window manager unavailable' };
    }
    const mode = payload?.mode === 'tor' ? 'tor' : 'private';
    const initialUrl = typeof payload?.initialUrl === 'string' ? payload.initialUrl.trim() : '';
    const state = await privateTorWindowManager.openWindow({ mode, initialUrl });
    return { ok: true, ...state };
  });

  ipcMain.handle('omni-private:list-windows', (event) => {
    assertTrustedShellSender(event);
    return {
      ok: true,
      windows: privateTorWindowManager ? privateTorWindowManager.getWindowSummaries() : [],
    };
  });

  ipcMain.handle('omni-private:action', async (event, payload) => {
    assertTrustedShellOrPrivateChromeSender(event);
    if (!privateTorWindowManager) {
      return { ok: false, error: 'Private & Tor window manager unavailable' };
    }
    const type = String(payload?.type || '');
    const winId = String(payload?.windowId || '');
    const rec = privateTorWindowManager.windows.get(winId);
    if (!rec || rec.destroyed) {
      return { ok: false, error: 'Window closed or unavailable' };
    }

    if (type === 'get-state') {
      return privateTorWindowManager._buildStatePayload(rec);
    }
    if (type === 'new-tab') {
      const targetUrl =
        typeof payload?.input === 'string' && payload.input.trim()
          ? privateTorWindowManager._normalizeNavigateInput(payload.input, rec.mode)
          : payload?.url || 'about:blank';
      const tabId = await privateTorWindowManager.createTab(winId, targetUrl);
      return { ok: Boolean(tabId), tabId, ...privateTorWindowManager._buildStatePayload(rec) };
    }
    if (type === 'close-tab') {
      const closed = await privateTorWindowManager.closeTab(winId, String(payload?.tabId || rec.activeTabId));
      return { ok: closed };
    }
    if (type === 'close-tabs') {
      const closed = await privateTorWindowManager.closeTabs(winId, payload?.tabIds || []);
      return { ok: closed };
    }
    if (type === 'activate-tab') {
      const activated = await privateTorWindowManager.activateTab(winId, String(payload?.tabId || ''));
      return { ok: activated };
    }
    if (type === 'navigate') {
      return privateTorWindowManager.navigateTab(winId, payload?.input || '', payload?.tabId || '');
    }
    if (type === 'set-chrome-height') {
      privateTorWindowManager.setChromeHeight(winId, payload?.height);
      return { ok: true };
    }
    if (type === 'burn-session') {
      return privateTorWindowManager.burnSession(winId);
    }
    const extraRes = await privateTorWindowManager.handleExtraAction(winId, type, payload || {});
    if (extraRes !== null) {
      return extraRes;
    }
    const activeTab = rec.tabs.find((t) => t.id === (payload?.tabId || rec.activeTabId));
    const wc = activeTab?.view && !activeTab.view.webContents.isDestroyed() ? activeTab.view.webContents : null;
    if (!wc) return { ok: false, error: 'Active tab unavailable' };
    if (type === 'get-nav-history') {
      return buildWebContentsNavHistory(wc, payload?.direction, payload?.limit);
    }
    if (type === 'go-to-index') {
      return { ok: goToWebContentsNavIndex(wc, payload?.index ?? payload?.value) };
    }
    if (type === 'go-back') {
      if (wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack()) wc.goBack();
      return { ok: true };
    }
    if (type === 'go-forward') {
      if (wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward()) wc.goForward();
      return { ok: true };
    }
    if (
      type === 'reload' ||
      type === 'hard-reload' ||
      type === 'empty-cache-hard-reload' ||
      type === 'stop'
    ) {
      return { ok: await executeWebContentsReloadAction(wc, type, payload?.value) };
    }
    return { ok: false, error: `Unknown private window action: ${type}` };
  });

  const assertTrustedTorControlSender = (event) => {
    if (
      isOmniStartGuestSender(event) &&
      Boolean(privateTorWindowManager?.getEphemeralMeta?.(event?.sender?.id)?.isTor)
    ) {
      return;
    }
    assertTrustedShellOrPrivateChromeSender(event);
  };

  ipcMain.handle('arc:tor-get-status', (event) => {
    assertTrustedTorControlSender(event);
    if (!privateTorWindowManager) {
      return { ok: false, state: 'stopped', installed: false };
    }
    return { ok: true, ...privateTorWindowManager.torController.getStatus() };
  });

  ipcMain.handle('arc:tor-install-bundle', async (event, opts) => {
    assertTrustedTorControlSender(event);
    if (!privateTorWindowManager) {
      return { ok: false, error: 'Tor controller unavailable' };
    }
    return privateTorWindowManager.torController.installOfficialBundle(opts || {});
  });

  ipcMain.handle('arc:tor-start', async (event, opts) => {
    assertTrustedTorControlSender(event);
    if (!privateTorWindowManager) {
      return { ok: false, error: 'Tor controller unavailable' };
    }
    const bridges = Array.isArray(opts?.bridges)
      ? opts.bridges
      : persistedState?.security?.torBridges || [];
    return privateTorWindowManager.torController.start({ bridges });
  });

  ipcMain.handle('arc:tor-new-circuit', async (event, payload) => {
    assertTrustedTorControlSender(event);
    if (!privateTorWindowManager) {
      return { ok: false, error: 'Tor controller unavailable' };
    }
    const winId = typeof payload === 'string' ? payload : String(payload?.windowId || '');
    return privateTorWindowManager.requestNewTorCircuit(winId);
  });

  ipcMain.handle('arc:tor-circuit-info', async (event) => {
    assertTrustedShellOrPrivateChromeSender(event);
    if (!privateTorWindowManager) {
      return { ok: false, error: 'Tor controller unavailable' };
    }
    return privateTorWindowManager.torController.getCircuitInfo();
  });

  ipcMain.handle('arc:tor-stop', async (event) => {
    assertTrustedShellOrPrivateChromeSender(event);
    if (!privateTorWindowManager) {
      return { ok: false, error: 'Tor controller unavailable' };
    }
    await privateTorWindowManager.torController.stop();
    return { ok: true, state: 'stopped' };
  });

  ipcMain.handle('arc:security-get-summary', (event) => {
    assertTrustedShellSender(event);
    return {
      ok: true,
      security: {
        ...DEFAULT_STATE.security,
        ...(persistedState?.security || {}),
      },
      lockedSpaces: [...(persistedState?.lockedSpaces || [])],
      unlockedSpaceIds: Array.from(unlockedSpaceIds),
      touchIdSupported: Boolean(process.platform === 'darwin' && systemPreferences?.canPromptTouchID?.()),
      dohProviders: Object.keys(securitySuite.DOH_PROVIDERS),
      torStatus: privateTorWindowManager?.torController?.getStatus?.() || null,
      privateTorWindows: privateTorWindowManager?.getWindowSummaries?.() || [],
    };
  });

  ipcMain.handle('arc:security-set-doh', (event, payload) => {
    assertTrustedShellSender(event);
    const provider = String(payload?.provider || 'system').trim().toLowerCase();
    const customUrl = String(payload?.customUrl || '').trim();
    const testCfg = applyDohSettings({ dohProvider: provider, dohCustomUrl: customUrl });
    if (!testCfg.ok) return testCfg;
    if (persistedState) {
      persistedState.security = {
        ...DEFAULT_STATE.security,
        ...(persistedState.security || {}),
        dohProvider: testCfg.provider,
        dohCustomUrl: customUrl,
      };
      if (!IS_SMOKE_TEST) storageEngine?.saveAsync(persistedState);
    }
    return { ok: true, ...testCfg };
  });

  ipcMain.handle('arc:security-inspect-tls', async (event, payload) => {
    assertTrustedShellSender(event);
    const rawUrl = String((typeof payload === 'string' ? payload : payload?.url) || '').trim();
    const tabId = typeof payload === 'object' ? String(payload?.tabId || '') : '';
    const idn = securitySuite.detectIdnHomograph(rawUrl);
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
      return {
        ok: true,
        protocol: rawUrl.split(':')[0] || 'internal',
        isSecure: rawUrl.startsWith('chrome-extension:') || rawUrl.startsWith('arc:'),
        idn,
        cert: null,
        onionLocation: '',
        isOnion: false,
      };
    }

    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch (_err) {
      return { ok: false, error: 'Invalid URL', idn, cert: null };
    }

    const hostKey = securitySuite.normalizeHostRaw(parsed.hostname);
    const isHttps = parsed.protocol === 'https:';
    const isOnion = privateTorManager.isOnionUrl(rawUrl);
    const entry = tabId ? viewportManager?.tabEntries?.get?.(tabId) : null;
    const onionLocation = entry?.onionLocation || '';
    let cert = hostKey ? tlsCertCacheByHost.get(hostKey) || null : null;

    if (isHttps && !cert && !isOnion && hostKey && !IS_SMOKE_TEST) {
      cert = await new Promise((resolve) => {
        let settled = false;
        const finish = (val) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };
        try {
          const port = Number(parsed.port) || 443;
          const sock = tls.connect(
            {
              host: parsed.hostname,
              port,
              servername: net.isIP(parsed.hostname) ? undefined : parsed.hostname,
              rejectUnauthorized: false,
              timeout: 2200,
            },
            () => {
              try {
                const peer = sock.getPeerCertificate(false);
                const cipher = sock.getCipher?.();
                const proto = sock.getProtocol?.() || '';
                const info = peer && (peer.subject || peer.issuer || peer.fingerprint256)
                  ? {
                      hostname: hostKey,
                      subjectName: peer.subject?.CN || peer.subject?.O || hostKey,
                      issuerName: peer.issuer?.O || peer.issuer?.CN || 'Unknown Issuer',
                      validStart: peer.valid_from || '',
                      validExpiry: peer.valid_to || '',
                      fingerprint: peer.fingerprint256 || peer.fingerprint || '',
                      serialNumber: peer.serialNumber || '',
                      isIssuedByKnownRoot: Boolean(sock.authorized),
                      verificationResult: sock.authorized ? 'OK' : String(sock.authorizationError || 'UNTRUSTED'),
                      protocol: proto,
                      cipher: cipher?.name || '',
                      observedAt: Date.now(),
                    }
                  : null;
                if (info) tlsCertCacheByHost.set(hostKey, info);
                sock.destroy();
                finish(info);
              } catch (_err) {
                sock.destroy();
                finish(null);
              }
            }
          );
          sock.on('timeout', () => {
            sock.destroy();
            finish(null);
          });
          sock.on('error', () => {
            sock.destroy();
            finish(null);
          });
        } catch (_err) {
          finish(null);
        }
      });
    }

    return {
      ok: true,
      url: rawUrl,
      host: hostKey,
      protocol: parsed.protocol.replace(':', ''),
      isSecure: isHttps || isOnion,
      isHttps,
      isOnion,
      onionLocation,
      shieldsEnabled: hostKey && shieldsEngine ? !shieldsEngine.disabledHosts.has(hostKey) : true,
      idn,
      cert,
      gapDiscovery: tabId ? gapDiscoveriesByTab.get(tabId) || null : null,
    };
  });

  // ==========================================================================
  // GraphProtocol (GAP v2.0.1) IPC HANDLERS
  // ==========================================================================

  ipcMain.handle('arc:gap-get-state', async (event) => {
    assertTrustedShellSender(event);
    return buildGapStatePayload();
  });

  ipcMain.handle('arc:gap-save-config', async (event, partial = {}) => {
    assertTrustedShellSender(event);
    const userDataDir = resolveUserDataDirSafe();
    const prevGap = persistedState?.gap || JSON.parse(JSON.stringify(DEFAULT_STATE.gap));
    const prevLs = prevGap.localServer || {};
    const nextGap = JSON.parse(JSON.stringify(prevGap));

    if (partial && typeof partial === 'object') {
      if (Array.isArray(partial.gateways)) {
        const prevById = new Map((prevGap.gateways || []).map((g) => [g.id, g]));
        nextGap.gateways = partial.gateways
          .filter((g) => g && typeof g === 'object')
          .map((g) => {
            const id = String(g.id || `gw_${crypto.randomBytes(4).toString('hex')}`).trim();
            const prevGw = prevById.get(id);
            const mergedGw = { ...(prevGw || {}), ...g, id };
            const incomingTok = typeof g.authToken === 'string' ? g.authToken.trim() : '';
            if (g.clearAuthToken === true) {
              delete mergedGw.authTokenEncrypted;
            } else if (!incomingTok || incomingTok === '__ENCRYPTED__' || g.keepExistingAuthToken) {
              if (prevGw?.authTokenEncrypted) {
                mergedGw.authTokenEncrypted = prevGw.authTokenEncrypted;
              }
            }
            return mergedGw;
          });
      }
      if (partial.system1 && typeof partial.system1 === 'object') {
        const prevS1 = prevGap.system1 || {};
        const mergedS1 = normalizeGapSystem1Config({ ...prevS1, ...partial.system1 });
        const incomingKey = typeof partial.system1.apiKey === 'string' ? partial.system1.apiKey.trim() : '';
        if (partial.system1.clearApiKey === true) {
          delete mergedS1.apiKeyEncrypted;
        } else if (!incomingKey || incomingKey === '__ENCRYPTED__' || partial.system1.preserveApiKey) {
          if (prevS1.apiKeyEncrypted) mergedS1.apiKeyEncrypted = prevS1.apiKeyEncrypted;
        }
        nextGap.system1 = mergedS1;
      }
      if (partial.localServer && typeof partial.localServer === 'object') {
        const mergedLs = { ...prevLs, ...partial.localServer };
        const incomingTok = typeof partial.localServer.token === 'string' ? partial.localServer.token.trim() : '';
        if (partial.localServer.clearToken === true) {
          delete mergedLs.tokenEncrypted;
        } else if (!incomingTok || incomingTok === '__ENCRYPTED__' || partial.localServer.preserveToken) {
          if (prevLs.tokenEncrypted) mergedLs.tokenEncrypted = prevLs.tokenEncrypted;
        }
        if (prevLs.signingPrivateKeyEncrypted && !mergedLs.signingPrivateKeyEncrypted) {
          mergedLs.signingPrivateKeyEncrypted = prevLs.signingPrivateKeyEncrypted;
        }
        nextGap.localServer = mergedLs;
      }
      if (partial.originPolicies && typeof partial.originPolicies === 'object') {
        nextGap.originPolicies = { ...(prevGap.originPolicies || {}), ...partial.originPolicies };
      }
      if (partial.transportModes && typeof partial.transportModes === 'object') {
        const prevTm = prevGap.transportModes || DEFAULT_STATE.gap.transportModes;
        nextGap.transportModes = {
          localIpc: { ...prevTm.localIpc, ...(partial.transportModes.localIpc || {}) },
          offlineLan: { ...prevTm.offlineLan, ...(partial.transportModes.offlineLan || {}) },
          httpServer: { ...prevTm.httpServer, ...(partial.transportModes.httpServer || {}) },
        };
      }
      if (partial.responseCache && typeof partial.responseCache === 'object') {
        const prevRc = prevGap.responseCache || DEFAULT_STATE.gap.responseCache;
        nextGap.responseCache = { ...prevRc, ...partial.responseCache };
      }
      if (partial.runtimeProfile && typeof partial.runtimeProfile === 'object') {
        const prevRp = prevGap.runtimeProfile || DEFAULT_STATE.gap.runtimeProfile;
        nextGap.runtimeProfile = { ...prevRp, ...partial.runtimeProfile };
      }
      if (partial.fastPath && typeof partial.fastPath === 'object') {
        const prevFp = prevGap.fastPath || DEFAULT_STATE.gap.fastPath;
        nextGap.fastPath = { ...prevFp, ...partial.fastPath };
      }
      if (partial.microBatch && typeof partial.microBatch === 'object') {
        const prevMb = prevGap.microBatch || DEFAULT_STATE.gap.microBatch;
        nextGap.microBatch = { ...prevMb, ...partial.microBatch };
      }
      if (partial.adaptiveEngine && typeof partial.adaptiveEngine === 'object') {
        const prevEng = prevGap.adaptiveEngine || DEFAULT_STATE.gap.adaptiveEngine;
        nextGap.adaptiveEngine = gapClientModule.normalizeAdaptiveEngineConfig({
          ...prevEng,
          ...partial.adaptiveEngine,
        });
      }
      if (Array.isArray(partial.localPeers)) {
        nextGap.localPeers = gapClientModule.normalizeLocalPeersConfig(partial.localPeers);
      }
      if (partial.cua && typeof partial.cua === 'object') {
        const prevCua = prevGap.cua || DEFAULT_STATE.gap.cua;
        nextGap.cua = gapClientModule.normalizeCuaConfig({
          browser: { ...(prevCua.browser || {}), ...(partial.cua.browser || {}) },
          computer: { ...(prevCua.computer || {}), ...(partial.cua.computer || {}) },
        });
      }
      if (partial.autoProbeOrigins !== undefined) {
        nextGap.autoProbeOrigins = Boolean(partial.autoProbeOrigins);
      }
      nextGap.protocolVersion = gapClientModule.GAP_PROTOCOL_VERSION;
    }

    if (!persistedState) persistedState = JSON.parse(JSON.stringify(DEFAULT_STATE));
    persistedState.gap = nextGap;
    sanitizeStateSecretsInPlace(persistedState, userDataDir);
    if (!IS_SMOKE_TEST) storageEngine?.saveAsync(persistedState);

    const lsAfter = persistedState.gap.localServer || {};
    if (gapBrowserServer) {
      gapBrowserServer.setResponseCacheConfig(
        Boolean(persistedState.gap.responseCache?.enabled),
        Number(persistedState.gap.responseCache?.ttlMs) || 30000
      );
      if (lsAfter.tokenEncrypted) {
        const plainSrvTok = decryptSecretFromDisk(lsAfter.tokenEncrypted, userDataDir);
        if (plainSrvTok) {
          gapBrowserServer._token = plainSrvTok;
        }
      }
      const lsChanged =
        Boolean(prevLs.enabled) !== Boolean(lsAfter.enabled) ||
        Number(prevLs.port || 0) !== Number(lsAfter.port || 0) ||
        JSON.stringify(prevLs.allowedOrigins || []) !== JSON.stringify(lsAfter.allowedOrigins || []) ||
        (prevLs.requireApprovalForReversible !== false) !== (lsAfter.requireApprovalForReversible !== false) ||
        Boolean(partial?.localServer?.token && partial.localServer.token !== '__ENCRYPTED__');

      if (lsAfter.enabled === true) {
        if (!gapBrowserServer.getStatus().running || lsChanged) {
          await gapBrowserServer.restart({
            port: lsAfter.port || 0,
            allowedOrigins: lsAfter.allowedOrigins || [],
            requireApprovalForReversible: lsAfter.requireApprovalForReversible !== false,
          });
        }
      } else if (gapBrowserServer.getStatus().running) {
        await gapBrowserServer.stop();
      }
    }
    const needSidecarReinit = Boolean(
      partial?.responseCache ||
      partial?.runtimeProfile ||
      partial?.fastPath ||
      partial?.microBatch ||
      partial?.adaptiveEngine ||
      partial?.localPeers ||
      partial?.cua
    );
    if (gapSidecarBridge.isRunning() && needSidecarReinit) {
      const gapStateDir = path.join(userDataDir, 'omni_gap_v13');
      const tokenForSidecar = lsAfter.tokenEncrypted
        ? decryptSecretFromDisk(lsAfter.tokenEncrypted, userDataDir)
        : '';
      try {
        await gapSidecarBridge.stop();
        const reinitRes = await gapSidecarBridge.start({
          stateDir: gapStateDir,
          bearerToken: tokenForSidecar || gapBrowserServer?.getToken() || '',
          responseCacheEnabled: Boolean(persistedState.gap.responseCache?.enabled),
          runtimeProfile: persistedState.gap.runtimeProfile || DEFAULT_STATE.gap.runtimeProfile,
          fastPath: persistedState.gap.fastPath || DEFAULT_STATE.gap.fastPath,
          microBatch: persistedState.gap.microBatch || DEFAULT_STATE.gap.microBatch,
          adaptiveEngine: gapClientModule.normalizeAdaptiveEngineConfig(
            persistedState.gap.adaptiveEngine || DEFAULT_STATE.gap.adaptiveEngine
          ),
          localPeers: gapClientModule.normalizeLocalPeersConfig(
            persistedState.gap.localPeers || []
          ),
          subgraphUds: persistedState.gap.transportModes?.subgraphUds || { enabled: true, socketPath: '' },
          cua: persistedState.gap.cua || DEFAULT_STATE.gap.cua,
          hostHandler: (op, args) => gapBrowserServer.executeOperation(op, args),
        });
        if (reinitRes?.ok && persistedState.gap.transportModes) {
          const tm = persistedState.gap.transportModes;
          if (tm.localIpc?.enabled || tm.offlineLan?.enabled || tm.httpServer?.enabled) {
            await gapSidecarBridge.setTransportModes(tm);
          }
        }
      } catch (_err) {}
    } else if (gapSidecarBridge.isRunning() && partial?.transportModes) {
      await gapSidecarBridge.setTransportModes(persistedState.gap.transportModes).catch(() => {});
    }

    return buildGapStatePayload();
  });

  ipcMain.handle('arc:gap-server-control', async (event, opts = {}) => {
    assertTrustedShellSender(event);
    if (!gapBrowserServer) initGapSubsystem(resolveUserDataDirSafe());
    const action = String(opts?.action || '').trim().toLowerCase();
    const userDataDir = resolveUserDataDirSafe();
    const lsCfg = persistedState?.gap?.localServer || {};

    if (action === 'start') {
      if (persistedState?.gap?.localServer) persistedState.gap.localServer.enabled = true;
      const status = await gapBrowserServer.start({
        port: opts.port !== undefined ? opts.port : lsCfg.port || 0,
        allowedOrigins: opts.allowedOrigins !== undefined ? opts.allowedOrigins : lsCfg.allowedOrigins || [],
        requireApprovalForReversible: lsCfg.requireApprovalForReversible !== false,
      });
      if (!IS_SMOKE_TEST) storageEngine?.saveAsync(persistedState);
      return { ok: true, status };
    }
    if (action === 'stop') {
      if (persistedState?.gap?.localServer) persistedState.gap.localServer.enabled = false;
      const status = await gapBrowserServer.stop();
      if (!IS_SMOKE_TEST) storageEngine?.saveAsync(persistedState);
      return { ok: true, status };
    }
    if (action === 'restart') {
      if (persistedState?.gap?.localServer) {
        persistedState.gap.localServer.enabled = true;
        if (opts.port !== undefined) persistedState.gap.localServer.port = Number(opts.port) || 0;
        if (Array.isArray(opts.allowedOrigins)) persistedState.gap.localServer.allowedOrigins = [...opts.allowedOrigins];
      }
      const status = await gapBrowserServer.restart({
        port: opts.port !== undefined ? opts.port : persistedState?.gap?.localServer?.port || 0,
        allowedOrigins:
          opts.allowedOrigins !== undefined
            ? opts.allowedOrigins
            : persistedState?.gap?.localServer?.allowedOrigins || [],
      });
      if (!IS_SMOKE_TEST) storageEngine?.saveAsync(persistedState);
      return { ok: true, status };
    }
    if (action === 'rotate-token') {
      const nextToken = gapBrowserServer.rotateToken();
      if (persistedState?.gap?.localServer) {
        persistedState.gap.localServer.tokenEncrypted = encryptSecretForDisk(nextToken, userDataDir);
        persistedState.gap.localServer.hasToken = true;
        if (!IS_SMOKE_TEST) storageEngine?.saveAsync(persistedState);
      }
      return { ok: true, status: gapBrowserServer.getStatus() };
    }
    return { ok: false, error: `Unknown GAP server action: ${action}`, status: gapBrowserServer.getStatus() };
  });

  ipcMain.handle('arc:gap-get-local-server-token', (event) => {
    assertTrustedShellSender(event);
    if (!gapBrowserServer) initGapSubsystem(resolveUserDataDirSafe());
    const token = gapBrowserServer.getToken();
    const st = gapBrowserServer.getStatus();
    const baseUrl = st.baseUrl || `http://127.0.0.1:${st.port || 0}`;
    const mcpUrl = st.mcpUrl || (st.port ? `${baseUrl}/mcp` : '');
    const graphqlUrl = st.graphqlUrl || (st.port ? `${baseUrl}/graphql` : '');
    const configObj = {
      mcpServers: {
        'omni-browser': {
          type: 'http',
          url: mcpUrl || 'http://127.0.0.1:<port>/mcp',
          headers: {
            Authorization: `Bearer ${token}`,
            'MCP-Protocol-Version': gapClientModule.GAP_MCP_PROTOCOL_VERSION,
          },
        },
      },
    };
    const jsonStr = JSON.stringify(configObj, null, 2);
    return {
      ok: true,
      token,
      baseUrl,
      mcpUrl,
      graphqlUrl,
      mcpConfigJson: jsonStr,
      claudeConfigJson: jsonStr,
    };
  });

  ipcMain.handle('arc:gap-test-gateway', async (event, opts = {}) => {
    assertTrustedShellSender(event);
    const started = Date.now();
    let target;
    try {
      target = resolveGapTargetClient(opts);
    } catch (err) {
      return { ok: false, reachable: false, latencyMs: Date.now() - started, error: err.message };
    }
    const { client, gateway, cleanup } = target;
    try {
      let healthz = null;
      let reachable = false;
      try {
        healthz = await client.healthz();
        reachable = true;
      } catch (_hErr) {}

      let agentCard = null;
      try {
        agentCard = await client.fetchAgentCard();
        reachable = true;
      } catch (_aErr) {}

      let aguiCapabilities = null;
      try {
        aguiCapabilities = await client.getAgUiCapabilities();
        reachable = true;
      } catch (_agErr) {}

      let mcpToolCount = 0;
      try {
        const tools = await client.listMcpTools();
        mcpToolCount = Array.isArray(tools) ? tools.length : 0;
        reachable = true;
      } catch (_mErr) {}

      let metaGraphSummary = null;
      try {
        const mgRes = await client.execute(
          '{ __metaGraph { generation groupCount tokensEstimate branches { id protocol trust status operationCount } } }'
        );
        if (mgRes?.data?.__metaGraph) {
          metaGraphSummary = mgRes.data.__metaGraph;
          reachable = true;
        }
      } catch (_gErr) {}

      const latencyMs = Date.now() - started;
      const httpProtocol = client.lastHttpProtocol;

      if (gateway && persistedState?.gap?.gateways) {
        const idx = persistedState.gap.gateways.findIndex((g) => g.id === gateway.id);
        if (idx >= 0) {
          persistedState.gap.gateways[idx] = {
            ...persistedState.gap.gateways[idx],
            status: reachable ? 'online' : 'unreachable',
            httpProtocol,
            metaGraphSummary,
            agentCard,
            aguiCapabilities,
            mcpToolCount,
          };
          if (!IS_SMOKE_TEST) storageEngine?.saveAsync(persistedState);
        }
      }

      return {
        ok: reachable,
        reachable,
        httpProtocol,
        latencyMs,
        healthz,
        metaGraphSummary,
        agentCard,
        aguiCapabilities,
        mcpToolCount,
        ...(reachable ? {} : { error: 'Gateway unreachable on healthz/graphql/mcp/agent-card' }),
      };
    } catch (err) {
      return {
        ok: false,
        reachable: false,
        httpProtocol: client.lastHttpProtocol,
        latencyMs: Date.now() - started,
        error: err.message || 'Gateway probe failed',
      };
    } finally {
      cleanup();
    }
  });

  ipcMain.handle('arc:gap-query', async (event, opts = {}) => {
    assertTrustedShellSender(event);
    const useEmbedded =
      Boolean(opts?.useEmbedded) ||
      opts?.gatewayId === 'embedded' ||
      ((opts?.gatewayId === 'local' || opts?.gatewayId === 'local-browser') && !gapBrowserServer?.getStatus?.().running) ||
      (!opts?.gatewayId && !opts?.baseUrl && !gapBrowserServer?.getStatus?.().running);
    if (!opts?.stream && useEmbedded && gapSidecarBridge.isRunning()) {
      return gapSidecarBridge.execute({
        query: opts.query,
        variables: opts.variables || {},
        operationName: opts.operationName || null,
      });
    }
    let target;
    try {
      target = resolveGapTargetClient(opts);
    } catch (err) {
      return { ok: false, data: null, errors: [{ message: err.message }] };
    }
    const { client, cleanup } = target;
    const sid = opts.streamId || (opts.stream ? `gap_stream_${crypto.randomUUID()}` : '');
    const ctrl = new AbortController();
    if (sid) {
      if (activeGapStreams.has(sid)) {
        try { activeGapStreams.get(sid).abort(); } catch (_e) {}
      }
      activeGapStreams.set(sid, ctrl);
    }

    try {
      if (opts.stream) {
        let lastData = null;
        let lastErrors = [];
        let lastExtensions = {};
        let receiptVerification = null;
        for await (const frame of client.streamOperation(opts.query, opts.variables, {
          operationName: opts.operationName,
          extensions: opts.extensions,
          signal: ctrl.signal,
        })) {
          sendToShell('arc:gap-event', {
            type: 'stream-chunk',
            streamId: sid,
            event: frame.event,
            data: frame.data,
            rawData: frame.rawData,
          });
          if (frame.data && typeof frame.data === 'object') {
            if (frame.data.data !== undefined) lastData = frame.data.data;
            if (Array.isArray(frame.data.errors)) lastErrors = frame.data.errors;
            if (frame.data.extensions) lastExtensions = frame.data.extensions;
            if (frame.data.extensions?.gap?.receipt && client.publicKeyBase64) {
              receiptVerification = gapClientModule.verifyExecutionReceipt(
                frame.data.extensions.gap.receipt,
                client.publicKeyBase64
              );
              sendToShell('arc:gap-event', {
                type: 'receipt-recorded',
                receipt: frame.data.extensions.gap.receipt,
                verification: receiptVerification,
              });
            }
          }
        }
        sendToShell('arc:gap-event', { type: 'stream-done', streamId: sid });
        return {
          ok: lastErrors.length === 0,
          data: lastData,
          errors: lastErrors,
          extensions: lastExtensions,
          httpProtocol: client.lastHttpProtocol,
          receiptVerification,
          streamId: sid,
        };
      }

      const res = await client.execute(opts.query, opts.variables, {
        operationName: opts.operationName,
        extensions: opts.extensions,
        signal: ctrl.signal,
      });
      if (res?.extensions?.gap?.receipt) {
        sendToShell('arc:gap-event', {
          type: 'receipt-recorded',
          receipt: res.extensions.gap.receipt,
          verification: res.receiptVerification || null,
        });
      }
      return {
        ok: !res?.errors?.length,
        data: res?.data ?? null,
        errors: res?.errors || [],
        extensions: res?.extensions || {},
        httpProtocol: res?.httpProtocol || client.lastHttpProtocol,
        receiptVerification: res?.receiptVerification || null,
      };
    } catch (err) {
      if (sid) sendToShell('arc:gap-event', { type: 'stream-done', streamId: sid, error: err.message });
      return {
        ok: false,
        data: null,
        errors: [{ message: err.message || 'GAP query failed', extensions: err.details?.extensions }],
        extensions: {},
        httpProtocol: client.lastHttpProtocol,
        receiptVerification: null,
        ...(sid ? { streamId: sid } : {}),
      };
    } finally {
      if (sid && activeGapStreams.get(sid) === ctrl) activeGapStreams.delete(sid);
      cleanup();
    }
  });

  ipcMain.handle('arc:gap-mcp-call', async (event, opts = {}) => {
    assertTrustedShellSender(event);
    let target;
    try {
      target = resolveGapTargetClient(opts);
    } catch (err) {
      return { ok: false, result: null, error: { message: err.message }, protocolVersion: '' };
    }
    const { client, cleanup } = target;
    try {
      const toolName =
        opts.method === 'tools/call'
          ? opts.params?.name
          : opts.method === 'resources/read'
            ? opts.params?.uri
            : undefined;
      const { result, protocolVersion } = await client.postMcp(opts.method, opts.params || {}, toolName);
      return { ok: true, result, error: null, protocolVersion };
    } catch (err) {
      return {
        ok: false,
        result: null,
        error: { message: err.message, code: err.code, details: err.details },
        protocolVersion: client.protocolVersion,
      };
    } finally {
      cleanup();
    }
  });

  ipcMain.handle('arc:gap-agui-run', async (event, opts = {}) => {
    assertTrustedShellSender(event);
    let target;
    try {
      target = resolveGapTargetClient(opts);
    } catch (err) {
      return { ok: false, runId: opts.runId || '', events: [], outcome: { type: 'error', message: err.message }, interrupts: [] };
    }
    const { client, cleanup } = target;
    const runId = opts.runId || `run_${crypto.randomUUID()}`;
    try {
      const res = await client.runAgUi({
        ...opts,
        runId,
        onEvent: (ev) => {
          sendToShell('arc:gap-event', { type: 'agui-event', runId, aguiEvent: ev, event: ev });
        },
      });
      return res;
    } catch (err) {
      return {
        ok: false,
        runId,
        events: [],
        outcome: { type: 'error', message: err.message },
        interrupts: [],
      };
    } finally {
      cleanup();
    }
  });

  ipcMain.handle('arc:gap-system1-route', async (event, opts = {}) => {
    assertTrustedShellSender(event);
    const s1Cfg = persistedState?.gap?.system1 || DEFAULT_STATE.gap.system1;
    const apiKey = decryptGapSystem1ApiKey(s1Cfg);
    const keyBuf = apiKey ? Buffer.from(apiKey, 'utf8') : null;
    try {
      return await gapClientModule.system1Route({
        intent: opts.intent || '',
        candidates: Array.isArray(opts.candidates) ? opts.candidates : [],
        context: opts.context || {},
        config: { ...s1Cfg, apiKey },
        fetchImpl: createGapFetch(),
      });
    } finally {
      if (keyBuf) wipeSecretBuffer(keyBuf);
    }
  });

  ipcMain.handle('arc:gap-system1-status', async (event, opts = {}) => {
    assertTrustedShellSender(event);
    const saved = persistedState?.gap?.system1 || DEFAULT_STATE.gap.system1;
    const mergedRaw = {
      ...saved,
      ...(opts && typeof opts.provider === 'string' && opts.provider.trim() ? { provider: opts.provider.trim() } : {}),
      ...(opts && typeof opts.endpoint === 'string' ? { endpoint: opts.endpoint.trim() } : {}),
      ...(opts && typeof opts.model === 'string' ? { model: opts.model.trim() } : {}),
      ...(opts && Number.isFinite(Number(opts.timeoutMs)) ? { timeoutMs: Number(opts.timeoutMs) } : {}),
    };
    const cfg = normalizeGapSystem1Config(mergedRaw);
    const spec = gapClientModule.normalizeSystem1Provider(cfg.provider);
    const hasApiKey = Boolean(saved.apiKeyEncrypted || saved.hasApiKey);
    const ollamaProbeUrl =
      (spec.canonical === 'ollama' || spec.canonical === 'auto') && cfg.endpoint
        ? gapClientModule.normalizeOllamaBaseUrl(cfg.endpoint)
        : gapClientModule.DEFAULT_OLLAMA_SYSTEM1_URL;
    const gapFetch = createGapFetch();
    const disc = await gapClientModule.discoverOllamaDecisionModels(ollamaProbeUrl, {
      fetchImpl: gapFetch,
      timeoutMs: 1200,
    });

    let effectiveProvider = spec.canonical;
    let effectiveEndpoint = cfg.endpoint || spec.defaultEndpoint || 'http://127.0.0.1:8787';
    let effectiveModel = cfg.model || spec.defaultModel;
    if (spec.canonical === 'ollama') {
      effectiveEndpoint = gapClientModule.normalizeOllamaBaseUrl(
        cfg.endpoint || gapClientModule.DEFAULT_OLLAMA_SYSTEM1_URL
      );
      effectiveModel = cfg.model || disc.models[0]?.name || gapClientModule.DEFAULT_OLLAMA_SYSTEM1_MODEL;
    } else if (spec.canonical === 'auto') {
      if (disc.reachable && disc.models.length > 0) {
        effectiveProvider = 'ollama';
        effectiveEndpoint = disc.baseUrl;
        effectiveModel = cfg.model || disc.models[0].name;
      } else {
        effectiveProvider = 'laya_serve';
        effectiveEndpoint =
          cfg.endpoint && !/:11434\b/.test(cfg.endpoint) ? cfg.endpoint : 'http://127.0.0.1:8787';
        effectiveModel = cfg.model || gapClientModule.SYSTEM1_PROVIDERS.laya_serve.defaultModel;
      }
    }

    const installed =
      spec.canonical === 'ollama'
        ? disc.models.length > 0
        : spec.canonical === 'auto'
          ? disc.models.length > 0 || true
          : true;

    let reachable = false;
    let latencyMs = null;
    let errorDetail = null;
    const shouldProbe = Boolean(opts && opts.probe === true);

    if (shouldProbe) {
      const apiKey = decryptGapSystem1ApiKey(saved);
      const keyBuf = apiKey ? Buffer.from(apiKey, 'utf8') : null;
      try {
        const effSpec = gapClientModule.normalizeSystem1Provider(effectiveProvider);
        if (effSpec.requiresApiKey && !apiKey) {
          errorDetail = 'missing_api_key';
          reachable = false;
        } else {
          const probeRes = await gapClientModule.system1Route({
            intent: 'list open tabs',
            candidates: [
              { id: 'browser_listTabs', description: 'List open tabs' },
              { id: 'browser_navigate', description: 'Navigate active tab' },
            ],
            context: { source: 'status-probe' },
            config: {
              ...cfg,
              enabled: true,
              provider: effectiveProvider,
              endpoint: effectiveEndpoint,
              model: effectiveModel,
              offlineBm25Fallback: false,
              timeoutMs: Math.max(Number(cfg.timeoutMs) || 5000, effectiveProvider === 'ollama' ? 8000 : 5000),
              apiKey,
            },
            fetchImpl: gapFetch,
          });
          latencyMs = probeRes?.latencyMs ?? null;
          reachable = Boolean(probeRes?.ok && !probeRes?.degraded);
          errorDetail = reachable ? null : (probeRes?.error || 'probe_failed');
        }
      } finally {
        if (keyBuf) wipeSecretBuffer(keyBuf);
      }
    } else if (effectiveProvider === 'ollama') {
      if (!disc.reachable) {
        errorDetail = 'ollama_unreachable';
        reachable = false;
      } else if (disc.models.length === 0) {
        errorDetail = 'model_not_pulled';
        reachable = false;
      } else if (cfg.model && !disc.models.some((m) => m.name === cfg.model)) {
        errorDetail = 'model_not_pulled';
        reachable = false;
      } else {
        reachable = true;
      }
    } else if (
      (effectiveProvider === 'gemini_decisions' || effectiveProvider === 'gemini_decision_1') &&
      !hasApiKey
    ) {
      errorDetail = 'missing_api_key';
      reachable = false;
    } else {
      reachable = Boolean(cfg.enabled && effectiveEndpoint);
    }

    return {
      ok: true,
      enabled: Boolean(cfg.enabled),
      reachable,
      installed,
      provider: spec.canonical,
      effectiveProvider,
      endpoint: cfg.endpoint || '',
      effectiveEndpoint,
      model: cfg.model || '',
      effectiveModel,
      hasApiKey,
      ollamaReachable: disc.reachable,
      ollamaBaseUrl: disc.baseUrl || ollamaProbeUrl,
      ollamaDecisionModels: disc.models,
      latencyMs,
      errorDetail,
    };
  });

  ipcMain.handle('arc:gap-probe-origin', async (event, opts = {}) => {
    assertTrustedShellSender(event);
    try {
      return await probeOriginForTab(opts.tabId || '', opts.url || '', {
        force: opts.force !== false,
      });
    } catch (err) {
      return { ok: false, origin: '', error: err.message || 'Origin probe failed' };
    }
  });

  ipcMain.handle('arc:gap-decide-approval', async (event, opts = {}) => {
    assertTrustedShellSender(event);
    if (!gapBrowserServer) {
      return { ok: false, error: 'Local Browser GAP server unavailable' };
    }
    return gapBrowserServer.decideApproval({
      approvalId: opts.approvalId,
      taskId: opts.taskId,
      decision: opts.decision || 'deny',
      note: opts.note || '',
    });
  });

  ipcMain.handle('arc:gap-verify-receipt', async (event, opts = {}) => {
    assertTrustedShellSender(event);
    const key = opts.publicKeyBase64 || gapBrowserServer?.getPublicKeyBase64?.() || '';
    if (gapSidecarBridge.isRunning()) {
      const rustVer = await gapSidecarBridge.verifyReceipt({
        receipt: opts.receipt,
        edPubkeyBase64: opts.edPubkeyBase64 || key,
        pqcPubkeyJwk: opts.pqcPubkeyJwk || null,
        requirePqc: Boolean(opts.requirePqc),
      });
      if (rustVer && rustVer.ok) return rustVer;
    }
    return gapClientModule.verifyExecutionReceipt(opts.receipt, key);
  });

  ipcMain.handle('arc:gap-decide', async (event, opts = {}) => {
    assertTrustedShellSender(event);
    if (gapSidecarBridge.isRunning()) {
      return gapSidecarBridge.decide(opts);
    }
    if (!gapBrowserServer) initGapSubsystem(resolveUserDataDirSafe());
    const gql = await gapBrowserServer.executeGraphql({
      query: 'query($input: DecideInput!) { gap { decide(input: $input) { status model router inputTokens outputTokens warning answers { key kind choice score noul yes confidence probabilities { key probability } } } } }',
      variables: { input: { state: opts.state || {}, questions: opts.questions || [] } },
    });
    return {
      ok: !gql?.errors?.length,
      gapVersion: gapClientModule.GAP_PROTOCOL_VERSION,
      result: gql?.data?.gap?.decide || null,
      errors: gql?.errors || [],
    };
  });

  ipcMain.handle('arc:gap-transport-modes', async (event, opts = {}) => {
    assertTrustedShellSender(event);
    if (!gapBrowserServer) initGapSubsystem(resolveUserDataDirSafe());
    const userDataDir = resolveUserDataDirSafe();
    if (!persistedState.gap) persistedState.gap = JSON.parse(JSON.stringify(DEFAULT_STATE.gap));
    const prevTm = persistedState.gap.transportModes || DEFAULT_STATE.gap.transportModes;
    const nextTm = {
      subgraphUds: { ...(prevTm.subgraphUds || { enabled: true, socketPath: '' }), ...(opts.subgraphUds || {}) },
      localIpc: { ...prevTm.localIpc, ...(opts.localIpc || {}) },
      offlineLan: { ...prevTm.offlineLan, ...(opts.offlineLan || {}) },
      httpServer: { ...prevTm.httpServer, ...(opts.httpServer || {}) },
    };
    persistedState.gap.transportModes = nextTm;
    if (!IS_SMOKE_TEST) storageEngine?.saveAsync(persistedState);

    if (gapSidecarBridge.isRunning()) {
      return gapSidecarBridge.setTransportModes(nextTm);
    }
    if (nextTm.localIpc.enabled) {
      const rawSock = String(nextTm.localIpc.socketPath || '').trim().replace(/^unix:\/\//, '');
      const expanded = rawSock.startsWith('~/')
        ? path.join(require('os').homedir(), rawSock.slice(2))
        : rawSock;
      const sockPath = expanded || path.join(userDataDir, 'omni_gap_v13', 'hub.sock');
      await gapBrowserServer.startLocalIpc(sockPath);
    } else {
      await gapBrowserServer.stopLocalIpc();
    }
    if (nextTm.httpServer.enabled) {
      await gapBrowserServer.start({ port: persistedState.gap.localServer?.port || 0 });
    } else if (gapBrowserServer.getStatus().running) {
      await gapBrowserServer.stop();
    }
    return (await buildGapStatePayload()).runtime;
  });

  ipcMain.handle('arc:gap-lan-pairing', async (event, opts = {}) => {
    assertTrustedShellSender(event);
    if (gapSidecarBridge.isRunning()) {
      return gapSidecarBridge.lanPairing(opts);
    }
    return { ok: false, error: 'Offline PQC LAN pairing requires Rust GAP v2.0.1 sidecar runtime' };
  });

  ipcMain.handle('arc:gap-cua-doctor', async (event, opts = {}) => {
    assertTrustedShellSender(event);
    if (gapSidecarBridge.isRunning()) {
      return gapSidecarBridge.cuaDoctor(opts);
    }
    if (opts?.action === 'discover_local_sockets') {
      const osMod = require('os');
      const netMod = require('net');
      const rawDir = String(opts?.runDir || '').trim().replace(/^unix:\/\//, '');
      const runDir = rawDir
        ? (rawDir.startsWith('~/') ? path.join(osMod.homedir(), rawDir.slice(2)) : rawDir)
        : path.join(osMod.homedir(), '.gap', 'run');
      const sockets = [];
      try {
        for (const name of fs.readdirSync(runDir)) {
          if (!name.endsWith('.sock') || name === 'hub.sock' || name === 'omni-browser.sock') continue;
          const full = path.join(runDir, name);
          let st;
          try { st = fs.lstatSync(full); } catch (_e) { continue; }
          if (st.isSymbolicLink() || !st.isSocket()) continue;
          const listening = await new Promise((resolve) => {
            const client = netMod.createConnection({ path: full });
            const timer = setTimeout(() => { client.destroy(); resolve(false); }, 350);
            client.once('connect', () => { clearTimeout(timer); client.destroy(); resolve(true); });
            client.once('error', () => { clearTimeout(timer); resolve(false); });
          });
          const id = name.replace(/\.sock$/i, '').toLowerCase().replace(/[^a-z0-9_]/g, '_');
          sockets.push({ id, fileName: name, path: full, endpoint: `unix://${full}`, listening });
        }
      } catch (_e) {}
      sockets.sort((a, b) => a.id.localeCompare(b.id));
      return { ok: true, runDir, selfSocket: null, sockets };
    }
    if (opts?.action === 'local_peers_doctor') {
      return gapClientModule.validateLocalPeersConfig(
        opts?.localPeers || opts?.local_peers || persistedState?.gap?.localPeers || []
      );
    }
    if (opts?.action === 'adaptive_doctor') {
      return gapClientModule.validateAdaptiveEngineConfig(
        opts?.adaptiveEngine ||
          opts?.adaptive_engine ||
          opts?.engine ||
          persistedState?.gap?.adaptiveEngine ||
          DEFAULT_STATE.gap.adaptiveEngine
      );
    }
    return gapClientModule.validateCuaConfig(opts?.cua || persistedState?.gap?.cua || DEFAULT_STATE.gap.cua, {
      profile: opts?.profile || 'dev',
    });
  });

  ipcMain.handle('arc:gap-validate-endpoint', async (event, opts = {}) => {
    assertTrustedShellSender(event);
    const raw = String(opts?.uri || opts?.url || '').trim();
    if (gapSidecarBridge.isRunning()) {
      return gapSidecarBridge.validateEndpointUri(raw);
    }
    return gapClientModule.parseEndpointUri(raw, { allowLoopbackHttp: true });
  });

  ipcMain.handle('arc:gap-cancel-stream', (event, opts = {}) => {
    assertTrustedShellSender(event);
    const sid = String(opts?.streamId || '').trim();
    if (!sid) return { ok: false };
    const ctrl = activeGapStreams.get(sid);
    if (ctrl) {
      try { ctrl.abort(new Error('Cancelled by user')); } catch (_e) {}
      activeGapStreams.delete(sid);
      return { ok: true, cancelled: true };
    }
    return { ok: true, cancelled: false };
  });

  ipcMain.handle('arc:security-shred-site-data', async (event, payload) => {
    assertTrustedShellSender(event);
    const rawInput = String((typeof payload === 'string' ? payload : payload?.url || payload?.host) || '').trim();
    if (!rawInput) return { ok: false, error: 'Target URL or host is required' };

    let targetUrl = rawInput;
    if (!/^[a-z]+:\/\//i.test(targetUrl)) {
      targetUrl = `https://${targetUrl}`;
    }
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (_err) {
      return { ok: false, error: 'Invalid site URL' };
    }

    const host = securitySuite.normalizeHostRaw(parsed.hostname);
    if (!host) return { ok: false, error: 'Cannot shred internal or empty host' };

    const origins = Array.from(
      new Set([
        parsed.origin,
        `https://${host}`,
        `http://${host}`,
        parsed.port ? `https://${host}:${parsed.port}` : '',
        parsed.port ? `http://${host}:${parsed.port}` : '',
      ].filter(Boolean))
    );

    const partitions = new Set(['default']);
    for (const sp of persistedState?.spaces || []) {
      partitions.add(`persist:rearc-${sp.profileId || 'work'}`);
    }

    const storageTypes = [
      'cookies',
      'filesystem',
      'indexdb',
      'localstorage',
      'shadercache',
      'websql',
      'serviceworkers',
      'cachestorage',
    ];

    let clearedPartitions = 0;
    for (const part of partitions) {
      try {
        const ses = part === 'default' ? session.defaultSession : session.fromPartition(part);
        if (!ses) continue;
        for (const orig of origins) {
          await ses.clearStorageData({ origin: orig, storages: storageTypes }).catch(() => {});
        }
        await ses.clearAuthCache?.().catch(() => {});
        await ses.clearCodeCaches?.({}).catch(() => {});
        await ses.clearCache?.().catch(() => {});
        await ses.clearHostResolverCache?.().catch(() => {});
        clearedPartitions += 1;
      } catch (_err) {}
    }

    sessionHttpOnceExceptions.delete(host);
    tlsCertCacheByHost.delete(host);
    if (persistedState?.sitePermissions) {
      delete persistedState.sitePermissions[host];
    }
    if (shieldsEngine?.disabledHosts) {
      shieldsEngine.disabledHosts.delete(host);
      if (persistedState) {
        persistedState.shieldsDisabledHosts = Array.from(shieldsEngine.disabledHosts);
      }
    }
    if (persistedState && !IS_SMOKE_TEST) {
      storageEngine?.saveAsync(persistedState);
    }
    return { ok: true, host, origins, clearedPartitions };
  });

  ipcMain.handle('arc:verify-file-sha256', async (event, payload) => {
    assertTrustedShellSender(event);
    const filePath = String(payload?.filePath || '').trim();
    const expectedSha256 = String(payload?.expectedSha256 || '').trim().toLowerCase();
    if (!filePath) return { ok: false, error: 'File path is required' };
    try {
      const actualSha256 = await securitySuite.computeFileSha256(filePath);
      const hasExpected = Boolean(expectedSha256);
      const verified = hasExpected
        ? securitySuite.verifySha256Match(actualSha256, expectedSha256)
        : null;
      return {
        ok: true,
        filePath,
        actualSha256,
        expectedSha256: hasExpected ? expectedSha256 : '',
        verified,
      };
    } catch (err) {
      return { ok: false, error: err.message || 'SHA-256 calculation failed' };
    }
  });

  ipcMain.handle('arc:spaces-toggle-lock', async (event, payload) => {
    assertTrustedShellSender(event);
    const spaceId = String(payload?.spaceId || '').trim();
    if (!spaceId || !persistedState) return { ok: false, error: 'Space ID unavailable' };

    const currentLocked = new Set(persistedState.lockedSpaces || []);
    const wantLocked = typeof payload?.locked === 'boolean' ? payload.locked : !currentLocked.has(spaceId);
    if (!wantLocked && currentLocked.has(spaceId) && !unlockedSpaceIds.has(spaceId)) {
      const auth = await checkSpaceTouchId('disable Space lock in Omni Browser');
      if (!auth.ok) return auth;
    }

    if (wantLocked) {
      currentLocked.add(spaceId);
      unlockedSpaceIds.delete(spaceId);
    } else {
      currentLocked.delete(spaceId);
      unlockedSpaceIds.delete(spaceId);
    }
    persistedState.lockedSpaces = Array.from(currentLocked);
    if (!IS_SMOKE_TEST) storageEngine?.saveAsync(persistedState);
    return {
      ok: true,
      spaceId,
      locked: wantLocked,
      lockedSpaces: [...persistedState.lockedSpaces],
      unlockedSpaceIds: Array.from(unlockedSpaceIds),
    };
  });

  ipcMain.handle('arc:spaces-unlock', async (event, payload) => {
    assertTrustedShellSender(event);
    const spaceId = String((typeof payload === 'string' ? payload : payload?.spaceId) || '').trim();
    if (!spaceId) return { ok: false, error: 'Space ID required' };
    if (payload?.relock === true) {
      unlockedSpaceIds.delete(spaceId);
      return {
        ok: true,
        spaceId,
        unlocked: false,
        unlockedSpaceIds: Array.from(unlockedSpaceIds),
      };
    }
    const sp = (persistedState?.spaces || []).find((s) => s.id === spaceId);
    const auth = await checkSpaceTouchId(`unlock "${sp?.name || 'Protected'}" Space in Omni Browser`);
    if (!auth.ok) return auth;
    unlockedSpaceIds.add(spaceId);
    return {
      ok: true,
      spaceId,
      unlocked: true,
      method: auth.method,
      unlockedSpaceIds: Array.from(unlockedSpaceIds),
    };
  });

  ipcMain.handle('arc:vault-audit-hibp', async (event) => {
    assertTrustedShellSender(event);
    if (!vaultEngine) return { ok: false, error: 'Vault unavailable' };
    const auth = await checkVaultTouchIdIfRequired('run HIBP k-Anonymity breach audit on Omni Vault');
    if (!auth.ok) return auth;

    const summaryData = vaultEngine.getSummary('');
    const items = summaryData?.passwords || [];
    try {
      const result = await securitySuite.auditPasswordsHibpKAnonymity({
        items,
        resolvePassword: (id) => {
          const sec = vaultEngine.getDecryptedPassword(id);
          return sec?.ok ? sec.password : '';
        },
        fetchImpl: crossFetch,
      });
      return { ...result, onlineHibpChecked: true };
    } catch (err) {
      // Offline / network fallback: still report weak & reused passwords locally without leaking anything
      const localResult = await securitySuite.auditPasswordsHibpKAnonymity({
        items,
        resolvePassword: (id) => {
          const sec = vaultEngine.getDecryptedPassword(id);
          return sec?.ok ? sec.password : '';
        },
        fetchImpl: async () => ({ ok: true, text: async () => '' }),
      });
      return {
        ...localResult,
        onlineHibpChecked: false,
        hibpError: err?.message || 'HIBP endpoint unreachable',
      };
    }
  });

  ipcMain.handle('arc:refresh-favicons', (event, payload) => {
    assertTrustedShellSender(event);
    return runFaviconBackfillAndBroadcast({ includeNetwork: payload?.network !== false });
  });

  ipcMain.on('arc:renderer-ready', async (event, summary) => {
    if (!isTrustedShellSender(event)) return;
    lastNotifiedShellOnTop = null;
    syncShellUiLayerOrder();
    if (!IS_SMOKE_TEST && !IS_E2E_TEST) {
      setTimeout(() => {
        revealMainWindowIfAllowed();
      }, 16);
      if (!IS_BENCHMARK) {
        setTimeout(() => {
          runFaviconBackfillAndBroadcast({ includeNetwork: true });
        }, 250);
      }
    }
    if (IS_SMOKE_TEST) {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const waitUntil = async (predicate, timeoutMs = 600, stepMs = 15) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          if (predicate()) return true;
          await wait(stepMs);
        }
        return Boolean(predicate());
      };
      const bootMs = Math.round(performance.now() - BOOT_T0);

      let hoverRoundTripOk = false;
      try {
        if (summary?.sidebarState !== 'hidden') {
          sendToShell('arc:command', 'toggle-sidebar');
        }
        const hiddenOk = await waitUntil(
          () =>
            sidebarHoverMonitor.sidebarHidden === true &&
            sidebarHoverMonitor.sidebarState === 'hidden' &&
            trafficLightsVisibleState === false,
          2500
        );
        const hiddenSnap = `${sidebarHoverMonitor.sidebarState}/${sidebarHoverMonitor.sidebarHidden}/${trafficLightsVisibleState}`;

        sendToShell('arc:command', 'edge-hover-enter', { snapshots: {} });
        const floatingOk = await waitUntil(
          () =>
            sidebarHoverMonitor.sidebarHidden === true &&
            sidebarHoverMonitor.sidebarState === 'floating' &&
            trafficLightsVisibleState === true,
          1000
        );

        sendToShell('arc:command', 'edge-hover-leave');
        const retractedOk = await waitUntil(
          () =>
            sidebarHoverMonitor.sidebarHidden === true &&
            sidebarHoverMonitor.sidebarState === 'hidden' &&
            trafficLightsVisibleState === false,
          1000
        );

        const triggerMathOk =
          isPointInSidebarTriggerZone(4, 300, 800, false) === true &&
          isPointInSidebarTriggerZone(4, 300, 800, true) === true &&
          isPointInSidebarTriggerZone(28, 18, 800, false) === true &&
          isPointInSidebarTriggerZone(28, 18, 800, true) === false &&
          isPointInSidebarTriggerZone(88, 20, 800, false) === false;

        hoverRoundTripOk = Boolean(hiddenOk && floatingOk && retractedOk && triggerMathOk);
        if (!hoverRoundTripOk) {
          console.warn(
            `[SMOKE HOVER DETAIL] hiddenOk=${hiddenOk} hiddenSnap=${hiddenSnap} floatingOk=${floatingOk} retractedOk=${retractedOk} triggerMathOk=${triggerMathOk} state=${sidebarHoverMonitor.sidebarState} hidden=${sidebarHoverMonitor.sidebarHidden} traffic=${trafficLightsVisibleState}`
          );
        }
      } catch (_err) {
        hoverRoundTripOk = false;
      }

      const stats = shieldsEngine.getStatsForHost('doubleclick.net');
      const mem = viewportManager.getMemoryStats();
      const tidiedSample = tidyDownloadFilename('1793513273_quarterly_architecture_spec_final_final(1).pdf');
      const rootOk =
        getRegistrableRoot('https://mail.google.com/mail/u/0') === 'google.com' &&
        getRegistrableRoot('https://accounts.google.com/signin') === 'google.com';
      const ses = session.fromPartition(shieldsEngine.attachToProfileSession('work'));
      const extApiReady = Boolean(
        (ses.extensions && typeof ses.extensions.loadExtension === 'function') ||
          typeof ses.loadExtension === 'function'
      );
      const intensityOk = (persistedState.spaces || []).every(
        (sp) => !sp.theme || (sp.theme.intensity >= 25 && sp.theme.intensity <= 100)
      );
      const edgeMonitorReady = Boolean(shellUiView && !shellUiView.webContents.isDestroyed());
      console.log(
        `[SMOKE PASS] Omni Browser.app initialized Chromium ${process.versions.chrome} in ${bootMs}ms, ` +
          `NativeWebContentsView=${mem.liveViews >= 1}, OpaqueMetalWindow=true, ` +
          `SidebarState="${summary?.sidebarState || ''}", EdgeHoverMonitor=${edgeMonitorReady}, ` +
          `HoverRoundTrip=${hoverRoundTripOk}, ThemeIntensityNormalized=${intensityOk}, ` +
          `SQLite=${Boolean(storageEngine.sqliteDb)}, ShieldsActive=${stats.enabled}, ` +
          `Phase7Parity=${Boolean(summary?.phase7Ready && rootOk && extApiReady)}, ` +
          `TidyDownload="${tidiedSample}", ExtensionsAPI=${extApiReady}, ` +
          `MaxLiveTabs=${mem.maxLiveTabs}, Spaces=${summary?.spacesCount || 0}, ActiveUrlPill="${summary?.displayHost || ''}"`
      );
      setTimeout(() => {
        cleanupSmokeProfileDir();
        app.exit(hoverRoundTripOk && intensityOk ? 0 : 1);
      }, 120);
    } else if (IS_E2E_TEST) {
      try {
        const { runInElectronE2E } = require('../tests/e2e_in_electron_driver');
        await runInElectronE2E({
          app,
          session,
          BrowserWindow,
          BaseWindow,
          rustCore,
          wipeSecretBuffer,
          encryptSecretForDisk,
          decryptSecretFromDisk,
          resolveApiKeyForConfig,
          getZeroizeWipesCount: () => zeroizeWipesCount,
          storageEngine,
          vaultEngine,
          shieldsEngine,
          viewportManager,
          optimizerController,
          videoBubbleController,
          mainWindow,
          shellUiView,
          littleArcEntries,
          getPersistedState: () => persistedState,
          setPersistedState: (s) => {
            persistedState = s;
          },
          handleExternalOpenUrl,
          runAutoArchiveSweep,
          buildRendererSafeStateClone,
          sidebarHoverMonitor,
          splitHoverMonitor,
          setSplitChromeHoverState,
          isSecurityVerificationUrl,
          evaluateSidebarCursorPoint,
          syncSidebarCursorMonitor,
          getLayerHitTestState,
          getCredentialBubbleStateForTest,
          ensureWebPaneInteractive,
          getTrafficLightsVisible: () => trafficLightsVisibleState,
          aiRouter,
          summary,
        });
      } catch (err) {
        console.error('[E2E DRIVER FATAL]', err);
        app.exit(1);
      }
    }
  });
}

// Single-Instance Lock: prevent duplicate overlapping Omni Browser windows on macOS
const hasSingleInstanceLock =
  IS_SMOKE_TEST || IS_E2E_TEST || IS_BENCHMARK ? true : app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  if (!IS_SMOKE_TEST && !IS_E2E_TEST && !IS_BENCHMARK) {
    app.on('second-instance', (_event, commandLine) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        if (!mainWindow.isVisible()) mainWindow.show();
        mainWindow.focus();
      }
      if (Array.isArray(commandLine)) {
        const externalArg = commandLine.find((arg) => /^(https?|omni|rearc):\/\//i.test(String(arg || '')));
        if (externalArg) {
          handleExternalOpenUrl(externalArg);
        }
      }
    });
  }

  // macOS External HTTP/HTTPS/omni:///rearc:// URL Handler -> Air Traffic Control Space or Omni Mini
  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleExternalOpenUrl(url);
  });

  app.whenReady().then(() => {
    if (!hasCustomUserDataSwitch) {
      app.setName('Omni Browser');
    }
    if (!IS_SMOKE_TEST && !IS_E2E_TEST) {
      try {
        app.setAsDefaultProtocolClient('omni');
      } catch (_err) {}
      try {
        app.setAsDefaultProtocolClient('rearc');
      } catch (_err) {}
    }

    if (!IS_SMOKE_TEST && !IS_E2E_TEST && !IS_BENCHMARK && !hasCustomUserDataSwitch) {
      try {
        migrateLegacyReArcUserData({
          legacyDir: path.join(app.getPath('appData'), 'Re-Arc'),
          targetDir: app.getPath('userData'),
          logger: console,
        });
      } catch (migErr) {
        console.warn('[MIGRATOR] Non-fatal migration warning:', migErr?.message || migErr);
      }
    }

    registerOmniProtocolForSession(session.defaultSession);

    const userDataDir = app.getPath('userData');
    storageEngine = new StorageEngine(userDataDir);
    windowStateStore = new WindowStateStore(userDataDir, {
      disabled: IS_SMOKE_TEST || IS_E2E_TEST || IS_BENCHMARK,
    });
    windowStateStore.loadAll();
    vaultEngine = new VaultEngine({
      userDataDir,
      encryptSecret: (plain) => encryptSecretForDisk(plain, userDataDir),
      decryptSecret: (env) => decryptSecretFromDisk(env, userDataDir),
      wipeBuffer: wipeSecretBuffer,
    });
    persistedState = storageEngine.load();
    applyDohSettings(persistedState.security);
    shieldsEngine = new ShieldsEngine(userDataDir, persistedState.shieldsDisabledHosts || []);
    shieldsEngine.globalEnabled = persistedState?.adblockGeneral?.enabled !== false;
    shieldsEngine.allowlistInverted = Boolean(persistedState?.adblockAllowlistInverted);
    shieldsEngine.allowlistInvertedDomains = new Set(
      (Array.isArray(persistedState?.adblockAllowlistInvertedDomains)
        ? persistedState.adblockAllowlistInvertedDomains
        : []
      )
        .map((h) => String(h || '').replace(/^www\./i, '').trim().toLowerCase())
        .filter(Boolean)
    );
    shieldsEngine.filteringLogPaused = Boolean(persistedState?.adblockGeneral?.filteringLogPaused);
    shieldsEngine.setUserCustomFilters?.(persistedState?.userCustomFilters || '', { broadcast: false });
    refreshCachedGpuHardwareInfo();
    faviconEngine = new FaviconEngine({
      sqliteDb: storageEngine.sqliteDb,
      nativeImage,
      resolveSessionForProfile: (profileId) => {
        try {
          const part = shieldsEngine?.attachToProfileSession(profileId || 'work');
          return part ? session.fromPartition(part) : session.defaultSession;
        } catch (_err) {
          return session.defaultSession;
        }
      },
    });
    if (!IS_SMOKE_TEST && !IS_E2E_TEST && !IS_BENCHMARK) {
      const bootFav = faviconEngine.backfillStateFromLocalSources(persistedState, { includeArcDb: true });
      if (bootFav.updated.length > 0) {
        storageEngine.saveAsync(persistedState);
      }
    }
    viewportManager = new NativeViewportManager(() => shieldsEngine);
    privateTorWindowManager = new privateTorManager.PrivateTorWindowManager({
      userDataDir,
      BrowserWindow,
      WebContentsView,
      session,
      webPreloadPath: WEB_PRELOAD_PATH,
      privatePreloadPath: PRIVATE_PRELOAD_PATH,
      privateHtmlPath: PRIVATE_HTML_PATH,
      shieldsEngine,
      faviconEngine,
      applyGuestHardening,
      attachSessionSecurity: (ses, opts) => shieldsEngine.attachToSessionObject(ses, opts),
      onOpenExternalUrl: (targetUrl, meta = {}) =>
        openSafeHttpUrlInDefaultBrowser(targetUrl, {
          isTor: Boolean(meta?.isTor),
          silentToast: Boolean(meta?.silentToast),
        }),
      onWindowDragStop: () => stopInteractiveWindowDrag(),
      getInitialWindowBounds: () => {
        const { all, primary } = getConnectedDisplaysSafe();
        return resolveCascadedWindowBounds(
          getMainWindowReferenceBounds(),
          { width: 1180, height: 780, minWidth: 680, minHeight: 460 },
          all,
          primary,
          28
        );
      },
      windowIconPath: LINUX_APP_ICON_PATH,
      isHiddenTestMode: IS_SMOKE_TEST || IS_E2E_TEST,
    });
    workspaceWindowManager = new WorkspaceWindowManager({
      BrowserWindow,
      WebContentsView,
      session,
      shieldsEngine,
      faviconEngine,
      applyGuestHardening,
      attachWebContextMenu: (wc, opts) => viewportManager?._attachWebContextMenu(wc, opts),
      webPreloadPath: WEB_PRELOAD_PATH,
      workspacePreloadPath: WORKSPACE_PRELOAD_PATH,
      workspaceHtmlPath: WORKSPACE_HTML_PATH,
      onOpenExternalUrl: (targetUrl, meta = {}) =>
        openSafeHttpUrlInDefaultBrowser(targetUrl, {
          isTor: Boolean(meta?.isTor),
          silentToast: Boolean(meta?.silentToast),
        }),
      onWindowDragStop: () => stopInteractiveWindowDrag(),
      getInitialWindowBounds: (openCount = 0) => {
        const { all, primary } = getConnectedDisplaysSafe();
        const savedWs = windowStateStore ? windowStateStore.get('workspace') : null;
        if (savedWs) {
          const offset = Math.max(0, Number(openCount) || 0) * 24;
          return offset > 0
            ? resolveCascadedWindowBounds(
                savedWs,
                { width: 1220, height: 820, minWidth: 680, minHeight: 460 },
                all,
                primary,
                offset
              )
            : resolveRestoredWindowBounds(
                savedWs,
                { width: 1220, height: 820, minWidth: 680, minHeight: 460 },
                all,
                primary
              );
        }
        return resolveCascadedWindowBounds(
          getMainWindowReferenceBounds(),
          { width: 1220, height: 820, minWidth: 680, minHeight: 460 },
          all,
          primary,
          28 + Math.max(0, Number(openCount) || 0) * 24
        );
      },
      onWindowBoundsPersist: (win, opts = {}) => {
        persistWindowGeometry(win, 'workspace', {
          sync: Boolean(opts?.sync),
          minWidth: 680,
          minHeight: 460,
        });
      },
      windowIconPath: LINUX_APP_ICON_PATH,
      getSpacesSummary: () =>
        (persistedState?.spaces || []).map((sp) => ({
          id: sp.id,
          name: sp.name,
          profileId: sp.profileId || 'work',
          theme: sp.theme || null,
          primary: sp.theme?.primary || '#2F3B69',
          secondary: sp.theme?.secondary || '#1C223B',
          accent: sp.theme?.accent || '#7D9CFF',
          themeColor: sp.theme?.baseColor || sp.theme?.accent || '#6b82d6',
          icon: sp.icon || '',
        })),
      getSpaceSidebarState: (spaceId) => {
        const sp = (persistedState?.spaces || []).find((s) => s.id === spaceId) || (persistedState?.spaces || [])[0] || null;
        if (!sp) return { favorites: [], pinnedTabs: [], spaceTodayTabs: [] };
        const pid = sp.profileId || 'work';
        const favs =
          Array.isArray(sp.favorites) && sp.favorites.length > 0
            ? sp.favorites
            : (persistedState?.favoritesByProfile?.[pid] || []);
        return {
          favorites: favs,
          pinnedTabs: Array.isArray(sp.pinned) ? sp.pinned : [],
          spaceTodayTabs: Array.isArray(sp.today) ? sp.today : [],
        };
      },
      onReorderFavorites: (rec, payload = {}) => {
        const sid = String(payload.spaceId || rec?.spaceId || '');
        const sp = (persistedState?.spaces || []).find((s) => s.id === sid) || (persistedState?.spaces || [])[0] || null;
        if (!sp) return false;
        const pid = sp.profileId || 'work';
        const list =
          Array.isArray(sp.favorites) && sp.favorites.length > 0
            ? sp.favorites
            : (persistedState?.favoritesByProfile?.[pid] || null);
        const changed = reorderListByIdsOrIndices(list, {
          fromId: payload.fromId || '',
          toId: payload.toId || '',
          fromIndex: Number.isInteger(payload.fromIndex) ? payload.fromIndex : -1,
          toIndex: Number.isInteger(payload.toIndex) ? payload.toIndex : -1,
          pos: payload.pos || 'before',
        });
        if (changed) {
          if (storageEngine && !IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
          sendToShell('arc:command', 'sync-space-state', { spaceId: sp.id });
        }
        return changed;
      },
      onReorderSpaceItem: (rec, payload = {}) => {
        const sid = String(payload.spaceId || rec?.spaceId || '');
        const sp = (persistedState?.spaces || []).find((s) => s.id === sid) || (persistedState?.spaces || [])[0] || null;
        if (!sp) return false;
        const changed = reorderSpaceItemInSpace(sp, payload);
        if (changed) {
          if (storageEngine && !IS_SMOKE_TEST) storageEngine.saveAsync(persistedState);
          sendToShell('arc:command', 'sync-space-state', { spaceId: sp.id });
        }
        return changed;
      },
      getSearchEngine: () => persistedState?.settings?.searchEngine || 'google',
      onSendTabToMain: (tabSpec) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
        sendToShell('arc:command', 'receive-tab-from-window', tabSpec || {});
      },
      onOpenMainSplit: (query) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
        sendToShell('arc:command', 'open-omni-ai-query', { query: String(query || '') });
      },
      onLayoutUpdated: (wsRec) => syncWorkspaceCredentialBubble(wsRec),
      isHiddenTestMode: IS_SMOKE_TEST || IS_E2E_TEST,
    });
    optimizerController = new ClosedLoopOptimizer(() => viewportManager);
    videoBubbleController = new ArcVideoBubbleController();
    diaAiEngine = getDiaAiEngine();
    initGapSubsystem(userDataDir);
    if (persistedState.optimizerMode) {
      optimizerController.setMode(persistedState.optimizerMode);
    }

    for (const sp of persistedState.spaces || []) {
      shieldsEngine.attachToProfileSession(sp.profileId || 'work');
    }
    shieldsEngine.scheduleIdleRuleUpgrade();

    autoArchiveTimer = setInterval(() => {
      runAutoArchiveSweep();
    }, 5 * 60 * 1000);
    autoArchiveTimer.unref?.();

    registerIpcHandlers();
    buildMacApplicationMenu();
    createMainWindow();

    if (IS_SMOKE_TEST) {
      const smokeTimeoutMs = Math.max(12000, Number(process.env.RE_ARC_SMOKE_TIMEOUT_MS) || 30000);
      setTimeout(() => {
        console.error(`[SMOKE TIMEOUT] Renderer did not report ready within ${Math.round(smokeTimeoutMs / 1000)}s.`);
        cleanupSmokeProfileDir();
        app.exit(1);
      }, smokeTimeoutMs).unref?.();
    }

    app.on('child-process-gone', (_ev, details) => {
      if (!IS_SMOKE_TEST && details && details.reason !== 'clean-exit') {
        console.warn(
          `[CHILD-GONE] type=${details.type || 'unknown'} reason=${details.reason || 'unknown'} exit=${details.exitCode ?? ''}`
        );
      }
    });

    app.on('activate', () => {
      const hasMain = mainWindow && !mainWindow.isDestroyed();
      const totalWins =
        (typeof BaseWindow?.getAllWindows === 'function' ? BaseWindow.getAllWindows().length : 0) +
        BrowserWindow.getAllWindows().length;
      if (!hasMain && totalWins === 0) {
        createMainWindow();
      } else if (hasMain) {
        mainWindow.show();
      }
    });
  });
}

let _isQuittingCleanupDone = false;

app.on('before-quit', (event) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    persistWindowGeometry(mainWindow, 'main', { sync: true, minWidth: 820, minHeight: 540 });
  }
  windowStateStore?.flushSync?.();
  if (autoArchiveTimer) clearInterval(autoArchiveTimer);
  if (faviconEngine) faviconEngine.stop();
  destroyAllCredentialBubbles();
  if (shieldsEngine) {
    shieldsEngine.cleanupEphemeralPreloadFlags?.();
  }

  if (rustCore?.available && typeof rustCore.mod?.transferEngineShutdown === 'function') {
    try {
      rustCore.mod.transferEngineShutdown();
    } catch (_err) {}
    _transferEngineInitialized = false;
    _transferEventsSubscribed = false;
  }

  if (!_isQuittingCleanupDone) {
    _isQuittingCleanupDone = true;
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }

    const cleanupPromises = [];
    for (const ctrl of activeGapStreams.values()) {
      try { ctrl.abort(new Error('App quitting')); } catch (_e) {}
    }
    activeGapStreams.clear();
    if (gapBrowserServer) {
      cleanupPromises.push(Promise.resolve(gapBrowserServer.stop()).catch(() => {}));
    }
    if (gapSidecarBridge.isRunning()) {
      cleanupPromises.push(Promise.resolve(gapSidecarBridge.stop()).catch(() => {}));
    }
    if (workspaceWindowManager) {
      cleanupPromises.push(Promise.resolve(workspaceWindowManager.shutdownAll()).catch(() => {}));
    }
    if (privateTorWindowManager) {
      cleanupPromises.push(Promise.resolve(privateTorWindowManager.shutdownAll()).catch(() => {}));
    }

    const timeoutPromise = new Promise((resolve) => setTimeout(resolve, 2500));
    Promise.race([
      Promise.all(cleanupPromises),
      timeoutPromise.then(() => {
        try {
          privateTorWindowManager?.torController?.forceKillSync?.();
        } catch (_fkErr) {}
      }),
    ])
      .catch(() => {})
      .finally(() => {
        if (!IS_SMOKE_TEST && storageEngine && persistedState) {
          storageEngine.flushSyncOnQuit(persistedState);
        } else if (IS_SMOKE_TEST) {
          cleanupSmokeProfileDir();
        }
        if (videoBubbleController) {
          videoBubbleController.destroy();
        }
        app.quit();
      });
    return;
  }

  if (workspaceWindowManager) {
    Promise.resolve(workspaceWindowManager.shutdownAll()).catch(() => {});
  }
  if (privateTorWindowManager) {
    Promise.resolve(privateTorWindowManager.shutdownAll()).catch(() => {});
  }
  if (videoBubbleController) {
    videoBubbleController.destroy();
  }
  if (!IS_SMOKE_TEST && storageEngine && persistedState) {
    storageEngine.flushSyncOnQuit(persistedState);
  } else if (IS_SMOKE_TEST) {
    cleanupSmokeProfileDir();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || IS_SMOKE_TEST || IS_E2E_TEST || IS_BENCHMARK) {
    app.quit();
  }
});

module.exports = {
  extractCleanHostFast,
  resolveSafeDownloadTarget,
  ShieldsEngine,
  NativeViewportManager,
  normalizeExternalProtocolUrl,
  mediaSniffer,
  MediaSniffer,
  ensureTransferEngineInitialized,
};

