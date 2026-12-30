import Foundation

enum TabMode: String, Codable, CaseIterable {
    case normal
    case privateMode
}

private func decodeTimestamp<K: CodingKey>(_ c: KeyedDecodingContainer<K>, forKey key: K) -> Int64 {
    if let i = try? c.decode(Int64.self, forKey: key) {
        return i
    }
    if let d = try? c.decode(Double.self, forKey: key), d.isFinite {
        return Int64(d)
    }
    return Int64(Date().timeIntervalSince1970 * 1000)
}

struct PinnedItem: Identifiable, Codable, Equatable {
    var id: String
    var type: String = "tab"
    var title: String
    var url: String?
    var children: [PinnedItem]?
    var updatedAt: Int64

    enum CodingKeys: String, CodingKey {
        case id, type, title, url, children, updatedAt
    }

    init(id: String = UUID().uuidString, type: String = "tab", title: String, url: String? = nil, children: [PinnedItem]? = nil, updatedAt: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) {
        self.id = id
        self.type = type
        self.title = title
        self.url = url
        self.children = children
        self.updatedAt = updatedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = (try? c.decode(String.self, forKey: .id)) ?? UUID().uuidString
        self.type = (try? c.decode(String.self, forKey: .type)) ?? "tab"
        self.title = (try? c.decode(String.self, forKey: .title)) ?? ""
        self.url = try? c.decodeIfPresent(String.self, forKey: .url)
        self.children = try? c.decodeIfPresent([PinnedItem].self, forKey: .children)
        self.updatedAt = decodeTimestamp(c, forKey: .updatedAt)
    }
}

struct FavoriteItem: Identifiable, Codable, Equatable {
    var id: String
    var title: String
    var url: String
    var updatedAt: Int64

    enum CodingKeys: String, CodingKey {
        case id, title, url, updatedAt
    }

    init(id: String = UUID().uuidString, title: String, url: String, updatedAt: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) {
        self.id = id
        self.title = title
        self.url = url
        self.updatedAt = updatedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = (try? c.decode(String.self, forKey: .id)) ?? UUID().uuidString
        self.title = (try? c.decode(String.self, forKey: .title)) ?? ""
        self.url = (try? c.decode(String.self, forKey: .url)) ?? ""
        self.updatedAt = decodeTimestamp(c, forKey: .updatedAt)
    }
}

struct MobileTab: Identifiable, Codable, Equatable {
    var id: String
    var title: String
    var url: String
    var mode: TabMode
    var spaceId: String
    var updatedAt: Int64

    enum CodingKeys: String, CodingKey {
        case id, title, url, mode, spaceId, updatedAt
    }

    init(id: String = UUID().uuidString, title: String = "Start", url: String = "", mode: TabMode = .normal, spaceId: String = "default", updatedAt: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) {
        self.id = id
        self.title = title
        self.url = url
        self.mode = mode
        self.spaceId = spaceId
        self.updatedAt = updatedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = (try? c.decode(String.self, forKey: .id)) ?? UUID().uuidString
        self.title = (try? c.decode(String.self, forKey: .title)) ?? "Start"
        self.url = (try? c.decode(String.self, forKey: .url)) ?? ""
        self.mode = (try? c.decode(TabMode.self, forKey: .mode)) ?? .normal
        self.spaceId = (try? c.decode(String.self, forKey: .spaceId)) ?? "default"
        self.updatedAt = decodeTimestamp(c, forKey: .updatedAt)
    }

    var isStartPage: Bool { url.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var displayHost: String {
        guard let u = URL(string: url), let h = u.host, !h.isEmpty else {
            return mode == .privateMode ? "Private Tab" : "Omni Start"
        }
        return h.replacingOccurrences(of: "^www\\.", with: "", options: .regularExpression)
    }
}

struct MobileSpace: Identifiable, Codable, Equatable {
    var id: String
    var name: String
    var profileId: String
    var pinned: [PinnedItem]
    var today: [MobileTab]
    var updatedAt: Int64

    enum CodingKeys: String, CodingKey {
        case id, name, profileId, pinned, today, updatedAt
    }

