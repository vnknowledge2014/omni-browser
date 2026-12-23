(function initOmniTabBadgeCore(root) {
  'use strict';

  const BRAND_BADGE_COLORS = Object.freeze({
    telegram: '#29A9EB',
    zalo: '#0068FF',
    messenger: '#0084FF',
    facebook: '#1877F2',
    discord: '#5865F2',
    whatsapp: '#25D366',
    slack: '#E01E5A',
    gmail: '#EA4335',
    outlook: '#0078D4',
    proton: '#6D4AFF',
    yahoo: '#6001D2',
    fastmail: '#2672EC',
    teams: '#6264A7',
    x: '#1D9BF0',
    threads: '#E1306C',
    instagram: '#E1306C',
    linear: '#5E6AD2',
    github: '#2F81F7',
    notion: '#6E7681',
    youtube: '#FF0033',
    reddit: '#FF4500',
    default: '#FF3B30',
  });

  const KNOWN_COMM_HOSTS = Object.freeze([
    'telegram.org',
    't.me',
    'zalo.me',
    'zalo.vn',
    'messenger.com',
    'facebook.com',
    'fb.com',
    'whatsapp.com',
    'discord.com',
    'slack.com',
    'mail.google.com',
    'outlook.live.com',
    'outlook.office.com',
    'outlook.office365.com',
    'outlook.cloud.microsoft',
    'mail.proton.me',
    'proton.me',
    'mail.yahoo.com',
    'fastmail.com',
    'teams.microsoft.com',
    'teams.live.com',
    'teams.cloud.microsoft',
    'github.com',
    'x.com',
    'twitter.com',
    'threads.net',
    'threads.com',
    'instagram.com',
    'linear.app',
    'notion.so',
    'reddit.com',
  ]);

  const INBOX_TITLE_KEYWORD_RE =
    /\b(?:inbox|mail|unread|messages?|notifications?|chat|messenger|gmail|outlook|yahoo|proton(?:mail)?|fastmail|zalo|telegram|discord|slack|teams)\b|hộp thư|chưa đọc|tin nhắn|thông báo/i;

  function normalizeHost(rawHost) {
    let h = String(rawHost || '').trim().toLowerCase();
    if (!h) return '';
    if (h.includes('://')) {
      try {
        h = new URL(h).hostname.toLowerCase();
      } catch (_e) {}
    }
    return h.replace(/:\d+$/, '').replace(/^www\./, '');
  }

  function hostMatches(host, domain) {
    return host === domain || host.endsWith('.' + domain);
  }

  function isKnownCommHost(hostname) {
    const h = normalizeHost(hostname);
    if (!h) return false;
    return KNOWN_COMM_HOSTS.some((d) => hostMatches(h, d));
  }

  function resolveBrandKey(hostname, title) {
    const h = normalizeHost(hostname);
    const t = String(title || '').toLowerCase();

    if (hostMatches(h, 'telegram.org') || h === 't.me' || h.includes('telegram.') || /\btelegram\b/.test(t)) {
      return 'telegram';
    }
    if (hostMatches(h, 'zalo.me') || hostMatches(h, 'zalo.vn') || h.includes('zalo.') || /\bzalo\b/.test(t)) {
      return 'zalo';
    }
    if (hostMatches(h, 'messenger.com') || /\bmessenger\b/.test(t)) {
      return 'messenger';
    }
    if (hostMatches(h, 'facebook.com') || hostMatches(h, 'fb.com') || /\bfacebook\b/.test(t)) {
      return 'facebook';
    }
    if (hostMatches(h, 'discord.com') || /\bdiscord\b/.test(t)) {
      return 'discord';
    }
    if (hostMatches(h, 'whatsapp.com') || /\bwhatsapp\b/.test(t)) {
      return 'whatsapp';
    }
    if (hostMatches(h, 'slack.com') || /\bslack\b/.test(t)) {
      return 'slack';
    }
    if (h === 'mail.google.com' || /\bgmail\b/.test(t)) {
      return 'gmail';
    }
    if (
      hostMatches(h, 'outlook.live.com') ||
      hostMatches(h, 'outlook.office.com') ||
      hostMatches(h, 'outlook.office365.com') ||
      hostMatches(h, 'outlook.cloud.microsoft') ||
      /\boutlook\b/.test(t)
    ) {
      return 'outlook';
    }
    if (hostMatches(h, 'proton.me') || /\bproton\s*mail\b/.test(t)) {
      return 'proton';
    }
    if (h === 'mail.yahoo.com' || /\byahoo mail\b/.test(t)) {
      return 'yahoo';
    }
    if (hostMatches(h, 'fastmail.com') || /\bfastmail\b/.test(t)) {
      return 'fastmail';
    }
    if (
      hostMatches(h, 'teams.microsoft.com') ||
      hostMatches(h, 'teams.live.com') ||
      hostMatches(h, 'teams.cloud.microsoft')
    ) {
      return 'teams';
    }
    if (h === 'x.com' || hostMatches(h, 'twitter.com')) {
      return 'x';
    }
    if (hostMatches(h, 'threads.net') || hostMatches(h, 'threads.com')) {
      return 'threads';
    }
    if (hostMatches(h, 'instagram.com')) {
      return 'instagram';
    }
    if (hostMatches(h, 'linear.app')) {
      return 'linear';
    }
    if (hostMatches(h, 'github.com')) {
      return 'github';
    }
    if (hostMatches(h, 'notion.so') || hostMatches(h, 'notion.site')) {
      return 'notion';
    }
    if (hostMatches(h, 'youtube.com') || h === 'youtu.be') {
      return 'youtube';
    }
    if (hostMatches(h, 'reddit.com')) {
      return 'reddit';
    }
    return 'default';
  }

  function resolveBrandBadgeColor(hostname, title) {
    const key = resolveBrandKey(hostname, title);
    return BRAND_BADGE_COLORS[key] || BRAND_BADGE_COLORS.default;
  }

  function formatBadgeText(count) {
    const n = Number(count) || 0;
    if (n <= 0) return '';
    return n > 99 ? '99+' : String(Math.floor(n));
  }

  function parseCountToken(token) {
    const raw = String(token || '').trim();
    if (!raw) return null;
    const isPlus = raw.endsWith('+');
    const num = parseInt(raw, 10);
    if (!Number.isFinite(num) || num <= 0) return null;
    if (num >= 1900 && num <= 2100) return null;
    return {
      count: num,
      badgeText: isPlus || num > 99 ? '99+' : String(num),
    };
  }

  function parseTitleUnread(rawTitle, hostname) {
    const original = String(rawTitle || '');
    const trimmed = original.trim();
    if (!trimmed) {
      return { count: 0, badgeText: '', dot: false, cleanTitle: '' };
    }

    const leadMatch = trimmed.match(/^[\(\[]\s*(\d{1,4}\+?)\s*[\)\]]\s*(.+)$/);
    if (leadMatch) {
      const parsed = parseCountToken(leadMatch[1]);
      if (parsed) {
        return {
          count: parsed.count,
          badgeText: parsed.badgeText,
          dot: false,
          cleanTitle: leadMatch[2].trim() || original,
        };
      }
    }

    const leadDot = trimmed.match(/^(?:[•●🔴🟣]|\*)\s+(.+)$/);
    if (leadDot) {
      return {
        count: 0,
        badgeText: '',
        dot: true,
        cleanTitle: leadDot[1].trim() || original,
      };
    }

    const commHost = isKnownCommHost(hostname);
    const trailMatch = trimmed.match(/^(.+?)\s*\((\d{1,3}\+?)\)\s*(?:[-–—|•].*)?$/);
    if (trailMatch) {
      const parsed = parseCountToken(trailMatch[2]);
      if (parsed) {
        if (commHost || INBOX_TITLE_KEYWORD_RE.test(trailMatch[1])) {
          const cleanTitle =
            trimmed.replace(/\s*\(\d{1,3}\+?\)(?=\s*(?:[-–—|•].*)?$)/, '').trim() || original;
          return {
            count: parsed.count,
            badgeText: parsed.badgeText,
            dot: false,
            cleanTitle,
          };
        }
      }
    }

    if (commHost) {
      const notifEnMatch = trimmed.match(
        /^(\d{1,4}\+?)\s+(?:new|unread)\s+(?:messages?|notifications?|chats?|emails?)\b/i
      );
      const notifViMatch = trimmed.match(
        /^(\d{1,4}\+?)\s+(?:tin\s+nhắn|thông\s+báo|thư)\s+(?:mới|chưa\s+đọc)\b/i
      );
      const notifMatch = notifEnMatch || notifViMatch;
      if (notifMatch) {
        const parsed = parseCountToken(notifMatch[1]);
        if (parsed) {
          return {
            count: parsed.count,
            badgeText: parsed.badgeText,
            dot: false,
            cleanTitle: original,
            isTransientNotifTitle: true,
          };
        }
      }
    }

    return { count: 0, badgeText: '', dot: false, cleanTitle: original };
  }

  function safeQuery(rootEl, selector) {
    if (!rootEl || typeof rootEl.querySelector !== 'function') return null;
    try {
      return rootEl.querySelector(selector);
    } catch (_e) {
      return null;
    }
  }

  function safeQueryAll(rootEl, selector) {
    if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return [];
    try {
      return Array.from(rootEl.querySelectorAll(selector) || []);
    } catch (_e) {
      return [];
    }
  }

  function parsePositiveIntFromText(text) {
    const s = String(text || '').trim();
    if (!s) return 0;
    const m = s.match(/\d{1,4}/);
    if (!m) return 0;
    const n = parseInt(m[0], 10);
    return Number.isFinite(n) && n > 0 && !(n >= 1900 && n <= 2100) ? n : 0;
  }

  function parseUnreadAriaCount(label) {
    const s = String(label || '').trim();
    if (!s) return 0;
    let m = s.match(/(\d{1,4})\+?\s*(?:unread|new|chưa đọc|tin nhắn|thông báo|messages?|notifications?)/i);
    if (!m) {
      m = s.match(/(?:unread|chưa đọc|inbox|hộp thư đến|notifications?|thông báo|messenger|tin nhắn)\D{0,16}(\d{1,4})/i);
    }
    if (!m) return 0;
    const n = parseInt(m[1], 10);
    return Number.isFinite(n) && n > 0 && !(n >= 1900 && n <= 2100) ? n : 0;
  }

  function isElementHidden(el) {
    if (!el) return true;
    if (typeof el.hasAttribute === 'function' && el.hasAttribute('hidden')) return true;
    const style = el.style;
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return true;
    return false;
  }

  function hasClass(el, cls) {
    if (!el) return false;
    if (el.classList && typeof el.classList.contains === 'function') {
      return el.classList.contains(cls);
    }
    const cn = String(el.className || '');
    return cn.split(/\s+/).includes(cls);
  }

  function hasMutedClass(el) {
    if (!el) return false;
    if (hasClass(el, 'muted') || hasClass(el, 'is-muted')) return true;
    return /muted/i.test(String(el.className || ''));
  }

  function isMutedGreyBadgeStyle(el) {
    if (!el || typeof getComputedStyle !== 'function') return false;
    try {
      const bg = getComputedStyle(el)?.backgroundColor || '';
      const m = String(bg).match(
        /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i
      );
      if (!m) return false;
      const a = m[4] !== undefined ? Number.parseFloat(m[4]) : 1;
      if (!Number.isFinite(a) || a <= 0.05) return false;
      const r = Number.parseInt(m[1], 10);
      const g = Number.parseInt(m[2], 10);
      const b = Number.parseInt(m[3], 10);
      return Math.max(r, g, b) - Math.min(r, g, b) < 22;
    } catch (_e) {
      return false;
    }
  }

  function isTelegramChatRowMuted(el) {
    if (!el) return false;
    if (hasMutedClass(el) || isMutedGreyBadgeStyle(el)) return true;
    try {
      const row =
        typeof el.closest === 'function' ? el.closest('.ListItem, .Chat, [role="button"]') : null;
      if (row && typeof row.querySelector === 'function' && row.querySelector('.icon-muted')) {
        return true;
      }
    } catch (_e) {}
    return false;
  }

  function parseCompactCount(text) {
    const s = String(text || '').trim();
    if (!s) return 0;
    if (/\d+(?:[.,]\d+)?\s*[KM]\+?$/i.test(s)) {
      return 999;
    }
    return parsePositiveIntFromText(s);
  }

  function normalizeCleanFaviconHref(href, hostname) {
    const raw = String(href || '').trim();
    if (!raw) return '';
    const h = normalizeHost(hostname);
    if (h && hostMatches(h, 'telegram.org')) {
      return raw.replace(/\/favicon-unread((?:-[^/?#]+)?(?:\.[a-z0-9]+)?)([?#].*)?$/i, '/favicon$1$2');
    }
    return raw;
  }

  function extractSiteDomUnread(doc, hostname) {
    const h = normalizeHost(hostname);
    if (!doc || !h) {
      return { count: 0, dot: false, preferDomOverTitle: false };
    }

    // 1. Gmail
    if (h === 'mail.google.com') {
      const selectors = [
        'a[href*="#inbox"] .bsU',
        '[data-tooltip*="Inbox"] .bsU',
        '[aria-label*="Inbox"] .bsU',
        '[aria-label*="Hộp thư đến"] .bsU',
      ];
      for (const sel of selectors) {
        const el = safeQuery(doc, sel);
        if (el && !isElementHidden(el)) {
          const n = parsePositiveIntFromText(el.textContent);
          if (n > 0) return { count: n, dot: false, preferDomOverTitle: true };
        }
      }
      const inboxLinks = safeQueryAll(doc, 'a[href*="#inbox"]');
      for (const link of inboxLinks) {
        const badge = safeQuery(link, '.bsU') || (link.parentElement ? safeQuery(link.parentElement, '.bsU') : null);
        if (badge && !isElementHidden(badge)) {
          const n = parsePositiveIntFromText(badge.textContent);
          if (n > 0) return { count: n, dot: false, preferDomOverTitle: true };
        }
        const ariaN = parseUnreadAriaCount(link.getAttribute?.('aria-label'));
        if (ariaN > 0) return { count: ariaN, dot: false, preferDomOverTitle: true };
      }
      return { count: 0, dot: false, preferDomOverTitle: true };
    }

    // 2. Outlook
    if (
      hostMatches(h, 'outlook.live.com') ||
      hostMatches(h, 'outlook.office.com') ||
      hostMatches(h, 'outlook.office365.com') ||
      hostMatches(h, 'outlook.cloud.microsoft')
    ) {
      const nodes = safeQueryAll(
        doc,
        '[data-folder-name="inbox"], [role="treeitem"][title^="Inbox"], [role="treeitem"][title^="Hộp thư đến"], [role="treeitem"][aria-label*="Inbox"], [role="treeitem"][aria-label*="Hộp thư đến"]'
      );
      for (const node of nodes) {
        const countEl = safeQuery(node, '[class*="unread"], [data-testid*="unread"], span[title]');
        const aria = node.getAttribute?.('aria-label') || node.getAttribute?.('title') || '';
        const n = parseUnreadAriaCount(aria) || (countEl ? parsePositiveIntFromText(countEl.textContent) : 0);
        if (n > 0) return { count: n, dot: false, preferDomOverTitle: true };
      }
      return { count: 0, dot: false, preferDomOverTitle: true };
    }

    // 3. ProtonMail
    if (hostMatches(h, 'proton.me')) {
      const badge = safeQuery(
        doc,
        '[data-testid="navigation-link:inbox"] [data-testid="navigation-link:unread-count"], [data-testid="navigation-link:inbox"] .navigation-counter-item, a[href$="/inbox"] [class*="counter"]'
      );
      const n = badge && !isElementHidden(badge) ? parsePositiveIntFromText(badge.textContent) : 0;
      return { count: n, dot: false, preferDomOverTitle: true };
    }

    // 4. Yahoo Mail
    if (h === 'mail.yahoo.com') {
      const badge = safeQuery(
        doc,
        '[data-test-folder-name="Inbox"] [data-test-id="unread-count"], a[href*="/folders/1"] [data-test-id*="count"]'
      );
      const inboxFolder = safeQuery(doc, '[data-test-folder-name="Inbox"]');
      const n =
        (badge && !isElementHidden(badge) ? parsePositiveIntFromText(badge.textContent) : 0) ||
        parseUnreadAriaCount(inboxFolder?.getAttribute?.('aria-label'));
      return { count: n, dot: false, preferDomOverTitle: true };
    }

    // 5. Fastmail
    if (hostMatches(h, 'fastmail.com')) {
      const badge = safeQuery(doc, '[data-mailbox="Inbox"] .v-MailboxSource-badge, a[href*="/mail/Inbox"] [class*="badge"]');
      const n = badge && !isElementHidden(badge) ? parsePositiveIntFromText(badge.textContent) : 0;
      return { count: n, dot: false, preferDomOverTitle: true };
    }

    // 6. Telegram Web (Web A 13.0.5 + legacy + Web K)
    if (hostMatches(h, 'telegram.org')) {
      // Priority 1: Web A Qb exact total unmuted notifications (.unread-count.active)
      const qbTotals = safeQueryAll(doc, '.unread-count.active');
      for (const el of qbTotals) {
        if (isElementHidden(el)) continue;
        if (
          typeof el.closest === 'function' &&
          el.closest('[data-testid="floating-buttons"], .ScrollDownButton')
        ) {
          continue;
        }
        const n = parseCompactCount(el.textContent);
        if (n > 0) return { count: Math.min(999, n), dot: false, preferDomOverTitle: true };
      }

      // Priority 2: Web A "All Chats" folder tab active badge (legacy + CSS-Module-hash-agnostic 13.0.5)
      const folderSelectors = [
        '.TabList .Tab:first-child .badge.Tab__badge--active',
        '.TabList .Tab:first-child [class*="badgeActive"]',
        '[class*="ChatFolderTabList"] [class*="Tab"]:first-child [class*="badgeActive"]',
        '[data-filter-id="0"] .Badge',
        '.folders-tabs-scrollable .menu-horizontal-div-item:first-child .badge:not(.is-muted)',
      ];
      for (const sel of folderSelectors) {
        const el = safeQuery(doc, sel);
        if (el && !isElementHidden(el) && !hasMutedClass(el) && !isMutedGreyBadgeStyle(el)) {
          const n = parseCompactCount(el.textContent);
          if (n > 0) return { count: Math.min(999, n), dot: false, preferDomOverTitle: true };
        }
      }

      const folderSpanCandidates = safeQueryAll(
        doc,
        '.ChatFolders .TabList .Tab:first-child span, #Main.folders-sidebar-visible > div:first-child span'
      );
      for (const el of folderSpanCandidates) {
        if (isElementHidden(el) || hasMutedClass(el) || isMutedGreyBadgeStyle(el)) continue;
        const txt = String(el.textContent || '').trim();
        if (!/^\d{1,4}(?:[.,]\d)?[KM]?\+?$/i.test(txt)) continue;
        const clsCount = el.classList
          ? el.classList.length
          : String(el.className || '').trim().split(/\s+/).filter(Boolean).length;
        if (clsCount < 2) continue;
        const n = parseCompactCount(txt);
        if (n > 0) return { count: Math.min(999, n), dot: false, preferDomOverTitle: true };
      }

      // Priority 3: Web A [data-testid="chat-unread"] chat rows (skip muted & archive)
      const webAChatBadges = safeQueryAll(doc, '[data-testid="chat-unread"]');
      let webATotal = 0;
      for (const el of webAChatBadges) {
        if (isElementHidden(el) || isTelegramChatRowMuted(el)) continue;
        if (typeof el.closest === 'function' && el.closest('[class*="Archive"], .archived, [data-testid="archive"]')) {
          continue;
        }
        const n = parseCompactCount(el.textContent);
        webATotal += n > 0 ? n : 1;
      }
      if (webATotal > 0) {
        return { count: Math.min(999, webATotal), dot: false, preferDomOverTitle: true };
      }

      // Priority 4: Web K & legacy .Badge / .badge-unread
      const chatBadges = safeQueryAll(
        doc,
        '.chatlist-chat .dialog-subtitle-badge.is-unread:not(.is-muted), .Badge:not(.muted), .badge-unread:not(.is-muted)'
      );
      let total = 0;
      for (const el of chatBadges) {
        if (isElementHidden(el) || isTelegramChatRowMuted(el)) continue;
        total += parseCompactCount(el.textContent);
      }
      if (total > 0) {
        return { count: Math.min(999, total), dot: false, preferDomOverTitle: true };
      }

      // Priority 5: Telegram SVG favicon-unread state fallback
      if (safeQuery(doc, 'link[href*="favicon-unread"]')) {
        return { count: 0, dot: true, preferDomOverTitle: false };
      }
      return { count: 0, dot: false, preferDomOverTitle: false };
    }

    // 7. Zalo Web
    if (hostMatches(h, 'zalo.me') || hostMatches(h, 'zalo.vn')) {
      let total = 0;
      let dot = false;
      const mainCounters = safeQueryAll(
        doc,
        '[data-id="div_Main_TabMsg"] .num, [data-id="div_Main_TabMsg"] [class*="badge"], .z-noti-badge'
      );
      for (const el of mainCounters) {
        if (isElementHidden(el)) continue;
        const n = parsePositiveIntFromText(el.textContent);
        if (n > 0) total += n;
        else if (String(el.textContent || '').trim() !== '') dot = true;
      }
      if (total === 0) {
        const convBadges = safeQueryAll(doc, '.conv-item-unread');
        for (const el of convBadges) {
          if (isElementHidden(el)) continue;
          const n = parsePositiveIntFromText(el.textContent);
          total += n > 0 ? n : 1;
        }
      }
      if (total === 0 && safeQuery(doc, '.tab-red-dot')) {
        dot = true;
      }
      return { count: Math.min(999, total), dot: total === 0 && dot, preferDomOverTitle: false };
    }

    // 8. Messenger & Facebook
    if (hostMatches(h, 'messenger.com') || hostMatches(h, 'facebook.com') || hostMatches(h, 'fb.com')) {
      const preferDomOverTitle = hostMatches(h, 'facebook.com') || hostMatches(h, 'fb.com');
      const ariaNodes = safeQueryAll(
        doc,
        '[aria-label*="Messenger"], [aria-label*="Notifications"], [aria-label*="Thông báo"], [aria-label*="Tin nhắn"], [aria-label*="unread"], [aria-label*="chưa đọc"]'
      );
      let messengerCount = 0;
      let notifCount = 0;
      let genericCount = 0;
      for (const node of ariaNodes) {
        if (isElementHidden(node)) continue;
        const label = node.getAttribute?.('aria-label') || '';
        const n = parseUnreadAriaCount(label);
        if (n <= 0) continue;
        const low = label.toLowerCase();
        if (low.includes('messenger') || low.includes('tin nhắn') || low.includes('chat')) {
          messengerCount = Math.max(messengerCount, n);
        } else if (low.includes('notification') || low.includes('thông báo')) {
          notifCount = Math.max(notifCount, n);
        } else {
          genericCount = Math.max(genericCount, n);
        }
      }
      const total = messengerCount + notifCount || genericCount;
      return { count: Math.min(999, total), dot: false, preferDomOverTitle };
    }

    // 9. WhatsApp Web
    if (h === 'web.whatsapp.com') {
      const nodes = safeQueryAll(
        doc,
        '#pane-side [aria-label*="unread message"], #pane-side [aria-label*="tin nhắn chưa đọc"]'
      );
      let total = 0;
      for (const node of nodes) {
        if (isElementHidden(node)) continue;
        const n =
          parseUnreadAriaCount(node.getAttribute?.('aria-label')) ||
          parsePositiveIntFromText(node.textContent) ||
          1;
        total += n;
      }
      return { count: Math.min(999, total), dot: false, preferDomOverTitle: false };
    }

    // 10. Discord
    if (hostMatches(h, 'discord.com')) {
      const badges = safeQueryAll(doc, 'nav [class*="numberBadge"], [class*="numberBadge"]');
      let total = 0;
      for (const el of badges) {
        if (isElementHidden(el)) continue;
        total += parsePositiveIntFromText(el.textContent);
      }
      let dot = false;
      if (total === 0) {
        const pills = safeQueryAll(doc, 'nav [class*="pill"] span, [class*="pill"][class*="unread"]');
        dot = pills.some((p) => !isElementHidden(p));
      }
      return { count: Math.min(999, total), dot, preferDomOverTitle: false };
    }

    // 11. Slack
    if (hostMatches(h, 'slack.com')) {
      const badges = safeQueryAll(doc, '.p-channel_sidebar__badge, .c-mention_badge');
      let total = 0;
      for (const el of badges) {
        if (isElementHidden(el)) continue;
        total += parsePositiveIntFromText(el.textContent);
      }
      const dot = total === 0 && Boolean(safeQuery(doc, '.p-channel_sidebar__channel--unread'));
      return { count: Math.min(999, total), dot, preferDomOverTitle: false };
    }

    // 12. Microsoft Teams
    if (
      hostMatches(h, 'teams.microsoft.com') ||
      hostMatches(h, 'teams.live.com') ||
      hostMatches(h, 'teams.cloud.microsoft')
    ) {
      const badges = safeQueryAll(
        doc,
        '[data-tid="activity-badge"], [data-tid="chat-badge"], [data-tid="teams-badge"]'
      );
      let total = 0;
      let dot = false;
      for (const el of badges) {
        if (isElementHidden(el)) continue;
        const n = parsePositiveIntFromText(el.textContent);
        if (n > 0) total += n;
        else dot = true;
      }
      return { count: Math.min(999, total), dot: total === 0 && dot, preferDomOverTitle: false };
    }

    // 13. GitHub
    if (hostMatches(h, 'github.com')) {
      const notifLink = safeQuery(doc, 'a[href="/notifications"][aria-label*="unread"]');
      const ariaN = notifLink ? parseUnreadAriaCount(notifLink.getAttribute?.('aria-label')) : 0;
      const badgeEl = safeQuery(
        doc,
        '.mail-status.unread, [data-target="notification-indicator.badge"]:not([hidden])'
      );
      const hasDot = Boolean((badgeEl && !isElementHidden(badgeEl)) || notifLink);
      return { count: ariaN, dot: ariaN === 0 && hasDot, preferDomOverTitle: true };
    }

    // 14. X / Twitter
    if (h === 'x.com' || hostMatches(h, 'twitter.com')) {
      const nodes = safeQueryAll(
        doc,
        'a[href="/notifications"] [aria-label], a[href="/messages"] [aria-label], [data-testid="AppTabBar_Notifications_Link"] [aria-label]'
      );
      let total = 0;
      for (const node of nodes) {
        if (isElementHidden(node)) continue;
        total += parseUnreadAriaCount(node.getAttribute?.('aria-label'));
      }
      return { count: Math.min(999, total), dot: false, preferDomOverTitle: false };
    }

    // 15. Threads / Instagram
    if (hostMatches(h, 'threads.net') || hostMatches(h, 'threads.com') || hostMatches(h, 'instagram.com')) {
      const nodes = safeQueryAll(doc, '[aria-label*="unread"], [aria-label*="chưa đọc"]');
      let total = 0;
      for (const node of nodes) {
        if (isElementHidden(node)) continue;
        total += parseUnreadAriaCount(node.getAttribute?.('aria-label'));
      }
      const badge = safeQuery(doc, 'a[href*="/activity"] [class*="badge"], a[href*="/direct/inbox"] [class*="badge"]');
      const dot = total === 0 && Boolean(badge && !isElementHidden(badge));
      return { count: Math.min(999, total), dot, preferDomOverTitle: false };
    }

    // 16. Linear
    if (hostMatches(h, 'linear.app')) {
      const badge = safeQuery(doc, '[data-testid="inbox-count"], a[href*="/inbox"] [class*="badge"]');
      const n = badge && !isElementHidden(badge) ? parsePositiveIntFromText(badge.textContent) : 0;
      const dot = n === 0 && Boolean(badge && !isElementHidden(badge));
      return { count: n, dot, preferDomOverTitle: false };
    }

    return { count: 0, dot: false, preferDomOverTitle: false };
  }

  function computeEffectiveUnread(state) {
    const s = state || {};
    const appCount = Math.max(0, Number(s.appBadgeCount) || 0);
    const appFlag = Boolean(s.appBadgeFlag);
    const titleCount = Math.max(0, Number(s.titleCount) || 0);
    const titleDot = Boolean(s.titleDot);
    const domCount = Math.max(0, Number(s.domCount) || 0);
    const domDot = Boolean(s.domDot);
    const notifCount = Math.max(0, Number(s.notifCount) || 0);
    const preferDomOverTitle = Boolean(s.preferDomOverTitle);

    let count = 0;
    let dot = false;
    let source = 'none';

    if (appCount > 0) {
      count = appCount;
      source = 'app-badge';
    } else if (preferDomOverTitle && domCount > 0) {
      count = domCount;
      source = 'dom';
    } else if (titleCount > 0) {
      count = titleCount;
      source = 'title';
    } else if (domCount > 0) {
      count = domCount;
      source = 'dom';
    } else if (notifCount > 0) {
      count = notifCount;
      source = 'notification';
    } else if (appFlag || domDot || titleDot) {
      dot = true;
      source = appFlag ? 'app-badge-dot' : (domDot ? 'dom-dot' : 'title-dot');
    }

    const badgeText = count > 0 ? formatBadgeText(count) : '';
    return { count, badgeText, dot, source };
  }

  function computeTitleUpdate(params) {
    const p = params || {};
    const currentTitle = String(p.currentTitle || '');
    const siteRawTitle = String(p.siteRawTitle || currentTitle);
    const siteCleanTitle = String(p.siteCleanTitle || siteRawTitle);
    const lastWrittenTitle = String(p.lastWrittenTitle || '');
    const badgeText = String(p.badgeText || '');
    const dot = Boolean(p.dot);
    const syncTitlePrefix = p.syncTitlePrefix !== false;

    if (!syncTitlePrefix) {
      if (lastWrittenTitle && currentTitle === lastWrittenTitle && siteRawTitle !== currentTitle) {
        return { shouldUpdate: true, nextTitle: siteRawTitle };
      }
      return { shouldUpdate: false, nextTitle: currentTitle };
    }

    if (badgeText) {
      const strippedBase =
        siteCleanTitle.replace(/^[\(\[]\s*\d{1,4}\+?\s*[\)\]]\s*/, '').trim() || siteCleanTitle;
      const desired = `(${badgeText}) ${strippedBase}`;
      if (currentTitle.trim().startsWith(`(${badgeText})`)) {
        return { shouldUpdate: false, nextTitle: currentTitle };
      }
      if (currentTitle === desired) {
        return { shouldUpdate: false, nextTitle: currentTitle };
      }
      return { shouldUpdate: true, nextTitle: desired };
    }

    if (!dot && lastWrittenTitle && currentTitle === lastWrittenTitle && siteRawTitle !== currentTitle) {
      return { shouldUpdate: true, nextTitle: siteRawTitle };
    }

    return { shouldUpdate: false, nextTitle: currentTitle };
  }

  const api = Object.freeze({
    BRAND_BADGE_COLORS,
    KNOWN_COMM_HOSTS,
    normalizeHost,
    isKnownCommHost,
    resolveBrandKey,
    resolveBrandBadgeColor,
    formatBadgeText,
    normalizeCleanFaviconHref,
    parseTitleUnread,
    extractSiteDomUnread,
    computeEffectiveUnread,
    computeTitleUpdate,
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.OmniTabBadgeCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
