import SwiftUI

struct ContentView: View {
    @EnvironmentObject private var store: BrowserStore

    var body: some View {
        ZStack(alignment: .bottom) {
            backgroundColor.ignoresSafeArea()

            VStack(spacing: 0) {
                if store.isLoading && store.estimatedProgress > 0 && store.estimatedProgress < 1 {
                    GeometryReader { geo in
                        Rectangle()
                            .fill(store.isPrivateMode ? Color.purple : Color.orange)
                            .frame(width: geo.size.width * store.estimatedProgress, height: 2.5)
                    }
                    .frame(height: 2.5)
                }

                ZStack {
                    if let tab = store.activeTab, !tab.isStartPage {
                        OmniWebViewContainer(tab: tab, store: store)
                            .id(tab.id)
                            .ignoresSafeArea(edges: .bottom)
                    } else {
                        StartPageView()
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }

            BottomOmniboxBar()
                .padding(.horizontal, 12)
                .padding(.bottom, 8)

            if let toast = store.statusToast {
                Text(toast)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(Color.black.opacity(0.86), in: Capsule())
                    .overlay(Capsule().stroke(Color.white.opacity(0.14), lineWidth: 1))
                    .padding(.bottom, 88)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.spring(response: 0.28, dampingFraction: 0.85), value: store.statusToast)
        .sheet(isPresented: $store.showDrawer) {
            TabSpaceDrawerView()
                .environmentObject(store)
        }
        .sheet(isPresented: $store.showAiSheet) {
            OmniAISheetView()
                .environmentObject(store)
        }
        .sheet(isPresented: $store.showLanPairing) {
            LanQrPairingView()
                .environmentObject(store)
        }
        .sheet(isPresented: $store.showSettings) {
            SettingsSheetView()
                .environmentObject(store)
        }
        .fullScreenCover(isPresented: $store.showReader) {
            ReaderModeView(
                title: store.readerTitle,
                url: store.pageUrl,
                content: store.readerContent,
                onClose: { store.showReader = false },
                onSummarize: {
                    store.showReader = false
                    store.showAiSheet = true
                }
            )
        }
    }

    private var backgroundColor: Color {
        store.isPrivateMode
            ? Color(red: 0.08, green: 0.05, blue: 0.13)
            : Color(red: 0.05, green: 0.05, blue: 0.07)
    }
}

private struct StartPageView: View {
    @EnvironmentObject private var store: BrowserStore
    @State private var searchText = ""

    private let columns = [
        GridItem(.flexible(), spacing: 12),
        GridItem(.flexible(), spacing: 12),
        GridItem(.flexible(), spacing: 12),
        GridItem(.flexible(), spacing: 12),
    ]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                HStack(alignment: .center) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(store.isPrivateMode ? "Private Mode" : store.activeSpace.name)
                            .font(.largeTitle.bold())
                            .foregroundStyle(.white)
                        Text(store.isPrivateMode
                             ? "In-memory · Non-persistent cookies · 1-tap Burn"
                             : "Omni Browser Mobile · GAP v2.2.0")
                            .font(.caption)
                            .foregroundStyle(.white.opacity(0.6))
                    }
                    Spacer()
                    Button {
                        store.showLanPairing = true
                    } label: {
                        Image(systemName: "qrcode.viewfinder")
                            .font(.title3)
                            .foregroundStyle(store.gapPeers.isEmpty ? .white.opacity(0.75) : .green)
                            .padding(10)
                            .background(Color.white.opacity(0.08), in: Circle())
                    }
                }
                .padding(.top, 20)

                HStack(spacing: 10) {
                    Image(systemName: "magnifyingglass")
                        .foregroundStyle(.white.opacity(0.55))
                    TextField("Tìm kiếm hoặc nhập URL...", text: $searchText)
                        .foregroundStyle(.white)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .submitLabel(.go)
                        .onSubmit {
                            let q = searchText
                            searchText = ""
                            store.navigate(to: q)
                        }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                .background(Color.white.opacity(0.09), in: RoundedRectangle(cornerRadius: 16))
                .overlay(
                    RoundedRectangle(cornerRadius: 16)
                        .stroke(store.isPrivateMode ? Color.purple.opacity(0.5) : Color.white.opacity(0.12), lineWidth: 1)
                )

                if !store.isPrivateMode {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("Favorites")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.white.opacity(0.55))
                            .textCase(.uppercase)

                        LazyVGrid(columns: columns, spacing: 12) {
                            ForEach(store.activeFavorites) { fav in
                                Button {
                                    store.navigate(to: fav.url)
                                } label: {
                                    VStack(spacing: 8) {
                                        Text(String(fav.title.prefix(1)).uppercased())
                                            .font(.title2.bold())
                                            .foregroundStyle(.white)
                                            .frame(width: 56, height: 56)
                                            .background(Color.white.opacity(0.09), in: RoundedRectangle(cornerRadius: 16))
                                        Text(fav.title)
                                            .font(.caption2)
                                            .foregroundStyle(.white.opacity(0.8))
                                            .lineLimit(1)
                                    }
                                }
                            }
                        }
                    }

                    if !store.activeSpace.pinned.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Pinned · \(store.activeSpace.name)")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.white.opacity(0.55))
                                .textCase(.uppercase)

                            ForEach(store.activeSpace.pinned) { item in
                                Button {
                                    if let u = item.url, !u.isEmpty {
                                        store.navigate(to: u)
                                    }
                                } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: item.type == "folder" ? "folder.fill" : "pin.fill")
                                            .foregroundStyle(.orange)
                                            .frame(width: 24)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(item.title)
                                                .font(.subheadline.weight(.medium))
                                                .foregroundStyle(.white)
                                            if let u = item.url {
                                                Text(u)
                                                    .font(.caption2)
                                                    .foregroundStyle(.white.opacity(0.45))
                                                    .lineLimit(1)
                                            }
                                        }
                                        Spacer()
                                        Image(systemName: "chevron.right")
                                            .font(.caption)
                                            .foregroundStyle(.white.opacity(0.3))
                                    }
                                    .padding(12)
                                    .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 14))
                                }
                            }
                        }
                    }
                } else {
                    VStack(spacing: 12) {
                        Image(systemName: "eye.slash.fill")
                            .font(.system(size: 38))
                            .foregroundStyle(.purple)
                        Text("Không lưu lịch sử, cookie hay cache")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(.white.opacity(0.85))
                        Text("Mọi tab Private dùng WKWebsiteDataStore.nonPersistent() và gắn cùng bộ lọc AdGuard.")
                            .font(.caption)
                            .foregroundStyle(.white.opacity(0.55))
                            .multilineTextAlignment(.center)
                        Button {
                            store.burnPrivateSession()
                        } label: {
                            Label("Đốt phiên Private", systemImage: "flame.fill")
                                .font(.subheadline.weight(.semibold))
                                .padding(.horizontal, 16)
                                .padding(.vertical, 10)
                                .background(Color.purple.opacity(0.35), in: Capsule())
                                .foregroundStyle(.white)
                        }
                        .padding(.top, 6)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 36)
                }

                HStack(spacing: 10) {
                    StatusChip(icon: "shield.lefthalf.filled", label: "\(store.adblockEngine.ruleCount) luật chặn", tint: .orange)
                    StatusChip(icon: "link.badge.plus", label: "Đã cắt \(store.strippedParamsCount) param", tint: .cyan)
                    StatusChip(icon: "lock.shield", label: store.gapPeers.isEmpty ? "LAN chưa pair" : "\(store.gapPeers.count) peer PQC", tint: store.gapPeers.isEmpty ? .gray : .green)
                }
                .padding(.top, 4)

                Spacer(minLength: 100)
            }
            .padding(.horizontal, 18)
        }
    }
}

private struct StatusChip: View {
    let icon: String
    let label: String
    let tint: Color

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: icon)
                .font(.caption2)
                .foregroundStyle(tint)
            Text(label)
                .font(.caption2.weight(.medium))
                .foregroundStyle(.white.opacity(0.8))
                .lineLimit(1)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 6)
        .background(Color.white.opacity(0.06), in: Capsule())
    }
}
