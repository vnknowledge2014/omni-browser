package com.omni.browser.mobile.ui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.DeleteSweep
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material.icons.filled.Whatshot
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.ui.theme.OmniTheme

@Composable
fun TabGridSheet(store: BrowserStore) {
    val p = OmniTheme.palette
    var showCreateSpaceDialog by remember { mutableStateOf(false) }
    var newSpaceName by remember { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 16.dp),
    ) {
        // Normal / Private segmented switcher
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(p.surfaceElevated)
                .padding(4.dp),
        ) {
            SegmentButton(
                label = "Tabs (${store.activeSpace.today.size})",
                selected = !store.isPrivateMode,
                onClick = { store.togglePrivateMode(false) },
                modifier = Modifier.weight(1f),
            )
            SegmentButton(
                label = "Private (${store.privateTabs.size})",
                selected = store.isPrivateMode,
                onClick = { store.togglePrivateMode(true) },
                modifier = Modifier.weight(1f),
            )
        }

        Spacer(Modifier.height(12.dp))

        // Spaces row (Normal mode only)
        if (!store.isPrivateMode) {
            LazyRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                items(store.state.spaces) { sp ->
                    val selected = sp.id == store.activeSpace.id
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(10.dp))
                            .background(if (selected) p.accent else p.card)
                            .border(1.dp, if (selected) p.accent else p.border, RoundedCornerShape(10.dp))
                            .clickable { store.selectSpace(sp.id) }
                            .padding(horizontal = 14.dp, vertical = 8.dp),
                    ) {
                        Text(
                            text = sp.name,
                            color = if (selected) p.accentInk else p.ink,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
                item {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .clip(RoundedCornerShape(10.dp))
                            .background(p.card)
                            .border(1.dp, p.border, RoundedCornerShape(10.dp))
                            .clickable { showCreateSpaceDialog = true }
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Filled.Add, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(4.dp))
                            Text("Space", color = p.inkMuted, fontSize = 13.sp)
                        }
                    }
                }
            }
            Spacer(Modifier.height(14.dp))
        }

        // 2-column visual Tab Grid
        if (store.activeTabs.isEmpty()) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(160.dp),
            ) {
                Text(
                    text = if (store.isPrivateMode) "No private tabs open" else "No tabs open in ${store.activeSpace.name}",
                    color = p.inkMuted,
                    fontSize = 14.sp,
                )
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Fixed(2),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .height((minOf(((store.activeTabs.size + 1) / 2) * 132, 420)).dp),
            ) {
                items(store.activeTabs, key = { it.id }) { tab ->
                    val isActive = tab.id == store.activeTab?.id
                    val favicon = store.tabFavicons[tab.id]
                    Column(
                        modifier = Modifier
                            .clip(RoundedCornerShape(14.dp))
                            .background(p.card)
                            .border(
                                width = if (isActive) 2.dp else 1.dp,
                                color = if (isActive) p.accent else p.border,
                                shape = RoundedCornerShape(14.dp),
                            )
                            .clickable {
                                store.selectTab(tab)
                                store.showDrawer = false
                            }
                            .padding(12.dp)
                            .height(98.dp),
                        verticalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            if (favicon != null) {
                                Image(
                                    bitmap = favicon.asImageBitmap(),
                                    contentDescription = null,
                                    modifier = Modifier
                                        .size(22.dp)
                                        .clip(RoundedCornerShape(6.dp)),
                                )
                            } else {
                                Box(
                                    contentAlignment = Alignment.Center,
                                    modifier = Modifier
                                        .size(22.dp)
                                        .clip(RoundedCornerShape(6.dp))
                                        .background(p.surfaceElevated),
                                ) {
                                    if (store.isPrivateMode) {
                                        Icon(Icons.Filled.VisibilityOff, contentDescription = null, tint = p.accent, modifier = Modifier.size(13.dp))
                                    } else {
                                        Text(
                                            text = tab.displayHost.take(1).uppercase(),
                                            color = p.ink,
                                            fontSize = 11.sp,
                                            fontWeight = FontWeight.Bold,
                                        )
                                    }
                                }
                            }
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = tab.displayHost,
                                color = p.inkMuted,
                                fontSize = 11.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            IconButton(
                                onClick = { store.closeTab(tab) },
                                modifier = Modifier.size(24.dp),
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.Close,
                                    contentDescription = "Close tab",
                                    tint = p.inkMuted,
                                    modifier = Modifier.size(15.dp),
                                )
                            }
                        }

                        Text(
                            text = if (tab.isStartPage) "Start Page" else tab.title.ifBlank { tab.displayHost },
                            color = p.ink,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            lineHeight = 17.sp,
                        )
                    }
                }
            }
        }

        Spacer(Modifier.height(12.dp))
        HorizontalDivider(color = p.border, thickness = 0.5.dp)
        Spacer(Modifier.height(10.dp))

        // Sticky bottom action dock
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 14.dp),
        ) {
            if (store.isPrivateMode) {
                OutlinedButton(
                    onClick = {
                        store.burnPrivateSession()
                        store.showDrawer = false
                    },
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(Icons.Filled.Whatshot, contentDescription = null, tint = p.danger, modifier = Modifier.size(17.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("Burn", color = p.danger, fontWeight = FontWeight.SemiBold)
                }
            } else {
                OutlinedButton(
                    onClick = { store.closeAllActiveTabs() },
                    enabled = store.activeTabs.isNotEmpty(),
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(Icons.Filled.DeleteSweep, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(17.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("Close All", color = p.inkMuted)
                }
            }
            Button(
                onClick = {
                    store.newTab("", store.isPrivateMode)
                    store.showDrawer = false
                },
                colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.weight(1.3f),
            ) {
                Icon(Icons.Filled.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text("New Tab", fontWeight = FontWeight.SemiBold)
            }
        }
    }

    if (showCreateSpaceDialog) {
        AlertDialog(
            onDismissRequest = { showCreateSpaceDialog = false },
            containerColor = p.surface,
            title = { Text("Create Space", color = p.ink) },
            text = {
                OutlinedTextField(
                    value = newSpaceName,
                    onValueChange = { newSpaceName = it },
                    placeholder = { Text("Work, Research, Reading...") },
                    singleLine = true,
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        store.createSpace(newSpaceName)
                        newSpaceName = ""
                        showCreateSpaceDialog = false
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                ) { Text("Create") }
            },
            dismissButton = {
                TextButton(onClick = { showCreateSpaceDialog = false }) { Text("Cancel", color = p.inkMuted) }
            },
        )
    }
}

@Composable
private fun SegmentButton(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = OmniTheme.palette
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .clip(RoundedCornerShape(9.dp))
            .background(if (selected) p.card else androidx.compose.ui.graphics.Color.Transparent)
            .clickable(onClick = onClick)
            .padding(vertical = 9.dp),
    ) {
        Text(
            text = label,
            color = if (selected) p.ink else p.inkMuted,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
        )
    }
}
