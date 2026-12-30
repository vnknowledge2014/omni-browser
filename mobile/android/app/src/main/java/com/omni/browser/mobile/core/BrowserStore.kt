package com.omni.browser.mobile.core

import android.app.Application
import android.graphics.Bitmap
import android.view.View
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebStorage
import android.webkit.WebView
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.omni.browser.mobile.browser.WebViewManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URI
import java.net.URLEncoder
import java.util.UUID

class BrowserStore(app: Application) : AndroidViewModel(app) {
    private val stateFile = File(app.filesDir, "omni_mobile_state.json")
    private var toastJob: Job? = null

    val webViewManager = WebViewManager()

    var state by mutableStateOf(loadInitialState())
        private set

    // Thread-safe mirrors read by WebViewClient.shouldInterceptRequest on IO thread
    @Volatile var volatileAdblockEnabled: Boolean = state.adblockEnabled
    @Volatile var volatileStripTracking: Boolean = state.stripTrackingEnabled
    @Volatile var volatileAdguardRules: String = state.adguardUserRules
    @Volatile var volatilePageHost: String = ""

    var isPrivateMode by mutableStateOf(false)
    val privateTabs = mutableStateListOf<MobileTab>()
    var activePrivateTabId by mutableStateOf<String?>(null)

    var showDrawer by mutableStateOf(false)
    var showQuickMenu by mutableStateOf(false)
    var showAiSheet by mutableStateOf(false)
    var showLanPairing by mutableStateOf(false)
    var showSettings by mutableStateOf(false)
    var showReader by mutableStateOf(false)
    var showHistorySheet by mutableStateOf(false)

    var isSearchOverlayOpen by mutableStateOf(false)
    var searchOverlayInitialQuery by mutableStateOf("")

    var findInPageVisible by mutableStateOf(false)
    var findQuery by mutableStateOf("")
    var findMatchIndex by mutableIntStateOf(0)
    var findMatchCount by mutableIntStateOf(0)

    var desktopModeTabIds by mutableStateOf<Set<String>>(emptySet())
    val tabFavicons = mutableStateMapOf<String, Bitmap>()
    var activeTabError by mutableStateOf<TabLoadError?>(null)
    var recentlyClosedTab by mutableStateOf<MobileTab?>(null)

    var readerTitle by mutableStateOf("")
    var readerContent by mutableStateOf("")
    var pageTitle by mutableStateOf("")
    var pageUrl by mutableStateOf("")
    var canGoBack by mutableStateOf(false)
    var canGoForward by mutableStateOf(false)
    var isLoading by mutableStateOf(false)
    var progress by mutableIntStateOf(0)
    var isBottomBarCollapsed by mutableStateOf(false)
    var blockedCount by mutableIntStateOf(0)
    var strippedParamsCount by mutableIntStateOf(0)
    var elementPickerActive by mutableStateOf(false)
    var isAiThinking by mutableStateOf(false)

    var statusToast by mutableStateOf<String?>(null)
    var statusToastActionLabel by mutableStateOf<String?>(null)
    var statusToastAction by mutableStateOf<(() -> Unit)?>(null)

    var fullscreenCustomView by mutableStateOf<View?>(null)
    var fullscreenCustomViewCallback: WebChromeClient.CustomViewCallback? = null
    var pendingWebPermission by mutableStateOf<PermissionRequest?>(null)

    var gapIdentity by mutableStateOf<GapIdentity?>(null)
    var gapPeers by mutableStateOf<List<GapPeer>>(emptyList())
    var vaultCredentials by mutableStateOf<List<VaultCredential>>(emptyList())
    var vaultUnlocked by mutableStateOf(false)
    var isSyncing by mutableStateOf(false)

    val aiMessages = mutableStateListOf<OmniAIMessage>()
    var activeWebView: WebView? = null

    init {
        syncVolatiles()
        refreshGapState()
    }

    override fun onCleared() {
        webViewManager.destroyAll()
        super.onCleared()
    }

    private fun loadInitialState(): PersistedMobileState = runCatching {
        if (stateFile.exists()) PersistedMobileState.fromJson(JSONObject(stateFile.readText()))
        else PersistedMobileState.defaultState()
    }.getOrElse { PersistedMobileState.defaultState() }

