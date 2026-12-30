package com.omni.browser.mobile.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.MenuBook
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material.icons.filled.Whatshot
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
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
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.omni.browser.mobile.browser.OmniWebViewContainer
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.MobileAIProvider
import com.omni.browser.mobile.core.RustCoreBridge
import com.omni.browser.mobile.core.SecurePrefsStore

private val BgObsidian = Color(0xFF0D0D12)
private val BgPrivate = Color(0xFF150D22)
private val CardBg = Color(0xFF181820)
private val OrangeAccent = Color(0xFFF97316)
private val PurpleAccent = Color(0xFF8B5CF6)
private val MutedText = Color(0xFFA1A1AA)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MainScreen(
    store: BrowserStore,
    onRequestBiometricUnlock: (onSuccess: () -> Unit) -> Unit,
) {
    val bg = if (store.isPrivateMode) BgPrivate else BgObsidian
    val accent = if (store.isPrivateMode) PurpleAccent else OrangeAccent

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(bg)
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            if (store.isLoading && store.progress in 1..99) {
                LinearProgressIndicator(
                    progress = { store.progress / 100f },
                    modifier = Modifier.fillMaxWidth().height(3.dp),
                    color = accent,
                    trackColor = Color.Transparent,
                )
            }
            val tab = store.activeTab
            if (tab != null && !tab.isStartPage) {
                OmniWebViewContainer(
                    tab = tab,
                    store = store,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                )
            } else {
                StartPage(store = store, accent = accent, modifier = Modifier.weight(1f).fillMaxWidth())
            }
        }

        // Bottom Omnibox floating in thumb zone
        BottomOmnibox(
            store = store,
            accent = accent,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(horizontal = 12.dp, vertical = 10.dp),
        )

        store.statusToast?.let { msg ->
            Surface(
                color = Color(0xE6000000),
                shape = RoundedCornerShape(999.dp),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 86.dp),
            ) {
                Text(
                    text = msg,
                    color = Color.White,
                    fontSize = 13.sp,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                )
            }
        }

        if (store.showDrawer) {
            ModalBottomSheet(
                onDismissRequest = { store.showDrawer = false },
                containerColor = Color(0xFF14141A),
            ) {
                TabSpaceDrawer(store = store, accent = accent)
            }
        }

        if (store.showAiSheet) {
            ModalBottomSheet(
                onDismissRequest = { store.showAiSheet = false },
                containerColor = Color(0xFF14141A),
            ) {
                OmniAISheet(store = store)
            }
        }

        if (store.showLanPairing) {
            ModalBottomSheet(
                onDismissRequest = { store.showLanPairing = false },
                containerColor = Color(0xFF14141A),
            ) {
                LanQrPairingSheet(store = store)
            }
        }

        if (store.showSettings) {
            ModalBottomSheet(
                onDismissRequest = { store.showSettings = false },
                containerColor = Color(0xFF14141A),
            ) {
                SettingsSheet(store = store, onRequestBiometricUnlock = onRequestBiometricUnlock)
            }
        }

        if (store.showReader) {
            ModalBottomSheet(
                onDismissRequest = { store.showReader = false },
                containerColor = Color(0xFF14141A),
            ) {
                ReaderSheet(store = store)
            }
        }
    }
}

