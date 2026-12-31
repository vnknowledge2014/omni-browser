package com.omni.browser.mobile.core

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.util.UUID

enum class TabMode(val wire: String) {
    NORMAL("normal"),
    PRIVATE("privateMode"),
    ;

    companion object {
        fun fromWire(v: String?): TabMode = if (v == "privateMode") PRIVATE else NORMAL
    }
}

enum class SearchEngine(val wire: String, val label: String) {
    DUCKDUCKGO("duckduckgo", "DuckDuckGo"),
    GOOGLE("google", "Google"),
    BRAVE("brave", "Brave"),
    KAGI("kagi", "Kagi"),
    PERPLEXITY("perplexity", "Perplexity"),
    ;

    fun searchUrl(encodedQuery: String): String = when (this) {
        DUCKDUCKGO -> "https://duckduckgo.com/?q=$encodedQuery"
        GOOGLE -> "https://www.google.com/search?q=$encodedQuery"
        BRAVE -> "https://search.brave.com/search?q=$encodedQuery"
        KAGI -> "https://kagi.com/search?q=$encodedQuery"
        PERPLEXITY -> "https://www.perplexity.ai/search?q=$encodedQuery"
    }

    companion object {
        fun fromWire(v: String?): SearchEngine =
            entries.firstOrNull { it.wire == v } ?: DUCKDUCKGO
    }
}

enum class ThemePreference(val wire: String, val label: String) {
    SYSTEM("system", "System"),
    DARK("dark", "Dark"),
    LIGHT("light", "Light"),
    ;

    companion object {
        fun fromWire(v: String?): ThemePreference =
            entries.firstOrNull { it.wire == v } ?: DARK
    }
}

enum class AppLanguage(val wire: String, val label: String) {
    AUTO("auto", "Auto"),
    EN("en", "English"),
    VI("vi", "Tiếng Việt"),
    ;

    companion object {
        fun fromWire(v: String?): AppLanguage =
            entries.firstOrNull { it.wire == v } ?: AUTO
    }
}

enum class ToolbarStyle(val wire: String, val label: String) {
    COMPACT_PILL("compact_pill", "Compact Pill"),
    CLASSIC_NAV("classic_nav", "Classic Nav"),
    ;

    companion object {
        fun fromWire(v: String?): ToolbarStyle =
            entries.firstOrNull { it.wire == v } ?: COMPACT_PILL
    }
}

enum class SettingsPage {
    HUB,
    GENERAL,
    APPEARANCE,
    SHIELDS,
    SYNC,
    AI,
    VAULT,
    ABOUT,
}

enum class MobileAIProvider(val wire: String, val label: String, val shortLabel: String, val subtitle: String) {
    LAN_DESKTOP("lan_desktop", "Desktop LAN PQC", "Desktop", "Paired Mac or NixOS over encrypted LAN"),
    OLLAMA_LAN("ollama_lan", "Ollama LAN", "Ollama", "Self-hosted local model on Wi-Fi"),
    OPENAI("openai", "OpenAI Compatible", "OpenAI", "HTTPS endpoint or gateway"),
    ANTHROPIC("anthropic", "Anthropic Claude", "Claude", "Direct Claude Messages API"),
    GEMINI("gemini", "Google Gemini", "Gemini", "Direct Gemini Generate API"),
    ;

    companion object {
        fun fromWire(v: String?): MobileAIProvider = entries.firstOrNull { it.wire == v } ?: LAN_DESKTOP
    }
}

data class LinkContextTarget(
    val url: String,
    val imageUrl: String? = null,
    val title: String = "",
)