    private fun syncVolatiles() {
        volatileAdblockEnabled = state.adblockEnabled
        volatileStripTracking = state.stripTrackingEnabled
        volatileAdguardRules = state.adguardUserRules
        volatilePageHost = runCatching { URI(pageUrl).host.orEmpty() }.getOrDefault("")
    }

    fun saveState() {
        syncVolatiles()
        runCatching { stateFile.writeText(state.toJson().toString()) }
    }

    val activeSpace: MobileSpace
        get() = state.spaces.firstOrNull { it.id == state.activeSpaceId } ?: state.spaces.first()

    val activeFavorites: List<FavoriteItem>
        get() = state.favoritesByProfile[activeSpace.profileId]
            ?: state.favoritesByProfile["default"]
            ?: emptyList()

    val activeTabs: List<MobileTab>
        get() = if (isPrivateMode) privateTabs else activeSpace.today

    val activeTab: MobileTab?
        get() = if (isPrivateMode) {
            privateTabs.firstOrNull { it.id == activePrivateTabId } ?: privateTabs.firstOrNull()
        } else {
            activeSpace.today.firstOrNull { it.id == state.activeTabId } ?: activeSpace.today.firstOrNull()
        }

    fun updateActiveUrl(url: String) {
        pageUrl = url
        volatilePageHost = runCatching { URI(url).host.orEmpty() }.getOrDefault("")
    }

    fun updateNavState(webView: WebView?) {
        canGoBack = webView?.canGoBack() == true
        canGoForward = webView?.canGoForward() == true
    }

    fun toast(msg: String, actionLabel: String? = null, action: (() -> Unit)? = null) {
        toastJob?.cancel()
        statusToast = msg
        statusToastActionLabel = actionLabel
        statusToastAction = action
        toastJob = viewModelScope.launch {
            delay(if (actionLabel != null) 4000 else 2400)
            if (statusToast == msg) {
                statusToast = null
                statusToastActionLabel = null
                statusToastAction = null
            }
        }
    }

    fun dismissToast() {
        toastJob?.cancel()
        statusToast = null
        statusToastActionLabel = null
        statusToastAction = null
    }

    fun openSearchOverlay(prefillCurrentUrl: Boolean = false) {
        searchOverlayInitialQuery = if (prefillCurrentUrl) {
            activeTab?.url?.takeIf { it.isNotBlank() }.orEmpty()
        } else {
            ""
        }
        isSearchOverlayOpen = true
    }

    fun normalizeInputUrl(raw: String): String = normalizeUrl(raw, state.searchEngine)

    fun navigate(rawInput: String) {
        var target = normalizeInputUrl(rawInput)
        if (target.isEmpty()) return
        if (state.stripTrackingEnabled) {
            val (cleaned, count, changed) = RustCoreBridge.stripTracking(target)
            if (changed) {
                target = cleaned
                strippedParamsCount += count
            }
        }
        val now = System.currentTimeMillis()
        isSearchOverlayOpen = false
        activeTabError = null
        isBottomBarCollapsed = false
        updateActiveUrl(target)

        if (isPrivateMode) {
            val idx = privateTabs.indexOfFirst { it.id == activePrivateTabId }
            if (idx >= 0) {
                val tabId = privateTabs[idx].id
                privateTabs[idx] = privateTabs[idx].copy(url = target, updatedAt = now)
                webViewManager.get(tabId)?.loadUrl(target)
            } else {
                newTab(target, true)
            }
        } else {
            val cur = activeTab
            if (cur != null) {
                updateSpace(activeSpace.id) { sp ->
                    sp.copy(
                        updatedAt = now,
                        today = sp.today.map { if (it.id == cur.id) it.copy(url = target, updatedAt = now) else it },
                    )
                }
                webViewManager.get(cur.id)?.loadUrl(target)
            } else {
                newTab(target, false)
            }
        }
    }

