package com.omni.browser.mobile.ui.components

import android.content.ClipboardManager
import android.content.Context
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ContentPasteGo
import androidx.compose.material.icons.rounded.NorthWest
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.ui.i18n.OmniI18n
import com.omni.browser.mobile.ui.theme.OmniTheme

private data class SuggestionItem(
    val title: String,
    val subtitle: String,
    val url: String,
    val tag: String,
)

private val QUICK_DOMAIN_TOKENS = listOf(".com", ".vn", ".org", ".io", "/", ":", "https://")

@Composable
fun SearchOverlay(store: BrowserStore) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    val ctx = LocalContext.current
    val focusRequester = remember { FocusRequester() }
    var query by remember(store.searchOverlayInitialQuery) { mutableStateOf(store.searchOverlayInitialQuery) }

    val clipboardText = remember {
        runCatching {
            val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.primaryClip?.getItemAt(0)?.coerceToText(ctx)?.toString()?.trim().orEmpty()
        }.getOrDefault("")
    }

    val qrLauncher = rememberLauncherForActivityResult(ScanContract()) { res ->
        val raw = res.contents?.trim().orEmpty()
        if (raw.startsWith("http://") || raw.startsWith("https://")) {
            store.navigate(raw)
        } else if (raw.startsWith("gap-pair://")) {
            val err = store.acceptGapQr(raw)
            store.isSearchOverlayOpen = false
            if (err != null) store.toast(err)
        } else if (raw.isNotBlank()) {
            store.navigate(raw)
        }
    }

    val suggestions = remember(query, store.activeFavorites, store.activeSpace.pinned, store.state.history) {
        val q = query.trim().lowercase()
        val seen = HashSet<String>()
        val all = buildList {
            store.activeFavorites.forEach { fav ->
                if (seen.add(fav.url)) add(SuggestionItem(fav.title, fav.displayHost, fav.url, "Fav"))
            }
            store.activeSpace.pinned.forEach { pin ->
                val u = pin.url ?: return@forEach
                if (seen.add(u)) add(SuggestionItem(pin.title, pin.displayHost, u, "Pin"))
            }
            store.state.history.take(30).forEach { h ->
                if (seen.add(h.url)) add(SuggestionItem(h.title, h.displayHost, h.url, "Hist"))
            }
        }
        if (q.isEmpty()) all.take(8)
        else all.filter {
            it.title.lowercase().contains(q) || it.url.lowercase().contains(q)
        }.take(10)
    }

    LaunchedEffect(Unit) {
        focusRequester.requestFocus()
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(p.bg.copy(alpha = 0.96f))
            .statusBarsPadding()
            .navigationBarsPadding()
            .imePadding(),
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Suggestions scroll area filling top, keeping thumb input bottom-anchored!
            LazyColumn(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp),
                reverseLayout = true,
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                if (query.isNotBlank()) {
                    item {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(p.accent.copy(alpha = 0.12f))
                                .border(1.dp, p.accent.copy(alpha = 0.35f), RoundedCornerShape(12.dp))
                                .clickable {
                                    val q = query.trim()
                                    store.isSearchOverlayOpen = false
                                    store.showAiSheet = true
                                    store.sendAiMessage("ask", q, q)
                                }
                                .padding(horizontal = 12.dp, vertical = 12.dp),
                        ) {
                            Icon(Icons.Rounded.AutoAwesome, contentDescription = null, tint = p.accent, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(10.dp))
                            Text(
                                text = "${s.askOmniAi}: \"$query\"",
                                color = p.ink,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                        }
                        Spacer(Modifier.height(6.dp))
                    }
                }

                items(suggestions, key = { it.url }) { sug ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .clickable { store.navigate(sug.url) }
                            .padding(horizontal = 8.dp, vertical = 10.dp),
                    ) {
                        FaviconBadge(
                            url = sug.url,
                            label = sug.title.ifBlank { sug.subtitle },
                            faviconCache = store.faviconCache,
                            isPrivateMode = store.isPrivateMode,
                            size = 30.dp,
                            cornerRadius = 8.dp,
                        )
                        Spacer(Modifier.width(12.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = sug.title.ifBlank { sug.subtitle },
                                color = p.ink,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = sug.subtitle,
                                color = p.inkMuted,
                                fontSize = 12.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        IconButton(
                            onClick = { query = sug.url },
                            modifier = Modifier.size(34.dp),
                        ) {
                            Icon(Icons.Rounded.NorthWest, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(16.dp))
                        }
                    }
                }

                if (clipboardText.isNotBlank() && clipboardText != query) {
                    item {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(bottom = 8.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(p.surfaceElevated)
                                .border(1.dp, p.border, RoundedCornerShape(12.dp))
                                .clickable { store.navigate(clipboardText) }
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                        ) {
                            Icon(Icons.Rounded.ContentPasteGo, contentDescription = null, tint = p.accent, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(10.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(s.pasteAndGo, color = p.accent, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                Text(
                                    text = clipboardText,
                                    color = p.inkMuted,
                                    fontSize = 12.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }

            // Quick Domain Token Strip right above keyboard
            LazyRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(p.surface)
                    .padding(horizontal = 12.dp, vertical = 7.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(QUICK_DOMAIN_TOKENS) { token ->
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(p.surfaceElevated)
                            .border(1.dp, p.border, RoundedCornerShape(999.dp))
                            .clickable { query += token }
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        Text(token, color = p.ink, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                    }
                }
            }

            // Bottom-Anchored Omnibox Input Bar
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .background(p.surface)
                    .border(width = 1.dp, color = p.border.copy(alpha = 0.6f))
                    .padding(horizontal = 8.dp, vertical = 8.dp),
            ) {
                IconButton(
                    onClick = { store.isSearchOverlayOpen = false },
                    modifier = Modifier.size(40.dp),
                ) {
                    Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = s.back, tint = p.ink)
                }
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    placeholder = {
                        Text(
                            text = if (store.isPrivateMode) s.searchPrivatePlaceholder else s.searchPlaceholder,
                            color = p.inkMuted,
                            fontSize = 14.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    },
                    leadingIcon = {
                        Icon(Icons.Rounded.Search, contentDescription = null, tint = p.accent, modifier = Modifier.size(18.dp))
                    },
                    trailingIcon = {
                        if (query.isNotEmpty()) {
                            IconButton(onClick = { query = "" }, modifier = Modifier.size(32.dp)) {
                                Icon(Icons.Rounded.Close, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(18.dp))
                            }
                        } else {
                            IconButton(
                                onClick = {
                                    qrLauncher.launch(
                                        ScanOptions()
                                            .setPrompt("Scan URL or Desktop QR")
                                            .setBeepEnabled(false),
                                    )
                                },
                                modifier = Modifier.size(32.dp),
                            ) {
                                Icon(Icons.Rounded.QrCodeScanner, contentDescription = "QR", tint = p.inkMuted, modifier = Modifier.size(18.dp))
                            }
                        }
                    },
                    singleLine = true,
                    shape = RoundedCornerShape(999.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = p.surfaceElevated,
                        unfocusedContainerColor = p.surfaceElevated,
                        focusedBorderColor = p.accent,
                        unfocusedBorderColor = p.border,
                        focusedTextColor = p.ink,
                        unfocusedTextColor = p.ink,
                        cursorColor = p.accent,
                    ),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Go),
                    keyboardActions = KeyboardActions(onGo = { if (query.isNotBlank()) store.navigate(query) }),
                    modifier = Modifier
                        .weight(1f)
                        .focusRequester(focusRequester),
                )
                Spacer(Modifier.width(6.dp))
                Box(
                    modifier = Modifier
                        .size(40.dp)
                        .clip(CircleShape)
                        .background(if (query.isNotBlank()) p.accent else p.surfaceElevated)
                        .clickable(enabled = query.isNotBlank()) { store.navigate(query) },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.AutoMirrored.Rounded.ArrowForward,
                        contentDescription = "Go",
                        tint = if (query.isNotBlank()) p.accentInk else p.inkMuted,
                        modifier = Modifier.size(19.dp),
                    )
                }
            }
        }
    }
}
