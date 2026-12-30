package com.omni.browser.mobile

import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.FavoriteItem
import com.omni.browser.mobile.core.HistoryEntry
import com.omni.browser.mobile.core.MobileSpace
import com.omni.browser.mobile.core.MobileTab
import com.omni.browser.mobile.core.PersistedMobileState
import com.omni.browser.mobile.core.SearchEngine
import com.omni.browser.mobile.core.TabMode
import com.omni.browser.mobile.core.ThemePreference
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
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
    fun persistedState_roundTripsNewFieldsAndHistory() {
        val original = PersistedMobileState(
            activeSpaceId = "sp1",
            activeTabId = "t1",
            spaces = listOf(
                MobileSpace(
                    id = "sp1",
                    name = "Research",
                    today = listOf(MobileTab(id = "t1", title = "Docs", url = "https://docs.rs", spaceId = "sp1")),
                ),
            ),
            favoritesByProfile = mapOf(
                "default" to listOf(FavoriteItem(id = "f1", title = "Rust", url = "https://rust-lang.org")),
            ),
            searchEngine = SearchEngine.BRAVE,
            themePreference = ThemePreference.LIGHT,
            history = listOf(
                HistoryEntry(id = "h1", title = "Rust", url = "https://www.rust-lang.org/learn", visitedAt = 1700000000000L),
            ),
        )

        val restored = PersistedMobileState.fromJson(original.toJson())
        assertEquals(SearchEngine.BRAVE, restored.searchEngine)
        assertEquals(ThemePreference.LIGHT, restored.themePreference)
        assertEquals(1, restored.history.size)
        assertEquals("rust-lang.org", restored.history.first().displayHost)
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
        assertTrue(restored.history.isEmpty())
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