    fun newTab(url: String = "", priv: Boolean = isPrivateMode) {
        isPrivateMode = priv
        val normalized = if (url.isBlank()) "" else normalizeInputUrl(url)
        val tab = MobileTab(
            title = if (normalized.isBlank()) "Start" else normalized,
            url = normalized,
            mode = if (priv) TabMode.PRIVATE else TabMode.NORMAL,
            spaceId = activeSpace.id,
        )
        if (priv) {
            privateTabs.add(tab)
            activePrivateTabId = tab.id
        } else {
            updateSpace(activeSpace.id) { sp ->
                sp.copy(today = sp.today + tab, updatedAt = tab.updatedAt)
            }
            state = state.copy(activeTabId = tab.id)
            saveState()
        }
        activeTabError = null
        isBottomBarCollapsed = false
        pageTitle = tab.title
        updateActiveUrl(tab.url)
        updateNavState(webViewManager.get(tab.id))
    }

    fun selectTab(tab: MobileTab) {
        if (tab.mode == TabMode.PRIVATE) {
            isPrivateMode = true
            activePrivateTabId = tab.id
        } else {
            isPrivateMode = false
            state = state.copy(activeSpaceId = tab.spaceId, activeTabId = tab.id)
            saveState()
        }
        activeTabError = null
        isBottomBarCollapsed = false
        findInPageVisible = false
        pageTitle = tab.title
        updateActiveUrl(tab.url)
        updateNavState(webViewManager.get(tab.id))
    }

    fun switchTab(delta: Int) {
        val list = activeTabs
        if (list.size <= 1) return
        val curIdx = list.indexOfFirst { it.id == activeTab?.id }.takeIf { it >= 0 } ?: return
        val next = (curIdx + delta + list.size) % list.size
        selectTab(list[next])
    }

    fun closeTab(tab: MobileTab) {
        webViewManager.destroyTab(tab.id)
        tabFavicons.remove(tab.id)
        desktopModeTabIds = desktopModeTabIds - tab.id
        if (activeTabError?.tabId == tab.id) activeTabError = null

        if (tab.mode == TabMode.PRIVATE) {
            privateTabs.removeAll { it.id == tab.id }
            if (activePrivateTabId == tab.id) activePrivateTabId = privateTabs.lastOrNull()?.id
        } else {
            recentlyClosedTab = tab
            val now = System.currentTimeMillis()
            val updatedTombs = state.tombstones + (tab.id to now)
            updateSpace(tab.spaceId) { sp -> sp.copy(today = sp.today.filterNot { it.id == tab.id }, updatedAt = now) }
            val nextId = if (state.activeTabId == tab.id) activeSpace.today.lastOrNull()?.id else state.activeTabId
            state = state.copy(activeTabId = nextId, tombstones = updatedTombs)
            saveState()
            toast("Closed ${tab.displayHost}", actionLabel = "Undo") { undoCloseTab() }
        }
        pageTitle = activeTab?.title.orEmpty()
        updateActiveUrl(activeTab?.url.orEmpty())
        updateNavState(activeTab?.let { webViewManager.get(it.id) })
    }

    fun undoCloseTab() {
        val restored = recentlyClosedTab ?: return
        recentlyClosedTab = null
        dismissToast()
        val updatedTombs = state.tombstones - restored.id
        state = state.copy(tombstones = updatedTombs)
        updateSpace(restored.spaceId) { sp -> sp.copy(today = sp.today + restored, updatedAt = System.currentTimeMillis()) }
        selectTab(restored)
    }

    fun closeAllActiveTabs() {
        val tabs = activeTabs.toList()
        if (tabs.isEmpty()) return
        val ids = tabs.map { it.id }
        webViewManager.destroyTabs(ids)
        ids.forEach { tabFavicons.remove(it) }
        desktopModeTabIds = desktopModeTabIds - ids.toSet()
        activeTabError = null
        if (isPrivateMode) {
            privateTabs.clear()
            activePrivateTabId = null
        } else {
            val now = System.currentTimeMillis()
            val tombs = state.tombstones.toMutableMap()
            ids.forEach { tombs[it] = now }
            updateSpace(activeSpace.id) { sp -> sp.copy(today = emptyList(), updatedAt = now) }
            state = state.copy(activeTabId = null, tombstones = tombs)
            saveState()
        }
        pageTitle = ""
        updateActiveUrl("")
        updateNavState(null)
        toast("Closed ${tabs.size} tabs")
    }

    fun goBack() {
        val wv = activeWebView ?: return
        if (wv.canGoBack()) {
            activeTabError = null
            wv.goBack()
        }
    }

    fun goForward() {
        val wv = activeWebView ?: return
        if (wv.canGoForward()) {
            activeTabError = null
            wv.goForward()
        }
    }

