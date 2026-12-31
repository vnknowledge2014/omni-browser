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
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.viewinterop.AndroidView
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.MobileTab
import com.omni.browser.mobile.ui.theme.OmniTheme

@Composable
fun OmniWebViewContainer(
    tab: MobileTab,
    store: BrowserStore,
    onFileChooser: (callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams) -> Boolean,
    modifier: Modifier = Modifier,
) {
    val palette = OmniTheme.palette

    LaunchedEffect(tab.id) {
        store.webViewManager.pauseInactive(tab.id)
    }

    DisposableEffect(tab.id) {
        onDispose {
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
            val container = FrameLayout(context).apply {
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                )
            }
            SwipeRefreshLayout(context).apply {
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                )
                setProgressBackgroundColorSchemeColor(palette.surfaceElevated.toArgb())
                setColorSchemeColors(palette.accent.toArgb())
                addView(container)
                setOnRefreshListener {
                    store.activeWebView?.reload()
                }
                tag = container
            }
        },
        update = { swipeRefresh ->
            val host = swipeRefresh.tag as FrameLayout
            val wv = store.webViewManager.getOrCreate(
                context = swipeRefresh.context,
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
            swipeRefresh.setProgressBackgroundColorSchemeColor(palette.surfaceElevated.toArgb())
            swipeRefresh.setColorSchemeColors(palette.accent.toArgb())
            swipeRefresh.setOnChildScrollUpCallback { _, _ -> wv.canScrollVertically(-1) }
            swipeRefresh.isRefreshing = store.isLoading && swipeRefresh.isRefreshing

            store.activeWebView = wv
            store.updateNavState(wv)
            store.webViewManager.pauseInactive(tab.id)
            if (wv.url.isNullOrBlank() && tab.url.isNotBlank()) {
                wv.loadUrl(tab.url)
            }
        },
    )
}
