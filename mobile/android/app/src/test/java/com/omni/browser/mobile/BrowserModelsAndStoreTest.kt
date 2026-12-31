package com.omni.browser.mobile

import com.omni.browser.mobile.core.AppLanguage
import com.omni.browser.mobile.core.BookmarkFolder
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.DownloadRecord
import com.omni.browser.mobile.core.FavoriteItem
import com.omni.browser.mobile.core.HistoryEntry
import com.omni.browser.mobile.core.MobileSpace
import com.omni.browser.mobile.core.MobileTab
import com.omni.browser.mobile.core.PersistedMobileState
import com.omni.browser.mobile.core.PinnedItem
import com.omni.browser.mobile.core.SearchEngine
import com.omni.browser.mobile.core.TabMode
import com.omni.browser.mobile.core.ThemePreference
import com.omni.browser.mobile.core.ToolbarStyle
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserModelsAndStoreTest {

    @Test
    fun normalizeUrl_preservesExplicitSchemesAndBareDomains() {
        assertEquals("https://example.com/a", BrowserStore.normalizeUrl("https://example.com/a"))
        assertEquals("http://localhost:8080", BrowserStore.normalizeUrl("http://localhost:8080"))
        assertEquals("https://github.com", BrowserStore.normalizeUrl("github.com"))
        assertEquals("", BrowserStore.normalizeUrl("   "))
    }

    @Test
    fun normalizeUrl_routesQueriesThroughSelectedSearchEngine() {
        assertEquals(
            "https://duckduckgo.com/?q=omni+browser",
            BrowserStore.normalizeUrl("omni browser", SearchEngine.DUCKDUCKGO),
        )
        assertEquals(
            "https://www.google.com/search?q=omni+browser",
            BrowserStore.normalizeUrl("omni browser", SearchEngine.GOOGLE),
        )
        assertEquals(
            "https://search.brave.com/search?q=omni+browser",
            BrowserStore.normalizeUrl("omni browser", SearchEngine.BRAVE),
        )
        assertEquals(
            "https://kagi.com/search?q=omni+browser",
            BrowserStore.normalizeUrl("omni browser", SearchEngine.KAGI),
        )
        assertEquals(
            "https://www.perplexity.ai/search?q=omni+browser",
            BrowserStore.normalizeUrl("omni browser", SearchEngine.PERPLEXITY),
        )
    }

    @Test
    fun persistedState_roundTripsV2FieldsFoldersAndDownloads() {
        val original = PersistedMobileState(
            activeSpaceId = "sp1",
            activeTabId = "t1",
            spaces = listOf(
                MobileSpace(
                    id = "sp1",
                    name = "Research",
                    folders = listOf(
                        BookmarkFolder(
                            id = "f-dev",
                            name = "Dev",
                            items = listOf(PinnedItem(id = "p1", title = "Rust", url = "https://www.rust-lang.org")),
                            expanded = false,
                        ),
                    ),
                    today = listOf(MobileTab(id = "t1", title = "Docs", url = "https://docs.rs", spaceId = "sp1")),
                ),
            ),
            favoritesByProfile = mapOf(
                "default" to listOf(FavoriteItem(id = "f1", title = "Rust", url = "https://rust-lang.org")),
            ),
            blockAnnoyances = false,
            shieldDisabledHosts = setOf("example.com", "intranet.local"),
            searchEngine = SearchEngine.BRAVE,
            themePreference = ThemePreference.LIGHT,
            appLanguage = AppLanguage.VI,
            toolbarStyle = ToolbarStyle.CLASSIC_NAV,
            forceDarkWeb = true,
            pageTextZoom = 120,
            history = listOf(
                HistoryEntry(id = "h1", title = "Rust", url = "https://www.rust-lang.org/learn", visitedAt = 1700000000000L),
            ),
            downloads = listOf(
                DownloadRecord(id = "d1", fileName = "guide.pdf", url = "https://www.example.com/guide.pdf", mimeType = "application/pdf", downloadId = 7L),
            ),
        )

        val restored = PersistedMobileState.fromJson(original.toJson())
        assertEquals(SearchEngine.BRAVE, restored.searchEngine)
        assertEquals(ThemePreference.LIGHT, restored.themePreference)
        assertEquals(AppLanguage.VI, restored.appLanguage)
        assertEquals(ToolbarStyle.CLASSIC_NAV, restored.toolbarStyle)
        assertTrue(restored.forceDarkWeb)
        assertEquals(120, restored.pageTextZoom)
        assertFalse(restored.blockAnnoyances)
        assertEquals(setOf("example.com", "intranet.local"), restored.shieldDisabledHosts)
        assertEquals(1, restored.spaces.first().folders.size)
        assertEquals("Dev", restored.spaces.first().folders.first().name)
        assertFalse(restored.spaces.first().folders.first().expanded)
        assertEquals(1, restored.history.size)
        assertEquals("rust-lang.org", restored.history.first().displayHost)
        assertEquals(1, restored.downloads.size)
        assertEquals("example.com", restored.downloads.first().displayHost)
    }

    @Test
    fun persistedState_loadsLegacyV10JsonWithSafeDefaults() {
        val legacyJson = JSONObject()
            .put("version", 10)
            .put("activeSpaceId", "personal")
            .put("activeTabId", "tab-1")
            .put(
                "spaces",
                JSONArray().put(
                    JSONObject()
                        .put("id", "personal")
                        .put("name", "Personal")
                        .put("pinned", JSONArray())
                        .put("today", JSONArray()),
                ),
            )
            .put("favoritesByProfile", JSONObject())

        val restored = PersistedMobileState.fromJson(legacyJson)
        assertEquals(SearchEngine.DUCKDUCKGO, restored.searchEngine)
        assertEquals(ThemePreference.DARK, restored.themePreference)
        assertEquals(AppLanguage.AUTO, restored.appLanguage)
        assertEquals(ToolbarStyle.COMPACT_PILL, restored.toolbarStyle)
        assertTrue(restored.blockAnnoyances)
        assertFalse(restored.forceDarkWeb)
        assertEquals(100, restored.pageTextZoom)
        assertTrue(restored.shieldDisabledHosts.isEmpty())
        assertTrue(restored.spaces.first().folders.isEmpty())
        assertTrue(restored.history.isEmpty())
        assertTrue(restored.downloads.isEmpty())
    }

    @Test
    fun mobileTab_displayHostStripsWwwAndHandlesEmptyStartPages() {
        val normalStart = MobileTab(title = "Start", url = "", mode = TabMode.NORMAL)
        val privateStart = MobileTab(title = "Start", url = "", mode = TabMode.PRIVATE)
        val webTab = MobileTab(title = "GitHub", url = "https://www.github.com/vnknowledge2014/omni-browser")

        assertEquals("Omni Start", normalStart.displayHost)
        assertEquals("Private Tab", privateStart.displayHost)
        assertEquals("github.com", webTab.displayHost)
    }
}
