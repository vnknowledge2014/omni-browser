package com.omni.browser.mobile.browser

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Environment
import android.os.Message
import android.view.View
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.MobileTab
import com.omni.browser.mobile.core.RustCoreBridge
import com.omni.browser.mobile.core.TabLoadError
import com.omni.browser.mobile.core.TabMode
import java.io.ByteArrayInputStream
import java.net.URI

private const val MAX_LIVE_WEBVIEWS = 8
private const val DESKTOP_USER_AGENT =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"

private class PickerBridge(private val store: BrowserStore) {
    @JavascriptInterface
    fun postRule(rule: String) {
        store.activeWebView?.post {
            store.elementPickerActive = false
            store.appendAdguardRule(rule)
        }
    }
}

class WebViewManager {
    private val pool = LinkedHashMap<String, WebView>(MAX_LIVE_WEBVIEWS, 0.75f, true)
    private val defaultUserAgents = mutableMapOf<String, String>()

    fun get(tabId: String): WebView? = pool[tabId]

    @SuppressLint("SetJavaScriptEnabled")
    fun getOrCreate(
        context: Context,
        tab: MobileTab,
        store: BrowserStore,
        onFileChooser: (callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams) -> Boolean,
    ): WebView {
        pool[tab.id]?.let { existing ->
            setDesktopMode(tab.id, existing, tab.id in store.desktopModeTabIds)
            return existing
        }

        evictIfNeeded(keepTabId = tab.id)

        val appCtx = context.applicationContext
        val isPrivate = tab.mode == TabMode.PRIVATE
        val webView = WebView(appCtx).apply {
            setBackgroundColor(android.graphics.Color.parseColor(if (isPrivate) "#110B1B" else "#0E0E11"))
            defaultUserAgents[tab.id] = settings.userAgentString
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = !isPrivate
                cacheMode = if (isPrivate) WebSettings.LOAD_NO_CACHE else WebSettings.LOAD_DEFAULT
                @Suppress("DEPRECATION")
                databaseEnabled = !isPrivate
                mediaPlaybackRequiresUserGesture = false
                setSupportMultipleWindows(true)
                javaScriptCanOpenWindowsAutomatically = false
                builtInZoomControls = true
                displayZoomControls = false
                loadWithOverviewMode = true
                useWideViewPort = true
                mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            }
            if (tab.id in store.desktopModeTabIds) {
                settings.userAgentString = DESKTOP_USER_AGENT
            }

            addJavascriptInterface(PickerBridge(store), "OmniPicker")

            setFindListener { activeMatchOrdinal, numberOfMatches, isDoneCounting ->
                if (store.activeTab?.id == tab.id && isDoneCounting) {
                    store.findMatchCount = numberOfMatches
                    store.findMatchIndex = if (numberOfMatches > 0) activeMatchOrdinal + 1 else 0
                }
            }

            setOnScrollChangeListener { _: View, _: Int, scrollY: Int, _: Int, oldScrollY: Int ->
                if (store.activeTab?.id != tab.id) return@setOnScrollChangeListener
                val delta = scrollY - oldScrollY
                if (delta > 28 && scrollY > 96 && !store.isBottomBarCollapsed) {
                    store.isBottomBarCollapsed = true
                } else if ((delta < -20 || scrollY <= 24) && store.isBottomBarCollapsed) {
                    store.isBottomBarCollapsed = false
                }
            }

            setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
                if (url.isNullOrBlank() || url.startsWith("blob:") || url.startsWith("data:")) {
                    store.toast("Download not supported for inline blob links.")
                    return@setDownloadListener
                }
                runCatching {
                    val fileName = URLUtil.guessFileName(url, contentDisposition, mimeType)
                    val req = DownloadManager.Request(Uri.parse(url)).apply {
                        setMimeType(mimeType)
                        setTitle(fileName)
                        setDescription("Downloading with Omni Browser")
                        setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                        setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
                        addRequestHeader("User-Agent", userAgent)
                        val cookies = CookieManager.getInstance().getCookie(url)
                        if (!cookies.isNullOrBlank()) addRequestHeader("Cookie", cookies)
                    }
                    val dm = appCtx.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                    dm.enqueue(req)
                    store.toast("Downloading $fileName")
                }.onFailure {
                    runCatching {
                        val fallback = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        appCtx.startActivity(fallback)
                    }.onFailure {
                        store.toast("Download failed.")
                    }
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

                override fun onReceivedIcon(view: WebView?, icon: Bitmap?) {
                    if (icon != null) {
                        store.tabFavicons[tab.id] = icon
                    }
                }

                override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                    if (view != null) {
                        store.fullscreenCustomView = view
                        store.fullscreenCustomViewCallback = callback
                    }
                }

                override fun onHideCustomView() {
                    store.fullscreenCustomViewCallback?.onCustomViewHidden()
                    store.fullscreenCustomView = null
                    store.fullscreenCustomViewCallback = null
                }

                override fun onCreateWindow(
                    view: WebView?,
                    isDialog: Boolean,
                    isUserGesture: Boolean,
                    resultMsg: Message?,
                ): Boolean {
                    val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                    val tempWebView = WebView(appCtx)
                    tempWebView.webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(v: WebView?, req: WebResourceRequest?): Boolean {
                            val newUrl = req?.url?.toString()
                            if (!newUrl.isNullOrBlank() && (newUrl.startsWith("http://") || newUrl.startsWith("https://"))) {
                                store.newTab(newUrl, isPrivate)
                            }
                            v?.destroy()
                            return true
                        }
                    }
                    transport.webView = tempWebView
                    resultMsg.sendToTarget()
                    return true
                }

