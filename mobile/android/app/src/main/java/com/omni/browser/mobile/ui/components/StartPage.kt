package com.omni.browser.mobile.ui.components

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material.icons.filled.Whatshot
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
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
import com.omni.browser.mobile.ui.theme.OmniTheme

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun StartPage(
    store: BrowserStore,
    modifier: Modifier = Modifier,
) {
    val p = OmniTheme.palette

    Column(
        modifier = modifier
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 20.dp),
    ) {
        // Space header + QR LAN pairing status
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = if (store.isPrivateMode) "Private" else store.activeSpace.name,
                    color = p.ink,
                    fontSize = 30.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = (-0.5).sp,
                )
                Text(
                    text = if (store.isPrivateMode) "RAM-only session · Zero history saved" else "Omni Browser · GAP v2.2.0",
                    color = p.inkMuted,
                    fontSize = 12.sp,
                )
            }
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(44.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(p.card)
                    .border(1.dp, if (store.gapPeers.isNotEmpty()) p.success.copy(alpha = 0.5f) else p.border, RoundedCornerShape(12.dp))
                    .clickable { store.showLanPairing = true },
            ) {
                Icon(
                    imageVector = Icons.Filled.QrCodeScanner,
                    contentDescription = "LAN PQC Pairing",
                    tint = if (store.gapPeers.isNotEmpty()) p.success else p.ink,
                    modifier = Modifier.size(20.dp),
                )
            }
        }

        Spacer(Modifier.height(18.dp))

        // Tactile Search trigger pill -> opens instant focused SearchOverlay
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .height(52.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(p.card)
                .border(1.dp, p.border, RoundedCornerShape(14.dp))
                .clickable { store.openSearchOverlay(prefillCurrentUrl = false) }
                .padding(horizontal = 16.dp),
        ) {
            Icon(Icons.Filled.Search, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(12.dp))
            Text(
                text = if (store.isPrivateMode) "Search privately or enter URL" else "Search ${store.state.searchEngine.label} or enter URL",
                color = p.inkMuted,
                fontSize = 15.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }

        Spacer(Modifier.height(24.dp))

        if (!store.isPrivateMode) {
            // Responsive 4-column Favorites grid (no fixed height clipping)
            if (store.activeFavorites.isNotEmpty()) {
                Text(
                    text = "Favorites",
                    color = p.inkMuted,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Spacer(Modifier.height(10.dp))
                val rows = store.activeFavorites.take(8).chunked(4)
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    rows.forEach { rowItems ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            rowItems.forEach { fav ->
                                Column(
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    modifier = Modifier
                                        .weight(1f)
                                        .clip(RoundedCornerShape(12.dp))
                                        .combinedClickable(
                                            onClick = { store.navigate(fav.url) },
                                            onLongClick = { store.removeFavorite(fav.id) },
                                        )
                                        .padding(vertical = 4.dp),
                                ) {
                                    Box(
                                        contentAlignment = Alignment.Center,
                                        modifier = Modifier
                                            .size(56.dp)
                                            .clip(RoundedCornerShape(14.dp))
                                            .background(p.card)
                                            .border(1.dp, p.border, RoundedCornerShape(14.dp)),
                                    ) {
                                        Text(
                                            text = fav.title.take(1).uppercase(),
                                            color = p.ink,
                                            fontSize = 20.sp,
                                            fontWeight = FontWeight.Bold,
                                        )
                                    }
                                    Spacer(Modifier.height(6.dp))
                                    Text(
                                        text = fav.title,
                                        color = p.ink,
                                        fontSize = 11.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            repeat(4 - rowItems.size) {
                                Spacer(Modifier.weight(1f))
                            }
                        }
                    }
                }
                Spacer(Modifier.height(22.dp))
            }

            // Pinned items for active Space
            if (store.activeSpace.pinned.isNotEmpty()) {
                Text(
                    text = "Pinned · ${store.activeSpace.name}",
                    color = p.inkMuted,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Spacer(Modifier.height(10.dp))
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    store.activeSpace.pinned.forEach { pin ->
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(14.dp))
                                .background(p.card)
                                .border(1.dp, p.border, RoundedCornerShape(14.dp))
                                .clickable { pin.url?.let(store::navigate) }
                                .padding(start = 14.dp, top = 10.dp, bottom = 10.dp, end = 4.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Filled.PushPin,
                                contentDescription = null,
                                tint = p.shield,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(Modifier.width(12.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = pin.title,
                                    color = p.ink,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                if (pin.displayHost.isNotBlank()) {
                                    Text(
                                        text = pin.displayHost,
                                        color = p.inkMuted,
                                        fontSize = 11.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            IconButton(
                                onClick = { store.removePinned(pin.id) },
                                modifier = Modifier.size(36.dp),
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.Close,
                                    contentDescription = "Unpin",
                                    tint = p.inkMuted,
                                    modifier = Modifier.size(15.dp),
                                )
                            }
                        }
                    }
                }
                Spacer(Modifier.height(22.dp))
            }
        } else {
            // Calm Private Mode panel
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(18.dp))
                    .background(p.card)
                    .border(1.dp, p.border, RoundedCornerShape(18.dp))
                    .padding(vertical = 28.dp, horizontal = 20.dp),
            ) {
                Icon(
                    imageVector = Icons.Filled.VisibilityOff,
                    contentDescription = null,
                    tint = p.accent,
                    modifier = Modifier.size(36.dp),
                )
                Spacer(Modifier.height(12.dp))
                Text(
                    text = "You're browsing privately",
                    color = p.ink,
                    fontSize = 17.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    text = "No history, cookies, or site storage are persisted after Burn.",
                    color = p.inkMuted,
                    fontSize = 13.sp,
                )
                Spacer(Modifier.height(16.dp))
                Button(
                    onClick = { store.burnPrivateSession() },
                    colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                    shape = RoundedCornerShape(12.dp),
                ) {
                    Icon(Icons.Filled.Whatshot, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("Burn Private Session", fontWeight = FontWeight.SemiBold)
                }
            }
            Spacer(Modifier.height(22.dp))
        }

        // Compact 3-metric Shield & GAP Telemetry card
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(p.card)
                .border(1.dp, p.border, RoundedCornerShape(14.dp))
                .padding(vertical = 14.dp, horizontal = 12.dp),
            horizontalArrangement = Arrangement.SpaceEvenly,
        ) {
            MetricCell(label = "Blocked", value = "${store.blockedCount}", dotColor = p.shield)
            MetricCell(label = "Stripped", value = "${store.strippedParamsCount}", dotColor = p.accent)
            MetricCell(
                label = "PQC Peers",
                value = if (store.gapPeers.isEmpty()) "0" else "${store.gapPeers.size}",
                dotColor = p.success,
            )
        }

        Spacer(Modifier.height(24.dp))
    }
}

@Composable
private fun MetricCell(label: String, value: String, dotColor: androidx.compose.ui.graphics.Color) {
    val p = OmniTheme.palette
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(text = value, color = p.ink, fontSize = 18.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(2.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(dotColor))
            Spacer(Modifier.width(5.dp))
            Text(text = label, color = p.inkMuted, fontSize = 11.sp)
        }
    }
}
