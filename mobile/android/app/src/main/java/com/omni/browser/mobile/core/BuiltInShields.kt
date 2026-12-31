package com.omni.browser.mobile.core

import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder

/**
 * Pure-Kotlin AdBlock, tracking-parameter stripper, and cosmetic annoyance filter.
 * Ensures Omni Shields actually block ads, trackers, cookie banners, and app-install nags
 * on EVERY APK build (including debug/sideloaded builds without bundled Rust JNI .so),
 * and composes seamlessly with RustCoreBridge when native omni_mobile_core is loaded.
 */
object BuiltInShields {
    private val TRACKER_DOMAINS: Set<String> = hashSetOf(
        "doubleclick.net",
        "stats.g.doubleclick.net",
        "googlesyndication.com",
        "pagead2.googlesyndication.com",
        "googleadservices.com",
        "googletagmanager.com",
        "google-analytics.com",
        "ssl.google-analytics.com",
        "analytics.google.com",
        "adservice.google.com",
        "fundingchoicesmessages.google.com",
        "imasdk.googleapis.com",
        "connect.facebook.net",
        "pixel.facebook.com",
        "an.facebook.com",
        "graph.facebook.com",
        "ads-twitter.com",
        "ads-api.twitter.com",
        "analytics.twitter.com",
        "static.ads-twitter.com",
        "analytics.tiktok.com",
        "ads.tiktok.com",
        "taboola.com",
        "cdn.taboola.com",
        "trc.taboola.com",
        "outbrain.com",
        "widgets.outbrain.com",
        "criteo.com",
        "criteo.net",
        "adnxs.com",
        "ib.adnxs.com",
        "pubmatic.com",
        "rubiconproject.com",
        "scorecardresearch.com",
        "sb.scorecardresearch.com",
        "quantserve.com",
        "quantcount.com",
        "hotjar.com",
        "static.hotjar.com",
        "mixpanel.com",
        "api.mixpanel.com",
        "segment.io",
        "cdn.segment.com",
        "api.segment.io",
        "amplitude.com",
        "api2.amplitude.com",
        "amazon-adsystem.com",
        "aax.amazon-adsystem.com",
        "moatads.com",
        "z.moatads.com",
        "chartbeat.com",
        "chartbeat.net",
        "appsflyer.com",
        "adjust.com",
        "branch.io",
        "app.link",
        "mgid.com",
        "media.net",
        "openx.net",
        "casalemedia.com",
        "adsrvr.org",
        "match.adsrvr.org",
        "smartadserver.com",
        "yieldmo.com",
        "sharethrough.com",
        "teads.tv",
        "zedo.com",
        "popads.net",
        "popcash.net",
        "propellerads.com",
        "revcontent.com",
        "adroll.com",
        "bat.bing.com",
        "clarity.ms",
        "bugsnag.com",
        "sentry.io",
        "nr-data.net",
        "newrelic.com",
        "fullstory.com",
        "logrocket.io",
        "mouseflow.com",
        "luckyorange.com",
        "crazyegg.com",
        "inspectlet.com",
        "optimizely.com",
        "demdex.net",
        "omtrdc.net",
        "2o7.net",
        "bluekai.com",
        "krxd.net",
        "exelator.com",
        "lotame.com",
        "crwdcntrl.net",
        "rlcdn.com",
        "pippio.com",
        "tapad.com",
        "addthis.com",
        "sharethis.com",
        "sumo.com",
        "onesignal.com",
        "pushengage.com",
        "intercom.io",
        "adcolony.com",
        "unityads.unity3d.com",
        "vungle.com",
        "applovin.com",
        "ironsrc.com",
        "inmobi.com",
        "smaato.net",
        "mopub.com",
        "flurry.com",
        "advertising.com",
        "adtech.de",
        "turn.com",
        "bidswitch.net",
        "contextweb.com",
        "indexww.com",
        "lijit.com",
        "sovrn.com",
        "triplelift.com",
        "33across.com",
        "ezoic.net",
        "mediavine.com",
        "raptive.com",
        "adthrive.com",
        "monetizemore.com",
        "setupad.com",
        "buysellads.com",
        "carbonads.net",
        "ethicalads.io",
        "serving-sys.com",
        "flashtalking.com",
        "adform.net",
        "zemanta.com",
        "nativo.com",
        "gumgum.com",
        "kargo.com",
        "seedtag.com",
        "vdo.ai",
        "primis.tech",
        "connatix.com",
        "jwpltx.com",
        "pixel.wp.com",
        "stats.wp.com",
        "mc.yandex.ru",
        "an.yandex.ru",
        "appmetrica.yandex.ru",
    )