@Composable
private fun StartPage(store: BrowserStore, accent: Color, modifier: Modifier = Modifier) {
    var query by remember { mutableStateOf("") }
    Column(
        modifier = modifier
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 18.dp, vertical = 18.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column {
                Text(
                    text = if (store.isPrivateMode) "Private Mode" else store.activeSpace.name,
                    color = Color.White,
                    fontSize = 30.sp,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    text = if (store.isPrivateMode) "RAM-only · 1-tap Burn" else "Omni Browser Mobile · GAP v2.2.0",
                    color = MutedText,
                    fontSize = 12.sp,
                )
            }
            IconButton(onClick = { store.showLanPairing = true }) {
                Icon(
                    imageVector = Icons.Filled.QrCodeScanner,
                    contentDescription = "LAN QR Pairing",
                    tint = if (store.gapPeers.isNotEmpty()) Color(0xFF4ADE80) else Color.White,
                )
            }
        }

        Spacer(Modifier.height(18.dp))

        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            placeholder = { Text("Search or enter URL...", color = MutedText) },
            leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null, tint = MutedText) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Go),
            keyboardActions = KeyboardActions(onGo = {
                val target = query
                query = ""
                store.navigate(target)
            }),
            shape = RoundedCornerShape(16.dp),
            modifier = Modifier.fillMaxWidth(),
        )

        Spacer(Modifier.height(22.dp))

        if (!store.isPrivateMode) {
            Text("FAVORITES", color = MutedText, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(10.dp))
            LazyVerticalGrid(
                columns = GridCells.Fixed(4),
                modifier = Modifier.fillMaxWidth().height(92.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                userScrollEnabled = false,
            ) {
                items(store.activeFavorites.take(4)) { fav ->
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier.clickable { store.navigate(fav.url) },
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .size(54.dp)
                                .clip(RoundedCornerShape(14.dp))
                                .background(CardBg),
                        ) {
                            Text(
                                text = fav.title.take(1).uppercase(),
                                color = Color.White,
                                fontSize = 20.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                        Spacer(Modifier.height(5.dp))
                        Text(fav.title, color = Color(0xFFE4E4E7), fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }

            if (store.activeSpace.pinned.isNotEmpty()) {
                Spacer(Modifier.height(14.dp))
                Text("PINNED · ${store.activeSpace.name.uppercase()}", color = MutedText, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(10.dp))
                store.activeSpace.pinned.forEach { pin ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 4.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .background(CardBg)
                            .clickable { pin.url?.let(store::navigate) }
                            .padding(14.dp),
                    ) {
                        Icon(Icons.Filled.PushPin, contentDescription = null, tint = OrangeAccent, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(12.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(pin.title, color = Color.White, fontWeight = FontWeight.Medium)
                            pin.url?.let { Text(it, color = MutedText, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                        }
                    }
                }
            }
        } else {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier.fillMaxWidth().padding(vertical = 28.dp),
            ) {
                Icon(Icons.Filled.VisibilityOff, contentDescription = null, tint = PurpleAccent, modifier = Modifier.size(40.dp))
                Spacer(Modifier.height(10.dp))
                Text("No history, cookies, or cache saved.", color = Color.White, fontWeight = FontWeight.Medium)
                Spacer(Modifier.height(12.dp))
                Button(
                    onClick = { store.burnPrivateSession() },
                    colors = ButtonDefaults.buttonColors(containerColor = PurpleAccent),
                ) {
                    Icon(Icons.Filled.Whatshot, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("Burn Private")
                }
            }
        }

        Spacer(Modifier.height(16.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            StatusChip("${store.blockedCount} blocked", accent)
            StatusChip("${store.strippedParamsCount} stripped", Color(0xFF22D3EE))
            StatusChip(if (store.gapPeers.isEmpty()) "LAN unpaired" else "${store.gapPeers.size} PQC peer", Color(0xFF4ADE80))
        }
        Spacer(Modifier.height(92.dp))
    }
}

@Composable
private fun StatusChip(label: String, tint: Color) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(CardBg)
            .padding(horizontal = 10.dp, vertical = 6.dp),
    ) {
        Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(tint))
        Spacer(Modifier.width(6.dp))
        Text(label, color = Color(0xFFE4E4E7), fontSize = 11.sp)
    }
}

@Composable
private fun BottomOmnibox(store: BrowserStore, accent: Color, modifier: Modifier = Modifier) {
    var editing by remember { mutableStateOf(false) }
    var draft by remember { mutableStateOf("") }
    var menuOpen by remember { mutableStateOf(false) }
    var dragAccum by remember { mutableFloatStateOf(0f) }

    Surface(
        color = Color(0xEB181820),
        shape = RoundedCornerShape(22.dp),
        modifier = modifier
            .fillMaxWidth()
            .border(1.dp, if (store.isPrivateMode) PurpleAccent.copy(0.5f) else Color.White.copy(0.12f), RoundedCornerShape(22.dp))
            .pointerInput(Unit) {
                detectHorizontalDragGestures(
                    onDragEnd = {
                        if (dragAccum < -120f) store.switchTab(1)
                        else if (dragAccum > 120f) store.switchTab(-1)
                        dragAccum = 0f
                    },
                    onHorizontalDrag = { _, delta -> dragAccum += delta },
                )
            },
    ) {
        if (store.isBottomBarCollapsed && !editing) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.Center,
                modifier = Modifier
                    .clickable { store.isBottomBarCollapsed = false }
                    .padding(horizontal = 18.dp, vertical = 10.dp),
            ) {
                Icon(Icons.Filled.Shield, contentDescription = null, tint = accent, modifier = Modifier.size(14.dp))
                Spacer(Modifier.width(8.dp))
                Text(store.activeTab?.displayHost ?: "Omni", color = Color.White, fontSize = 13.sp, maxLines = 1)
            }
        } else if (editing) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
            ) {
                OutlinedTextField(
                    value = draft,
                    onValueChange = { draft = it },
                    placeholder = { Text("Enter URL or search") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Go),
                    keyboardActions = KeyboardActions(onGo = {
                        val t = draft
                        editing = false
                        store.navigate(t)
                    }),
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = { editing = false }) {
                    Text("Cancel", color = accent)
                }
            }
        } else {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(14.dp))
                        .background(Color.White.copy(0.08f))
                        .clickable {
                            draft = store.pageUrl
                            editing = true
                        }
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                ) {
                    Icon(
                        imageVector = if (store.isPrivateMode) Icons.Filled.VisibilityOff else Icons.Filled.Lock,
                        contentDescription = null,
                        tint = if (store.isPrivateMode) PurpleAccent else Color(0xFF4ADE80),
                        modifier = Modifier.size(14.dp),
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = store.activeTab?.displayHost ?: "Omni Start",
                        color = Color.White,
                        fontSize = 14.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (store.state.adblockEnabled) {
                        Icon(Icons.Filled.Shield, contentDescription = null, tint = OrangeAccent, modifier = Modifier.size(14.dp))
                    }
                }
                IconButton(onClick = { store.showAiSheet = true }) {
                    Icon(Icons.Filled.AutoAwesome, contentDescription = "Omni AI", tint = OrangeAccent)
                }
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .size(28.dp)
                        .border(1.5.dp, Color.White.copy(0.8f), RoundedCornerShape(7.dp))
                        .clickable { store.showDrawer = true },
                ) {
                    Text("${store.activeTabs.size}", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
                Box {
                    IconButton(onClick = { menuOpen = true }) {
                        Icon(Icons.Filled.MoreVert, contentDescription = "Menu", tint = Color.White)
                    }
                    DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                        DropdownMenuItem(text = { Text("Reader Mode") }, leadingIcon = { Icon(Icons.Filled.MenuBook, null) }, onClick = { menuOpen = false; store.openReaderMode() })
                        DropdownMenuItem(text = { Text("Reload") }, leadingIcon = { Icon(Icons.Filled.Refresh, null) }, onClick = { menuOpen = false; store.activeWebView?.reload() })
                        if (!store.isPrivateMode && store.pageUrl.isNotBlank()) {
                            DropdownMenuItem(text = { Text("Add Favorite") }, leadingIcon = { Icon(Icons.Filled.Star, null) }, onClick = { menuOpen = false; store.addFavoriteCurrent() })
                            DropdownMenuItem(text = { Text("Pin to Space") }, leadingIcon = { Icon(Icons.Filled.PushPin, null) }, onClick = { menuOpen = false; store.pinCurrent() })
                        }
                        DropdownMenuItem(text = { Text("Block Element") }, leadingIcon = { Icon(Icons.Filled.Shield, null) }, onClick = { menuOpen = false; store.toggleElementPicker() })
                        DropdownMenuItem(text = { Text("GAP LAN Pairing") }, leadingIcon = { Icon(Icons.Filled.QrCodeScanner, null) }, onClick = { menuOpen = false; store.showLanPairing = true })
                        DropdownMenuItem(text = { Text("Settings") }, leadingIcon = { Icon(Icons.Filled.Settings, null) }, onClick = { menuOpen = false; store.showSettings = true })
                    }
                }
            }
        }
    }
}