    fun reloadOrStop() {
        val wv = activeWebView ?: return
        if (isLoading) {
            wv.stopLoading()
            isLoading = false
        } else {
            activeTabError = null
            wv.reload()
        }
    }

    fun retryActiveTab() {
        val err = activeTabError ?: return
        activeTabError = null
        val wv = webViewManager.get(err.tabId) ?: activeWebView
        if (err.url.isNotBlank()) wv?.loadUrl(err.url) else wv?.reload()
    }

    fun toggleDesktopMode() {
        val tab = activeTab ?: return
        val wv = webViewManager.get(tab.id) ?: return
        val enabling = tab.id !in desktopModeTabIds
        desktopModeTabIds = if (enabling) desktopModeTabIds + tab.id else desktopModeTabIds - tab.id
        webViewManager.setDesktopMode(tab.id, wv, enabling)
        wv.reload()
        toast(if (enabling) "Desktop site enabled" else "Mobile site restored")
    }

    fun openFindInPage() {
        findInPageVisible = true
        if (findQuery.isNotBlank()) activeWebView?.findAllAsync(findQuery)
    }

    fun updateFindQuery(q: String) {
        findQuery = q
        if (q.isBlank()) {
            activeWebView?.clearMatches()
            findMatchIndex = 0
            findMatchCount = 0
        } else {
            activeWebView?.findAllAsync(q)
        }
    }

    fun findNext(forward: Boolean) {
        activeWebView?.findNext(forward)
    }

    fun closeFindInPage() {
        findInPageVisible = false
        findQuery = ""
        findMatchIndex = 0
        findMatchCount = 0
        activeWebView?.clearMatches()
    }

    fun recordHistory(title: String, url: String) {
        if (isPrivateMode || url.isBlank()) return
        val latest = state.history.firstOrNull()
        if (latest != null && latest.url == url) {
            if (title.isNotBlank() && latest.title != title) {
                val updated = listOf(latest.copy(title = title)) + state.history.drop(1)
                state = state.copy(history = updated)
                saveState()
            }
            return
        }
        val entry = HistoryEntry(title = title.ifBlank { url }, url = url)
        state = state.copy(history = (listOf(entry) + state.history).take(300))
        saveState()
    }

    fun clearHistory() {
        state = state.copy(history = emptyList())
        saveState()
        toast("History cleared")
    }

    fun togglePrivateMode(enabled: Boolean) {
        isPrivateMode = enabled
        if (enabled && privateTabs.isEmpty()) newTab("", true)
        activeTabError = null
        pageTitle = activeTab?.title.orEmpty()
        updateActiveUrl(activeTab?.url.orEmpty())
        updateNavState(activeTab?.let { webViewManager.get(it.id) })
    }

    fun burnPrivateSession() {
        val ids = privateTabs.map { it.id }
        webViewManager.destroyTabs(ids)
        ids.forEach { tabFavicons.remove(it) }
        desktopModeTabIds = desktopModeTabIds - ids.toSet()
        privateTabs.clear()
        activePrivateTabId = null
        CookieManager.getInstance().removeAllCookies(null)
        CookieManager.getInstance().flush()
        WebStorage.getInstance().deleteAllData()
        isPrivateMode = false
        activeTabError = null
        pageTitle = activeTab?.title.orEmpty()
        updateActiveUrl(activeTab?.url.orEmpty())
        updateNavState(activeTab?.let { webViewManager.get(it.id) })
        toast("Private session burned")
    }

    fun updateTabMeta(tabId: String, title: String, url: String) {
        val now = System.currentTimeMillis()
        val pIdx = privateTabs.indexOfFirst { it.id == tabId }
        if (pIdx >= 0) {
            val old = privateTabs[pIdx]
            privateTabs[pIdx] = old.copy(
                title = title.ifBlank { old.title },
                url = url.ifBlank { old.url },
                updatedAt = now,
            )
        } else {
            state = state.copy(
                spaces = state.spaces.map { sp ->
                    if (sp.today.any { it.id == tabId }) {
                        sp.copy(
                            today = sp.today.map {
                                if (it.id == tabId) it.copy(
                                    title = title.ifBlank { it.title },
                                    url = url.ifBlank { it.url },
                                    updatedAt = now,
                                ) else it
                            },
                        )
                    } else sp
                },
            )
            saveState()
        }
        if (activeTab?.id == tabId) {
            if (title.isNotBlank()) pageTitle = title
            if (url.isNotBlank()) updateActiveUrl(url)
        }
    }