    private val AD_PATH_PATTERNS = listOf(
        "/pagead/",
        "/adserver/",
        "/ads/ga-audiences",
        "/adsbygoogle",
        "prebid.js",
        "/gpt/pubads_impl",
        "/bat.js",
        "/fbevents.js",
        "/gtm.js",
    )

    private val TRACKING_PARAMS: Set<String> = hashSetOf(
        "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id", "utm_name",
        "fbclid", "gclid", "gclsrc", "dclid", "msclkid", "yclid", "twclid", "ttclid",
        "mc_cid", "mc_eid", "igshid", "si", "spm", "_hsenc", "_hsmi", "mkt_tok",
        "ref_src", "ref_url", "wickedid", "oly_enc_id", "oly_anon_id", "vero_id",
        "hsctatracking", "rb_clickid", "s_kwcid", "icid", "zanpid", "epik",
    )

    private val GLOBAL_ANNOYANCE_SELECTORS = listOf(
        "#onetrust-banner-sdk",
        ".onetrust-pc-dark-filter",
        "#onetrust-consent-sdk",
        ".fc-consent-root",
        ".qc-cmp2-container",
        "#CybotCookiebotDialog",
        "#CybotCookiebotDialogBodyUnderlay",
        ".cc-window",
        ".cc-banner",
        "#cookie-banner",
        ".cookie-banner",
        "#cookie-notice",
        ".cookie-notice",
        ".cookie-consent",
        "#cookie-consent",
        ".gdpr-banner",
        ".js-consent-banner",
        "#sp_message_container_1",
        ".smartbanner",
        ".app-download-banner",
        ".adsbygoogle",
        "ins.adsbygoogle",
        "[data-ad-slot]",
        "[data-google-query-id]",
        ".taboola-widget",
        ".OUTBRAIN",
    )

    private val SITE_ANNOYANCE_SELECTORS: Map<String, List<String>> = mapOf(
        "wikipedia.org" to listOf(
            ".frb-nag",
            ".banner-container",
            "#siteNotice",
            ".centralNotice",
            ".cn-fundraising",
            ".minerva-anon-edit-warning",
            ".open-in-app-banner",
        ),
        "reddit.com" to listOf(
            "shreddit-async-loader[bundlename=\"xpromo\"]",
            ".XPromoPopup",
            ".xpromo-nsfw-blocking-container",
        ),
        "quora.com" to listOf(
            ".modal_signup_dialog",
        ),
    )

    fun extractHost(rawUrl: String): String = runCatching {
        URI(rawUrl).host.orEmpty().lowercase().removePrefix("www.")
    }.getOrDefault("")

    fun shouldBlockRequest(
        url: String,
        pageHost: String,
        userRules: String,
        enabledBuiltin: Boolean,
    ): Boolean {
        val reqLower = url.lowercase()
        val reqHost = extractHost(reqLower)
        if (reqHost.isBlank()) return false

        // 1. User rules take highest priority (@@ allowlist overrides blocklist)
        val rules = userRules.lineSequence().map { it.trim() }.filter { it.isNotEmpty() && !it.startsWith("!") }
        var userBlocked = false
        for (rule in rules) {
            if (rule.contains("##") || rule.contains("#@#")) continue
            val isAllow = rule.startsWith("@@")
            val pattern = if (isAllow) rule.removePrefix("@@") else rule
            if (matchesNetworkRule(reqLower, reqHost, pattern)) {
                if (isAllow) return false
                userBlocked = true
            }
        }
        if (userBlocked) return true
        if (!enabledBuiltin) return false

        // 2. Skip first-party root domain requests
        val normalizedPage = pageHost.lowercase().removePrefix("www.")
        if (normalizedPage.isNotBlank() && isSameOrSubdomain(reqHost, normalizedPage)) {
            return false
        }

        // 3. Built-in tracker/ad host list
        var candidate = reqHost
        while (candidate.contains('.')) {
            if (candidate in TRACKER_DOMAINS) return true
            val dot = candidate.indexOf('.')
            if (dot < 0 || dot + 1 >= candidate.length) break
            candidate = candidate.substring(dot + 1)
        }

        // 4. Common ad script URL paths
        return AD_PATH_PATTERNS.any { reqLower.contains(it) }
    }

