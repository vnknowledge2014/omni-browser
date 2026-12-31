package com.omni.browser.mobile.ui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.LocalFireDepartment
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.omni.browser.mobile.R
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.MobileTab
import com.omni.browser.mobile.core.TabMode
import com.omni.browser.mobile.ui.i18n.OmniI18n
import com.omni.browser.mobile.ui.theme.OmniTheme

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TabSwitcherScreen(store: BrowserStore) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    var tabFilter by remember { mutableStateOf("") }
    var showSearch by remember { mutableStateOf(false) }

    val normalCount = store.activeSpace.today.size
    val privateCount = store.privateTabs.size
    val filteredTabs = remember(store.activeTabs, tabFilter) {
        val q = tabFilter.trim().lowercase()
        if (q.isEmpty()) store.activeTabs
        else store.activeTabs.filter {
            it.title.lowercase().contains(q) || it.url.lowercase().contains(q)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(p.bg)
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        // Top Segmented Mode Bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(p.surface)
                    .border(1.dp, p.border, RoundedCornerShape(999.dp))
                    .padding(3.dp),
            ) {
                ModeSegmentButton(
                    label = "${s.tabs} ($normalCount)",
                    selected = !store.isPrivateMode,
                    onClick = { store.togglePrivateMode(false) },
                )
                ModeSegmentButton(
                    label = "${s.privateTabs} ($privateCount)",
                    selected = store.isPrivateMode,
                    onClick = { store.togglePrivateMode(true) },
                )
            }

            IconButton(onClick = {
                showSearch = !showSearch
                if (!showSearch) tabFilter = ""
            }) {
                Icon(
                    imageVector = if (showSearch) Icons.Rounded.Close else Icons.Rounded.Search,
                    contentDescription = "Search tabs",
                    tint = p.ink,
                )
            }
        }

        // Optional Tab Search Field
        if (showSearch || store.activeTabs.size >= 6) {
            OutlinedTextField(
                value = tabFilter,
                onValueChange = { tabFilter = it },
                placeholder = { Text("Filter open tabs...", color = p.inkMuted, fontSize = 13.sp) },
                leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(18.dp)) },
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = p.surface,
                    unfocusedContainerColor = p.surface,
                    focusedBorderColor = p.accent,
                    unfocusedBorderColor = p.border,
                    focusedTextColor = p.ink,
                    unfocusedTextColor = p.ink,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
                    .padding(bottom = 10.dp),
            )
        }

        // Space Switcher Row (Normal mode)
        if (!store.isPrivateMode && store.state.spaces.size > 1) {
            LazyRow(
                contentPadding = PaddingValues(horizontal = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.padding(bottom = 10.dp),
            ) {
                items(store.state.spaces, key = { it.id }) { sp ->
                    val selected = sp.id == store.activeSpace.id
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(if (selected) p.accent.copy(alpha = 0.16f) else p.surface)
                            .border(1.dp, if (selected) p.accent else p.border, RoundedCornerShape(999.dp))
                            .clickable { store.selectSpace(sp.id) }
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        Text(
                            text = "${sp.name} · ${sp.today.size}",
                            color = if (selected) p.accent else p.inkMuted,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }

        // 2-column Live Thumbnail Tab Grid with Swipe-to-Close
        if (filteredTabs.isEmpty()) {
            Box(
                modifier = Modifier.weight(1f).fillMaxWidth(),
                contentAlignment = Alignment.Center,
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(
                        imageVector = if (store.isPrivateMode) Icons.Rounded.VisibilityOff else Icons.Rounded.Shield,
                        contentDescription = null,
                        tint = p.inkMuted,
                        modifier = Modifier.size(36.dp),
                    )
                    Text(
                        text = if (store.isPrivateMode) s.privateBannerTitle else "No open tabs",
                        color = p.inkMuted,
                        fontSize = 14.sp,
                    )
                }
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Fixed(2),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.weight(1f).fillMaxWidth(),
            ) {
                items(filteredTabs, key = { it.id }) { tab ->
                    val isActive = tab.id == store.activeTab?.id
                    val dismissState = rememberSwipeToDismissBoxState(
                        confirmValueChange = { value ->
                            if (value == SwipeToDismissBoxValue.StartToEnd || value == SwipeToDismissBoxValue.EndToStart) {
                                store.closeTab(tab)
                                true
                            } else false
                        },
                    )
                    SwipeToDismissBox(
                        state = dismissState,
                        backgroundContent = {
                            Box(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .clip(RoundedCornerShape(16.dp))
                                    .background(p.danger.copy(alpha = 0.2f)),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(Icons.Rounded.DeleteOutline, contentDescription = null, tint = p.danger)
                            }
                        },
                        content = {
                            TabPreviewCard(
                                tab = tab,
                                isActive = isActive,
                                store = store,
                                onSelect = {
                                    store.selectTab(tab)
                                    store.showDrawer = false
                                },
                                onClose = { store.closeTab(tab) },
                            )
                        },
                    )
                }
            }
        }

        // Bottom Dock
        Box(Modifier.fillMaxWidth().height(1.dp).background(p.border))
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(p.surface)
                .padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(
                onClick = {
                    if (store.isPrivateMode) store.burnPrivateSession()
                    else store.closeAllActiveTabs()
                },
            ) {
                if (store.isPrivateMode) {
                    Icon(Icons.Rounded.LocalFireDepartment, contentDescription = null, tint = p.danger, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                }
                Text(
                    text = if (store.isPrivateMode) s.burnPrivate else s.closeAll,
                    color = p.danger,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }

            Button(
                onClick = {
                    store.newTab("", store.isPrivateMode)
                    store.showDrawer = false
                },
                colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                shape = RoundedCornerShape(999.dp),
                contentPadding = PaddingValues(horizontal = 18.dp, vertical = 9.dp),
            ) {
                Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(4.dp))
                Text(s.newTab, fontSize = 13.sp, fontWeight = FontWeight.Bold)
            }

            TextButton(onClick = { store.showDrawer = false }) {
                Text(s.done, color = p.ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun ModeSegmentButton(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val p = OmniTheme.palette
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(if (selected) p.accent else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 7.dp),
    ) {
        Text(
            text = label,
            color = if (selected) p.accentInk else p.inkMuted,
            fontSize = 12.sp,
            fontWeight = FontWeight.Bold,
        )
    }
}

@Composable
private fun TabPreviewCard(
    tab: MobileTab,
    isActive: Boolean,
    store: BrowserStore,
    onSelect: () -> Unit,
    onClose: () -> Unit,
) {
    val p = OmniTheme.palette
    val thumb = store.tabThumbnails[tab.id]
    val shape = RoundedCornerShape(16.dp)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .aspectRatio(0.76f)
            .clip(shape)
            .background(p.card)
            .border(if (isActive) 2.dp else 1.dp, if (isActive) p.accent else p.border, shape)
            .clickable(onClick = onSelect),
    ) {
        // Card header strip
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .background(p.surfaceElevated)
                .padding(start = 8.dp, end = 2.dp, top = 5.dp, bottom = 5.dp),
        ) {
            if (tab.isStartPage) {
                if (tab.mode == TabMode.PRIVATE) {
                    Icon(
                        imageVector = Icons.Rounded.VisibilityOff,
                        contentDescription = null,
                        tint = p.accent,
                        modifier = Modifier.size(16.dp),
                    )
                } else {
                    Image(
                        painter = painterResource(R.drawable.omni_brand_mark),
                        contentDescription = "Omni Browser",
                        contentScale = ContentScale.Crop,
                        modifier = Modifier
                            .size(18.dp)
                            .clip(RoundedCornerShape(5.dp)),
                    )
                }
            } else {
                FaviconBadge(
                    url = tab.url,
                    label = tab.title.ifBlank { tab.displayHost },
                    faviconCache = store.faviconCache,
                    isPrivateMode = tab.mode == TabMode.PRIVATE,
                    directBitmap = store.tabFavicons[tab.id],
                    size = 18.dp,
                    cornerRadius = 5.dp,
                )
            }
            Spacer(Modifier.width(6.dp))
            Text(
                text = if (tab.isStartPage) tab.displayHost else tab.title.ifBlank { tab.displayHost },
                color = p.ink,
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            IconButton(onClick = onClose, modifier = Modifier.size(26.dp)) {
                Icon(Icons.Rounded.Close, contentDescription = "Close", tint = p.inkMuted, modifier = Modifier.size(14.dp))
            }
        }

        // Live WebView Thumbnail or Styled Placeholder
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .background(p.bg),
            contentAlignment = Alignment.Center,
        ) {
            if (thumb != null) {
                Image(
                    bitmap = thumb.asImageBitmap(),
                    contentDescription = tab.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
            } else if (tab.isStartPage) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (tab.mode == TabMode.PRIVATE) {
                        Icon(
                            imageVector = Icons.Rounded.VisibilityOff,
                            contentDescription = null,
                            tint = p.accent.copy(alpha = 0.7f),
                            modifier = Modifier.size(30.dp),
                        )
                    } else {
                        Image(
                            painter = painterResource(R.drawable.omni_brand_mark),
                            contentDescription = "Omni Browser",
                            contentScale = ContentScale.Crop,
                            modifier = Modifier
                                .size(44.dp)
                                .clip(RoundedCornerShape(12.dp)),
                        )
                    }
                    Text(
                        text = if (tab.mode == TabMode.PRIVATE) "Private" else "Omni Start",
                        color = p.inkMuted,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }
            } else {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.padding(12.dp),
                ) {
                    FaviconBadge(
                        url = tab.url,
                        label = tab.title.ifBlank { tab.displayHost },
                        faviconCache = store.faviconCache,
                        isPrivateMode = tab.mode == TabMode.PRIVATE,
                        directBitmap = store.tabFavicons[tab.id],
                        size = 40.dp,
                        cornerRadius = 11.dp,
                    )
                    Text(
                        text = tab.displayHost,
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
