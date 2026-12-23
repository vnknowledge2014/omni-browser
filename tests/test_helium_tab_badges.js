'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(ROOT, 'app/extensions/omni-tab-badges-ext');
const FLAKE_PATH = path.join(ROOT, 'flake.nix');

const Core = require(path.join(EXT_DIR, 'badge_core.js'));

function makeEl({
  textContent = '',
  attrs = {},
  className = '',
  hidden = false,
  childrenBySel = {},
  closestEl = null,
} = {}) {
  const classes = new Set(String(className).split(/\s+/).filter(Boolean));
  const attrMap = Object.assign({}, attrs);
  if (hidden) attrMap.hidden = '';
  return {
    textContent,
    className,
    classList: {
      length: classes.size,
      contains: (c) => classes.has(c),
    },
    closest: (sel) => {
      if (typeof closestEl === 'function') return closestEl(sel);
      return closestEl && closestEl.matchSel && sel.includes(closestEl.matchSel) ? closestEl : null;
    },
    hasAttribute: (k) => Object.prototype.hasOwnProperty.call(attrMap, k),
    getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrMap, k) ? attrMap[k] : null),
    querySelector: (sel) => (childrenBySel[sel] && childrenBySel[sel][0]) || null,
    querySelectorAll: (sel) => childrenBySel[sel] || [],
  };
}

function makeMockDoc(map) {
  function lookupAll(sel) {
    if (Array.isArray(map[sel])) return map[sel];
    const parts = String(sel)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const out = [];
    for (const part of parts) {
      if (Array.isArray(map[part])) out.push(...map[part]);
    }
    return out;
  }
  return {
    querySelector: (sel) => lookupAll(sel)[0] || null,
    querySelectorAll: (sel) => lookupAll(sel),
  };
}

test('parseTitleUnread handles comm apps, Gmail/Outlook EN+VI, dots, and blocks false positives', () => {
  assert.deepEqual(Core.parseTitleUnread('(5) Telegram', 'web.telegram.org'), {
    count: 5,
    badgeText: '5',
    dot: false,
    cleanTitle: 'Telegram',
  });

  assert.deepEqual(Core.parseTitleUnread('[12] Slack | Engineering', 'acme.slack.com'), {
    count: 12,
    badgeText: '12',
    dot: false,
    cleanTitle: 'Slack | Engineering',
  });

  assert.deepEqual(Core.parseTitleUnread('(142) Messenger', 'www.messenger.com'), {
    count: 142,
    badgeText: '99+',
    dot: false,
    cleanTitle: 'Messenger',
  });

  assert.deepEqual(Core.parseTitleUnread('(99+) Messenger', 'www.messenger.com'), {
    count: 99,
    badgeText: '99+',
    dot: false,
    cleanTitle: 'Messenger',
  });

  assert.deepEqual(Core.parseTitleUnread('• Discord', 'discord.com'), {
    count: 0,
    badgeText: '',
    dot: true,
    cleanTitle: 'Discord',
  });

  assert.deepEqual(Core.parseTitleUnread('* Slack - #general', 'acme.slack.com'), {
    count: 0,
    badgeText: '',
    dot: true,
    cleanTitle: 'Slack - #general',
  });

  assert.deepEqual(
    Core.parseTitleUnread('Inbox (12) - anna@gmail.com - Gmail', 'mail.google.com'),
    {
      count: 12,
      badgeText: '12',
      dot: false,
      cleanTitle: 'Inbox - anna@gmail.com - Gmail',
    }
  );

  assert.deepEqual(
    Core.parseTitleUnread('Hộp thư đến (7) - anna@gmail.com - Gmail', 'mail.google.com'),
    {
      count: 7,
      badgeText: '7',
      dot: false,
      cleanTitle: 'Hộp thư đến - anna@gmail.com - Gmail',
    }
  );

  assert.deepEqual(
    Core.parseTitleUnread('Mail - anna@outlook.com (5)', 'outlook.live.com'),
    {
      count: 5,
      badgeText: '5',
      dot: false,
      cleanTitle: 'Mail - anna@outlook.com',
    }
  );

  // Telegram Web A bare PageTitleNotifications EN + VI (only on known comm hosts)
  assert.deepEqual(Core.parseTitleUnread('6 new messages', 'web.telegram.org'), {
    count: 6,
    badgeText: '6',
    dot: false,
    cleanTitle: '6 new messages',
    isTransientNotifTitle: true,
  });
  assert.deepEqual(Core.parseTitleUnread('4 tin nhắn mới', 'web.telegram.org'), {
    count: 4,
    badgeText: '4',
    dot: false,
    cleanTitle: '4 tin nhắn mới',
    isTransientNotifTitle: true,
  });
  assert.equal(Core.parseTitleUnread('6 new messages', 'example.com').count, 0);

  // Guardrails: non-communication pages must not match trailing/metadata parens
  for (const safeTitle of [
    'Invoice (2) - Google Docs',
    'Lo-fi Music (2026) - YouTube',
    'C (programming language) - Wikipedia',
    'Fix login (#123) · owner/repo',
    '(0) Empty',
    '(2026) Roadmap',
  ]) {
    const res = Core.parseTitleUnread(safeTitle, 'docs.google.com');
    assert.equal(res.count, 0, `expected 0 unread count for "${safeTitle}"`);
    assert.equal(res.dot, false, `expected no unread dot for "${safeTitle}"`);
  }
});

