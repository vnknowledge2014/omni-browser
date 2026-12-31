package com.omni.browser.mobile.ui.components

import android.content.Intent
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.AddToHomeScreen
import androidx.compose.material.icons.rounded.Bookmarks
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DarkMode
import androidx.compose.material.icons.rounded.DesktopMac
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.FindInPage
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.MenuBook
import androidx.compose.material.icons.rounded.PictureAsPdf
import androidx.compose.material.icons.rounded.PushPin
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.StarOutline
import androidx.compose.material.icons.rounded.Translate
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.ui.i18n.OmniI18n
import com.omni.browser.mobile.ui.theme.OmniTheme

private data class MenuGridAction(
    val icon: ImageVector,
    val label: String,
    val active: Boolean = false,
    val enabled: Boolean = true,
    val onClick: () -> Unit,
)

@Composable
fun QuickMenuSheet(
    store: BrowserStore,
    onPrintPage: () -> Unit,
    onAddToHome: () -> Unit,
) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    val ctx = LocalContext.current
    val tab = store.activeTab
    val isWeb = tab != null && !tab.isStartPage
    val isFav = isWeb && store.activeFavorites.any { it.url == tab?.url }
    val isDesktop = tab?.id?.let { it in store.desktopModeTabIds } == true

    val actions = listOf(
        MenuGridAction(Icons.Rounded.Add, s.newTab) {
            store.showQuickMenu = false
            store.newTab("", store.isPrivateMode)
        },
        MenuGridAction(Icons.Rounded.VisibilityOff, s.privateTabs, active = store.isPrivateMode) {
            store.showQuickMenu = false
            store.togglePrivateMode(!store.isPrivateMode)
        },
        MenuGridAction(Icons.Rounded.MenuBook, s.readerMode, enabled = isWeb) {
            store.showQuickMenu = false
            store.openReaderMode()
        },
        MenuGridAction(Icons.Rounded.FindInPage, s.findInPage, enabled = isWeb) {
            store.showQuickMenu = false
            store.openFindInPage()
        },
        MenuGridAction(Icons.Rounded.Translate, s.translate, enabled = isWeb) {
            store.showQuickMenu = false
            store.translateActivePage(if (s.isVi) "vi" else "en")
        },
        MenuGridAction(Icons.Rounded.DesktopMac, s.desktopSite, active = isDesktop, enabled = isWeb) {
            store.showQuickMenu = false
            store.toggleDesktopMode()
        },
        MenuGridAction(Icons.Rounded.Bookmarks, s.bookmarks) {
            store.showQuickMenu = false
            store.showBookmarksSheet = true
        },
        MenuGridAction(Icons.Rounded.History, s.history) {
            store.showQuickMenu = false
            store.showHistorySheet = true
        },
        MenuGridAction(Icons.Rounded.Download, s.downloads) {
            store.showQuickMenu = false
            store.showDownloadsSheet = true
        },
        MenuGridAction(Icons.Rounded.DarkMode, s.forceDark, active = store.state.forceDarkWeb) {
            store.setForceDarkWeb(!store.state.forceDarkWeb)
        },
        MenuGridAction(Icons.Rounded.Shield, s.blockElement, active = store.elementPickerActive, enabled = isWeb) {
            store.showQuickMenu = false
            store.toggleElementPicker()
        },
        MenuGridAction(Icons.Rounded.PushPin, s.pinned, enabled = isWeb) {
            store.showQuickMenu = false
            store.pinCurrent()
        },
        MenuGridAction(Icons.Rounded.PictureAsPdf, s.printPdf, enabled = isWeb) {
            store.showQuickMenu = false
            onPrintPage()
        },
        MenuGridAction(Icons.Rounded.AddToHomeScreen, s.addToHome, enabled = isWeb) {
            store.showQuickMenu = false
            onAddToHome()
        },
        MenuGridAction(Icons.Rounded.QrCodeScanner, s.lanPair) {
            store.showQuickMenu = false
            store.showLanPairing = true
        },
        MenuGridAction(Icons.Rounded.Settings, s.settings) {
            store.showQuickMenu = false
            store.openSettings()
        },
    )

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Page Header
        if (isWeb && tab != null) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(p.card)
                    .border(1.dp, p.border, RoundedCornerShape(14.dp))
                    .clickable {
                        store.showQuickMenu = false
                        store.showSiteInfoSheet = true
                    }
                    .padding(horizontal = 12.dp, vertical = 10.dp),
            ) {
                FaviconBadge(
                    url = tab.url,
                    label = tab.title.ifBlank { tab.displayHost },
                    faviconCache = store.faviconCache,
                    isPrivateMode = store.isPrivateMode,
                    directBitmap = store.tabFavicons[tab.id],
                    size = 32.dp,
                    cornerRadius = 8.dp,
                )
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = store.pageTitle.ifBlank { tab.displayHost },
                        color = p.ink,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = tab.displayHost,
                        color = p.inkMuted,
                        fontSize = 11.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (store.activeTabBlockedCount > 0) {
                    Text(
                        text = "${store.activeTabBlockedCount} blocked",
                        color = p.accent,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(p.accent.copy(alpha = 0.14f))
                            .padding(horizontal = 8.dp, vertical = 3.dp),
                    )
                }
            }
        }

        // 5-Icon Navigation Strip
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(p.card)
                .border(1.dp, p.border, RoundedCornerShape(14.dp))
                .padding(vertical = 8.dp, horizontal = 4.dp),
            horizontalArrangement = Arrangement.SpaceEvenly,
        ) {
            NavIconPill(Icons.AutoMirrored.Rounded.ArrowBack, s.back, enabled = store.canGoBack) {
                store.goBack()
                store.showQuickMenu = false
            }
            NavIconPill(Icons.AutoMirrored.Rounded.ArrowForward, s.forward, enabled = store.canGoForward) {
                store.goForward()
                store.showQuickMenu = false
            }
            NavIconPill(
                icon = if (store.isLoading) Icons.Rounded.Close else Icons.Rounded.Refresh,
                label = if (store.isLoading) s.stop else s.reload,
                enabled = isWeb,
            ) {
                store.reloadOrStop()
                store.showQuickMenu = false
            }
            NavIconPill(Icons.Rounded.Share, s.share, enabled = isWeb) {
                store.showQuickMenu = false
                val u = store.pageUrl.ifBlank { tab?.url.orEmpty() }
                if (u.isNotBlank()) {
                    val share = Intent(Intent.ACTION_SEND).apply {
                        type = "text/plain"
                        putExtra(Intent.EXTRA_TEXT, u)
                    }
                    ctx.startActivity(Intent.createChooser(share, s.share))
                }
            }
            NavIconPill(
                icon = if (isFav) Icons.Rounded.Star else Icons.Rounded.StarOutline,
                label = s.favorite,
                active = isFav,
                enabled = isWeb,
            ) {
                if (isFav) {
                    store.activeFavorites.firstOrNull { it.url == tab?.url }?.let { store.removeFavorite(it.id) }
                } else {
                    store.addFavoriteCurrent()
                }
                store.showQuickMenu = false
            }
        }

        // 4-Column Compact Action Grid
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            actions.chunked(4).forEach { row ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    row.forEach { act ->
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(14.dp))
                                .background(if (act.active) p.accent.copy(alpha = 0.16f) else p.card)
                                .border(1.dp, if (act.active) p.accent else p.border, RoundedCornerShape(14.dp))
                                .clickable(enabled = act.enabled) { act.onClick() }
                                .padding(vertical = 10.dp, horizontal = 4.dp),
                        ) {
                            Icon(
                                imageVector = act.icon,
                                contentDescription = act.label,
                                tint = when {
                                    !act.enabled -> p.inkMuted.copy(alpha = 0.35f)
                                    act.active -> p.accent
                                    else -> p.ink
                                },
                                modifier = Modifier.size(20.dp),
                            )
                            Spacer(Modifier.height(4.dp))
                            Text(
                                text = act.label,
                                color = when {
                                    !act.enabled -> p.inkMuted.copy(alpha = 0.35f)
                                    act.active -> p.accent
                                    else -> p.ink
                                },
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                textAlign = TextAlign.Center,
                            )
                        }
                    }
                    repeat(4 - row.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
        Spacer(Modifier.height(4.dp))
    }
}

@Composable
private fun NavIconPill(
    icon: ImageVector,
    label: String,
    active: Boolean = false,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    val p = OmniTheme.palette
    Box(
        modifier = Modifier
            .size(44.dp)
            .clip(CircleShape)
            .background(if (active) p.accent.copy(alpha = 0.16f) else p.surfaceElevated)
            .clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = label,
            tint = when {
                !enabled -> p.inkMuted.copy(alpha = 0.3f)
                active -> p.accent
                else -> p.ink
            },
            modifier = Modifier.size(20.dp),
        )
    }
}
