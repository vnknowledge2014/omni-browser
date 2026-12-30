import Foundation
import OmniMobileCoreFFI

final class RustCoreBridge: @unchecked Sendable {
    static let shared = RustCoreBridge()

    private var gapHandle: UnsafeMutableRawPointer?
    private let gapLock = NSLock()

    private init() {}

    deinit {
        if let h = gapHandle {
            omni_mobile_gap_destroy(h)
        }
    }

    var coreVersion: String {
        guard let ptr = omni_mobile_version() else { return "unknown" }
        return String(cString: ptr)
    }

    private func consumeString(_ ptr: UnsafeMutablePointer<CChar>?) -> String {
        guard let ptr else { return "{}" }
        defer { omni_mobile_free_string(ptr) }
        return String(cString: ptr)
    }

    private func callJson(_ fn: (UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar>?, body: [String: Any]) -> [String: Any] {
        guard let data = try? JSONSerialization.data(withJSONObject: body),
              let str = String(data: data, encoding: .utf8) else {
            return ["ok": false, "error": "JSON encode failed"]
        }
        let raw = str.withCString { cstr in consumeString(fn(cstr)) }
        guard let outData = raw.data(using: .utf8),
              let dict = try? JSONSerialization.jsonObject(with: outData) as? [String: Any] else {
            return ["ok": false, "error": "JSON decode failed"]
        }
        return dict
    }

    // MARK: - E2EE Sync

    func encryptShard(payload: Any, passphrase: String, repoId: String, shard: String, saltBase64: String? = nil, comp: String = "gzip") -> [String: Any] {
        var req: [String: Any] = [
            "payload": payload,
            "passphrase": passphrase,
            "repoId": repoId,
            "shard": shard,
            "comp": comp,
        ]
        if let saltBase64, !saltBase64.isEmpty {
            req["saltBase64"] = saltBase64
        }
        return callJson(omni_mobile_e2ee_encrypt_shard, body: req)
    }

    func decryptShard(envelope: [String: Any], passphrase: String, expectedRepoId: String, expectedShard: String) -> [String: Any] {
        callJson(omni_mobile_e2ee_decrypt_shard, body: [
            "envelope": envelope,
            "passphrase": passphrase,
            "expectedRepoId": expectedRepoId,
            "expectedShard": expectedShard,
        ])
    }

    func signManifest(manifestBodyJson: String, passphrase: String, saltBase64: String) -> [String: Any] {
        callJson(omni_mobile_e2ee_sign_manifest, body: [
            "manifestBodyJson": manifestBodyJson,
            "passphrase": passphrase,
            "saltBase64": saltBase64,
        ])
    }

    func verifyManifest(manifestBodyJson: String, hmac: String, passphrase: String, saltBase64: String) -> [String: Any] {
        callJson(omni_mobile_e2ee_verify_manifest, body: [
            "manifestBodyJson": manifestBodyJson,
            "hmac": hmac,
            "passphrase": passphrase,
            "saltBase64": saltBase64,
        ])
    }

    func mergeWorkspace(local: [String: Any], remote: [String: Any]) -> [String: Any] {
        callJson(omni_mobile_e2ee_merge_workspace, body: [
            "local": local,
            "remote": remote,
            "nowMs": Int64(Date().timeIntervalSince1970 * 1000),
        ])
    }

    // MARK: - Adblock & Tracking Strip

    func compileWkRules(userRules: String, enabledBuiltin: Bool) -> (ruleCount: Int, rulesJson: String) {
        let res = callJson(omni_mobile_adblock_compile_wk_rules, body: [
            "userRules": userRules,
            "enabledBuiltin": enabledBuiltin,
        ])
        let count = res["ruleCount"] as? Int ?? 0
        let json = res["rulesJson"] as? String ?? "[]"
        return (count, json)
    }

    func cosmeticCss(userRules: String, host: String) -> String {
        let res = callJson(omni_mobile_adblock_cosmetic_css, body: [
            "userRules": userRules,
            "host": host,
        ])
        return res["css"] as? String ?? ""
    }

    func stripTracking(url: String) -> (url: String, strippedCount: Int, changed: Bool) {
        let raw = url.withCString { cstr in consumeString(omni_mobile_strip_tracking(cstr)) }
        guard let data = raw.data(using: .utf8),
              let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return (url, 0, false)
        }
        return (
            dict["url"] as? String ?? url,
            dict["strippedCount"] as? Int ?? 0,
            dict["changed"] as? Bool ?? false
        )
    }

