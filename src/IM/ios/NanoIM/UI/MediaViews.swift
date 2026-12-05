import SwiftUI
import QuickLook

struct ProtectedImageView: View {
    let client: IMClient
    let source: String
    var label: String = ""
    var contentType: String?

    var body: some View {
        ImageRow(client: client, source: source, label: label, contentType: contentType)
            .id(source).id(ObjectIdentifier(client))
    }
}

private struct ImageRow: View {
    let client: IMClient
    let source: String
    let label: String
    let contentType: String?
    @State private var image: UIImage?
    @State private var error: String?
    @State private var visible = false
    @State private var preview = false

    private var thumbnail: Bool {
        if let contentType, !ChatMediaRoute.isRaster(contentType) { return false }
        guard let url = try? ServerOrigin.resource(source, base: client.baseURL), url.query == nil else { return false }
        return ChatMediaRoute(url) != nil
    }

    var body: some View {
        Group {
            if let image {
                Button { preview = true } label: {
                    Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: 320)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                }.accessibilityLabel(label.isEmpty ? L("查看图片", "View image") : label)
                    .accessibilityIdentifier("chat-image-preview")
            } else if let error {
                VStack(alignment: .leading) {
                    ErrorNotice(message: error)
                    if thumbnail { Button(L("查看原图", "View original image")) { preview = true } }
                }
            } else { ProgressView().frame(minHeight: 70) }
        }
        .onGeometryChange(for: Bool.self) { geometry in
            guard let viewport = geometry.bounds(of: .scrollView) else { return true }
            return viewport.intersects(CGRect(origin: .zero, size: geometry.size))
        } action: { visible = $0 }
        .task(id: visible) {
            guard visible, image == nil else { return }
            do {
                let data: Data
                if thumbnail { data = try await client.chatImageThumbnail(source).0 }
                else if let url = URL(string: source, relativeTo: client.baseURL)?.absoluteURL,
                        let external = ExternalImageURL(url, imOrigin: client.baseURL) { data = try await external.data() }
                else { data = try await client.protectedResource(source).0 }
                try Task.checkCancellation()
                guard let decoded = UIImage(data: data) else { throw URLError(.cannotDecodeContentData) }
                image = decoded; error = nil
            } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
        }
        .sheet(isPresented: $preview) {
            if thumbnail {
                ImagePreview(image: nil) {
                    let bytes = try await client.protectedResource(source).0
                    guard let original = UIImage(data: bytes) else { throw URLError(.cannotDecodeContentData) }
                    return original
                }
            } else if let image { ImagePreview(image: image) }
        }
    }
}

struct ImagePreview: View {
    let image: UIImage?
    var fetchOriginal: (() async throws -> UIImage)? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var original: UIImage?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                if let visible = original ?? image { Image(uiImage: visible).resizable().scaledToFit().padding() }
                else if let error { ErrorNotice(message: error) }
                else { ProgressView(L("正在加载原图", "Loading original image")) }
            }
            .navigationTitle(L("图片", "Image"))
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button(L("完成", "Done")) { dismiss() } }
            }
            .task {
                guard let fetchOriginal else { return }
                do {
                    let loaded = try await fetchOriginal()
                    try Task.checkCancellation()
                    original = loaded
                } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
            }
        }
    }
}

struct AttachmentView: View {
    let client: IMClient
    let attachment: ChatAttachment
    @State private var local: URL?
    @State private var preview: URL?
    @State private var error: String?
    @State private var loading = false
    @State private var download: Task<Void, Never>?
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if attachment.content_type?.hasPrefix("image/") == true { ProtectedImageView(client: client, source: attachment.url, label: attachment.file_name ?? "", contentType: attachment.content_type) }
            HStack {
                Button { download = Task { await prepare() } } label: { Label(attachment.file_name ?? L("附件", "Attachment"), systemImage: "paperclip").lineLimit(2) }.disabled(loading)
                if loading { ProgressView() }
                if let local { ShareLink(item: local) { Image(systemName: "square.and.arrow.up").accessibilityLabel(L("分享或保存", "Share or save")) } }
            }
            if let error { ErrorNotice(message: error) }
        }.quickLookPreview($preview)
            .onDisappear { download?.cancel(); download = nil; if let local { try? FileManager.default.removeItem(at: local.deletingLastPathComponent()) }; local = nil; preview = nil }
    }
    private func prepare() async {
        loading = true; error = nil; defer { loading = false }
        do {
            let (data, _) = try await client.protectedResource(attachment.url)
            try Task.checkCancellation()
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent("nano-media-\(UUID().uuidString)", isDirectory: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let name = (attachment.file_name ?? "attachment").split(separator: "/").last.map(String.init) ?? "attachment"
            let file = folder.appendingPathComponent(name)
            try data.write(to: file, options: .atomic)
            if let local { try? FileManager.default.removeItem(at: local.deletingLastPathComponent()) }
            local = file; preview = file
        } catch is CancellationError {} catch { self.error = error.localizedDescription }
    }
}

/// Public card images never receive the authenticated IM transport.
struct InteractiveImage: View {
    let client: IMClient
    let source: String
    let label: String
    var body: some View {
        if let url = URL(string: source), let external = ExternalImageURL(url, imOrigin: client.baseURL) {
            AsyncImage(url: external.url) { phase in
                switch phase {
                case .success(let image): image.resizable().scaledToFit().frame(maxHeight: 260)
                case .failure: Label(label.isEmpty ? L("图片暂不可用", "Image unavailable") : label, systemImage: "photo").font(.caption)
                default: ProgressView().frame(minHeight: 44)
                }
            }.accessibilityLabel(label)
        } else { ProtectedImageView(client: client, source: source, label: label) }
    }
}