test('resolveBrandBadgeColor and isKnownCommHost cover target web apps accurately', () => {
  assert.equal(Core.resolveBrandBadgeColor('web.telegram.org', ''), '#29A9EB');
  assert.equal(Core.resolveBrandBadgeColor('chat.zalo.me', ''), '#0068FF');
  assert.equal(Core.resolveBrandBadgeColor('www.messenger.com', ''), '#0084FF');
  assert.equal(Core.resolveBrandBadgeColor('www.facebook.com', ''), '#1877F2');
  assert.equal(Core.resolveBrandBadgeColor('discord.com', ''), '#5865F2');
  assert.equal(Core.resolveBrandBadgeColor('web.whatsapp.com', ''), '#25D366');
  assert.equal(Core.resolveBrandBadgeColor('team.slack.com', ''), '#E01E5A');
  assert.equal(Core.resolveBrandBadgeColor('mail.google.com', ''), '#EA4335');
  assert.equal(Core.resolveBrandBadgeColor('outlook.live.com', ''), '#0078D4');
  assert.equal(Core.resolveBrandBadgeColor('mail.proton.me', ''), '#6D4AFF');
  assert.equal(Core.resolveBrandBadgeColor('mail.yahoo.com', ''), '#6001D2');
  assert.equal(Core.resolveBrandBadgeColor('app.fastmail.com', ''), '#2672EC');
  assert.equal(Core.resolveBrandBadgeColor('teams.microsoft.com', ''), '#6264A7');
  assert.equal(Core.resolveBrandBadgeColor('x.com', ''), '#1D9BF0');
  assert.equal(Core.resolveBrandBadgeColor('github.com', ''), '#2F81F7');
  assert.equal(Core.resolveBrandBadgeColor('example.com', 'Random Article'), '#FF3B30');

  assert.equal(Core.isKnownCommHost('chat.zalo.me'), true);
  assert.equal(Core.isKnownCommHost('mail.google.com'), true);
  assert.equal(Core.isKnownCommHost('docs.google.com'), false);
});