data class DownloadRecord(
    val id: String = UUID.randomUUID().toString(),
    val fileName: String,
    val url: String,
    val mimeType: String = "",
    val downloadId: Long = -1L,
    val timestamp: Long = System.currentTimeMillis(),
) {
    val displayHost: String
        get() = runCatching { URI(url).host.orEmpty().removePrefix("www.").ifBlank { url } }.getOrDefault(url)

    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("fileName", fileName)
        .put("url", url)
        .put("mimeType", mimeType)
        .put("downloadId", downloadId)
        .put("timestamp", timestamp)

    companion object {
        fun fromJson(obj: JSONObject): DownloadRecord? {
            val fileName = obj.optString("fileName")
            val url = obj.optString("url")
            if (fileName.isBlank() || url.isBlank()) return null
            return DownloadRecord(
                id = obj.optString("id").ifBlank { UUID.randomUUID().toString() },
                fileName = fileName,
                url = url,
                mimeType = obj.optString("mimeType", ""),
                downloadId = obj.optLong("downloadId", -1L),
                timestamp = obj.optLong("timestamp", System.currentTimeMillis()),
            )
        }
    }
}

data class HistoryEntry(
    val id: String = UUID.randomUUID().toString(),
    val title: String,
    val url: String,
    val visitedAt: Long = System.currentTimeMillis(),
) {
    val displayHost: String
        get() = runCatching {
            URI(url).host.orEmpty().removePrefix("www.").ifBlank { url }
        }.getOrDefault(url)

    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("title", title)
        .put("url", url)
        .put("visitedAt", visitedAt)

    companion object {
        fun fromJson(obj: JSONObject): HistoryEntry? {
            val url = obj.optString("url")
            if (url.isBlank()) return null
            return HistoryEntry(
                id = obj.optString("id").ifBlank { UUID.randomUUID().toString() },
                title = obj.optString("title", url),
                url = url,
                visitedAt = obj.optLong("visitedAt", System.currentTimeMillis()),
            )
        }
    }
}

data class TabLoadError(
    val tabId: String,
    val url: String,
    val description: String,
)

data class PinnedItem(
    val id: String = UUID.randomUUID().toString(),
    val type: String = "tab",
    val title: String,
    val url: String? = null,
    val updatedAt: Long = System.currentTimeMillis(),
) {
    val displayHost: String
        get() = url?.let {
            runCatching { URI(it).host.orEmpty().removePrefix("www.") }.getOrDefault("")
        }.orEmpty()

    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("type", type)
        .put("title", title)
        .apply { if (url != null) put("url", url) }
        .put("updatedAt", updatedAt)

    companion object {
        fun fromJson(obj: JSONObject): PinnedItem = PinnedItem(
            id = obj.optString("id").ifBlank { UUID.randomUUID().toString() },
            type = obj.optString("type", "tab"),
            title = obj.optString("title", ""),
            url = if (obj.has("url") && !obj.isNull("url")) obj.optString("url") else null,
            updatedAt = optTimestamp(obj),
        )
    }
}

data class BookmarkFolder(
    val id: String = UUID.randomUUID().toString(),
    val name: String,
    val items: List<PinnedItem> = emptyList(),
    val expanded: Boolean = true,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("name", name)
        .put("items", JSONArray(items.map { it.toJson() }))
        .put("expanded", expanded)

    companion object {
        fun fromJson(obj: JSONObject): BookmarkFolder? {
            val name = obj.optString("name")
            if (name.isBlank()) return null
            val arr = obj.optJSONArray("items") ?: JSONArray()
            val list = buildList {
                for (i in 0 until arr.length()) {
                    arr.optJSONObject(i)?.let { add(PinnedItem.fromJson(it)) }
                }
            }
            return BookmarkFolder(
                id = obj.optString("id").ifBlank { UUID.randomUUID().toString() },
                name = name,
                items = list,
                expanded = obj.optBoolean("expanded", true),
            )
        }
    }
}

data class FavoriteItem(
    val id: String = UUID.randomUUID().toString(),
    val title: String,
    val url: String,
    val updatedAt: Long = System.currentTimeMillis(),
) {
    val displayHost: String
        get() = runCatching {
            URI(url).host.orEmpty().removePrefix("www.").ifBlank { url }
        }.getOrDefault(url)

    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("title", title)
        .put("url", url)
        .put("updatedAt", updatedAt)

    companion object {
        fun fromJson(obj: JSONObject): FavoriteItem = FavoriteItem(
            id = obj.optString("id").ifBlank { UUID.randomUUID().toString() },
            title = obj.optString("title", ""),
            url = obj.optString("url", ""),
            updatedAt = optTimestamp(obj),
        )
    }
}

