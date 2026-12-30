package com.omni.browser.mobile.ui.components

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.DeleteSweep
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Switch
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.MobileAIProvider
import com.omni.browser.mobile.core.RustCoreBridge
import com.omni.browser.mobile.core.SearchEngine
import com.omni.browser.mobile.core.SecurePrefsStore
import com.omni.browser.mobile.core.ThemePreference
import com.omni.browser.mobile.ui.theme.OmniTheme

@Composable
private fun fieldColors() = OutlinedTextFieldDefaults.colors(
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
fun OmniAISheet(store: BrowserStore) {
    val p = OmniTheme.palette
    val ctx = LocalContext.current
    var question by remember { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .imePadding()
            .padding(horizontal = 16.dp, vertical = 8.dp),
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
                    Icon(Icons.Filled.DeleteSweep, contentDescription = "Clear chat", tint = p.inkMuted)
                }
            }
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .background(p.surfaceElevated)
                    .padding(horizontal = 8.dp, vertical = 4.dp),
            ) {
                Text("<gap:untrusted>", color = p.success, fontSize = 10.sp, fontFamily = FontFamily.Monospace)
            }
        }

        Spacer(Modifier.height(10.dp))

        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            item {
                OutlinedButton(
                    onClick = { store.sendAiMessage("summarize", "Summarize page", "") },
                    shape = RoundedCornerShape(10.dp),
                ) { Text("Summarize", color = p.ink) }
            }
            item {
                OutlinedButton(
                    onClick = { store.sendAiMessage("key_points", "Key points", "") },
                    shape = RoundedCornerShape(10.dp),
                ) { Text("Key Points", color = p.ink) }
            }
            item {
                OutlinedButton(
                    onClick = { store.sendAiMessage("translate_vi", "Translate to Vietnamese", "") },
                    shape = RoundedCornerShape(10.dp),
                ) { Text("Dịch tiếng Việt", color = p.ink) }
            }
        }

        Spacer(Modifier.height(12.dp))

        LazyColumn(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 160.dp, max = 300.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (store.aiMessages.isEmpty() && !store.isAiThinking) {
                item {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier.fillMaxWidth().padding(vertical = 36.dp),
                    ) {
                        Text(
                            text = "Ask anything about this page. Content is sandboxed in Rust before routing.",
                            color = p.inkMuted,
                            fontSize = 13.sp,
                        )
                    }
                }
            }
            items(store.aiMessages) { msg ->
                val isUser = msg.role == "user"
                val isSys = msg.role == "system"
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(
                            when {
                                isUser -> p.accent.copy(alpha = 0.18f)
                                isSys -> p.danger.copy(alpha = 0.14f)
                                else -> p.card
                            },
                        )
                        .border(1.dp, if (isUser) p.accent.copy(alpha = 0.4f) else p.border, RoundedCornerShape(12.dp))
                        .padding(12.dp),
                ) {
                    Text(msg.content, color = p.ink, fontSize = 14.sp, lineHeight = 20.sp)
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(msg.routeLabel, color = p.inkMuted, fontSize = 11.sp, modifier = Modifier.weight(1f))
                        if (!isUser && !isSys) {
                            IconButton(
                                onClick = {
                                    val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                    cm.setPrimaryClip(ClipData.newPlainText("ai-answer", msg.content))
                                    store.toast("Copied response")
                                },
                                modifier = Modifier.size(28.dp),
                            ) {
                                Icon(Icons.Filled.ContentCopy, contentDescription = "Copy response", tint = p.inkMuted, modifier = Modifier.size(14.dp))
                            }
                        }
                    }
                }
            }
            if (store.isAiThinking) {
                item {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .clip(RoundedCornerShape(12.dp))
                            .background(p.card)
                            .border(1.dp, p.border, RoundedCornerShape(12.dp))
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = p.accent)
                        Spacer(Modifier.width(10.dp))
                        Text("Thinking...", color = p.inkMuted, fontSize = 13.sp)
                    }
                }
            }
        }

        Spacer(Modifier.height(10.dp))

        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = question,
                onValueChange = { question = it },
                placeholder = { Text("Ask about this page...", color = p.inkMuted) },
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
                colors = fieldColors(),
                modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(8.dp))
            Button(
                onClick = {
                    val q = question.trim()
                    question = ""
                    if (q.isNotBlank()) store.sendAiMessage("ask", q, q)
                },
                enabled = !store.isAiThinking,
                colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                shape = RoundedCornerShape(12.dp),
            ) { Text("Send", fontWeight = FontWeight.SemiBold) }
        }
        Spacer(Modifier.height(12.dp))
    }
}

