import CryptoKit
import Foundation

struct SyncPullResult {
    let mergedWorkspace: [String: Any]
    let vaultCredentials: [VaultCredential]?
    let adguardUserRules: String?
    let seq: Int
}

enum GitHubE2EESyncService {
    private static let apiBase = "https://api.github.com"

    static func validateRepoSlug(_ raw: String) throws -> String {
        var clean = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.lowercased().hasPrefix("https://github.com/") {
            clean = String(clean.dropFirst("https://github.com/".count))
        }
        if clean.lowercased().hasSuffix(".git") {
            clean = String(clean.dropLast(4))
        }
        let parts = clean.split(separator: "/")
        guard parts.count == 2,
              !parts[0].isEmpty,
              !parts[1].isEmpty,
              clean.range(of: #"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$"#, options: .regularExpression) != nil else {
            throw NSError(domain: "OmniSync", code: 1, userInfo: [NSLocalizedDescriptionKey: "Repo phải đúng định dạng owner/repo."])
        }
        return clean
    }

    private static func ghRequest(
        method: String,
        path: String,
        token: String,
        body: Any? = nil
    ) async throws -> (status: Int, data: Data, json: [String: Any]?) {
        guard let url = URL(string: "\(apiBase)\(path)") else {
            throw NSError(domain: "OmniSync", code: 2, userInfo: [NSLocalizedDescriptionKey: "URL GitHub API không hợp lệ."])
        }
        var req = URLRequest(url: url, timeoutInterval: 30)
        req.httpMethod = method
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("OmniBrowserMobile-E2EESync/1.0", forHTTPHeaderField: "User-Agent")
        req.setValue("2022-11-28", forHTTPHeaderField: "X-GitHub-Api-Version")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, resp) = try await URLSession.shared.data(for: req)
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        return (status, data, json)
    }

    private static func verifyPrivateRepo(fullName: String, token: String) async throws -> (repoId: String, defaultBranch: String) {
        let res = try await ghRequest(method: "GET", path: "/repos/\(fullName)", token: token)
        guard (200...299).contains(res.status), let json = res.json else {
            let msg = res.json?["message"] as? String ?? "HTTP \(res.status)"
            throw NSError(domain: "OmniSync", code: res.status, userInfo: [NSLocalizedDescriptionKey: "Không truy cập được repo: \(msg)"])
        }
        guard (json["private"] as? Bool) == true else {
            throw NSError(domain: "OmniSync", code: 403, userInfo: [NSLocalizedDescriptionKey: "Bị từ chối: Repo GitHub BẮT BUỘC phải là Private."])
        }
        let repoId: String
        if let idNum = json["id"] as? NSNumber {
            repoId = idNum.stringValue
        } else {
            repoId = fullName
        }
        let defaultBranch = json["default_branch"] as? String ?? "main"
        return (repoId, defaultBranch)
    }

    private static func readFileJson(fullName: String, branch: String, filePath: String, token: String) async throws -> [String: Any]? {
        let encoded = branch.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? branch
        let res = try await ghRequest(method: "GET", path: "/repos/\(fullName)/contents/\(filePath)?ref=\(encoded)", token: token)
        guard (200...299).contains(res.status),
              let contentB64 = res.json?["content"] as? String else {
            return nil
        }
        let compact = contentB64.replacingOccurrences(of: "\\s+", with: "", options: .regularExpression)
        guard let rawData = Data(base64Encoded: compact),
              let obj = try? JSONSerialization.jsonObject(with: rawData) as? [String: Any] else {
            return nil
        }
        return obj
    }

    /// Reconstruct exact compact JS JSON.stringify(manifestBody) key order for HMAC parity with desktop github_e2ee_sync.js
    private static func canonicalManifestBodyJson(
        v: Int,
        repoId: String,
        branch: String,
        seq: Int,
        deviceId: String,
        updatedAt: Int64,
        shards: [String: String],
        shardOrder: [String]
    ) -> String {
        func esc(_ s: String) -> String {
            let d = try? JSONSerialization.data(withJSONObject: [s])
            let arrStr = d.flatMap { String(data: $0, encoding: .utf8) } ?? "[\"\"]"
            return String(arrStr.dropFirst().dropLast())
        }
        var pairs: [String] = []
        var seen = Set<String>()
        for k in shardOrder {
            if let val = shards[k], !seen.contains(k) {
                pairs.append("\(esc(k)):\(esc(val))")
                seen.insert(k)
            }
        }
        for k in shards.keys.sorted() where !seen.contains(k) {
            if let val = shards[k] {
                pairs.append("\(esc(k)):\(esc(val))")
            }
        }
        let shardsJson = "{\(pairs.joined(separator: ","))}"
        return "{\"v\":\(v),\"repoId\":\(esc(repoId)),\"branch\":\(esc(branch)),\"seq\":\(seq),\"deviceId\":\(esc(deviceId)),\"updatedAt\":\(updatedAt),\"shards\":\(shardsJson)}"
    }

    private static func sha256Hex(_ text: String) -> String {
        let digest = SHA256.hash(data: Data(text.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    static func pull(
        config: SyncConfig,
        token: String,
        passphrase: String,
        localWorkspaceDict: [String: Any]
    ) async throws -> SyncPullResult {
        let fullName = try validateRepoSlug(config.repoSlug)
        guard !token.isEmpty else {
            throw NSError(domain: "OmniSync", code: 3, userInfo: [NSLocalizedDescriptionKey: "Thiếu GitHub Personal Access Token (PAT)."])
        }
        guard passphrase.count >= 8 else {
            throw NSError(domain: "OmniSync", code: 4, userInfo: [NSLocalizedDescriptionKey: "Recovery Passphrase phải >= 8 ký tự."])
        }
        let repoMeta = try await verifyPrivateRepo(fullName: fullName, token: token)
        let branch = config.branch.isEmpty ? "omni-sync-v1" : config.branch

        guard let canary = try await readFileJson(fullName: fullName, branch: branch, filePath: "canary.enc", token: token),
              let saltBase64 = canary["salt"] as? String else {
            throw NSError(domain: "OmniSync", code: 404, userInfo: [NSLocalizedDescriptionKey: "Chưa tìm thấy canary.enc trên branch \(branch)."])
        }

        let canaryDec = RustCoreBridge.shared.decryptShard(
            envelope: canary,
            passphrase: passphrase,
            expectedRepoId: repoMeta.repoId,
            expectedShard: "__canary__"
        )
        guard (canaryDec["ok"] as? Bool) == true else {
            throw NSError(domain: "OmniSync", code: 401, userInfo: [NSLocalizedDescriptionKey: "Sai passphrase hoặc dữ liệu canary bị hỏng."])
        }

        let manifest = try await readFileJson(fullName: fullName, branch: branch, filePath: "manifest.json", token: token)
        var seq = 0
        if let mBody = manifest?["body"] as? [String: Any],
           let hmac = manifest?["hmac"] as? String {
            seq = (mBody["seq"] as? NSNumber)?.intValue ?? 0
            let shards = mBody["shards"] as? [String: String] ?? [:]
            let bodyJson = canonicalManifestBodyJson(
                v: (mBody["v"] as? NSNumber)?.intValue ?? 1,
                repoId: mBody["repoId"] as? String ?? repoMeta.repoId,
                branch: mBody["branch"] as? String ?? branch,
                seq: seq,
                deviceId: mBody["deviceId"] as? String ?? "",
                updatedAt: (mBody["updatedAt"] as? NSNumber)?.int64Value ?? 0,
                shards: shards,
                shardOrder: ["workspace", "creations", "vault"]
            )
            let verified = RustCoreBridge.shared.verifyManifest(
                manifestBodyJson: bodyJson,
                hmac: hmac,
                passphrase: passphrase,
                saltBase64: saltBase64
            )
            if (verified["valid"] as? Bool) != true {
                // Retry once with alternate key orders (creations/workspace/vault) if desktop mutated shards map incrementally
                let altOrders = [
                    Array(shards.keys),
                    ["creations", "workspace", "vault"],
                    ["vault", "workspace", "creations"],
                    ["workspace", "vault", "creations"],
                ]
                var okAny = false
                for order in altOrders {
                    let candidate = canonicalManifestBodyJson(
                        v: (mBody["v"] as? NSNumber)?.intValue ?? 1,
                        repoId: mBody["repoId"] as? String ?? repoMeta.repoId,
                        branch: mBody["branch"] as? String ?? branch,
                        seq: seq,
                        deviceId: mBody["deviceId"] as? String ?? "",
                        updatedAt: (mBody["updatedAt"] as? NSNumber)?.int64Value ?? 0,
                        shards: shards,
                        shardOrder: order
                    )
                    let rv = RustCoreBridge.shared.verifyManifest(
                        manifestBodyJson: candidate,
                        hmac: hmac,
                        passphrase: passphrase,
                        saltBase64: saltBase64
                    )
                    if (rv["valid"] as? Bool) == true { okAny = true; break }
                }
                guard okAny else {
                    throw NSError(domain: "OmniSync", code: 403, userInfo: [NSLocalizedDescriptionKey: "ERR_MANIFEST_HMAC: Chữ ký manifest không khớp."])
                }
            }
        }

        var merged = localWorkspaceDict
        var extractedRules: String? = nil
        if config.syncWorkspace,
           let wsEnv = try await readFileJson(fullName: fullName, branch: branch, filePath: "workspace.enc", token: token) {
            let wsDec = RustCoreBridge.shared.decryptShard(
                envelope: wsEnv,
                passphrase: passphrase,
                expectedRepoId: repoMeta.repoId,
                expectedShard: "workspace"
            )
            guard (wsDec["ok"] as? Bool) == true,
                  let remoteWs = wsDec["payload"] as? [String: Any] else {
                throw NSError(domain: "OmniSync", code: 500, userInfo: [NSLocalizedDescriptionKey: "Không giải mã được workspace.enc"])
            }
            let mergeRes = RustCoreBridge.shared.mergeWorkspace(local: localWorkspaceDict, remote: remoteWs)
            if let mergedObj = mergeRes["merged"] as? [String: Any] {
                merged = mergedObj
            }
            if let settings = remoteWs["settings"] as? [String: Any],
               let rules = settings["adguardUserRules"] as? String {
                extractedRules = rules
            }
        }

        var pulledCreds: [VaultCredential]? = nil
        if config.syncVault,
           let vaultEnv = try await readFileJson(fullName: fullName, branch: branch, filePath: "vault.enc", token: token) {
            let vaultDec = RustCoreBridge.shared.decryptShard(
                envelope: vaultEnv,
                passphrase: passphrase,
                expectedRepoId: repoMeta.repoId,
                expectedShard: "vault"
            )
            if (vaultDec["ok"] as? Bool) == true,
               let vPayload = vaultDec["payload"] as? [String: Any],
               let rawCreds = vPayload["credentials"] as? [[String: Any]] {
                pulledCreds = rawCreds.compactMap { item in
                    guard let origin = item["origin"] as? String,
                          let password = item["password"] as? String else { return nil }
                    return VaultCredential(
                        id: (item["id"] as? String) ?? UUID().uuidString,
                        origin: origin,
                        host: item["host"] as? String,
                        username: (item["username"] as? String) ?? "",
                        password: password,
                        notes: item["notes"] as? String
                    )
                }
            }
        }

        return SyncPullResult(
            mergedWorkspace: merged,
            vaultCredentials: pulledCreds,
            adguardUserRules: extractedRules,
            seq: seq
        )
    }

    static func push(
        config: SyncConfig,
        token: String,
        passphrase: String,
        workspaceDict: [String: Any],
        vaultCreds: [VaultCredential]?
    ) async throws -> Int {
        let fullName = try validateRepoSlug(config.repoSlug)
        guard !token.isEmpty else {
            throw NSError(domain: "OmniSync", code: 3, userInfo: [NSLocalizedDescriptionKey: "Thiếu GitHub Personal Access Token (PAT)."])
        }
        guard passphrase.count >= 8 else {
            throw NSError(domain: "OmniSync", code: 4, userInfo: [NSLocalizedDescriptionKey: "Recovery Passphrase phải >= 8 ký tự."])
        }
        let repoMeta = try await verifyPrivateRepo(fullName: fullName, token: token)
        let branch = config.branch.isEmpty ? "omni-sync-v1" : config.branch
        let encodedBranch = branch.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? branch

        var refRes = try await ghRequest(method: "GET", path: "/repos/\(fullName)/git/ref/heads/\(encodedBranch)", token: token)
        if refRes.status == 404 {
            let defEnc = repoMeta.defaultBranch.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? repoMeta.defaultBranch
            var baseRef = try await ghRequest(method: "GET", path: "/repos/\(fullName)/git/ref/heads/\(defEnc)", token: token)
            if baseRef.status == 404 {
                let readme = Data("# Omni Browser Zero-Knowledge E2EE Sync Vault\n".utf8).base64EncodedString()
                _ = try await ghRequest(
                    method: "PUT",
                    path: "/repos/\(fullName)/contents/README.md",
                    token: token,
                    body: ["message": "omni-e2ee: initialize vault", "content": readme]
                )
                baseRef = try await ghRequest(method: "GET", path: "/repos/\(fullName)/git/ref/heads/\(defEnc)", token: token)
            }
            if let sha = (baseRef.json?["object"] as? [String: Any])?["sha"] as? String {
                _ = try await ghRequest(
                    method: "POST",
                    path: "/repos/\(fullName)/git/refs",
                    token: token,
                    body: ["ref": "refs/heads/\(branch)", "sha": sha]
                )
                refRes = try await ghRequest(method: "GET", path: "/repos/\(fullName)/git/ref/heads/\(encodedBranch)", token: token)
            }
        }
        guard let parentSha = (refRes.json?["object"] as? [String: Any])?["sha"] as? String else {
            throw NSError(domain: "OmniSync", code: 500, userInfo: [NSLocalizedDescriptionKey: "Không lấy được ref của branch \(branch)."])
        }

        let existingCanary = try? await readFileJson(fullName: fullName, branch: branch, filePath: "canary.enc", token: token)
        let prevManifest = try? await readFileJson(fullName: fullName, branch: branch, filePath: "manifest.json", token: token)

        var saltBase64: String? = nil
        if let existingCanary {
            let check = RustCoreBridge.shared.decryptShard(
                envelope: existingCanary,
                passphrase: passphrase,
                expectedRepoId: repoMeta.repoId,
                expectedShard: "__canary__"
            )
            guard (check["ok"] as? Bool) == true else {
                throw NSError(domain: "OmniSync", code: 401, userInfo: [NSLocalizedDescriptionKey: "Sai passphrase với canary trên remote."])
            }
            saltBase64 = existingCanary["salt"] as? String
        }

        let prevBody = prevManifest?["body"] as? [String: Any]
        let seq = ((prevBody?["seq"] as? NSNumber)?.intValue ?? 0) + 1
        var shardHashes = (prevBody?["shards"] as? [String: String]) ?? [:]
        var files: [String: String] = [:]

        let canaryRes = RustCoreBridge.shared.encryptShard(
            payload: ["check": "OMNI_E2EE_CANARY_V1", "repoId": repoMeta.repoId, "seq": seq, "deviceId": "omni-mobile-ios"],
            passphrase: passphrase,
            repoId: repoMeta.repoId,
            shard: "__canary__",
            saltBase64: saltBase64
        )
        guard (canaryRes["ok"] as? Bool) == true,
              let canaryEnv = canaryRes["envelope"] as? [String: Any],
              let activeSalt = canaryEnv["salt"] as? String else {
            throw NSError(domain: "OmniSync", code: 500, userInfo: [NSLocalizedDescriptionKey: "Lỗi mã hóa canary."])
        }
        files["canary.enc"] = String(data: try JSONSerialization.data(withJSONObject: canaryEnv), encoding: .utf8) ?? "{}"

        if config.syncWorkspace {
            let wsRes = RustCoreBridge.shared.encryptShard(
                payload: workspaceDict,
                passphrase: passphrase,
                repoId: repoMeta.repoId,
                shard: "workspace",
                saltBase64: activeSalt
            )
            guard (wsRes["ok"] as? Bool) == true,
                  let wsEnv = wsRes["envelope"] as? [String: Any] else {
                throw NSError(domain: "OmniSync", code: 500, userInfo: [NSLocalizedDescriptionKey: "Lỗi mã hóa workspace."])
            }
            let wsStr = String(data: try JSONSerialization.data(withJSONObject: wsEnv), encoding: .utf8) ?? "{}"
            files["workspace.enc"] = wsStr
            shardHashes["workspace"] = sha256Hex(wsStr)
        }

        if config.syncVault, let creds = vaultCreds {
            let rawCreds = creds.map { c -> [String: Any] in
                [
                    "id": c.id,
                    "origin": c.origin,
                    "host": c.host ?? "",
                    "username": c.username,
                    "password": c.password,
                    "notes": c.notes ?? "",
                ]
            }
            let vRes = RustCoreBridge.shared.encryptShard(
                payload: ["credentials": rawCreds],
                passphrase: passphrase,
                repoId: repoMeta.repoId,
                shard: "vault",
                saltBase64: activeSalt
            )
            guard (vRes["ok"] as? Bool) == true,
                  let vEnv = vRes["envelope"] as? [String: Any] else {
                throw NSError(domain: "OmniSync", code: 500, userInfo: [NSLocalizedDescriptionKey: "Lỗi mã hóa vault."])
            }
            let vStr = String(data: try JSONSerialization.data(withJSONObject: vEnv), encoding: .utf8) ?? "{}"
            files["vault.enc"] = vStr
            shardHashes["vault"] = sha256Hex(vStr)
        }

        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        let bodyCompact = canonicalManifestBodyJson(
            v: 1,
            repoId: repoMeta.repoId,
            branch: branch,
            seq: seq,
            deviceId: "omni-mobile-ios",
            updatedAt: nowMs,
            shards: shardHashes,
            shardOrder: ["workspace", "creations", "vault"]
        )
        let signRes = RustCoreBridge.shared.signManifest(manifestBodyJson: bodyCompact, passphrase: passphrase, saltBase64: activeSalt)
        guard (signRes["ok"] as? Bool) == true,
              let hmac = signRes["hmac"] as? String else {
            throw NSError(domain: "OmniSync", code: 500, userInfo: [NSLocalizedDescriptionKey: "Lỗi ký HMAC manifest."])
        }
        files["manifest.json"] = "{\"body\":\(bodyCompact),\"hmac\":\"\(hmac)\"}"

        var treeEntries: [[String: String]] = []
        for (filePath, content) in files {
            let blob = try await ghRequest(
                method: "POST",
                path: "/repos/\(fullName)/git/blobs",
                token: token,
                body: ["content": content, "encoding": "utf-8"]
            )
            guard let sha = blob.json?["sha"] as? String else {
                throw NSError(domain: "OmniSync", code: 500, userInfo: [NSLocalizedDescriptionKey: "Không tạo được blob cho \(filePath)"])
            }
            treeEntries.append(["path": filePath, "mode": "100644", "type": "blob", "sha": sha])
        }

        let parentCommit = try await ghRequest(method: "GET", path: "/repos/\(fullName)/git/commits/\(parentSha)", token: token)
        let baseTreeSha = (parentCommit.json?["tree"] as? [String: Any])?["sha"] as? String ?? parentSha
        let tree = try await ghRequest(
            method: "POST",
            path: "/repos/\(fullName)/git/trees",
            token: token,
            body: ["base_tree": baseTreeSha, "tree": treeEntries]
        )
        guard let treeSha = tree.json?["sha"] as? String else {
            throw NSError(domain: "OmniSync", code: 500, userInfo: [NSLocalizedDescriptionKey: "Không tạo được Git tree."])
        }
        let commit = try await ghRequest(
            method: "POST",
            path: "/repos/\(fullName)/git/commits",
            token: token,
            body: [
                "message": "omni-e2ee: mobile sync #\(seq)",
                "tree": treeSha,
                "parents": [parentSha],
            ]
        )
        guard let commitSha = commit.json?["sha"] as? String else {
            throw NSError(domain: "OmniSync", code: 500, userInfo: [NSLocalizedDescriptionKey: "Không tạo được Git commit."])
        }
        let patch = try await ghRequest(
            method: "PATCH",
            path: "/repos/\(fullName)/git/refs/heads/\(encodedBranch)",
            token: token,
            body: ["sha": commitSha, "force": false]
        )
        guard (200...299).contains(patch.status) else {
            throw NSError(domain: "OmniSync", code: patch.status, userInfo: [NSLocalizedDescriptionKey: "Không cập nhật được branch \(branch)."])
        }
        return seq
    }
}
