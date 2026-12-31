package com.omni.browser.mobile.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.CloudSync
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Palette
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.omni.browser.mobile.core.AppLanguage
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.MobileAIProvider
import com.omni.browser.mobile.core.RustCoreBridge
import com.omni.browser.mobile.core.SearchEngine
import com.omni.browser.mobile.core.SecurePrefsStore
import com.omni.browser.mobile.core.SettingsPage
import com.omni.browser.mobile.core.ThemePreference
import com.omni.browser.mobile.core.ToolbarStyle
import com.omni.browser.mobile.ui.i18n.OmniI18n
import com.omni.browser.mobile.ui.theme.OmniTheme

@Composable
fun SettingsScreen(
    store: BrowserStore,
    onRequestBiometricUnlock: (onSuccess: () -> Unit) -> Unit,
) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    val page = store.settingsPage

    val pageTitle = when (page) {
        SettingsPage.HUB -> s.settings
        SettingsPage.GENERAL -> "General"
        SettingsPage.APPEARANCE -> "Appearance"
        SettingsPage.SHIELDS -> "Shields & Privacy"
        SettingsPage.SYNC -> "E2EE Sync"
        SettingsPage.AI -> "Omni AI"
        SettingsPage.VAULT -> "Password Vault"
        SettingsPage.ABOUT -> "About"
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(p.bg)
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .background(p.surface)
                .padding(horizontal = 6.dp, vertical = 8.dp),
        ) {
            IconButton(onClick = {
                if (page == SettingsPage.HUB) store.showSettings = false
                else store.settingsPage = SettingsPage.HUB
            }) {
                Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = s.back, tint = p.ink)
            }
            Text(
                text = pageTitle,
                color = p.ink,
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold,
            )
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(p.border))

        LazyColumn(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            when (page) {
                SettingsPage.HUB -> {
                    item {
                        SettingsGroupCard {
                            SettingsHubRow(Icons.Rounded.Search, "General", "${store.state.searchEngine.label} · ${store.state.appLanguage.label}") {
                                store.settingsPage = SettingsPage.GENERAL
                            }
                            SettingsDivider()
                            SettingsHubRow(Icons.Rounded.Palette, "Appearance", "${store.state.themePreference.label} · ${store.state.toolbarStyle.label}") {
                                store.settingsPage = SettingsPage.APPEARANCE
                            }
                            SettingsDivider()
                            SettingsHubRow(
                                Icons.Rounded.Shield,
                                "Shields & Privacy",
                                if (RustCoreBridge.isAvailable) s.engineRust else s.engineBuiltIn,
                            ) { store.settingsPage = SettingsPage.SHIELDS }
                        }
                    }
                    item {
                        SettingsGroupCard {
                            SettingsHubRow(Icons.Rounded.CloudSync, "E2EE Sync", store.state.syncConfig.lastSyncStatus) {
                                store.settingsPage = SettingsPage.SYNC
                            }
                            SettingsDivider()
                            SettingsHubRow(Icons.Rounded.AutoAwesome, "Omni AI", store.state.aiConfig.provider.label) {
                                store.settingsPage = SettingsPage.AI
                            }
                            SettingsDivider()
                            SettingsHubRow(
                                Icons.Rounded.Lock,
                                "Password Vault",
                                if (store.vaultUnlocked) "${store.vaultCredentials.size} entries" else "Biometric locked",
                            ) { store.settingsPage = SettingsPage.VAULT }
                        }
                    }
                    item {
                        SettingsGroupCard {
                            SettingsHubRow(Icons.Rounded.Info, "About", "Omni Browser v1.2.0") {
                                store.settingsPage = SettingsPage.ABOUT
                            }
                        }
                    }
                }
                SettingsPage.GENERAL -> item { GeneralSettingsSection(store) }
                SettingsPage.APPEARANCE -> item { AppearanceSettingsSection(store) }
                SettingsPage.SHIELDS -> item { ShieldsSettingsSection(store) }
                SettingsPage.SYNC -> item { SyncSettingsSection(store) }
                SettingsPage.AI -> item { AiSettingsSection(store) }
                SettingsPage.VAULT -> item { VaultSettingsSection(store, onRequestBiometricUnlock) }
                SettingsPage.ABOUT -> item { AboutSettingsSection(store) }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun GeneralSettingsSection(store: BrowserStore) {
    val p = OmniTheme.palette
    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        SettingsCardTitle("Search Engine")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SearchEngine.entries.forEach { engine ->
                val selected = engine == store.state.searchEngine
                SettingChip(engine.label, selected) {
                    store.updateSettings(searchEngine = engine)
                }
            }
        }

        SettingsCardTitle("Language")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            AppLanguage.entries.forEach { lang ->
                val selected = lang == store.state.appLanguage
                SettingChip(lang.label, selected) {
                    store.updateSettings(appLanguage = lang)
                }
            }
        }

        SettingsGroupCard {
            Row(
                modifier = Modifier.fillMaxWidth().padding(14.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Page Text Zoom", color = p.ink, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                    Text("${store.state.pageTextZoom}%", color = p.inkMuted, fontSize = 12.sp)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SettingChip("A-", false) { store.setPageTextZoom(store.state.pageTextZoom - 10) }
                    SettingChip("100%", store.state.pageTextZoom == 100) { store.setPageTextZoom(100) }
                    SettingChip("A+", false) { store.setPageTextZoom(store.state.pageTextZoom + 10) }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AppearanceSettingsSection(store: BrowserStore) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        SettingsCardTitle("Theme")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            ThemePreference.entries.forEach { pref ->
                val selected = pref == store.state.themePreference
                SettingChip(pref.label, selected) {
                    store.updateSettings(themePreference = pref)
                    if (store.isPrivateMode && pref == ThemePreference.LIGHT) {
                        store.toast(s.privateThemeHint)
                    }
                }
            }
        }
        if (store.isPrivateMode && store.state.themePreference == ThemePreference.LIGHT) {
            Text(
                text = s.privateThemeHint,
                color = p.accent,
                fontSize = 12.sp,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(p.accent.copy(alpha = 0.12f))
                    .padding(horizontal = 12.dp, vertical = 8.dp),
            )
        }

        SettingsCardTitle("Toolbar Layout")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            ToolbarStyle.entries.forEach { style ->
                SettingChip(style.label, style == store.state.toolbarStyle) {
                    store.updateSettings(toolbarStyle = style)
                }
            }
        }

        SettingsGroupCard {
            ToggleSettingRow(
                title = "Force Dark Web Pages",
                subtitle = "Apply algorithmic dark mode inside websites",
                checked = store.state.forceDarkWeb,
                onCheckedChange = { store.setForceDarkWeb(it) },
            )
        }
    }
}