@Composable
private fun TabSpaceDrawer(store: BrowserStore, accent: Color) {
    var newSpaceName by remember { mutableStateOf("") }
    Column(modifier = Modifier.padding(16.dp).verticalScroll(rememberScrollState())) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(
                onClick = { store.togglePrivateMode(false) },
                colors = ButtonDefaults.buttonColors(containerColor = if (!store.isPrivateMode) OrangeAccent else CardBg),
                modifier = Modifier.weight(1f),
            ) { Text("Normal") }
            Button(
                onClick = { store.togglePrivateMode(true) },
                colors = ButtonDefaults.buttonColors(containerColor = if (store.isPrivateMode) PurpleAccent else CardBg),
                modifier = Modifier.weight(1f),
            ) { Text("Private") }
        }
        Spacer(Modifier.height(12.dp))
        if (store.isPrivateMode) {
            OutlinedButton(onClick = { store.burnPrivateSession(); store.showDrawer = false }, modifier = Modifier.fillMaxWidth()) {
                Icon(Icons.Filled.Whatshot, contentDescription = null, tint = PurpleAccent)
                Spacer(Modifier.width(6.dp))
                Text("Burn Private Session", color = PurpleAccent)
            }
        } else {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(store.state.spaces) { sp ->
                    Button(
                        onClick = { store.selectSpace(sp.id) },
                        colors = ButtonDefaults.buttonColors(containerColor = if (sp.id == store.activeSpace.id) OrangeAccent else CardBg),
                    ) { Text(sp.name) }
                }
            }
            Spacer(Modifier.height(8.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = newSpaceName,
                    onValueChange = { newSpaceName = it },
                    placeholder = { Text("New space...") },
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
                IconButton(onClick = { store.createSpace(newSpaceName); newSpaceName = "" }) {
                    Icon(Icons.Filled.Add, contentDescription = "Create space", tint = OrangeAccent)
                }
            }
        }
        Spacer(Modifier.height(14.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(if (store.isPrivateMode) "PRIVATE TABS" else "TODAY TABS", color = MutedText, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
            TextButton(onClick = { store.newTab("", store.isPrivateMode); store.showDrawer = false }) {
                Text("+ New Tab", color = accent)
            }
        }
        store.activeTabs.forEach { tab ->
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 4.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(if (tab.id == store.activeTab?.id) accent.copy(0.22f) else CardBg)
                    .clickable { store.selectTab(tab); store.showDrawer = false }
                    .padding(12.dp),
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(tab.title.ifBlank { "Start" }, color = Color.White, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(tab.displayHost, color = MutedText, fontSize = 11.sp)
                }
                IconButton(onClick = { store.closeTab(tab) }) {
                    Icon(Icons.Filled.Close, contentDescription = "Close tab", tint = MutedText)
                }
            }
        }
        Spacer(Modifier.height(24.dp))
    }
}

