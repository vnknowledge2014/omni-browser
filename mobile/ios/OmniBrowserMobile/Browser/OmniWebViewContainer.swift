import SwiftUI
import WebKit

struct OmniWebViewContainer: UIViewRepresentable {
    let tab: MobileTab
    @ObservedObject var store: BrowserStore

    func makeCoordinator() -> Coordinator {
        Coordinator(store: store, tabId: tab.id)
    }

    func makeUIView(context: Context) -> WKWebView {
        if let existing = store.activeWebViews[tab.id] {
            return existing
        }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store.websiteDataStore(for: tab.mode)
        config.allowsInlineMediaPlayback = true
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        let ucc = WKUserContentController()
        if let list = store.adblockEngine.compiledRuleList {
            ucc.add(list)
        }
        ucc.add(context.coordinator, name: "omniElementPicker")
        config.userContentController = ucc

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = context.coordinator
        wv.scrollView.delegate = context.coordinator
        wv.allowsBackForwardNavigationGestures = true
        wv.isOpaque = false
        wv.backgroundColor = UIColor(red: 0.05, green: 0.05, blue: 0.07, alpha: 1)
        wv.scrollView.backgroundColor = wv.backgroundColor

        context.coordinator.observe(webView: wv)
        store.activeWebViews[tab.id] = wv

        if let u = URL(string: tab.url), !tab.url.isEmpty {
            wv.load(URLRequest(url: u))
        }
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        context.coordinator.tabId = tab.id
        if let target = URL(string: tab.url),
           !tab.url.isEmpty,
           uiView.url == nil,
           !uiView.isLoading {
            uiView.load(URLRequest(url: target))
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate, UIScrollViewDelegate, WKScriptMessageHandler {
        private let store: BrowserStore
        var tabId: String
        private var observations: [NSKeyValueObservation] = []
        private var lastOffsetY: CGFloat = 0

        init(store: BrowserStore, tabId: String) {
            self.store = store
            self.tabId = tabId
        }

        func observe(webView: WKWebView) {
            observations.removeAll()
            observations.append(webView.observe(\.estimatedProgress, options: [.new]) { [weak self] wv, _ in
                Task { @MainActor in
                    guard let self, self.store.activeTab?.id == self.tabId else { return }
                    self.store.estimatedProgress = wv.estimatedProgress
                }
            })
            observations.append(webView.observe(\.isLoading, options: [.new]) { [weak self] wv, _ in
                Task { @MainActor in
                    guard let self, self.store.activeTab?.id == self.tabId else { return }
                    self.store.isLoading = wv.isLoading
                }
            })
            observations.append(webView.observe(\.title, options: [.new]) { [weak self] wv, _ in
                Task { @MainActor in
                    guard let self else { return }
                    self.store.updateTabMeta(tabId: self.tabId, title: wv.title ?? "", url: wv.url?.absoluteString ?? "")
                }
            })
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard navigationAction.targetFrame?.isMainFrame == true,
                  let reqUrl = navigationAction.request.url else {
                decisionHandler(.allow)
                return
            }
            let scheme = reqUrl.scheme?.lowercased() ?? ""
            guard scheme == "http" || scheme == "https" else {
                decisionHandler(.allow)
                return
            }
            if store.state.stripTrackingEnabled {
                let cleaned = RustCoreBridge.shared.stripTracking(url: reqUrl.absoluteString)
                if cleaned.changed, let newUrl = URL(string: cleaned.url) {
                    Task { @MainActor in
                        self.store.strippedParamsCount += cleaned.strippedCount
                    }
                    decisionHandler(.cancel)
                    webView.load(URLRequest(url: newUrl))
                    return
                }
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            let currentUrl = webView.url?.absoluteString ?? ""
            let currentTitle = webView.title ?? ""
            let host = webView.url?.host ?? ""
            Task { @MainActor in
                self.store.updateTabMeta(tabId: self.tabId, title: currentTitle, url: currentUrl)
                if self.store.state.adblockEnabled,
                   !host.isEmpty,
                   let script = self.store.adblockEngine.cosmeticUserScript(
                       userRules: self.store.state.adguardUserRules,
                       host: host
                   ) {
                    webView.evaluateJavaScript(script.source, completionHandler: nil)
                }
            }
        }

        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            let y = scrollView.contentOffset.y
            let delta = y - lastOffsetY
            if abs(delta) > 12 {
                let shouldCollapse = delta > 0 && y > 40
                Task { @MainActor in
                    if self.store.activeTab?.id == self.tabId && self.store.isBottomBarCollapsed != shouldCollapse {
                        withAnimation(.easeOut(duration: 0.18)) {
                            self.store.isBottomBarCollapsed = shouldCollapse
                        }
                    }
                }
                lastOffsetY = y
            }
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "omniElementPicker", let rule = message.body as? String else { return }
            Task { @MainActor in
                self.store.elementPickerActive = false
                self.store.appendAdguardRule(rule)
            }
        }
    }
}
