import Foundation
import SwiftUI
import WebKit

@MainActor
final class BrowserStore: ObservableObject {
    @Published var state: PersistedMobileState
    @Published var isPrivateMode: Bool = false
    @Published var privateTabs: [MobileTab] = []
    @Published var activePrivateTabId: String?

    @Published var showDrawer: Bool = false
    @Published var showAiSheet: Bool = false
    @Published var showLanPairing: Bool = false
    @Published var showSettings: Bool = false
    @Published var showReader: Bool = false

    @Published var readerTitle: String = ""
    @Published var readerContent: String = ""

    @Published var pageTitle: String = ""
    @Published var pageUrl: String = ""
    @Published var canGoBack: Bool = false
    @Published var canGoForward: Bool = false
    @Published var estimatedProgress: Double = 0
    @Published var isLoading: Bool = false
    @Published var isBottomBarCollapsed: Bool = false
    @Published var strippedParamsCount: Int = 0
    @Published var elementPickerActive: Bool = false

    @Published var statusToast: String?
    @Published var gapIdentity: GapIdentity?
    @Published var gapPeers: [GapPeer] = []
    @Published var vaultCredentials: [VaultCredential] = []
    @Published var vaultUnlocked: Bool = false
    @Published var isSyncing: Bool = false

    let adblockEngine = AdblockEngine()
    var activeWebViews: [String: WKWebView] = [:]
    private var privateDataStore = WKWebsiteDataStore.nonPersistent()
    private let stateURL: URL
    private var toastTask: Task<Void, Never>?

    init() {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        try? FileManager.default.createDirectory(at: appSupport, withIntermediateDirectories: true)
        self.stateURL = appSupport.appendingPathComponent("omni_mobile_state.json")

        if let data = try? Data(contentsOf: stateURL),
           let loaded = try? JSONDecoder().decode(PersistedMobileState.self, from: data),
           !loaded.spaces.isEmpty {
            self.state = loaded
        } else {
            self.state = PersistedMobileState.defaultState()
        }

        if state.activeTabId == nil {
            state.activeTabId = activeSpace.today.first?.id
        }
        syncPageMetadataFromActiveTab()

        Task {
            await adblockEngine.recompile(userRules: state.adguardUserRules, enabled: state.adblockEnabled)
            applyAdblockRulesToAllWebViews()
            refreshGapState()
        }
    }

    // MARK: - Computed

    var activeSpace: MobileSpace {
        if let sp = state.spaces.first(where: { $0.id == state.activeSpaceId }) {
            return sp
        }
        return state.spaces[0]
    }

    var activeFavorites: [FavoriteItem] {
        state.favoritesByProfile[activeSpace.profileId] ?? state.favoritesByProfile["default"] ?? []
    }

    var activeTabs: [MobileTab] {
        isPrivateMode ? privateTabs : activeSpace.today
    }

    var activeTab: MobileTab? {
        if isPrivateMode {
            guard let id = activePrivateTabId else { return privateTabs.first }
            return privateTabs.first(where: { $0.id == id }) ?? privateTabs.first
        } else {
            guard let id = state.activeTabId else { return activeSpace.today.first }
            return activeSpace.today.first(where: { $0.id == id }) ?? activeSpace.today.first
        }
    }

    var currentWebView: WKWebView? {
        guard let tab = activeTab else { return nil }
        return activeWebViews[tab.id]
    }

    func websiteDataStore(for mode: TabMode) -> WKWebsiteDataStore {
        mode == .privateMode ? privateDataStore : .default()
    }

    // MARK: - Toast & Persistence

    func toast(_ message: String) {
        statusToast = message
        toastTask?.cancel()
        toastTask = Task {
            try? await Task.sleep(nanoseconds: 2_600_000_000)
            if !Task.isCancelled {
                statusToast = nil
            }
        }
    }

    func saveState() {
        if let data = try? JSONEncoder().encode(state) {
            try? data.write(to: stateURL, options: .atomic)
        }
    }

    // MARK: - Navigation & Tabs

    static func normalizeInputURL(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        if trimmed.lowercased().hasPrefix("http://") || trimmed.lowercased().hasPrefix("https://") {
            return trimmed
        }
        if !trimmed.contains(" ") && trimmed.contains(".") {
            return "https://\(trimmed)"
        }
        let encoded = trimmed.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? trimmed
        return "https://duckduckgo.com/?q=\(encoded)"
    }

