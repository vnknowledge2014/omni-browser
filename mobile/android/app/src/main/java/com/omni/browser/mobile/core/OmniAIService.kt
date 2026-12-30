package com.omni.browser.mobile.core

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URI
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

data class OmniAIMessage(
    val role: String,
    val content: String,
    val routeLabel: String = "",
)

object OmniAIService {
    private val jsonMedia = "application/json; charset=utf-8".toMediaType()
    private val http = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()

    suspend fun ask(
        filesDir: File,
        mode: String,
        title: String,
        url: String,
        pageText: String,
        question: String,
        config: MobileAIConfig,
        apiKey: String,
    ): Result<Pair<String, String>> = withContext(Dispatchers.IO) {
        val (systemPrompt, userPrompt) = RustCoreBridge.buildAiPrompt(mode, title, url, pageText, question)
        runCatching {
            when (config.provider) {
                MobileAIProvider.LAN_DESKTOP -> {
                    val peerId = config.pairedPeerId.trim()
                    require(peerId.isNotEmpty()) {
                        "No paired Desktop LAN peer. Scan a GAP v2.2.0 QR code or switch provider in Settings."
                    }
                    val gql = """
                        mutation(${'$'}prompt: String!, ${'$'}url: String, ${'$'}title: String) {
                          ai_ask(prompt: ${'$'}prompt, url: ${'$'}url, title: ${'$'}title) { text model }
                        }
                    """.trimIndent()
                    val vars = JSONObject()
                        .put("prompt", "$systemPrompt\n\n$userPrompt")
                        .put("url", url)
                        .put("title", title)
                    val res = RustCoreBridge.gapLanQuery(filesDir, peerId, gql, vars)
                    if (!res.optBoolean("ok", false)) error(res.optString("error", "Desktop LAN PQC unreachable"))
                    val ai = res.optJSONObject("body")?.optJSONObject("data")?.optJSONObject("ai_ask")
                        ?: error("Empty AI response from Desktop")
                    Pair(ai.optString("text"), "GAP v2.2.0 LAN PQC · ${ai.optString("model", "desktop")}")
                }

                MobileAIProvider.OLLAMA_LAN -> {
                    val base = config.endpoint.trim().trimEnd('/')
                    val model = config.model.ifBlank { "gemma3:4b" }
                    val payload = JSONObject()
                        .put("model", model)
                        .put("stream", false)
                        .put(
                            "messages",
                            JSONArray()
                                .put(JSONObject().put("role", "system").put("content", systemPrompt))
                                .put(JSONObject().put("role", "user").put("content", userPrompt)),
                        )
                    val json = postJson("$base/api/chat", payload, emptyMap())
                    val text = json.optJSONObject("message")?.optString("content").orEmpty()
                    if (text.isBlank()) error("Ollama returned empty response.")
                    Pair(text, "Ollama LAN · $model")
                }

                MobileAIProvider.OPENAI -> {
                    val base = config.endpoint.trim().trimEnd('/').ifBlank { "https://api.openai.com/v1" }
                    val full = if (base.endsWith("/chat/completions")) base else "$base/chat/completions"
                    require(isAllowedEndpoint(full)) { "Public BYOK endpoints require HTTPS." }
                    val model = config.model.ifBlank { "gpt-4o-mini" }
                    val payload = JSONObject()
                        .put("model", model)
                        .put(
                            "messages",
                            JSONArray()
                                .put(JSONObject().put("role", "system").put("content", systemPrompt))
                                .put(JSONObject().put("role", "user").put("content", userPrompt)),
                        )
                    val headers = if (apiKey.isNotBlank()) mapOf("Authorization" to "Bearer $apiKey") else emptyMap()
                    val json = postJson(full, payload, headers)
                    val text = json.optJSONArray("choices")?.optJSONObject(0)?.optJSONObject("message")?.optString("content").orEmpty()
                    if (text.isBlank()) error("OpenAI-compatible endpoint returned empty text.")
                    Pair(text, "BYOK · $model")
                }

                MobileAIProvider.ANTHROPIC -> {
                    require(apiKey.isNotBlank()) { "Missing Anthropic API key." }
                    val model = config.model.ifBlank { "claude-3-5-sonnet-latest" }
                    val payload = JSONObject()
                        .put("model", model)
                        .put("max_tokens", 1024)
                        .put("system", systemPrompt)
                        .put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", userPrompt)))
                    val json = postJson(
                        "https://api.anthropic.com/v1/messages",
                        payload,
                        mapOf("x-api-key" to apiKey, "anthropic-version" to "2023-06-01"),
                    )
                    val content = json.optJSONArray("content") ?: JSONArray()
                    val text = buildList {
                        for (i in 0 until content.length()) {
                            content.optJSONObject(i)?.optString("text")?.takeIf { it.isNotBlank() }?.let(::add)
                        }
                    }.joinToString("\n")
                    if (text.isBlank()) error("Anthropic returned empty text.")
                    Pair(text, "Claude · $model")
                }

                MobileAIProvider.GEMINI -> {
                    require(apiKey.isNotBlank()) { "Missing Gemini API key." }
                    val model = config.model.ifBlank { "gemini-2.5-flash" }
                    val encModel = URLEncoder.encode(model, "UTF-8")
                    val payload = JSONObject()
                        .put("systemInstruction", JSONObject().put("parts", JSONArray().put(JSONObject().put("text", systemPrompt))))
                        .put("contents", JSONArray().put(JSONObject().put("parts", JSONArray().put(JSONObject().put("text", userPrompt)))))
                    val json = postJson(
                        "https://generativelanguage.googleapis.com/v1beta/models/$encModel:generateContent?key=$apiKey",
                        payload,
                        emptyMap(),
                    )
                    val parts = json.optJSONArray("candidates")?.optJSONObject(0)?.optJSONObject("content")?.optJSONArray("parts") ?: JSONArray()
                    val text = buildList {
                        for (i in 0 until parts.length()) {
                            parts.optJSONObject(i)?.optString("text")?.takeIf { it.isNotBlank() }?.let(::add)
                        }
                    }.joinToString("\n")
                    if (text.isBlank()) error("Gemini returned empty text.")
                    Pair(text, "Gemini · $model")
                }
            }
        }
    }

    private fun postJson(url: String, body: JSONObject, headers: Map<String, String>): JSONObject {
        val builder = Request.Builder()
            .url(url)
            .post(body.toString().toRequestBody(jsonMedia))
            .header("Content-Type", "application/json")
        headers.forEach { (k, v) -> builder.header(k, v) }
        http.newCall(builder.build()).execute().use { resp ->
            val raw = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) error("HTTP ${resp.code}: ${raw.take(200)}")
            return JSONObject(raw)
        }
    }

    private fun isAllowedEndpoint(raw: String): Boolean = runCatching {
        val u = URI(raw)
        if (u.scheme.equals("https", true)) return true
        val h = u.host.orEmpty().lowercase()
        h == "localhost" || h == "127.0.0.1" || h.startsWith("192.168.") || h.startsWith("10.") || h.endsWith(".local")
    }.getOrDefault(false)
}