test('extractSiteDomUnread parses Gmail, Outlook, Telegram, Zalo, Facebook, WhatsApp, Discord, Slack, Teams, GitHub, X', () => {
  const gmailDoc = makeMockDoc({
    'a[href*="#inbox"] .bsU': [makeEl({ textContent: '12' })],
  });
  assert.deepEqual(Core.extractSiteDomUnread(gmailDoc, 'mail.google.com'), {
    count: 12,
    dot: false,
    preferDomOverTitle: true,
  });

  const outlookDoc = makeMockDoc({
    '[data-folder-name="inbox"]': [makeEl({ attrs: { 'aria-label': 'Inbox 8 unread' } })],
  });
  assert.deepEqual(Core.extractSiteDomUnread(outlookDoc, 'outlook.live.com'), {
    count: 8,
    dot: false,
    preferDomOverTitle: true,
  });

  const tgDoc = makeMockDoc({
    '[data-filter-id="0"] .Badge': [makeEl({ textContent: '4' })],
    '.Badge:not(.muted)': [makeEl({ textContent: '4' }), makeEl({ textContent: '99', className: 'Badge muted' })],
  });
  assert.deepEqual(Core.extractSiteDomUnread(tgDoc, 'web.telegram.org'), {
    count: 4,
    dot: false,
    preferDomOverTitle: true,
  });

  const tgMutedDoc = makeMockDoc({
    '.Badge:not(.muted)': [makeEl({ textContent: '5', className: 'Badge muted' })],
  });
  assert.equal(Core.extractSiteDomUnread(tgMutedDoc, 'web.telegram.org').count, 0);

  // Web A (Ajaxy/telegram-tt) folder tab active badge takes precedence over individual chat rows
  const tgWebAFolderDoc = makeMockDoc({
    '.TabList .Tab:first-child .badge.Tab__badge--active': [makeEl({ textContent: '7', className: 'badge Tab__badge--active' })],
    '[data-testid="chat-unread"]': [makeEl({ textContent: '3', className: 'ChatBadge_badge__a1b2' }), makeEl({ textContent: '9', className: 'ChatBadge_badge__a1b2' })],
  });
  assert.deepEqual(Core.extractSiteDomUnread(tgWebAFolderDoc, 'web.telegram.org'), {
    count: 7,
    dot: false,
    preferDomOverTitle: true,
  });

  // Web A CSS Module hashed classes on [data-testid="chat-unread"] (skip muted & archive)
  const archivedEl = {
    textContent: '88',
    className: 'ChatBadge_badge__a1b2',
    closest: (sel) => (sel.includes('Archive') ? {} : null),
  };
  const tgWebAChatsDoc = makeMockDoc({
    '[data-testid="chat-unread"]': [
      makeEl({ textContent: '3', className: 'ChatBadge_badge__a1b2' }),
      makeEl({ textContent: '2', className: 'ChatBadge_badge__a1b2' }),
      makeEl({ textContent: '', className: 'ChatBadge_badge__a1b2' }), // mark-as-unread empty badge -> 1
      makeEl({ textContent: '99', className: 'ChatBadge_badge__a1b2 ChatBadge_muted__c3d4' }),
      archivedEl,
    ],
  });
  assert.deepEqual(Core.extractSiteDomUnread(tgWebAChatsDoc, 'web.telegram.org'), {
    count: 6,
    dot: false,
    preferDomOverTitle: true,
  });

  // Compact counts ("1.2K") & Telegram Web K & favicon-unread fallback
  const tgCompactDoc = makeMockDoc({
    '[data-testid="chat-unread"]': [makeEl({ textContent: '1.2K', className: 'ChatBadge_badge__x9' })],
  });
  assert.equal(Core.extractSiteDomUnread(tgCompactDoc, 'web.telegram.org').count, 999);

  const tgWebKDoc = makeMockDoc({
    '.chatlist-chat .dialog-subtitle-badge.is-unread:not(.is-muted), .Badge:not(.muted), .badge-unread:not(.is-muted)': [
      makeEl({ textContent: '4', className: 'dialog-subtitle-badge is-unread' }),
    ],
  });
  assert.equal(Core.extractSiteDomUnread(tgWebKDoc, 'web.telegram.org').count, 4);

  const tgFavFallbackDoc = makeMockDoc({
    'link[href*="favicon-unread"]': [makeEl({ attrs: { href: '/a/favicon-unread.svg' } })],
  });
  assert.deepEqual(Core.extractSiteDomUnread(tgFavFallbackDoc, 'web.telegram.org'), {
    count: 0,
    dot: true,
    preferDomOverTitle: false,
  });

  assert.equal(
    Core.normalizeCleanFaviconHref('https://web.telegram.org/a/favicon-unread.svg', 'web.telegram.org'),
    'https://web.telegram.org/a/favicon.svg'
  );

  // Telegram Web A 13.0.5: .unread-count.active total, hashed folder spans, and muted .icon-muted exclusion
  const scrollDownCounter = makeEl({
    textContent: '99',
    className: 'unread-count active',
    closestEl: { matchSel: 'ScrollDownButton' },
  });
  const qbTotalDoc = makeMockDoc({
    '.unread-count.active': [scrollDownCounter, makeEl({ textContent: '6', className: 'unread-count active' })],
  });
  assert.deepEqual(Core.extractSiteDomUnread(qbTotalDoc, 'web.telegram.org'), {
    count: 6,
    dot: false,
    preferDomOverTitle: true,
  });

  const mutedChatRow = {
    matchSel: 'ListItem',
    querySelector: (sel) => (sel === '.icon-muted' ? {} : null),
  };
  const hashedChatsDoc = makeMockDoc({
    '[data-testid="chat-unread"]': [
      makeEl({ textContent: '2', className: 'NT-X2xr9 npoDLolY' }),
      makeEl({ textContent: '4', className: 'NT-X2xr9 npoDLolY' }),
      makeEl({ textContent: '99', className: 'NT-X2xr9 yf73Yld8 npoDLolY', closestEl: mutedChatRow }),
    ],
  });
  assert.deepEqual(Core.extractSiteDomUnread(hashedChatsDoc, 'web.telegram.org'), {
    count: 6,
    dot: false,
    preferDomOverTitle: true,
  });

  const hashedFolderActiveDoc = makeMockDoc({
    '.ChatFolders .TabList .Tab:first-child span': [makeEl({ textContent: '6', className: 'LLfvn-Uz RbmAYSe4' })],
  });
  assert.equal(Core.extractSiteDomUnread(hashedFolderActiveDoc, 'web.telegram.org').count, 6);

  const hashedFolderMutedOnlyDoc = makeMockDoc({
    '.ChatFolders .TabList .Tab:first-child span': [makeEl({ textContent: '15', className: 'LLfvn-Uz' })],
  });
  assert.equal(Core.extractSiteDomUnread(hashedFolderMutedOnlyDoc, 'web.telegram.org').count, 0);

  const zaloDoc = makeMockDoc({
    '[data-id="div_Main_TabMsg"] .num': [makeEl({ textContent: '6' })],
  });
  assert.deepEqual(Core.extractSiteDomUnread(zaloDoc, 'chat.zalo.me'), {
    count: 6,
    dot: false,
    preferDomOverTitle: false,
  });

  const fbDoc = makeMockDoc({
    '[aria-label*="Messenger"]': [
      makeEl({ attrs: { 'aria-label': 'Messenger, 3 tin nhắn chưa đọc' } }),
    ],
    '[aria-label*="Notifications"]': [
      makeEl({ attrs: { 'aria-label': 'Notifications, 5 unread' } }),
    ],
  });
  assert.deepEqual(Core.extractSiteDomUnread(fbDoc, 'www.facebook.com'), {
    count: 8,
    dot: false,
    preferDomOverTitle: true,
  });

  const waDoc = makeMockDoc({
    '#pane-side [aria-label*="unread message"]': [
      makeEl({ attrs: { 'aria-label': '2 unread messages' } }),
      makeEl({ attrs: { 'aria-label': '1 unread message' } }),
    ],
  });
  assert.equal(Core.extractSiteDomUnread(waDoc, 'web.whatsapp.com').count, 3);

  const discordDoc = makeMockDoc({
    'nav [class*="numberBadge"]': [makeEl({ textContent: '2' }), makeEl({ textContent: '5' })],
  });
  assert.equal(Core.extractSiteDomUnread(discordDoc, 'discord.com').count, 7);

  const slackDoc = makeMockDoc({
    '.p-channel_sidebar__channel--unread': [makeEl({ className: 'p-channel_sidebar__channel--unread' })],
  });
  assert.equal(Core.extractSiteDomUnread(slackDoc, 'acme.slack.com').dot, true);

  const teamsDoc = makeMockDoc({
    '[data-tid="chat-badge"]': [makeEl({ textContent: '4' })],
    '[data-tid="activity-badge"]': [makeEl({ textContent: '3' })],
  });
  assert.equal(Core.extractSiteDomUnread(teamsDoc, 'teams.microsoft.com').count, 7);

  const ghDoc = makeMockDoc({
    '[data-target="notification-indicator.badge"]:not([hidden])': [makeEl({ className: 'mail-status unread' })],
  });
  assert.deepEqual(Core.extractSiteDomUnread(ghDoc, 'github.com'), {
    count: 0,
    dot: true,
    preferDomOverTitle: true,
  });

  const xDoc = makeMockDoc({
    'a[href="/notifications"] [aria-label]': [makeEl({ attrs: { 'aria-label': '9 unread items' } })],
  });
  assert.equal(Core.extractSiteDomUnread(xDoc, 'x.com').count, 9);
});

