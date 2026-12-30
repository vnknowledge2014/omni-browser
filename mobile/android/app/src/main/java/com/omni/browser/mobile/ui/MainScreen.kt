package com.omni.browser.mobile.ui

import android.app.Activity
import android.net.Uri
import android.view.ViewGroup
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.widget.FrameLayout
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.WifiOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.omni.browser.mobile.browser.OmniWebViewContainer
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.TabLoadError
import com.omni.browser.mobile.ui.components.BottomChromeBar
import com.omni.browser.mobile.ui.components.HistorySheet
import com.omni.browser.mobile.ui.components.LanQrPairingSheet
import com.omni.browser.mobile.ui.components.OmniAISheet
import com.omni.browser.mobile.ui.components.QuickMenuSheet
import com.omni.browser.mobile.ui.components.ReaderSheet
import com.omni.browser.mobile.ui.components.SearchOverlay
import com.omni.browser.mobile.ui.components.SettingsSheet
import com.omni.browser.mobile.ui.components.StartPage
import com.omni.browser.mobile.ui.components.TabGridSheet
import com.omni.browser.mobile.ui.theme.OmniTheme

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MainScreen(
    store: BrowserStore,
    onFileChooser: (callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams) -> Boolean,
    onRequestBiometricUnlock: (onSuccess: () -> Unit) -> Unit,
) {
    val p = OmniTheme.palette
    val anySheetOpen = store.showDrawer || store.showQuickMenu || store.showAiSheet ||
        store.showLanPairing || store.showSettings || store.showReader || store.showHistorySheet
    val hasActiveWebTab = store.activeTab != null && !store.activeTab!!.isStartPage

    // Complete Android Back navigation chain
    BackHandler(
        enabled = store.fullscreenCustomView != null ||
            store.findInPageVisible ||
            store.isSearchOverlayOpen ||
            store.elementPickerActive ||
            anySheetOpen ||
            store.canGoBack,
    ) {
        when {
            store.fullscreenCustomView != null -> {
                store.fullscreenCustomViewCallback?.onCustomViewHidden()
                store.fullscreenCustomView = null
                store.fullscreenCustomViewCallback = null
            }
            store.findInPageVisible -> store.closeFindInPage()
            store.isSearchOverlayOpen -> store.isSearchOverlayOpen = false
            store.elementPickerActive -> store.toggleElementPicker()
            store.showQuickMenu -> store.showQuickMenu = false
            store.showDrawer -> store.showDrawer = false
            store.showAiSheet -> store.showAiSheet = false
            store.showLanPairing -> store.showLanPairing = false
            store.showSettings -> store.showSettings = false
            store.showReader -> store.showReader = false
            store.showHistorySheet -> store.showHistorySheet = false
            store.canGoBack -> store.goBack()
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(p.bg),
    ) {
        // Docked vertical browser shell: BottomChromeBar NEVER covers webpage content
        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding(),
        ) {
            if (store.isLoading && store.progress in 1..99) {
                LinearProgressIndicator(
                    progress = { store.progress / 100f },
                    modifier = Modifier.fillMaxWidth().height(2.5.dp),
                    color = p.accent,
                    trackColor = p.surface,
                )
            }

            if (store.findInPageVisible) {
                FindInPageBar(store = store)
            }

            if (store.elementPickerActive) {
                ElementPickerBanner(store = store)
            }

            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                val tab = store.activeTab
                if (hasActiveWebTab && tab != null) {
                    OmniWebViewContainer(
                        tab = tab,
                        store = store,
                        onFileChooser = onFileChooser,
                        modifier = Modifier.fillMaxSize(),
                    )
                    val err = store.activeTabError
                    if (err != null && err.tabId == tab.id) {
                        TabErrorOverlay(
                            error = err,
                            onRetry = { store.retryActiveTab() },
                        )
                    }
                } else {
                    StartPage(
                        store = store,
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }

            BottomChromeBar(store = store)
        }

        // Toast / Snackbar banner with optional Undo action
        store.statusToast?.let { msg ->
            Surface(
                color = p.surfaceElevated,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .navigationBarsPadding()
                    .padding(bottom = 72.dp, start = 16.dp, end = 16.dp)
                    .border(1.dp, p.border, RoundedCornerShape(12.dp)),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.padding(start = 16.dp, end = 8.dp, top = 6.dp, bottom = 6.dp),
                ) {
                    Text(
                        text = msg,
                        color = p.ink,
                        fontSize = 13.sp,
                        modifier = Modifier.padding(end = if (store.statusToastActionLabel != null) 8.dp else 8.dp),
                    )
                    store.statusToastActionLabel?.let { label ->
                        TextButton(onClick = { store.statusToastAction?.invoke() }) {
                            Text(label, color = p.accent, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                        }
                    }
                }
            }
        }

        // Fullscreen Search & Omnibox Overlay
        if (store.isSearchOverlayOpen) {
            SearchOverlay(store = store)
        }

        // Fullscreen HTML5 Video Container
        store.fullscreenCustomView?.let { customView ->
            FullscreenVideoHost(customView = customView)
        }

        // Web permission confirmation dialog (Camera / Mic / Protected Media)
        store.pendingWebPermission?.let { permReq ->
            val origin = permReq.origin?.toString().orEmpty().ifBlank { "This website" }
            val perms = permReq.resources?.joinToString(", ") {
                it.substringAfterLast('.')
            }.orEmpty()
            AlertDialog(
                onDismissRequest = {
                    permReq.deny()
                    store.pendingWebPermission = null
                },
                containerColor = p.surface,
                title = { Text("Permission Request", color = p.ink) },
                text = { Text("$origin wants to access: $perms", color = p.inkMuted, fontSize = 14.sp) },
                confirmButton = {
                    Button(
                        onClick = {
                            permReq.grant(permReq.resources)
                            store.pendingWebPermission = null
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                    ) { Text("Allow") }
                },
                dismissButton = {
                    TextButton(onClick = {
                        permReq.deny()
                        store.pendingWebPermission = null
                    }) { Text("Deny", color = p.inkMuted) }
                },
            )
        }

        // Modal Sheets (all skipPartiallyExpanded for decisive one-hand ergonomics)
        if (store.showDrawer) {
            ModalBottomSheet(
                onDismissRequest = { store.showDrawer = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = p.surface,
            ) {
                TabGridSheet(store = store)
            }
        }

        if (store.showQuickMenu) {
            ModalBottomSheet(
                onDismissRequest = { store.showQuickMenu = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = p.surface,
            ) {
                QuickMenuSheet(store = store)
            }
        }

        if (store.showAiSheet) {
            ModalBottomSheet(
                onDismissRequest = { store.showAiSheet = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = p.surface,
            ) {
                OmniAISheet(store = store)
            }
        }

        if (store.showLanPairing) {
            ModalBottomSheet(
                onDismissRequest = { store.showLanPairing = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = p.surface,
            ) {
                LanQrPairingSheet(store = store)
            }
        }

        if (store.showSettings) {
            ModalBottomSheet(
                onDismissRequest = { store.showSettings = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = p.surface,
            ) {
                SettingsSheet(store = store, onRequestBiometricUnlock = onRequestBiometricUnlock)
            }
        }

        if (store.showReader) {
            ModalBottomSheet(
                onDismissRequest = { store.showReader = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = p.surface,
            ) {
                ReaderSheet(store = store)
            }
        }

        if (store.showHistorySheet) {
            ModalBottomSheet(
                onDismissRequest = { store.showHistorySheet = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = p.surface,
            ) {
                HistorySheet(store = store)
            }
        }
    }
}

@Composable
private fun FindInPageBar(store: BrowserStore) {
    val p = OmniTheme.palette
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .background(p.surface)
            .padding(horizontal = 10.dp, vertical = 6.dp),
    ) {
        OutlinedTextField(
            value = store.findQuery,
            onValueChange = { store.updateFindQuery(it) },
            placeholder = { Text("Find in page...", color = p.inkMuted, fontSize = 13.sp) },
            singleLine = true,
            shape = RoundedCornerShape(10.dp),
            colors = OutlinedTextFieldDefaults.colors(
                focusedContainerColor = p.surfaceElevated,
                unfocusedContainerColor = p.surfaceElevated,
                focusedBorderColor = p.accent,
                unfocusedBorderColor = p.border,
                focusedTextColor = p.ink,
                unfocusedTextColor = p.ink,
                cursorColor = p.accent,
            ),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { store.findNext(true) }),
            modifier = Modifier.weight(1f),
        )
        if (store.findQuery.isNotBlank()) {
            Text(
                text = "${store.findMatchIndex}/${store.findMatchCount}",
                color = p.inkMuted,
                fontSize = 12.sp,
                modifier = Modifier.padding(horizontal = 8.dp),
            )
        }
        IconButton(onClick = { store.findNext(false) }, modifier = Modifier.size(36.dp)) {
            Icon(Icons.Filled.KeyboardArrowUp, contentDescription = "Previous", tint = p.ink)
        }
        IconButton(onClick = { store.findNext(true) }, modifier = Modifier.size(36.dp)) {
            Icon(Icons.Filled.KeyboardArrowDown, contentDescription = "Next", tint = p.ink)
        }
        IconButton(onClick = { store.closeFindInPage() }, modifier = Modifier.size(36.dp)) {
            Icon(Icons.Filled.Close, contentDescription = "Close find", tint = p.ink)
        }
    }
}

@Composable
private fun ElementPickerBanner(store: BrowserStore) {
    val p = OmniTheme.palette
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
        modifier = Modifier
            .fillMaxWidth()
            .background(p.shield.copy(alpha = 0.18f))
            .padding(horizontal = 14.dp, vertical = 6.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Filled.Shield, contentDescription = null, tint = p.shield, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(8.dp))
            Text("Tap any page element to hide it", color = p.ink, fontSize = 12.sp, fontWeight = FontWeight.Medium)
        }
        TextButton(onClick = { store.toggleElementPicker() }) {
            Text("Done", color = p.shield, fontWeight = FontWeight.Bold, fontSize = 12.sp)
        }
    }
}

@Composable
private fun TabErrorOverlay(error: TabLoadError, onRetry: () -> Unit) {
    val p = OmniTheme.palette
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .fillMaxSize()
            .background(p.bg)
            .padding(24.dp),
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(Icons.Filled.WifiOff, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(44.dp))
            Spacer(Modifier.height(14.dp))
            Text("Couldn't load page", color = p.ink, fontSize = 20.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(6.dp))
            Text(
                text = error.description,
                color = p.inkMuted,
                fontSize = 13.sp,
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(18.dp))
            Button(
                onClick = onRetry,
                colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                shape = RoundedCornerShape(12.dp),
            ) {
                Icon(Icons.Filled.Refresh, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text("Retry", fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun FullscreenVideoHost(customView: android.view.View) {
    val view = LocalView.current
    DisposableEffect(Unit) {
        val window = (view.context as? Activity)?.window
        val controller = window?.let { WindowCompat.getInsetsController(it, view) }
        controller?.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller?.hide(WindowInsetsCompat.Type.systemBars())
        onDispose {
            controller?.show(WindowInsetsCompat.Type.systemBars())
        }
    }

    AndroidView(
        modifier = Modifier.fillMaxSize().background(Color.Black),
        factory = { context ->
            FrameLayout(context).apply {
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                )
            }
        },
        update = { host ->
            if (customView.parent !== host) {
                (customView.parent as? ViewGroup)?.removeView(customView)
                host.removeAllViews()
                host.addView(
                    customView,
                    FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    ),
                )
            }
        },
    )
}
