package com.omni.browser.mobile.ui.components

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.ui.theme.OmniTheme

@Composable
fun BottomChromeBar(
    store: BrowserStore,
    modifier: Modifier = Modifier,
) {
    val p = OmniTheme.palette
    val haptic = LocalHapticFeedback.current
    var dragAccum by remember { mutableFloatStateOf(0f) }
    val activeTab = store.activeTab
    val isStart = activeTab == null || activeTab.isStartPage

    Surface(
        color = p.surface,
        modifier = modifier
            .fillMaxWidth()
            .animateContentSize(),
    ) {
        androidx.compose.foundation.layout.Column {
            HorizontalDivider(color = p.border, thickness = 0.5.dp)

            if (store.isBottomBarCollapsed && !isStart) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(34.dp)
                        .clickable { store.isBottomBarCollapsed = false }
                        .padding(horizontal = 16.dp),
                ) {
                    Icon(
                        imageVector = if (store.isPrivateMode) Icons.Filled.VisibilityOff else Icons.Filled.Lock,
                        contentDescription = null,
                        tint = if (store.isPrivateMode) p.accent else p.success,
                        modifier = Modifier.size(12.dp),
                    )
                    Spacer(Modifier.width(6.dp))
                    Text(
                        text = activeTab?.displayHost ?: "Omni",
                        color = p.inkMuted,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (store.state.adblockEnabled) {
                        Spacer(Modifier.width(6.dp))
                        Box(
                            modifier = Modifier
                                .size(6.dp)
                                .clip(CircleShape)
                                .background(p.shield),
                        )
                    }
                }
            } else {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(60.dp)
                        .padding(horizontal = 4.dp),
                ) {
                    IconButton(
                        onClick = { store.goBack() },
                        enabled = store.canGoBack,
                        modifier = Modifier.size(44.dp),
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = "Back",
                            tint = p.ink,
                            modifier = Modifier
                                .size(20.dp)
                                .alpha(if (store.canGoBack) 1f else 0.32f),
                        )
                    }

                    // Swipeable URL Pill
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .weight(1f)
                            .height(42.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .background(p.surfaceElevated)
                            .border(
                                width = 1.dp,
                                color = if (store.isPrivateMode) p.accent.copy(alpha = 0.45f) else p.border,
                                shape = RoundedCornerShape(12.dp),
                            )
                            .pointerInput(store.activeTabs.size) {
                                detectHorizontalDragGestures(
                                    onDragStart = { dragAccum = 0f },
                                    onDragEnd = {
                                        if (dragAccum < -110f && store.activeTabs.size > 1) {
                                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                            store.switchTab(1)
                                        } else if (dragAccum > 110f && store.activeTabs.size > 1) {
                                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                            store.switchTab(-1)
                                        }
                                        dragAccum = 0f
                                    },
                                    onHorizontalDrag = { _, delta -> dragAccum += delta },
                                )
                            }
                            .clickable { store.openSearchOverlay(prefillCurrentUrl = !isStart) }
                            .padding(start = 10.dp, end = 4.dp),
                    ) {
                        Icon(
                            imageVector = when {
                                isStart -> Icons.Filled.Search
                                store.isPrivateMode -> Icons.Filled.VisibilityOff
                                else -> Icons.Filled.Lock
                            },
                            contentDescription = null,
                            tint = when {
                                isStart -> p.inkMuted
                                store.isPrivateMode -> p.accent
                                else -> p.success
                            },
                            modifier = Modifier.size(15.dp),
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(
                            text = if (isStart) {
                                if (store.isPrivateMode) "Search privately..." else "Search or enter URL"
                            } else {
                                activeTab?.displayHost ?: "Omni Start"
                            },
                            color = if (isStart) p.inkMuted else p.ink,
                            fontSize = 14.sp,
                            fontWeight = if (isStart) FontWeight.Normal else FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        if (store.state.adblockEnabled && !isStart) {
                            Icon(
                                imageVector = Icons.Filled.Shield,
                                contentDescription = "Shields active",
                                tint = p.shield,
                                modifier = Modifier.size(14.dp),
                            )
                            Spacer(Modifier.width(2.dp))
                        }
                        if (!isStart) {
                            IconButton(
                                onClick = { store.reloadOrStop() },
                                modifier = Modifier.size(34.dp),
                            ) {
                                Icon(
                                    imageVector = if (store.isLoading) Icons.Filled.Close else Icons.Filled.Refresh,
                                    contentDescription = if (store.isLoading) "Stop" else "Reload",
                                    tint = p.inkMuted,
                                    modifier = Modifier.size(17.dp),
                                )
                            }
                        }
                    }

                    IconButton(
                        onClick = { store.showAiSheet = true },
                        modifier = Modifier.size(44.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.AutoAwesome,
                            contentDescription = "Omni AI",
                            tint = p.accent,
                            modifier = Modifier.size(20.dp),
                        )
                    }

                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(44.dp)
                            .clickable { store.showDrawer = true },
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .size(24.dp)
                                .border(1.6.dp, p.ink.copy(alpha = 0.85f), RoundedCornerShape(6.dp)),
                        ) {
                            val count = store.activeTabs.size
                            Text(
                                text = if (count > 99) "∞" else "$count",
                                color = p.ink,
                                fontSize = if (count >= 10) 10.sp else 11.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                    }

                    IconButton(
                        onClick = { store.showQuickMenu = true },
                        modifier = Modifier.size(44.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Filled.MoreVert,
                            contentDescription = "Menu",
                            tint = p.ink,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
            }
        }
    }
}