test('computeEffectiveUnread & computeTitleUpdate enforce precedence and clean prefix/restore', () => {
  // setAppBadge wins over DOM/title/notif
  assert.deepEqual(
    Core.computeEffectiveUnread({
      appBadgeCount: 11,
      titleCount: 3,
      domCount: 5,
      notifCount: 2,
      preferDomOverTitle: true,
    }),
    { count: 11, badgeText: '11', dot: false, source: 'app-badge' }
  );

  // preferDomOverTitle lets Gmail/Facebook DOM beat generic/stale title
  assert.deepEqual(
    Core.computeEffectiveUnread({
      titleCount: 2,
      domCount: 14,
      preferDomOverTitle: true,
    }),
    { count: 14, badgeText: '14', dot: false, source: 'dom' }
  );

  // Notification fallback when no count present
  assert.deepEqual(
    Core.computeEffectiveUnread({ notifCount: 4 }),
    { count: 4, badgeText: '4', dot: false, source: 'notification' }
  );

  // Gmail title prefix elevation without duplicating "(12)"
  const gmailUpdate = Core.computeTitleUpdate({
    currentTitle: 'Inbox (12) - anna@gmail.com - Gmail',
    siteRawTitle: 'Inbox (12) - anna@gmail.com - Gmail',
    siteCleanTitle: 'Inbox - anna@gmail.com - Gmail',
    lastWrittenTitle: '',
    badgeText: '12',
    dot: false,
    syncTitlePrefix: true,
  });
  assert.deepEqual(gmailUpdate, {
    shouldUpdate: true,
    nextTitle: '(12) Inbox - anna@gmail.com - Gmail',
  });

  // Never double-prefix "(12) (12)"
  const noDouble = Core.computeTitleUpdate({
    currentTitle: '(12) Inbox - anna@gmail.com - Gmail',
    siteRawTitle: 'Inbox (12) - anna@gmail.com - Gmail',
    siteCleanTitle: 'Inbox - anna@gmail.com - Gmail',
    lastWrittenTitle: '(12) Inbox - anna@gmail.com - Gmail',
    badgeText: '12',
    dot: false,
    syncTitlePrefix: true,
  });
  assert.equal(noDouble.shouldUpdate, false);

  // Clean restore to original site title when count clears to 0
  const restore = Core.computeTitleUpdate({
    currentTitle: '(12) Inbox - anna@gmail.com - Gmail',
    siteRawTitle: 'Inbox - anna@gmail.com - Gmail',
    siteCleanTitle: 'Inbox - anna@gmail.com - Gmail',
    lastWrittenTitle: '(12) Inbox - anna@gmail.com - Gmail',
    badgeText: '',
    dot: false,
    syncTitlePrefix: true,
  });
  assert.deepEqual(restore, {
    shouldUpdate: true,
    nextTitle: 'Inbox - anna@gmail.com - Gmail',
  });

  // Zalo Web setAppBadge elevation and clean restore on clearAppBadge
  const zaloBadge = Core.computeTitleUpdate({
    currentTitle: 'Zalo Web',
    siteRawTitle: 'Zalo Web',
    siteCleanTitle: 'Zalo Web',
    lastWrittenTitle: '',
    badgeText: '4',
    dot: false,
    syncTitlePrefix: true,
  });
  assert.deepEqual(zaloBadge, {
    shouldUpdate: true,
    nextTitle: '(4) Zalo Web',
  });
  const zaloRestore = Core.computeTitleUpdate({
    currentTitle: '(4) Zalo Web',
    siteRawTitle: 'Zalo Web',
    siteCleanTitle: 'Zalo Web',
    lastWrittenTitle: '(4) Zalo Web',
    badgeText: '',
    dot: false,
    syncTitlePrefix: true,
  });
  assert.deepEqual(zaloRestore, {
    shouldUpdate: true,
    nextTitle: 'Zalo Web',
  });
});