@Composable
fun LanQrPairingSheet(store: BrowserStore) {
    val p = OmniTheme.palette
    var qrInput by remember { mutableStateOf("") }
    var ipInput by remember { mutableStateOf("") }
    var pairErr by remember { mutableStateOf<String?>(null) }

    val scanLauncher = rememberLauncherForActivityResult(ScanContract()) { result ->
        val contents = result.contents ?: return@rememberLauncherForActivityResult
        qrInput = contents
        pairErr = store.acceptGapQr(contents, ipInput)
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        Text("GAP v2.2.0 LAN PQC Pairing", color = p.ink, fontSize = 18.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(8.dp))
        store.gapIdentity?.let { ident ->
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(p.card)
                    .border(1.dp, p.border, RoundedCornerShape(12.dp))
                    .padding(12.dp),
            ) {
                Text("Algorithm: ${ident.keyAlgorithm}", color = p.inkMuted, fontSize = 12.sp)
                Text(
                    text = ident.fingerprint.ifBlank { "Rust JNI core not bundled in debug build" },
                    color = if (ident.fingerprint.isNotBlank()) p.success else p.inkMuted,
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                )
            }
        }
        Spacer(Modifier.height(12.dp))
        Button(
            onClick = { scanLauncher.launch(ScanOptions().setPrompt("Scan Desktop GAP QR Code").setBeepEnabled(false)) },
            colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Icon(Icons.Filled.QrCodeScanner, contentDescription = null)
            Spacer(Modifier.width(6.dp))
            Text("Scan QR from Mac / NixOS", fontWeight = FontWeight.SemiBold)
        }
        Spacer(Modifier.height(10.dp))
        OutlinedTextField(
            value = qrInput,
            onValueChange = { qrInput = it },
            label = { Text("Or paste gap-pair:// URI") },
            singleLine = true,
            shape = RoundedCornerShape(12.dp),
            colors = fieldColors(),
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(
            value = ipInput,
            onValueChange = { ipInput = it },
            label = { Text("Optional pinned IP") },
            singleLine = true,
            shape = RoundedCornerShape(12.dp),
            colors = fieldColors(),
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(8.dp))
        OutlinedButton(
            onClick = { pairErr = store.acceptGapQr(qrInput, ipInput) },
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) { Text("Pair Peer", color = p.ink) }
        pairErr?.let { Text(it, color = p.danger, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp)) }

        Spacer(Modifier.height(16.dp))
        Text("Paired Peers (${store.gapPeers.size})", color = p.inkMuted, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(6.dp))
        store.gapPeers.forEach { peer ->
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 4.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(p.card)
                    .border(1.dp, p.border, RoundedCornerShape(12.dp))
                    .padding(12.dp),
            ) {
                Text("${peer.peerId} (${peer.trustTier})", color = p.ink, fontWeight = FontWeight.SemiBold)
                Text(peer.endpoint, color = p.inkMuted, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = { store.sendTabToDesktop(peer.peerId) }) { Text("Send Tab", color = p.accent) }
                    TextButton(onClick = { store.pullDesktopTabs(peer.peerId) }) { Text("Pull Tabs", color = p.ink) }
                    Spacer(Modifier.weight(1f))
                    IconButton(onClick = { store.revokeGapPeer(peer.peerId) }) {
                        Icon(Icons.Filled.Delete, contentDescription = "Revoke", tint = p.danger)
                    }
                }
            }
        }
        Spacer(Modifier.height(16.dp))
    }
}

