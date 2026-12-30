package com.omni.browser.mobile.browser

import android.net.Uri
import android.view.ViewGroup
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.widget.FrameLayout
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.MobileTab

@Composable
fun OmniWebViewContainer(
    tab: MobileTab,
    store: BrowserStore,
    onFileChooser: (callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams) -> Boolean,
    modifier: Modifier = Modifier,
) {
    LaunchedEffect(tab.id) {
        store.webViewManager.pauseInactive(tab.id)
    }

    DisposableEffect(tab.id) {
        onDispose {
            // Keep WebView alive inside WebViewManager for instant, zero-reload tab switching.
            store.webViewManager.get(tab.id)?.let { wv ->
                if (store.activeWebView === wv && store.activeTab?.id != tab.id) {
                    store.activeWebView = null
                }
            }
        }
    }

    AndroidView(
        modifier = modifier,
        factory = { context ->
            FrameLayout(context).apply {
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                )
            }
        },
        update = { host ->
            val wv = store.webViewManager.getOrCreate(
                context = host.context,
                tab = tab,
                store = store,
                onFileChooser = onFileChooser,
            )
            if (wv.parent !== host) {
                (wv.parent as? ViewGroup)?.removeView(wv)
                host.removeAllViews()
                host.addView(
                    wv,
                    FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    ),
                )
            }
            store.activeWebView = wv
            store.updateNavState(wv)
            store.webViewManager.pauseInactive(tab.id)
            if (wv.url.isNullOrBlank() && tab.url.isNotBlank()) {
                wv.loadUrl(tab.url)
            }
        },
    )
}