@Composable
private fun ShieldsSettingsSection(store: BrowserStore) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    var rulesDraft by remember(store.state.adguardUserRules) { mutableStateOf(store.state.adguardUserRules) }
    val engineLabel = if (RustCoreBridge.isAvailable) s.engineRust else s.engineBuiltIn

    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(p.accent.copy(alpha = 0.12f))
                .border(1.dp, p.accent.copy(alpha = 0.35f), RoundedCornerShape(14.dp))
                .padding(14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column {
                Text(engineLabel, color = p.ink, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                Text("${store.blockedCount} blocked · ${store.strippedParamsCount} stripped", color = p.inkMuted, fontSize = 12.sp)
            }
            Icon(Icons.Rounded.Shield, contentDescription = null, tint = p.accent, modifier = Modifier.size(22.dp))
        }

        SettingsGroupCard {
            ToggleSettingRow(
                title = "Block Ads & Trackers",
                subtitle = "Filter 150+ tracker hosts and AdGuard rules",
                checked = store.state.adblockEnabled,
                onCheckedChange = { store.updateSettings(adblockEnabled = it) },
            )
            SettingsDivider()
            ToggleSettingRow(
                title = "Strip URL Tracking Params",
                subtitle = "Clean utm_*, fbclid, gclid, and similar tags",
                checked = store.state.stripTrackingEnabled,
                onCheckedChange = { store.updateSettings(stripTrackingEnabled = it) },
            )
            SettingsDivider()
            ToggleSettingRow(
                title = "Hide Annoyances & Banners",
                subtitle = "Collapse cookie popups and app-install nags",
                checked = store.state.blockAnnoyances,
                onCheckedChange = { store.updateSettings(blockAnnoyances = it) },
            )
        }

        SettingsCardTitle("Custom AdGuard User Rules")
        OutlinedTextField(
            value = rulesDraft,
            onValueChange = { rulesDraft = it },
            placeholder = { Text("||ads.example.com^\nexample.com##.banner", fontSize = 12.sp) },
            minLines = 4,
            colors = settingsFieldColors(),
            modifier = Modifier.fillMaxWidth(),
        )
        Button(
            onClick = {
                store.updateSettings(adguardUserRules = rulesDraft)
                store.toast("Saved Shield rules")
            },
            colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) { Text("Save Rules", fontWeight = FontWeight.SemiBold) }

        OutlinedButton(
            onClick = { store.clearBrowsingData() },
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Icon(Icons.Rounded.DeleteOutline, contentDescription = null, tint = p.danger, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(8.dp))
            Text("Clear Cache & All Cookies", color = p.danger)
        }
    }
}

