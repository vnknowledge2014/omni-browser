package com.omni.browser.mobile.ui.components

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.DesktopWindows
import androidx.compose.material.icons.filled.FindInPage
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.MenuBook
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.ui.theme.OmniTheme

@Composable
fun QuickMenuSheet(store: BrowserStore) {
    val p = OmniTheme.palette
    val ctx = LocalContext.current
    val tab = store.activeTab
    val isWeb = tab != null && !tab.isStartPage
    val isDesktop = tab != null && tab.id in store.desktopModeTabIds

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 16.dp, vertical = 6.dp),
    ) {
        // Top 5-icon browser action strip
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(p.card)
                .border(1.dp, p.border, RoundedCornerShape(14.dp))
                .padding(vertical = 8.dp),
            horizontalArrangement = Arrangement.SpaceEvenly,
        ) {
            StripAction(
                icon = Icons.AutoMirrored.Filled.ArrowForward,
                label = "Forward",
                enabled = store.canGoForward,
                onClick = {
                    store.showQuickMenu = false
                    store.goForward()
                },
            )
            StripAction(
                icon = Icons.Filled.Refresh,
                label = if (store.isLoading) "Stop" else "Reload",
                enabled = isWeb,
                onClick = {
                    store.showQuickMenu = false
                    store.reloadOrStop()
                },
            )
            StripAction(
                icon = Icons.Filled.Share,
                label = "Share",
                enabled = isWeb,
                onClick = {
                    store.showQuickMenu = false
                    val url = tab?.url ?: return@StripAction
                    val intent = Intent(Intent.ACTION_SEND).apply {
                        type = "text/plain"
                        putExtra(Intent.EXTRA_TEXT, url)
                        putExtra(Intent.EXTRA_SUBJECT, tab.title)
                    }
                    ctx.startActivity(Intent.createChooser(intent, "Share link"))
                },
            )
            StripAction(
                icon = Icons.Filled.ContentCopy,
                label = "Copy",
                enabled = isWeb,
                onClick = {
                    store.showQuickMenu = false
                    val url = tab?.url ?: return@StripAction
                    val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    cm.setPrimaryClip(ClipData.newPlainText("url", url))
                    store.toast("Copied link")
                },
            )
            StripAction(
                icon = Icons.Filled.Star,
                label = "Favorite",
                enabled = isWeb && !store.isPrivateMode,
                onClick = {
                    store.showQuickMenu = false
                    store.addFavoriteCurrent()
                },
            )
        }

        Spacer(Modifier.height(14.dp))

        // 2-column action grid
        val actions = listOf(
            MenuAction(
                title = "Reader Mode",
                subtitle = "Clean article view",
                icon = Icons.Filled.MenuBook,
                enabled = isWeb,
                onClick = { store.showQuickMenu = false; store.openReaderMode() },
            ),
            MenuAction(
                title = if (isDesktop) "Desktop: ON" else "Desktop Site",
                subtitle = if (isDesktop) "Tap for mobile UA" else "Request desktop UA",
                icon = Icons.Filled.DesktopWindows,
                enabled = isWeb,
                tint = if (isDesktop) p.accent else p.ink,
                onClick = { store.showQuickMenu = false; store.toggleDesktopMode() },
            ),
            MenuAction(
                title = "Find in Page",
                subtitle = "Search text on page",
                icon = Icons.Filled.FindInPage,
                enabled = isWeb,
                onClick = { store.showQuickMenu = false; store.openFindInPage() },
            ),
            MenuAction(
                title = "Pin to Space",
                subtitle = store.activeSpace.name,
                icon = Icons.Filled.PushPin,
                enabled = isWeb && !store.isPrivateMode,
                onClick = { store.showQuickMenu = false; store.pinCurrent() },
            ),
            MenuAction(
                title = "Block Element",
                subtitle = "${store.blockedCount} blocked",
                icon = Icons.Filled.Shield,
                enabled = isWeb,
                tint = p.shield,
                onClick = { store.showQuickMenu = false; store.toggleElementPicker() },
            ),
            MenuAction(
                title = "History",
                subtitle = "${store.state.history.size} visited",
                icon = Icons.Filled.History,
                enabled = true,
                onClick = { store.showQuickMenu = false; store.showHistorySheet = true },
            ),
            MenuAction(
                title = "LAN PQC Pair",
                subtitle = if (store.gapPeers.isEmpty()) "Scan desktop QR" else "${store.gapPeers.size} peer linked",
                icon = Icons.Filled.QrCodeScanner,
                enabled = true,
                tint = if (store.gapPeers.isNotEmpty()) p.success else p.ink,
                onClick = { store.showQuickMenu = false; store.showLanPairing = true },
            ),
            MenuAction(
                title = "Settings",
                subtitle = "Theme, Search, Sync",
                icon = Icons.Filled.Settings,
                enabled = true,
                onClick = { store.showQuickMenu = false; store.showSettings = true },
            ),
        )

        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            actions.chunked(2).forEach { pair ->
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    pair.forEach { act ->
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(12.dp))
                                .background(p.card)
                                .border(1.dp, p.border, RoundedCornerShape(12.dp))
                                .alpha(if (act.enabled) 1f else 0.42f)
                                .clickable(enabled = act.enabled, onClick = act.onClick)
                                .padding(horizontal = 12.dp, vertical = 12.dp),
                        ) {
                            Icon(
                                imageVector = act.icon,
                                contentDescription = null,
                                tint = act.tint ?: p.ink,
                                modifier = Modifier.size(19.dp),
                            )
                            Spacer(Modifier.width(10.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = act.title,
                                    color = p.ink,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = act.subtitle,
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

        Spacer(Modifier.height(14.dp))
        HorizontalDivider(color = p.border, thickness = 0.5.dp)
        Spacer(Modifier.height(8.dp))
    }
}

private data class MenuAction(
    val title: String,
    val subtitle: String,
    val icon: ImageVector,
    val enabled: Boolean,
    val tint: Color? = null,
    val onClick: () -> Unit,
)

@Composable
private fun StripAction(
    icon: ImageVector,
    label: String,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val p = OmniTheme.palette
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .alpha(if (enabled) 1f else 0.35f)
            .clip(RoundedCornerShape(10.dp))
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 6.dp),
    ) {
        Icon(imageVector = icon, contentDescription = label, tint = p.ink, modifier = Modifier.size(20.dp))
        Spacer(Modifier.height(4.dp))
        Text(text = label, color = p.inkMuted, fontSize = 11.sp)
    }
}