                override fun onShowFileChooser(
                    webView: WebView?,
                    filePathCallback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?,
                ): Boolean {
                    if (filePathCallback == null || fileChooserParams == null) return false
                    return onFileChooser(filePathCallback, fileChooserParams)
                }

                override fun onPermissionRequest(request: PermissionRequest?) {
                    if (request == null) return
                    post {
                        store.pendingWebPermission = request
                    }
                }
            }

            webViewClient = object : WebViewClient() {
                override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                    if (store.activeTab?.id == tab.id) {
                        store.isLoading = true
                        store.activeTabError = null
                        if (!url.isNullOrBlank()) store.updateActiveUrl(url)
                        store.updateNavState(view)
                    }
                }

                override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                    val reqUrl = request?.url?.toString() ?: return false
                    if (reqUrl.startsWith("http://") || reqUrl.startsWith("https://")) {
                        if (store.volatileStripTracking && request.isForMainFrame) {
                            val (cleaned, count, changed) = RustCoreBridge.stripTracking(reqUrl)
                            if (changed) {
                                view?.post { store.strippedParamsCount += count }
                                view?.loadUrl(cleaned)
                                return true
                            }
                        }
                        return false
                    }
                    return handleExternalScheme(appCtx, reqUrl, view, store)
                }

                override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
                    if (!store.volatileAdblockEnabled || request == null || request.isForMainFrame) return null
                    val reqUrl = request.url?.toString() ?: return null
                    val blocked = RustCoreBridge.shouldBlockRequest(
                        url = reqUrl,
                        pageHost = store.volatilePageHost,
                        userRules = store.volatileAdguardRules,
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
                        store.updateNavState(view)
                    }
                    store.updateTabMeta(tab.id, view?.title.orEmpty(), url.orEmpty())
                    if (!isPrivate && !url.isNullOrBlank() && (url.startsWith("http://") || url.startsWith("https://"))) {
                        store.recordHistory(view?.title.orEmpty().ifBlank { url }, url)
                    }
                    if (store.volatileAdblockEnabled && !url.isNullOrBlank()) {
                        val host = runCatching { URI(url).host.orEmpty() }.getOrDefault("")
                        if (host.isNotBlank()) {
                            val css = RustCoreBridge.cosmeticCss(store.volatileAdguardRules, host)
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

                override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                    if (store.activeTab?.id == tab.id) {
                        store.updateNavState(view)
                        if (!url.isNullOrBlank()) store.updateActiveUrl(url)
                    }
                }

                override fun onReceivedError(
                    view: WebView?,
                    request: WebResourceRequest?,
                    error: WebResourceError?,
                ) {
                    if (request?.isForMainFrame != true || error == null) return
                    val desc = error.description?.toString().orEmpty()
                    if (desc.contains("ERR_ABORTED", ignoreCase = true)) return
                    if (store.activeTab?.id == tab.id) {
                        store.isLoading = false
                        store.activeTabError = TabLoadError(
                            tabId = tab.id,
                            url = request.url?.toString().orEmpty(),
                            description = desc.ifBlank { "Unable to load page." },
                        )
                    }
                }
            }
        }

        pool[tab.id] = webView
        return webView
    }

    fun setDesktopMode(tabId: String, webView: WebView, enabled: Boolean) {
        val targetUa = if (enabled) DESKTOP_USER_AGENT else (defaultUserAgents[tabId] ?: webView.settings.userAgentString)
        if (webView.settings.userAgentString != targetUa) {
            webView.settings.userAgentString = targetUa
            webView.settings.useWideViewPort = true
            webView.settings.loadWithOverviewMode = true
        }
    }

    fun pauseInactive(activeTabId: String?) {
        pool.forEach { (id, wv) ->
            if (id == activeTabId) {
                wv.onResume()
                wv.resumeTimers()
            } else {
                wv.onPause()
            }
        }
    }

    fun destroyTab(tabId: String) {
        defaultUserAgents.remove(tabId)
        pool.remove(tabId)?.let { wv ->
            (wv.parent as? android.view.ViewGroup)?.removeView(wv)
            wv.stopLoading()
            wv.destroy()
        }
    }

    fun destroyTabs(tabIds: Collection<String>) {
        tabIds.toList().forEach(::destroyTab)
    }

    fun destroyAll() {
        val all = pool.values.toList()
        pool.clear()
        defaultUserAgents.clear()
        all.forEach { wv ->
            (wv.parent as? android.view.ViewGroup)?.removeView(wv)
            wv.stopLoading()
            wv.destroy()
        }
    }

    private fun evictIfNeeded(keepTabId: String) {
        while (pool.size >= MAX_LIVE_WEBVIEWS) {
            val victimKey = pool.keys.firstOrNull { it != keepTabId } ?: break
            destroyTab(victimKey)
        }
    }

    private fun handleExternalScheme(
        context: Context,
        rawUrl: String,
        view: WebView?,
        store: BrowserStore,
    ): Boolean {
        return try {
            val intent = if (rawUrl.startsWith("intent://")) {
                Intent.parseUri(rawUrl, Intent.URI_INTENT_SCHEME)
            } else {
                Intent(Intent.ACTION_VIEW, Uri.parse(rawUrl))
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            true
        } catch (_: ActivityNotFoundException) {
            if (rawUrl.startsWith("intent://")) {
                val fallback = runCatching {
                    Intent.parseUri(rawUrl, Intent.URI_INTENT_SCHEME).getStringExtra("browser_fallback_url")
                }.getOrNull()
                if (!fallback.isNullOrBlank() && (fallback.startsWith("http://") || fallback.startsWith("https://"))) {
                    view?.loadUrl(fallback)
                    return true
                }
            }
            store.toast("No app installed to open this link.")
            true
        } catch (_: Exception) {
            true
        }
    }
}