test('MV3 extension contracts, real PNG icons, Modern Web Guidance popup, and flake.nix wiring', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.permissions.includes('tabs'));
  assert.ok(manifest.permissions.includes('storage'));
  assert.equal(manifest.action.default_popup, 'popup.html');
  assert.equal(manifest.background.service_worker, 'background.js');

  const worlds = manifest.content_scripts.map((cs) => cs.world);
  assert.deepEqual(worlds.sort(), ['ISOLATED', 'MAIN']);

  // Verify real PNG header & exact dimensions for 16, 48, 128 icons
  for (const dim of [16, 48, 128]) {
    const iconRel = manifest.icons[String(dim)];
    assert.ok(iconRel, `manifest.icons.${dim} missing`);
    const buf = fs.readFileSync(path.join(EXT_DIR, iconRel));
    assert.deepEqual(
      Array.from(buf.subarray(0, 8)),
      [137, 80, 78, 71, 13, 10, 26, 10],
      `icon-${dim}.png must have PNG magic header`
    );
    assert.equal(buf.toString('ascii', 12, 16), 'IHDR');
    assert.equal(buf.readUInt32BE(16), dim);
    assert.equal(buf.readUInt32BE(20), dim);
  }

  const popupHtml = fs.readFileSync(path.join(EXT_DIR, 'popup.html'), 'utf8');
  assert.match(popupHtml, /<meta\s+name="color-scheme"\s+content="light dark">/i);
  assert.doesNotMatch(popupHtml, /<script(?![^>]*\bsrc=)[^>]*>/i);
  assert.doesNotMatch(popupHtml, /\son[a-z]+\s*=/i);

  const popupCss = fs.readFileSync(path.join(EXT_DIR, 'popup.css'), 'utf8');
  assert.match(popupCss, /color-scheme:\s*light dark/);
  assert.match(popupCss, /light-dark\(/);
  assert.match(popupCss, /prefers-color-scheme:\s*dark/);

  const bgSrc = fs.readFileSync(path.join(EXT_DIR, 'background.js'), 'utf8');
  assert.match(bgSrc, /chrome\.storage\.session/);
  assert.match(bgSrc, /chrome\.windows\.update/);
  assert.match(bgSrc, /floatingAlerts/);
  assert.match(bgSrc, /show-omni-toast/);
  assert.match(bgSrc, /upscaleSmallSvgBytes/);
  assert.match(bgSrc, /image\/svg\+xml/);
  assert.match(bgSrc, /badgeStyle:\s*'red-dot'/);
  assert.match(bgSrc, /syncTitlePrefix:\s*false/);
  assert.doesNotMatch(bgSrc, /chrome\.windows\.query/);
  assert.doesNotMatch(bgSrc, /\.then\s*\(/);

  const mainSrc = fs.readFileSync(path.join(EXT_DIR, 'omni_tab_badge_main.js'), 'utf8');
  assert.match(mainSrc, /omniTabAppBadge/);

  const contentSrc = fs.readFileSync(path.join(EXT_DIR, 'content.js'), 'utf8');
  assert.match(contentSrc, /badgeStyle:\s*'red-dot'/);
  assert.match(contentSrc, /syncTitlePrefix:\s*false/);
  assert.match(contentSrc, /renderRedDotOverlayDataUrl/);
  assert.match(contentSrc, /destination-out/);
  assert.match(contentSrc, /omni-morph/);
  assert.match(contentSrc, /floatingAlerts/);
  assert.match(contentSrc, /show-omni-toast/);
  assert.match(contentSrc, /popover',\s*'manual'/);
  assert.match(contentSrc, /omniPhase/);
  assert.match(contentSrc, /scoreFaviconCandidate/);
  assert.match(contentSrc, /adjustHexBrightness/);
  assert.match(contentSrc, /actualBoundingBoxAscent/);
  assert.match(contentSrc, /actualBoundingBoxDescent/);
  assert.match(contentSrc, /imageSmoothingQuality\s*=\s*'high'/);
  assert.match(contentSrc, /visibilityState\s*===\s*'hidden'/);
  assert.match(contentSrc, /scheduleSync\(550\)/);

  const popupJs = fs.readFileSync(path.join(EXT_DIR, 'popup.js'), 'utf8');
  assert.match(popupJs, /badgeStyle:\s*'red-dot'/);
  assert.match(popupHtml, /value="red-dot"/);
  assert.match(popupHtml, /omni-morph/);
  assert.match(popupHtml, /toggle-floating-alerts/);

  const flakeSrc = fs.readFileSync(FLAKE_PATH, 'utf8');
  assert.match(flakeSrc, /mkOmniTabBadgesExt\s*=\s*pkgs:/);
  assert.match(flakeSrc, /omni-tab-badges-ext\s*=\s*omniTabBadgesExt;/);
  assert.match(flakeSrc, /OMNI_HELIUM_DISABLE_TAB_BADGES_EXT/);
});
