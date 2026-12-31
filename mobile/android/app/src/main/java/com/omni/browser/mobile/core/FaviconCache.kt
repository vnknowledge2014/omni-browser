package com.omni.browser.mobile.core

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.ui.graphics.Color
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream
import java.net.URI
import java.util.concurrent.TimeUnit
import kotlin.math.abs

class FaviconCache(
    context: Context,
    private val scope: CoroutineScope,
) {
    private val cacheDir = File(context.cacheDir, "favicons").apply { mkdirs() }
    private val memory = LruCache<String, Bitmap>(128)
    private val inFlight = HashSet<String>()
    private val http = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(6, TimeUnit.SECONDS)
        .build()

    // Reactive map observed by Compose UI
    val icons = mutableStateMapOf<String, Bitmap>()

    fun get(urlOrHost: String): Bitmap? {
        val host = normalizeHost(urlOrHost)
        if (host.isBlank()) return null
        return icons[host] ?: memory.get(host)?.also { icons[host] = it }
    }

    fun put(urlOrHost: String, bitmap: Bitmap) {
        val host = normalizeHost(urlOrHost)
        if (host.isBlank()) return
        val scaled = if (bitmap.width > 96 || bitmap.height > 96) {
            Bitmap.createScaledBitmap(bitmap, 96, 96, true)
        } else bitmap
        memory.put(host, scaled)
        icons[host] = scaled
        scope.launch(Dispatchers.IO) {
            runCatching {
                val f = fileFor(host)
                FileOutputStream(f).use { scaled.compress(Bitmap.CompressFormat.PNG, 90, it) }
            }
        }
    }

    fun ensureLoaded(urlOrHost: String, isPrivateMode: Boolean) {
        if (isPrivateMode) return
        val host = normalizeHost(urlOrHost)
        if (host.isBlank() || icons.containsKey(host)) return
        memory.get(host)?.let {
            icons[host] = it
            return
        }
        synchronized(inFlight) {
            if (!inFlight.add(host)) return
        }
        scope.launch(Dispatchers.IO) {
            try {
                val disk = fileFor(host)
                if (disk.exists() && disk.length() > 0) {
                    BitmapFactory.decodeFile(disk.absolutePath)?.let { bmp ->
                        memory.put(host, bmp)
                        scope.launch(Dispatchers.Main) { icons[host] = bmp }
                        return@launch
                    }
                }
                val req = Request.Builder()
                    .url("https://icons.duckduckgo.com/ip3/$host.ico")
                    .header("User-Agent", "OmniBrowserMobile/1.2")
                    .build()
                http.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return@launch
                    val bytes = resp.body?.bytes() ?: return@launch
                    if (bytes.size < 64) return@launch
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.let { bmp ->
                        val scaled = Bitmap.createScaledBitmap(bmp, 96, 96, true)
                        memory.put(host, scaled)
                        runCatching {
                            FileOutputStream(disk).use { scaled.compress(Bitmap.CompressFormat.PNG, 90, it) }
                        }
                        scope.launch(Dispatchers.Main) { icons[host] = scaled }
                    }
                }
            } catch (_: Exception) {
                // Silent fallback to branded monogram
            } finally {
                synchronized(inFlight) { inFlight.remove(host) }
            }
        }
    }

    private fun fileFor(host: String): File {
        val safe = host.replace(Regex("[^a-z0-9.-]"), "_")
        return File(cacheDir, "$safe.png")
    }

    companion object {
        private val BRAND_TINTS = listOf(
            Color(0xFF3B82F6), // Sapphire
            Color(0xFF10B981), // Emerald
            Color(0xFFF59E0B), // Amber
            Color(0xFFEF4444), // Coral
            Color(0xFF8B5CF6), // Indigo
            Color(0xFF06B6D4), // Cyan
            Color(0xFFEC4899), // Rose
            Color(0xFFD4C424), // Brass
        )

        fun normalizeHost(raw: String): String {
            val trimmed = raw.trim().lowercase()
            if (trimmed.isEmpty()) return ""
            return if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
                runCatching { URI(trimmed).host.orEmpty().removePrefix("www.") }.getOrDefault("")
            } else {
                trimmed.substringBefore('/').substringBefore(':').removePrefix("www.")
            }
        }

        fun brandColorForHost(urlOrHost: String): Color {
            val h = normalizeHost(urlOrHost)
            if (h.isBlank()) return BRAND_TINTS[0]
            return when {
                h.contains("github") -> Color(0xFF4B5563)
                h.contains("wikipedia") -> Color(0xFF6B7280)
                h.contains("duckduckgo") -> Color(0xFFDE5833)
                h.contains("google") -> Color(0xFF4285F4)
                h.contains("youtube") -> Color(0xFFDC2626)
                h.contains("reddit") -> Color(0xFFFF4500)
                h.contains("ycombinator") -> Color(0xFFFF6600)
                h.contains("rust-lang") || h.contains("docs.rs") -> Color(0xFFB45309)
                h.contains("omni-browser") || h.contains("vnknowledge2014") -> Color(0xFFC9AF18)
                else -> BRAND_TINTS[abs(h.hashCode()) % BRAND_TINTS.size]
            }
        }
    }
}
