package com.omni.browser.mobile.browser

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.net.Uri
import android.os.Environment
import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.JsResult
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
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.core.BuiltInShields
import com.omni.browser.mobile.core.DownloadRecord
import com.omni.browser.mobile.core.JsDialogRequest
import com.omni.browser.mobile.core.LinkContextTarget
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
            applyAppearanceSettings(existing, store.state.forceDarkWeb, store.state.pageTextZoom)
            return existing
        }

        evictIfNeeded(keepTabId = tab.id)

        val appCtx = context.applicationContext
        val isPrivate = tab.mode == TabMode.PRIVATE
        val webView = WebView(appCtx).apply {
            setBackgroundColor(android.graphics.Color.parseColor(if (isPrivate) "#100A1A" else "#0B0B0F"))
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
            applyAppearanceSettings(this, store.state.forceDarkWeb, store.state.pageTextZoom)
            if (tab.id in store.desktopModeTabIds) {
                settings.userAgentString = DESKTOP_USER_AGENT
            }

            addJavascriptInterface(PickerBridge(store), "OmniPicker")

            // Long-press link / image context menu
            setOnLongClickListener {
                val res = hitTestResult
                when (res.type) {
                    WebView.HitTestResult.SRC_ANCHOR_TYPE,
                    WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE,
                    WebView.HitTestResult.IMAGE_TYPE,
                    -> {
                        val extra = res.extra.orEmpty()
                        if (extra.startsWith("http://") || extra.startsWith("https://")) {
                            store.linkContextTarget = LinkContextTarget(
                                url = extra,
                                imageUrl = if (res.type == WebView.HitTestResult.IMAGE_TYPE) extra else null,
                            )
                            return@setOnLongClickListener true
                        }
                        false
                    }
                    else -> false
                }
            }

            setFindListener { activeMatchOrdinal, numberOfMatches, isDoneCounting ->
                if (store.activeTab?.id == tab.id && isDoneCounting) {
                    store.findMatchCount = numberOfMatches
                    store.findMatchIndex = if (numberOfMatches > 0) activeMatchOrdinal + 1 else 0
                }
            }

            setOnScrollChangeListener { _: View, _: Int, scrollY: Int, _: Int, oldScrollY: Int ->
                if (store.activeTab?.id != tab.id) return@setOnScrollChangeListener
                val delta = scrollY - oldScrollY
                if (delta > 32 && scrollY > 110 && !store.isBottomBarCollapsed) {
                    store.isBottomBarCollapsed = true
                } else if ((delta < -24 || scrollY <= 24) && store.isBottomBarCollapsed) {
                    store.isBottomBarCollapsed = false
                }
            }

            setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
                enqueueDownload(appCtx, url, userAgent, contentDisposition, mimeType, store)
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
                        val host = view?.url.orEmpty()
                        if (!isPrivate && host.isNotBlank()) {
                            store.faviconCache.put(host, icon)
                        }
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

                override fun onJsAlert(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
                    if (result == null) return false
                    store.pendingJsDialog = JsDialogRequest(
                        origin = BuiltInShields.extractHost(url.orEmpty()).ifBlank { "Webpage" },
                        message = message.orEmpty(),
                        isConfirm = false,
                        result = result,
                    )
                    return true
                }

                override fun onJsConfirm(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
                    if (result == null) return false
                    store.pendingJsDialog = JsDialogRequest(
                        origin = BuiltInShields.extractHost(url.orEmpty()).ifBlank { "Webpage" },
                        message = message.orEmpty(),
                        isConfirm = true,
                        result = result,
                    )
                    return true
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
                    post { store.pendingWebPermission = request }
                }
            }

            webViewClient = object : WebViewClient() {
                override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                    store.erroredTabIds.remove(tab.id)
                    store.clearBlockedForTab(tab.id)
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
                            val (cleaned, count, changed) = if (RustCoreBridge.isAvailable) {
                                RustCoreBridge.stripTracking(reqUrl)
                            } else {
                                BuiltInShields.stripTracking(reqUrl)
                            }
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
                    val pageHost = store.volatilePageHost
                    if (pageHost.isNotBlank() && isHostDisabled(pageHost, store.volatileShieldDisabledHosts)) {
                        return null
                    }
                    val reqUrl = request.url?.toString() ?: return null
                    val blocked = (RustCoreBridge.isAvailable && RustCoreBridge.shouldBlockRequest(
                        url = reqUrl,
                        pageHost = pageHost,
                        userRules = store.volatileAdguardRules,
                        enabledBuiltin = true,
                    )) || BuiltInShields.shouldBlockRequest(
                        url = reqUrl,
                        pageHost = pageHost,
                        userRules = store.volatileAdguardRules,
                        enabledBuiltin = true,
                    )
                    if (blocked) {
                        val reqHost = BuiltInShields.extractHost(reqUrl).ifBlank { "tracker" }
                        view?.post { store.recordBlockedHost(tab.id, reqHost) }
                        return WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))
                    }
                    return null
                }

                override fun onPageFinished(view: WebView?, url: String?) {
                    val failed = tab.id in store.erroredTabIds
                    if (store.activeTab?.id == tab.id) {
                        store.isLoading = false
                        store.updateNavState(view)
                    }
                    if (!failed) {
                        store.updateTabMeta(tab.id, view?.title.orEmpty(), url.orEmpty())
                        if (!isPrivate && !url.isNullOrBlank() && (url.startsWith("http://") || url.startsWith("https://"))) {
                            store.recordHistory(view?.title.orEmpty().ifBlank { url }, url)
                        }
                    }
                    if (!failed && store.volatileAdblockEnabled && !url.isNullOrBlank()) {
                        val host = runCatching { URI(url).host.orEmpty().lowercase().removePrefix("www.") }.getOrDefault("")
                        if (host.isNotBlank() && !isHostDisabled(host, store.volatileShieldDisabledHosts)) {
                            val rustCss = if (RustCoreBridge.isAvailable) {
                                RustCoreBridge.cosmeticCss(store.volatileAdguardRules, host)
                            } else ""
                            val builtinCss = BuiltInShields.cosmeticCss(
                                store.volatileAdguardRules,
                                host,
                                blockAnnoyances = store.volatileBlockAnnoyances,
                            )
                            val css = listOf(rustCss, builtinCss).filter { it.isNotBlank() }.joinToString("\n")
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
                    if (!failed && view != null) {
                        view.postDelayed({ store.captureTabThumbnail(tab.id, view) }, 280L)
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
                    store.erroredTabIds.add(tab.id)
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

    fun applyGlobalWebSettings(forceDark: Boolean, textZoom: Int) {
        pool.values.forEach { wv ->
            applyAppearanceSettings(wv, forceDark, textZoom)
        }
    }

    private fun applyAppearanceSettings(webView: WebView, forceDark: Boolean, textZoom: Int) {
        if (webView.settings.textZoom != textZoom) {
            webView.settings.textZoom = textZoom.coerceIn(75, 160)
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            runCatching { WebSettingsCompat.setAlgorithmicDarkeningAllowed(webView.settings, forceDark) }
        }
    }

    fun captureThumbnail(tabId: String): Bitmap? {
        val wv = pool[tabId] ?: return null
        return captureViewBitmap(wv)
    }

    fun captureViewBitmap(webView: WebView): Bitmap? = runCatching {
        val w = webView.width
        val h = webView.height
        if (w <= 0 || h <= 0) return null
        val targetW = 360
        val targetH = ((h.toFloat() / w.toFloat()) * targetW).toInt().coerceIn(220, 560)
        val bmp = Bitmap.createBitmap(targetW, targetH, Bitmap.Config.RGB_565)
        val canvas = Canvas(bmp)
        val scale = targetW.toFloat() / w.toFloat()
        canvas.scale(scale, scale)
        canvas.translate(-webView.scrollX.toFloat(), -webView.scrollY.toFloat())
        webView.draw(canvas)
        bmp
    }.getOrNull()

    fun setDesktopMode(tabId: String, webView: WebView, enabled: Boolean) {
        val targetUa = if (enabled) DESKTOP_USER_AGENT else (defaultUserAgents[tabId] ?: webView.settings.userAgentString)
        if (webView.settings.userAgentString != targetUa) {
            webView.settings.userAgentString = targetUa
            webView.settings.useWideViewPort = true
            webView.settings.loadWithOverviewMode = true
        }
    }

    fun enqueueDownload(
        context: Context,
        url: String?,
        userAgent: String = "",
        contentDisposition: String? = null,
        mimeType: String? = null,
        store: BrowserStore,
    ) {
        if (url.isNullOrBlank() || url.startsWith("blob:") || url.startsWith("data:")) {
            store.toast("Download not supported for inline blob links.")
            return
        }
        runCatching {
            val fileName = URLUtil.guessFileName(url, contentDisposition, mimeType)
            val req = DownloadManager.Request(Uri.parse(url)).apply {
                if (!mimeType.isNullOrBlank()) setMimeType(mimeType)
                setTitle(fileName)
                setDescription("Omni Browser")
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
                if (userAgent.isNotBlank()) addRequestHeader("User-Agent", userAgent)
                val cookies = CookieManager.getInstance().getCookie(url)
                if (!cookies.isNullOrBlank()) addRequestHeader("Cookie", cookies)
            }
            val dm = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            val downloadId = dm.enqueue(req)
            store.recordDownload(
                DownloadRecord(
                    fileName = fileName,
                    url = url,
                    mimeType = mimeType.orEmpty(),
                    downloadId = downloadId,
                ),
            )
            store.toast("Downloading $fileName")
        }.onFailure {
            runCatching {
                val fallback = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(fallback)
            }.onFailure {
                store.toast("Download failed.")
            }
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
            (wv.parent as? ViewGroup)?.removeView(wv)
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
            (wv.parent as? ViewGroup)?.removeView(wv)
            wv.stopLoading()
            wv.destroy()
        }
    }

    private fun isHostDisabled(host: String, disabledSet: Set<String>): Boolean {
        val h = host.lowercase().removePrefix("www.")
        return disabledSet.any { h == it || h.endsWith(".$it") }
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