data class MobileTab(
    val id: String = UUID.randomUUID().toString(),
    val title: String = "Start",
    val url: String = "",
    val mode: TabMode = TabMode.NORMAL,
    val spaceId: String = "personal",
    val updatedAt: Long = System.currentTimeMillis(),
) {
    val isStartPage: Boolean get() = url.trim().isEmpty()

    val displayHost: String
        get() = runCatching {
            val h = URI(url).host.orEmpty()
            if (h.isBlank()) if (mode == TabMode.PRIVATE) "Private Tab" else "Omni Start"
            else h.removePrefix("www.")
        }.getOrElse { if (mode == TabMode.PRIVATE) "Private Tab" else "Omni Start" }

    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("title", title)
        .put("url", url)
        .put("mode", mode.wire)
        .put("spaceId", spaceId)
        .put("updatedAt", updatedAt)

    companion object {
        fun fromJson(obj: JSONObject, fallbackSpaceId: String = "personal"): MobileTab {
            val spId = obj.optString("spaceId").ifBlank { fallbackSpaceId }
            return MobileTab(
                id = obj.optString("id").ifBlank { UUID.randomUUID().toString() },
                title = obj.optString("title", "Start"),
                url = obj.optString("url", ""),
                mode = TabMode.fromWire(obj.optString("mode", "normal")),
                spaceId = spId,
                updatedAt = optTimestamp(obj),
            )
        }
    }
}

data class MobileSpace(
    val id: String = UUID.randomUUID().toString(),
    val name: String,
    val profileId: String = "default",
    val pinned: List<PinnedItem> = emptyList(),
    val folders: List<BookmarkFolder> = emptyList(),
    val today: List<MobileTab> = emptyList(),
    val updatedAt: Long = System.currentTimeMillis(),
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("name", name)
        .put("profileId", profileId)
        .put("pinned", JSONArray(pinned.map { it.toJson() }))
        .put("folders", JSONArray(folders.map { it.toJson() }))
        .put("today", JSONArray(today.map { it.toJson() }))
        .put("updatedAt", updatedAt)

    companion object {
        fun fromJson(obj: JSONObject): MobileSpace {
            val spaceId = obj.optString("id").ifBlank { UUID.randomUUID().toString() }
            val pinnedArr = obj.optJSONArray("pinned") ?: JSONArray()
            val foldersArr = obj.optJSONArray("folders") ?: JSONArray()
            val todayArr = obj.optJSONArray("today") ?: JSONArray()
            val pinnedList = buildList {
                for (i in 0 until pinnedArr.length()) {
                    pinnedArr.optJSONObject(i)?.let { add(PinnedItem.fromJson(it)) }
                }
            }
            val folderList = buildList {
                for (i in 0 until foldersArr.length()) {
                    foldersArr.optJSONObject(i)?.let { BookmarkFolder.fromJson(it)?.let(::add) }
                }
            }
            val todayList = buildList {
                for (i in 0 until todayArr.length()) {
                    todayArr.optJSONObject(i)?.let { add(MobileTab.fromJson(it, spaceId)) }
                }
            }
            return MobileSpace(
                id = spaceId,
                name = obj.optString("name", "Space"),
                profileId = obj.optString("profileId", "default"),
                pinned = pinnedList,
                folders = folderList,
                today = todayList,
                updatedAt = optTimestamp(obj),
            )
        }
    }
}

data class VaultCredential(
    val id: String = UUID.randomUUID().toString(),
    val origin: String,
    val host: String = "",
    val username: String,
    val password: String,
    val notes: String = "",
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("origin", origin)
        .put("host", host)
        .put("username", username)
        .put("password", password)
        .put("notes", notes)

    companion object {
        fun fromJson(obj: JSONObject): VaultCredential? {
            val origin = obj.optString("origin")
            val password = obj.optString("password")
            if (origin.isBlank() || password.isBlank()) return null
            return VaultCredential(
                id = obj.optString("id").ifBlank { UUID.randomUUID().toString() },
                origin = origin,
                host = obj.optString("host", ""),
                username = obj.optString("username", ""),
                password = password,
                notes = obj.optString("notes", ""),
            )
        }
    }
}

