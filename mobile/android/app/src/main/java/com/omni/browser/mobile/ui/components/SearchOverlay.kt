package com.omni.browser.mobile.ui.components

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.ContentPaste
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.Tab
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.SearchEngine
import com.omni.browser.mobile.ui.theme.OmniTheme

private data class SuggestionItem(
    val title: String,
    val subtitle: String,
    val url: String,
    val icon: ImageVector,
    val isTabSwitch: Boolean = false,
    val tabId: String? = null,
)

@Composable
fun SearchOverlay(store: BrowserStore) {
    val p = OmniTheme.palette
    val ctx = LocalContext.current
    val focusRequester = remember { FocusRequester() }
    val initial = store.searchOverlayInitialQuery
    var field by remember(initial) {
        mutableStateOf(TextFieldValue(text = initial, selection = TextRange(0, initial.length)))
    }
    val clipboardText = remember {
        runCatching {
            val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.primaryClip?.getItemAt(0)?.coerceToText(ctx)?.toString()?.trim().orEmpty()
        }.getOrDefault("")
    }

    LaunchedEffect(Unit) {
        runCatching { focusRequester.requestFocus() }
    }

    val query = field.text.trim().lowercase()
    val suggestions = remember(query, store.activeTabs, store.activeFavorites, store.activeSpace.pinned, store.state.history) {
        val list = mutableListOf<SuggestionItem>()
        val seen = mutableSetOf<String>()
        fun addIfMatch(item: SuggestionItem) {
            if (query.isNotEmpty() && !item.title.lowercase().contains(query) && !item.url.lowercase().contains(query)) return
            val key = "${item.isTabSwitch}:${item.url}"
            if (seen.add(key)) list.add(item)
        }
        store.activeTabs.filter { !it.isStartPage }.forEach {
            addIfMatch(SuggestionItem(it.title.ifBlank { it.displayHost }, "Open tab · ${it.displayHost}", it.url, Icons.Filled.Tab, isTabSwitch = true, tabId = it.id))
        }
        store.activeFavorites.forEach {
            addIfMatch(SuggestionItem(it.title, it.displayHost, it.url, Icons.Filled.Star))
        }
        store.activeSpace.pinned.forEach { pin ->
            pin.url?.let { u ->
                addIfMatch(SuggestionItem(pin.title, pin.displayHost, u, Icons.Filled.PushPin))
            }
        }
        if (!store.isPrivateMode) {
            store.state.history.take(30).forEach { h ->
                addIfMatch(SuggestionItem(h.title, h.displayHost, h.url, Icons.Filled.History))
            }
        }
        list.take(18)
    }

    Surface(
        color = p.bg,
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .navigationBarsPadding()
            .imePadding(),
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Top search input bar
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 10.dp),
            ) {
                OutlinedTextField(
                    value = field,
                    onValueChange = { field = it },
                    placeholder = {
                        Text(
                            text = if (store.isPrivateMode) "Search privately or enter URL" else "Search ${store.state.searchEngine.label} or enter URL",
                            color = p.inkMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    },
                    leadingIcon = {
                        Icon(Icons.Filled.Search, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(20.dp))
                    },
                    trailingIcon = {
                        if (field.text.isNotEmpty()) {
                            IconButton(onClick = { field = TextFieldValue("") }) {
                                Icon(Icons.Filled.Close, contentDescription = "Clear", tint = p.inkMuted, modifier = Modifier.size(18.dp))
                            }
                        }
                    },
                    singleLine = true,
                    shape = RoundedCornerShape(14.dp),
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
                    keyboardActions = KeyboardActions(onGo = {
                        val target = field.text.trim()
                        if (target.isNotEmpty()) store.navigate(target)
                    }),
                    modifier = Modifier
                        .weight(1f)
                        .focusRequester(focusRequester),
                )
                Spacer(Modifier.width(4.dp))
                TextButton(onClick = { store.isSearchOverlayOpen = false }) {
                    Text("Cancel", color = p.inkMuted, fontWeight = FontWeight.Medium)
                }
            }

            // Search engine quick selector chips
            LazyRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 4.dp),
            ) {
                items(SearchEngine.entries) { engine ->
                    val selected = store.state.searchEngine == engine
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .background(if (selected) p.accent else p.surface)
                            .border(1.dp, if (selected) p.accent else p.border, RoundedCornerShape(8.dp))
                            .clickable {
                                store.updateSettings(searchEngine = engine)
                            }
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        Text(
                            text = engine.label,
                            color = if (selected) p.accentInk else p.ink,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }

            // Current page copy & Clipboard Paste & Go
            val currentUrl = store.activeTab?.url.orEmpty()
            if (currentUrl.isNotBlank() || clipboardText.isNotBlank()) {
                Column(
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                ) {
                    if (currentUrl.isNotBlank()) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(p.card)
                                .border(1.dp, p.border, RoundedCornerShape(12.dp))
                                .clickable {
                                    val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                    cm.setPrimaryClip(ClipData.newPlainText("url", currentUrl))
                                    store.toast("Copied link")
                                    store.isSearchOverlayOpen = false
                                }
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                        ) {
                            Icon(Icons.Filled.ContentCopy, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(10.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(store.activeTab?.title?.ifBlank { "Current page" } ?: "Current page", color = p.ink, fontSize = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(currentUrl, color = p.inkMuted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            Text("Copy", color = p.accent, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                    if (clipboardText.isNotBlank() && clipboardText != currentUrl) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(p.card)
                                .border(1.dp, p.border, RoundedCornerShape(12.dp))
                                .clickable { store.navigate(clipboardText) }
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                        ) {
                            Icon(Icons.Filled.ContentPaste, contentDescription = null, tint = p.accent, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(10.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text("Paste & Go", color = p.ink, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                Text(clipboardText.take(90), color = p.inkMuted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }

            HorizontalDivider(color = p.border, thickness = 0.5.dp)

            // Instant suggestions list
            LazyColumn(modifier = Modifier.weight(1f).fillMaxWidth()) {
                if (field.text.trim().isNotEmpty()) {
                    item {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { store.navigate(field.text.trim()) }
                                .padding(horizontal = 16.dp, vertical = 13.dp),
                        ) {
                            Icon(Icons.Filled.Search, contentDescription = null, tint = p.accent, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(12.dp))
                            Text(
                                text = field.text.trim(),
                                color = p.ink,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            Text(store.state.searchEngine.label, color = p.inkMuted, fontSize = 11.sp)
                        }
                        HorizontalDivider(color = p.border.copy(alpha = 0.5f), thickness = 0.5.dp)
                    }
                }

                items(suggestions) { item ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                if (item.isTabSwitch && item.tabId != null) {
                                    store.activeTabs.firstOrNull { it.id == item.tabId }?.let(store::selectTab)
                                    store.isSearchOverlayOpen = false
                                } else {
                                    store.navigate(item.url)
                                }
                            }
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                    ) {
                        Icon(
                            imageVector = item.icon,
                            contentDescription = null,
                            tint = if (item.isTabSwitch) p.accent else p.inkMuted,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(Modifier.width(12.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(item.title, color = p.ink, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(item.subtitle, color = p.inkMuted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        if (item.isTabSwitch) {
                            Text("Switch", color = p.accent, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }
        }
    }
}