    func navigate(to rawInput: String) {
        var target = Self.normalizeInputURL(rawInput)
        guard !target.isEmpty else { return }
        if state.stripTrackingEnabled {
            let cleaned = RustCoreBridge.shared.stripTracking(url: target)
            if cleaned.changed {
                target = cleaned.url
                strippedParamsCount += cleaned.strippedCount
            }
        }
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        if isPrivateMode {
            if let id = activePrivateTabId, let idx = privateTabs.firstIndex(where: { $0.id == id }) {
                privateTabs[idx].url = target
                privateTabs[idx].updatedAt = now
                if let wv = activeWebViews[id], let u = URL(string: target) {
                    wv.load(URLRequest(url: u))
                }
            } else {
                newTab(url: target, inPrivate: true)
            }
        } else {
            if let tab = activeTab,
               let sIdx = state.spaces.firstIndex(where: { $0.id == activeSpace.id }),
               let tIdx = state.spaces[sIdx].today.firstIndex(where: { $0.id == tab.id }) {
                state.spaces[sIdx].today[tIdx].url = target
                state.spaces[sIdx].today[tIdx].updatedAt = now
                state.spaces[sIdx].updatedAt = now
                saveState()
                if let wv = activeWebViews[tab.id], let u = URL(string: target) {
                    wv.load(URLRequest(url: u))
                }
            } else {
                newTab(url: target, inPrivate: false)
            }
        }
        isBottomBarCollapsed = false
        syncPageMetadataFromActiveTab()
    }

    func newTab(url: String = "", inPrivate: Bool? = nil) {
        let priv = inPrivate ?? isPrivateMode
        isPrivateMode = priv
        let normalized = url.isEmpty ? "" : Self.normalizeInputURL(url)
        let tab = MobileTab(
            title: normalized.isEmpty ? "Start" : (URL(string: normalized)?.host ?? normalized),
            url: normalized,
            mode: priv ? .privateMode : .normal,
            spaceId: activeSpace.id
        )
        if priv {
            privateTabs.append(tab)
            activePrivateTabId = tab.id
        } else {
            if let sIdx = state.spaces.firstIndex(where: { $0.id == activeSpace.id }) {
                state.spaces[sIdx].today.append(tab)
                state.spaces[sIdx].updatedAt = tab.updatedAt
            }
            state.activeTabId = tab.id
            saveState()
        }
        syncPageMetadataFromActiveTab()
    }

    func selectTab(_ tab: MobileTab) {
        if tab.mode == .privateMode {
            isPrivateMode = true
            activePrivateTabId = tab.id
        } else {
            isPrivateMode = false
            state.activeSpaceId = tab.spaceId
            state.activeTabId = tab.id
            saveState()
        }
        isBottomBarCollapsed = false
        syncPageMetadataFromActiveTab()
    }

    func switchTab(delta: Int) {
        let list = activeTabs
        guard list.count > 1, let cur = activeTab, let idx = list.firstIndex(where: { $0.id == cur.id }) else { return }
        let next = (idx + delta + list.count) % list.count
        selectTab(list[next])
    }

    func closeTab(_ tab: MobileTab) {
        if let wv = activeWebViews.removeValue(forKey: tab.id) {
            wv.stopLoading()
            wv.configuration.userContentController.removeScriptMessageHandler(forName: "omniElementPicker")
        }
        if tab.mode == .privateMode {
            privateTabs.removeAll { $0.id == tab.id }
            if activePrivateTabId == tab.id {
                activePrivateTabId = privateTabs.last?.id
            }
        } else {
            let now = Int64(Date().timeIntervalSince1970 * 1000)
            state.tombstones[tab.id] = ["deletedAt": now]
            if let sIdx = state.spaces.firstIndex(where: { $0.id == tab.spaceId }) {
                state.spaces[sIdx].today.removeAll { $0.id == tab.id }
                state.spaces[sIdx].updatedAt = now
                if state.activeTabId == tab.id {
                    state.activeTabId = state.spaces[sIdx].today.last?.id
                }
            }
            saveState()
        }
        syncPageMetadataFromActiveTab()
    }