    // MARK: - Omni AI Spotlighting

    func buildAiPrompt(mode: String, title: String, url: String, text: String, question: String = "") -> (systemPrompt: String, userPrompt: String) {
        let res = callJson(omni_mobile_ai_build_prompt, body: [
            "mode": mode,
            "title": title,
            "url": url,
            "text": text,
            "question": question,
        ])
        return (
            res["systemPrompt"] as? String ?? "",
            res["userPrompt"] as? String ?? ""
        )
    }

    // MARK: - GraphProtocol v2.2.0 Offline LAN PQC

    private func ensureGapHandle() -> UnsafeMutableRawPointer? {
        gapLock.lock()
        defer { gapLock.unlock() }
        if let existing = gapHandle { return existing }
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let dir = appSupport.appendingPathComponent("omni_gap_mobile", isDirectory: true).path
        var errPtr: UnsafeMutablePointer<CChar>?
        let handle = dir.withCString { cstr in
            omni_mobile_gap_create(cstr, &errPtr)
        }
        if let errPtr {
            omni_mobile_free_string(errPtr)
        }
        gapHandle = handle
        return handle
    }

    func gapIdentity() -> GapIdentity {
        guard let h = ensureGapHandle() else {
            return GapIdentity(ok: false, error: "GAP runtime unavailable")
        }
        let raw = consumeString(omni_mobile_gap_identity(h))
        guard let data = raw.data(using: .utf8),
              let ident = try? JSONDecoder().decode(GapIdentity.self, from: data) else {
            return GapIdentity(ok: false, error: "Failed decoding GAP identity")
        }
        return ident
    }

    func gapListPeers() -> [GapPeer] {
        guard let h = ensureGapHandle() else { return [] }
        let raw = consumeString(omni_mobile_gap_list_peers(h))
        guard let data = raw.data(using: .utf8),
              let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let arr = dict["peers"],
              let arrData = try? JSONSerialization.data(withJSONObject: arr),
              let peers = try? JSONDecoder().decode([GapPeer].self, from: arrData) else {
            return []
        }
        return peers
    }

    func gapAcceptQr(qrUri: String, pinnedIp: String = "") -> [String: Any] {
        guard let h = ensureGapHandle() else { return ["ok": false, "error": "GAP runtime unavailable"] }
        var body: [String: Any] = ["qrUri": qrUri]
        if !pinnedIp.isEmpty { body["pinnedIp"] = pinnedIp }
        guard let data = try? JSONSerialization.data(withJSONObject: body),
              let str = String(data: data, encoding: .utf8) else {
            return ["ok": false, "error": "JSON encode error"]
        }
        let raw = str.withCString { cstr in consumeString(omni_mobile_gap_accept_qr(h, cstr)) }
        guard let outData = raw.data(using: .utf8),
              let dict = try? JSONSerialization.jsonObject(with: outData) as? [String: Any] else {
            return ["ok": false, "error": "JSON decode error"]
        }
        return dict
    }

    func gapRevokePeer(_ peerId: String) -> [String: Any] {
        guard let h = ensureGapHandle() else { return ["ok": false, "error": "GAP runtime unavailable"] }
        let raw = peerId.withCString { cstr in consumeString(omni_mobile_gap_revoke_peer(h, cstr)) }
        guard let data = raw.data(using: .utf8),
              let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return ["ok": false, "error": "JSON decode error"]
        }
        return dict
    }

    func gapLanQuery(peerId: String, query: String, path: String = "/graphql", variables: [String: Any] = [:]) async -> [String: Any] {
        await Task.detached(priority: .userInitiated) { [weak self] in
            guard let self, let h = self.ensureGapHandle() else {
                return ["ok": false, "error": "GAP runtime unavailable"]
            }
            let body: [String: Any] = [
                "peerId": peerId,
                "query": query,
                "path": path,
                "variables": variables,
            ]
            guard let data = try? JSONSerialization.data(withJSONObject: body),
                  let str = String(data: data, encoding: .utf8) else {
                return ["ok": false, "error": "JSON encode error"]
            }
            let raw = str.withCString { cstr in self.consumeString(omni_mobile_gap_lan_query(h, cstr)) }
            guard let outData = raw.data(using: .utf8),
                  let dict = try? JSONSerialization.jsonObject(with: outData) as? [String: Any] else {
                return ["ok": false, "error": "JSON decode error"]
            }
            return dict
        }.value
    }
}