data class SyncConfig(
    val repoSlug: String = "",
    val branch: String = "omni-sync-v1",
    val syncWorkspace: Boolean = true,
    val syncVault: Boolean = false,
    val lastSyncAt: Long = 0L,
    val lastSyncStatus: String = "Not synced yet",
) {
    fun toJson(): JSONObject = JSONObject()
        .put("repoSlug", repoSlug)
        .put("branch", branch)
        .put("syncWorkspace", syncWorkspace)
        .put("syncVault", syncVault)
        .put("lastSyncAt", lastSyncAt)
        .put("lastSyncStatus", lastSyncStatus)

    companion object {
        fun fromJson(obj: JSONObject?): SyncConfig = if (obj == null) SyncConfig() else SyncConfig(
            repoSlug = obj.optString("repoSlug", ""),
            branch = obj.optString("branch", "omni-sync-v1"),
            syncWorkspace = obj.optBoolean("syncWorkspace", true),
            syncVault = obj.optBoolean("syncVault", false),
            lastSyncAt = obj.optLong("lastSyncAt", 0L),
            lastSyncStatus = obj.optString("lastSyncStatus", "Not synced yet"),
        )
    }
}

data class MobileAIConfig(
    val provider: MobileAIProvider = MobileAIProvider.LAN_DESKTOP,
    val endpoint: String = "http://192.168.1.10:11434",
    val model: String = "gemma3:4b",
    val pairedPeerId: String = "",
) {
    fun toJson(): JSONObject = JSONObject()
        .put("provider", provider.wire)
        .put("endpoint", endpoint)
        .put("model", model)
        .put("pairedPeerId", pairedPeerId)

    companion object {
        fun fromJson(obj: JSONObject?): MobileAIConfig = if (obj == null) MobileAIConfig() else MobileAIConfig(
            provider = MobileAIProvider.fromWire(obj.optString("provider")),
            endpoint = obj.optString("endpoint", "http://192.168.1.10:11434"),
            model = obj.optString("model", "gemma3:4b"),
            pairedPeerId = obj.optString("pairedPeerId", ""),
        )
    }
}

data class GapIdentity(
    val ok: Boolean,
    val gapVersion: String = "2.2.0",
    val keyAlgorithm: String = "ML-DSA-65+Ed25519",
    val fingerprint: String = "",
    val error: String = "",
) {
    companion object {
        fun fromJson(obj: JSONObject): GapIdentity = GapIdentity(
            ok = obj.optBoolean("ok", false),
            gapVersion = obj.optString("gapVersion", "2.2.0"),
            keyAlgorithm = obj.optString("keyAlgorithm", "ML-DSA-65+Ed25519"),
            fingerprint = obj.optString("fingerprint", ""),
            error = obj.optString("error", ""),
        )
    }
}

data class GapPeer(
    val peerId: String,
    val endpoint: String,
    val fingerprint: String,
    val trustTier: String,
    val status: String,
) {
    companion object {
        fun fromJson(obj: JSONObject): GapPeer = GapPeer(
            peerId = obj.optString("peerId", ""),
            endpoint = obj.optString("endpoint", ""),
            fingerprint = obj.optString("fingerprint", ""),
            trustTier = obj.optString("trustTier", "T2"),
            status = obj.optString("status", "Paired"),
        )
    }
}

