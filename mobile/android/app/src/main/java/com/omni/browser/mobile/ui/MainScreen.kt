package com.omni.browser.mobile.ui

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.print.PrintAttributes
import android.print.PrintManager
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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.KeyboardArrowUp
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.WifiOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.omni.browser.mobile.MainActivity
import com.omni.browser.mobile.R
import com.omni.browser.mobile.browser.OmniWebViewContainer
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.BuiltInShields
import com.omni.browser.mobile.core.SettingsPage
import com.omni.browser.mobile.core.TabLoadError
import com.omni.browser.mobile.ui.components.BookmarksSheet
import com.omni.browser.mobile.ui.components.BottomChromeBar
import com.omni.browser.mobile.ui.components.DownloadsSheet
import com.omni.browser.mobile.ui.components.HistorySheet
import com.omni.browser.mobile.ui.components.LanQrPairingSheet
import com.omni.browser.mobile.ui.components.LinkContextSheet
import com.omni.browser.mobile.ui.components.OmniAISheet
import com.omni.browser.mobile.ui.components.QuickMenuSheet
import com.omni.browser.mobile.ui.components.ReaderScreen
import com.omni.browser.mobile.ui.components.SearchOverlay
import com.omni.browser.mobile.ui.components.SettingsScreen
import com.omni.browser.mobile.ui.components.SiteInfoSheet
import com.omni.browser.mobile.ui.components.StartPage
import com.omni.browser.mobile.ui.components.TabSwitcherScreen
import com.omni.browser.mobile.ui.i18n.OmniI18n
import com.omni.browser.mobile.ui.theme.OmniTheme

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MainScreen(
    store: BrowserStore,
    onFileChooser: (callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams) -> Boolean,
    onRequestBiometricUnlock: (onSuccess: () -> Unit) -> Unit,
) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    val ctx = LocalContext.current
    val anyOverlayOpen = store.showDrawer || store.showQuickMenu || store.showSiteInfoSheet ||
        store.showBookmarksSheet || store.showDownloadsSheet || store.showAiSheet ||
        store.showLanPairing || store.showSettings || store.showReader || store.showHistorySheet ||
        store.linkContextTarget != null || store.pendingJsDialog != null
    val hasActiveWebTab = store.activeTab != null && !store.activeTab!!.isStartPage

    // Priority Android Back Chain
    BackHandler(
        enabled = store.fullscreenCustomView != null ||
            store.findInPageVisible ||
            store.isSearchOverlayOpen ||
            store.elementPickerActive ||
            anyOverlayOpen ||
            store.canGoBack,
    ) {
        when {
            store.fullscreenCustomView != null -> {
                store.fullscreenCustomViewCallback?.onCustomViewHidden()
                store.fullscreenCustomView = null
                store.fullscreenCustomViewCallback = null
            }
            store.pendingJsDialog != null -> {
                store.pendingJsDialog?.result?.cancel()
                store.pendingJsDialog = null
            }
            store.linkContextTarget != null -> store.linkContextTarget = null
            store.findInPageVisible -> store.closeFindInPage()
            store.isSearchOverlayOpen -> store.isSearchOverlayOpen = false
            store.elementPickerActive -> store.toggleElementPicker()
            store.showQuickMenu -> store.showQuickMenu = false
            store.showSiteInfoSheet -> store.showSiteInfoSheet = false
            store.showBookmarksSheet -> store.showBookmarksSheet = false
            store.showDownloadsSheet -> store.showDownloadsSheet = false
            store.showAiSheet -> store.showAiSheet = false
            store.showLanPairing -> store.showLanPairing = false
            store.showHistorySheet -> store.showHistorySheet = false
            store.showReader -> store.showReader = false
            store.showSettings -> {
                if (store.settingsPage != SettingsPage.HUB) store.settingsPage = SettingsPage.HUB
                else store.showSettings = false
            }
            store.showDrawer -> store.showDrawer = false
            store.canGoBack -> store.goBack()
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(p.bg),
    ) {
        // Primary browser shell: docked bar NEVER covers content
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
                            onSearchInstead = {
                                val host = BuiltInShields.extractHost(err.url).ifBlank { err.url }
                                store.navigate(host.replace(".", " "))
                            },
                            onGoHome = { store.goHome() },
                        )
                    }
                } else {
                    StartPage(
                        store = store,
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }

            // Bottom-anchored Find in Page bar right above BottomChromeBar
            if (store.findInPageVisible) {
                FindInPageBar(store = store)
            }

            BottomChromeBar(store = store)
        }

        // Toast / Snackbar banner with optional Undo action
        store.statusToast?.let { msg ->
            Surface(
                color = p.surfaceElevated,
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .navigationBarsPadding()
                    .padding(bottom = 74.dp, start = 16.dp, end = 16.dp)
                    .border(1.dp, p.border, RoundedCornerShape(14.dp)),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.padding(start = 14.dp, end = if (store.statusToastActionLabel != null) 6.dp else 14.dp, top = 6.dp, bottom = 6.dp),
                ) {
                    Text(
                        text = msg,
                        color = p.ink,
                        fontSize = 13.sp,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    store.statusToastActionLabel?.let { label ->
                        TextButton(onClick = { store.statusToastAction?.invoke() }) {
                            Text(label, color = p.accent, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                        }
                    }
                }
            }
        }

        // Full-Screen Experiences
        if (store.showDrawer) TabSwitcherScreen(store = store)
        if (store.showReader) ReaderScreen(store = store)
        if (store.showSettings) SettingsScreen(store = store, onRequestBiometricUnlock = onRequestBiometricUnlock)
        if (store.isSearchOverlayOpen) SearchOverlay(store = store)

        // Fullscreen HTML5 Video Host
        store.fullscreenCustomView?.let { customView ->
            FullscreenVideoHost(customView = customView)
        }

        // JS Alert / Confirm Dialog
        store.pendingJsDialog?.let { dlg ->
            AlertDialog(
                onDismissRequest = {
                    dlg.result.cancel()
                    store.pendingJsDialog = null
                },
                containerColor = p.surface,
                title = { Text(dlg.origin, color = p.ink, fontWeight = FontWeight.SemiBold) },
                text = { Text(dlg.message, color = p.inkMuted, fontSize = 14.sp) },
                confirmButton = {
                    Button(
                        onClick = {
                            dlg.result.confirm()
                            store.pendingJsDialog = null
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                    ) { Text("OK") }
                },
                dismissButton = if (dlg.isConfirm) {
                    {
                        TextButton(onClick = {
                            dlg.result.cancel()
                            store.pendingJsDialog = null
                        }) { Text(s.cancel, color = p.inkMuted) }
                    }
                } else null,
            )
        }

        // Web permission confirmation dialog (Camera / Mic / Protected Media)
        store.pendingWebPermission?.let { permReq ->
            val origin = permReq.origin?.toString().orEmpty().ifBlank { "This website" }
            val perms = permReq.resources?.joinToString(", ") { it.substringAfterLast('.') }.orEmpty()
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

        // Decisive Bottom Sheets
        if (store.showQuickMenu) {
            ModalBottomSheet(
                onDismissRequest = { store.showQuickMenu = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = p.surface,
            ) {
                QuickMenuSheet(
                    store = store,
                    onPrintPage = { printActivePage(ctx, store) },
                    onAddToHome = { pinActivePageShortcut(ctx, store) },
                )
            }
        }

        if (store.showSiteInfoSheet) {
            ModalBottomSheet(
                onDismissRequest = { store.showSiteInfoSheet = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = p.surface,
            ) { SiteInfoSheet(store = store) }
        }

        if (store.showBookmarksSheet) {
            ModalBottomSheet(
                onDismissRequest = { store.showBookmarksSheet = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = p.surface,
            ) { BookmarksSheet(store = store) }
        }

        if (store.showDownloadsSheet) {
            ModalBottomSheet(
                onDismissRequest = { store.showDownloadsSheet = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = p.surface,
            ) { DownloadsSheet(store = store) }
        }

        if (store.showAiSheet) {
            ModalBottomSheet(
                onDismissRequest = { store.showAiSheet = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = p.surface,
            ) { OmniAISheet(store = store) }
        }

        if (store.showLanPairing) {
            ModalBottomSheet(
                onDismissRequest = { store.showLanPairing = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = p.surface,
            ) { LanQrPairingSheet(store = store) }
        }

        if (store.showHistorySheet) {
            ModalBottomSheet(
                onDismissRequest = { store.showHistorySheet = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = p.surface,
            ) { HistorySheet(store = store) }
        }

        store.linkContextTarget?.let { target ->
            ModalBottomSheet(
                onDismissRequest = { store.linkContextTarget = null },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = p.surface,
            ) {
                LinkContextSheet(
                    target = target,
                    store = store,
                    onDismiss = { store.linkContextTarget = null },
                )
            }
        }
    }
}

private fun printActivePage(ctx: Context, store: BrowserStore) {
    val wv = store.activeWebView ?: return store.toast("Open a webpage first.")
    val title = store.pageTitle.ifBlank { "Omni Page" }
    runCatching {
        val pm = ctx.getSystemService(Context.PRINT_SERVICE) as PrintManager
        pm.print(title, wv.createPrintDocumentAdapter(title), PrintAttributes.Builder().build())
    }.onFailure { store.toast("Print unavailable.") }
}

private fun pinActivePageShortcut(ctx: Context, store: BrowserStore) {
    val tab = store.activeTab ?: return
    if (tab.url.isBlank()) return
    if (!ShortcutManagerCompat.isRequestPinShortcutSupported(ctx)) {
        store.toast("Home shortcuts not supported by launcher.")
        return
    }
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(tab.url)).apply {
        setClassName(ctx.packageName, MainActivity::class.java.name)
    }
    val info = ShortcutInfoCompat.Builder(ctx, "omni-${tab.url.hashCode()}")
        .setShortLabel(tab.title.ifBlank { tab.displayHost }.take(24))
        .setIcon(IconCompat.createWithResource(ctx, R.mipmap.ic_launcher))
        .setIntent(intent)
        .build()
    ShortcutManagerCompat.requestPinShortcut(ctx, info, null)
    store.toast("Requested Home screen shortcut")
}

@Composable
private fun FindInPageBar(store: BrowserStore) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .background(p.surface)
            .imePadding()
            .padding(horizontal = 10.dp, vertical = 6.dp),
    ) {
        OutlinedTextField(
            value = store.findQuery,
            onValueChange = { store.updateFindQuery(it) },
            placeholder = { Text(s.findInPage, color = p.inkMuted, fontSize = 13.sp) },
            singleLine = true,
            shape = RoundedCornerShape(999.dp),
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
            Icon(Icons.Rounded.KeyboardArrowUp, contentDescription = "Previous", tint = p.ink)
        }
        IconButton(onClick = { store.findNext(true) }, modifier = Modifier.size(36.dp)) {
            Icon(Icons.Rounded.KeyboardArrowDown, contentDescription = "Next", tint = p.ink)
        }
        IconButton(onClick = { store.closeFindInPage() }, modifier = Modifier.size(36.dp)) {
            Icon(Icons.Rounded.Close, contentDescription = "Close find", tint = p.ink)
        }
    }
}

@Composable
private fun ElementPickerBanner(store: BrowserStore) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
        modifier = Modifier
            .fillMaxWidth()
            .background(p.shield.copy(alpha = 0.18f))
            .padding(horizontal = 14.dp, vertical = 6.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Rounded.Shield, contentDescription = null, tint = p.shield, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(8.dp))
            Text("Tap any page element to hide it", color = p.ink, fontSize = 12.sp, fontWeight = FontWeight.Medium)
        }
        TextButton(onClick = { store.toggleElementPicker() }) {
            Text(s.done, color = p.shield, fontWeight = FontWeight.Bold, fontSize = 12.sp)
        }
    }
}

@Composable
private fun TabErrorOverlay(
    error: TabLoadError,
    onRetry: () -> Unit,
    onSearchInstead: () -> Unit,
    onGoHome: () -> Unit,
) {
    val p = OmniTheme.palette
    val s = OmniI18n.strings
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .fillMaxSize()
            .background(p.bg)
            .padding(24.dp),
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Icon(Icons.Rounded.WifiOff, contentDescription = null, tint = p.danger, modifier = Modifier.size(44.dp))
            Text(s.errorTitle, color = p.ink, fontSize = 20.sp, fontWeight = FontWeight.Bold)
            if (error.url.isNotBlank()) {
                Text(
                    text = error.url,
                    color = p.ink,
                    fontSize = 12.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    textAlign = TextAlign.Center,
                )
            }
            Text(
                text = error.description,
                color = p.inkMuted,
                fontSize = 13.sp,
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(6.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(
                    onClick = onRetry,
                    colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                    shape = RoundedCornerShape(12.dp),
                ) {
                    Icon(Icons.Rounded.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(s.retry, fontWeight = FontWeight.SemiBold)
                }
                OutlinedButton(onClick = onSearchInstead, shape = RoundedCornerShape(12.dp)) {
                    Icon(Icons.Rounded.Search, contentDescription = null, tint = p.ink, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(s.searchInstead, color = p.ink)
                }
            }
            TextButton(onClick = onGoHome) {
                Icon(Icons.Rounded.Home, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(5.dp))
                Text(s.goHome, color = p.inkMuted, fontSize = 13.sp)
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
