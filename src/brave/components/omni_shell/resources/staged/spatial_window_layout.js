(function(globalScope) {
  const module = { exports: {} };
  const exports = module.exports;
// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const DEFAULT_SIDEBAR_WIDTH = 244;
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 360;
const FRAME_INSET_PX = 8;
const WEB_CORNER_RADIUS = 10;
const DEVTOOLS_STRIP_HEIGHT = 26;
const DEVTOOLS_GAP = 6;

function clampSidebarWidth(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_SIDEBAR_WIDTH;
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.round(n)));
}

function normalizeHexColor(hex, fallback = '#2f3b69') {
  const s = String(hex || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return (
      '#' +
      s[1] +
      s[1] +
      s[2] +
      s[2] +
      s[3] +
      s[3]
    ).toLowerCase();
  }
  return fallback;
}

function parseHexRgb(hex) {
  const n = normalizeHexColor(hex, '#1c223b');
  return [
    parseInt(n.slice(1, 3), 16),
    parseInt(n.slice(3, 5), 16),
    parseInt(n.slice(5, 7), 16),
  ];
}

function toHexRgb(r, g, b) {
  const clampByte = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clampByte(r), clampByte(g), clampByte(b)]
      .map((x) => x.toString(16).padStart(2, '0'))
      .join('')
  );
}

function mixHexColors(hexA, hexB, weightB = 0.5) {
  const w = Math.max(0, Math.min(1, Number(weightB) || 0));
  const [r1, g1, b1] = parseHexRgb(hexA);
  const [r2, g2, b2] = parseHexRgb(hexB);
  return toHexRgb(r1 + (r2 - r1) * w, g1 + (g2 - g1) * w, b1 + (b2 - b1) * w);
}

function darkenHexForFrame(hex, factor = 0.52) {
  return mixHexColors(hex, '#0b0d16', Math.max(0, Math.min(1, 1 - Number(factor || 0.52))));
}

function deriveWindowPalette({ mode = 'workspace', space = null } = {}) {
  if (mode === 'tor') {
    return {
      mode: 'tor',
      primary: '#2c1947',
      secondary: '#170f23',
      accent: '#c084fc',
      canvas: '#171026',
      frameMatte: '#120c1c',
      modeLabel: 'Tor Onion Routing',
    };
  }
  if (mode === 'private') {
    return {
      mode: 'private',
      primary: '#242142',
      secondary: '#151426',
      accent: '#a78bfa',
      canvas: '#151629',
      frameMatte: '#10101e',
      modeLabel: 'Private RAM Session',
    };
  }

  const theme = space && typeof space.theme === 'object' ? space.theme : null;
  const accent = normalizeHexColor(
    theme?.accent || space?.accent || space?.themeColor,
    '#7d9cff'
  );
  const primary = normalizeHexColor(
    theme?.primary || space?.primary || mixHexColors('#1c223b', accent, 0.34),
    '#2f3b69'
  );
  const secondary = normalizeHexColor(
    theme?.secondary || space?.secondary || mixHexColors('#121524', accent, 0.16),
    '#1c223b'
  );
  return {
    mode: 'workspace',
    primary,
    secondary,
    accent,
    canvas: '#151624',
    frameMatte: darkenHexForFrame(secondary, 0.52),
    modeLabel: space?.name ? `${space.name} Workspace` : 'Workspace Window',
  };
}

function computeSpatialViewportLayout({
  contentWidth,
  contentHeight,
  sidebarWidth = DEFAULT_SIDEBAR_WIDTH,
  sidebarCollapsed = false,
  isFullscreen = false,
  dtMode = 'closed',
  dtTabMatches = false,
  dtSize = 280,
} = {}) {
  const w = Math.max(240, Math.round(Number(contentWidth) || 1180));
  const h = Math.max(200, Math.round(Number(contentHeight) || 780));
  const inset = isFullscreen ? 0 : FRAME_INSET_PX;
  const clampedSidebarWidth = clampSidebarWidth(sidebarWidth);
  const leftEdge = sidebarCollapsed ? inset : clampedSidebarWidth;
  const radius = isFullscreen ? 0 : WEB_CORNER_RADIUS;

  const stage = {
    x: leftEdge,
    y: inset,
    width: Math.max(120, w - leftEdge - inset),
    height: Math.max(120, h - inset * 2),
  };

  const normalizedDtMode =
    dtMode === 'right' || dtMode === 'bottom' || dtMode === 'detach' ? dtMode : 'closed';
  const dtOpen = Boolean(dtTabMatches && (normalizedDtMode === 'bottom' || normalizedDtMode === 'right'));

  if (!dtOpen) {
    return {
      inset,
      sidebarWidth: clampedSidebarWidth,
      sidebarCollapsed: Boolean(sidebarCollapsed),
      leftEdge,
      radius,
      stage,
      dtOpen: false,
      dtMode: normalizedDtMode,
      paneBounds: { ...stage },
      dtBounds: null,
      dtBarRect: null,
    };
  }

  const gap = isFullscreen ? 2 : DEVTOOLS_GAP;
  const stripH = DEVTOOLS_STRIP_HEIGHT;

  if (normalizedDtMode === 'right') {
    const dtW = Math.max(
      240,
      Math.min(Math.floor(stage.width * 0.6), Math.round(Number(dtSize) || 380))
    );
    const webW = Math.max(160, stage.width - dtW - gap);
    const actualDtW = Math.max(180, stage.width - webW - gap);
    const paneBounds = {
      x: stage.x,
      y: stage.y,
      width: webW,
      height: stage.height,
    };
    const dtBarRect = {
      x: stage.x + webW + gap,
      y: stage.y,
      width: actualDtW,
      height: stripH,
    };
    const dtBounds = {
      x: stage.x + webW + gap,
      y: stage.y + stripH,
      width: actualDtW,
      height: Math.max(100, stage.height - stripH),
    };
    return {
      inset,
      sidebarWidth: clampedSidebarWidth,
      sidebarCollapsed: Boolean(sidebarCollapsed),
      leftEdge,
      radius,
      stage,
      dtOpen: true,
      dtMode: 'right',
      paneBounds,
      dtBounds,
      dtBarRect,
    };
  }

  const dtH = Math.max(
    150,
    Math.min(Math.floor(stage.height * 0.65), Math.round(Number(dtSize) || 270))
  );
  const webH = Math.max(120, stage.height - dtH - stripH - gap);
  const paneBounds = {
    x: stage.x,
    y: stage.y,
    width: stage.width,
    height: webH,
  };
  const dtBarRect = {
    x: stage.x,
    y: stage.y + webH + gap,
    width: stage.width,
    height: stripH,
  };
  const dtBounds = {
    x: stage.x,
    y: stage.y + webH + gap + stripH,
    width: stage.width,
    height: Math.max(100, stage.height - webH - gap - stripH),
  };
  return {
    inset,
    sidebarWidth: clampedSidebarWidth,
    sidebarCollapsed: Boolean(sidebarCollapsed),
    leftEdge,
    radius,
    stage,
    dtOpen: true,
    dtMode: 'bottom',
    paneBounds,
    dtBounds,
    dtBarRect,
  };
}