    fun selectSpace(spaceId: String) {
        if (state.spaces.none { it.id == spaceId }) return
        isPrivateMode = false
        val sp = state.spaces.first { it.id == spaceId }
        state = state.copy(activeSpaceId = spaceId, activeTabId = sp.today.firstOrNull()?.id)
        saveState()
        activeTabError = null
        pageTitle = activeTab?.title.orEmpty()
        updateActiveUrl(activeTab?.url.orEmpty())
        updateNavState(activeTab?.let { webViewManager.get(it.id) })
    }

    fun createSpace(name: String) {
        val clean = name.trim()
        if (clean.isEmpty()) return
        val sp = MobileSpace(id = "sp-${UUID.randomUUID().toString().take(8)}", name = clean)
        state = state.copy(spaces = state.spaces + sp, activeSpaceId = sp.id, activeTabId = null)
        saveState()
        toast("Created space $clean")
    }

    fun deleteSpace(spaceId: String) {
        if (state.spaces.size <= 1) {
            toast("Keep at least one space")
            return
        }
        val target = state.spaces.firstOrNull { it.id == spaceId } ?: return
        webViewManager.destroyTabs(target.today.map { it.id })
        val remaining = state.spaces.filterNot { it.id == spaceId }
        val nextActive = if (state.activeSpaceId == spaceId) remaining.first() else activeSpace
        state = state.copy(
            spaces = remaining,
            activeSpaceId = nextActive.id,
            activeTabId = nextActive.today.firstOrNull()?.id,
        )
        saveState()
        toast("Deleted space ${target.name}")
    }

    fun addFavoriteCurrent() {
        val tab = activeTab ?: return
        if (tab.url.isBlank()) return
        val profile = activeSpace.profileId
        val cur = state.favoritesByProfile[profile] ?: emptyList()
        if (cur.any { it.url == tab.url }) {
            toast("Already in Favorites")
            return
        }
        val fav = FavoriteItem(title = tab.title.ifBlank { tab.displayHost }, url = tab.url)
        state = state.copy(favoritesByProfile = state.favoritesByProfile + (profile to (cur + fav)))
        saveState()
        toast("Added to Favorites")
    }

    fun removeFavorite(favId: String) {
        val profile = activeSpace.profileId
        val cur = state.favoritesByProfile[profile] ?: return
        state = state.copy(favoritesByProfile = state.favoritesByProfile + (profile to cur.filterNot { it.id == favId }))
        saveState()
        toast("Removed favorite")
    }

    fun pinCurrent() {
        val tab = activeTab ?: return
        if (tab.url.isBlank()) return
        if (activeSpace.pinned.any { it.url == tab.url }) {
            toast("Already pinned")
            return
        }
        updateSpace(activeSpace.id) { sp ->
            sp.copy(pinned = sp.pinned + PinnedItem(title = tab.title.ifBlank { tab.displayHost }, url = tab.url))
        }
        toast("Pinned to ${activeSpace.name}")
    }

    fun removePinned(pinnedId: String) {
        updateSpace(activeSpace.id) { sp -> sp.copy(pinned = sp.pinned.filterNot { it.id == pinnedId }) }
        toast("Unpinned item")
    }

    fun appendAdguardRule(rule: String) {
        val clean = rule.trim()
        if (clean.isEmpty()) return
        val lines = state.adguardUserRules.lines().filter { it.isNotBlank() }.toMutableList()
        if (!lines.contains(clean)) {
            lines.add(clean)
            state = state.copy(adguardUserRules = lines.joinToString("\n"))
            saveState()
            toast("Blocked element: $clean")
        }
    }

