(function initOmniTabBadgeContent() {
  'use strict';

  if (typeof window === 'undefined' || window.__omniTabBadgeContentInstalled) {
    return;
  }
  window.__omniTabBadgeContentInstalled = true;

  const Core = globalThis.OmniTabBadgeCore;
  if (!Core) return;

  const SIGNAL_EVENT = '__omni_tab_badge_signal__';
  const SAVED_REL = 'omni-saved-fav';
  const TOAST_HOST_ID = '__omni_tab_badge_toast_host__';
  const FAVICON_SIZE = 64;
  const MORPH_BADGE_MS = 3200;
  const MORPH_ICON_MS = 1600;
  const TOAST_AUTO_HIDE_MS = 6800;

  const DEFAULT_SETTINGS = {
    enabled: true,
    syncTitlePrefix: false,
    badgeStyle: 'red-dot', // 'red-dot' (clean icon + red dot) | 'omni-morph' | 'corner'
    floatingAlerts: true,
    mutedHosts: {},
  };

  let settings = Object.assign({}, DEFAULT_SETTINGS);
  const host = Core.normalizeHost(window.location.hostname || '');

  const live = {
    appBadgeCount: 0,
    appBadgeFlag: false,
    titleCount: 0,
    titleDot: false,
    domCount: 0,
    domDot: false,
    preferDomOverTitle: false,
    notifCount: 0,
    lastNotifTitle: '',
    lastNotifBody: '',
    pendingNewNotification: false,
    siteRawTitle: '',
    siteCleanTitle: '',
    lastWrittenTitle: '',
    staticFaviconHref: '',
    staticFaviconDataUrl: '',
    faviconFetchHref: '',
    faviconFetchDone: false,
    activeAppliedHref: '',
    lastRenderedKey: '',
    lastReportedKey: '',
  };

  let isApplyingFavicon = false;
  let isApplyingTitle = false;
  let syncTimer = 0;
  let bodyObserverTimer = 0;
  let heartbeatTimer = 0;
  let faviconTimestamps = [];
  let lastHydratedBadgeTs = 0;

  // Morph animation state (0% idle CPU: single setTimeout swapping 2 pre-rendered data URLs)
  let morphTimer = 0;
  let morphPhase = 'badge';
  let morphFrames = { badgeFrame: '', iconFrame: '' };

  // Floating bottom-left Omni notification toast state (lazily mounted closed Shadow DOM + popover)
  let toastShadow = null;
  let toastRegion = null;
  const activeToastCards = new Map();

  function isHostMuted() {
    return !settings.enabled || Boolean(settings.mutedHosts && settings.mutedHosts[host]);
  }

  function isStaticCandidateHref(href) {
    const s = String(href || '').trim();
    if (!s) return false;
    if (s.startsWith('data:') || s.startsWith('blob:')) return false;
    return true;
  }

  function scoreFaviconCandidate(link, normalizedHref) {
    const type = (link.getAttribute('type') || '').toLowerCase();
    const origRel = link.dataset?.omniOrigRel || '';
    const rel = (origRel || link.getAttribute('rel') || '').toLowerCase();
    const isSvg = /\.svg(?:$|[?#])/i.test(normalizedHref) || type.includes('svg');
    if (isSvg) return 100;

    if (rel.includes('apple-touch-icon')) return 40;

    const isIco =
      /\.ico(?:$|[?#])/i.test(normalizedHref) ||
      type.includes('x-icon') ||
      type.includes('vnd.microsoft.icon');
    if (isIco) return 20;

    const sizes = (link.getAttribute('sizes') || '').toLowerCase();
    let maxSize = 0;
    for (const part of sizes.split(/\s+/)) {
      const m = part.match(/^(\d+)x\d+$/);
      if (m) {
        maxSize = Math.max(maxSize, Number.parseInt(m[1], 10) || 0);
      }
    }
    return maxSize >= 64 ? 80 : 60;
  }

  function findCleanStaticFaviconHref() {
    if (!document || !document.querySelectorAll) return live.staticFaviconHref;
    const links = Array.from(document.querySelectorAll('link'));
    let bestHref = '';
    let bestScore = -1;
    for (const link of links) {
      if (link.dataset && link.dataset.omniTabBadge === '1') continue;
      const origRel = link.dataset?.omniOrigRel || '';
      const rel = (origRel || link.getAttribute('rel') || '').toLowerCase();
      const relTokens = rel.split(/\s+/).filter(Boolean);
      const isFaviconRel = relTokens.some(
        (t) => t === 'icon' || t === 'shortcut' || t === 'apple-touch-icon',
      );
      if (!isFaviconRel) continue;
      const rawHref = link.href || link.getAttribute('href') || '';
      if (!isStaticCandidateHref(rawHref)) continue;
      const normalizedHref =
        typeof Core.normalizeCleanFaviconHref === 'function'
          ? Core.normalizeCleanFaviconHref(rawHref, host)
          : rawHref;
      const candidateScore = scoreFaviconCandidate(link, normalizedHref);
      if (candidateScore > bestScore) {
        bestScore = candidateScore;
        bestHref = normalizedHref;
      }
    }
    if (bestHref) return bestHref;
    if (live.staticFaviconHref) return live.staticFaviconHref;
    try {
      if (window.location.origin && window.location.origin.startsWith('http')) {
        return `${window.location.origin}/favicon.ico`;
      }
    } catch (_e) {}
    return '';
  }

  function requestFaviconDataUrl(href) {
    if (!href) {
      live.faviconFetchDone = true;
      return;
    }
    if (href === live.faviconFetchHref) return;
    live.faviconFetchHref = href;
    live.faviconFetchDone = false;
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
      live.faviconFetchDone = true;
      scheduleSync(30);
      return;
    }
    try {
      chrome.runtime.sendMessage({ type: 'fetch-favicon', url: href }, (resp) => {
        live.faviconFetchDone = true;
        if (chrome.runtime.lastError) {
          live.lastRenderedKey = '';
          scheduleSync(30);
          return;
        }
        if (resp && typeof resp.dataUrl === 'string' && resp.dataUrl.startsWith('data:image/')) {
          live.staticFaviconDataUrl = resp.dataUrl;
        }
        live.lastRenderedKey = '';
        scheduleSync(30);
      });
    } catch (_e) {
      live.faviconFetchDone = true;
      live.lastRenderedKey = '';
      scheduleSync(30);
    }
  }

  function refreshStaticFavicon() {
    const href = findCleanStaticFaviconHref();
    if (!href) {
      if (!live.staticFaviconHref) {
        live.faviconFetchDone = true;
      }
      return;
    }
    if (href !== live.staticFaviconHref) {
      live.staticFaviconHref = href;
      requestFaviconDataUrl(href);
    }
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function drawMonogramCircle(ctx, cx, cy, radius, brandColor) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = brandColor || '#29A9EB';
    ctx.fill();
    const label =
      (live.siteCleanTitle || host || 'O')
        .replace(/[^a-zA-Z0-9]/g, '')
        .charAt(0)
        .toUpperCase() || 'O';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(radius * 1.1)}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cx, cy + 1.5);
    ctx.restore();
  }

  function loadImage(src) {
    return new Promise((resolve) => {
      if (!src) {
        resolve(null);
        return;
      }
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  function isLoadedImageUsable(img) {
    if (!img) return false;
    if ((img.naturalWidth || img.width || 0) > 0 && (img.naturalHeight || img.height || 0) > 0) {
      return true;
    }
    return Boolean(
      live.staticFaviconDataUrl && live.staticFaviconDataUrl.startsWith('data:image/svg+xml')
    );
  }

  function safeToPngDataUrl(canvas) {
    try {
      return canvas.toDataURL('image/png');
    } catch (_e) {
      return '';
    }
  }

  function adjustHexBrightness(hex, delta) {
    const raw = String(hex || '').trim().replace(/^#/, '');
    let full = raw;
    if (/^[0-9a-f]{3}$/i.test(raw)) {
      full = raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2];
    }
    if (!/^[0-9a-f]{6}$/i.test(full)) {
      return hex || '#29A9EB';
    }
    const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
    const r = clamp(Number.parseInt(full.slice(0, 2), 16) + delta);
    const g = clamp(Number.parseInt(full.slice(2, 4), 16) + delta);
    const b = clamp(Number.parseInt(full.slice(4, 6), 16) + delta);
    return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
  }

  // 1. Omni Browser 1:1 full-circle unread avatar (clear & unmistakable on collapsed 16-18px vertical tabs)
  function renderOmniFullCircleBadgeDataUrl(badgeText, brandColor) {
    const canvas = document.createElement('canvas');
    canvas.width = FAVICON_SIZE;
    canvas.height = FAVICON_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    const bg = brandColor || '#29A9EB';
    const centerY = 31.5;
    const radius = 29.5;
    const grad = ctx.createLinearGradient(0, 2, 0, 62);
    grad.addColorStop(0, adjustHexBrightness(bg, 14));
    grad.addColorStop(1, adjustHexBrightness(bg, -12));

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
    ctx.shadowBlur = 2;
    ctx.shadowOffsetY = 1;
    ctx.beginPath();
    ctx.arc(32, centerY, radius, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();

    // Subtle top specular highlight matching Omni .tab-unread-avatar gloss
    ctx.save();
    ctx.beginPath();
    ctx.arc(32, centerY, radius - 1, -0.85 * Math.PI, -0.15 * Math.PI);
    ctx.lineWidth = 1.6;
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
    ctx.stroke();
    ctx.restore();

    const fontSize = badgeText.length >= 3 ? 23 : badgeText.length === 2 ? 29 : 36;
    ctx.save();
    ctx.fillStyle = '#FFFFFF';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.2)';
    ctx.shadowBlur = 1.5;
    ctx.shadowOffsetY = 0.75;
    ctx.font = `700 ${fontSize}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    const metrics = ctx.measureText(badgeText);
    if (
      metrics &&
      Number.isFinite(metrics.actualBoundingBoxAscent) &&
      Number.isFinite(metrics.actualBoundingBoxDescent) &&
      (metrics.actualBoundingBoxAscent > 0 || metrics.actualBoundingBoxDescent > 0)
    ) {
      ctx.textBaseline = 'alphabetic';
      const opticalY =
        centerY + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
      ctx.fillText(badgeText, 32, opticalY);
    } else {
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, 32, centerY);
    }
    ctx.restore();

    return safeToPngDataUrl(canvas);
  }

  // 2. Clean full-size site icon frame (alternates with the full-circle count every ~4.6s)
  function renderCleanFullIconDataUrl(img) {
    if (!isLoadedImageUsable(img)) {
      return '';
    }
    const canvas = document.createElement('canvas');
    canvas.width = FAVICON_SIZE;
    canvas.height = FAVICON_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    try {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 2.5, 2.5, 59, 59);
      return safeToPngDataUrl(canvas);
    } catch (_e) {
      return '';
    }
  }

  // 3. Minimal universal Red Dot with transparent cutout (default Helium mode)
  function renderRedDotOverlayDataUrl(img, brandColor) {
    const usable = isLoadedImageUsable(img);
    if (!usable && !live.faviconFetchDone) {
      return '';
    }
    const canvas = document.createElement('canvas');
    canvas.width = FAVICON_SIZE;
    canvas.height = FAVICON_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    if (usable) {
      try {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 2, 4, 56, 56);
      } catch (_e) {
        drawMonogramCircle(ctx, 28, 34, 24, brandColor);
      }
    } else {
      drawMonogramCircle(ctx, 28, 34, 24, brandColor);
    }

    // Punch transparent circular cutout so dot blends seamlessly with any tab background
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.arc(50, 14, 13.5, 0, Math.PI * 2);
    ctx.fillStyle = '#000000';
    ctx.fill();
    ctx.restore();

    const dotGrad = ctx.createLinearGradient(0, 4, 0, 24);
    dotGrad.addColorStop(0, '#FF5449');
    dotGrad.addColorStop(1, '#E62E24');

    ctx.save();
    ctx.beginPath();
    ctx.arc(50, 14, 10, 0, Math.PI * 2);
    ctx.fillStyle = dotGrad;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(50, 14, 9, -0.85 * Math.PI, -0.15 * Math.PI);
    ctx.lineWidth = 1.2;
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.stroke();
    ctx.restore();

    return safeToPngDataUrl(canvas);
  }

  // 4. Omni dot-only indicator (clean icon + crisp top-right status dot)
  function renderDotOverlayIconDataUrl(img, brandColor) {
    const canvas = document.createElement('canvas');
    canvas.width = FAVICON_SIZE;
    canvas.height = FAVICON_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    if (isLoadedImageUsable(img)) {
      try {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 3.5, 3.5, 57, 57);
      } catch (_e) {
        drawMonogramCircle(ctx, 30, 34, 24, brandColor);
      }
    } else {
      drawMonogramCircle(ctx, 30, 34, 24, brandColor);
    }

    const bg = brandColor || '#29A9EB';
    const dotGrad = ctx.createLinearGradient(0, 3, 0, 25);
    dotGrad.addColorStop(0, adjustHexBrightness(bg, 14));
    dotGrad.addColorStop(1, adjustHexBrightness(bg, -12));

    ctx.save();
    ctx.beginPath();
    ctx.arc(50, 14, 13.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(18, 22, 36, 0.92)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(50, 14, 10.5, 0, Math.PI * 2);
    ctx.fillStyle = dotGrad;
    ctx.fill();
    ctx.restore();

    return safeToPngDataUrl(canvas);
  }

  function resolveCornerPillColor(brandColor) {
    const upper = String(brandColor || '').toUpperCase();
    // Avoid blue-on-blue melting in corner badge mode for blue-circle sites
    if (
      upper === '#29A9EB' ||
      upper === '#0068FF' ||
      upper === '#0084FF' ||
      upper === '#1877F2' ||
      upper === '#2F81F7' ||
      upper === '#5865F2' ||
      upper === '#0078D4'
    ) {
      return '#FF3B30';
    }
    return brandColor || '#FF3B30';
  }

  // 4. Optional classic corner badge layout
  function renderCornerBadgeDataUrl(img, badgeText, dot, brandColor) {
    const canvas = document.createElement('canvas');
    canvas.width = FAVICON_SIZE;
    canvas.height = FAVICON_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    if (isLoadedImageUsable(img)) {
      try {
        ctx.drawImage(img, 2, 12, 50, 50);
      } catch (_e) {
        drawMonogramCircle(ctx, 27, 37, 24, brandColor);
      }
    } else {
      drawMonogramCircle(ctx, 27, 37, 24, brandColor);
    }

    const pillBg = resolveCornerPillColor(brandColor);
    ctx.save();
    if (!badgeText && dot) {
      ctx.beginPath();
      ctx.arc(48, 16, 15, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(15, 19, 34, 0.96)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(48, 16, 12, 0, Math.PI * 2);
      ctx.fillStyle = pillBg;
      ctx.fill();
    } else if (badgeText.length === 1) {
      const cx = 42.5;
      const cy = 21.5;
      const r = 19.5;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 3, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(15, 19, 34, 0.96)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = pillBg;
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '800 28px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, cx, cy + 1);
    } else {
      const isThree = badgeText.length >= 3;
      const w = isThree ? 56 : 46;
      const h = isThree ? 34 : 36;
      const x = FAVICON_SIZE - w - 1;
      const y = 1;
      const fontSize = isThree ? 19 : 23;

      drawRoundedRect(ctx, x - 3, y - 3, w + 6, h + 6, (h + 6) / 2);
      ctx.fillStyle = 'rgba(15, 19, 34, 0.96)';
      ctx.fill();

      drawRoundedRect(ctx, x, y, w, h, h / 2);
      ctx.fillStyle = pillBg;
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = `800 ${fontSize}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, x + w / 2, y + h / 2 + 1);
    }
    ctx.restore();

    return safeToPngDataUrl(canvas);
  }

  function applyFaviconDataUrl(dataUrl, mode, phase) {
    const head = document.head || document.documentElement;
    if (!head || !dataUrl) return;
    isApplyingFavicon = true;
    try {
      const links = Array.from(document.querySelectorAll('link'));
      let ourLink = null;
      for (const link of links) {
        if (link.dataset && link.dataset.omniTabBadge === '1') {
          ourLink = link;
          continue;
        }
        const rel = link.getAttribute('rel') || '';
        if (/\b(?:icon|apple-touch-icon|shortcut)\b/i.test(rel) && rel !== SAVED_REL) {
          if (!link.dataset.omniOrigRel) {
            link.dataset.omniOrigRel = rel;
          }
          link.setAttribute('rel', SAVED_REL);
        }
      }
      if (!ourLink) {
        ourLink = document.createElement('link');
        ourLink.dataset.omniTabBadge = '1';
        ourLink.setAttribute('rel', 'icon');
        ourLink.setAttribute('type', 'image/png');
        ourLink.setAttribute('sizes', '64x64');
        head.appendChild(ourLink);
      }
      if (mode) ourLink.dataset.omniMode = mode;
      if (phase) ourLink.dataset.omniPhase = phase;
      live.activeAppliedHref = dataUrl;
      if (ourLink.href !== dataUrl) {
        ourLink.href = dataUrl;
      }
    } finally {
      setTimeout(() => {
        isApplyingFavicon = false;
      }, 0);
    }
  }

  function stopMorphLoop() {
    clearTimeout(morphTimer);
    morphTimer = 0;
    morphPhase = 'badge';
    morphFrames = { badgeFrame: '', iconFrame: '' };
  }

  function prefersReducedMotion() {
    try {
      return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_e) {
      return false;
    }
  }

  function isTabHidden() {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden';
  }

  function startMorphLoop(badgeFrame, iconFrame) {
    stopMorphLoop();
    if (!badgeFrame) return;
    morphFrames = { badgeFrame, iconFrame: iconFrame || badgeFrame };
    morphPhase = 'badge';
    applyFaviconDataUrl(morphFrames.badgeFrame, 'omni-morph', 'badge');

    if (!iconFrame || badgeFrame === iconFrame || prefersReducedMotion() || isTabHidden()) {
      return;
    }

    const scheduleNext = (delayMs) => {
      morphTimer = setTimeout(() => {
        morphTimer = 0;
        if (!morphFrames.badgeFrame || isHostMuted()) return;
        if (isTabHidden()) {
          morphPhase = 'badge';
          applyFaviconDataUrl(morphFrames.badgeFrame, 'omni-morph', 'badge');
          return;
        }
        if (morphPhase === 'badge') {
          morphPhase = 'icon';
          applyFaviconDataUrl(morphFrames.iconFrame, 'omni-morph', 'icon');
          scheduleNext(MORPH_ICON_MS);
        } else {
          morphPhase = 'badge';
          applyFaviconDataUrl(morphFrames.badgeFrame, 'omni-morph', 'badge');
          scheduleNext(MORPH_BADGE_MS);
        }
      }, delayMs);
    };

    scheduleNext(MORPH_BADGE_MS);
  }

  function restoreOriginalFaviconLinks() {
    stopMorphLoop();
    live.activeAppliedHref = '';
    if (!document) return;
    isApplyingFavicon = true;
    try {
      const links = Array.from(document.querySelectorAll('link'));
      for (const link of links) {
        if (link.dataset && link.dataset.omniTabBadge === '1') {
          link.remove();
          continue;
        }
        if (link.dataset && link.dataset.omniOrigRel) {
          link.setAttribute('rel', link.dataset.omniOrigRel);
          delete link.dataset.omniOrigRel;
        }
      }
    } finally {
      setTimeout(() => {
        isApplyingFavicon = false;
      }, 0);
    }
  }

  function canRenderFaviconNow() {
    const now = Date.now();
    faviconTimestamps = faviconTimestamps.filter((ts) => now - ts < 2000);
    if (faviconTimestamps.length >= 6) return false;
    faviconTimestamps.push(now);
    return true;
  }

  function hydrateAppBadgeFromDomDataset() {
    try {
      const raw = document.documentElement?.dataset?.omniTabAppBadge;
      if (!raw) return;
      const parsed = JSON.parse(raw);
      const ts = Number(parsed?.ts) || 0;
      if (ts <= lastHydratedBadgeTs) return;
      lastHydratedBadgeTs = ts;
      const cleared = Boolean(parsed.cleared);
      live.appBadgeCount = cleared ? 0 : Math.max(0, Number(parsed.count) || 0);
      live.appBadgeFlag = !cleared && Boolean(parsed.flag) && live.appBadgeCount === 0;
      if (cleared) {
        live.notifCount = 0;
        live.lastNotifTitle = '';
        live.lastNotifBody = '';
      }
    } catch (_e) {}
  }

  function captureTitleState() {
    const raw = String(document.title || '');
    if (live.lastWrittenTitle && raw === live.lastWrittenTitle) {
      return;
    }
    live.siteRawTitle = raw;
    const parsed = Core.parseTitleUnread(raw, host);
    live.titleCount = parsed.count;
    live.titleDot = parsed.dot;
    if (!(parsed.isTransientNotifTitle && live.siteCleanTitle)) {
      live.siteCleanTitle = parsed.cleanTitle || raw;
    }
  }

  function applyTitleState(effective) {
    if (isApplyingTitle) return;
    const decision = Core.computeTitleUpdate({
      currentTitle: document.title || '',
      siteRawTitle: live.siteRawTitle || document.title || '',
      siteCleanTitle: live.siteCleanTitle || live.siteRawTitle || document.title || '',
      lastWrittenTitle: live.lastWrittenTitle,
      badgeText: isHostMuted() ? '' : effective.badgeText,
      dot: isHostMuted() ? false : effective.dot,
      syncTitlePrefix: Boolean(settings.syncTitlePrefix),
    });

    if (!decision.shouldUpdate) return;

    isApplyingTitle = true;
    try {
      const next = decision.nextTitle;
      const isRestore = next === live.siteRawTitle;
      live.lastWrittenTitle = isRestore ? '' : next;
      document.title = next;
    } finally {
      setTimeout(() => {
        isApplyingTitle = false;
      }, 0);
    }
  }

  function reportToBackground(effective, brandColor) {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
    const isNewNotif = Boolean(live.pendingNewNotification);
    live.pendingNewNotification = false;
    const payload = {
      type: 'tab-unread-update',
      host,
      url: window.location.href,
      title: live.siteCleanTitle || live.siteRawTitle || document.title || host,
      count: isHostMuted() ? 0 : effective.count,
      badgeText: isHostMuted() ? '' : effective.badgeText,
      dot: isHostMuted() ? false : effective.dot,
      source: effective.source,
      brandColor,
      faviconUrl: live.staticFaviconDataUrl || live.staticFaviconHref || '',
      lastNotifTitle: live.lastNotifTitle,
      lastNotifBody: live.lastNotifBody,
      newNotification: isNewNotif,
      muted: Boolean(settings.mutedHosts && settings.mutedHosts[host]),
    };
    const key = `${payload.count}|${payload.badgeText}|${payload.dot}|${payload.title}|${payload.muted}|${payload.lastNotifTitle}|${isNewNotif ? 1 : 0}`;
    if (!isNewNotif && key === live.lastReportedKey) return;
    live.lastReportedKey = key;
    try {
      chrome.runtime.sendMessage(payload, () => {
        void chrome.runtime.lastError;
      });
    } catch (_e) {}
  }

  // --- Floating bottom-left Omni notification toast (closed Shadow DOM + popover="manual") ---
  function isSafeImgUrl(url) {
    const s = String(url || '').trim();
    return s.startsWith('data:image/') || s.startsWith('https://') || s.startsWith('http://');
  }

  function ensureToastUi() {
    if (toastRegion && toastRegion.isConnected) return toastRegion;
    const mountParent = document.body || document.documentElement;
    if (!mountParent) return null;

    let hostEl = document.getElementById(TOAST_HOST_ID);
    if (!hostEl) {
      hostEl = document.createElement('div');
      hostEl.id = TOAST_HOST_ID;
      hostEl.setAttribute('aria-hidden', 'false');
      hostEl.style.cssText = 'all:initial;position:fixed;left:0;bottom:0;z-index:2147483647;pointer-events:none;';
      mountParent.appendChild(hostEl);
      toastShadow = hostEl.attachShadow({ mode: 'closed' });

      const styleEl = document.createElement('style');
      styleEl.textContent = `
        .omni-web-notif-region {
          position: fixed;
          inset: auto;
          left: 12px;
          bottom: 16px;
          width: 292px;
          max-width: calc(100vw - 24px);
          margin: 0;
          padding: 0;
          border: 0;
          background: transparent;
          overflow: visible;
          z-index: 2147483647;
          display: none;
          flex-direction: column;
          gap: 8px;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          pointer-events: none;
          opacity: 0;
          transform: translateY(8px);
          transition:
            opacity 180ms ease,
            transform 200ms cubic-bezier(0.2, 0.9, 0.2, 1);
        }
        .omni-web-notif-region:popover-open,
        .omni-web-notif-region.is-fallback-open {
          display: flex;
          opacity: 1;
          transform: translateY(0);
        }
        @starting-style {
          .omni-web-notif-region:popover-open {
            opacity: 0;
            transform: translateY(10px);
          }
        }
        .omni-web-notif-card {
          pointer-events: auto;
          position: relative;
          display: flex;
          align-items: flex-start;
          gap: 9px;
          padding: 10px 11px;
          border-radius: 12px;
          background: rgba(20, 24, 44, 0.94);
          -webkit-backdrop-filter: blur(22px) saturate(150%);
          backdrop-filter: blur(22px) saturate(150%);
          border: 1px solid rgba(255, 255, 255, 0.16);
          box-shadow: 0 12px 30px rgba(0, 0, 0, 0.48);
          color: rgba(244, 247, 255, 0.96);
          cursor: pointer;
          text-align: left;
        }
        .omni-web-notif-card:hover {
          border-color: rgba(125, 156, 255, 0.48);
          background: rgba(26, 31, 56, 0.97);
        }
        .omni-web-notif-icon {
          width: 24px;
          height: 24px;
          border-radius: 999px;
          object-fit: cover;
          flex-shrink: 0;
          margin-top: 1px;
        }
        .omni-web-notif-mono {
          width: 24px;
          height: 24px;
          border-radius: 999px;
          flex-shrink: 0;
          margin-top: 1px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          color: #ffffff;
          font-size: 12px;
          font-weight: 800;
        }
        .omni-web-notif-copy {
          flex: 1;
          min-width: 0;
        }
        .omni-web-notif-head {
          display: flex;
          align-items: center;
          gap: 6px;
          margin-bottom: 2px;
        }
        .omni-web-notif-host {
          font-size: 10.5px;
          font-weight: 600;
          color: rgba(196, 208, 245, 0.78);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .omni-web-notif-pill {
          flex-shrink: 0;
          padding: 1px 6px;
          border-radius: 999px;
          font-size: 10px;
          font-weight: 700;
          color: #ffffff;
          background: var(--badge-bg, #29A9EB);
          font-variant-numeric: tabular-nums;
        }
        .omni-web-notif-title {
          font-size: 12.5px;
          font-weight: 700;
          line-height: 1.28;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .omni-web-notif-body {
          margin-top: 2px;
          font-size: 11.5px;
          line-height: 1.32;
          color: rgba(226, 232, 248, 0.85);
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }
        .omni-web-notif-close {
          all: unset;
          width: 18px;
          height: 18px;
          border-radius: 999px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
          font-size: 14px;
          line-height: 1;
          color: rgba(214, 224, 250, 0.72);
          cursor: pointer;
        }
        .omni-web-notif-close:hover {
          background: rgba(255, 255, 255, 0.14);
          color: #ffffff;
        }
        @media (prefers-color-scheme: light) {
          .omni-web-notif-card {
            background: rgba(255, 255, 255, 0.94);
            border: 1px solid rgba(15, 23, 42, 0.14);
            box-shadow: 0 12px 28px rgba(15, 23, 42, 0.16);
            color: #0f172a;
          }
          .omni-web-notif-card:hover {
            background: #ffffff;
            border-color: rgba(41, 169, 235, 0.55);
          }
          .omni-web-notif-host {
            color: #475569;
          }
          .omni-web-notif-body {
            color: #334155;
          }
          .omni-web-notif-close {
            color: #64748b;
          }
          .omni-web-notif-close:hover {
            background: rgba(15, 23, 42, 0.08);
            color: #0f172a;
          }
        }
      `;

      toastRegion = document.createElement('div');
      toastRegion.className = 'omni-web-notif-region';
      toastRegion.setAttribute('popover', 'manual');
      toastRegion.setAttribute('role', 'region');
      toastRegion.setAttribute('aria-label', 'Tab unread notifications');
      toastShadow.append(styleEl, toastRegion);
    }

    return toastRegion;
  }

  function syncToastRegionVisibility() {
    if (!toastRegion) return;
    const hasCards = activeToastCards.size > 0;
    try {
      if (hasCards) {
        if (!toastRegion.matches?.(':popover-open')) {
          toastRegion.showPopover?.();
        }
      } else if (toastRegion.matches?.(':popover-open')) {
        toastRegion.hidePopover?.();
      }
    } catch (_e) {
      toastRegion.classList.toggle('is-fallback-open', hasCards);
    }
  }

  function dismissToastCard(cardKey) {
    const rec = activeToastCards.get(cardKey);
    if (!rec) return;
    clearTimeout(rec.timer);
    rec.card.remove();
    activeToastCards.delete(cardKey);
    syncToastRegionVisibility();
  }

  function showOmniToastCard(toast) {
    if (!toast || settings.enabled === false || settings.floatingAlerts === false) return;
    const region = ensureToastUi();
    if (!region) return;

    const cardKey = String(toast.tabId || toast.host || Date.now());
    if (activeToastCards.has(cardKey)) {
      dismissToastCard(cardKey);
    }
    while (activeToastCards.size >= 3) {
      const oldestKey = activeToastCards.keys().next().value;
      if (!oldestKey) break;
      dismissToastCard(oldestKey);
    }

    const card = document.createElement('div');
    card.className = 'omni-web-notif-card';
    card.tabIndex = 0;
    card.setAttribute('role', 'group');

    const brandColor = toast.brandColor || '#29A9EB';
    if (isSafeImgUrl(toast.faviconUrl)) {
      const img = document.createElement('img');
      img.className = 'omni-web-notif-icon';
      img.src = toast.faviconUrl;
      img.alt = '';
      card.appendChild(img);
    } else {
      const mono = document.createElement('span');
      mono.className = 'omni-web-notif-mono';
      mono.style.background = brandColor;
      mono.textContent = String(toast.host || toast.title || 'O').charAt(0).toUpperCase();
      card.appendChild(mono);
    }

    const copy = document.createElement('div');
    copy.className = 'omni-web-notif-copy';

    const head = document.createElement('div');
    head.className = 'omni-web-notif-head';

    const hostEl = document.createElement('span');
    hostEl.className = 'omni-web-notif-host';
    hostEl.textContent = String(toast.host || 'Tab');
    head.appendChild(hostEl);

    if (toast.badgeText || Number(toast.count) > 0) {
      const pill = document.createElement('span');
      pill.className = 'omni-web-notif-pill';
      pill.style.setProperty('--badge-bg', brandColor);
      pill.textContent = `${toast.badgeText || toast.count} new`;
      head.appendChild(pill);
    }

    const titleEl = document.createElement('div');
    titleEl.className = 'omni-web-notif-title';
    titleEl.textContent = String(toast.title || toast.host || 'Notification');
    copy.append(head, titleEl);

    if (toast.body) {
      const bodyEl = document.createElement('div');
      bodyEl.className = 'omni-web-notif-body';
      bodyEl.textContent = String(toast.body);
      copy.appendChild(bodyEl);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'omni-web-notif-close';
    closeBtn.setAttribute('aria-label', 'Dismiss');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      dismissToastCard(cardKey);
    });

    card.append(copy, closeBtn);

    const scheduleAutoHide = () => {
      const rec = activeToastCards.get(cardKey);
      if (!rec) return;
      clearTimeout(rec.timer);
      rec.timer = setTimeout(() => dismissToastCard(cardKey), TOAST_AUTO_HIDE_MS);
    };
    const pauseAutoHide = () => {
      const rec = activeToastCards.get(cardKey);
      if (rec) clearTimeout(rec.timer);
    };
    const focusSourceTab = () => {
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage && toast.tabId) {
        try {
          chrome.runtime.sendMessage({ type: 'focus-tab', tabId: toast.tabId }, () => {
            void chrome.runtime.lastError;
          });
        } catch (_e) {}
      }
      dismissToastCard(cardKey);
    };

    card.addEventListener('pointerenter', pauseAutoHide);
    card.addEventListener('focusin', pauseAutoHide);
    card.addEventListener('pointerleave', scheduleAutoHide);
    card.addEventListener('focusout', scheduleAutoHide);
    card.addEventListener('click', focusSourceTab);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        focusSourceTab();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        dismissToastCard(cardKey);
      }
    });

    region.appendChild(card);
    activeToastCards.set(cardKey, { card, timer: 0 });
    syncToastRegionVisibility();
    scheduleAutoHide();
  }

  async function runSync() {
    if (!document || !document.documentElement) return;
    hydrateAppBadgeFromDomDataset();
    refreshStaticFavicon();
    captureTitleState();

    if (Core.isKnownCommHost(host)) {
      const domRes = Core.extractSiteDomUnread(document, host);
      live.domCount = domRes.count;
      live.domDot = domRes.dot;
      live.preferDomOverTitle = domRes.preferDomOverTitle;
    } else {
      live.domCount = 0;
      live.domDot = false;
      live.preferDomOverTitle = false;
    }

    const effective = Core.computeEffectiveUnread({
      appBadgeCount: live.appBadgeCount,
      appBadgeFlag: live.appBadgeFlag,
      titleCount: live.titleCount,
      titleDot: live.titleDot,
      domCount: live.domCount,
      domDot: live.domDot,
      notifCount: live.notifCount,
      preferDomOverTitle: live.preferDomOverTitle,
    });

    const brandColor = Core.resolveBrandBadgeColor(host, live.siteCleanTitle || document.title);
    applyTitleState(effective);
    reportToBackground(effective, brandColor);

    if (isHostMuted() || (effective.count <= 0 && !effective.dot)) {
      if (live.lastRenderedKey !== '' && live.lastRenderedKey !== 'clear') {
        restoreOriginalFaviconLinks();
      }
      live.lastRenderedKey = 'clear';
      return;
    }

    const badgeStyle =
      settings.badgeStyle === 'corner'
        ? 'corner'
        : settings.badgeStyle === 'omni-morph'
          ? 'omni-morph'
          : 'red-dot';
    const renderKey =
      badgeStyle === 'red-dot'
        ? `red-dot|${live.faviconFetchDone ? 1 : 0}|${live.staticFaviconDataUrl.slice(0, 64)}`
        : `${badgeStyle}|${effective.badgeText}|${effective.dot ? 1 : 0}|${brandColor}|${live.staticFaviconDataUrl.slice(0, 64)}`;
    if (renderKey === live.lastRenderedKey) return;
    if (!canRenderFaviconNow()) {
      scheduleSync(550);
      return;
    }

    live.lastRenderedKey = renderKey;
    const img = await loadImage(live.staticFaviconDataUrl);
    if (isHostMuted() || live.lastRenderedKey !== renderKey) return;

    if (badgeStyle === 'red-dot') {
      const dotUrl = renderRedDotOverlayDataUrl(img, brandColor);
      if (!dotUrl) {
        live.lastRenderedKey = '';
        return;
      }
      stopMorphLoop();
      applyFaviconDataUrl(dotUrl, 'red-dot', 'dot');
      return;
    }

    if (badgeStyle === 'corner') {
      const dataUrl = renderCornerBadgeDataUrl(img, effective.badgeText, effective.dot, brandColor);
      if (dataUrl) {
        stopMorphLoop();
        applyFaviconDataUrl(dataUrl, 'corner', 'corner');
      }
      return;
    }

    // Default 1:1 Omni Browser mode
    if (!effective.badgeText && effective.dot) {
      const dotUrl = renderDotOverlayIconDataUrl(img, brandColor);
      if (dotUrl) {
        stopMorphLoop();
        applyFaviconDataUrl(dotUrl, 'dot', 'dot');
      }
      return;
    }

    const badgeFrame = renderOmniFullCircleBadgeDataUrl(effective.badgeText, brandColor);
    const iconFrame = renderCleanFullIconDataUrl(img);
    if (badgeFrame) {
      startMorphLoop(badgeFrame, iconFrame);
    }
  }

  function scheduleSync(delayMs = 200) {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      void runSync();
    }, delayMs);
  }

  function setupObservers() {
    let headObs = null;
    let headObsTarget = null;
    const startHeadObserver = () => {
      const target = document.head || document.documentElement;
      if (!target || typeof MutationObserver !== 'function') return;
      if (headObsTarget === target && headObs) return;
      if (headObs) {
        headObs.disconnect();
        headObs = null;
      }
      headObsTarget = target;
      headObs = new MutationObserver((mutations) => {
        if (isApplyingFavicon || isApplyingTitle) return;
        let relevant = false;
        for (const m of mutations) {
          if (m.target && (m.target.nodeName === 'TITLE' || m.target.nodeName === 'HEAD')) {
            relevant = true;
            break;
          }
          for (const n of m.addedNodes || []) {
            if (n.nodeName === 'TITLE' || (n.nodeName === 'LINK' && n.dataset?.omniTabBadge !== '1')) {
              relevant = true;
              break;
            }
          }
          if (m.type === 'attributes' && m.target?.nodeName === 'LINK') {
            if (m.target.dataset?.omniTabBadge === '1') {
              // Site mutated our badge link directly: invalidate cache and re-apply
              if (
                m.target.getAttribute('rel') !== 'icon' ||
                (live.activeAppliedHref && m.target.href !== live.activeAppliedHref)
              ) {
                live.lastRenderedKey = '';
                relevant = true;
                break;
              }
            } else {
              relevant = true;
              break;
            }
          }
          if (relevant) break;
        }
        if (relevant) scheduleSync(150);
      });
      headObs.observe(target, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['href', 'rel'],
      });
    };

    const startBodyObserver = () => {
      if (!Core.isKnownCommHost(host) || !document.body || typeof MutationObserver !== 'function') {
        return;
      }
      const bodyObs = new MutationObserver(() => {
        if (bodyObserverTimer) return;
        bodyObserverTimer = setTimeout(() => {
          bodyObserverTimer = 0;
          scheduleSync(150);
        }, 600);
      });
      bodyObs.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['aria-label', 'hidden', 'class'],
      });
      if (!heartbeatTimer) {
        heartbeatTimer = setInterval(() => {
          if (!isHostMuted() && document.body) {
            void runSync();
          }
        }, 3500);
      }
    };

    if (document.head || document.documentElement) {
      startHeadObserver();
    }
    if (document.body) {
      startBodyObserver();
    } else {
      document.addEventListener(
        'DOMContentLoaded',
        () => {
          startHeadObserver();
          startBodyObserver();
          scheduleSync(100);
        },
        { once: true }
      );
    }
  }

  window.addEventListener(SIGNAL_EVENT, (ev) => {
    const detail = ev && ev.detail;
    if (!detail || typeof detail !== 'object') return;
    if (detail.type === 'app-badge') {
      hydrateAppBadgeFromDomDataset();
      const cleared = Boolean(detail.cleared);
      live.appBadgeCount = cleared ? 0 : Math.max(0, Number(detail.count) || 0);
      live.appBadgeFlag = !cleared && Boolean(detail.flag) && live.appBadgeCount === 0;
      if (cleared) {
        live.notifCount = 0;
        live.lastNotifTitle = '';
        live.lastNotifBody = '';
      }
      scheduleSync(40);
      return;
    }
    if (detail.type === 'web-notification') {
      const isBg = document.visibilityState !== 'visible' || !document.hasFocus();
      live.lastNotifTitle = String(detail.title || '');
      live.lastNotifBody = String(detail.body || '');
      live.pendingNewNotification = true;
      if (isBg) {
        live.notifCount = Math.min(999, live.notifCount + 1);
      }
      scheduleSync(40);
    }
  });

  function clearForegroundNotifications() {
    if (live.notifCount > 0 || live.lastNotifTitle) {
      live.notifCount = 0;
      live.lastNotifTitle = '';
      live.lastNotifBody = '';
      scheduleSync(50);
    }
  }

  window.addEventListener('focus', clearForegroundNotifications);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (morphFrames.badgeFrame && !isHostMuted()) {
        clearTimeout(morphTimer);
        morphTimer = 0;
        morphPhase = 'badge';
        applyFaviconDataUrl(morphFrames.badgeFrame, 'omni-morph', 'badge');
      }
      return;
    }
    if (document.visibilityState === 'visible') {
      clearForegroundNotifications();
      scheduleSync(80);
      if (
        morphFrames.badgeFrame &&
        morphFrames.iconFrame &&
        morphFrames.badgeFrame !== morphFrames.iconFrame &&
        !prefersReducedMotion() &&
        !morphTimer &&
        !isHostMuted()
      ) {
        startMorphLoop(morphFrames.badgeFrame, morphFrames.iconFrame);
      }
    }
  });

  if (typeof chrome !== 'undefined') {
    if (chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener((msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'clear-notif-unread') {
          clearForegroundNotifications();
        } else if (msg.type === 'show-omni-toast' && msg.toast) {
          showOmniToastCard(msg.toast);
        } else if (msg.type === 'dismiss-omni-toast') {
          if (msg.tabId) {
            dismissToastCard(String(msg.tabId));
          } else {
            for (const key of Array.from(activeToastCards.keys())) {
              dismissToastCard(key);
            }
          }
        }
      });
    }
    if (chrome.storage?.local) {
      chrome.storage.local.get('omniBadgeSettings', (res) => {
        if (chrome.runtime.lastError) return;
        if (res && res.omniBadgeSettings) {
          settings = Object.assign({}, DEFAULT_SETTINGS, res.omniBadgeSettings);
          live.lastRenderedKey = '';
          scheduleSync(40);
        }
      });
    }
    if (chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'local' && changes.omniBadgeSettings) {
          settings = Object.assign({}, DEFAULT_SETTINGS, changes.omniBadgeSettings.newValue || {});
          live.lastRenderedKey = '';
          scheduleSync(20);
        }
      });
    }
  }

  setupObservers();
  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    scheduleSync(80);
  }
})();
