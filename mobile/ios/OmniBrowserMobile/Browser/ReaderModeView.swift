import SwiftUI

struct ReaderModeView: View {
    let title: String
    let url: String
    let content: String
    let onClose: () -> Void
    let onSummarize: () -> Void

    @State private var fontSize: CGFloat = 17
    @State private var isDarkPaper: Bool = true

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    Text(title.isEmpty ? "Chế độ đọc" : title)
                        .font(.system(size: fontSize + 9, weight: .bold, design: .serif))
                        .foregroundStyle(textColor)

                    if !url.isEmpty {
                        Text(url)
                            .font(.caption)
                            .foregroundStyle(secondaryColor)
                            .lineLimit(1)
                    }

                    Divider().opacity(0.35)

                    Text(content.isEmpty ? "Không trích xuất được văn bản chính của trang này." : content)
                        .font(.system(size: fontSize, weight: .regular, design: .serif))
                        .lineSpacing(8)
                        .foregroundStyle(textColor)
                        .textSelection(.enabled)
                }
                .padding(.horizontal, 22)
                .padding(.vertical, 24)
            }
            .background(bgColor.ignoresSafeArea())
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Đóng", action: onClose)
                        .foregroundStyle(textColor)
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button {
                        fontSize = max(13, fontSize - 2)
                    } label: {
                        Text("A-").font(.subheadline.weight(.semibold))
                    }
                    Button {
                        fontSize = min(28, fontSize + 2)
                    } label: {
                        Text("A+").font(.subheadline.weight(.semibold))
                    }
                    Button {
                        isDarkPaper.toggle()
                    } label: {
                        Image(systemName: isDarkPaper ? "sun.max.fill" : "moon.fill")
                    }
                    Button(action: onSummarize) {
                        Image(systemName: "sparkles")
                    }
                }
            }
            .toolbarBackground(bgColor, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
        }
    }

    private var bgColor: Color {
        isDarkPaper ? Color(red: 0.08, green: 0.08, blue: 0.10) : Color(red: 0.97, green: 0.95, blue: 0.90)
    }

    private var textColor: Color {
        isDarkPaper ? Color(red: 0.92, green: 0.91, blue: 0.89) : Color(red: 0.14, green: 0.13, blue: 0.11)
    }

    private var secondaryColor: Color {
        isDarkPaper ? Color.white.opacity(0.55) : Color.black.opacity(0.55)
    }
}
