import AVFoundation
import SwiftUI
import UIKit

struct LanQrPairingView: View {
    @EnvironmentObject private var store: BrowserStore
    @Environment(\.dismiss) private var dismiss

    @State private var qrInput = ""
    @State private var pinnedIpInput = ""
    @State private var pairError: String?
    @State private var showScanner = false

    var body: some View {
        NavigationStack {
            List {
                Section("Danh tính thiết bị (GAP v2.2.0)") {
                    if let ident = store.gapIdentity, ident.ok {
                        LabeledContent("Phiên bản", value: "GAP v\(ident.gapVersion ?? "2.2.0")")
                        LabeledContent("Thuật toán", value: ident.keyAlgorithm ?? "ML-DSA-65+Ed25519")
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Fingerprint").font(.caption).foregroundStyle(.secondary)
                            Text(ident.fingerprint ?? "")
                                .font(.caption2.monospaced())
                                .textSelection(.enabled)
                        }
                    } else {
                        Text(store.gapIdentity?.error ?? "Đang khởi tạo khoá hybrid PQC...")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                Section("Ghép nối Desktop (lan+pqc://)") {
                    Button {
                        showScanner = true
                    } label: {
                        Label("Quét mã QR trên Mac / NixOS", systemImage: "qrcode.viewfinder")
                            .font(.subheadline.weight(.semibold))
                    }

                    TextField("Hoặc dán URI gap-pair://...", text: $qrInput)
                        .font(.caption.monospaced())
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()

                    TextField("IP cố định tuỳ chọn (vd 192.168.1.20)", text: $pinnedIpInput)
                        .font(.caption.monospaced())
                        .keyboardType(.numbersAndPunctuation)

                    Button("Xác nhận ghép nối") {
                        pairError = store.acceptGapQr(qrUri: qrInput, pinnedIp: pinnedIpInput)
                        if pairError == nil {
                            qrInput = ""
                            pinnedIpInput = ""
                        }
                    }
                    .disabled(qrInput.trimmingCharacters(in: .whitespaces).isEmpty)

                    if let pairError {
                        Text(pairError)
                            .font(.caption)
                            .foregroundStyle(.red)
                    }
                }

                Section("Thiết bị đã ghép nối (\(store.gapPeers.count))") {
                    if store.gapPeers.isEmpty {
                        Text("Chưa có Desktop nào được tin cậy.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    ForEach(store.gapPeers) { peer in
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(peer.peerId).font(.subheadline.weight(.semibold))
                                    Text(peer.endpoint).font(.caption2.monospaced()).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Text(peer.trustTier)
                                    .font(.caption2.bold())
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 3)
                                    .background(Color.green.opacity(0.2), in: Capsule())
                            }
                            HStack(spacing: 10) {
                                Button("Gửi tab hiện tại") {
                                    Task { await store.sendCurrentTabToDesktop(peerId: peer.peerId) }
                                }
                                .buttonStyle(.bordered)
                                .font(.caption)

                                Button("Kéo tab Desktop") {
                                    Task { await store.pullDesktopTabs(peerId: peer.peerId) }
                                }
                                .buttonStyle(.bordered)
                                .font(.caption)

                                Spacer()

                                Button(role: .destructive) {
                                    store.revokeGapPeer(peer.peerId)
                                } label: {
                                    Image(systemName: "trash")
                                }
                            }
                        }
                        .padding(.vertical, 4)
                    }
                }
            }
            .navigationTitle("LAN PQC Pairing")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Xong") { dismiss() }
                }
            }
            .onAppear { store.refreshGapState() }
            .sheet(isPresented: $showScanner) {
                QRCodeScannerSheet { code in
                    qrInput = code
                    showScanner = false
                    pairError = store.acceptGapQr(qrUri: code, pinnedIp: pinnedIpInput)
                }
            }
        }
    }
}

private struct QRCodeScannerSheet: UIViewControllerRepresentable {
    let onScanned: (String) -> Void

    func makeUIViewController(context: Context) -> ScannerVC {
        let vc = ScannerVC()
        vc.onScanned = onScanned
        return vc
    }

    func updateUIViewController(_ uiViewController: ScannerVC, context: Context) {}

    final class ScannerVC: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
        var onScanned: ((String) -> Void)?
        private let session = AVCaptureSession()
        private var didEmit = false

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .black
            guard let device = AVCaptureDevice.default(for: .video),
                  let input = try? AVCaptureDeviceInput(device: device),
                  session.canAddInput(input) else {
                let lbl = UILabel()
                lbl.text = "Camera không khả dụng (hãy dán mã gap-pair:// trên Simulator)."
                lbl.textColor = .white
                lbl.numberOfLines = 0
                lbl.textAlignment = .center
                lbl.frame = view.bounds.insetBy(dx: 24, dy: 24)
                view.addSubview(lbl)
                return
            }
            session.addInput(input)
            let output = AVCaptureMetadataOutput()
            if session.canAddOutput(output) {
                session.addOutput(output)
                output.setMetadataObjectsDelegate(self, queue: .main)
                output.metadataObjectTypes = [.qr]
            }
            let preview = AVCaptureVideoPreviewLayer(session: session)
            preview.frame = view.layer.bounds
            preview.videoGravity = .resizeAspectFill
            view.layer.addSublayer(preview)
            DispatchQueue.global(qos: .userInitiated).async {
                self.session.startRunning()
            }
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            if session.isRunning { session.stopRunning() }
        }

        func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
            guard !didEmit,
                  let obj = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
                  let value = obj.stringValue else { return }
            didEmit = true
            session.stopRunning()
            onScanned?(value)
        }
    }
}
