// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel) {
  return (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, ...args) => {
      try {
        callback(...args);
      } catch (_err) {}
    };
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  };
}

const api = Object.freeze({
  platform: process.platform,
  // Core State & Persistence
  loadState: () => ipcRenderer.invoke('arc:load-state'),
  saveState: (nextState) => ipcRenderer.invoke('arc:save-state', nextState),

  // Native WebContentsView Viewport & Navigation
  syncViewport: (layoutSpec) => ipcRenderer.invoke('arc:sync-viewport', layoutSpec),
  captureLiveSnapshots: () => ipcRenderer.invoke('arc:capture-live-snapshots'),
  setOverlayActive: (payload) => ipcRenderer.invoke('arc:set-overlay-active', payload),
  ensureWebPaneInteractive: (payload) =>
    ipcRenderer.invoke('arc:ensure-web-pane-interactive', payload || {}),
  getLayerHitTestState: () => ipcRenderer.invoke('arc:get-layer-hittest-state'),
  openSettings: (tab) => ipcRenderer.invoke('arc:open-settings', tab),
  notifySidebarHoverState: (payload) => ipcRenderer.send('arc:sidebar-hover-state', payload),
  showNativeToast: (message) => ipcRenderer.send('arc:show-native-toast', message),
  tabAction: (payload) => ipcRenderer.invoke('arc:tab-action', payload),
  hibernateInactiveTabs: () => ipcRenderer.invoke('arc:hibernate-inactive-tabs'),
  getMemoryStats: () => ipcRenderer.invoke('arc:get-memory-stats'),
  syncLittleArc: (payload) => ipcRenderer.invoke('arc:sync-little-arc', payload),
  ensureProfileSession: (profileId) => ipcRenderer.invoke('arc:ensure-profile-session', profileId),
  fuzzySearch: (needle, candidates) =>
    ipcRenderer.invoke('arc:fuzzy-search', { needle, candidates }),

  // Brave Shields & Site Permissions
  getShieldsStats: (host) => ipcRenderer.invoke('arc:get-shields-stats', host),
  setShieldsEnabled: (host, enabled) =>
    ipcRenderer.invoke('arc:set-shields-enabled', { host, enabled }),
  getAdblockState: () => ipcRenderer.invoke('arc:adblock-get-state'),
  setYouTubeAdblockEnabled: (enabled) =>
    ipcRenderer.invoke('arc:adblock-set-youtube-enabled', Boolean(enabled)),
  toggleAdblockSubscription: (url, enabled) =>
    ipcRenderer.invoke('arc:adblock-toggle-subscription', { url, enabled }),
  addAdblockSubscription: (urlOrPayload, title) =>
    ipcRenderer.invoke(
      'arc:adblock-add-subscription',
      typeof urlOrPayload === 'object' && urlOrPayload !== null
        ? urlOrPayload
        : title !== undefined
          ? { url: String(urlOrPayload || ''), title: String(title || '') }
          : String(urlOrPayload || '')
    ),
  deleteAdblockSubscription: (url) =>
    ipcRenderer.invoke('arc:adblock-delete-subscription', url),
  refreshAdblockFilters: (url) =>
    ipcRenderer.invoke('arc:adblock-refresh-filters', url ? { url } : {}),
  saveCustomAdblockFilters: (rules) =>
    ipcRenderer.invoke('arc:adblock-save-custom-filters', rules),
  appendCustomAdblockRule: (rule) =>
    ipcRenderer.invoke(
      'arc:adblock-append-custom-rule',
      typeof rule === 'object' && rule !== null ? rule : { rule: String(rule || '') }
    ),
  removeCustomAdblockRule: (rule) =>
    ipcRenderer.invoke(
      'arc:adblock-remove-custom-rule',
      typeof rule === 'object' && rule !== null ? rule : { rule: String(rule || '') }
    ),
  getAdblockGeneral: () => ipcRenderer.invoke('arc:adblock-get-general'),
  setAdblockGeneral: (cfg) =>
    ipcRenderer.invoke('arc:adblock-set-general', cfg || {}),
  resetAdblockDefaults: () => ipcRenderer.invoke('arc:adblock-reset-defaults'),
  getAdblockStealth: () => ipcRenderer.invoke('arc:adblock-get-stealth'),
  setAdblockStealth: (cfg) =>
    ipcRenderer.invoke('arc:adblock-set-stealth', cfg || {}),
  getAdblockAllowlist: () => ipcRenderer.invoke('arc:adblock-get-allowlist'),
  addAdblockAllowlist: (domain) =>
    ipcRenderer.invoke(
      'arc:adblock-add-allowlist',
      typeof domain === 'object' && domain !== null
        ? domain
        : { domain: String(domain || '') }
    ),
  removeAdblockAllowlist: (domain) =>
    ipcRenderer.invoke(
      'arc:adblock-remove-allowlist',
      typeof domain === 'object' && domain !== null
        ? domain
        : { domain: String(domain || '') }
    ),
  clearAdblockAllowlist: () => ipcRenderer.invoke('arc:adblock-clear-allowlist'),
  setAdblockAllowlistInverted: (payload) =>
    ipcRenderer.invoke(
      'arc:adblock-set-allowlist-inverted',
      typeof payload === 'object' && payload !== null
        ? payload
        : { inverted: Boolean(payload) }
    ),
  toggleAdblockSiteAllowlist: (host, enabled) =>
    ipcRenderer.invoke(
      'arc:adblock-toggle-site-allowlist',
      typeof host === 'object' && host !== null
        ? host
        : enabled === undefined
          ? { host: String(host || '') }
          : { host: String(host || ''), enabled: Boolean(enabled) }
    ),
  getAdblockFilteringLog: () =>
    ipcRenderer.invoke('arc:adblock-get-filtering-log'),
  clearAdblockFilteringLog: () =>
    ipcRenderer.invoke('arc:adblock-clear-filtering-log'),
  setAdblockLogPaused: (paused) =>
    ipcRenderer.invoke(
      'arc:adblock-set-log-paused',
      typeof paused === 'object' && paused !== null
        ? paused
        : { paused: Boolean(paused) }
    ),
  exportAdblockConfig: (opts) =>
    ipcRenderer.invoke(
      'arc:adblock-export-config',
      typeof opts === 'string' ? { format: opts } : opts || {}
    ),
  importAdblockConfig: (payload) =>
    ipcRenderer.invoke(
      'arc:adblock-import-config',
      typeof payload === 'string' ? { content: payload } : payload || {}
    ),
  onAdblockStateUpdated: subscribe('arc:adblock-state-updated'),
  getPushMessaging: () => ipcRenderer.invoke('arc:get-push-messaging'),
  setPushMessaging: (enabled) =>
    ipcRenderer.invoke(
      'arc:set-push-messaging',
      typeof enabled === 'object' && enabled !== null
        ? Boolean(enabled.enabled)
        : Boolean(enabled)
    ),
  getSitePermissions: (host) => ipcRenderer.invoke('arc:get-site-permissions', host),
  setSitePermission: (host, permission, setting) =>
    ipcRenderer.invoke('arc:set-site-permission', { host, permission, setting }),

  // Smart Mobile-Turbo: Preconnect, Reader Mode & Mobile Lite
  preconnectUrl: (url, profileId) =>
    ipcRenderer.invoke('arc:preconnect-url', { url, profileId }),
  toggleReaderMode: (tabId, forceState) =>
    ipcRenderer.invoke('arc:toggle-reader-mode', { tabId, forceState }),
  setMobileLite: (tabId, enabled) =>
    ipcRenderer.invoke('arc:set-mobile-lite', { tabId, enabled }),
  getTabModes: (tabId) => ipcRenderer.invoke('arc:get-tab-modes', tabId),

  // Closed-Loop 3-Mode Auto-Optimizer, Adaptive Hardware Media Engine, Live Folders, Downloads & OS Integration
  getOptimizerState: () => ipcRenderer.invoke('arc:get-optimizer-state'),
  setOptimizerMode: (mode) => ipcRenderer.invoke('arc:set-optimizer-mode', mode),
  getMediaHardwareTier: (opts) => ipcRenderer.invoke('arc:get-media-hardware-tier', opts || {}),
  getPerformancePrefs: () => ipcRenderer.invoke('arc:get-performance-prefs'),
  setPerformancePrefs: (prefs) =>
    ipcRenderer.invoke('arc:set-performance-prefs', prefs && typeof prefs === 'object' ? prefs : {}),
  peekNavAction: (actionOrPayload) =>
    ipcRenderer.invoke(
      'arc:peek-nav-action',
      typeof actionOrPayload === 'string'
        ? { action: actionOrPayload }
        : actionOrPayload && typeof actionOrPayload === 'object'
          ? actionOrPayload
          : {}
    ),
  setMediaCodecPolicy: (policy) =>
    ipcRenderer.invoke(
      'arc:set-media-codec-policy',
      typeof policy === 'object' && policy !== null
        ? policy
        : { policy: String(policy || 'auto') }
    ),
  setYouTubeAudioOnly: (enabled, tabId) =>
    ipcRenderer.invoke(
      'arc:set-youtube-audio-only',
      typeof enabled === 'object' && enabled !== null
        ? enabled
        : { enabled: Boolean(enabled), ...(tabId ? { tabId: String(tabId) } : {}) }
    ),
  controlDownload: (id, action) =>
    ipcRenderer.invoke('arc:control-download', { id, action }),
  pollLiveFolder: (spec) => ipcRenderer.invoke('arc:poll-live-folder', spec),
  setDefaultBrowser: () => ipcRenderer.invoke('arc:set-default-browser'),
  checkForUpdates: () => ipcRenderer.invoke('arc:check-for-updates'),
  simulateExternalUrl: (url) => ipcRenderer.invoke('arc:simulate-open-url', url),
  getWindowMetrics: () => ipcRenderer.invoke('arc:get-window-metrics'),

  // Clipboard, Little Arc, Traffic Lights, Importer & Arc Max
  copyText: (text) => ipcRenderer.invoke('arc:copy-text', text),
  openLittleArc: (url) => ipcRenderer.invoke('arc:open-little-arc', url),
  promoteLittleArcToMain: (payload) => ipcRenderer.invoke('arc:promote-little-arc', payload || {}),
  toggleTrafficLights: (visible) => ipcRenderer.invoke('arc:toggle-traffic-lights', visible),
  windowControl: (action, opts) =>
    ipcRenderer.invoke('arc:window-control', { action, ...(opts || {}) }),
  importFromArcApp: () => ipcRenderer.invoke('arc:import-from-arc-app'),
  syncFromArcApp: () => ipcRenderer.invoke('arc:sync-from-arc-app'),
  detectInstalledBrowsers: () => ipcRenderer.invoke('arc:detect-installed-browsers'),
  importFromBrowser: (payload) => ipcRenderer.invoke('arc:import-from-browser', payload || {}),
  refreshFavicons: (opts) => ipcRenderer.invoke('arc:refresh-favicons', opts || {}),
  restorePreArcBackup: (backupTimestamp) =>
    ipcRenderer.invoke('arc:restore-pre-arc-backup', backupTimestamp),
  githubSyncGetStatus: () => ipcRenderer.invoke('arc:github-sync-get-status'),
  githubSyncConfigure: (payload) =>
    ipcRenderer.invoke('arc:github-sync-configure', payload || {}),
  githubSyncPush: (payload) =>
    ipcRenderer.invoke('arc:github-sync-push', payload || {}),
  githubSyncPull: (payload) =>
    ipcRenderer.invoke('arc:github-sync-pull', payload || {}),
  askArcMax: (payload) => ipcRenderer.invoke('arc:ask-arc-max', payload),
  testAiConnection: (config) => ipcRenderer.invoke('arc:test-ai-connection', config),
  getAiModels: (config) => ipcRenderer.invoke('arc:get-ai-models', config),
  clearAiCache: () => ipcRenderer.invoke('arc:clear-ai-cache'),
  resolveInstantLink: (query) => ipcRenderer.invoke('arc:resolve-instant-link', query),
  tidyTabsWithAi: (tabs) => ipcRenderer.invoke('arc:tidy-tabs', tabs),
  tidyTabTitlesWithAi: (tabs) => ipcRenderer.invoke('arc:tidy-tab-titles', tabs),
  tidyDownloadName: (payload) => ipcRenderer.invoke('arc:tidy-download-name', payload || {}),
  undoTidyDownload: (payload) => ipcRenderer.invoke('arc:undo-tidy-download', payload || {}),
  clearBrowsingData: (payload) => ipcRenderer.invoke('arc:clear-browsing-data', payload || {}),

  // Encrypted Password Manager & WebAuthn Passkeys Vault
  vaultGetSummary: (filterQuery) => ipcRenderer.invoke('arc:vault-get-summary', filterQuery || ''),
  vaultSavePassword: (payload) => ipcRenderer.invoke('arc:vault-save-password', payload || {}),
  vaultGetSecret: (idOrPayload) =>
    ipcRenderer.invoke(
      'arc:vault-get-secret',
      idOrPayload && typeof idOrPayload === 'object' ? idOrPayload.id : idOrPayload
    ),
  vaultDeletePassword: (idOrPayload) =>
    ipcRenderer.invoke(
      'arc:vault-delete-password',
      idOrPayload && typeof idOrPayload === 'object' ? idOrPayload.id : idOrPayload
    ),
  vaultGeneratePassword: (optsOrLength) =>
    ipcRenderer.invoke('arc:vault-generate-password', optsOrLength),
  vaultSetNeverSave: (hostOrPayload, blocked) =>
    ipcRenderer.invoke(
      'arc:vault-set-never-save',
      hostOrPayload && typeof hostOrPayload === 'object'
        ? hostOrPayload
        : { host: hostOrPayload, blocked }
    ),
  vaultImportCsv: (payload) => ipcRenderer.invoke('arc:vault-import-csv', payload || {}),
  vaultExportCsv: (opts) => ipcRenderer.invoke('arc:vault-export-csv', opts || {}),
  vaultRenamePasskey: (idOrPayload, nickname) =>
    ipcRenderer.invoke(
      'arc:vault-rename-passkey',
      idOrPayload && typeof idOrPayload === 'object'
        ? idOrPayload
        : { id: idOrPayload, label: nickname }
    ),
  vaultDeletePasskey: (idOrPayload) =>
    ipcRenderer.invoke(
      'arc:vault-delete-passkey',
      idOrPayload && typeof idOrPayload === 'object' ? idOrPayload.id : idOrPayload
    ),
  vaultResolvePrompt: (payload) => ipcRenderer.invoke('arc:vault-resolve-prompt', payload || {}),
  vaultFillActiveTab: (payloadOrId) =>
    ipcRenderer.invoke(
      'arc:vault-fill-active-tab',
      payloadOrId && typeof payloadOrId === 'object'
        ? payloadOrId
        : { entryId: payloadOrId }
    ),
  vaultListContacts: () => ipcRenderer.invoke('arc:vault-list-contacts'),
  vaultSaveContact: (payload) => ipcRenderer.invoke('arc:vault-save-contact', payload || {}),
  vaultDeleteContact: (id) =>
    ipcRenderer.invoke('arc:vault-delete-contact', id && typeof id === 'object' ? id.id : id),
  vaultFillContactActiveTab: (payloadOrId) =>
    ipcRenderer.invoke(
      'arc:vault-fill-contact-active-tab',
      payloadOrId && typeof payloadOrId === 'object'
        ? payloadOrId
        : { contactId: payloadOrId }
    ),

  // MRU Snapshots, Capture, Link Previews, Extensions, Downloads & DevTools
  getMruSnapshots: (tabIds) => ipcRenderer.invoke('arc:get-mru-snapshots', tabIds),
  capturePageSnapshot: (tabId) => ipcRenderer.invoke('arc:capture-page-snapshot', tabId),
  captureFullPageSnapshot: (tabId) => ipcRenderer.invoke('arc:capture-full-page', tabId),
  startElementCapture: (tabId) => ipcRenderer.invoke('arc:start-element-capture', tabId),
  saveCapturePng: (payload) => ipcRenderer.invoke('arc:save-capture-png', payload || {}),
  cropAndCopyCapture: (payload) => ipcRenderer.invoke('arc:crop-and-copy-capture', payload),
  fetchLinkPreview: (payload) => ipcRenderer.invoke('arc:fetch-link-preview', payload),
  listExtensions: (profileId) => ipcRenderer.invoke('arc:ext-list', profileId),
  loadUnpackedExtension: (profileId, extDir) =>
    ipcRenderer.invoke('arc:ext-load', { profileId, extDir }),
  loadExtensionPackage: (profileId, filePath) =>
    ipcRenderer.invoke('arc:ext-load-crx', { profileId, filePath }),
  toggleExtensionEnabled: (profileId, extPathOrId, enabled) =>
    ipcRenderer.invoke(
      'arc:ext-toggle',
      typeof profileId === 'object' && profileId !== null
        ? profileId
        : {
            profileId,
            extPath: extPathOrId,
            enabled: Boolean(enabled),
          }
    ),
  removeExtension: (profileId, extId) =>
    ipcRenderer.invoke('arc:ext-remove', { profileId, extId }),
  openExtensionPopup: (payload) =>
    ipcRenderer.invoke(
      'arc:ext-open-popup',
      typeof payload === 'string' ? { extId: payload } : payload || {}
    ),
  closeExtensionPopup: () => ipcRenderer.invoke('arc:ext-close-popup'),
  extSetIncognito: (extId, enabled) =>
    ipcRenderer.invoke(
      'arc:ext-set-incognito',
      typeof extId === 'object' && extId !== null
        ? extId
        : { extId: String(extId || ''), enabled: Boolean(enabled) }
    ),
  extOpenOptions: (extId) =>
    ipcRenderer.invoke(
      'arc:ext-open-options',
      typeof extId === 'object' && extId !== null
        ? extId
        : { extId: String(extId || '') }
    ),
  extSetCoop: (enabled) =>
    ipcRenderer.invoke(
      'arc:ext-set-coop',
      typeof enabled === 'object' && enabled !== null
        ? enabled
        : { enabled: Boolean(enabled) }
    ),
  revealDownloadInFinder: (filePath) => ipcRenderer.invoke('arc:reveal-download', filePath),
  setWindowBackgroundColor: (hexOrTheme) => ipcRenderer.invoke('arc:set-window-bg', hexOrTheme),
  openActiveDevTools: (tabId, opts) => ipcRenderer.invoke('arc:open-active-devtools', tabId, opts || {}),
  getDevToolsState: (tabId) => ipcRenderer.invoke('arc:devtools-get-state', tabId),
  saveActivePage: (tabId) => ipcRenderer.invoke('arc:save-active-page', tabId),
  resolvePermissionPrompt: (payload) => ipcRenderer.invoke('arc:permission-prompt-resolve', payload || {}),
  resolveBang: (query) => ipcRenderer.invoke('arc:resolve-bang', query),
  suggestBangs: (query) => ipcRenderer.invoke('arc:suggest-bangs', query),
  openNewWindow: (opts) => ipcRenderer.invoke('omni-workspace:open-window', opts || {}),
  listWorkspaceWindows: () => ipcRenderer.invoke('omni-workspace:list-windows'),
  getVideoBubbleState: () => ipcRenderer.invoke('arc:get-video-bubble-state'),
  controlVideoBubble: (payload) => ipcRenderer.invoke('arc:control-video-bubble', payload || {}),
  notifyRendererReady: (summary) => ipcRenderer.send('arc:renderer-ready', summary),

  // Dia AI Suite (Phase 19)
  diaChatStreamStart: (idOrPayload, messages, options) => {
    let payload;
    if (typeof idOrPayload === 'string') {
      payload = { id: idOrPayload, messages: messages || [], options: options || {} };
    } else {
      payload = idOrPayload && typeof idOrPayload === 'object' ? idOrPayload : {};
    }
    return ipcRenderer.invoke('arc:dia-chat-stream-start', {
      id: String(payload.id || ''),
      messages: Array.isArray(payload.messages) ? payload.messages : [],
      options: payload.options && typeof payload.options === 'object' ? payload.options : {},
    });
  },
  diaChatStreamCancel: (idOrPayload) => {
    const id = idOrPayload && typeof idOrPayload === 'object' ? idOrPayload.id : idOrPayload;
    return ipcRenderer.invoke('arc:dia-chat-stream-cancel', { id: String(id || '') });
  },
  onDiaStreamEvent: subscribe('arc:dia-stream-event'),
  diaExtractMentionsContext: (mentionsOrPayload, userPrompt) => {
    let mentions = [];
    let prompt = '';
    let query = '';
    let selection = undefined;
    let maxContextChars = undefined;
    let activeTabId = undefined;
    let recentUserMessages = undefined;
    let spaceTabIds = undefined;
    if (Array.isArray(mentionsOrPayload)) {
      mentions = mentionsOrPayload;
      prompt = String(userPrompt || '');
    } else if (typeof mentionsOrPayload === 'string') {
      prompt = mentionsOrPayload;
    } else if (mentionsOrPayload && typeof mentionsOrPayload === 'object') {
      mentions = Array.isArray(mentionsOrPayload.mentions) ? mentionsOrPayload.mentions : [];
      prompt = String(mentionsOrPayload.userPrompt || mentionsOrPayload.query || '');
      query = String(mentionsOrPayload.query || '');
      if (mentionsOrPayload.selection !== undefined) selection = mentionsOrPayload.selection;
      if (typeof mentionsOrPayload.maxContextChars === 'number') {
        maxContextChars = mentionsOrPayload.maxContextChars;
      }
      if (typeof mentionsOrPayload.activeTabId === 'string' && mentionsOrPayload.activeTabId) {
        activeTabId = mentionsOrPayload.activeTabId;
      }
      if (Array.isArray(mentionsOrPayload.recentUserMessages)) {
        recentUserMessages = mentionsOrPayload.recentUserMessages
          .map((s) => String(s || '').trim())
          .filter(Boolean)
          .slice(-6);
      }
      if (Array.isArray(mentionsOrPayload.spaceTabIds)) {
        spaceTabIds = mentionsOrPayload.spaceTabIds
          .map((s) => String(s || '').trim())
          .filter(Boolean)
          .slice(0, 10);
      }
    }
    const payload = {
      mentions,
      userPrompt: prompt,
      query: query || prompt,
    };
    if (selection !== undefined) payload.selection = selection;
    if (maxContextChars !== undefined) payload.maxContextChars = maxContextChars;
    if (activeTabId !== undefined) payload.activeTabId = activeTabId;
    if (recentUserMessages && recentUserMessages.length > 0) {
      payload.recentUserMessages = recentUserMessages;
    }
    if (spaceTabIds && spaceTabIds.length > 0) {
      payload.spaceTabIds = spaceTabIds;
    }
    return ipcRenderer.invoke('arc:dia-extract-mentions-context', payload);
  },
  diaGetSkills: () => ipcRenderer.invoke('arc:dia-get-skills'),
  diaSaveSkill: (skill) =>
    ipcRenderer.invoke('arc:dia-save-skill', skill && typeof skill === 'object' ? skill : {}),
  diaDeleteSkill: (idOrPayload) => {
    const slugOrId =
      idOrPayload && typeof idOrPayload === 'object'
        ? idOrPayload.slug || idOrPayload.id
        : idOrPayload;
    return ipcRenderer.invoke('arc:dia-delete-skill', slugOrId);
  },
  diaGetMemories: (category) =>
    ipcRenderer.invoke('arc:dia-get-memories', typeof category === 'string' ? category : ''),
  diaUpdateProfile: (updates) =>
    ipcRenderer.invoke(
      'arc:dia-update-profile',
      updates && typeof updates === 'object' ? updates : {}
    ),
  diaAddMemory: (contentOrPayload, tags) => {
    let content = '';
    let memoryTags = [];
    let category = '';
    if (contentOrPayload && typeof contentOrPayload === 'object' && !Array.isArray(contentOrPayload)) {
      content = String(contentOrPayload.content || contentOrPayload.fact || '');
      category = typeof contentOrPayload.category === 'string' ? contentOrPayload.category : '';
      memoryTags = Array.isArray(contentOrPayload.tags)
        ? contentOrPayload.tags
        : category
          ? [category]
          : [];
    } else {
      content = String(contentOrPayload || '');
      memoryTags = Array.isArray(tags) ? tags : tags ? [String(tags)] : [];
    }
    return ipcRenderer.invoke('arc:dia-add-memory', { content, category, tags: memoryTags });
  },
  diaUpdateMemory: (idOrPayload, content, tags) => {
    let id = '';
    let text = '';
    let memoryTags = [];
    if (idOrPayload && typeof idOrPayload === 'object') {
      id = String(idOrPayload.id || '');
      text = String(idOrPayload.content || idOrPayload.fact || '');
      memoryTags = Array.isArray(idOrPayload.tags)
        ? idOrPayload.tags
        : idOrPayload.category
          ? [idOrPayload.category]
          : [];
    } else {
      id = String(idOrPayload || '');
      text = String(content || '');
      memoryTags = Array.isArray(tags) ? tags : tags ? [String(tags)] : [];
    }
    return ipcRenderer.invoke('arc:dia-update-memory', { id, content: text, tags: memoryTags });
  },
  diaDeleteMemory: (idOrPayload) => {
    const id = idOrPayload && typeof idOrPayload === 'object' ? idOrPayload.id : idOrPayload;
    return ipcRenderer.invoke('arc:dia-delete-memory', id);
  },
  diaClearMemory: () => ipcRenderer.invoke('arc:dia-clear-memory'),
  diaGetMemoryStats: () => ipcRenderer.invoke('arc:dia-get-memory-stats'),
  onToggleDiaChat: subscribe('toggle-dia-chat'),

  // Private & Tor Windows + Omni Security Suite Pro (Phase 21.3)
  openPrivateWindow: (initialUrl = '') =>
    ipcRenderer.invoke('omni-private:open-window', { mode: 'private', initialUrl }),
  openTorWindow: (initialUrl = '') =>
    ipcRenderer.invoke('omni-private:open-window', { mode: 'tor', initialUrl }),
  listPrivateTorWindows: () => ipcRenderer.invoke('omni-private:list-windows'),
  torGetStatus: () => ipcRenderer.invoke('arc:tor-get-status'),
  torInstallBundle: (opts) => ipcRenderer.invoke('arc:tor-install-bundle', opts || {}),
  torStart: (opts) => ipcRenderer.invoke('arc:tor-start', opts || {}),
  torStop: () => ipcRenderer.invoke('arc:tor-stop'),
  torNewCircuit: (windowId = '') => ipcRenderer.invoke('arc:tor-new-circuit', { windowId }),
  torCircuitInfo: () => ipcRenderer.invoke('arc:tor-circuit-info'),
  securityGetSummary: () => ipcRenderer.invoke('arc:security-get-summary'),
  securitySetDoh: (payload) => ipcRenderer.invoke('arc:security-set-doh', payload || {}),
  securityInspectTls: (payload) => ipcRenderer.invoke('arc:security-inspect-tls', payload || {}),
  securityShredSiteData: (payload) => ipcRenderer.invoke('arc:security-shred-site-data', payload || {}),
  verifyFileSha256: (payload) => ipcRenderer.invoke('arc:verify-file-sha256', payload || {}),
  spacesToggleLock: (payload) => ipcRenderer.invoke('arc:spaces-toggle-lock', payload || {}),
  spacesUnlock: (payload) => ipcRenderer.invoke('arc:spaces-unlock', payload || {}),
  vaultAuditHibp: () => ipcRenderer.invoke('arc:vault-audit-hibp'),

  // Milestone 3: Browser Media Grabber & Download Manager
  mediaSnifferList: (tabId) => ipcRenderer.invoke('arc:media-sniffer-list', tabId),
  mediaSnifferDownload: (payload) => ipcRenderer.invoke('arc:media-sniffer-download', payload),
  openExternalPlayer: (url) => ipcRenderer.invoke('arc:open-external-player', url),
  idmStartDownload: (payload) => ipcRenderer.invoke('arc:idm-start', payload),
  idmPauseDownload: (downloadId) => ipcRenderer.invoke('arc:idm-pause', downloadId),
  idmResumeDownload: (downloadId) => ipcRenderer.invoke('arc:idm-resume', downloadId),
  idmCancelDownload: (downloadId) => ipcRenderer.invoke('arc:idm-cancel', downloadId),
  getTransfers: () => ipcRenderer.invoke('arc:idm-transfers'),
  torrentInspect: (payload) => ipcRenderer.invoke('arc:torrent-inspect', payload),
  torrentStart: (payload) => ipcRenderer.invoke('arc:torrent-start', payload),
  torrentStreamOpen: (payload) => ipcRenderer.invoke('arc:torrent-stream-open', payload),
  openInDefaultBrowser: (payload) => ipcRenderer.invoke('arc:open-in-default-browser', payload || {}),

  // Subscriptions
  onTabEvent: subscribe('arc:tab-event'),
  onCommand: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, cmdOrObj, payload) => {
      try {
        if (cmdOrObj && typeof cmdOrObj === 'object' && typeof cmdOrObj.command === 'string') {
          callback(cmdOrObj.command, payload !== undefined ? payload : cmdOrObj);
        } else {
          callback(cmdOrObj, payload);
        }
      } catch (_err) {}
    };
    ipcRenderer.on('arc:command', handler);
    return () => ipcRenderer.removeListener('arc:command', handler);
  },
  onWebviewOpenUrl: subscribe('arc:webview-open-url'),
  onShieldsBlocked: subscribe('arc:shields-blocked'),
  onAdblockFilteringLog: subscribe('arc:adblock-filtering-log'),
  onDevToolsState: subscribe('arc:devtools-state'),
  onWindowFocus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const focusHandler = (_event, payload) => {
      try {
        callback(payload);
      } catch (_err) {}
    };
    const cmdHandler = (_event, cmdOrObj, payload) => {
      try {
        const cmdName =
          cmdOrObj && typeof cmdOrObj === 'object'
            ? cmdOrObj.command || cmdOrObj.cmd || ''
            : cmdOrObj;
        if (cmdName === 'window-focus-state') {
          callback(
            payload !== undefined
              ? payload
              : cmdOrObj &&
                  typeof cmdOrObj === 'object' &&
                  cmdOrObj.payload !== undefined
                ? cmdOrObj.payload
                : cmdOrObj
          );
        }
      } catch (_err) {}
    };
    ipcRenderer.on('arc:window-focus', focusHandler);
    ipcRenderer.on('arc:command', cmdHandler);
    return () => {
      ipcRenderer.removeListener('arc:window-focus', focusHandler);
      ipcRenderer.removeListener('arc:command', cmdHandler);
    };
  },
  onFullscreenChanged: subscribe('arc:fullscreen-changed'),
  onWindowResized: subscribe('arc:window-resized'),
  onOptimizerUpdated: subscribe('arc:optimizer-updated'),
  onMediaHardwareTierUpdated: subscribe('media:hardware-tier-updated'),
  onExternalRoute: subscribe('arc:external-route'),
  onVideoBubbleUpdated: subscribe('arc:video-bubble-updated'),
  onStateUpdated: subscribe('arc:state-updated'),

  // GraphProtocol (GAP v2.0.1) Client, System-1 Router, Multi-Mode Transports, CUA M19, M21 Adaptive Engine & Local Gateway
  gapGetState: () => ipcRenderer.invoke('arc:gap-get-state'),
  gapSaveConfig: (partial) =>
    ipcRenderer.invoke('arc:gap-save-config', partial && typeof partial === 'object' ? partial : {}),
  gapServerControl: (opts) =>
    ipcRenderer.invoke('arc:gap-server-control', opts && typeof opts === 'object' ? opts : {}),
  gapGetLocalServerToken: () => ipcRenderer.invoke('arc:gap-get-local-server-token'),
  gapTestGateway: (opts) =>
    ipcRenderer.invoke('arc:gap-test-gateway', opts && typeof opts === 'object' ? opts : {}),
  gapQuery: (opts) =>
    ipcRenderer.invoke('arc:gap-query', opts && typeof opts === 'object' ? opts : {}),
  gapMcpCall: (opts) =>
    ipcRenderer.invoke('arc:gap-mcp-call', opts && typeof opts === 'object' ? opts : {}),
  gapAgUiRun: (opts) =>
    ipcRenderer.invoke('arc:gap-agui-run', opts && typeof opts === 'object' ? opts : {}),
  gapSystem1Route: (opts) =>
    ipcRenderer.invoke('arc:gap-system1-route', opts && typeof opts === 'object' ? opts : {}),
  gapSystem1Status: (opts) =>
    ipcRenderer.invoke('arc:gap-system1-status', opts && typeof opts === 'object' ? opts : {}),
  gapDecide: (opts) =>
    ipcRenderer.invoke('arc:gap-decide', opts && typeof opts === 'object' ? opts : {}),
  gapSetTransportModes: (opts) =>
    ipcRenderer.invoke('arc:gap-transport-modes', opts && typeof opts === 'object' ? opts : {}),
  gapLanPairing: (opts) =>
    ipcRenderer.invoke('arc:gap-lan-pairing', opts && typeof opts === 'object' ? opts : {}),
  gapValidateEndpoint: (opts) =>
    ipcRenderer.invoke(
      'arc:gap-validate-endpoint',
      typeof opts === 'string' ? { uri: opts } : opts && typeof opts === 'object' ? opts : {}
    ),
  gapCuaDoctor: (opts) =>
    ipcRenderer.invoke('arc:gap-cua-doctor', opts && typeof opts === 'object' ? opts : { action: 'doctor' }),
  gapProbeOrigin: (opts) =>
    ipcRenderer.invoke('arc:gap-probe-origin', opts && typeof opts === 'object' ? opts : {}),
  gapDecideApproval: (opts) =>
    ipcRenderer.invoke('arc:gap-decide-approval', opts && typeof opts === 'object' ? opts : {}),
  gapVerifyReceipt: (opts) =>
    ipcRenderer.invoke('arc:gap-verify-receipt', opts && typeof opts === 'object' ? opts : {}),
  gapCancelStream: (opts) =>
    ipcRenderer.invoke(
      'arc:gap-cancel-stream',
      typeof opts === 'string'
        ? { streamId: opts }
        : opts && typeof opts === 'object'
          ? opts
          : {}
    ),
  onGapEvent: subscribe('arc:gap-event'),
});

contextBridge.exposeInMainWorld('arc', api);
contextBridge.exposeInMainWorld('reArc', api);
contextBridge.exposeInMainWorld('omniBrowser', api);
