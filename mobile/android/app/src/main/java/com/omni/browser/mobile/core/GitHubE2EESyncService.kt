package com.omni.browser.mobile.core

import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

data class SyncPullResult(
    val mergedWorkspace: JSONObject,
    val vaultCredentials: List<VaultCredential>?,
    val adguardUserRules: String?,
    val seq: Int,
)

object GitHubE2EESyncService {
    private const val API_BASE = "https://api.github.com"
    private val jsonMedia = "application/json; charset=utf-8".toMediaType()
    private val http = OkHttpClient.Builder()
        .connectTimeout(25, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()

    private fun validateRepoSlug(raw: String): String {
        val clean = raw.trim()
            .replace(Regex("^https?://github\\.com/", RegexOption.IGNORE_CASE), "")
            .replace(Regex("\\.git$", RegexOption.IGNORE_CASE), "")
        require(Regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$").matches(clean)) {
            "Repository must be in owner/repo format."
        }
        return clean
    }

    private fun gh(method: String, path: String, token: String, body: Any? = null): Pair<Int, JSONObject?> {
        val reqBuilder = Request.Builder()
            .url("$API_BASE$path")
            .header("Accept", "application/vnd.github+json")
            .header("Authorization", "Bearer $token")
            .header("User-Agent", "OmniBrowserAndroid-E2EESync/1.0")
            .header("X-GitHub-Api-Version", "2022-11-28")
        val reqBody = body?.toString()?.toRequestBody(jsonMedia)
        reqBuilder.method(method, if (method == "GET") null else (reqBody ?: "".toRequestBody(jsonMedia)))
        http.newCall(reqBuilder.build()).execute().use { resp ->
            val text = resp.body?.string().orEmpty()
            val json = runCatching { JSONObject(text) }.getOrNull()
            return Pair(resp.code, json)
        }
    }

    private fun verifyPrivateRepo(fullName: String, token: String): Pair<String, String> {
        val (status, json) = gh("GET", "/repos/$fullName", token)
        if (status !in 200..299 || json == null) {
            error("Unable to inspect repo: ${json?.optString("message") ?: "HTTP $status"}")
        }
        if (!json.optBoolean("private", false)) {
            error("Rejected: GitHub repository MUST be private.")
        }
        val repoId = json.optString("id").ifBlank { fullName }
        val defaultBranch = json.optString("default_branch", "main")
        return Pair(repoId, defaultBranch)
    }

    private fun readFileJson(fullName: String, branch: String, filePath: String, token: String): JSONObject? {
        val enc = URLEncoder.encode(branch, "UTF-8")
        val (status, json) = gh("GET", "/repos/$fullName/contents/$filePath?ref=$enc", token)
        if (status !in 200..299 || json == null) return null
        val b64 = json.optString("content").replace(Regex("\\s+"), "")
        if (b64.isEmpty()) return null
        val raw = String(Base64.decode(b64, Base64.DEFAULT), Charsets.UTF_8)
        return runCatching { JSONObject(raw) }.getOrNull()
    }

    private fun canonicalManifestBody(
        v: Int,
        repoId: String,
        branch: String,
        seq: Int,
        deviceId: String,
        updatedAt: Long,
        shards: Map<String, String>,
        order: List<String>,
    ): String {
        fun esc(s: String) = JSONObject.quote(s)
        val pairs = mutableListOf<String>()
        val seen = mutableSetOf<String>()
        for (k in order) {
            shards[k]?.let {
                if (seen.add(k)) pairs.add("${esc(k)}:${esc(it)}")
            }
        }
        for (k in shards.keys.sorted()) {
            if (seen.add(k)) pairs.add("${esc(k)}:${esc(shards[k]!!)}")
        }
        return """{"v":$v,"repoId":${esc(repoId)},"branch":${esc(branch)},"seq":$seq,"deviceId":${esc(deviceId)},"updatedAt":$updatedAt,"shards":{${pairs.joinToString(",")}}}"""
    }

    private fun sha256Hex(text: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    suspend fun pull(
        config: SyncConfig,
        token: String,
        passphrase: String,
        localWorkspace: JSONObject,
    ): SyncPullResult = withContext(Dispatchers.IO) {
        val fullName = validateRepoSlug(config.repoSlug)
        require(token.isNotBlank()) { "Missing GitHub PAT." }
        require(passphrase.length >= 8) { "Passphrase must be at least 8 characters." }
        val (repoId, _) = verifyPrivateRepo(fullName, token)
        val branch = config.branch.ifBlank { "omni-sync-v1" }

        val canary = readFileJson(fullName, branch, "canary.enc", token)
            ?: error("canary.enc not found on branch $branch.")
        val saltB64 = canary.optString("salt")
        val canaryDec = RustCoreBridge.decryptShard(canary, passphrase, repoId, "__canary__")
        if (!canaryDec.optBoolean("ok", false)) {
            error("Wrong recovery passphrase or corrupted canary.")
        }

        val manifest = readFileJson(fullName, branch, "manifest.json", token)
        var seq = 0
        manifest?.optJSONObject("body")?.let { mBody ->
            val hmac = manifest.optString("hmac")
            seq = mBody.optInt("seq", 0)
            val shardsObj = mBody.optJSONObject("shards") ?: JSONObject()
            val shardsMap = buildMap<String, String> {
                shardsObj.keys().forEach { put(it, shardsObj.optString(it)) }
            }
            val orders = listOf(
                listOf("workspace", "creations", "vault"),
                listOf("creations", "workspace", "vault"),
                listOf("vault", "workspace", "creations"),
                listOf("workspace", "vault", "creations"),
                shardsMap.keys.toList(),
            )
            val verified = orders.any { ord ->
                val bodyStr = canonicalManifestBody(
                    mBody.optInt("v", 1),
                    mBody.optString("repoId", repoId),
                    mBody.optString("branch", branch),
                    seq,
                    mBody.optString("deviceId", ""),
                    mBody.optLong("updatedAt", 0L),
                    shardsMap,
                    ord,
                )
                RustCoreBridge.verifyManifest(bodyStr, hmac, passphrase, saltB64).optBoolean("valid", false)
            }
            if (!verified) error("ERR_MANIFEST_HMAC: Remote manifest signature invalid.")
        }

        var merged = localWorkspace
        var remoteRules: String? = null
        if (config.syncWorkspace) {
            readFileJson(fullName, branch, "workspace.enc", token)?.let { wsEnv ->
                val wsDec = RustCoreBridge.decryptShard(wsEnv, passphrase, repoId, "workspace")
                if (!wsDec.optBoolean("ok", false)) error("Failed decrypting workspace.enc.")
                val remoteWs = wsDec.optJSONObject("payload") ?: JSONObject()
                val mergeRes = RustCoreBridge.mergeWorkspace(localWorkspace, remoteWs)
                merged = mergeRes.optJSONObject("merged") ?: localWorkspace
                val rules = remoteWs.optJSONObject("settings")?.optString("adguardUserRules")
                if (!rules.isNullOrBlank()) remoteRules = rules
            }
        }

        var creds: List<VaultCredential>? = null
        if (config.syncVault) {
            readFileJson(fullName, branch, "vault.enc", token)?.let { vEnv ->
                val vDec = RustCoreBridge.decryptShard(vEnv, passphrase, repoId, "vault")
                if (vDec.optBoolean("ok", false)) {
                    val arr = vDec.optJSONObject("payload")?.optJSONArray("credentials") ?: JSONArray()
                    creds = buildList {
                        for (i in 0 until arr.length()) {
                            arr.optJSONObject(i)?.let { VaultCredential.fromJson(it)?.let(::add) }
                        }
                    }
                }
            }
        }

        SyncPullResult(merged, creds, remoteRules, seq)
    }

    suspend fun push(
        config: SyncConfig,
        token: String,
        passphrase: String,
        workspace: JSONObject,
        vaultCreds: List<VaultCredential>?,
    ): Int = withContext(Dispatchers.IO) {
        val fullName = validateRepoSlug(config.repoSlug)
        require(token.isNotBlank()) { "Missing GitHub PAT." }
        require(passphrase.length >= 8) { "Passphrase must be at least 8 characters." }
        val (repoId, defaultBranch) = verifyPrivateRepo(fullName, token)
        val branch = config.branch.ifBlank { "omni-sync-v1" }
        val encBranch = URLEncoder.encode(branch, "UTF-8")

        var (refStatus, refJson) = gh("GET", "/repos/$fullName/git/ref/heads/$encBranch", token)
        if (refStatus == 404) {
            val defEnc = URLEncoder.encode(defaultBranch, "UTF-8")
            var (defStatus, defJson) = gh("GET", "/repos/$fullName/git/ref/heads/$defEnc", token)
            if (defStatus == 404) {
                val readmeB64 = Base64.encodeToString("# Omni Browser E2EE Vault\n".toByteArray(), Base64.NO_WRAP)
                gh("PUT", "/repos/$fullName/contents/README.md", token, JSONObject().put("message", "omni-e2ee: init").put("content", readmeB64))
                val r = gh("GET", "/repos/$fullName/git/ref/heads/$defEnc", token)
                defStatus = r.first
                defJson = r.second
            }
            val sha = defJson?.optJSONObject("object")?.optString("sha").orEmpty()
            if (defStatus in 200..299 && sha.isNotBlank()) {
                gh("POST", "/repos/$fullName/git/refs", token, JSONObject().put("ref", "refs/heads/$branch").put("sha", sha))
                val r = gh("GET", "/repos/$fullName/git/ref/heads/$encBranch", token)
                refStatus = r.first
                refJson = r.second
            }
        }
        val parentSha = refJson?.optJSONObject("object")?.optString("sha").orEmpty()
        if (refStatus !in 200..299 || parentSha.isBlank()) error("Could not resolve branch $branch.")

        val existingCanary = readFileJson(fullName, branch, "canary.enc", token)
        val prevManifest = readFileJson(fullName, branch, "manifest.json", token)
        var saltB64: String? = null
        if (existingCanary != null) {
            val check = RustCoreBridge.decryptShard(existingCanary, passphrase, repoId, "__canary__")
            if (!check.optBoolean("ok", false)) error("Passphrase mismatch with remote canary.")
            saltB64 = existingCanary.optString("salt")
        }

        val prevBody = prevManifest?.optJSONObject("body")
        val seq = (prevBody?.optInt("seq", 0) ?: 0) + 1
        val shardsMap = mutableMapOf<String, String>()
        prevBody?.optJSONObject("shards")?.let { s ->
            s.keys().forEach { shardsMap[it] = s.optString(it) }
        }

        val files = linkedMapOf<String, String>()
        val canaryRes = RustCoreBridge.encryptShard(
            JSONObject().put("check", "OMNI_E2EE_CANARY_V1").put("repoId", repoId).put("seq", seq).put("deviceId", "omni-mobile-android"),
            passphrase,
            repoId,
            "__canary__",
            saltB64,
        )
        val canaryEnv = canaryRes.optJSONObject("envelope") ?: error("Failed encrypting canary.")
        val activeSalt = canaryEnv.optString("salt")
        files["canary.enc"] = canaryEnv.toString()

        if (config.syncWorkspace) {
            val wsRes = RustCoreBridge.encryptShard(workspace, passphrase, repoId, "workspace", activeSalt)
            val wsEnv = wsRes.optJSONObject("envelope") ?: error("Failed encrypting workspace.")
            val wsStr = wsEnv.toString()
            files["workspace.enc"] = wsStr
            shardsMap["workspace"] = sha256Hex(wsStr)
        }

        if (config.syncVault && vaultCreds != null) {
            val credsArr = JSONArray(vaultCreds.map { it.toJson() })
            val vRes = RustCoreBridge.encryptShard(JSONObject().put("credentials", credsArr), passphrase, repoId, "vault", activeSalt)
            val vEnv = vRes.optJSONObject("envelope") ?: error("Failed encrypting vault.")
            val vStr = vEnv.toString()
            files["vault.enc"] = vStr
            shardsMap["vault"] = sha256Hex(vStr)
        }

        val bodyCompact = canonicalManifestBody(
            1,
            repoId,
            branch,
            seq,
            "omni-mobile-android",
            System.currentTimeMillis(),
            shardsMap,
            listOf("workspace", "creations", "vault"),
        )
        val signRes = RustCoreBridge.signManifest(bodyCompact, passphrase, activeSalt)
        val hmac = signRes.optString("hmac")
        if (hmac.isBlank()) error("Failed signing manifest HMAC.")
        files["manifest.json"] = """{"body":$bodyCompact,"hmac":"$hmac"}"""

        val treeEntries = JSONArray()
        for ((path, content) in files) {
            val (_, blobJson) = gh("POST", "/repos/$fullName/git/blobs", token, JSONObject().put("content", content).put("encoding", "utf-8"))
            val blobSha = blobJson?.optString("sha").orEmpty()
            if (blobSha.isBlank()) error("Failed creating blob for $path")
            treeEntries.put(JSONObject().put("path", path).put("mode", "100644").put("type", "blob").put("sha", blobSha))
        }

        val (_, parentCommit) = gh("GET", "/repos/$fullName/git/commits/$parentSha", token)
        val baseTreeSha = parentCommit?.optJSONObject("tree")?.optString("sha").orEmpty().ifBlank { parentSha }
        val (_, treeJson) = gh("POST", "/repos/$fullName/git/trees", token, JSONObject().put("base_tree", baseTreeSha).put("tree", treeEntries))
        val treeSha = treeJson?.optString("sha").orEmpty()
        if (treeSha.isBlank()) error("Failed creating git tree.")

        val (_, commitJson) = gh(
            "POST",
            "/repos/$fullName/git/commits",
            token,
            JSONObject()
                .put("message", "omni-e2ee: android sync #$seq")
                .put("tree", treeSha)
                .put("parents", JSONArray().put(parentSha)),
        )
        val commitSha = commitJson?.optString("sha").orEmpty()
        if (commitSha.isBlank()) error("Failed creating commit.")

        val (patchCode, _) = gh("PATCH", "/repos/$fullName/git/refs/heads/$encBranch", token, JSONObject().put("sha", commitSha).put("force", false))
        if (patchCode !in 200..299) error("Failed updating branch $branch (HTTP $patchCode).")
        seq
    }
}
