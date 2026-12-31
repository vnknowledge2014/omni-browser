package com.omni.browser.mobile.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.LocalFireDepartment
import androidx.compose.material.icons.rounded.OpenInNew
import androidx.compose.material.icons.rounded.PushPin
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.omni.browser.mobile.R
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.FavoriteItem
import com.omni.browser.mobile.core.PinnedItem
import com.omni.browser.mobile.core.RustCoreBridge
import com.omni.browser.mobile.ui.i18n.OmniI18n
import com.omni.browser.mobile.ui.theme.OmniTheme
import com.omni.browser.mobile.ui.theme.spaceAmbientTint

private data class StartShortcutAction(
    val title: String,
    val url: String,
    val onRemove: () -> Unit,
    val removeLabel: String,
)

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun StartPage(
    store: BrowserStore,
    modifier: Modifier = Modifier,
) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    val space = store.activeSpace
    val wash = spaceAmbientTint(space.id, store.isPrivateMode, p.isDark)

    var showAddFavDialog by remember { mutableStateOf(false) }
    var showNewSpaceDialog by remember { mutableStateOf(false) }
    var shortcutActionTarget by remember { mutableStateOf<StartShortcutAction?>(null) }
    var dragAccum by remember { mutableFloatStateOf(0f) }

    Box(
        modifier = modifier
            .background(
                Brush.verticalGradient(
                    colorStops = arrayOf(
                        0.0f to wash,
                        0.42f to p.bg,
                        1.0f to p.bg,
                    ),
                ),
            )
            .pointerInput(store.isPrivateMode, store.state.spaces.size) {
                if (store.isPrivateMode || store.state.spaces.size <= 1) return@pointerInput
                detectHorizontalDragGestures(
                    onDragStart = { dragAccum = 0f },
                    onHorizontalDrag = { _, dragAmount -> dragAccum += dragAmount },
                    onDragEnd = {
                        if (dragAccum > 130f) store.switchSpaceByDelta(-1)
                        else if (dragAccum < -130f) store.switchSpaceByDelta(1)
                        dragAccum = 0f
                    },
                )
            },
    ) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = 22.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(22.dp),
        ) {
            // Atmospheric Header + Brand Wordmark
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (store.isPrivateMode) {
                            Box(
                                modifier = Modifier
                                    .size(38.dp)
                                    .clip(RoundedCornerShape(12.dp))
                                    .background(p.accent.copy(alpha = if (p.isDark) 0.16f else 0.14f))
                                    .border(1.dp, p.accent.copy(alpha = 0.35f), RoundedCornerShape(12.dp)),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.VisibilityOff,
                                    contentDescription = null,
                                    tint = p.accent,
                                    modifier = Modifier.size(20.dp),
                                )
                            }
                        } else {
                            Image(
                                painter = painterResource(R.drawable.omni_brand_mark),
                                contentDescription = "Omni Browser",
                                contentScale = ContentScale.Crop,
                                modifier = Modifier
                                    .size(38.dp)
                                    .clip(RoundedCornerShape(10.dp)),
                            )
                        }
                        Spacer(Modifier.width(12.dp))
                        Column {
                            Text(
                                text = if (store.isPrivateMode) s.privateTitle else "Omni",
                                color = p.ink,
                                fontSize = 24.sp,
                                fontWeight = FontWeight.Bold,
                                letterSpacing = (-0.6).sp,
                            )
                            Text(
                                text = if (store.isPrivateMode) s.privateSubtitle else space.name,
                                color = p.inkMuted,
                                fontSize = 12.sp,
                            )
                        }
                    }

                    if (store.isPrivateMode) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(p.danger.copy(alpha = 0.15f))
                                .border(1.dp, p.danger.copy(alpha = 0.45f), RoundedCornerShape(999.dp))
                                .clickable { store.burnPrivateSession() }
                                .padding(horizontal = 12.dp, vertical = 7.dp),
                        ) {
                            Icon(
                                Icons.Rounded.LocalFireDepartment,
                                contentDescription = null,
                                tint = p.danger,
                                modifier = Modifier.size(15.dp),
                            )
                            Spacer(Modifier.width(5.dp))
                            Text(
                                s.burnPrivate,
                                color = p.danger,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                    } else {
                        Box(
                            modifier = Modifier
                                .size(38.dp)
                                .clip(CircleShape)
                                .background(p.surface.copy(alpha = 0.85f))
                                .border(1.dp, p.border, CircleShape)
                                .clickable { store.showBookmarksSheet = true },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                Icons.Rounded.PushPin,
                                contentDescription = s.bookmarks,
                                tint = p.ink,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                    }
                }
            }

            // Space Switcher Pills (Normal mode only)
            if (!store.isPrivateMode) {
                item {
                    LazyRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        items(store.state.spaces, key = { it.id }) { sp ->
                            val selected = sp.id == space.id
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(if (selected) p.accent else p.surface.copy(alpha = 0.8f))
                                    .border(1.dp, if (selected) p.accent else p.border, RoundedCornerShape(999.dp))
                                    .clickable { store.selectSpace(sp.id) }
                                    .padding(horizontal = 14.dp, vertical = 7.dp),
                            ) {
                                Text(
                                    text = sp.name,
                                    color = if (selected) p.accentInk else p.ink,
                                    fontSize = 13.sp,
                                    fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                                )
                            }
                        }
                        item {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(p.surface.copy(alpha = 0.55f))
                                    .border(1.dp, p.border, RoundedCornerShape(999.dp))
                                    .clickable { showNewSpaceDialog = true }
                                    .padding(horizontal = 12.dp, vertical = 7.dp),
                            ) {
                                Icon(Icons.Rounded.Add, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(15.dp))
                                Spacer(Modifier.width(3.dp))
                                Text(s.newSpace, color = p.inkMuted, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                            }
                        }
                    }
                }
            }

            // Private Mode Reassurance Card
            if (store.isPrivateMode) {
                item {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(18.dp))
                            .background(p.card)
                            .border(1.dp, p.border, RoundedCornerShape(18.dp))
                            .padding(18.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Rounded.VisibilityOff, contentDescription = null, tint = p.accent, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(s.privateBannerTitle, color = p.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                        }
                        Text(
                            text = s.privateBannerBody,
                            color = p.inkMuted,
                            fontSize = 13.sp,
                            lineHeight = 19.sp,
                        )
                    }
                }
            }

            // Favorites 4-column Grid with Real Favicons + Add Tile
            if (!store.isPrivateMode) {
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        SectionLabel(s.favorites)
                        val favs = store.activeFavorites
                        val rows = buildList<List<FavoriteItem?>> {
                            val itemsWithAdd: List<FavoriteItem?> = favs + null
                            itemsWithAdd.chunked(4).forEach { add(it) }
                        }
                        Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                            rows.forEach { rowItems ->
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    rowItems.forEach { fav ->
                                        if (fav != null) {
                                            Column(
                                                horizontalAlignment = Alignment.CenterHorizontally,
                                                modifier = Modifier
                                                    .weight(1f)
                                                    .clip(RoundedCornerShape(16.dp))
                                                    .combinedClickable(
                                                        onClick = { store.navigate(fav.url) },
                                                        onLongClick = {
                                                            shortcutActionTarget = StartShortcutAction(
                                                                title = fav.title.ifBlank { fav.displayHost },
                                                                url = fav.url,
                                                                removeLabel = s.remove,
                                                                onRemove = { store.removeFavorite(fav.id) },
                                                            )
                                                        },
                                                    )
                                                    .padding(vertical = 8.dp, horizontal = 2.dp),
                                            ) {
                                                Box(
                                                    modifier = Modifier
                                                        .size(54.dp)
                                                        .clip(RoundedCornerShape(16.dp))
                                                        .background(p.card)
                                                        .border(1.dp, p.border, RoundedCornerShape(16.dp)),
                                                    contentAlignment = Alignment.Center,
                                                ) {
                                                    FaviconBadge(
                                                        url = fav.url,
                                                        label = fav.title.ifBlank { fav.displayHost },
                                                        faviconCache = store.faviconCache,
                                                        isPrivateMode = false,
                                                        size = 32.dp,
                                                        cornerRadius = 9.dp,
                                                    )
                                                }
                                                Spacer(Modifier.height(6.dp))
                                                Text(
                                                    text = fav.title.ifBlank { fav.displayHost },
                                                    color = p.ink,
                                                    fontSize = 11.sp,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                    textAlign = TextAlign.Center,
                                                )
                                            }
                                        } else {
                                            Column(
                                                horizontalAlignment = Alignment.CenterHorizontally,
                                                modifier = Modifier
                                                    .weight(1f)
                                                    .clip(RoundedCornerShape(16.dp))
                                                    .clickable { showAddFavDialog = true }
                                                    .padding(vertical = 8.dp, horizontal = 2.dp),
                                            ) {
                                                Box(
                                                    modifier = Modifier
                                                        .size(54.dp)
                                                        .clip(RoundedCornerShape(16.dp))
                                                        .background(p.surface.copy(alpha = 0.65f))
                                                        .border(1.dp, p.border, RoundedCornerShape(16.dp)),
                                                    contentAlignment = Alignment.Center,
                                                ) {
                                                    Icon(
                                                        Icons.Rounded.Add,
                                                        contentDescription = s.addShortcut,
                                                        tint = p.inkMuted,
                                                        modifier = Modifier.size(22.dp),
                                                    )
                                                }
                                                Spacer(Modifier.height(6.dp))
                                                Text(
                                                    text = s.addShortcut,
                                                    color = p.inkMuted,
                                                    fontSize = 11.sp,
                                                    maxLines = 1,
                                                    textAlign = TextAlign.Center,
                                                )
                                            }
                                        }
                                    }
                                    repeat(4 - rowItems.size) {
                                        Spacer(Modifier.weight(1f))
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Pinned Items + Collapsible Bookmark Folders (clean cards, NO bare × button!)
            if (!store.isPrivateMode && (space.pinned.isNotEmpty() || space.folders.isNotEmpty())) {
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        SectionLabel(s.pinned)
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(18.dp))
                                .background(p.card)
                                .border(1.dp, p.border, RoundedCornerShape(18.dp)),
                        ) {
                            space.pinned.forEachIndexed { idx, pin ->
                                PinnedRow(
                                    item = pin,
                                    store = store,
                                    showDivider = idx > 0,
                                    onClick = { pin.url?.let { store.navigate(it) } },
                                    onLongClick = {
                                        val u = pin.url ?: return@PinnedRow
                                        shortcutActionTarget = StartShortcutAction(
                                            title = pin.title.ifBlank { pin.displayHost },
                                            url = u,
                                            removeLabel = s.unpin,
                                            onRemove = { store.removePinned(pin.id) },
                                        )
                                    },
                                )
                            }

                            space.folders.forEachIndexed { fIdx, folder ->
                                if (space.pinned.isNotEmpty() || fIdx > 0) {
                                    Box(Modifier.fillMaxWidth().height(1.dp).background(p.border.copy(alpha = 0.6f)))
                                }
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { store.toggleFolderExpanded(folder.id) }
                                        .padding(horizontal = 14.dp, vertical = 12.dp),
                                ) {
                                    Icon(
                                        imageVector = if (folder.expanded) Icons.Rounded.FolderOpen else Icons.Rounded.Folder,
                                        contentDescription = null,
                                        tint = p.accent,
                                        modifier = Modifier.size(20.dp),
                                    )
                                    Spacer(Modifier.width(12.dp))
                                    Text(
                                        text = folder.name,
                                        color = p.ink,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.Medium,
                                        modifier = Modifier.weight(1f),
                                    )
                                    Text(
                                        text = "${folder.items.size}",
                                        color = p.inkMuted,
                                        fontSize = 12.sp,
                                        modifier = Modifier.padding(end = 4.dp),
                                    )
                                    Icon(
                                        imageVector = if (folder.expanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                                        contentDescription = null,
                                        tint = p.inkMuted,
                                        modifier = Modifier.size(18.dp),
                                    )
                                }
                                AnimatedVisibility(visible = folder.expanded) {
                                    Column(modifier = Modifier.padding(start = 18.dp)) {
                                        folder.items.forEach { item ->
                                            PinnedRow(
                                                item = item,
                                                store = store,
                                                showDivider = true,
                                                onClick = { item.url?.let { store.navigate(it) } },
                                                onLongClick = {
                                                    val u = item.url ?: return@PinnedRow
                                                    shortcutActionTarget = StartShortcutAction(
                                                        title = item.title.ifBlank { item.displayHost },
                                                        url = u,
                                                        removeLabel = s.remove,
                                                        onRemove = { store.removeFolderItem(folder.id, item.id) },
                                                    )
                                                },
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Recent History Strip
            if (!store.isPrivateMode && store.state.history.isNotEmpty()) {
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            SectionLabel(s.continueReading)
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .clickable { store.showHistorySheet = true }
                                    .padding(horizontal = 6.dp, vertical = 2.dp),
                            ) {
                                Icon(Icons.Rounded.History, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(14.dp))
                                Spacer(Modifier.width(4.dp))
                                Text(s.history, color = p.inkMuted, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                            }
                        }
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            items(store.state.history.take(8), key = { it.id }) { entry ->
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier
                                        .width(196.dp)
                                        .clip(RoundedCornerShape(14.dp))
                                        .background(p.card)
                                        .border(1.dp, p.border, RoundedCornerShape(14.dp))
                                        .clickable { store.navigate(entry.url) }
                                        .padding(10.dp),
                                ) {
                                    FaviconBadge(
                                        url = entry.url,
                                        label = entry.title.ifBlank { entry.displayHost },
                                        faviconCache = store.faviconCache,
                                        isPrivateMode = false,
                                        size = 28.dp,
                                        cornerRadius = 8.dp,
                                    )
                                    Spacer(Modifier.width(10.dp))
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = entry.title.ifBlank { entry.displayHost },
                                            color = p.ink,
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.Medium,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Text(
                                            text = entry.displayHost,
                                            color = p.inkMuted,
                                            fontSize = 11.sp,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Minimal Privacy Summary Card (honest engine badge, zero internal jargon)
            item {
                val engineLabel = if (RustCoreBridge.isAvailable) s.engineRust else s.engineBuiltIn
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .background(p.card.copy(alpha = 0.85f))
                        .border(1.dp, p.border, RoundedCornerShape(16.dp))
                        .padding(horizontal = 16.dp, vertical = 14.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(
                            Icons.Rounded.Shield,
                            contentDescription = null,
                            tint = p.accent,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(Modifier.width(10.dp))
                        Column {
                            Text(
                                text = engineLabel,
                                color = p.ink,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text(
                                text = "${store.blockedCount} ${s.blocked.lowercase()} · ${store.strippedParamsCount} ${s.stripped.lowercase()}",
                                color = p.inkMuted,
                                fontSize = 11.sp,
                            )
                        }
                    }
                    Text(
                        text = if (store.state.adblockEnabled) "ON" else "OFF",
                        color = if (store.state.adblockEnabled) p.success else p.inkMuted,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background((if (store.state.adblockEnabled) p.success else p.inkMuted).copy(alpha = 0.14f))
                            .padding(horizontal = 9.dp, vertical = 4.dp),
                    )
                }
            }
        }
    }

    // Long-press Shortcut Action Dialog
    shortcutActionTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { shortcutActionTarget = null },
            containerColor = p.surface,
            title = {
                Text(target.title, color = p.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(target.url, color = p.inkMuted, fontSize = 11.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.height(8.dp))
                    DialogActionRow(Icons.Rounded.OpenInNew, s.openNewTab, p.ink) {
                        store.newTab(target.url, false)
                        shortcutActionTarget = null
                    }
                    DialogActionRow(Icons.Rounded.VisibilityOff, s.openPrivate, p.ink) {
                        store.newTab(target.url, true)
                        shortcutActionTarget = null
                    }
                    DialogActionRow(Icons.Rounded.DeleteOutline, target.removeLabel, p.danger) {
                        target.onRemove()
                        shortcutActionTarget = null
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { shortcutActionTarget = null }) {
                    Text(s.cancel, color = p.inkMuted)
                }
            },
        )
    }

    // Add Favorite Dialog
    if (showAddFavDialog) {
        var favTitle by remember { mutableStateOf("") }
        var favUrl by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { showAddFavDialog = false },
            containerColor = p.surface,
            title = { Text(s.addShortcut, color = p.ink, fontWeight = FontWeight.SemiBold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = favTitle,
                        onValueChange = { favTitle = it },
                        label = { Text("Name") },
                        singleLine = true,
                        colors = dialogFieldColors(),
                    )
                    OutlinedTextField(
                        value = favUrl,
                        onValueChange = { favUrl = it },
                        label = { Text("URL") },
                        placeholder = { Text("https://example.com") },
                        singleLine = true,
                        colors = dialogFieldColors(),
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        if (favUrl.isNotBlank()) store.addFavorite(favTitle, favUrl)
                        showAddFavDialog = false
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                ) { Text(s.save) }
            },
            dismissButton = {
                TextButton(onClick = { showAddFavDialog = false }) { Text(s.cancel, color = p.inkMuted) }
            },
        )
    }

    // New Space Dialog
    if (showNewSpaceDialog) {
        var spaceName by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { showNewSpaceDialog = false },
            containerColor = p.surface,
            title = { Text(s.newSpace, color = p.ink, fontWeight = FontWeight.SemiBold) },
            text = {
                OutlinedTextField(
                    value = spaceName,
                    onValueChange = { spaceName = it },
                    placeholder = { Text("Study, Travel, News...") },
                    singleLine = true,
                    colors = dialogFieldColors(),
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        if (spaceName.isNotBlank()) store.createSpace(spaceName)
                        showNewSpaceDialog = false
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                ) { Text(s.save) }
            },
            dismissButton = {
                TextButton(onClick = { showNewSpaceDialog = false }) { Text(s.cancel, color = p.inkMuted) }
            },
        )
    }
}

@Composable
private fun SectionLabel(text: String) {
    Text(
        text = text.uppercase(),
        color = OmniTheme.palette.inkMuted,
        fontSize = 11.sp,
        fontWeight = FontWeight.Bold,
        letterSpacing = 1.0.sp,
    )
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun PinnedRow(
    item: PinnedItem,
    store: BrowserStore,
    showDivider: Boolean,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
) {
    val p = OmniTheme.palette
    if (showDivider) {
        Box(Modifier.fillMaxWidth().height(1.dp).background(p.border.copy(alpha = 0.6f)))
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .combinedClickable(onClick = onClick, onLongClick = onLongClick)
            .padding(horizontal = 14.dp, vertical = 11.dp),
    ) {
        FaviconBadge(
            url = item.url.orEmpty(),
            label = item.title.ifBlank { item.displayHost },
            faviconCache = store.faviconCache,
            isPrivateMode = false,
            size = 28.dp,
            cornerRadius = 8.dp,
        )
        Spacer(Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = item.title.ifBlank { item.displayHost },
                color = p.ink,
                fontSize = 14.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (item.displayHost.isNotBlank()) {
                Text(
                    text = item.displayHost,
                    color = p.inkMuted,
                    fontSize = 11.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Icon(Icons.Rounded.ChevronRight, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(18.dp))
    }
}

@Composable
private fun DialogActionRow(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    tint: Color,
    onClick: () -> Unit,
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 10.dp),
    ) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(18.dp))
        Spacer(Modifier.width(10.dp))
        Text(label, color = tint, fontSize = 14.sp, fontWeight = FontWeight.Medium)
    }
}

@Composable
private fun dialogFieldColors() = OutlinedTextFieldDefaults.colors(
    focusedContainerColor = OmniTheme.palette.surfaceElevated,
    unfocusedContainerColor = OmniTheme.palette.surfaceElevated,
    focusedBorderColor = OmniTheme.palette.accent,
    unfocusedBorderColor = OmniTheme.palette.border,
    focusedTextColor = OmniTheme.palette.ink,
    unfocusedTextColor = OmniTheme.palette.ink,
    focusedLabelColor = OmniTheme.palette.accent,
    unfocusedLabelColor = OmniTheme.palette.inkMuted,
    cursorColor = OmniTheme.palette.accent,
)
