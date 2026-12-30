import SwiftUI
import UIKit

struct SettingsSheetView: View {
    @EnvironmentObject private var store: BrowserStore
    @Environment(\.dismiss) private var dismiss

    @State private var githubPat = KeychainStore.load(.githubPat)
    @State private var syncPass = KeychainStore.load(.syncPassphrase)
    @State private var aiKey = KeychainStore.load(.aiApiKey)

    var body: some View {
        NavigationStack {
            Form {
                Section("AdGuard & Chống theo dõi") {
                    Toggle("Bật chặn quảng cáo (WKContentRuleList)", isOn: $store.state.adblockEnabled)
                        .onChange(of: store.state.adblockEnabled) { _, _ in
                            Task { await store.recompileAdblock() }
                        }
                    Toggle("Cắt tracking params (utm_, fbclid, gclid...)", isOn: $store.state.stripTrackingEnabled)
                        .onChange(of: store.state.stripTrackingEnabled) { _, _ in store.saveState() }
                    LabeledContent("Luật đang hoạt động", value: "\(store.adblockEngine.ruleCount)")
                    if let err = store.adblockEngine.lastCompileError {
                        Text(err).font(.caption).foregroundStyle(.red)
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text("AdGuard User Rules (đồng bộ với Desktop)").font(.caption).foregroundStyle(.secondary)
                        TextEditor(text: $store.state.adguardUserRules)
                            .font(.caption.monospaced())
                            .frame(minHeight: 110)
                    }
                    Button("Áp dụng & biên dịch lại luật") {
                        Task {
                            await store.recompileAdblock()
                            store.toast("Đã biên dịch \(store.adblockEngine.ruleCount) luật AdGuard")
                        }
                    }
                    Button("Xoá cache & cookie", role: .destructive) {
                        store.clearBrowsingData()
                    }
                }

                Section("Đồng bộ E2EE (GitHub Private Repo)") {
                    TextField("owner/repo-private", text: $store.state.syncConfig.repoSlug)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    SecureField("GitHub PAT (lưu Keychain)", text: $githubPat)
                    SecureField("Recovery Passphrase (>=8 ký tự)", text: $syncPass)
                    Toggle("Đồng bộ Spaces / Favorites / Pinned / AdGuard", isOn: $store.state.syncConfig.syncWorkspace)
                    Toggle("Đồng bộ Vault Mật khẩu", isOn: $store.state.syncConfig.syncVault)
                    HStack {
                        Button("Pull từ Cloud") {
                            saveSecrets()
                            Task { await store.pullSync() }
                        }
                        .disabled(store.isSyncing)
                        Spacer()
                        Button("Push lên Cloud") {
                            saveSecrets()
                            Task { await store.pushSync() }
                        }
                        .disabled(store.isSyncing)
                    }
                    Text(store.state.syncConfig.lastSyncStatus)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Section("Omni AI & GAP v2.2.0") {
                    Picker("Provider", selection: $store.state.aiConfig.provider) {
                        ForEach(MobileAIProvider.allCases) { p in
                            Text(p.label).tag(p)
                        }
                    }
                    if store.state.aiConfig.provider == .lanDesktop {
                        TextField("Paired Peer ID", text: $store.state.aiConfig.pairedPeerId)
                            .font(.caption.monospaced())
                        Button("Mở LAN QR Pairing") {
                            dismiss()
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                                store.showLanPairing = true
                            }
                        }
                    } else {
                        TextField("Endpoint", text: $store.state.aiConfig.endpoint)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        TextField("Model", text: $store.state.aiConfig.model)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        SecureField("API Key (lưu Keychain)", text: $aiKey)
                    }
                }

                Section("Vault Mật khẩu (Face ID)") {
                    if !store.vaultUnlocked {
                        Button {
                            Task { await store.unlockVault() }
                        } label: {
                            Label("Mở khoá Vault bằng Face ID", systemImage: "faceid")
                        }
                    } else if store.vaultCredentials.isEmpty {
                        Text("Chưa có mật khẩu nào. Hãy bật Sync Vault và Pull từ Desktop.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(store.vaultCredentials) { cred in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(cred.origin).font(.subheadline.weight(.medium))
                                Text(cred.username).font(.caption).foregroundStyle(.secondary)
                                Button("Sao chép mật khẩu") {
                                    UIPasteboard.general.string = cred.password
                                    store.toast("Đã copy mật khẩu \(cred.origin)")
                                }
                                .font(.caption)
                            }
                        }
                    }
                }

                Section("Thông tin nhân Rust") {
                    LabeledContent("Core Version", value: RustCoreBridge.shared.coreVersion)
                    LabeledContent("Engine", value: "WKWebView + Rust (E2EE/Adblock/GAP)")
                }
            }
            .navigationTitle("Cài đặt Omni")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Lưu") {
                        saveSecrets()
                        store.saveState()
                        dismiss()
                    }
                }
            }
        }
    }

    private func saveSecrets() {
        KeychainStore.save(githubPat, for: .githubPat)
        KeychainStore.save(syncPass, for: .syncPassphrase)
        KeychainStore.save(aiKey, for: .aiApiKey)
        store.saveState()
    }
}