@Composable
private fun SyncSettingsSection(store: BrowserStore) {
    val p = OmniTheme.palette
    val ctx = LocalContext.current
    var repo by remember { mutableStateOf(store.state.syncConfig.repoSlug) }
    var branch by remember { mutableStateOf(store.state.syncConfig.branch) }
    var pat by remember { mutableStateOf(SecurePrefsStore.load(ctx, SecurePrefsStore.KEY_GITHUB_PAT)) }
    var pass by remember { mutableStateOf(SecurePrefsStore.load(ctx, SecurePrefsStore.KEY_SYNC_PASSPHRASE)) }
    var showPat by remember { mutableStateOf(false) }
    var showPass by remember { mutableStateOf(false) }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(
            text = "Status: ${store.state.syncConfig.lastSyncStatus}",
            color = p.inkMuted,
            fontSize = 12.sp,
        )
        OutlinedTextField(value = repo, onValueChange = { repo = it }, label = { Text("GitHub Repo (owner/repo)") }, singleLine = true, colors = settingsFieldColors(), modifier = Modifier.fillMaxWidth())
        OutlinedTextField(value = branch, onValueChange = { branch = it }, label = { Text("Branch") }, singleLine = true, colors = settingsFieldColors(), modifier = Modifier.fillMaxWidth())
        SecretTextField("GitHub PAT", pat, { pat = it }, showPat) { showPat = !showPat }
        SecretTextField("E2EE Passphrase", pass, { pass = it }, showPass) { showPass = !showPass }

        SettingsGroupCard {
            ToggleSettingRow(
                title = "Sync Password Vault",
                subtitle = "Encrypt and sync credentials with AES-256-GCM",
                checked = store.state.syncConfig.syncVault,
                onCheckedChange = { store.updateSettings(syncConfig = store.state.syncConfig.copy(syncVault = it)) },
            )
        }

        val saveCreds = {
            store.updateSettings(syncConfig = store.state.syncConfig.copy(repoSlug = repo.trim(), branch = branch.trim().ifBlank { "omni-sync-v1" }))
            SecurePrefsStore.save(ctx, SecurePrefsStore.KEY_GITHUB_PAT, pat.trim())
            SecurePrefsStore.save(ctx, SecurePrefsStore.KEY_SYNC_PASSPHRASE, pass)
        }

        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
            OutlinedButton(
                onClick = {
                    saveCreds()
                    store.pullSync()
                },
                enabled = !store.isSyncing,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.weight(1f),
            ) { Text("Pull", color = p.ink) }
            Button(
                onClick = {
                    saveCreds()
                    store.pushSync()
                },
                enabled = !store.isSyncing,
                colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.weight(1f),
            ) { Text("Push", fontWeight = FontWeight.SemiBold) }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AiSettingsSection(store: BrowserStore) {
    val p = OmniTheme.palette
    val ctx = LocalContext.current
    var endpoint by remember(store.state.aiConfig.endpoint) { mutableStateOf(store.state.aiConfig.endpoint) }
    var model by remember(store.state.aiConfig.model) { mutableStateOf(store.state.aiConfig.model) }
    var apiKey by remember { mutableStateOf(SecurePrefsStore.load(ctx, SecurePrefsStore.KEY_AI_API_KEY)) }
    var showKey by remember { mutableStateOf(false) }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        SettingsCardTitle("Provider")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            MobileAIProvider.entries.forEach { prov ->
                SettingChip(prov.shortLabel, prov == store.state.aiConfig.provider) {
                    store.updateSettings(aiConfig = store.state.aiConfig.copy(provider = prov))
                }
            }
        }
        Text(
            text = "${store.state.aiConfig.provider.label} — ${store.state.aiConfig.provider.subtitle}",
            color = p.inkMuted,
            fontSize = 12.sp,
        )

        OutlinedTextField(value = endpoint, onValueChange = { endpoint = it }, label = { Text("Endpoint URL") }, singleLine = true, colors = settingsFieldColors(), modifier = Modifier.fillMaxWidth())
        OutlinedTextField(value = model, onValueChange = { model = it }, label = { Text("Model") }, singleLine = true, colors = settingsFieldColors(), modifier = Modifier.fillMaxWidth())
        if (store.state.aiConfig.provider != MobileAIProvider.LAN_DESKTOP) {
            SecretTextField("API Key", apiKey, { apiKey = it }, showKey) { showKey = !showKey }
        }
        Button(
            onClick = {
                store.updateSettings(aiConfig = store.state.aiConfig.copy(endpoint = endpoint.trim(), model = model.trim()))
                SecurePrefsStore.save(ctx, SecurePrefsStore.KEY_AI_API_KEY, apiKey.trim())
                store.toast("Saved AI settings")
            },
            colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) { Text("Save AI Settings", fontWeight = FontWeight.SemiBold) }

        OutlinedButton(
            onClick = {
                store.showSettings = false
                store.showLanPairing = true
            },
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) { Text("Open Desktop LAN Pairing", color = p.ink) }
    }
}