    fun updateSettings(
        adblockEnabled: Boolean = state.adblockEnabled,
        stripTrackingEnabled: Boolean = state.stripTrackingEnabled,
        adguardUserRules: String = state.adguardUserRules,
        searchEngine: SearchEngine = state.searchEngine,
        themePreference: ThemePreference = state.themePreference,
        syncConfig: SyncConfig = state.syncConfig,
        aiConfig: MobileAIConfig = state.aiConfig,
    ) {
        state = state.copy(
            adblockEnabled = adblockEnabled,
            stripTrackingEnabled = stripTrackingEnabled,
            adguardUserRules = adguardUserRules,
            searchEngine = searchEngine,
            themePreference = themePreference,
            syncConfig = syncConfig,
            aiConfig = aiConfig,
        )
        saveState()
    }

    fun clearBrowsingData() {
        activeWebView?.apply {
            clearCache(true)
            clearHistory()
            clearFormData()
        }
        CookieManager.getInstance().removeAllCookies(null)
        CookieManager.getInstance().flush()
        WebStorage.getInstance().deleteAllData()
        toast("Cleared cache and cookies.")
    }

    fun extractPageText(onResult: (String) -> Unit) {
        val wv = activeWebView ?: return onResult("")
        wv.evaluateJavascript("(document.body && document.body.innerText ? document.body.innerText : '').slice(0,16000)") { raw ->
            val decoded = runCatching { JSONArray("[$raw]").getString(0) }.getOrDefault("")
            onResult(decoded)
        }
    }

    fun openReaderMode() {
        val wv = activeWebView ?: return toast("Open a webpage first.")
        val js = """
            (function() {
              const el = document.querySelector('article, main, [role="main"]') || document.body;
              const title = (document.querySelector('h1')?.innerText || document.title || '').trim();
              const paras = Array.from(el.querySelectorAll('p, h2, h3, li, blockquote')).map(x => (x.innerText || '').trim()).filter(t => t.length > 24);
              return JSON.stringify({ title, text: (paras.length ? paras.join('\n\n') : (el.innerText || '')).slice(0,32000) });
            })()
        """.trimIndent()
        wv.evaluateJavascript(js) { raw ->
            runCatching {
                val inner = JSONArray("[$raw]").getString(0)
                val obj = JSONObject(inner)
                readerTitle = obj.optString("title", pageTitle)
                readerContent = obj.optString("text", "")
                showReader = true
            }.onFailure { toast("Could not extract article text.") }
        }
    }

    fun toggleElementPicker() {
        val wv = activeWebView ?: return
        elementPickerActive = !elementPickerActive
        val flag = if (elementPickerActive) "true" else "false"
        val js = """
            (function() {
              if (window.__omniPickerCleanup) window.__omniPickerCleanup();
              if (!$flag) return;
              const host = location.hostname.replace(/^www\./, '');
              const ov = document.createElement('div');
              ov.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(212,196,36,0.12);';
              document.body.appendChild(ov);
              const fn = (e) => {
                e.preventDefault(); e.stopPropagation();
                ov.remove();
                const el = document.elementFromPoint(e.clientX, e.clientY);
                if (!el) return;
                let sel = el.tagName.toLowerCase();
                if (el.id) sel = '#' + el.id;
                else if (el.className && typeof el.className === 'string') {
                  const cls = el.className.trim().split(/\s+/).filter(Boolean).slice(0,2);
                  if (cls.length) sel += '.' + cls.join('.');
                }
                el.style.display = 'none';
                window.OmniPicker.postRule(host + '##' + sel);
                window.__omniPickerCleanup = null;
              };
              ov.addEventListener('click', fn, { once: true, capture: true });
              window.__omniPickerCleanup = () => { ov.remove(); window.__omniPickerCleanup = null; };
            })()
        """.trimIndent()
        wv.evaluateJavascript(js, null)
        toast(if (elementPickerActive) "Tap an element to hide it." else "Element picker off.")
    }

    fun refreshGapState() {
        viewModelScope.launch(Dispatchers.IO) {
            val dir = getApplication<Application>().filesDir
            val ident = RustCoreBridge.gapIdentity(dir)
            val peers = RustCoreBridge.gapListPeers(dir)
            withContext(Dispatchers.Main) {
                gapIdentity = ident
                gapPeers = peers
                if (state.aiConfig.pairedPeerId.isBlank() && peers.isNotEmpty()) {
                    updateSettings(aiConfig = state.aiConfig.copy(pairedPeerId = peers.first().peerId))
                }
            }
        }
    }

