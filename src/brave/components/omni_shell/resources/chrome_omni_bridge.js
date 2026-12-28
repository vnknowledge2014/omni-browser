// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
//
// Chromium WebUI bridge implementing Omni Browser's complete preload IPC surface
// over chrome.send('omniBridge', [requestId, channel, payload]).

(function () {
  'use strict';

  if (window.__omniBridgeInitialized) {
    return;
  }
  window.__omniBridgeInitialized = true;

  try {
    document.documentElement.dataset.omniNativeWebui = '1';
    if (
      typeof URLSearchParams !== 'undefined' &&
      new URLSearchParams(window.location.search).get('shellLayer') === 'top'
    ) {
      document.documentElement.dataset.shellLayer = 'top';
    }
  } catch (_err) {}

  let nextRequestId = 1;
  const pending = new Map();
  const listeners = new Map();

  function addListener(channel, callback) {
    if (typeof callback !== 'function') {
      return () => {};
    }
    let set = listeners.get(channel);
    if (!set) {
      set = new Set();
      listeners.set(channel, set);
    }
    set.add(callback);
    return () => {
      const curr = listeners.get(channel);
      if (curr) {
        curr.delete(callback);
      }
    };
  }

  function invoke(channel, payload) {
    const id = nextRequestId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, channel });
      try {
        const serializedArg = payload === undefined ? null : payload;
        if (typeof chrome !== 'undefined' && typeof chrome.send === 'function') {
          chrome.send('omniBridge', [id, String(channel), serializedArg]);
        } else {
          pending.delete(id);
          reject(new Error('chrome.send unavailable outside WebUI context'));
        }
      } catch (err) {
        pending.delete(id);
        reject(err);
      }
    });
  }

  function send(channel, payload) {
    try {
      if (typeof chrome !== 'undefined' && typeof chrome.send === 'function') {
        chrome.send('omniBridge', [0, String(channel), payload === undefined ? null : payload]);
      }
    } catch (_err) {}
  }

  window.__omniBridgeResolve = function (requestId, ok, dataOrError) {
    const entry = pending.get(requestId);
    if (!entry) return;
    pending.delete(requestId);
    if (ok) {
      entry.resolve(dataOrError);
    } else {
      const msg =
        typeof dataOrError === 'string'
          ? dataOrError
          : (dataOrError && dataOrError.error) || 'Omni bridge call failed';
      entry.reject(new Error(msg));
    }
  };

  window.__omniBridgeEvent = function (channel, payload, extra) {
    const set = listeners.get(channel);
    if (!set || set.size === 0) return;
    for (const cb of Array.from(set)) {
      try {
        if (extra !== undefined) {
          cb(payload, extra);
        } else {
          cb(payload);
        }
      } catch (_err) {}
    }
  };

  const subscribe = (channel) => (callback) => addListener(channel, callback);

  function localSuggestBangs(query) {
    const router = window.__omniBangRouter;
    if (router && typeof router.suggestBangs === 'function') {
      try {
        return router.suggestBangs(query);
      } catch (_err) {}
    }
    return null;
  }

  function localResolveBang(query) {
    const router = window.__omniBangRouter;
    if (router && typeof router.parseBangQuery === 'function') {
      try {
        return router.parseBangQuery(query);
      } catch (_err) {}
    }
    return null;
  }

  const api = {
    get platform() {
      try {
        const ua = String(
          navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || ''
        ).toLowerCase();
        if (ua.includes('mac') || ua.includes('darwin')) return 'darwin';
        if (ua.includes('win')) return 'win32';
        if (ua.includes('linux') || ua.includes('x11') || ua.includes('nixos')) return 'linux';
      } catch (_err) {}
      return 'linux';
    },

    // State
    loadState: () => invoke('arc:load-state'),
    saveState: (nextState) => invoke('arc:save-state', nextState),

    // Chromium Native Stage & Compositor Layer Sync
    syncViewport: (layoutSpec) => invoke('arc:sync-viewport', layoutSpec),
    captureLiveSnapshots: () => invoke('arc:capture-live-snapshots'),
    setOverlayActive: (payload) =>
      invoke(
        'arc:set-overlay-active',
        typeof payload === 'boolean' ? { active: payload } : payload || {}
      ),
    ensureWebPaneInteractive: (payload) =>
      invoke('arc:ensure-web-pane-interactive', payload || {}),
    getLayerHitTestState: () => invoke('arc:get-layer-hittest-state'),
    openSettings: (tab) => invoke('arc:open-settings', tab || ''),
    notifySidebarHoverState: (payload) => send('arc:sidebar-hover-state', payload || {}),
    showNativeToast: (message) => send('arc:show-native-toast', message),
    tabAction: (payload) => invoke('arc:tab-action', payload || {}),
    hibernateInactiveTabs: () => invoke('arc:hibernate-inactive-tabs'),
    getMemoryStats: () => invoke('arc:get-memory-stats'),
    syncLittleArc: (payload) => invoke('arc:sync-little-arc', payload || {}),
    ensureProfileSession: (profileId) => invoke('arc:ensure-profile-session', profileId || 'work'),
    fuzzySearch: (needle, candidates) =>
      invoke('arc:fuzzy-search', { needle: String(needle || ''), candidates: candidates || [] }),

    // Shields & Site Permissions
    getShieldsStats: (host) => invoke('arc:get-shields-stats', host || ''),
    setShieldsEnabled: (host, enabled) =>
      invoke('arc:set-shields-enabled', { host: String(host || ''), enabled: Boolean(enabled) }),
    getAdblockState: () => invoke('arc:adblock-get-state'),
    setYouTubeAdblockEnabled: (enabled) =>
      invoke('arc:adblock-set-youtube-enabled', Boolean(enabled)),
    toggleAdblockSubscription: (url, enabled) =>
      invoke('arc:adblock-toggle-subscription', {
        url: String(url || ''),
        enabled: Boolean(enabled),
      }),
    addAdblockSubscription: (urlOrPayload, title) =>
      invoke(
        'arc:adblock-add-subscription',
        urlOrPayload && typeof urlOrPayload === 'object'
          ? urlOrPayload
          : { url: String(urlOrPayload || ''), ...(title ? { title: String(title) } : {}) }
      ),
    deleteAdblockSubscription: (url) =>
      invoke('arc:adblock-delete-subscription', String(url || '')),
    refreshAdblockFilters: (url) =>
      invoke('arc:adblock-refresh-filters', url ? { url: String(url) } : {}),
    getAdblockGeneral: () => invoke('arc:adblock-get-general'),
    setAdblockGeneral: (cfg) => invoke('arc:adblock-set-general', cfg || {}),
    resetAdblockDefaults: () => invoke('arc:adblock-reset-defaults'),
    saveCustomAdblockFilters: (rules) =>
      invoke('arc:adblock-save-custom-filters', String(rules || '')),
    appendCustomAdblockRule: (rule) =>
      invoke('arc:adblock-append-custom-rule', String(rule || '')),
    removeCustomAdblockRule: (rule) =>
      invoke('arc:adblock-remove-custom-rule', String(rule || '')),
    getAdblockStealth: () => invoke('arc:adblock-get-stealth'),
    setAdblockStealth: (cfg) => invoke('arc:adblock-set-stealth', cfg || {}),
    getAdblockAllowlist: () => invoke('arc:adblock-get-allowlist'),
    addAdblockAllowlist: (domain) =>
      invoke(
        'arc:adblock-add-allowlist',
        typeof domain === 'object' && domain !== null
          ? domain
          : { domain: String(domain || '') }
      ),
    removeAdblockAllowlist: (domain) =>
      invoke(
        'arc:adblock-remove-allowlist',
        typeof domain === 'object' && domain !== null
          ? domain
          : { domain: String(domain || '') }
      ),
    setAdblockAllowlistInverted: (inverted) =>
      invoke('arc:adblock-set-allowlist-inverted', { inverted: Boolean(inverted) }),
    clearAdblockAllowlist: () => invoke('arc:adblock-clear-allowlist'),
    toggleAdblockSiteAllowlist: (host, enabled) =>
      invoke(
        'arc:adblock-toggle-site-allowlist',
        typeof host === 'object' && host !== null
          ? host
          : enabled === undefined
            ? { host: String(host || '') }
            : { host: String(host || ''), enabled: Boolean(enabled) }
      ),
    getAdblockFilteringLog: () => invoke('arc:adblock-get-filtering-log'),
    clearAdblockFilteringLog: () => invoke('arc:adblock-clear-filtering-log'),
    setAdblockLogPaused: (paused) =>
      invoke('arc:adblock-set-log-paused', { paused: Boolean(paused) }),
    exportAdblockConfig: (opts) =>
      invoke(
        'arc:adblock-export-config',
        typeof opts === 'string' ? { format: opts } : opts || {}
      ),
    importAdblockConfig: (payload) =>
      invoke(
        'arc:adblock-import-config',
        typeof payload === 'string' ? { content: payload } : payload || {}
      ),
    getSitePermissions: (host) => invoke('arc:get-site-permissions', host || ''),
    setSitePermission: (host, permission, setting) =>
      invoke('arc:set-site-permission', {
        host: String(host || ''),
        permission: String(permission || ''),
        setting: String(setting || 'ask'),
      }),

    // Fast Navigation, Reader & Mobile Lite
    preconnectUrl: (url, profileId) =>
      invoke('arc:preconnect-url', { url: String(url || ''), profileId: profileId || 'work' }),
    toggleReaderMode: (tabId, forceState) =>
      invoke('arc:toggle-reader-mode', { tabId, forceState }),
    setMobileLite: (tabId, enabled) =>
      invoke('arc:set-mobile-lite', { tabId, enabled: Boolean(enabled) }),
    getTabModes: (tabId) => invoke('arc:get-tab-modes', tabId),

    // Optimizer, Downloads & Live Folders
    getOptimizerState: () => invoke('arc:get-optimizer-state'),
    setOptimizerMode: (mode) => invoke('arc:set-optimizer-mode', mode),
    getPerformancePrefs: () => invoke('arc:get-performance-prefs'),
    setPerformancePrefs: (prefs) =>
      invoke('arc:set-performance-prefs', prefs && typeof prefs === 'object' ? prefs : {}),
    peekNavAction: (actionOrPayload) =>
      invoke(
        'arc:peek-nav-action',
        typeof actionOrPayload === 'string'
          ? { action: actionOrPayload }
          : actionOrPayload && typeof actionOrPayload === 'object'
            ? actionOrPayload
            : {}
      ),
    controlDownload: (id, action) => invoke('arc:control-download', { id, action }),
    pollLiveFolder: (spec) => invoke('arc:poll-live-folder', spec || {}),
    setDefaultBrowser: () => invoke('arc:set-default-browser'),
    checkForUpdates: () => invoke('arc:check-for-updates'),
    simulateExternalUrl: (url) => invoke('arc:simulate-open-url', url),
    getWindowMetrics: () => invoke('arc:get-window-metrics'),

    // Native macOS Utilities & Importer
    copyText: (text) => invoke('arc:copy-text', String(text ?? '')),
    openLittleArc: (url) => invoke('arc:open-little-arc', String(url || '')),
    promoteLittleArcToMain: (payload) => invoke('arc:promote-little-arc', payload || {}),
    toggleTrafficLights: (visible) => invoke('arc:toggle-traffic-lights', visible),
    windowControl: (action, opts) =>
      invoke('arc:window-control', { action, ...(opts || {}) }),
    importFromArcApp: () => invoke('arc:import-from-arc-app'),
    syncFromArcApp: () => invoke('arc:sync-from-arc-app'),
    detectInstalledBrowsers: () => invoke('arc:detect-installed-browsers'),
    importFromBrowser: (payload) => invoke('arc:import-from-browser', payload || {}),
    refreshFavicons: (opts) => invoke('arc:refresh-favicons', opts || {}),
    restorePreArcBackup: (backupTimestamp) =>
      invoke('arc:restore-pre-arc-backup', backupTimestamp),
    githubSyncGetStatus: () => invoke('arc:github-sync-get-status'),
    githubSyncConfigure: (payload) => invoke('arc:github-sync-configure', payload || {}),
    githubSyncPush: (payload) => invoke('arc:github-sync-push', payload || {}),
    githubSyncPull: (payload) => invoke('arc:github-sync-pull', payload || {}),

    // Arc Max & Omni AI
    askArcMax: (payload) => invoke('arc:ask-arc-max', payload || {}),
    testAiConnection: (config) => invoke('arc:test-ai-connection', config || {}),
    getAiModels: (config) => invoke('arc:get-ai-models', config || {}),
    clearAiCache: () => invoke('arc:clear-ai-cache'),
    resolveInstantLink: (query) => invoke('arc:resolve-instant-link', query || ''),
    tidyTabsWithAi: (tabs) => invoke('arc:tidy-tabs', tabs || []),
    tidyTabTitlesWithAi: (tabs) => invoke('arc:tidy-tab-titles', tabs || []),
    tidyDownloadName: (payload) => invoke('arc:tidy-download-name', payload || {}),
    undoTidyDownload: (payload) => invoke('arc:undo-tidy-download', payload || {}),
    clearBrowsingData: (payload) => invoke('arc:clear-browsing-data', payload || {}),

    // Omni Vault
    vaultGetSummary: (filterQuery) => invoke('arc:vault-get-summary', filterQuery || ''),
    vaultSavePassword: (payload) => invoke('arc:vault-save-password', payload || {}),
    vaultGetSecret: (idOrPayload) =>
      invoke(
        'arc:vault-get-secret',
        idOrPayload && typeof idOrPayload === 'object' ? idOrPayload.id : idOrPayload
      ),
    vaultDeletePassword: (idOrPayload) =>
      invoke(
        'arc:vault-delete-password',
        idOrPayload && typeof idOrPayload === 'object' ? idOrPayload.id : idOrPayload
      ),
    vaultGeneratePassword: (optsOrLength) =>
      invoke('arc:vault-generate-password', optsOrLength),
    vaultSetNeverSave: (hostOrPayload, blocked) =>
      invoke(
        'arc:vault-set-never-save',
        hostOrPayload && typeof hostOrPayload === 'object'
          ? hostOrPayload
          : { host: hostOrPayload, blocked }
      ),
    vaultImportCsv: (payload) => invoke('arc:vault-import-csv', payload || {}),
    vaultExportCsv: (opts) => invoke('arc:vault-export-csv', opts || {}),
    vaultRenamePasskey: (idOrPayload, nickname) =>
      invoke(
        'arc:vault-rename-passkey',
        idOrPayload && typeof idOrPayload === 'object'
          ? idOrPayload
          : { id: idOrPayload, label: nickname }
      ),
    vaultDeletePasskey: (idOrPayload) =>
      invoke(
        'arc:vault-delete-passkey',
        idOrPayload && typeof idOrPayload === 'object' ? idOrPayload.id : idOrPayload
      ),
    vaultResolvePrompt: (payload) => invoke('arc:vault-resolve-prompt', payload || {}),
    vaultFillActiveTab: (payloadOrId) =>
      invoke(
        'arc:vault-fill-active-tab',
        payloadOrId && typeof payloadOrId === 'object'
          ? payloadOrId
          : { entryId: payloadOrId }
      ),
    vaultListContacts: () => invoke('arc:vault-list-contacts'),
    vaultSaveContact: (payload) => invoke('arc:vault-save-contact', payload || {}),
    vaultDeleteContact: (id) =>
      invoke('arc:vault-delete-contact', id && typeof id === 'object' ? id.id : id),
    vaultFillContactActiveTab: (payloadOrId) =>
      invoke(
        'arc:vault-fill-contact-active-tab',
        payloadOrId && typeof payloadOrId === 'object'
          ? payloadOrId
          : { contactId: payloadOrId }
      ),

    // MRU, Capture, Extensions, Downloads & DevTools
    getMruSnapshots: (tabIds) => invoke('arc:get-mru-snapshots', tabIds || []),
    capturePageSnapshot: (tabId) => invoke('arc:capture-page-snapshot', tabId),
    captureFullPageSnapshot: (tabId) => invoke('arc:capture-full-page', tabId),
    startElementCapture: (tabId) => invoke('arc:start-element-capture', tabId),
    saveCapturePng: (payload) => invoke('arc:save-capture-png', payload || {}),
    cropAndCopyCapture: (payload) => invoke('arc:crop-and-copy-capture', payload || {}),
    fetchLinkPreview: (payload) => invoke('arc:fetch-link-preview', payload || {}),
    listExtensions: (profileId) => invoke('arc:ext-list', profileId || 'work'),
    loadUnpackedExtension: (profileId, extDir) =>
      invoke('arc:ext-load', { profileId: profileId || 'work', extDir: extDir || '' }),
    loadExtensionPackage: (profileId, filePath) =>
      invoke('arc:ext-load-crx', { profileId: profileId || 'work', filePath: filePath || '' }),
    loadCrxExtension: (profileId, filePath) =>
      invoke('arc:ext-load-crx', { profileId: profileId || 'work', filePath: filePath || '' }),
    toggleExtensionEnabled: (profileId, extPathOrId, enabled) =>
      invoke(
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
      invoke('arc:ext-remove', { profileId, extId }),
    openExtensionPopup: (payload) =>
      invoke(
        'arc:ext-open-popup',
        typeof payload === 'string' ? { extId: payload } : payload || {}
      ),
    closeExtensionPopup: () => invoke('arc:ext-close-popup'),
    extSetIncognito: (extId, enabled) =>
      invoke(
        'arc:ext-set-incognito',
        typeof extId === 'object' && extId !== null
          ? extId
          : { extId: String(extId || ''), enabled: Boolean(enabled) }
      ),
    extOpenOptions: (extId) =>
      invoke(
        'arc:ext-open-options',
        typeof extId === 'object' && extId !== null
          ? extId
          : { extId: String(extId || '') }
      ),
    extSetCoop: (enabled) =>
      invoke(
        'arc:ext-set-coop',
        typeof enabled === 'object' && enabled !== null
          ? enabled
          : { enabled: Boolean(enabled) }
      ),
    revealDownloadInFinder: (filePath) => invoke('arc:reveal-download', filePath || ''),
    setWindowBackgroundColor: (hexOrTheme) => invoke('arc:set-window-bg', hexOrTheme || ''),
    openActiveDevTools: (tabId, opts) =>
      invoke('arc:open-active-devtools', { tabId, opts: opts || {} }),
    getDevToolsState: (tabId) => invoke('arc:devtools-get-state', tabId),
    saveActivePage: (tabId) => invoke('arc:save-active-page', tabId),
    resolvePermissionPrompt: (payload) =>
      invoke('arc:permission-prompt-resolve', payload || {}),
    getPushMessaging: () => invoke('arc:get-push-messaging'),
    setPushMessaging: (enabled) =>
      invoke('arc:set-push-messaging', { enabled: Boolean(enabled) }),
    resolveBang: (query) => {
      const local = localResolveBang(query);
      if (local !== null) return Promise.resolve(local);
      return invoke('arc:resolve-bang', query || '');
    },
    suggestBangs: (query) => {
      const local = localSuggestBangs(query);
      if (local !== null) return Promise.resolve(local);
      return invoke('arc:suggest-bangs', query || '');
    },
    openNewWindow: (opts) => invoke('omni-workspace:open-window', opts || {}),
    listWorkspaceWindows: () => invoke('omni-workspace:list-windows'),
    getVideoBubbleState: () => invoke('arc:get-video-bubble-state'),
    controlVideoBubble: (payload) => invoke('arc:control-video-bubble', payload || {}),
    getMediaHardwareTier: (opts) =>
      invoke(
        'arc:get-media-hardware-tier',
        opts && typeof opts === 'object' ? opts : {}
      ),
    setMediaCodecPolicy: (policy) =>
      invoke(
        'arc:set-media-codec-policy',
        typeof policy === 'object' && policy !== null
          ? policy
          : { policy: String(policy || 'auto') }
      ),
    setYouTubeAudioOnly: (enabled, tabId) =>
      invoke(
        'arc:set-youtube-audio-only',
        typeof enabled === 'object' && enabled !== null
          ? enabled
          : {
              enabled: Boolean(enabled),
              ...(tabId ? { tabId: String(tabId) } : {}),
            }
      ),
    notifyRendererReady: (summary) => send('arc:renderer-ready', summary || {}),

    // Omni AI Streaming & Workspace Engine
    diaChatStreamStart: (idOrPayload, messages, options) => {
      let payload;
      if (typeof idOrPayload === 'string') {
        payload = { id: idOrPayload, messages: messages || [], options: options || {} };
      } else {
        payload = idOrPayload && typeof idOrPayload === 'object' ? idOrPayload : {};
      }
      return invoke('arc:dia-chat-stream-start', {
        id: String(payload.id || ''),
        messages: Array.isArray(payload.messages) ? payload.messages : [],
        options: payload.options && typeof payload.options === 'object' ? payload.options : {},
      });
    },
    diaChatStreamCancel: (idOrPayload) => {
      const id = idOrPayload && typeof idOrPayload === 'object' ? idOrPayload.id : idOrPayload;
      return invoke('arc:dia-chat-stream-cancel', { id: String(id || '') });
    },
    onDiaStreamEvent: subscribe('arc:dia-stream-event'),
    diaExtractMentionsContext: (mentionsOrPayload, userPrompt) => {
      let mentions = [];
      let prompt = '';
      let query = '';
      let selection;
      let maxContextChars;
      let activeTabId;
      let recentUserMessages;
      let spaceTabIds;
      if (Array.isArray(mentionsOrPayload)) {
        mentions = mentionsOrPayload;
        prompt = String(userPrompt || '');
      } else if (typeof mentionsOrPayload === 'string') {
        prompt = mentionsOrPayload;
      } else if (mentionsOrPayload && typeof mentionsOrPayload === 'object') {
        mentions = Array.isArray(mentionsOrPayload.mentions) ? mentionsOrPayload.mentions : [];
        prompt = String(mentionsOrPayload.userPrompt || mentionsOrPayload.query || '');
        query = String(mentionsOrPayload.query || '');
        if (mentionsOrPayload.selection !== undefined && mentionsOrPayload.selection !== null) {
          if (typeof mentionsOrPayload.selection === 'object') {
            const selText = String(mentionsOrPayload.selection.text || '').trim();
            if (selText) {
              selection = {
                text: selText,
                title: String(mentionsOrPayload.selection.title || '').trim(),
                url: String(mentionsOrPayload.selection.url || '').trim(),
              };
            }
          } else {
            const selText = String(mentionsOrPayload.selection || '').trim();
            if (selText) selection = selText;
          }
        }
        if (mentionsOrPayload.maxContextChars !== undefined)
          maxContextChars = mentionsOrPayload.maxContextChars;
        if (mentionsOrPayload.activeTabId !== undefined)
          activeTabId = mentionsOrPayload.activeTabId;
        if (Array.isArray(mentionsOrPayload.recentUserMessages))
          recentUserMessages = mentionsOrPayload.recentUserMessages
            .map((s) => String(s || '').trim())
            .filter(Boolean)
            .slice(-6);
        if (Array.isArray(mentionsOrPayload.spaceTabIds))
          spaceTabIds = mentionsOrPayload.spaceTabIds
            .map((s) => String(s || '').trim())
            .filter(Boolean)
            .slice(0, 10);
      }
      const payload = { mentions, userPrompt: prompt };
      if (query) payload.query = query;
      if (selection) payload.selection = selection;
      if (typeof maxContextChars === 'number' && maxContextChars > 0)
        payload.maxContextChars = maxContextChars;
      if (activeTabId) payload.activeTabId = String(activeTabId);
      if (recentUserMessages && recentUserMessages.length > 0)
        payload.recentUserMessages = recentUserMessages;
      if (spaceTabIds && spaceTabIds.length > 0) payload.spaceTabIds = spaceTabIds;
      return invoke('arc:dia-extract-mentions-context', payload);
    },
    diaGetSkills: () => invoke('arc:dia-get-skills'),
    diaSaveSkill: (skill) =>
      invoke('arc:dia-save-skill', skill && typeof skill === 'object' ? skill : {}),
    diaDeleteSkill: (idOrPayload) => {
      const slugOrId =
        idOrPayload && typeof idOrPayload === 'object'
          ? idOrPayload.slug || idOrPayload.id
          : idOrPayload;
      return invoke('arc:dia-delete-skill', slugOrId);
    },
    diaGetMemories: (category) =>
      invoke('arc:dia-get-memories', typeof category === 'string' ? category : ''),
    diaUpdateProfile: (updates) =>
      invoke('arc:dia-update-profile', updates && typeof updates === 'object' ? updates : {}),
    diaAddMemory: (contentOrPayload, tags) => {
      let content = '';
      let memoryTags = [];
      let category = '';
      if (
        contentOrPayload &&
        typeof contentOrPayload === 'object' &&
        !Array.isArray(contentOrPayload)
      ) {
        content = String(contentOrPayload.content || contentOrPayload.fact || '');
        category =
          typeof contentOrPayload.category === 'string' ? contentOrPayload.category : '';
        memoryTags = Array.isArray(contentOrPayload.tags)
          ? contentOrPayload.tags
          : category
            ? [category]
            : [];
      } else {
        content = String(contentOrPayload || '');
        memoryTags = Array.isArray(tags) ? tags : tags ? [String(tags)] : [];
      }
      return invoke('arc:dia-add-memory', { content, category, tags: memoryTags });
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
      return invoke('arc:dia-update-memory', { id, content: text, tags: memoryTags });
    },
    diaDeleteMemory: (idOrPayload) => {
      const id = idOrPayload && typeof idOrPayload === 'object' ? idOrPayload.id : idOrPayload;
      return invoke('arc:dia-delete-memory', id);
    },
    diaClearMemory: () => invoke('arc:dia-clear-memory'),
    diaGetMemoryStats: () => invoke('arc:dia-get-memory-stats'),
    onToggleDiaChat: subscribe('toggle-dia-chat'),

    // Private & Tor Windows
    openPrivateWindow: (initialUrl) =>
      invoke('omni-private:open-window', { mode: 'private', initialUrl }),
    openTorWindow: (initialUrl) =>
      invoke('omni-private:open-window', { mode: 'tor', initialUrl }),
    listPrivateTorWindows: () => invoke('omni-private:list-windows'),
    torGetStatus: () => invoke('arc:tor-get-status'),
    torInstallBundle: (opts) => invoke('arc:tor-install-bundle', opts || {}),
    torStart: (opts) => invoke('arc:tor-start', opts || {}),
    torStop: () => invoke('arc:tor-stop'),
    torNewCircuit: (windowId = '') => invoke('arc:tor-new-circuit', { windowId }),
    torCircuitInfo: () => invoke('arc:tor-circuit-info'),

    // Security & Spaces Lock
    securityGetSummary: () => invoke('arc:security-get-summary'),
    securitySetDoh: (payload) => invoke('arc:security-set-doh', payload || {}),
    securityInspectTls: (payload) => invoke('arc:security-inspect-tls', payload || {}),
    securityShredSiteData: (payload) => invoke('arc:security-shred-site-data', payload || {}),
    verifyFileSha256: (payload) => invoke('arc:verify-file-sha256', payload || {}),
    spacesToggleLock: (payload) => invoke('arc:spaces-toggle-lock', payload || {}),
    spacesUnlock: (payload) => invoke('arc:spaces-unlock', payload || {}),
    vaultAuditHibp: () => invoke('arc:vault-audit-hibp'),

    // Media Sniffer, IDM & Torrents
    mediaSnifferList: (tabId) => invoke('arc:media-sniffer-list', tabId),
    mediaSnifferDownload: (payload) => invoke('arc:media-sniffer-download', payload || {}),
    openExternalPlayer: (url) => invoke('arc:open-external-player', url || ''),
    idmStartDownload: (payload) => invoke('arc:idm-start', payload || {}),
    idmPauseDownload: (downloadId) => invoke('arc:idm-pause', downloadId),
    idmResumeDownload: (downloadId) => invoke('arc:idm-resume', downloadId),
    idmCancelDownload: (downloadId) => invoke('arc:idm-cancel', downloadId),
    getTransfers: () => invoke('arc:idm-transfers'),
    torrentInspect: (payload) => invoke('arc:torrent-inspect', payload || {}),
    torrentStart: (payload) => invoke('arc:torrent-start', payload || {}),
    torrentStreamOpen: (payload) => invoke('arc:torrent-stream-open', payload || {}),
    openInDefaultBrowser: (payload) => invoke('arc:open-in-default-browser', payload || {}),

    // Subscriptions
    onTabEvent: subscribe('arc:tab-event'),
    // GraphProtocol (GAP v2.0.1)
    gapGetState: () => invoke('arc:gap-get-state'),
    gapSaveConfig: (partial) => invoke('arc:gap-save-config', partial || {}),
    gapServerControl: (opts) => invoke('arc:gap-server-control', opts || {}),
    gapGetLocalServerToken: () => invoke('arc:gap-get-local-server-token'),
    gapTestGateway: (opts) => invoke('arc:gap-test-gateway', opts || {}),
    gapQuery: (opts) => invoke('arc:gap-query', opts || {}),
    gapMcpCall: (opts) => invoke('arc:gap-mcp-call', opts || {}),
    gapAgUiRun: (opts) => invoke('arc:gap-agui-run', opts || {}),
    gapSystem1Route: (opts) => invoke('arc:gap-system1-route', opts || {}),
    gapSystem1Status: (opts) => invoke('arc:gap-system1-status', opts || {}),
    gapDecide: (opts) => invoke('arc:gap-decide', opts || {}),
    gapSetTransportModes: (opts) => invoke('arc:gap-transport-modes', opts || {}),
    gapLanPairing: (opts) => invoke('arc:gap-lan-pairing', opts || {}),
    gapValidateEndpoint: (opts) =>
      invoke(
        'arc:gap-validate-endpoint',
        typeof opts === 'string' ? { uri: opts } : opts || {}
      ),
    gapCuaDoctor: (opts) => invoke('arc:gap-cua-doctor', opts || { action: 'doctor' }),
    gapProbeOrigin: (opts) => invoke('arc:gap-probe-origin', opts || {}),
    gapDecideApproval: (opts) => invoke('arc:gap-decide-approval', opts || {}),
    gapVerifyReceipt: (opts) => invoke('arc:gap-verify-receipt', opts || {}),
    gapCancelStream: (arg) =>
      invoke(
        'arc:gap-cancel-stream',
        typeof arg === 'string'
          ? { streamId: arg }
          : arg && typeof arg === 'object'
            ? arg
            : {}
      ),
    onGapEvent: subscribe('arc:gap-event'),
    onCommand: (callback) => {
      if (typeof callback !== 'function') return () => {};
      return addListener('arc:command', (cmdOrObj, payload) => {
        if (cmdOrObj && typeof cmdOrObj === 'object') {
          const cmdName =
            typeof cmdOrObj.command === 'string'
              ? cmdOrObj.command
              : typeof cmdOrObj.cmd === 'string'
                ? cmdOrObj.cmd
                : '';
          if (cmdName) {
            const resolvedPayload =
              payload !== undefined
                ? payload
                : cmdOrObj.payload !== undefined
                  ? cmdOrObj.payload
                  : cmdOrObj;
            callback(cmdName, resolvedPayload);
            return;
          }
        }
        callback(cmdOrObj, payload);
      });
    },
    onWebviewOpenUrl: subscribe('arc:webview-open-url'),
    onShieldsBlocked: subscribe('arc:shields-blocked'),
    onAdblockFilteringLog: subscribe('arc:adblock-filtering-log'),
    onAdblockStateUpdated: subscribe('arc:adblock-state-updated'),
    onDevToolsState: subscribe('arc:devtools-state'),
    onWindowFocus: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const unsubFocus = addListener('arc:window-focus', (payload) => {
        try {
          callback(Boolean(payload?.focused ?? payload));
        } catch (_err) {}
      });
      const unsubCmd = addListener('arc:command', (cmdOrObj, payload) => {
        try {
          const cmdName =
            cmdOrObj && typeof cmdOrObj === 'object'
              ? cmdOrObj.cmd || cmdOrObj.command || ''
              : cmdOrObj;
          if (cmdName === 'window-focus-state') {
            const resolvedPayload =
              payload !== undefined
                ? payload
                : cmdOrObj &&
                    typeof cmdOrObj === 'object' &&
                    cmdOrObj.payload !== undefined
                  ? cmdOrObj.payload
                  : cmdOrObj;
            callback(Boolean(resolvedPayload?.focused ?? resolvedPayload));
          }
        } catch (_err) {}
      });
      return () => {
        unsubFocus();
        unsubCmd();
      };
    },
    onFullscreenChanged: subscribe('arc:fullscreen-changed'),
    onWindowResized: subscribe('arc:window-resized'),
    onOptimizerUpdated: subscribe('arc:optimizer-updated'),
    onExternalRoute: subscribe('arc:external-route'),
    onVideoBubbleUpdated: subscribe('arc:video-bubble-updated'),
    onMediaHardwareTierUpdated: subscribe('media:hardware-tier-updated'),
    onStateUpdated: subscribe('arc:state-updated'),
  };

  window.arc = api;
  window.reArc = api;
  window.omniBrowser = api;

  window.omniStart = {
    getBootstrap: () => invoke('arc:omni-start-bootstrap'),
    getOmniStartBootstrap: () => invoke('arc:omni-start-bootstrap'),
    submit: (payload) => invoke('arc:omni-start-submit', payload || {}),
    submitOmniStart: (payload) => invoke('arc:omni-start-submit', payload || {}),
  };

  function makeNormalizedCommandSubscriber(channelName) {
    return (callback) => {
      if (typeof callback !== 'function') return () => {};
      const dispatch = (cmdOrObj, payload) => {
        if (cmdOrObj && typeof cmdOrObj === 'object') {
          const cmdName =
            typeof cmdOrObj.cmd === 'string'
              ? cmdOrObj.cmd
              : typeof cmdOrObj.command === 'string'
                ? cmdOrObj.command
                : '';
          if (cmdName) {
            const resolvedPayload =
              payload !== undefined
                ? payload
                : cmdOrObj.payload !== undefined
                  ? cmdOrObj.payload
                  : cmdOrObj;
            callback(cmdName, resolvedPayload);
            return;
          }
        }
        callback(cmdOrObj, payload);
      };
      const unsubSpecific = addListener(channelName, dispatch);
      const unsubArc = addListener('arc:command', dispatch);
      return () => {
        unsubSpecific();
        unsubArc();
      };
    };
  }

  window.omniPrivate = {
    action: (payload) => invoke('omni-private:action', payload || {}),
    torGetStatus: () => invoke('arc:tor-get-status'),
    torInstallBundle: () => invoke('arc:tor-install-bundle', {}),
    torStart: (opts) => invoke('arc:tor-start', opts || {}),
    torStop: () => invoke('arc:tor-stop'),
    torNewCircuit: (windowId) => invoke('arc:tor-new-circuit', { windowId }),
    torInspectCircuit: () => invoke('arc:tor-circuit-info'),
    openWindow: (mode, initialUrl) =>
      invoke('omni-private:open-window', { mode, initialUrl }),
    suggestBangs: (query) => api.suggestBangs(query),
    onState: subscribe('omni-private:state'),
    onFocusUrl: subscribe('omni-private:focus-url'),
    onToast: subscribe('omni-private:toast'),
    onCommand: makeNormalizedCommandSubscriber('omni-private:command'),
  };

  window.omniWorkspace = {
    action: (windowId, action, payload) =>
      invoke('omni-workspace:action', { windowId, action, ...(payload || {}) }),
    listSpaces: () => invoke('omni-workspace:list-spaces'),
    suggestBangs: (query) => api.suggestBangs(query),
    onState: subscribe('omni-workspace:state'),
    onFocusUrl: subscribe('omni-workspace:focus-url'),
    onToast: subscribe('omni-workspace:toast'),
    onCommand: makeNormalizedCommandSubscriber('omni-workspace:command'),
  };

  window.omniCredentialBubble = {
    onRender: subscribe('arc:credential-bubble-render'),
    resolvePrompt: (payload) => invoke('arc:vault-resolve-prompt', payload || {}),
    reportHeight: (height) => send('arc:credential-bubble-height', { height }),
    notifyReady: () => send('arc:credential-bubble-ready', {}),
  };
})();