@Composable
private fun VaultSettingsSection(
    store: BrowserStore,
    onRequestBiometricUnlock: (onSuccess: () -> Unit) -> Unit,
) {
    val p = OmniTheme.palette
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (!store.vaultUnlocked) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(p.card)
                    .border(1.dp, p.border, RoundedCornerShape(16.dp))
                    .padding(24.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Icon(Icons.Rounded.Lock, contentDescription = null, tint = p.accent, modifier = Modifier.size(32.dp))
                Text("Vault is locked", color = p.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Button(
                    onClick = { onRequestBiometricUnlock { store.loadVaultFromSecureStore() } },
                    colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                    shape = RoundedCornerShape(12.dp),
                ) { Text("Unlock with Biometrics", fontWeight = FontWeight.SemiBold) }
            }
        } else if (store.vaultCredentials.isEmpty()) {
            Text("No synced passwords yet. Enable Vault in E2EE Sync and Pull.", color = p.inkMuted, fontSize = 13.sp)
        } else {
            SettingsGroupCard {
                store.vaultCredentials.forEachIndexed { idx, cred ->
                    if (idx > 0) SettingsDivider()
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(cred.host.ifBlank { cred.origin }, color = p.ink, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                            Text(cred.username, color = p.inkMuted, fontSize = 12.sp)
                        }
                        Text("••••••••", color = p.inkMuted, fontFamily = FontFamily.Monospace, fontSize = 12.sp)
                    }
                }
            }
        }
    }
}

