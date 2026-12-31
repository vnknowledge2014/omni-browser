package com.omni.browser.mobile

import com.omni.browser.mobile.core.BuiltInShields
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BuiltInShieldsTest {

    @Test
    fun shouldBlockRequest_blocksKnownTrackersAndRespectsFirstParty() {
        assertTrue(
            BuiltInShields.shouldBlockRequest(
                url = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js",
                pageHost = "example.com",
                userRules = "",
                enabledBuiltin = true,
            ),
        )
        assertTrue(
            BuiltInShields.shouldBlockRequest(
                url = "https://cdn.taboola.com/libtrc/example/loader.js",
                pageHost = "news.example.com",
                userRules = "",
                enabledBuiltin = true,
            ),
        )
        // First-party request should NOT be blocked by built-in list
        assertFalse(
            BuiltInShields.shouldBlockRequest(
                url = "https://analytics.example.com/script.js",
                pageHost = "example.com",
                userRules = "",
                enabledBuiltin = true,
            ),
        )
    }

    @Test
    fun shouldBlockRequest_honorsUserBlockAndAllowlistRules() {
        val rules = """
            ! comment
            ||custom-ads.example.net^
            @@||analytics.google.com^
        """.trimIndent()

        assertTrue(
            BuiltInShields.shouldBlockRequest(
                url = "https://sub.custom-ads.example.net/banner.js",
                pageHost = "wikipedia.org",
                userRules = rules,
                enabledBuiltin = false,
            ),
        )
        assertFalse(
            BuiltInShields.shouldBlockRequest(
                url = "https://analytics.google.com/g/collect",
                pageHost = "wikipedia.org",
                userRules = rules,
                enabledBuiltin = true,
            ),
        )
    }

    @Test
    fun stripTracking_removesUtmAndClickIdsAndPreservesRealParamsAndHash() {
        val (cleaned, count, changed) = BuiltInShields.stripTracking(
            "https://example.com/article?id=42&utm_source=twitter&fbclid=abc123&ref_src=tw#section-2",
        )
        assertTrue(changed)
        assertEquals(3, count)
        assertEquals("https://example.com/article?id=42#section-2", cleaned)

        val (unchangedUrl, zero, didChange) = BuiltInShields.stripTracking("https://example.com/search?q=rust")
        assertFalse(didChange)
        assertEquals(0, zero)
        assertEquals("https://example.com/search?q=rust", unchangedUrl)
    }

    @Test
    fun cosmeticCss_includesWikipediaBannersAndHonorsExceptions() {
        val css = BuiltInShields.cosmeticCss(
            userRules = """
                en.wikipedia.org##.custom-nag
                en.wikipedia.org#@##siteNotice
            """.trimIndent(),
            host = "en.wikipedia.org",
            blockAnnoyances = true,
        )
        assertTrue(css.contains(".frb-nag"))
        assertTrue(css.contains(".custom-nag"))
        assertFalse(css.contains("#siteNotice"))
        assertTrue(css.contains("display: none !important"))
    }
}
