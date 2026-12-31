package com.omni.browser.mobile.ui.components

import android.app.DownloadManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.CreateNewFolder
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.OpenInNew
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Tab
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.BuiltInShields
import com.omni.browser.mobile.core.LinkContextTarget
import com.omni.browser.mobile.ui.i18n.OmniI18n
import com.omni.browser.mobile.ui.theme.OmniTheme
import java.util.Calendar

@Composable
private fun sheetFieldColors() = OutlinedTextFieldDefaults.colors(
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

@Composable
fun BookmarksSheet(store: BrowserStore) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    val space = store.activeSpace
    var showNewFolder by remember { mutableStateOf(false) }
    val isWeb = store.activeTab != null && !store.activeTab!!.isStartPage

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(s.bookmarks, color = p.ink, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                IconButton(onClick = { showNewFolder = true }) {
                    Icon(Icons.Rounded.CreateNewFolder, contentDescription = "New Folder", tint = p.accent)
                }
                if (isWeb) {
                    IconButton(onClick = { store.pinCurrent() }) {
                        Icon(Icons.Rounded.Add, contentDescription = "Pin current", tint = p.ink)
                    }
                }
            }
        }

        LazyColumn(modifier = Modifier.heightIn(max = 420.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (store.activeFavorites.isNotEmpty()) {
                item { Text(s.favorites.uppercase(), color = p.inkMuted, fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.8.sp) }
                items(store.activeFavorites, key = { it.id }) { fav ->
                    SheetLinkRow(store, fav.title.ifBlank { fav.displayHost }, fav.url, fav.displayHost, onDelete = { store.removeFavorite(fav.id) }) {
                        store.showBookmarksSheet = false
                        store.navigate(fav.url)
                    }
                }
            }

            if (space.pinned.isNotEmpty()) {
                item {
                    Spacer(Modifier.height(4.dp))
                    Text(s.pinned.uppercase(), color = p.inkMuted, fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.8.sp)
                }
                items(space.pinned, key = { it.id }) { pin ->
                    val u = pin.url.orEmpty()
                    SheetLinkRow(store, pin.title.ifBlank { pin.displayHost }, u, pin.displayHost, onDelete = { store.removePinned(pin.id) }) {
                        if (u.isNotBlank()) {
                            store.showBookmarksSheet = false
                            store.navigate(u)
                        }
                    }
                }
            }

            space.folders.forEach { folder ->
                item(key = "hdr-${folder.id}") {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 6.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(p.surfaceElevated)
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                    ) {
                        Icon(Icons.Rounded.Folder, contentDescription = null, tint = p.accent, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(folder.name, color = p.ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                        if (isWeb) {
                            IconButton(onClick = { store.addCurrentToFolder(folder.id) }, modifier = Modifier.size(28.dp)) {
                                Icon(Icons.Rounded.Add, contentDescription = "Save here", tint = p.accent, modifier = Modifier.size(16.dp))
                            }
                        }
                        IconButton(onClick = { store.deleteBookmarkFolder(folder.id) }, modifier = Modifier.size(28.dp)) {
                            Icon(Icons.Rounded.DeleteOutline, contentDescription = "Delete folder", tint = p.inkMuted, modifier = Modifier.size(16.dp))
                        }
                    }
                }
                items(folder.items, key = { "${folder.id}-${it.id}" }) { item ->
                    val u = item.url.orEmpty()
                    Box(modifier = Modifier.padding(start = 12.dp)) {
                        SheetLinkRow(store, item.title.ifBlank { item.displayHost }, u, item.displayHost, onDelete = { store.removeFolderItem(folder.id, item.id) }) {
                            if (u.isNotBlank()) {
                                store.showBookmarksSheet = false
                                store.navigate(u)
                            }
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(6.dp))
    }

    if (showNewFolder) {
        var name by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { showNewFolder = false },
            containerColor = p.surface,
            title = { Text("New Folder", color = p.ink) },
            text = {
                OutlinedTextField(value = name, onValueChange = { name = it }, placeholder = { Text("Reading, Dev, News...") }, singleLine = true, colors = sheetFieldColors())
            },
            confirmButton = {
                Button(
                    onClick = {
                        store.createBookmarkFolder(name)
                        showNewFolder = false
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                ) { Text(s.save) }
            },
            dismissButton = { TextButton(onClick = { showNewFolder = false }) { Text(s.cancel, color = p.inkMuted) } },
        )
    }
}

@Composable
fun HistorySheet(store: BrowserStore) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    var filter by remember { mutableStateOf("") }

    val startOfToday = remember {
        Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, 0)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis
    }
    val startOfYesterday = startOfToday - 86_400_000L

    val grouped = remember(store.state.history, filter) {
        val q = filter.trim().lowercase()
        val list = if (q.isEmpty()) store.state.history else store.state.history.filter {
            it.title.lowercase().contains(q) || it.url.lowercase().contains(q)
        }
        val today = list.filter { it.visitedAt >= startOfToday }
        val yesterday = list.filter { it.visitedAt in startOfYesterday until startOfToday }
        val earlier = list.filter { it.visitedAt < startOfYesterday }
        buildList {
            if (today.isNotEmpty()) add(s.today to today)
            if (yesterday.isNotEmpty()) add(s.yesterday to yesterday)
            if (earlier.isNotEmpty()) add(s.earlier to earlier)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.History, contentDescription = null, tint = p.accent, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(8.dp))
                Text(s.history, color = p.ink, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            }
            if (store.state.history.isNotEmpty()) {
                TextButton(onClick = { store.clearHistory() }) {
                    Text(s.clearAll, color = p.danger, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }

        OutlinedTextField(
            value = filter,
            onValueChange = { filter = it },
            placeholder = { Text("Filter history...", fontSize = 13.sp) },
            leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(18.dp)) },
            singleLine = true,
            shape = RoundedCornerShape(12.dp),
            colors = sheetFieldColors(),
            modifier = Modifier.fillMaxWidth(),
        )

        if (grouped.isEmpty()) {
            Box(modifier = Modifier.fillMaxWidth().padding(vertical = 32.dp), contentAlignment = Alignment.Center) {
                Text("No history yet.", color = p.inkMuted, fontSize = 13.sp)
            }
        } else {
            LazyColumn(modifier = Modifier.heightIn(max = 380.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                grouped.forEach { (section, entries) ->
                    item(key = "sec-$section") {
                        Text(
                            text = section.uppercase(),
                            color = p.inkMuted,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 0.9.sp,
                            modifier = Modifier.padding(top = 6.dp, bottom = 2.dp),
                        )
                    }
                    items(entries, key = { it.id }) { entry ->
                        SheetLinkRow(
                            store = store,
                            title = entry.title.ifBlank { entry.displayHost },
                            url = entry.url,
                            subtitle = entry.displayHost,
                            onDelete = { store.deleteHistoryEntry(entry.id) },
                        ) {
                            store.showHistorySheet = false
                            store.navigate(entry.url)
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(6.dp))
    }
}

@Composable
fun DownloadsSheet(store: BrowserStore) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    val ctx = LocalContext.current

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.Download, contentDescription = null, tint = p.accent, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(8.dp))
                Text(s.downloads, color = p.ink, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            }
            TextButton(onClick = {
                runCatching {
                    ctx.startActivity(Intent(DownloadManager.ACTION_VIEW_DOWNLOADS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
            }) { Text("Files", color = p.accent, fontSize = 12.sp, fontWeight = FontWeight.SemiBold) }
        }

        if (store.state.downloads.isEmpty()) {
            Box(modifier = Modifier.fillMaxWidth().padding(vertical = 32.dp), contentAlignment = Alignment.Center) {
                Text("No downloads yet.", color = p.inkMuted, fontSize = 13.sp)
            }
        } else {
            LazyColumn(modifier = Modifier.heightIn(max = 360.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                items(store.state.downloads, key = { it.id }) { dl ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(p.card)
                            .border(1.dp, p.border, RoundedCornerShape(12.dp))
                            .clickable {
                                runCatching {
                                    ctx.startActivity(Intent(DownloadManager.ACTION_VIEW_DOWNLOADS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                                }
                            }
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                    ) {
                        Icon(Icons.Rounded.Download, contentDescription = null, tint = p.accent, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(10.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(dl.fileName, color = p.ink, fontSize = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(dl.displayHost, color = p.inkMuted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        IconButton(onClick = { store.removeDownload(dl.id) }, modifier = Modifier.size(30.dp)) {
                            Icon(Icons.Rounded.DeleteOutline, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(16.dp))
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(6.dp))
    }
}

@Composable
fun OmniAISheet(store: BrowserStore) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    val ctx = LocalContext.current
    var question by remember { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .imePadding()
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text("Omni AI", color = p.ink, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                Text(store.state.aiConfig.provider.label, color = p.accent, fontSize = 11.sp, fontWeight = FontWeight.Medium)
            }
            if (store.aiMessages.isNotEmpty()) {
                IconButton(onClick = { store.aiMessages.clear() }) {
                    Icon(Icons.Rounded.DeleteSweep, contentDescription = "Clear", tint = p.inkMuted)
                }
            }
        }

        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            item {
                QuickAiChip(s.summarize) { store.sendAiMessage("summarize", s.summarize, "") }
            }
            item {
                QuickAiChip(s.keyPoints) { store.sendAiMessage("keypoints", s.keyPoints, "") }
            }
            item {
                QuickAiChip(s.translate) { store.sendAiMessage("translate", s.translate, if (s.isVi) "Translate to Vietnamese" else "Translate to English") }
            }
        }

        LazyColumn(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 120.dp, max = 320.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (store.aiMessages.isEmpty()) {
                item {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(p.card)
                            .border(1.dp, p.border, RoundedCornerShape(14.dp))
                            .padding(16.dp),
                    ) {
                        Text(
                            text = if (s.isVi) "Hỏi bất cứ điều gì về trang hiện tại hoặc bấm Tóm tắt ở trên."
                            else "Ask anything about the current page or tap Summarize above.",
                            color = p.inkMuted,
                            fontSize = 13.sp,
                        )
                    }
                }
            }
            items(store.aiMessages) { msg ->
                val isUser = msg.role == "user"
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(if (isUser) p.accent.copy(alpha = 0.14f) else p.card)
                        .border(1.dp, if (isUser) p.accent.copy(alpha = 0.4f) else p.border, RoundedCornerShape(14.dp))
                        .padding(12.dp),
                ) {
                    Text(msg.content, color = p.ink, fontSize = 13.sp, lineHeight = 19.sp)
                    if (!isUser && msg.routeLabel.isNotBlank()) {
                        Spacer(Modifier.height(6.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(msg.routeLabel, color = p.inkMuted, fontSize = 10.sp)
                            IconButton(
                                onClick = {
                                    val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                    cm.setPrimaryClip(ClipData.newPlainText("Omni AI", msg.content))
                                    store.toast(s.copiedLink)
                                },
                                modifier = Modifier.size(26.dp),
                            ) {
                                Icon(Icons.Rounded.ContentCopy, contentDescription = s.copyLink, tint = p.inkMuted, modifier = Modifier.size(14.dp))
                            }
                        }
                    }
                }
            }
            if (store.isAiThinking) {
                item {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(4.dp)) {
                        CircularProgressIndicator(modifier = Modifier.size(16.dp), color = p.accent, strokeWidth = 2.dp)
                        Text("Thinking...", color = p.inkMuted, fontSize = 12.sp)
                    }
                }
            }
        }

        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = question,
                onValueChange = { question = it },
                placeholder = { Text(s.askPlaceholder, fontSize = 13.sp) },
                singleLine = true,
                shape = RoundedCornerShape(999.dp),
                colors = sheetFieldColors(),
                modifier = Modifier.weight(1f),
            )
            Button(
                onClick = {
                    val q = question.trim()
                    if (q.isNotEmpty()) {
                        question = ""
                        store.sendAiMessage("ask", q, q)
                    }
                },
                enabled = !store.isAiThinking && question.isNotBlank(),
                colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                shape = RoundedCornerShape(999.dp),
            ) { Text(s.send, fontWeight = FontWeight.SemiBold) }
        }
        Spacer(Modifier.height(4.dp))
    }
}

@Composable
private fun QuickAiChip(label: String, onClick: () -> Unit) {
    val p = OmniTheme.palette
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(p.surfaceElevated)
            .border(1.dp, p.border, RoundedCornerShape(999.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 13.dp, vertical = 7.dp),
    ) { Text(label, color = p.ink, fontSize = 12.sp, fontWeight = FontWeight.Medium) }
}

@Composable
fun LanQrPairingSheet(store: BrowserStore) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    var manualUri by remember { mutableStateOf("") }
    var pinnedIp by remember { mutableStateOf("") }
    var errMsg by remember { mutableStateOf<String?>(null) }

    val qrLauncher = rememberLauncherForActivityResult(ScanContract()) { result ->
        val raw = result.contents ?: return@rememberLauncherForActivityResult
        errMsg = store.acceptGapQr(raw, pinnedIp.trim())
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .imePadding()
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(s.lanPair, color = p.ink, fontSize = 18.sp, fontWeight = FontWeight.Bold)
        Text(
            text = store.gapIdentity?.let {
                if (it.ok) "${it.keyAlgorithm} · ${it.fingerprint.take(20)}..."
                else it.error
            } ?: "Initializing PQC identity...",
            color = p.inkMuted,
            fontSize = 11.sp,
            fontFamily = FontFamily.Monospace,
        )

        Button(
            onClick = { qrLauncher.launch(ScanOptions().setPrompt("Scan Desktop GAP QR").setBeepEnabled(false)) },
            colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Icon(Icons.Rounded.QrCodeScanner, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text("Scan Desktop QR Code", fontWeight = FontWeight.SemiBold)
        }

        OutlinedTextField(value = manualUri, onValueChange = { manualUri = it }, label = { Text("gap-pair:// URI") }, singleLine = true, colors = sheetFieldColors(), modifier = Modifier.fillMaxWidth())
        OutlinedTextField(value = pinnedIp, onValueChange = { pinnedIp = it }, label = { Text("Optional LAN IP") }, singleLine = true, colors = sheetFieldColors(), modifier = Modifier.fillMaxWidth())
        errMsg?.let { Text(it, color = p.danger, fontSize = 12.sp) }

        OutlinedButton(
            onClick = { errMsg = store.acceptGapQr(manualUri.trim(), pinnedIp.trim()) },
            enabled = manualUri.isNotBlank(),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) { Text("Pair Manually", color = p.ink) }

        if (store.gapPeers.isNotEmpty()) {
            HorizontalDivider(color = p.border)
            Text("PAIRED PEERS", color = p.inkMuted, fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.8.sp)
            LazyColumn(modifier = Modifier.heightIn(max = 180.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(store.gapPeers, key = { it.peerId }) { peer ->
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(p.card)
                            .border(1.dp, p.border, RoundedCornerShape(12.dp))
                            .padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text("${peer.peerId} · ${peer.status}", color = p.ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        Text(peer.endpoint, color = p.inkMuted, fontSize = 11.sp)
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            QuickAiChip("Send Tab") { store.sendTabToDesktop(peer.peerId) }
                            QuickAiChip("Pull Tabs") { store.pullDesktopTabs(peer.peerId) }
                            TextButton(onClick = { store.revokeGapPeer(peer.peerId) }) {
                                Text("Revoke", color = p.danger, fontSize = 12.sp)
                            }
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(6.dp))
    }
}

@Composable
fun LinkContextSheet(
    target: LinkContextTarget,
    store: BrowserStore,
    onDismiss: () -> Unit,
) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    val ctx = LocalContext.current
    val host = BuiltInShields.extractHost(target.url)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(host.ifBlank { "Link" }, color = p.ink, fontSize = 15.sp, fontWeight = FontWeight.Bold)
        Text(target.url, color = p.inkMuted, fontSize = 11.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
        Spacer(Modifier.height(8.dp))

        ContextMenuRow(Icons.Rounded.OpenInNew, s.openNewTab) {
            store.newTab(target.url, store.isPrivateMode)
            onDismiss()
        }
        ContextMenuRow(Icons.Rounded.Tab, s.openBackground) {
            store.newBackgroundTab(target.url, store.isPrivateMode)
            onDismiss()
        }
        ContextMenuRow(Icons.Rounded.VisibilityOff, s.openPrivate) {
            store.newTab(target.url, true)
            onDismiss()
        }
        ContextMenuRow(Icons.Rounded.ContentCopy, s.copyLink) {
            val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("URL", target.url))
            store.toast(s.copiedLink)
            onDismiss()
        }
        ContextMenuRow(Icons.Rounded.Share, s.share) {
            val share = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, target.url)
            }
            ctx.startActivity(Intent.createChooser(share, s.share))
            onDismiss()
        }
        ContextMenuRow(Icons.Rounded.Download, s.downloadLink) {
            store.webViewManager.enqueueDownload(ctx, target.url, store = store)
            onDismiss()
        }
        Spacer(Modifier.height(6.dp))
    }
}

@Composable
private fun ContextMenuRow(icon: ImageVector, label: String, tint: Color = OmniTheme.palette.ink, onClick: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 12.dp),
    ) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(12.dp))
        Text(label, color = tint, fontSize = 14.sp, fontWeight = FontWeight.Medium)
    }
}

@Composable
private fun SheetLinkRow(
    store: BrowserStore,
    title: String,
    url: String,
    subtitle: String,
    onDelete: () -> Unit,
    onClick: () -> Unit,
) {
    val p = OmniTheme.palette
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(p.card)
            .border(1.dp, p.border, RoundedCornerShape(12.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 9.dp),
    ) {
        FaviconBadge(
            url = url,
            label = title,
            faviconCache = store.faviconCache,
            isPrivateMode = store.isPrivateMode,
            size = 28.dp,
            cornerRadius = 7.dp,
        )
        Spacer(Modifier.width(10.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = p.ink, fontSize = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(subtitle, color = p.inkMuted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        IconButton(onClick = onDelete, modifier = Modifier.size(28.dp)) {
            Icon(Icons.Rounded.DeleteOutline, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(16.dp))
        }
    }
}
