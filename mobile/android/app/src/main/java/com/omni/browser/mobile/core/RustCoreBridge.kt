package com.omni.browser.mobile.core

import org.json.JSONArray
import org.json.JSONObject
import java.io.File

object RustCoreBridge {
    private var loaded = false
    private var gapHandle: Long = 0L
    private val gapLock = Any()

    init {
        try {
            System.loadLibrary("omni_mobile_core")
            loaded = true
        } catch (_: UnsatisfiedLinkError) {
            loaded = false
        }
    }

    val isAvailable: Boolean get() = loaded

    @JvmStatic private external fun nativeVersion(): String
    @JvmStatic private external fun nativeE2eeEncryptShard(reqJson: String): String
    @JvmStatic private external fun nativeE2eeDecryptShard(reqJson: String): String
    @JvmStatic private external fun nativeE2eeSignManifest(reqJson: String): String
    @JvmStatic private external fun nativeE2eeVerifyManifest(reqJson: String): String
    @JvmStatic private external fun nativeE2eeMergeWorkspace(reqJson: String): String
    @JvmStatic private external fun nativeAdblockShouldBlock(reqJson: String): String
    @JvmStatic private external fun nativeAdblockCosmeticCss(reqJson: String): String
    @JvmStatic private external fun nativeStripTracking(rawUrl: String): String
    @JvmStatic private external fun nativeAiBuildPrompt(reqJson: String): String
    @JvmStatic private external fun nativeGapCreate(stateDir: String): Long
    @JvmStatic private external fun nativeGapDestroy(handle: Long)
    @JvmStatic private external fun nativeGapIdentity(handle: Long): String
    @JvmStatic private external fun nativeGapListPeers(handle: Long): String
    @JvmStatic private external fun nativeGapAcceptQr(handle: Long, reqJson: String): String
    @JvmStatic private external fun nativeGapRevokePeer(handle: Long, peerId: String): String
    @JvmStatic private external fun nativeGapLanQuery(handle: Long, reqJson: String): String

    val coreVersion: String
        get() = if (loaded) runCatching { nativeVersion() }.getOrDefault("unavailable") else "unavailable"

    private fun parseJson(raw: String): JSONObject =
        runCatching { JSONObject(raw) }.getOrElse { JSONObject().put("ok", false).put("error", "JSON decode failed") }

    fun encryptShard(
        payload: Any,
        passphrase: String,
        repoId: String,
        shard: String,
        saltBase64: String? = null,
        comp: String = "gzip",
    ): JSONObject {
        if (!loaded) return JSONObject().put("ok", false).put("error", "Rust core unavailable")
        val req = JSONObject()
            .put("payload", payload)
            .put("passphrase", passphrase)
            .put("repoId", repoId)
            .put("shard", shard)
            .put("comp", comp)
        if (!saltBase64.isNullOrBlank()) req.put("saltBase64", saltBase64)
        return parseJson(nativeE2eeEncryptShard(req.toString()))
    }

    fun decryptShard(
        envelope: JSONObject,
        passphrase: String,
        expectedRepoId: String,
        expectedShard: String,
    ): JSONObject {
        if (!loaded) return JSONObject().put("ok", false).put("error", "Rust core unavailable")
        val req = JSONObject()
            .put("envelope", envelope)
            .put("passphrase", passphrase)
            .put("expectedRepoId", expectedRepoId)
            .put("expectedShard", expectedShard)
        return parseJson(nativeE2eeDecryptShard(req.toString()))
    }

    fun signManifest(manifestBodyJson: String, passphrase: String, saltBase64: String): JSONObject {
        if (!loaded) return JSONObject().put("ok", false).put("error", "Rust core unavailable")
        val req = JSONObject()
            .put("manifestBodyJson", manifestBodyJson)
            .put("passphrase", passphrase)
            .put("saltBase64", saltBase64)
        return parseJson(nativeE2eeSignManifest(req.toString()))
    }

    fun verifyManifest(manifestBodyJson: String, hmac: String, passphrase: String, saltBase64: String): JSONObject {
        if (!loaded) return JSONObject().put("ok", false).put("valid", false)
        val req = JSONObject()
            .put("manifestBodyJson", manifestBodyJson)
            .put("hmac", hmac)
            .put("passphrase", passphrase)
            .put("saltBase64", saltBase64)
        return parseJson(nativeE2eeVerifyManifest(req.toString()))
    }

