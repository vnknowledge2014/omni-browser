package com.omni.browser.mobile.core

import android.app.Application
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder
import java.util.UUID

class BrowserStore(app: Application) : AndroidViewModel(app) {
    private val stateFile = File(app.filesDir, "omni_mobile_state.json")

    var state by mutableStateOf(loadInitialState())
        private set
    var isPrivateMode by mutableStateOf(false)
    val privateTabs = mutableStateListOf<MobileTab>()
    var activePrivateTabId by mutableStateOf<String?>(null)

    var showDrawer by mutableStateOf(false)
    var showAiSheet by mutableStateOf(false)
    var showLanPairing by mutableStateOf(false)
    var showSettings by mutableStateOf(false)
    var showReader by mutableStateOf(false)

    var readerTitle by mutableStateOf("")
    var readerContent by mutableStateOf("")
    var pageTitle by mutableStateOf("")
    var pageUrl by mutableStateOf("")
    var isLoading by mutableStateOf(false)
    var progress by mutableIntStateOf(0)
    var isBottomBarCollapsed by mutableStateOf(false)
    var blockedCount by mutableIntStateOf(0)
    var strippedParamsCount by mutableIntStateOf(0)
    var elementPickerActive by mutableStateOf(false)
    var statusToast by mutableStateOf<String?>(null)

    var gapIdentity by mutableStateOf<GapIdentity?>(null)
    var gapPeers by mutableStateOf<List<GapPeer>>(emptyList())
    var vaultCredentials by mutableStateOf<List<VaultCredential>>(emptyList())
    var vaultUnlocked by mutableStateOf(false)
    var isSyncing by mutableStateOf(false)

    val aiMessages = mutableStateListOf<OmniAIMessage>()
    var activeWebView: WebView? = null

    init {
        refreshGapState()
    }

    private fun loadInitialState(): PersistedMobileState = runCatching {
        if (stateFile.exists()) PersistedMobileState.fromJson(JSONObject(stateFile.readText()))
        else PersistedMobileState.defaultState()
    }.getOrElse { PersistedMobileState.defaultState() }

    fun saveState() {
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

    fun toast(msg: String) {
        statusToast = msg
        viewModelScope.launch {
            delay(2600)
            if (statusToast == msg) statusToast = null
        }
    }

    fun normalizeInputUrl(raw: String): String {
        val clean = raw.trim()
        if (clean.isEmpty()) return ""
        if (clean.startsWith("http://", true) || clean.startsWith("https://", true)) return clean
        if (!clean.contains(" ") && clean.contains(".")) return "https://$clean"
        return "https://duckduckgo.com/?q=${URLEncoder.encode(clean, "UTF-8")}"
    }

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
        if (isPrivateMode) {
            val idx = privateTabs.indexOfFirst { it.id == activePrivateTabId }
            if (idx >= 0) {
                privateTabs[idx] = privateTabs[idx].copy(url = target, updatedAt = now)
                activeWebView?.loadUrl(target)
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
                activeWebView?.loadUrl(target)
            } else {
                newTab(target, false)
            }
        }
        isBottomBarCollapsed = false
        pageUrl = target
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
        pageTitle = tab.title
        pageUrl = tab.url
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
        pageTitle = tab.title
        pageUrl = tab.url
        isBottomBarCollapsed = false
    }

    fun switchTab(delta: Int) {
        val list = activeTabs
        if (list.size <= 1) return
        val curIdx = list.indexOfFirst { it.id == activeTab?.id }.takeIf { it >= 0 } ?: return
        val next = (curIdx + delta + list.size) % list.size
        selectTab(list[next])
    }

    fun closeTab(tab: MobileTab) {
        if (tab.mode == TabMode.PRIVATE) {
            privateTabs.removeAll { it.id == tab.id }
            if (activePrivateTabId == tab.id) activePrivateTabId = privateTabs.lastOrNull()?.id
        } else {
            val now = System.currentTimeMillis()
            val updatedTombs = state.tombstones + (tab.id to now)
            updateSpace(tab.spaceId) { sp -> sp.copy(today = sp.today.filterNot { it.id == tab.id }, updatedAt = now) }
            val nextId = if (state.activeTabId == tab.id) activeSpace.today.lastOrNull()?.id else state.activeTabId
            state = state.copy(activeTabId = nextId, tombstones = updatedTombs)
            saveState()
        }
    }

    fun togglePrivateMode(enabled: Boolean) {
        isPrivateMode = enabled
        if (enabled && privateTabs.isEmpty()) newTab("", true)
        pageTitle = activeTab?.title.orEmpty()
        pageUrl = activeTab?.url.orEmpty()
    }

    fun burnPrivateSession() {
        privateTabs.clear()
        activePrivateTabId = null
        activeWebView?.apply {
            clearCache(true)
            clearHistory()
            clearFormData()
        }
        CookieManager.getInstance().removeAllCookies(null)
        CookieManager.getInstance().flush()
        WebStorage.getInstance().deleteAllData()
        isPrivateMode = false
        toast("Private session wiped.")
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
            if (url.isNotBlank()) pageUrl = url
        }
    }

    fun selectSpace(spaceId: String) {
        if (state.spaces.none { it.id == spaceId }) return
        isPrivateMode = false
        val sp = state.spaces.first { it.id == spaceId }
        state = state.copy(activeSpaceId = spaceId, activeTabId = sp.today.firstOrNull()?.id)
        saveState()
        pageTitle = activeTab?.title.orEmpty()
        pageUrl = activeTab?.url.orEmpty()
    }

    fun createSpace(name: String) {
        val clean = name.trim()
        if (clean.isEmpty()) return
        val sp = MobileSpace(id = "sp-${UUID.randomUUID().toString().take(8)}", name = clean)
        state = state.copy(spaces = state.spaces + sp, activeSpaceId = sp.id, activeTabId = null)
        saveState()
        toast("Created space $clean")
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
        syncConfig: SyncConfig = state.syncConfig,
        aiConfig: MobileAIConfig = state.aiConfig,
    ) {
        state = state.copy(
            adblockEnabled = adblockEnabled,
            stripTrackingEnabled = stripTrackingEnabled,
            adguardUserRules = adguardUserRules,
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
              ov.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(249,115,22,0.08);';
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
                res.onSuccess { (answer, label) -> aiMessages.add(OmniAIMessage("assistant", answer, label)) }
                    .onFailure { err -> aiMessages.add(OmniAIMessage("system", "Error: ${err.message}", "Switch provider in Settings")) }
            }
        }
    }

    private fun updateSpace(spaceId: String, transform: (MobileSpace) -> MobileSpace) {
        state = state.copy(spaces = state.spaces.map { if (it.id == spaceId) transform(it) else it })
        saveState()
    }
}