    func togglePrivateMode(_ enabled: Bool) {
        isPrivateMode = enabled
        if enabled && privateTabs.isEmpty {
            newTab(url: "", inPrivate: true)
        }
        syncPageMetadataFromActiveTab()
    }

    func burnPrivateSession() {
        for tab in privateTabs {
            if let wv = activeWebViews.removeValue(forKey: tab.id) {
                wv.stopLoading()
                wv.configuration.userContentController.removeScriptMessageHandler(forName: "omniElementPicker")
            }
        }
        privateTabs.removeAll()
        activePrivateTabId = nil
        let storeToWipe = privateDataStore
        privateDataStore = WKWebsiteDataStore.nonPersistent()
        storeToWipe.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
        isPrivateMode = false
        syncPageMetadataFromActiveTab()
        toast("Đã đốt sạch phiên Private")
    }

    func updateTabMeta(tabId: String, title: String, url: String) {
        if let idx = privateTabs.firstIndex(where: { $0.id == tabId }) {
            if !title.isEmpty { privateTabs[idx].title = title }
            if !url.isEmpty { privateTabs[idx].url = url }
            privateTabs[idx].updatedAt = Int64(Date().timeIntervalSince1970 * 1000)
        } else {
            for sIdx in state.spaces.indices {
                if let tIdx = state.spaces[sIdx].today.firstIndex(where: { $0.id == tabId }) {
                    if !title.isEmpty { state.spaces[sIdx].today[tIdx].title = title }
                    if !url.isEmpty { state.spaces[sIdx].today[tIdx].url = url }
                    state.spaces[sIdx].today[tIdx].updatedAt = Int64(Date().timeIntervalSince1970 * 1000)
                    saveState()
                    break
                }
            }
        }
        if activeTab?.id == tabId {
            pageTitle = title
            pageUrl = url
            canGoBack = currentWebView?.canGoBack ?? false
            canGoForward = currentWebView?.canGoForward ?? false
        }
    }

    private func syncPageMetadataFromActiveTab() {
        guard let tab = activeTab else {
            pageTitle = ""
            pageUrl = ""
            canGoBack = false
            canGoForward = false
            estimatedProgress = 0
            return
        }
        pageTitle = tab.title
        pageUrl = tab.url
        canGoBack = activeWebViews[tab.id]?.canGoBack ?? false
        canGoForward = activeWebViews[tab.id]?.canGoForward ?? false
    }

    // MARK: - Spaces, Favorites & Pinned

    func selectSpace(_ spaceId: String) {
        guard state.spaces.contains(where: { $0.id == spaceId }) else { return }
        isPrivateMode = false
        state.activeSpaceId = spaceId
        state.activeTabId = activeSpace.today.first?.id
        saveState()
        syncPageMetadataFromActiveTab()
    }

    func createSpace(name: String) {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        let sp = MobileSpace(id: "sp-\(UUID().uuidString.prefix(8))", name: clean, profileId: "default", pinned: [], today: [])
        state.spaces.append(sp)
        state.activeSpaceId = sp.id
        state.activeTabId = nil
        saveState()
        toast("Đã tạo Space \(clean)")
    }

    func addFavoriteCurrentPage() {
        guard let tab = activeTab, !tab.url.isEmpty else { return }
        let profile = activeSpace.profileId
        var list = state.favoritesByProfile[profile] ?? []
        if list.contains(where: { $0.url == tab.url }) {
            toast("Đã có trong Favorites")
            return
        }
        list.append(FavoriteItem(title: tab.title.isEmpty ? tab.displayHost : tab.title, url: tab.url))
        state.favoritesByProfile[profile] = list
        saveState()
        toast("Đã thêm vào Favorites")
    }

    func removeFavorite(_ fav: FavoriteItem) {
        let profile = activeSpace.profileId
        state.tombstones[fav.id] = ["deletedAt": Int64(Date().timeIntervalSince1970 * 1000)]
        state.favoritesByProfile[profile]?.removeAll { $0.id == fav.id }
        saveState()
    }

