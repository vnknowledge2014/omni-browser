package com.omni.browser.mobile.browser

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.MobileTab
import com.omni.browser.mobile.core.RustCoreBridge
import com.omni.browser.mobile.core.TabMode
import java.io.ByteArrayInputStream
import java.net.URI

private class PickerBridge(private val store: BrowserStore) {
    @JavascriptInterface
    fun postRule(rule: String) {
        store.activeWebView?.post {
            store.elementPickerActive = false
            store.appendAdguardRule(rule)
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun OmniWebViewContainer(
    tab: MobileTab,
    store: BrowserStore,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val webView = remember(tab.id) {
        WebView(context).apply {
            setBackgroundColor(android.graphics.Color.parseColor("#0D0D12"))
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = tab.mode != TabMode.PRIVATE
                cacheMode = if (tab.mode == TabMode.PRIVATE) WebSettings.LOAD_NO_CACHE else WebSettings.LOAD_DEFAULT
                databaseEnabled = tab.mode != TabMode.PRIVATE
                builtInZoomControls = true
                displayZoomControls = false
                loadWithOverviewMode = true
                useWideViewPort = true
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            }
            addJavascriptInterface(PickerBridge(store), "OmniPicker")
            setOnScrollChangeListener { _: View, _: Int, scrollY: Int, _: Int, oldScrollY: Int ->
                val delta = scrollY - oldScrollY
                if (delta > 16 && scrollY > 48 && !store.isBottomBarCollapsed) {
                    store.isBottomBarCollapsed = true
                } else if (delta < -16 && store.isBottomBarCollapsed) {
                    store.isBottomBarCollapsed = false
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onProgressChanged(view: WebView?, newProgress: Int) {
                    if (store.activeTab?.id == tab.id) {
                        store.progress = newProgress
                    }
                }

                override fun onReceivedTitle(view: WebView?, title: String?) {
                    store.updateTabMeta(tab.id, title.orEmpty(), view?.url.orEmpty())
                }
            }
            webViewClient = object : WebViewClient() {
                override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                    if (store.activeTab?.id == tab.id) {
                        store.isLoading = true
                        if (!url.isNullOrBlank()) store.pageUrl = url
                    }
                }

                override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                    val reqUrl = request?.url?.toString() ?: return false
                    if (!reqUrl.startsWith("http://") && !reqUrl.startsWith("https://")) return true
                    if (store.state.stripTrackingEnabled && request.isForMainFrame) {
                        val (cleaned, count, changed) = RustCoreBridge.stripTracking(reqUrl)
                        if (changed) {
                            store.strippedParamsCount += count
                            view?.loadUrl(cleaned)
                            return true
                        }
                    }
                    return false
                }

                override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
                    if (!store.state.adblockEnabled || request == null) return null
                    val reqUrl = request.url?.toString() ?: return null
                    if (request.isForMainFrame) return null
                    val pageHost = runCatching { URI(store.pageUrl).host.orEmpty() }.getOrDefault("")
                    val blocked = RustCoreBridge.shouldBlockRequest(
                        url = reqUrl,
                        pageHost = pageHost,
                        userRules = store.state.adguardUserRules,
                        enabledBuiltin = true,
                    )
                    if (blocked) {
                        view?.post { store.blockedCount += 1 }
                        return WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))
                    }
                    return null
                }

                override fun onPageFinished(view: WebView?, url: String?) {
                    if (store.activeTab?.id == tab.id) {
                        store.isLoading = false
                    }
                    store.updateTabMeta(tab.id, view?.title.orEmpty(), url.orEmpty())
                    if (store.state.adblockEnabled && !url.isNullOrBlank()) {
                        val host = runCatching { URI(url).host.orEmpty() }.getOrDefault("")
                        if (host.isNotBlank()) {
                            val css = RustCoreBridge.cosmeticCss(store.state.adguardUserRules, host)
                            if (css.isNotBlank()) {
                                val escaped = css.replace("\\", "\\\\").replace("`", "\\`")
                                val js = """
                                    (function() {
                                      const id = 'omni-adguard-cosmetic';
                                      let el = document.getElementById(id);
                                      if (!el) { el = document.createElement('style'); el.id = id; (document.head||document.documentElement).appendChild(el); }
                                      el.textContent = `$escaped`;
                                    })();
                                """.trimIndent()
                                view?.evaluateJavascript(js, null)
                            }
                        }
                    }
                }
            }
            if (tab.url.isNotBlank()) loadUrl(tab.url)
        }
    }

    DisposableEffect(tab.id) {
        store.activeWebView = webView
        onDispose {
            if (store.activeWebView === webView) store.activeWebView = null
            webView.destroy()
        }
    }

    AndroidView(
        factory = { webView },
        modifier = modifier,
    )
}