@Composable
private fun OmniAISheet(store: BrowserStore) {
    var question by remember { mutableStateOf("") }
    Column(modifier = Modifier.padding(16.dp)) {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(store.state.aiConfig.provider.label, color = OrangeAccent, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            Text("<gap:untrusted>", color = Color(0xFF4ADE80), fontSize = 11.sp, fontFamily = FontFamily.Monospace)
        }
        Spacer(Modifier.height(10.dp))
        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            item { OutlinedButton(onClick = { store.sendAiMessage("summarize", "Summarize page", "") }) { Text("Summarize") } }
            item { OutlinedButton(onClick = { store.sendAiMessage("key_points", "Key points", "") }) { Text("Key Points") } }
            item { OutlinedButton(onClick = { store.sendAiMessage("translate_vi", "Translate to Vietnamese", "") }) { Text("Dịch tiếng Việt") } }
        }
        Spacer(Modifier.height(12.dp))
        LazyColumn(modifier = Modifier.fillMaxWidth().height(240.dp)) {
            items(store.aiMessages) { msg ->
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 4.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(if (msg.role == "user") OrangeAccent.copy(0.22f) else CardBg)
                        .padding(12.dp),
                ) {
                    Text(msg.content, color = Color.White, fontSize = 14.sp)
                    if (msg.routeLabel.isNotBlank()) Text(msg.routeLabel, color = MutedText, fontSize = 11.sp)
                }
            }
        }
        Spacer(Modifier.height(10.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = question,
                onValueChange = { question = it },
                placeholder = { Text("Ask about this page...") },
                singleLine = true,
                modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(8.dp))
            Button(
                onClick = {
                    val q = question
                    question = ""
                    if (q.isNotBlank()) store.sendAiMessage("ask", q, q)
                },
                colors = ButtonDefaults.buttonColors(containerColor = OrangeAccent),
            ) { Text("Send") }
        }
        Spacer(Modifier.height(18.dp))
    }
}