    init(id: String = UUID().uuidString, name: String, profileId: String = "default", pinned: [PinnedItem] = [], today: [MobileTab] = [], updatedAt: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) {
        self.id = id
        self.name = name
        self.profileId = profileId
        self.pinned = pinned
        self.today = today
        self.updatedAt = updatedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let decodedId = (try? c.decode(String.self, forKey: .id)) ?? UUID().uuidString
        self.id = decodedId
        self.name = (try? c.decode(String.self, forKey: .name)) ?? "Space"
        self.profileId = (try? c.decode(String.self, forKey: .profileId)) ?? "default"
        self.pinned = (try? c.decode([PinnedItem].self, forKey: .pinned)) ?? []
        var decodedToday = (try? c.decode([MobileTab].self, forKey: .today)) ?? []
        for idx in decodedToday.indices {
            if decodedToday[idx].spaceId == "default" || decodedToday[idx].spaceId.isEmpty {
                decodedToday[idx].spaceId = decodedId
            }
        }
        self.today = decodedToday
        self.updatedAt = decodeTimestamp(c, forKey: .updatedAt)
    }
}

struct VaultCredential: Identifiable, Codable, Equatable {
    var id: String
    var origin: String
    var host: String?
    var username: String
    var password: String
    var notes: String?
}

struct SyncConfig: Codable, Equatable {
    var repoSlug: String = ""
    var branch: String = "omni-sync-v1"
    var syncWorkspace: Bool = true
    var syncCreations: Bool = true
    var syncVault: Bool = false
    var lastSyncAt: Int64 = 0
    var lastSyncStatus: String = "Chưa đồng bộ"
}

enum MobileAIProvider: String, Codable, CaseIterable, Identifiable {
    case lanDesktop = "lan_desktop"
    case ollamaLan = "ollama_lan"
    case openai = "openai"
    case anthropic = "anthropic"
    case gemini = "gemini"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .lanDesktop: return "Desktop LAN PQC (GAP v2.2.0)"
        case .ollamaLan: return "Ollama LAN"
        case .openai: return "OpenAI Compatible"
        case .anthropic: return "Anthropic Claude"
        case .gemini: return "Google Gemini"
        }
    }
}

struct MobileAIConfig: Codable, Equatable {
    var provider: MobileAIProvider = .lanDesktop
    var endpoint: String = "http://192.168.1.10:11434"
    var model: String = "gemma3:4b"
    var pairedPeerId: String = ""
}

struct PersistedMobileState: Codable {
    var version: Int = 10
    var activeSpaceId: String = "personal"
    var activeTabId: String?
    var spaces: [MobileSpace]
    var favoritesByProfile: [String: [FavoriteItem]]
    var adblockEnabled: Bool = true
    var stripTrackingEnabled: Bool = true
    var adguardUserRules: String = ""
    var syncConfig: SyncConfig = SyncConfig()
    var aiConfig: MobileAIConfig = MobileAIConfig()
    var tombstones: [String: [String: Int64]] = [:]

    static func defaultState() -> PersistedMobileState {
        let personal = MobileSpace(
            id: "personal",
            name: "Cá nhân",
            profileId: "default",
            pinned: [
                PinnedItem(id: "pin-github", title: "GitHub", url: "https://github.com"),
                PinnedItem(id: "pin-hn", title: "Hacker News", url: "https://news.ycombinator.com"),
            ],
            today: [MobileTab(id: "tab-home", title: "Start", url: "", mode: .normal, spaceId: "personal")]
        )
        let work = MobileSpace(
            id: "work",
            name: "Công việc",
            profileId: "default",
            pinned: [
                PinnedItem(id: "pin-docs", title: "Rust Docs", url: "https://docs.rs"),
            ],
            today: []
        )
        return PersistedMobileState(
            activeSpaceId: personal.id,
            activeTabId: personal.today.first?.id,
            spaces: [personal, work],
            favoritesByProfile: [
                "default": [
                    FavoriteItem(id: "fav-apple", title: "Apple", url: "https://apple.com"),
                    FavoriteItem(id: "fav-wiki", title: "Wikipedia", url: "https://wikipedia.org"),
                    FavoriteItem(id: "fav-gh", title: "GitHub", url: "https://github.com"),
                    FavoriteItem(id: "fav-ddg", title: "DuckDuckGo", url: "https://duckduckgo.com"),
                ],
            ]
        )
    }
}

struct GapIdentity: Codable, Equatable {
    var ok: Bool
    var gapVersion: String?
    var nodeId: String?
    var keyAlgorithm: String?
    var fingerprint: String?
    var publicKeyBase64Url: String?
    var error: String?
}

struct GapPeer: Identifiable, Codable, Equatable {
    var peerId: String
    var endpoint: String
    var pinnedIp: String?
    var fingerprint: String
    var trustTier: String
    var status: String
    var pairedAt: String

    var id: String { peerId }
}