    private fun matchesNetworkRule(urlLower: String, reqHost: String, rawRule: String): Boolean {
        val clean = rawRule.substringBefore('$').trim().lowercase()
        if (clean.isEmpty()) return false
        return if (clean.startsWith("||")) {
            val domainPart = clean.removePrefix("||").trimEnd('^', '/')
            if (domainPart.contains('/')) {
                val hostPart = domainPart.substringBefore('/')
                val pathPart = "/" + domainPart.substringAfter('/')
                isSameOrSubdomain(reqHost, hostPart) && urlLower.contains(pathPart)
            } else {
                isSameOrSubdomain(reqHost, domainPart)
            }
        } else {
            urlLower.contains(clean.trimEnd('^'))
        }
    }

    private fun isSameOrSubdomain(host: String, domain: String): Boolean {
        if (domain.isBlank()) return false
        return host == domain || host.endsWith(".$domain")
    }

    fun stripTracking(rawUrl: String): Triple<String, Int, Boolean> {
        val qIdx = rawUrl.indexOf('?')
        if (qIdx < 0) return Triple(rawUrl, 0, false)
        val hashIdx = rawUrl.indexOf('#', qIdx)
        val base = rawUrl.substring(0, qIdx)
        val query = if (hashIdx >= 0) rawUrl.substring(qIdx + 1, hashIdx) else rawUrl.substring(qIdx + 1)
        val fragment = if (hashIdx >= 0) rawUrl.substring(hashIdx) else ""
        if (query.isBlank()) return Triple(rawUrl, 0, false)

        val kept = mutableListOf<String>()
        var stripped = 0
        for (pair in query.split('&')) {
            if (pair.isEmpty()) continue
            val rawKey = pair.substringBefore('=')
            val decodedKey = runCatching { URLDecoder.decode(rawKey, "UTF-8") }.getOrDefault(rawKey).lowercase()
            if (decodedKey in TRACKING_PARAMS || decodedKey.startsWith("utm_")) {
                stripped++
            } else {
                kept.add(pair)
            }
        }
        if (stripped == 0) return Triple(rawUrl, 0, false)
        val rebuilt = if (kept.isEmpty()) {
            base + fragment
        } else {
            "$base?${kept.joinToString("&")}$fragment"
        }
        return Triple(rebuilt, stripped, true)
    }

    fun cosmeticCss(userRules: String, host: String, blockAnnoyances: Boolean = true): String {
        val cleanHost = host.lowercase().removePrefix("www.")
        val selectors = LinkedHashSet<String>()
        val exceptions = HashSet<String>()

        if (blockAnnoyances) {
            selectors.addAll(GLOBAL_ANNOYANCE_SELECTORS)
            SITE_ANNOYANCE_SELECTORS.forEach { (domain, list) ->
                if (isSameOrSubdomain(cleanHost, domain)) {
                    selectors.addAll(list)
                }
            }
        }

        for (rawLine in userRules.lineSequence()) {
            val line = rawLine.trim()
            if (line.isEmpty() || line.startsWith("!")) continue
            when {
                line.contains("#@#") -> {
                    val domains = line.substringBefore("#@#")
                    val sel = line.substringAfter("#@#").trim()
                    if (sel.isNotEmpty() && matchesCosmeticDomains(cleanHost, domains)) {
                        exceptions.add(sel)
                    }
                }
                line.contains("##") -> {
                    val domains = line.substringBefore("##")
                    val sel = line.substringAfter("##").trim()
                    if (sel.isNotEmpty() && !sel.startsWith("+js(") && matchesCosmeticDomains(cleanHost, domains)) {
                        selectors.add(sel)
                    }
                }
            }
        }

        selectors.removeAll(exceptions)
        if (selectors.isEmpty()) return ""
        return "${selectors.joinToString(", ")} { display: none !important; visibility: hidden !important; }"
    }

    private fun matchesCosmeticDomains(host: String, domainList: String): Boolean {
        if (domainList.isBlank()) return true
        val parts = domainList.split(',').map { it.trim().lowercase() }.filter { it.isNotEmpty() }
        var hasPositive = false
        var matchedPositive = false
        for (d in parts) {
            if (d.startsWith("~")) {
                if (isSameOrSubdomain(host, d.removePrefix("~"))) return false
            } else {
                hasPositive = true
                if (isSameOrSubdomain(host, d)) matchedPositive = true
            }
        }
        return if (hasPositive) matchedPositive else true
    }

    fun encodeUrlParam(text: String): String = URLEncoder.encode(text, "UTF-8")
}