    fun acceptGapQr(qrUri: String, pinnedIp: String = ""): String? {
        val res = RustCoreBridge.gapAcceptQr(getApplication<Application>().filesDir, qrUri, pinnedIp)
        if (res.optBoolean("ok", false)) {
            refreshGapState()
            val peerId = res.optJSONObject("peer")?.optString("peerId").orEmpty()
            if (peerId.isNotBlank()) {
                updateSettings(aiConfig = state.aiConfig.copy(pairedPeerId = peerId, provider = MobileAIProvider.LAN_DESKTOP))
            }
            toast("Paired Desktop LAN PQC.")
            return null
        }
        return res.optString("error", "Invalid QR pairing URI.")
    }

    fun revokeGapPeer(peerId: String) {
        RustCoreBridge.gapRevokePeer(getApplication<Application>().filesDir, peerId)
        if (state.aiConfig.pairedPeerId == peerId) {
            updateSettings(aiConfig = state.aiConfig.copy(pairedPeerId = ""))
        }
        refreshGapState()
        toast("Revoked peer $peerId")
    }

    fun sendTabToDesktop(peerId: String) {
        val tab = activeTab ?: return
        if (tab.url.isBlank()) return
        viewModelScope.launch(Dispatchers.IO) {
            val gql = "mutation(\$url: String!, \$title: String) { browser_openTab(url: \$url, title: \$title) { id } }"
            val res = RustCoreBridge.gapLanQuery(
                getApplication<Application>().filesDir,
                peerId,
                gql,
                JSONObject().put("url", tab.url).put("title", tab.title),
            )
            withContext(Dispatchers.Main) {
                toast(if (res.optBoolean("ok", false)) "Sent tab to Desktop." else "Send failed: ${res.optString("error")}")
            }
        }
    }

    fun pullDesktopTabs(peerId: String) {
        viewModelScope.launch(Dispatchers.IO) {
            val gql = "query { browser_listTabs { id title url } }"
            val res = RustCoreBridge.gapLanQuery(getApplication<Application>().filesDir, peerId, gql)
            withContext(Dispatchers.Main) {
                if (!res.optBoolean("ok", false)) {
                    toast("Pull failed: ${res.optString("error")}")
                    return@withContext
                }
                val tabs = res.optJSONObject("body")?.optJSONObject("data")?.optJSONArray("browser_listTabs") ?: JSONArray()
                var added = 0
                val existingUrls = activeSpace.today.map { it.url }.toMutableSet()
                val newTabs = mutableListOf<MobileTab>()
                for (i in 0 until tabs.length()) {
                    val t = tabs.optJSONObject(i) ?: continue
                    val u = t.optString("url")
                    if (!u.startsWith("http") || !existingUrls.add(u)) continue
                    newTabs.add(MobileTab(title = t.optString("title", u), url = u, spaceId = activeSpace.id))
                    added++
                }
                if (newTabs.isNotEmpty()) {
                    updateSpace(activeSpace.id) { sp -> sp.copy(today = sp.today + newTabs) }
                }
                toast("Pulled $added tabs from Desktop.")
            }
        }
    }

    fun loadVaultFromSecureStore() {
        val raw = SecurePrefsStore.load(getApplication(), SecurePrefsStore.KEY_VAULT_JSON)
        if (raw.isNotBlank()) {
            runCatching {
                val arr = JSONArray(raw)
                vaultCredentials = buildList {
                    for (i in 0 until arr.length()) {
                        arr.optJSONObject(i)?.let { VaultCredential.fromJson(it)?.let(::add) }
                    }
                }
            }
        }
        vaultUnlocked = true
    }

    private fun workspaceJsonForSync(): JSONObject {
        val favs = JSONObject()
        state.favoritesByProfile.forEach { (k, list) -> favs.put(k, JSONArray(list.map { it.toJson() })) }
        val tombs = JSONObject()
        state.tombstones.forEach { (k, ts) -> tombs.put(k, JSONObject().put("deletedAt", ts)) }
        return JSONObject()
            .put("version", state.version)
            .put("syncedAt", System.currentTimeMillis())
            .put("activeSpaceId", state.activeSpaceId)
            .put("spaces", JSONArray(state.spaces.map { it.toJson() }))
            .put("favoritesByProfile", favs)
            .put("settings", JSONObject().put("adguardUserRules", state.adguardUserRules))
            .put("tombstones", tombs)
    }