data class PersistedMobileState(
    val version: Int = 10,
    val activeSpaceId: String = "personal",
    val activeTabId: String? = "tab-home",
    val spaces: List<MobileSpace>,
    val favoritesByProfile: Map<String, List<FavoriteItem>>,
    val adblockEnabled: Boolean = true,
    val stripTrackingEnabled: Boolean = true,
    val blockAnnoyances: Boolean = true,
    val adguardUserRules: String = "",
    val shieldDisabledHosts: Set<String> = emptySet(),
    val searchEngine: SearchEngine = SearchEngine.DUCKDUCKGO,
    val themePreference: ThemePreference = ThemePreference.DARK,
    val appLanguage: AppLanguage = AppLanguage.AUTO,
    val toolbarStyle: ToolbarStyle = ToolbarStyle.COMPACT_PILL,
    val forceDarkWeb: Boolean = false,
    val pageTextZoom: Int = 100,
    val history: List<HistoryEntry> = emptyList(),
    val downloads: List<DownloadRecord> = emptyList(),
    val syncConfig: SyncConfig = SyncConfig(),
    val aiConfig: MobileAIConfig = MobileAIConfig(),
    val tombstones: Map<String, Long> = emptyMap(),
) {
    fun toJson(): JSONObject {
        val favsObj = JSONObject()
        favoritesByProfile.forEach { (k, list) ->
            favsObj.put(k, JSONArray(list.map { it.toJson() }))
        }
        val tombsObj = JSONObject()
        tombstones.forEach { (id, ts) ->
            tombsObj.put(id, JSONObject().put("deletedAt", ts))
        }
        return JSONObject()
            .put("version", version)
            .put("activeSpaceId", activeSpaceId)
            .put("activeTabId", activeTabId ?: "")
            .put("spaces", JSONArray(spaces.map { it.toJson() }))
            .put("favoritesByProfile", favsObj)
            .put("adblockEnabled", adblockEnabled)
            .put("stripTrackingEnabled", stripTrackingEnabled)
            .put("blockAnnoyances", blockAnnoyances)
            .put("adguardUserRules", adguardUserRules)
            .put("shieldDisabledHosts", JSONArray(shieldDisabledHosts.toList()))
            .put("searchEngine", searchEngine.wire)
            .put("themePreference", themePreference.wire)
            .put("appLanguage", appLanguage.wire)
            .put("toolbarStyle", toolbarStyle.wire)
            .put("forceDarkWeb", forceDarkWeb)
            .put("pageTextZoom", pageTextZoom)
            .put("history", JSONArray(history.take(300).map { it.toJson() }))
            .put("downloads", JSONArray(downloads.take(100).map { it.toJson() }))
            .put("syncConfig", syncConfig.toJson())
            .put("aiConfig", aiConfig.toJson())
            .put("tombstones", tombsObj)
    }

    companion object {
        fun defaultState(): PersistedMobileState {
            val personal = MobileSpace(
                id = "personal",
                name = "Personal",
                profileId = "default",
                pinned = listOf(
                    PinnedItem(id = "pin-github", title = "GitHub", url = "https://github.com"),
                    PinnedItem(id = "pin-hn", title = "Hacker News", url = "https://news.ycombinator.com"),
                ),
                folders = listOf(
                    BookmarkFolder(
                        id = "fld-reading",
                        name = "Reading",
                        items = listOf(
                            PinnedItem(id = "pin-wiki", title = "Wikipedia", url = "https://en.wikipedia.org"),
                        ),
                        expanded = false,
                    ),
                ),
                today = listOf(MobileTab(id = "tab-home", title = "Start", url = "", spaceId = "personal")),
            )
            val work = MobileSpace(
                id = "work",
                name = "Work",
                profileId = "default",
                pinned = listOf(PinnedItem(id = "pin-docs", title = "Rust Docs", url = "https://docs.rs")),
                today = emptyList(),
            )
            return PersistedMobileState(
                activeSpaceId = personal.id,
                activeTabId = personal.today.first().id,
                spaces = listOf(personal, work),
                favoritesByProfile = mapOf(
                    "default" to listOf(
                        FavoriteItem(id = "fav-omni", title = "Omni", url = "https://vnknowledge2014.github.io/omni-browser/"),
                        FavoriteItem(id = "fav-wiki", title = "Wikipedia", url = "https://wikipedia.org"),
                        FavoriteItem(id = "fav-gh", title = "GitHub", url = "https://github.com"),
                        FavoriteItem(id = "fav-ddg", title = "DuckDuckGo", url = "https://duckduckgo.com"),
                    ),
                ),
            )
        }

        fun fromJson(obj: JSONObject): PersistedMobileState {
            val spArr = obj.optJSONArray("spaces") ?: JSONArray()
            val spaces = buildList {
                for (i in 0 until spArr.length()) {
                    spArr.optJSONObject(i)?.let { add(MobileSpace.fromJson(it)) }
                }
            }.ifEmpty { defaultState().spaces }

            val favsObj = obj.optJSONObject("favoritesByProfile") ?: JSONObject()
            val favs = buildMap<String, List<FavoriteItem>> {
                favsObj.keys().forEach { key ->
                    val arr = favsObj.optJSONArray(key) ?: JSONArray()
                    val list = buildList {
                        for (i in 0 until arr.length()) {
                            arr.optJSONObject(i)?.let { add(FavoriteItem.fromJson(it)) }
                        }
                    }
                    put(key, list)
                }
            }.ifEmpty { defaultState().favoritesByProfile }

            val disabledArr = obj.optJSONArray("shieldDisabledHosts") ?: JSONArray()
            val disabledHosts = buildSet {
                for (i in 0 until disabledArr.length()) {
                    val h = disabledArr.optString(i).trim().lowercase()
                    if (h.isNotEmpty()) add(h)
                }
            }

            val histArr = obj.optJSONArray("history") ?: JSONArray()
            val history = buildList {
                for (i in 0 until histArr.length()) {
                    histArr.optJSONObject(i)?.let { HistoryEntry.fromJson(it)?.let(::add) }
                }
            }

            val dlArr = obj.optJSONArray("downloads") ?: JSONArray()
            val downloads = buildList {
                for (i in 0 until dlArr.length()) {
                    dlArr.optJSONObject(i)?.let { DownloadRecord.fromJson(it)?.let(::add) }
                }
            }

            val tombObj = obj.optJSONObject("tombstones") ?: JSONObject()
            val tombs = buildMap<String, Long> {
                tombObj.keys().forEach { k ->
                    val entry = tombObj.opt(k)
                    val ts = when (entry) {
                        is JSONObject -> entry.optLong("deletedAt", 0L)
                        is Number -> entry.toLong()
                        else -> 0L
                    }
                    if (ts > 0L) put(k, ts)
                }
            }

            return PersistedMobileState(
                version = obj.optInt("version", 10),
                activeSpaceId = obj.optString("activeSpaceId", spaces.first().id),
                activeTabId = obj.optString("activeTabId").ifBlank { null },
                spaces = spaces,
                favoritesByProfile = favs,
                adblockEnabled = obj.optBoolean("adblockEnabled", true),
                stripTrackingEnabled = obj.optBoolean("stripTrackingEnabled", true),
                blockAnnoyances = obj.optBoolean("blockAnnoyances", true),
                adguardUserRules = obj.optString("adguardUserRules", ""),
                shieldDisabledHosts = disabledHosts,
                searchEngine = SearchEngine.fromWire(obj.optString("searchEngine", "")),
                themePreference = ThemePreference.fromWire(obj.optString("themePreference", "")),
                appLanguage = AppLanguage.fromWire(obj.optString("appLanguage", "")),
                toolbarStyle = ToolbarStyle.fromWire(obj.optString("toolbarStyle", "")),
                forceDarkWeb = obj.optBoolean("forceDarkWeb", false),
                pageTextZoom = obj.optInt("pageTextZoom", 100).coerceIn(75, 160),
                history = history,
                downloads = downloads,
                syncConfig = SyncConfig.fromJson(obj.optJSONObject("syncConfig")),
                aiConfig = MobileAIConfig.fromJson(obj.optJSONObject("aiConfig")),
                tombstones = tombs,
            )
        }
    }
}

private fun optTimestamp(obj: JSONObject): Long {
    val v = obj.opt("updatedAt")
    return when (v) {
        is Number -> v.toLong()
        else -> System.currentTimeMillis()
    }
}