    func pinCurrentPage() {
        guard let tab = activeTab, !tab.url.isEmpty else { return }
        guard let sIdx = state.spaces.firstIndex(where: { $0.id == activeSpace.id }) else { return }
        if state.spaces[sIdx].pinned.contains(where: { $0.url == tab.url }) {
            toast("Đã ghim trong Space")
            return
        }
        state.spaces[sIdx].pinned.append(PinnedItem(title: tab.title.isEmpty ? tab.displayHost : tab.title, url: tab.url))
        saveState()
        toast("Đã ghim vào \(activeSpace.name)")
    }

    func removePinned(_ item: PinnedItem) {
        guard let sIdx = state.spaces.firstIndex(where: { $0.id == activeSpace.id }) else { return }
        state.tombstones[item.id] = ["deletedAt": Int64(Date().timeIntervalSince1970 * 1000)]
        state.spaces[sIdx].pinned.removeAll { $0.id == item.id }
        saveState()
    }

    // MARK: - AdGuard & Privacy

    func recompileAdblock() async {
        await adblockEngine.recompile(userRules: state.adguardUserRules, enabled: state.adblockEnabled)
        applyAdblockRulesToAllWebViews()
        saveState()
    }

    func applyAdblockRulesToAllWebViews() {
        let list = adblockEngine.compiledRuleList
        for (_, wv) in activeWebViews {
            let ucc = wv.configuration.userContentController
            ucc.removeAllContentRuleLists()
            if let list {
                ucc.add(list)
            }
        }
    }

    func appendAdguardRule(_ rule: String) {
        let clean = rule.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        var lines = state.adguardUserRules.split(separator: "\n").map(String.init)
        if !lines.contains(clean) {
            lines.append(clean)
            state.adguardUserRules = lines.joined(separator: "\n")
            saveState()
            toast("Đã chặn element: \(clean)")
            Task { await recompileAdblock() }
        }
    }

    func clearBrowsingData() {
        let store = WKWebsiteDataStore.default()
        store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {
            Task { @MainActor in
                self.toast("Đã xoá toàn bộ cache & cookie")
            }
        }
    }

    // MARK: - WebView JS Extractors

    func goBack() { currentWebView?.goBack() }
    func goForward() { currentWebView?.goForward() }
    func reloadOrStop() {
        if isLoading {
            currentWebView?.stopLoading()
        } else {
            currentWebView?.reload()
        }
    }

    func extractCurrentPageText() async -> String {
        guard let wv = currentWebView else { return "" }
        let js = "(document.body && document.body.innerText ? document.body.innerText : '').slice(0, 16000)"
        return (try? await wv.evaluateJavaScript(js) as? String) ?? ""
    }