@Composable
private fun AboutSettingsSection(store: BrowserStore) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    SettingsGroupCard {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Omni Browser Mobile", color = p.ink, fontSize = 17.sp, fontWeight = FontWeight.Bold)
            Text("Version 1.2.0 (build 4)", color = p.accent, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            Text(
                text = "Shields engine: ${if (RustCoreBridge.isAvailable) "${s.engineRust} (${RustCoreBridge.coreVersion})" else s.engineBuiltIn}",
                color = p.inkMuted,
                fontSize = 12.sp,
            )
            Text(
                text = "Spaces, tabs, E2EE GitHub sync, built-in ad & tracker blocking, Reader mode with TTS, and optional Desktop LAN PQC pairing.",
                color = p.inkMuted,
                fontSize = 12.sp,
                lineHeight = 18.sp,
            )
        }
    }
}

@Composable
private fun SettingsGroupCard(content: @Composable () -> Unit) {
    val p = OmniTheme.palette
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(p.card)
            .border(1.dp, p.border, RoundedCornerShape(16.dp)),
    ) { content() }
}

@Composable
private fun SettingsDivider() {
    Box(Modifier.fillMaxWidth().height(1.dp).background(OmniTheme.palette.border.copy(alpha = 0.65f)))
}

@Composable
private fun SettingsCardTitle(label: String) {
    Text(label.uppercase(), color = OmniTheme.palette.inkMuted, fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.9.sp)
}

@Composable
private fun SettingsHubRow(icon: ImageVector, title: String, subtitle: String, onClick: () -> Unit) {
    val p = OmniTheme.palette
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 14.dp),
    ) {
        Box(
            modifier = Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(p.accent.copy(alpha = 0.14f)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = null, tint = p.accent, modifier = Modifier.size(18.dp))
        }
        Spacer(Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = p.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            Text(subtitle, color = p.inkMuted, fontSize = 12.sp, maxLines = 1)
        }
        Icon(Icons.Rounded.ChevronRight, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(18.dp))
    }
}

@Composable
private fun ToggleSettingRow(title: String, subtitle: String, checked: Boolean, onCheckedChange: (Boolean) -> Unit) {
    val p = OmniTheme.palette
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
    ) {
        Column(modifier = Modifier.weight(1f).padding(end = 10.dp)) {
            Text(title, color = p.ink, fontSize = 14.sp, fontWeight = FontWeight.Medium)
            Text(subtitle, color = p.inkMuted, fontSize = 11.sp)
        }
        Switch(checked = checked, onCheckedChange = onCheckedChange)
    }
}

@Composable
private fun SettingChip(label: String, selected: Boolean, onClick: () -> Unit) {
    val p = OmniTheme.palette
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(if (selected) p.accent else p.surfaceElevated)
            .border(1.dp, if (selected) p.accent else p.border, RoundedCornerShape(999.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 13.dp, vertical = 7.dp),
    ) {
        Text(
            text = label,
            color = if (selected) p.accentInk else p.ink,
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
        )
    }
}

@Composable
private fun SecretTextField(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    visible: Boolean,
    onToggleVisible: () -> Unit,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = { Text(label) },
        singleLine = true,
        visualTransformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(),
        trailingIcon = {
            IconButton(onClick = onToggleVisible) {
                Icon(
                    imageVector = if (visible) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility,
                    contentDescription = null,
                    tint = OmniTheme.palette.inkMuted,
                )
            }
        },
        colors = settingsFieldColors(),
        modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
private fun settingsFieldColors() = OutlinedTextFieldDefaults.colors(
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
