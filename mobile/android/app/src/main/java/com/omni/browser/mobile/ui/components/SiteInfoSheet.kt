package com.omni.browser.mobile.ui.components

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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.DesktopMac
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.LockOpen
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.BuiltInShields
import com.omni.browser.mobile.ui.i18n.OmniI18n
import com.omni.browser.mobile.ui.theme.OmniTheme

@Composable
fun SiteInfoSheet(store: BrowserStore) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    val tab = store.activeTab
    val currentUrl = store.pageUrl.ifBlank { tab?.url.orEmpty() }
    val host = BuiltInShields.extractHost(currentUrl).ifBlank { tab?.displayHost.orEmpty() }
    val isHttps = currentUrl.startsWith("https://", ignoreCase = true)
    val hasError = tab != null && store.activeTabError?.tabId == tab.id
    val shieldsOn = store.isShieldEnabledForHost(host)
    val blockedHosts = tab?.id?.let { store.tabBlockedHosts[it] }.orEmpty()
    val isDesktop = tab?.id?.let { it in store.desktopModeTabIds } == true

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 18.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        // Host Header + Security Status
        Row(verticalAlignment = Alignment.CenterVertically) {
            FaviconBadge(
                url = currentUrl,
                label = host,
                faviconCache = store.faviconCache,
                isPrivateMode = store.isPrivateMode,
                directBitmap = tab?.id?.let { store.tabFavicons[it] },
                size = 38.dp,
                cornerRadius = 10.dp,
            )
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = host.ifBlank { currentUrl },
                    color = p.ink,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        imageVector = when {
                            hasError -> Icons.Rounded.WarningAmber
                            isHttps -> Icons.Rounded.Lock
                            else -> Icons.Rounded.LockOpen
                        },
                        contentDescription = null,
                        tint = if (isHttps && !hasError) p.success else p.danger,
                        modifier = Modifier.size(13.dp),
                    )
                    Spacer(Modifier.width(4.dp))
                    Text(
                        text = when {
                            hasError -> s.errorTitle
                            isHttps -> s.secureHttps
                            else -> s.notSecureHttp
                        },
                        color = if (isHttps && !hasError) p.success else p.danger,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }
        }

        // Per-Site Shields Toggle Card
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(p.card)
                .border(1.dp, p.border, RoundedCornerShape(14.dp))
                .padding(horizontal = 14.dp, vertical = 12.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                Icon(Icons.Rounded.Shield, contentDescription = null, tint = if (shieldsOn) p.accent else p.inkMuted, modifier = Modifier.size(22.dp))
                Spacer(Modifier.width(10.dp))
                Column {
                    Text(
                        text = if (shieldsOn) s.shieldsOn else s.shieldsOff,
                        color = p.ink,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = "${blockedHosts.size} ${s.blocked.lowercase()}",
                        color = p.inkMuted,
                        fontSize = 11.sp,
                    )
                }
            }
            Switch(
                checked = shieldsOn,
                onCheckedChange = { store.toggleShieldForHost(host) },
            )
        }

        // Blocked Trackers List
        if (blockedHosts.isNotEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(p.card)
                    .border(1.dp, p.border, RoundedCornerShape(14.dp))
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(s.blocked.uppercase(), color = p.inkMuted, fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.8.sp)
                LazyColumn(modifier = Modifier.heightIn(max = 120.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    items(blockedHosts) { blockedHost ->
                        Text(blockedHost, color = p.ink, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }

        // Desktop Toggle + Text Zoom Row
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.Center,
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(12.dp))
                    .background(if (isDesktop) p.accent.copy(alpha = 0.16f) else p.card)
                    .border(1.dp, if (isDesktop) p.accent else p.border, RoundedCornerShape(12.dp))
                    .clickable { store.toggleDesktopMode() }
                    .padding(vertical = 10.dp, horizontal = 8.dp),
            ) {
                Icon(Icons.Rounded.DesktopMac, contentDescription = null, tint = if (isDesktop) p.accent else p.ink, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text(s.desktopSite, color = if (isDesktop) p.accent else p.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(12.dp))
                    .background(p.card)
                    .border(1.dp, p.border, RoundedCornerShape(12.dp))
                    .padding(horizontal = 8.dp, vertical = 6.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(28.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(p.surfaceElevated)
                        .clickable { store.setPageTextZoom(store.state.pageTextZoom - 10) },
                    contentAlignment = Alignment.Center,
                ) { Text("A-", color = p.ink, fontSize = 12.sp, fontWeight = FontWeight.Bold) }
                Text("${store.state.pageTextZoom}%", color = p.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                Box(
                    modifier = Modifier
                        .size(28.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(p.surfaceElevated)
                        .clickable { store.setPageTextZoom(store.state.pageTextZoom + 10) },
                    contentAlignment = Alignment.Center,
                ) { Text("A+", color = p.ink, fontSize = 12.sp, fontWeight = FontWeight.Bold) }
            }
        }

        // Clear Site Data
        OutlinedButton(
            onClick = {
                store.clearSiteCookies()
                store.showSiteInfoSheet = false
            },
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Icon(Icons.Rounded.DeleteOutline, contentDescription = null, tint = p.danger, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(8.dp))
            Text(s.clearSiteData, color = p.danger, fontSize = 13.sp, fontWeight = FontWeight.Medium)
        }
        Spacer(Modifier.height(4.dp))
    }
}