    func openReaderMode() async {
        guard let wv = currentWebView else {
            toast("Mở một trang web trước khi bật Reader Mode")
            return
        }
        let js = """
        (function() {
          const article = document.querySelector('article, main, [role="main"]') || document.body;
          const title = (document.querySelector('h1')?.innerText || document.title || '').trim();
          const paras = Array.from(article.querySelectorAll('p, h2, h3, li, blockquote'))
            .map(el => (el.innerText || '').trim())
            .filter(t => t.length > 24);
          return JSON.stringify({ title, text: (paras.length ? paras.join('\\n\\n') : (article.innerText || '')).slice(0, 32000) });
        })()
        """
        if let raw = try? await wv.evaluateJavaScript(js) as? String,
           let data = raw.data(using: .utf8),
           let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            readerTitle = dict["title"] as? String ?? pageTitle
            readerContent = dict["text"] as? String ?? ""
            showReader = true
        } else {
            toast("Không trích xuất được bài viết")
        }
    }

    func toggleElementPicker() {
        guard let wv = currentWebView else { return }
        elementPickerActive.toggle()
        let enable = elementPickerActive ? "true" : "false"
        let js = """
        (function() {
          if (window.__omniPickerCleanup) { window.__omniPickerCleanup(); }
          if (!\(enable)) return;
          const host = location.hostname.replace(/^www\\./, '');
          const overlay = document.createElement('div');
          overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(249,115,22,0.08);cursor:crosshair;';
          document.body.appendChild(overlay);
          const handler = (e) => {
            e.preventDefault(); e.stopPropagation();
            overlay.remove();
            const el = document.elementFromPoint(e.clientX, e.clientY);
            if (!el) return;
            let sel = el.tagName.toLowerCase();
            if (el.id) sel = '#' + el.id;
            else if (el.className && typeof el.className === 'string') {
              const cls = el.className.trim().split(/\\s+/).filter(Boolean).slice(0,2);
              if (cls.length) sel += '.' + cls.join('.');
            }
            el.style.display = 'none';
            window.webkit.messageHandlers.omniElementPicker.postMessage(host + '##' + sel);
            window.__omniPickerCleanup = null;
          };
          overlay.addEventListener('click', handler, { once: true, capture: true });
          window.__omniPickerCleanup = () => { overlay.remove(); window.__omniPickerCleanup = null; };
        })()
        """
        wv.evaluateJavaScript(js, completionHandler: nil)
        toast(elementPickerActive ? "Chạm vào phần tử quảng cáo để ẩn" : "Đã tắt chọn phần tử")
    }

    // MARK: - GraphProtocol v2.2.0 LAN PQC

    func refreshGapState() {
        Task.detached(priority: .userInitiated) {
            let ident = RustCoreBridge.shared.gapIdentity()
            let peers = RustCoreBridge.shared.gapListPeers()
            await MainActor.run {
                self.gapIdentity = ident
                self.gapPeers = peers
                if self.state.aiConfig.pairedPeerId.isEmpty, let first = peers.first {
                    self.state.aiConfig.pairedPeerId = first.peerId
                    self.saveState()
                }
            }
        }
    }

    func acceptGapQr(qrUri: String, pinnedIp: String = "") -> String? {
        let res = RustCoreBridge.shared.gapAcceptQr(qrUri: qrUri, pinnedIp: pinnedIp)
        if (res["ok"] as? Bool) == true {
            refreshGapState()
            if let peer = res["peer"] as? [String: Any], let pid = peer["peerId"] as? String {
                state.aiConfig.pairedPeerId = pid
                state.aiConfig.provider = .lanDesktop
                saveState()
            }
            toast("Đã ghép nối Desktop LAN PQC!")
            return nil
        }
        return res["error"] as? String ?? "Mã QR không hợp lệ"
    }

    func revokeGapPeer(_ peerId: String) {
        _ = RustCoreBridge.shared.gapRevokePeer(peerId)
        if state.aiConfig.pairedPeerId == peerId {
            state.aiConfig.pairedPeerId = ""
            saveState()
        }
        refreshGapState()
        toast("Đã thu hồi quyền Peer \(peerId)")
    }

    func sendCurrentTabToDesktop(peerId: String) async {
        guard let tab = activeTab, !tab.url.isEmpty else {
            toast("Không có URL để gửi")
            return
        }
        let gql = """
        mutation($url: String!, $title: String) {
          browser_openTab(url: $url, title: $title) {
            id
          }
        }
        """
        let res = await RustCoreBridge.shared.gapLanQuery(
            peerId: peerId,
            query: gql,
            variables: ["url": tab.url, "title": tab.title]
        )
        if (res["ok"] as? Bool) == true {
            toast("Đã gửi tab tới Desktop!")
        } else {
            toast("Lỗi gửi tab: \(res["error"] as? String ?? "không rõ")")
        }
    }

    func pullDesktopTabs(peerId: String) async {
        let gql = "query { browser_listTabs { id title url } }"
        let res = await RustCoreBridge.shared.gapLanQuery(peerId: peerId, query: gql)
        if (res["ok"] as? Bool) == true,
           let body = res["body"] as? [String: Any],
           let data = body["data"] as? [String: Any],
           let tabs = data["browser_listTabs"] as? [[String: Any]] {
            var added = 0
            if let sIdx = state.spaces.firstIndex(where: { $0.id == activeSpace.id }) {
                for t in tabs {
                    guard let url = t["url"] as? String, !url.isEmpty, url.hasPrefix("http") else { continue }
                    if state.spaces[sIdx].today.contains(where: { $0.url == url }) { continue }
                    state.spaces[sIdx].today.append(MobileTab(title: (t["title"] as? String) ?? url, url: url, mode: .normal, spaceId: activeSpace.id))
                    added += 1
                }
                saveState()
            }
            toast("Đã kéo \(added) tab mới từ Desktop")
        } else {
            toast("Không kéo được tab: \(res["error"] as? String ?? "không rõ")")
        }
    }

    // MARK: - Vault & E2EE Sync

    func unlockVault() async {
        let ok = await KeychainStore.authenticateBiometrics(reason: "Mở khoá mật khẩu đã đồng bộ E2EE")
        guard ok else {
            toast("Xác thực sinh trắc học thất bại")
            return
        }
        let raw = KeychainStore.load(.vaultCredentialsJson)
        if let data = raw.data(using: .utf8),
           let creds = try? JSONDecoder().decode([VaultCredential].self, from: data) {
            vaultCredentials = creds
        }
        vaultUnlocked = true
    }

    private func workspaceDictForSync() -> [String: Any] {
        let encoder = JSONEncoder()
        let spacesAny = (try? encoder.encode(state.spaces)).flatMap { try? JSONSerialization.jsonObject(with: $0) } ?? []
        let favsAny = (try? encoder.encode(state.favoritesByProfile)).flatMap { try? JSONSerialization.jsonObject(with: $0) } ?? [:]
        return [
            "version": state.version,
            "syncedAt": Int64(Date().timeIntervalSince1970 * 1000),
            "activeSpaceId": state.activeSpaceId,
            "spaces": spacesAny,
            "favoritesByProfile": favsAny,
            "settings": ["adguardUserRules": state.adguardUserRules],
            "tombstones": state.tombstones,
        ]
    }

    private func applyMergedWorkspace(_ merged: [String: Any], remoteRules: String?) {
        if let spObj = merged["spaces"],
           let spData = try? JSONSerialization.data(withJSONObject: spObj),
           let spaces = try? JSONDecoder().decode([MobileSpace].self, from: spData),
           !spaces.isEmpty {
            state.spaces = spaces
        }
        if let favObj = merged["favoritesByProfile"],
           let favData = try? JSONSerialization.data(withJSONObject: favObj),
           let favs = try? JSONDecoder().decode([String: [FavoriteItem]].self, from: favData) {
            state.favoritesByProfile = favs
        }
        if let tombs = merged["tombstones"] as? [String: [String: Int64]] {
            state.tombstones = tombs
        }
        if let remoteRules, !remoteRules.isEmpty {
            state.adguardUserRules = remoteRules
            Task { await recompileAdblock() }
        }
        saveState()
    }

    func pullSync() async {
        isSyncing = true
        defer { isSyncing = false }
        do {
            let res = try await GitHubE2EESyncService.pull(
                config: state.syncConfig,
                token: KeychainStore.load(.githubPat),
                passphrase: KeychainStore.load(.syncPassphrase),
                localWorkspaceDict: workspaceDictForSync()
            )
            applyMergedWorkspace(res.mergedWorkspace, remoteRules: res.adguardUserRules)
            if let creds = res.vaultCredentials {
                vaultCredentials = creds
                if let encoded = try? JSONEncoder().encode(creds),
                   let str = String(data: encoded, encoding: .utf8) {
                    KeychainStore.save(str, for: .vaultCredentialsJson)
                }
            }
            state.syncConfig.lastSyncAt = Int64(Date().timeIntervalSince1970 * 1000)
            state.syncConfig.lastSyncStatus = "Pull OK · seq #\(res.seq)"
            saveState()
            toast("Đồng bộ về thành công (seq #\(res.seq))")
        } catch {
            state.syncConfig.lastSyncStatus = "Lỗi: \(error.localizedDescription)"
            saveState()
            toast(error.localizedDescription)
        }
    }

    func pushSync() async {
        isSyncing = true
        defer { isSyncing = false }
        do {
            let creds: [VaultCredential]? = state.syncConfig.syncVault ? vaultCredentials : nil
            let seq = try await GitHubE2EESyncService.push(
                config: state.syncConfig,
                token: KeychainStore.load(.githubPat),
                passphrase: KeychainStore.load(.syncPassphrase),
                workspaceDict: workspaceDictForSync(),
                vaultCreds: creds
            )
            state.syncConfig.lastSyncAt = Int64(Date().timeIntervalSince1970 * 1000)
            state.syncConfig.lastSyncStatus = "Push OK · seq #\(seq)"
            saveState()
            toast("Đẩy E2EE thành công (seq #\(seq))")
        } catch {
            state.syncConfig.lastSyncStatus = "Lỗi: \(error.localizedDescription)"
            saveState()
            toast(error.localizedDescription)
        }
    }
}