const GOOGLE_AUTH_HOSTS = new Set([
  'accounts.google.com',
  'accounts.youtube.com',
  'myaccount.google.com',
  'gds.google.com',
  'consent.google.com',
  'consent.youtube.com',
  'signin.google.com',
  'ogs.google.com',
]);

const EXACT_FIRST_PARTY_AUTH_HOSTS = new Set([
  ...GOOGLE_AUTH_HOSTS,
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
]);

const REGISTRABLE_FIRST_PARTY_AUTH_DOMAINS = [
  'okta.com',
  'auth0.com',
  'onelogin.com',
  'clerk.accounts.dev',
  'cloudflareaccess.com',
];

/**
 * Returns true strictly when `rawHost` is a Google Account / OAuth / consent
 * authentication surface where Chromium Electron shells need Firefox Desktop UA
 * compatibility and untouched BotGuard/WebAuthn surfaces.
 */
function isGoogleAuthHost(rawHost) {
  const h = String(rawHost || '').trim().toLowerCase().replace(/\.+$/, '');
  if (!h || h === 'null' || h === 'onion' || h.endsWith('.onion')) {
    return false;
  }
  return GOOGLE_AUTH_HOSTS.has(h) || h.endsWith('.accounts.google.com');
}

/**
 * Returns true strictly when `rawHost` matches a first-party SSO identity host
 * or an exact dot-separated subdomain of a known auth provider domain.
 */
function isFirstPartyAuthHost(rawHost) {
  const h = String(rawHost || '').trim().toLowerCase().replace(/\.+$/, '');
  if (!h || h === 'null' || h === 'onion' || h.endsWith('.onion')) {
    return false;
  }
  if (EXACT_FIRST_PARTY_AUTH_HOSTS.has(h) || isGoogleAuthHost(h)) {
    return true;
  }
  for (const domain of REGISTRABLE_FIRST_PARTY_AUTH_DOMAINS) {
    if (h === domain || h.endsWith(`.${domain}`)) {
      return true;
    }
  }
  return false;
}

/**
 * Validates that a URL is a non-opaque `http:` or `https:` clearnet URL safe
 * for system-browser handoff, and fail-closed rejects Tor sessions and `.onion` hosts.
 */
function validateSafeExternalHttpUrl(rawUrl, { isTor = false } = {}) {
  if (isTor) {
    return { ok: false, error: 'Blocked in Tor mode to prevent clearnet leak' };
  }
  const urlStr = String(rawUrl || '').trim();
  if (!urlStr || urlStr === 'null') {
    return { ok: false, error: 'Invalid or empty URL' };
  }
  try {
    if ('Origin' in globalThis && typeof globalThis.Origin?.from === 'function') {
      const parsedOrigin = globalThis.Origin.from(urlStr);
      if (parsedOrigin.opaque) {
        return { ok: false, error: 'Opaque origins cannot open in system browser' };
      }
    }
    const parsed = new URL(urlStr);
    if (parsed.origin === 'null') {
      return { ok: false, error: 'Opaque origins cannot open in system browser' };
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { ok: false, error: 'Only http:// and https:// URLs can open in system browser' };
    }
    const host = String(parsed.hostname || '').trim().toLowerCase().replace(/\.+$/, '');
    if (!host || host === 'onion' || host.endsWith('.onion')) {
      return { ok: false, error: 'Blocked .onion hostname from clearnet handoff' };
    }
    return { ok: true, href: parsed.href, origin: parsed.origin, hostname: host };
  } catch (_err) {
    return { ok: false, error: 'Invalid URL' };
  }
}

module.exports = {
  DEFAULT_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  FRAME_INSET_PX,
  WEB_CORNER_RADIUS,
  DEVTOOLS_STRIP_HEIGHT,
  DEVTOOLS_GAP,
  clampSidebarWidth,
  normalizeHexColor,
  mixHexColors,
  darkenHexForFrame,
  deriveWindowPalette,
  computeSpatialViewportLayout,
  GOOGLE_AUTH_HOSTS,
  isGoogleAuthHost,
  isFirstPartyAuthHost,
  validateSafeExternalHttpUrl,
};
  globalScope.__omniSpatialWindowLayout = module.exports;
})(typeof globalThis !== 'undefined' ? globalThis : window);