@Composable
private fun LanQrPairingSheet(store: BrowserStore) {
    var qrInput by remember { mutableStateOf("") }
    var ipInput by remember { mutableStateOf("") }
    var pairErr by remember { mutableStateOf<String?>(null) }

    val scanLauncher = rememberLauncherForActivityResult(ScanContract()) { result ->
        val contents = result.contents ?: return@rememberLauncherForActivityResult
        qrInput = contents
        pairErr = store.acceptGapQr(contents, ipInput)
    }

    Column(modifier = Modifier.padding(16.dp).verticalScroll(rememberScrollState())) {
        Text("GAP v2.2.0 LAN PQC Pairing", color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(8.dp))
        store.gapIdentity?.let { ident ->
            Text("Algorithm: ${ident.keyAlgorithm}", color = MutedText, fontSize = 12.sp)
            Text("Fingerprint: ${ident.fingerprint}", color = Color(0xFF4ADE80), fontSize = 11.sp, fontFamily = FontFamily.Monospace)
        }
        Spacer(Modifier.height(12.dp))
        Button(
            onClick = { scanLauncher.launch(ScanOptions().setPrompt("Scan Desktop GAP QR Code").setBeepEnabled(false)) },
            colors = ButtonDefaults.buttonColors(containerColor = OrangeAccent),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Icon(Icons.Filled.QrCodeScanner, contentDescription = null)
            Spacer(Modifier.width(6.dp))
            Text("Scan QR from Mac / NixOS")
        }
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(value = qrInput, onValueChange = { qrInput = it }, label = { Text("Or paste gap-pair:// URI") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(value = ipInput, onValueChange = { ipInput = it }, label = { Text("Optional pinned IP") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(8.dp))
        Button(onClick = { pairErr = store.acceptGapQr(qrInput, ipInput) }, modifier = Modifier.fillMaxWidth()) { Text("Pair Peer") }
        pairErr?.let { Text(it, color = Color(0xFFF87171), fontSize = 12.sp) }
        Spacer(Modifier.height(14.dp))
        Text("Paired Peers (${store.gapPeers.size})", color = MutedText, fontSize = 12.sp)
        store.gapPeers.forEach { peer ->
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 4.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(CardBg)
                    .padding(12.dp),
            ) {
                Text("${peer.peerId} (${peer.trustTier})", color = Color.White, fontWeight = FontWeight.SemiBold)
                Text(peer.endpoint, color = MutedText, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(onClick = { store.sendTabToDesktop(peer.peerId) }) { Text("Send Tab") }
                    TextButton(onClick = { store.pullDesktopTabs(peer.peerId) }) { Text("Pull Tabs") }
                    IconButton(onClick = { store.revokeGapPeer(peer.peerId) }) {
                        Icon(Icons.Filled.Delete, contentDescription = "Revoke", tint = Color(0xFFF87171))
                    }
                }
            }
        }
        Spacer(Modifier.height(18.dp))
    }
}

@Composable
private fun SettingsSheet(
    store: BrowserStore,
    onRequestBiometricUnlock: (onSuccess: () -> Unit) -> Unit,
) {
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

    Column(modifier = Modifier.padding(16.dp).verticalScroll(rememberScrollState())) {
        Text("Settings · Core ${RustCoreBridge.coreVersion}", color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(12.dp))
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("AdGuard Shields", color = Color.White)
            Switch(checked = store.state.adblockEnabled, onCheckedChange = { store.updateSettings(adblockEnabled = it) })
        }
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("Strip tracking params", color = Color.White)
            Switch(checked = store.state.stripTrackingEnabled, onCheckedChange = { store.updateSettings(stripTrackingEnabled = it) })
        }
        OutlinedTextField(value = userRules, onValueChange = { userRules = it }, label = { Text("AdGuard user rules") }, minLines = 3, modifier = Modifier.fillMaxWidth())
        TextButton(onClick = { store.clearBrowsingData() }) { Text("Clear cache & cookies", color = Color(0xFFF87171)) }

        HorizontalDivider(modifier = Modifier.padding(vertical = 10.dp))
        Text("E2EE Cloud Sync (GitHub Private Repo)", color = OrangeAccent, fontWeight = FontWeight.SemiBold)
        OutlinedTextField(value = repoSlug, onValueChange = { repoSlug = it }, label = { Text("owner/repo-private") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(value = githubPat, onValueChange = { githubPat = it }, label = { Text("GitHub PAT (AndroidKeyStore)") }, visualTransformation = PasswordVisualTransformation(), singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(value = syncPass, onValueChange = { syncPass = it }, label = { Text("Passphrase (>= 8 chars)") }, visualTransformation = PasswordVisualTransformation(), singleLine = true, modifier = Modifier.fillMaxWidth())
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 6.dp)) {
            OutlinedButton(onClick = { saveAll(); store.pullSync() }, enabled = !store.isSyncing, modifier = Modifier.weight(1f)) { Text("Pull") }
            Button(onClick = { saveAll(); store.pushSync() }, enabled = !store.isSyncing, modifier = Modifier.weight(1f)) { Text("Push") }
        }
        Text(store.state.syncConfig.lastSyncStatus, color = MutedText, fontSize = 12.sp)

        HorizontalDivider(modifier = Modifier.padding(vertical = 10.dp))
        Text("Omni AI Provider", color = OrangeAccent, fontWeight = FontWeight.SemiBold)
        LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            items(MobileAIProvider.entries) { p ->
                OutlinedButton(onClick = { store.updateSettings(aiConfig = store.state.aiConfig.copy(provider = p)) }) {
                    Text(p.wire, color = if (store.state.aiConfig.provider == p) OrangeAccent else Color.White)
                }
            }
        }
        OutlinedTextField(value = aiEndpoint, onValueChange = { aiEndpoint = it }, label = { Text("Endpoint") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(value = aiModel, onValueChange = { aiModel = it }, label = { Text("Model") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(value = aiKey, onValueChange = { aiKey = it }, label = { Text("API Key (AndroidKeyStore)") }, visualTransformation = PasswordVisualTransformation(), singleLine = true, modifier = Modifier.fillMaxWidth())

        HorizontalDivider(modifier = Modifier.padding(vertical = 10.dp))
        Text("Vault Passwords", color = OrangeAccent, fontWeight = FontWeight.SemiBold)
        if (!store.vaultUnlocked) {
            Button(onClick = { onRequestBiometricUnlock { store.loadVaultFromSecureStore() } }) { Text("Unlock with Biometrics") }
        } else {
            val cb = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            if (store.vaultCredentials.isEmpty()) Text("No credentials synced yet.", color = MutedText, fontSize = 12.sp)
            store.vaultCredentials.forEach { cred ->
                Row(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(cred.origin, color = Color.White, fontSize = 13.sp)
                        Text(cred.username, color = MutedText, fontSize = 11.sp)
                    }
                    TextButton(onClick = {
                        cb.setPrimaryClip(ClipData.newPlainText("password", cred.password))
                        store.toast("Copied password")
                    }) { Text("Copy") }
                }
            }
        }

        Spacer(Modifier.height(12.dp))
        Button(onClick = { saveAll(); store.showSettings = false }, modifier = Modifier.fillMaxWidth(), colors = ButtonDefaults.buttonColors(containerColor = OrangeAccent)) {
            Text("Save Settings")
        }
        Spacer(Modifier.height(22.dp))
    }
}

@Composable
private fun ReaderSheet(store: BrowserStore) {
    Column(modifier = Modifier.padding(20.dp).verticalScroll(rememberScrollState())) {
        Text(store.readerTitle.ifBlank { "Reader Mode" }, color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(12.dp))
        Text(store.readerContent, color = Color(0xFFE4E4E7), fontSize = 16.sp, lineHeight = 26.sp)
        Spacer(Modifier.height(18.dp))
        Button(onClick = { store.showReader = false; store.showAiSheet = true }, colors = ButtonDefaults.buttonColors(containerColor = OrangeAccent)) {
            Text("Summarize with Omni AI")
        }
        Spacer(Modifier.height(24.dp))
    }
}