    fun pullSync() {
        val ctx = getApplication<Application>()
        isSyncing = true
        viewModelScope.launch {
            runCatching {
                GitHubE2EESyncService.pull(
                    state.syncConfig,
                    SecurePrefsStore.load(ctx, SecurePrefsStore.KEY_GITHUB_PAT),
                    SecurePrefsStore.load(ctx, SecurePrefsStore.KEY_SYNC_PASSPHRASE),
                    workspaceJsonForSync(),
                )
            }.onSuccess { res ->
                val merged = PersistedMobileState.fromJson(res.mergedWorkspace)
                state = state.copy(
                    spaces = merged.spaces,
                    favoritesByProfile = merged.favoritesByProfile,
                    tombstones = merged.tombstones,
                    adguardUserRules = res.adguardUserRules ?: state.adguardUserRules,
                    syncConfig = state.syncConfig.copy(
                        lastSyncAt = System.currentTimeMillis(),
                        lastSyncStatus = "Pull OK · seq #${res.seq}",
                    ),
                )
                saveState()
                res.vaultCredentials?.let { creds ->
                    vaultCredentials = creds
                    SecurePrefsStore.save(ctx, SecurePrefsStore.KEY_VAULT_JSON, JSONArray(creds.map { it.toJson() }).toString())
                }
                toast("Pulled E2EE sync (seq #${res.seq})")
            }.onFailure { err ->
                updateSettings(syncConfig = state.syncConfig.copy(lastSyncStatus = "Error: ${err.message}"))
                toast(err.message ?: "Pull failed")
            }
            isSyncing = false
        }
    }

    fun pushSync() {
        val ctx = getApplication<Application>()
        isSyncing = true
        viewModelScope.launch {
            runCatching {
                GitHubE2EESyncService.push(
                    state.syncConfig,
                    SecurePrefsStore.load(ctx, SecurePrefsStore.KEY_GITHUB_PAT),
                    SecurePrefsStore.load(ctx, SecurePrefsStore.KEY_SYNC_PASSPHRASE),
                    workspaceJsonForSync(),
                    if (state.syncConfig.syncVault) vaultCredentials else null,
                )
            }.onSuccess { seq ->
                updateSettings(
                    syncConfig = state.syncConfig.copy(
                        lastSyncAt = System.currentTimeMillis(),
                        lastSyncStatus = "Push OK · seq #$seq",
                    ),
                )
                toast("Pushed E2EE sync (seq #$seq)")
            }.onFailure { err ->
                updateSettings(syncConfig = state.syncConfig.copy(lastSyncStatus = "Error: ${err.message}"))
                toast(err.message ?: "Push failed")
            }
            isSyncing = false
        }
    }

    fun sendAiMessage(mode: String, userLabel: String, question: String) {
        aiMessages.add(OmniAIMessage("user", userLabel))
        isAiThinking = true
        extractPageText { text ->
            viewModelScope.launch {
                val ctx = getApplication<Application>()
                val res = OmniAIService.ask(
                    ctx.filesDir,
                    mode,
                    pageTitle,
                    pageUrl,
                    text,
                    question,
                    state.aiConfig,
                    SecurePrefsStore.load(ctx, SecurePrefsStore.KEY_AI_API_KEY),
                )
                isAiThinking = false
                res.onSuccess { (answer, label) -> aiMessages.add(OmniAIMessage("assistant", answer, label)) }
                    .onFailure { err -> aiMessages.add(OmniAIMessage("system", "Error: ${err.message}", "Switch provider in Settings")) }
            }
        }
    }

    private fun updateSpace(spaceId: String, transform: (MobileSpace) -> MobileSpace) {
        state = state.copy(spaces = state.spaces.map { if (it.id == spaceId) transform(it) else it })
        saveState()
    }

    companion object {
        fun normalizeUrl(raw: String, engine: SearchEngine = SearchEngine.DUCKDUCKGO): String {
            val clean = raw.trim()
            if (clean.isEmpty()) return ""
            if (clean.startsWith("http://", true) || clean.startsWith("https://", true)) return clean
            if (!clean.contains(" ") && clean.contains(".") && !clean.startsWith(".")) return "https://$clean"
            return engine.searchUrl(URLEncoder.encode(clean, "UTF-8"))
        }
    }
}
