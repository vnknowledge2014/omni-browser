import SwiftUI

struct OmniAISheetView: View {
    @EnvironmentObject private var store: BrowserStore
    @Environment(\.dismiss) private var dismiss

    @State private var messages: [OmniAIMessage] = []
    @State private var question = ""
    @State private var isBusy = false

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    Image(systemName: "bolt.shield.fill")
                        .font(.caption)
                        .foregroundStyle(.orange)
                    Text(store.state.aiConfig.provider.label)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.white.opacity(0.8))
                    Spacer()
                    Text("<gap:untrusted>")
                        .font(.caption2.monospaced())
                        .foregroundStyle(.green.opacity(0.9))
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .background(Color.white.opacity(0.05))

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        quickChip("Tóm tắt trang này", mode: "summarize")
                        quickChip("Ý chính", mode: "key_points")
                        quickChip("Dịch sang tiếng Việt", mode: "translate_vi")
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                }

                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 12) {
                        if messages.isEmpty {
                            Text("Omni AI tự động bọc nội dung web bằng thẻ <gap:untrusted> trong Rust core trước khi gửi qua LAN PQC / Ollama / BYOK.")
                                .font(.caption)
                                .foregroundStyle(.white.opacity(0.55))
                                .padding(.top, 28)
                                .frame(maxWidth: .infinity, alignment: .center)
                                .multilineTextAlignment(.center)
                        }
                        ForEach(messages) { msg in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(msg.content)
                                    .font(.subheadline)
                                    .foregroundStyle(.white)
                                    .textSelection(.enabled)
                                if let label = msg.routeLabel {
                                    Text(label)
                                        .font(.caption2)
                                        .foregroundStyle(.white.opacity(0.45))
                                }
                            }
                            .padding(12)
                            .frame(maxWidth: .infinity, alignment: msg.role == "user" ? .trailing : .leading)
                            .background(msg.role == "user" ? Color.orange.opacity(0.24) : Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 14))
                        }
                        if isBusy {
                            ProgressView("Đang phân tích...")
                                .tint(.orange)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.vertical, 8)
                        }
                    }
                    .padding(16)
                }

                HStack(spacing: 10) {
                    TextField("Hỏi về trang hiện tại...", text: $question)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(Color.white.opacity(0.09), in: RoundedRectangle(cornerRadius: 18))
                        .submitLabel(.send)
                        .onSubmit {
                            let q = question
                            question = ""
                            Task { await send(mode: "ask", userLabel: q, q: q) }
                        }
                    Button {
                        let q = question
                        question = ""
                        Task { await send(mode: "ask", userLabel: q, q: q) }
                    } label: {
                        Image(systemName: "arrow.up.circle.fill")
                            .font(.title)
                            .foregroundStyle(question.isEmpty ? .gray : .orange)
                    }
                    .disabled(question.trimmingCharacters(in: .whitespaces).isEmpty || isBusy)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(Color.black.opacity(0.35))
            }
            .background(Color(red: 0.06, green: 0.06, blue: 0.08).ignoresSafeArea())
            .navigationTitle("Omni AI")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Đóng") { dismiss() }
                }
            }
        }
    }

    private func quickChip(_ label: String, mode: String) -> some View {
        Button {
            Task { await send(mode: mode, userLabel: label, q: "") }
        } label: {
            Text(label)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.white)
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(Color.orange.opacity(0.22), in: Capsule())
                .overlay(Capsule().stroke(Color.orange.opacity(0.45), lineWidth: 1))
        }
        .disabled(isBusy)
    }

    private func send(mode: String, userLabel: String, q: String) async {
        guard !isBusy else { return }
        let cleanLabel = userLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanLabel.isEmpty else { return }
        messages.append(OmniAIMessage(role: "user", content: cleanLabel, routeLabel: nil))
        isBusy = true
        defer { isBusy = false }

        let pageText = await store.extractCurrentPageText()
        let result = await OmniAIService.ask(
            mode: mode,
            title: store.pageTitle,
            url: store.pageUrl,
            pageText: pageText,
            question: q,
            config: store.state.aiConfig,
            apiKey: KeychainStore.load(.aiApiKey)
        )
        switch result {
        case .success(let pair):
            messages.append(OmniAIMessage(role: "assistant", content: pair.text, routeLabel: pair.routeLabel))
        case .failure(let err):
            messages.append(OmniAIMessage(role: "system", content: "Lỗi: \(err.localizedDescription)", routeLabel: "Chuyển provider trong Cài đặt nếu cần"))
        }
    }
}