@Composable
fun SettingsSheet(
    store: BrowserStore,
    onRequestBiometricUnlock: (onSuccess: () -> Unit) -> Unit,
) {
    val p = OmniTheme.palette
    val ctx = LocalContext.current
    var repoSlug by remember { mutableStateOf(store.state.syncConfig.repoSlug) }
    var githubPat by remember { mutableStateOf(SecurePrefsStore.load(ctx, SecurePrefsStore.KEY_GITHUB_PAT)) }
    var syncPass by remember { mutableStateOf(SecurePrefsStore.load(ctx, SecurePrefsStore.KEY_SYNC_PASSPHRASE)) }
    var userRules by remember { mutableStateOf(store.state.adguardUserRules) }
    var aiEndpoint by remember { mutableStateOf(store.state.aiConfig.endpoint) }
    var aiModel by remember { mutableStateOf(store.state.aiConfig.model) }
    var aiKey by remember { mutableStateOf(SecurePrefsStore.load(ctx, SecurePrefsStore.KEY_AI_API_KEY)) }

    fun saveAll() {
        SecurePrefsStore.save(ctx, SecurePrefsStore.KEY_GITHUB_PAT, githubPat)
        SecurePrefsStore.save(ctx, SecurePrefsStore.KEY_SYNC_PASSPHRASE, syncPass)
        SecurePrefsStore.save(ctx, SecurePrefsStore.KEY_AI_API_KEY, aiKey)
        store.updateSettings(
            adguardUserRules = userRules,
            syncConfig = store.state.syncConfig.copy(repoSlug = repoSlug),
            aiConfig = store.state.aiConfig.copy(endpoint = aiEndpoint, model = aiModel),
        )
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        Text("Settings", color = p.ink, fontSize = 20.sp, fontWeight = FontWeight.Bold)
        Text("Omni Core ${RustCoreBridge.coreVersion}", color = p.inkMuted, fontSize = 12.sp)

        Spacer(Modifier.height(14.dp))
        SectionHeader("Appearance")
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
            ThemePreference.entries.forEach { pref ->
                val active = store.state.themePreference == pref
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(10.dp))
                        .background(if (active) p.accent else p.card)
                        .border(1.dp, if (active) p.accent else p.border, RoundedCornerShape(10.dp))
                        .clickable { store.updateSettings(themePreference = pref) }
                        .padding(vertical = 10.dp),
                ) {
                    Text(pref.label, color = if (active) p.accentInk else p.ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }

        Spacer(Modifier.height(14.dp))
        SectionHeader("Search Engine")
        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(SearchEngine.entries) { engine ->
                val active = store.state.searchEngine == engine
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(10.dp))
                        .background(if (active) p.accent else p.card)
                        .border(1.dp, if (active) p.accent else p.border, RoundedCornerShape(10.dp))
                        .clickable { store.updateSettings(searchEngine = engine) }
                        .padding(horizontal = 14.dp, vertical = 9.dp),
                ) {
                    Text(engine.label, color = if (active) p.accentInk else p.ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }

        HorizontalDivider(color = p.border, modifier = Modifier.padding(vertical = 14.dp))
        SectionHeader("Shields & Privacy")
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("AdGuard Shields", color = p.ink)
            Switch(checked = store.state.adblockEnabled, onCheckedChange = { store.updateSettings(adblockEnabled = it) })
        }
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("Strip tracking parameters", color = p.ink)
            Switch(checked = store.state.stripTrackingEnabled, onCheckedChange = { store.updateSettings(stripTrackingEnabled = it) })
        }
        Spacer(Modifier.height(6.dp))
        OutlinedTextField(
            value = userRules,
            onValueChange = { userRules = it },
            label = { Text("AdGuard user rules") },
            minLines = 3,
            shape = RoundedCornerShape(12.dp),
            colors = fieldColors(),
            modifier = Modifier.fillMaxWidth(),
        )
        TextButton(onClick = { store.clearBrowsingData() }) {
            Text("Clear cache & cookies", color = p.danger)
        }

        HorizontalDivider(color = p.border, modifier = Modifier.padding(vertical = 10.dp))
        SectionHeader("E2EE Cloud Sync (GitHub Private)")
        OutlinedTextField(value = repoSlug, onValueChange = { repoSlug = it }, label = { Text("owner/repo-private") }, singleLine = true, shape = RoundedCornerShape(12.dp), colors = fieldColors(), modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(value = githubPat, onValueChange = { githubPat = it }, label = { Text("GitHub PAT (AndroidKeyStore)") }, visualTransformation = PasswordVisualTransformation(), singleLine = true, shape = RoundedCornerShape(12.dp), colors = fieldColors(), modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(value = syncPass, onValueChange = { syncPass = it }, label = { Text("Passphrase (>= 8 chars)") }, visualTransformation = PasswordVisualTransformation(), singleLine = true, shape = RoundedCornerShape(12.dp), colors = fieldColors(), modifier = Modifier.fillMaxWidth())
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 8.dp)) {
            OutlinedButton(onClick = { saveAll(); store.pullSync() }, enabled = !store.isSyncing, shape = RoundedCornerShape(12.dp), modifier = Modifier.weight(1f)) { Text("Pull", color = p.ink) }
            Button(onClick = { saveAll(); store.pushSync() }, enabled = !store.isSyncing, colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk), shape = RoundedCornerShape(12.dp), modifier = Modifier.weight(1f)) { Text("Push") }
        }
        Text(store.state.syncConfig.lastSyncStatus, color = p.inkMuted, fontSize = 12.sp, modifier = Modifier.padding(top = 4.dp))

        HorizontalDivider(color = p.border, modifier = Modifier.padding(vertical = 10.dp))
        SectionHeader("Omni AI Provider")
        LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            items(MobileAIProvider.entries) { prov ->
                val active = store.state.aiConfig.provider == prov
                OutlinedButton(
                    onClick = { store.updateSettings(aiConfig = store.state.aiConfig.copy(provider = prov)) },
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Text(prov.wire, color = if (active) p.accent else p.ink)
                }
            }
        }
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(value = aiEndpoint, onValueChange = { aiEndpoint = it }, label = { Text("Endpoint") }, singleLine = true, shape = RoundedCornerShape(12.dp), colors = fieldColors(), modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(value = aiModel, onValueChange = { aiModel = it }, label = { Text("Model") }, singleLine = true, shape = RoundedCornerShape(12.dp), colors = fieldColors(), modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(value = aiKey, onValueChange = { aiKey = it }, label = { Text("API Key (AndroidKeyStore)") }, visualTransformation = PasswordVisualTransformation(), singleLine = true, shape = RoundedCornerShape(12.dp), colors = fieldColors(), modifier = Modifier.fillMaxWidth())

        HorizontalDivider(color = p.border, modifier = Modifier.padding(vertical = 10.dp))
        SectionHeader("Vault Passwords")
        if (!store.vaultUnlocked) {
            Button(
                onClick = { onRequestBiometricUnlock { store.loadVaultFromSecureStore() } },
                colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                shape = RoundedCornerShape(12.dp),
            ) { Text("Unlock with Biometrics") }
        } else {
            val cb = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            if (store.vaultCredentials.isEmpty()) Text("No credentials synced yet.", color = p.inkMuted, fontSize = 12.sp)
            store.vaultCredentials.forEach { cred ->
                Row(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(cred.origin, color = p.ink, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(cred.username, color = p.inkMuted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    TextButton(onClick = {
                        cb.setPrimaryClip(ClipData.newPlainText("password", cred.password))
                        store.toast("Copied password")
                    }) { Text("Copy", color = p.accent) }
                }
            }
        }

        Spacer(Modifier.height(14.dp))
        Button(
            onClick = { saveAll(); store.showSettings = false },
            colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text("Save Settings", fontWeight = FontWeight.SemiBold)
        }
        Spacer(Modifier.height(16.dp))
    }
}

@Composable
private fun SectionHeader(title: String) {
    Text(
        text = title,
        color = OmniTheme.palette.accent,
        fontSize = 13.sp,
        fontWeight = FontWeight.SemiBold,
        modifier = Modifier.padding(bottom = 8.dp),
    )
}

@Composable
fun ReaderSheet(store: BrowserStore) {
    val p = OmniTheme.palette
    var fontSize by remember { mutableFloatStateOf(16f) }
    var paperMode by remember { mutableStateOf("dark") }
    val bgColor = when (paperMode) {
        "sepia" -> Color(0xFFF5ECD7)
        "light" -> Color(0xFFFAF9F6)
        else -> p.surface
    }
    val textColor = when (paperMode) {
        "sepia" -> Color(0xFF3E3022)
        "light" -> Color(0xFF181715)
        else -> p.ink
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .background(bgColor)
            .padding(horizontal = 20.dp, vertical = 12.dp),
    ) {
        // Typography & paper controls
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf("dark" to "Dark", "sepia" to "Sepia", "light" to "Light").forEach { (id, lbl) ->
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .background(if (paperMode == id) p.accent else Color.Black.copy(alpha = 0.14f))
                            .clickable { paperMode = id }
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                    ) {
                        Text(lbl, color = if (paperMode == id) p.accentInk else textColor, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                    }
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { fontSize = (fontSize - 2f).coerceAtLeast(12f) }) { Text("A-", color = textColor, fontWeight = FontWeight.Bold) }
                TextButton(onClick = { fontSize = (fontSize + 2f).coerceAtMost(26f) }) { Text("A+", color = textColor, fontWeight = FontWeight.Bold) }
            }
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = 520.dp)
                .verticalScroll(rememberScrollState())
                .padding(vertical = 10.dp),
        ) {
            Text(
                text = store.readerTitle.ifBlank { "Reader Mode" },
                color = textColor,
                fontSize = (fontSize + 6f).sp,
                fontWeight = FontWeight.Bold,
                lineHeight = (fontSize + 12f).sp,
            )
            Spacer(Modifier.height(14.dp))
            Text(
                text = store.readerContent,
                color = textColor,
                fontSize = fontSize.sp,
                lineHeight = (fontSize * 1.6f).sp,
            )
            Spacer(Modifier.height(18.dp))
            Button(
                onClick = { store.showReader = false; store.showAiSheet = true },
                colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                shape = RoundedCornerShape(12.dp),
            ) {
                Text("Summarize with Omni AI", fontWeight = FontWeight.SemiBold)
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
fun HistorySheet(store: BrowserStore) {
    val p = OmniTheme.palette
    var filter by remember { mutableStateOf("") }
    val filtered = remember(filter, store.state.history) {
        val q = filter.trim().lowercase()
        if (q.isEmpty()) store.state.history
        else store.state.history.filter { it.title.lowercase().contains(q) || it.url.lowercase().contains(q) }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .imePadding()
            .padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("History (${store.state.history.size})", color = p.ink, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            TextButton(onClick = { store.clearHistory() }, enabled = store.state.history.isNotEmpty()) {
                Text("Clear All", color = p.danger)
            }
        }
        OutlinedTextField(
            value = filter,
            onValueChange = { filter = it },
            placeholder = { Text("Filter history...", color = p.inkMuted) },
            leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null, tint = p.inkMuted) },
            singleLine = true,
            shape = RoundedCornerShape(12.dp),
            colors = fieldColors(),
            modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
        )
        LazyColumn(modifier = Modifier.fillMaxWidth().heightIn(min = 180.dp, max = 420.dp)) {
            if (filtered.isEmpty()) {
                item {
                    Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxWidth().padding(vertical = 40.dp)) {
                        Text("No matching history entries", color = p.inkMuted, fontSize = 13.sp)
                    }
                }
            }
            items(filtered, key = { it.id }) { entry ->
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable {
                            store.showHistorySheet = false
                            store.navigate(entry.url)
                        }
                        .padding(vertical = 10.dp, horizontal = 4.dp),
                ) {
                    Icon(Icons.Filled.History, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(12.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(entry.title, color = p.ink, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(entry.displayHost, color = p.inkMuted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                HorizontalDivider(color = p.border.copy(alpha = 0.5f), thickness = 0.5.dp)
            }
        }
        Spacer(Modifier.height(12.dp))
    }
}
