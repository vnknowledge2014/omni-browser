package com.omni.browser.mobile.ui.components

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.LockOpen
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.BuiltInShields
import com.omni.browser.mobile.core.ToolbarStyle
import com.omni.browser.mobile.ui.i18n.OmniI18n
import com.omni.browser.mobile.ui.theme.OmniTheme

@Composable
fun BottomChromeBar(
    store: BrowserStore,
    modifier: Modifier = Modifier,
) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    val tab = store.activeTab
    val isStartPage = tab == null || tab.isStartPage
    val currentUrl = store.pageUrl.ifBlank { tab?.url.orEmpty() }
    val hasError = tab != null && store.activeTabError?.tabId == tab.id
    val host = remember(currentUrl) { BuiltInShields.extractHost(currentUrl) }
    val isHttps = currentUrl.startsWith("https://", ignoreCase = true)
    val isHttp = currentUrl.startsWith("http://", ignoreCase = true)
    val shieldOn = store.isShieldEnabledForHost(host)

    val displayText = when {
        isStartPage -> if (store.isPrivateMode) s.searchPrivatePlaceholder else s.searchPlaceholder
        host.isNotBlank() -> host
        else -> currentUrl
    }

    val (securityIcon, securityTint) = when {
        isStartPage -> Icons.Rounded.Search to p.accent
        hasError -> Icons.Rounded.WarningAmber to p.danger
        isHttp -> Icons.Rounded.LockOpen to p.danger
        isHttps && !shieldOn -> Icons.Rounded.Shield to p.inkMuted
        isHttps -> Icons.Rounded.Lock to p.success
        else -> Icons.Rounded.Search to p.inkMuted
    }

    var dragAccum by remember { mutableFloatStateOf(0f) }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .background(p.surface)
            .pointerInput(store.activeTabs.size) {
                detectHorizontalDragGestures(
                    onDragStart = { dragAccum = 0f },
                    onHorizontalDrag = { _, delta -> dragAccum += delta },
                    onDragEnd = {
                        if (dragAccum > 100f) store.switchTab(-1)
                        else if (dragAccum < -100f) store.switchTab(1)
                        dragAccum = 0f
                    },
                )
            },
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(1.dp)
                .background(p.border.copy(alpha = 0.85f)),
        )

        AnimatedContent(
            targetState = store.isBottomBarCollapsed && !isStartPage,
            transitionSpec = { fadeIn() togetherWith fadeOut() },
            label = "bottom_bar_collapse",
        ) { collapsed ->
            if (collapsed) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    if (store.isLoading && store.progress in 1..99) {
                        LinearProgressIndicator(
                            progress = { store.progress / 100f },
                            modifier = Modifier.fillMaxWidth().height(2.dp),
                            color = p.accent,
                            trackColor = Color.Transparent,
                        )
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { store.isBottomBarCollapsed = false }
                            .padding(horizontal = 16.dp, vertical = 7.dp),
                        horizontalArrangement = Arrangement.Center,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(securityIcon, contentDescription = null, tint = securityTint, modifier = Modifier.size(13.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(
                            text = displayText,
                            color = p.ink,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            } else if (store.state.toolbarStyle == ToolbarStyle.CLASSIC_NAV && !isStartPage) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    OmniboxPill(
                        store = store,
                        isStartPage = false,
                        displayText = displayText,
                        securityIcon = securityIcon,
                        securityTint = securityTint,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        IconButton(
                            onClick = { store.goBack() },
                            enabled = store.canGoBack,
                            modifier = Modifier.size(40.dp),
                        ) {
                            Icon(
                                Icons.AutoMirrored.Rounded.ArrowBack,
                                contentDescription = s.back,
                                tint = if (store.canGoBack) p.ink else p.inkMuted.copy(alpha = 0.35f),
                                modifier = Modifier.size(20.dp),
                            )
                        }
                        IconButton(
                            onClick = { store.goForward() },
                            enabled = store.canGoForward,
                            modifier = Modifier.size(40.dp),
                        ) {
                            Icon(
                                Icons.AutoMirrored.Rounded.ArrowForward,
                                contentDescription = s.forward,
                                tint = if (store.canGoForward) p.ink else p.inkMuted.copy(alpha = 0.35f),
                                modifier = Modifier.size(20.dp),
                            )
                        }
                        IconButton(
                            onClick = { store.showAiSheet = true },
                            modifier = Modifier.size(40.dp),
                        ) {
                            Icon(
                                Icons.Rounded.AutoAwesome,
                                contentDescription = "Omni AI",
                                tint = p.accent,
                                modifier = Modifier.size(20.dp),
                            )
                        }
                        TabBadgeButton(
                            count = store.activeTabs.size,
                            contentDescription = s.tabs,
                            onClick = { store.openTabSwitcher() },
                        )
                        IconButton(
                            onClick = { store.showQuickMenu = true },
                            modifier = Modifier.size(40.dp),
                        ) {
                            Icon(
                                Icons.Rounded.MoreVert,
                                contentDescription = s.settings,
                                tint = p.ink,
                                modifier = Modifier.size(21.dp),
                            )
                        }
                    }
                }
            } else {
                // Default COMPACT_PILL: maximum width for URL + 3 crisp thumb actions
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 10.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    OmniboxPill(
                        store = store,
                        isStartPage = isStartPage,
                        displayText = displayText,
                        securityIcon = securityIcon,
                        securityTint = securityTint,
                        modifier = Modifier.weight(1f),
                    )
                    Spacer(Modifier.width(4.dp))
                    IconButton(
                        onClick = { store.showAiSheet = true },
                        modifier = Modifier.size(38.dp),
                    ) {
                        Icon(
                            Icons.Rounded.AutoAwesome,
                            contentDescription = "Omni AI",
                            tint = p.accent,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                    TabBadgeButton(
                        count = store.activeTabs.size,
                        contentDescription = s.tabs,
                        onClick = { store.openTabSwitcher() },
                    )
                    IconButton(
                        onClick = { store.showQuickMenu = true },
                        modifier = Modifier.size(38.dp),
                    ) {
                        Icon(
                            Icons.Rounded.MoreVert,
                            contentDescription = s.settings,
                            tint = p.ink,
                            modifier = Modifier.size(21.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun OmniboxPill(
    store: BrowserStore,
    isStartPage: Boolean,
    displayText: String,
    securityIcon: androidx.compose.ui.graphics.vector.ImageVector,
    securityTint: Color,
    modifier: Modifier = Modifier,
) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    val pillShape = RoundedCornerShape(999.dp)
    val tabBlocked = store.activeTabBlockedCount

    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .height(46.dp)
            .clip(pillShape)
            .background(p.surfaceElevated)
            .border(1.dp, p.border, pillShape)
            .clickable { store.openSearchOverlay(prefillCurrentUrl = !isStartPage) }
            .padding(start = 6.dp, end = 6.dp),
    ) {
        // Tappable security / shields pill
        Box(
            modifier = Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(999.dp))
                .clickable {
                    if (isStartPage) store.openSearchOverlay(false)
                    else store.showSiteInfoSheet = true
                },
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = securityIcon,
                contentDescription = if (isStartPage) s.searchPlaceholder else s.secureHttps,
                tint = securityTint,
                modifier = Modifier.size(18.dp),
            )
        }

        Text(
            text = displayText,
            color = if (isStartPage) p.inkMuted else p.ink,
            fontSize = 14.sp,
            fontWeight = if (isStartPage) FontWeight.Normal else FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = 4.dp),
        )

        if (!isStartPage && tabBlocked > 0) {
            Text(
                text = "$tabBlocked",
                color = p.accent,
                fontSize = 10.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(p.accent.copy(alpha = 0.14f))
                    .clickable { store.showSiteInfoSheet = true }
                    .padding(horizontal = 6.dp, vertical = 2.dp),
            )
            Spacer(Modifier.width(2.dp))
        }

        if (!isStartPage) {
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(RoundedCornerShape(999.dp))
                    .clickable { store.reloadOrStop() },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = if (store.isLoading) Icons.Rounded.Close else Icons.Rounded.Refresh,
                    contentDescription = if (store.isLoading) s.stop else s.reload,
                    tint = p.inkMuted,
                    modifier = Modifier.size(18.dp),
                )
            }
        }
    }
}

@Composable
private fun TabBadgeButton(
    count: Int,
    contentDescription: String,
    onClick: () -> Unit,
) {
    val p = OmniTheme.palette
    Box(
        modifier = Modifier
            .size(38.dp)
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .size(21.dp)
                .border(1.8.dp, p.ink, RoundedCornerShape(6.dp)),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = if (count > 99) "99" else "$count",
                color = p.ink,
                fontSize = if (count >= 10) 9.sp else 11.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                modifier = Modifier.padding(0.dp),
            )
        }
    }
}
