import SwiftUI

struct TabSpaceDrawerView: View {
    @EnvironmentObject private var store: BrowserStore
    @Environment(\.dismiss) private var dismiss
    @State private var newSpaceName = ""
    @State private var showingNewSpaceAlert = false

    private let gridCols = [
        GridItem(.flexible(), spacing: 12),
        GridItem(.flexible(), spacing: 12),
    ]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    Picker("Chế độ", selection: Binding(
                        get: { store.isPrivateMode },
                        set: { store.togglePrivateMode($0) }
                    )) {
                        Text("Thường").tag(false)
                        Text("Private").tag(true)
                    }
                    .pickerStyle(.segmented)

                    if store.isPrivateMode {
                        HStack {
                            Label("Phiên ẩn danh in-memory", systemImage: "eye.slash.fill")
                                .font(.caption)
                                .foregroundStyle(.purple)
                            Spacer()
                            Button(role: .destructive) {
                                store.burnPrivateSession()
                                dismiss()
                            } label: {
                                Label("Burn", systemImage: "flame.fill")
                                    .font(.caption.weight(.semibold))
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(.purple)
                        }
                    } else {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                ForEach(store.state.spaces) { sp in
                                    Button {
                                        store.selectSpace(sp.id)
                                    } label: {
                                        Text(sp.name)
                                            .font(.subheadline.weight(.medium))
                                            .padding(.horizontal, 14)
                                            .padding(.vertical, 8)
                                            .background(sp.id == store.activeSpace.id ? Color.orange : Color.white.opacity(0.1), in: Capsule())
                                            .foregroundStyle(.white)
                                    }
                                }
                                Button {
                                    showingNewSpaceAlert = true
                                } label: {
                                    Image(systemName: "plus")
                                        .font(.subheadline.weight(.bold))
                                        .padding(8)
                                        .background(Color.white.opacity(0.1), in: Circle())
                                        .foregroundStyle(.orange)
                                }
                            }
                        }

                        if !store.activeFavorites.isEmpty {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("Favorites").font(.caption.weight(.semibold)).foregroundStyle(.white.opacity(0.55))
                                ScrollView(.horizontal, showsIndicators: false) {
                                    HStack(spacing: 10) {
                                        ForEach(store.activeFavorites) { fav in
                                            Button {
                                                store.newTab(url: fav.url, inPrivate: false)
                                                dismiss()
                                            } label: {
                                                Text(fav.title)
                                                    .font(.caption.weight(.medium))
                                                    .padding(.horizontal, 12)
                                                    .padding(.vertical, 7)
                                                    .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
                                                    .foregroundStyle(.white)
                                            }
                                            .contextMenu {
                                                Button(role: .destructive) {
                                                    store.removeFavorite(fav)
                                                } label: {
                                                    Label("Xoá Favorite", systemImage: "trash")
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        if !store.activeSpace.pinned.isEmpty {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("Pinned").font(.caption.weight(.semibold)).foregroundStyle(.white.opacity(0.55))
                                ForEach(store.activeSpace.pinned) { pin in
                                    Button {
                                        if let u = pin.url, !u.isEmpty {
                                            store.newTab(url: u, inPrivate: false)
                                            dismiss()
                                        }
                                    } label: {
                                        HStack {
                                            Image(systemName: "pin.fill").foregroundStyle(.orange).font(.caption)
                                            Text(pin.title).font(.subheadline).foregroundStyle(.white).lineLimit(1)
                                            Spacer()
                                            Button {
                                                store.removePinned(pin)
                                            } label: {
                                                Image(systemName: "xmark").font(.caption2).foregroundStyle(.white.opacity(0.4))
                                            }
                                        }
                                        .padding(10)
                                        .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 12))
                                    }
                                }
                            }
                        }
                    }

                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text(store.isPrivateMode ? "Private Tabs (\(store.privateTabs.count))" : "Today (\(store.activeSpace.today.count))")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.white.opacity(0.55))
                            Spacer()
                            Button {
                                store.newTab(url: "", inPrivate: store.isPrivateMode)
                                dismiss()
                            } label: {
                                Label("Tab mới", systemImage: "plus")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(store.isPrivateMode ? .purple : .orange)
                            }
                        }

                        LazyVGrid(columns: gridCols, spacing: 12) {
                            ForEach(store.activeTabs) { tab in
                                let isActive = tab.id == store.activeTab?.id
                                Button {
                                    store.selectTab(tab)
                                    dismiss()
                                } label: {
                                    VStack(alignment: .leading, spacing: 8) {
                                        HStack {
                                            Text(tab.displayHost)
                                                .font(.caption2.weight(.semibold))
                                                .foregroundStyle(tab.mode == .privateMode ? .purple : .orange)
                                                .lineLimit(1)
                                            Spacer()
                                            Button {
                                                store.closeTab(tab)
                                            } label: {
                                                Image(systemName: "xmark.circle.fill")
                                                    .foregroundStyle(.white.opacity(0.45))
                                            }
                                        }
                                        Text(tab.title.isEmpty ? "Start" : tab.title)
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(.white)
                                            .lineLimit(2)
                                            .frame(maxWidth: .infinity, minHeight: 40, alignment: .topLeading)
                                    }
                                    .padding(12)
                                    .background(Color.white.opacity(isActive ? 0.14 : 0.06), in: RoundedRectangle(cornerRadius: 16))
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 16)
                                            .stroke(isActive ? (tab.mode == .privateMode ? Color.purple : Color.orange) : Color.white.opacity(0.08), lineWidth: 1.5)
                                    )
                                }
                            }
                        }
                    }
                }
                .padding(16)
            }
            .background(Color(red: 0.06, green: 0.06, blue: 0.08).ignoresSafeArea())
            .navigationTitle("Spaces & Tabs")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        dismiss()
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                            store.showSettings = true
                        }
                    } label: {
                        Image(systemName: "gearshape")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Xong") { dismiss() }
                }
            }
            .alert("Tạo Space mới", isPresented: $showingNewSpaceAlert) {
                TextField("Tên Space", text: $newSpaceName)
                Button("Tạo") {
                    store.createSpace(name: newSpaceName)
                    newSpaceName = ""
                }
                Button("Huỷ", role: .cancel) {}
            }
        }
    }
}
