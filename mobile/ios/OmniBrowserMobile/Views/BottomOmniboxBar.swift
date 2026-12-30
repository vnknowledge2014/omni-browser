import SwiftUI

struct BottomOmniboxBar: View {
    @EnvironmentObject private var store: BrowserStore
    @State private var isEditing = false
    @State private var urlDraft = ""
    @FocusState private var fieldFocused: Bool

    var body: some View {
        Group {
            if store.isBottomBarCollapsed && !isEditing {
                collapsedPill
            } else {
                expandedBar
            }
        }
        .gesture(
            DragGesture(minimumDistance: 36)
                .onEnded { val in
                    guard !isEditing else { return }
                    if val.translation.width < -55 {
                        store.switchTab(delta: 1)
                    } else if val.translation.width > 55 {
                        store.switchTab(delta: -1)
                    } else if val.translation.height < -40 {
                        store.showDrawer = true
                    }
                }
        )
    }

    private var collapsedPill: some View {
        Button {
            withAnimation(.easeOut(duration: 0.18)) {
                store.isBottomBarCollapsed = false
            }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: store.isPrivateMode ? "eye.slash.fill" : "shield.lefthalf.filled")
                    .font(.caption2)
                    .foregroundStyle(store.isPrivateMode ? .purple : .orange)
                Text(store.activeTab?.displayHost ?? "Omni")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.white)
                    .lineLimit(1)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .background(.ultraThinMaterial, in: Capsule())
            .overlay(Capsule().stroke(Color.white.opacity(0.14), lineWidth: 1))
        }
    }

    private var expandedBar: some View {
        VStack(spacing: 8) {
            if isEditing {
                HStack(spacing: 10) {
                    Image(systemName: "globe")
                        .foregroundStyle(.white.opacity(0.55))
                    TextField("Nhập URL hoặc tìm kiếm", text: $urlDraft)
                        .foregroundStyle(.white)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .submitLabel(.go)
                        .focused($fieldFocused)
                        .onSubmit {
                            let target = urlDraft
                            isEditing = false
                            fieldFocused = false
                            store.navigate(to: target)
                        }
                    if !urlDraft.isEmpty {
                        Button { urlDraft = "" } label: {
                            Image(systemName: "xmark.circle.fill")
                                .foregroundStyle(.white.opacity(0.45))
                        }
                    }
                    Button("Huỷ") {
                        isEditing = false
                        fieldFocused = false
                    }
                    .font(.subheadline)
                    .foregroundStyle(.orange)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
            } else {
                HStack(spacing: 8) {
                    Button {
                        urlDraft = store.pageUrl
                        isEditing = true
                        fieldFocused = true
                    } label: {
                        HStack(spacing: 7) {
                            Image(systemName: store.isPrivateMode ? "eye.slash.fill" : (store.pageUrl.hasPrefix("https") ? "lock.fill" : "magnifyingglass"))
                                .font(.caption)
                                .foregroundStyle(store.isPrivateMode ? .purple : (store.pageUrl.hasPrefix("https") ? .green : .white.opacity(0.6)))
                            Text(store.activeTab?.displayHost ?? "Tìm kiếm hoặc nhập URL")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(.white)
                                .lineLimit(1)
                            Spacer(minLength: 4)
                            if store.adblockEngine.ruleCount > 0 && store.state.adblockEnabled {
                                Image(systemName: "shield.fill")
                                    .font(.caption2)
                                    .foregroundStyle(.orange.opacity(0.9))
                            }
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 9)
                        .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 14))
                    }

                    Button {
                        store.showAiSheet = true
                    } label: {
                        Image(systemName: "sparkles")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.orange)
                            .frame(width: 38, height: 38)
                            .background(Color.orange.opacity(0.16), in: Circle())
                    }

                    Button {
                        store.showDrawer = true
                    } label: {
                        ZStack {
                            RoundedRectangle(cornerRadius: 8)
                                .stroke(Color.white.opacity(0.7), lineWidth: 1.5)
                                .frame(width: 24, height: 24)
                            Text("\(store.activeTabs.count)")
                                .font(.caption2.bold())
                                .foregroundStyle(.white)
                        }
                        .frame(width: 34, height: 34)
                    }

                    Menu {
                        Button {
                            Task { await store.openReaderMode() }
                        } label: {
                            Label("Reader Mode", systemImage: "doc.plaintext")
                        }
                        Button {
                            store.reloadOrStop()
                        } label: {
                            Label(store.isLoading ? "Dừng tải" : "Tải lại trang", systemImage: store.isLoading ? "xmark" : "arrow.clockwise")
                        }
                        if store.canGoBack {
                            Button { store.goBack() } label: { Label("Quay lại", systemImage: "chevron.left") }
                        }
                        if store.canGoForward {
                            Button { store.goForward() } label: { Label("Đi tiếp", systemImage: "chevron.right") }
                        }
                        Divider()
                        if !store.isPrivateMode && !store.pageUrl.isEmpty {
                            Button { store.addFavoriteCurrentPage() } label: { Label("Thêm Favorite", systemImage: "star") }
                            Button { store.pinCurrentPage() } label: { Label("Ghim vào Space", systemImage: "pin") }
                        }
                        Button { store.toggleElementPicker() } label: { Label("Chặn phần tử (AdGuard)", systemImage: "hand.tap") }
                        Divider()
                        Button { store.showLanPairing = true } label: { Label("GAP LAN QR Pairing", systemImage: "qrcode") }
                        Button { store.showSettings = true } label: { Label("Cài đặt", systemImage: "gearshape") }
                    } label: {
                        Image(systemName: "ellipsis.circle")
                            .font(.title3)
                            .foregroundStyle(.white.opacity(0.85))
                            .frame(width: 32, height: 34)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
            }
        }
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 22))
        .overlay(
            RoundedRectangle(cornerRadius: 22)
                .stroke(store.isPrivateMode ? Color.purple.opacity(0.48) : Color.white.opacity(0.14), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.45), radius: 14, y: 6)
    }
}
