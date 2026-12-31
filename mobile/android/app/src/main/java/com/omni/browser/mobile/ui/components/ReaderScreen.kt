package com.omni.browser.mobile.ui.components

import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material.icons.rounded.VolumeUp
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.BuiltInShields
import com.omni.browser.mobile.ui.i18n.OmniI18n
import java.util.Locale
import kotlin.math.ceil

private enum class ReaderSurface(val label: String, val bg: Color, val fg: Color, val muted: Color, val bar: Color, val border: Color) {
    OBSIDIAN("Dark", Color(0xFF0E0E14), Color(0xFFEDEAE2), Color(0xFF93929E), Color(0xFF171720), Color(0xFF282836)),
    SEPIA("Sepia", Color(0xFFF3E8D2), Color(0xFF33291E), Color(0xFF7B6955), Color(0xFFE9DBBF), Color(0xFFD5C3A1)),
    PAPER("Paper", Color(0xFFFAF9F5), Color(0xFF1A1917), Color(0xFF6B6960), Color(0xFFF0EFE8), Color(0xFFDCDAD0)),
}

@Composable
fun ReaderScreen(store: BrowserStore) {
    val s = OmniI18n.strings
    val ctx = LocalContext.current
    var surface by remember { mutableStateOf(ReaderSurface.OBSIDIAN) }
    var useSerif by remember { mutableStateOf(true) }
    var fontSizeSp by remember { mutableFloatStateOf(18f) }
    var isSpeaking by remember { mutableStateOf(false) }
    var ttsReady by remember { mutableStateOf(false) }

    val mainHandler = remember { Handler(Looper.getMainLooper()) }
    val tts = remember {
        var instance: TextToSpeech? = null
        instance = TextToSpeech(ctx) { status ->
            if (status == TextToSpeech.SUCCESS) {
                val targetLocale = if (s.isVi) Locale("vi", "VN") else Locale.US
                val avail = instance?.isLanguageAvailable(targetLocale) ?: TextToSpeech.LANG_NOT_SUPPORTED
                instance?.language = if (avail >= TextToSpeech.LANG_AVAILABLE) targetLocale else Locale.getDefault()
                instance?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(utteranceId: String?) {}
                    override fun onDone(utteranceId: String?) {
                        if (utteranceId == "omni_reader_end") {
                            mainHandler.post { isSpeaking = false }
                        }
                    }
                    @Deprecated("Deprecated in Java")
                    override fun onError(utteranceId: String?) {
                        mainHandler.post { isSpeaking = false }
                    }
                })
                ttsReady = true
            }
        }
        instance
    }

    DisposableEffect(Unit) {
        onDispose {
            runCatching {
                tts.stop()
                tts.shutdown()
            }
        }
    }

    val title = store.readerTitle.ifBlank { store.pageTitle.ifBlank { "Reader" } }
    val paragraphs = remember(store.readerContent) {
        store.readerContent.split("\n\n").map { it.trim() }.filter { it.isNotEmpty() }
    }
    val wordCount = remember(store.readerContent) {
        store.readerContent.split(Regex("\\s+")).count { it.isNotBlank() }
    }
    val readMinutes = remember(wordCount) { ceil(wordCount / 220.0).toInt().coerceAtLeast(1) }
    val host = remember(store.pageUrl) { BuiltInShields.extractHost(store.pageUrl) }
    val accent = if (surface == ReaderSurface.OBSIDIAN) Color(0xFFE5C84B) else Color(0xFF8C7300)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(surface.bg)
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        // Explicit Top Bar with Back Arrow + Listen + Summarize
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .background(surface.bar)
                .padding(horizontal = 6.dp, vertical = 6.dp),
        ) {
            IconButton(onClick = {
                runCatching { tts.stop() }
                isSpeaking = false
                store.showReader = false
            }) {
                Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = s.back, tint = surface.fg)
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = s.readerMode,
                    color = surface.fg,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = buildString {
                        if (host.isNotBlank()) append("$host · ")
                        append("$readMinutes min read")
                    },
                    color = surface.muted,
                    fontSize = 11.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(if (isSpeaking) accent else surface.bg)
                    .border(1.dp, if (isSpeaking) accent else surface.border, RoundedCornerShape(999.dp))
                    .clickable {
                        if (isSpeaking) {
                            runCatching { tts.stop() }
                            isSpeaking = false
                        } else if (ttsReady && store.readerContent.isNotBlank()) {
                            val chunks = ("$title. " + store.readerContent).chunked(3000)
                            chunks.forEachIndexed { idx, chunk ->
                                val mode = if (idx == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
                                val id = if (idx == chunks.lastIndex) "omni_reader_end" else "omni_reader_$idx"
                                tts.speak(chunk, mode, null, id)
                            }
                            isSpeaking = true
                        } else {
                            store.toast("Speech engine unavailable.")
                        }
                    }
                    .padding(horizontal = 10.dp, vertical = 6.dp),
            ) {
                Icon(
                    imageVector = if (isSpeaking) Icons.Rounded.Stop else Icons.Rounded.VolumeUp,
                    contentDescription = if (isSpeaking) s.stopListening else s.listen,
                    tint = if (isSpeaking) Color(0xFF12110E) else surface.fg,
                    modifier = Modifier.size(16.dp),
                )
                Spacer(Modifier.width(4.dp))
                Text(
                    text = if (isSpeaking) s.stopListening else s.listen,
                    color = if (isSpeaking) Color(0xFF12110E) else surface.fg,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
            Spacer(Modifier.width(6.dp))
            IconButton(onClick = {
                store.showReader = false
                store.showAiSheet = true
                store.sendAiMessage("summarize", s.summarize, "")
            }) {
                Icon(Icons.Rounded.AutoAwesome, contentDescription = s.summarize, tint = accent)
            }
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(surface.border))

        // Article Content
        LazyColumn(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(horizontal = 24.dp, vertical = 24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            item {
                Text(
                    text = title,
                    color = surface.fg,
                    fontSize = (fontSizeSp + 9f).sp,
                    lineHeight = (fontSizeSp + 15f).sp,
                    fontWeight = FontWeight.Bold,
                    fontFamily = if (useSerif) FontFamily.Serif else FontFamily.SansSerif,
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    text = "$wordCount words · ~$readMinutes min",
                    color = surface.muted,
                    fontSize = 12.sp,
                )
                Spacer(Modifier.height(8.dp))
                Box(Modifier.fillMaxWidth().height(1.dp).background(surface.border))
            }

            if (paragraphs.isEmpty()) {
                item {
                    Text(
                        text = "No article text found on this page.",
                        color = surface.muted,
                        fontSize = fontSizeSp.sp,
                    )
                }
            } else {
                items(paragraphs) { para ->
                    Text(
                        text = para,
                        color = surface.fg,
                        fontSize = fontSizeSp.sp,
                        lineHeight = (fontSizeSp * 1.62f).sp,
                        fontFamily = if (useSerif) FontFamily.Serif else FontFamily.SansSerif,
                    )
                }
            }
        }

        // Bottom Typography Controls
        Box(Modifier.fillMaxWidth().height(1.dp).background(surface.border))
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(surface.bar)
                .padding(horizontal = 14.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // Theme chips
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                ReaderSurface.entries.forEach { surf ->
                    val selected = surf == surface
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(surf.bg)
                            .border(if (selected) 2.dp else 1.dp, if (selected) accent else surface.border, RoundedCornerShape(999.dp))
                            .clickable { surface = surf }
                            .padding(horizontal = 10.dp, vertical = 5.dp),
                    ) {
                        Text(surf.label, color = surf.fg, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }

            // Font style + Size
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background(surface.bg)
                        .border(1.dp, surface.border, RoundedCornerShape(8.dp))
                        .clickable { useSerif = !useSerif }
                        .padding(horizontal = 9.dp, vertical = 5.dp),
                ) {
                    Text(
                        text = if (useSerif) "Serif" else "Sans",
                        color = surface.fg,
                        fontSize = 11.sp,
                        fontFamily = if (useSerif) FontFamily.Serif else FontFamily.SansSerif,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background(surface.bg)
                        .border(1.dp, surface.border, RoundedCornerShape(8.dp))
                        .clickable { fontSizeSp = (fontSizeSp - 2f).coerceAtLeast(13f) }
                        .padding(horizontal = 9.dp, vertical = 5.dp),
                ) { Text("A-", color = surface.fg, fontSize = 12.sp, fontWeight = FontWeight.Bold) }
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background(surface.bg)
                        .border(1.dp, surface.border, RoundedCornerShape(8.dp))
                        .clickable { fontSizeSp = (fontSizeSp + 2f).coerceAtMost(28f) }
                        .padding(horizontal = 9.dp, vertical = 5.dp),
                ) { Text("A+", color = surface.fg, fontSize = 12.sp, fontWeight = FontWeight.Bold) }
            }
        }
    }
}