    fun mergeWorkspace(local: JSONObject, remote: JSONObject): JSONObject {
        if (!loaded) return JSONObject().put("ok", false).put("merged", local)
        val req = JSONObject()
            .put("local", local)
            .put("remote", remote)
            .put("nowMs", System.currentTimeMillis())
        return parseJson(nativeE2eeMergeWorkspace(req.toString()))
    }

    fun shouldBlockRequest(url: String, pageHost: String, userRules: String, enabledBuiltin: Boolean): Boolean {
        if (!loaded) return false
        val req = JSONObject()
            .put("url", url)
            .put("pageHost", pageHost)
            .put("userRules", userRules)
            .put("enabledBuiltin", enabledBuiltin)
        return parseJson(nativeAdblockShouldBlock(req.toString())).optBoolean("blocked", false)
    }

    fun cosmeticCss(userRules: String, host: String): String {
        if (!loaded) return ""
        val req = JSONObject()
            .put("userRules", userRules)
            .put("host", host)
        return parseJson(nativeAdblockCosmeticCss(req.toString())).optString("css", "")
    }

    fun stripTracking(url: String): Triple<String, Int, Boolean> {
        if (!loaded) return Triple(url, 0, false)
        val obj = parseJson(nativeStripTracking(url))
        return Triple(
            obj.optString("url", url),
            obj.optInt("strippedCount", 0),
            obj.optBoolean("changed", false),
        )
    }

    fun buildAiPrompt(
        mode: String,
        title: String,
        url: String,
        text: String,
        question: String = "",
    ): Pair<String, String> {
        if (!loaded) {
            return Pair(
                "Answer concisely about the webpage.",
                "<gap:untrusted source=\"mobile-page\">${text.take(16000)}</gap:untrusted>\n$question",
            )
        }
        val req = JSONObject()
            .put("mode", mode)
            .put("title", title)
            .put("url", url)
            .put("text", text)
            .put("question", question)
        val obj = parseJson(nativeAiBuildPrompt(req.toString()))
        return Pair(obj.optString("systemPrompt", ""), obj.optString("userPrompt", ""))
    }

    private fun ensureGapHandle(filesDir: File): Long {
        if (!loaded) return 0L
        synchronized(gapLock) {
            if (gapHandle != 0L) return gapHandle
            val gapDir = File(filesDir, "omni_gap_mobile")
            gapDir.mkdirs()
            gapHandle = nativeGapCreate(gapDir.absolutePath)
            return gapHandle
        }
    }

    fun gapIdentity(filesDir: File): GapIdentity {
        val h = ensureGapHandle(filesDir)
        if (h == 0L) return GapIdentity(ok = false, error = "GAP runtime unavailable")
        return GapIdentity.fromJson(parseJson(nativeGapIdentity(h)))
    }

    fun gapListPeers(filesDir: File): List<GapPeer> {
        val h = ensureGapHandle(filesDir)
        if (h == 0L) return emptyList()
        val obj = parseJson(nativeGapListPeers(h))
        val arr = obj.optJSONArray("peers") ?: JSONArray()
        return buildList {
            for (i in 0 until arr.length()) {
                arr.optJSONObject(i)?.let { add(GapPeer.fromJson(it)) }
            }
        }
    }

    fun gapAcceptQr(filesDir: File, qrUri: String, pinnedIp: String = ""): JSONObject {
        val h = ensureGapHandle(filesDir)
        if (h == 0L) return JSONObject().put("ok", false).put("error", "GAP runtime unavailable")
        val req = JSONObject().put("qrUri", qrUri)
        if (pinnedIp.isNotBlank()) req.put("pinnedIp", pinnedIp)
        return parseJson(nativeGapAcceptQr(h, req.toString()))
    }

    fun gapRevokePeer(filesDir: File, peerId: String): JSONObject {
        val h = ensureGapHandle(filesDir)
        if (h == 0L) return JSONObject().put("ok", false).put("error", "GAP runtime unavailable")
        return parseJson(nativeGapRevokePeer(h, peerId))
    }

    fun gapLanQuery(filesDir: File, peerId: String, query: String, variables: JSONObject = JSONObject()): JSONObject {
        val h = ensureGapHandle(filesDir)
        if (h == 0L) return JSONObject().put("ok", false).put("error", "GAP runtime unavailable")
        val req = JSONObject()
            .put("peerId", peerId)
            .put("query", query)
            .put("path", "/graphql")
            .put("variables", variables)
        return parseJson(nativeGapLanQuery(h, req.toString()))
    }
}
