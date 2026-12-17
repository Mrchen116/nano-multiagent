import SwiftUI
import QuickLook
import UIKit
import ImageIO
import UniformTypeIdentifiers
import AVKit
import AVFoundation

/// Off-main-thread image preparation that keeps screenshots/tall images crisp while downsampling oversized photos.
enum MediaImageDownsampler {
    static let maxChatPhotoDimension: CGFloat = 2048
    static let maxDirectBytes = 5 * 1024 * 1024
    static let tallAspectThreshold: CGFloat = 2.2

    struct PreparedPhoto: Sendable {
        let data: Data
        let contentType: String
        let fileExtension: String
    }

    nonisolated static func prepareChatPhoto(from rawData: Data, maxPixelSize: CGFloat = maxChatPhotoDimension, quality: CGFloat = 0.85) -> PreparedPhoto? {
        guard !rawData.isEmpty else { return nil }
        if let source = CGImageSourceCreateWithData(rawData as CFData, nil),
           CGImageSourceGetCount(source) > 0 {
            let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
            let width = (props?[kCGImagePropertyPixelWidth] as? CGFloat) ?? 0
            let height = (props?[kCGImagePropertyPixelHeight] as? CGFloat) ?? 0
            let shortSide = min(width, height)
            let longSide = max(width, height)
            let hasValidDimensions = shortSide > 0 && longSide > 0
            let isTall = hasValidDimensions && (longSide / shortSide) >= tallAspectThreshold
            let utType = (CGImageSourceGetType(source) as String?).flatMap { UTType($0) }
            let webSafeFormat: (mime: String, ext: String)? = {
                guard let utType else { return nil }
                if utType.conforms(to: .png) { return ("image/png", "png") }
                if utType.conforms(to: .jpeg) { return ("image/jpeg", "jpg") }
                if utType.conforms(to: .gif) { return ("image/gif", "gif") }
                if utType.conforms(to: .webP) { return ("image/webp", "webp") }
                return nil
            }()

            // Preserve screenshots, transparent PNGs, GIFs, and tall scrolling images under 5 MB verbatim.
            if let safe = webSafeFormat,
               hasValidDimensions,
               rawData.count <= maxDirectBytes,
               (shortSide <= maxPixelSize || utType?.conforms(to: .gif) == true) {
                return PreparedPhoto(data: rawData, contentType: safe.mime, fileExtension: safe.ext)
            }

            let targetMaxPixel: CGFloat
            if isTall {
                // Keep tall screenshots legible by bounding width instead of crushing width via longest edge.
                let cappedShort = min(shortSide, min(maxPixelSize, 1600))
                targetMaxPixel = max(maxPixelSize, (longSide * (cappedShort / shortSide)).rounded())
            } else {
                targetMaxPixel = maxPixelSize
            }
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceShouldCacheImmediately: true,
                kCGImageSourceThumbnailMaxPixelSize: Int(targetMaxPixel)
            ]
            if let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
               let jpeg = UIImage(cgImage: cgImage).jpegData(compressionQuality: quality) {
                return PreparedPhoto(data: jpeg, contentType: "image/jpeg", fileExtension: "jpg")
            }
        }
        guard let image = UIImage(data: rawData) else { return nil }
        return prepareChatPhoto(from: image, maxPixelSize: maxPixelSize, quality: quality)
    }

    nonisolated static func prepareChatPhoto(from image: UIImage, maxPixelSize: CGFloat = maxChatPhotoDimension, quality: CGFloat = 0.85) -> PreparedPhoto? {
        let size = image.size
        guard size.width > 0, size.height > 0 else {
            return image.jpegData(compressionQuality: quality).map { PreparedPhoto(data: $0, contentType: "image/jpeg", fileExtension: "jpg") }
        }
        let pixelWidth = size.width * image.scale
        let pixelHeight = size.height * image.scale
        let shortSide = min(pixelWidth, pixelHeight)
        let longSide = max(pixelWidth, pixelHeight)
        let isTall = shortSide > 0 && (longSide / shortSide) >= tallAspectThreshold

        if shortSide <= maxPixelSize {
            if let png = image.pngData(), png.count <= maxDirectBytes {
                return PreparedPhoto(data: png, contentType: "image/png", fileExtension: "png")
            }
            if let jpeg = image.jpegData(compressionQuality: quality) {
                return PreparedPhoto(data: jpeg, contentType: "image/jpeg", fileExtension: "jpg")
            }
        }
        let ratio: CGFloat
        if isTall {
            let cappedShort = min(shortSide, min(maxPixelSize, 1600))
            ratio = cappedShort / shortSide
        } else {
            ratio = maxPixelSize / longSide
        }
        let target = CGSize(width: max(1, (pixelWidth * ratio).rounded()), height: max(1, (pixelHeight * ratio).rounded()))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let renderer = UIGraphicsImageRenderer(size: target, format: format)
        let scaled = renderer.image { _ in
            image.draw(in: CGRect(origin: .zero, size: target))
        }
        return scaled.jpegData(compressionQuality: quality).map { PreparedPhoto(data: $0, contentType: "image/jpeg", fileExtension: "jpg") }
    }
}

/// Account-scoped in-memory decoded image cache keyed by attachment source URL,
/// retaining `conversationID` so revoking or clearing a chat evicts its images immediately.
@MainActor
@Observable
final class LocalMediaImageStore {
    private struct Entry {
        let image: UIImage
        let conversationID: String
    }

    private var entries: [String: Entry] = [:]
    private var order: [String] = []
    private let capacity: Int

    init(capacity: Int = 24) {
        self.capacity = max(1, capacity)
    }

    func image(for source: String) -> UIImage? {
        entries[source]?.image
    }

    func store(_ image: UIImage, for source: String, conversationID: String) {
        entries[source] = Entry(image: image, conversationID: conversationID)
        order.removeAll { $0 == source }
        order.append(source)
        while order.count > capacity {
            let oldest = order.removeFirst()
            entries.removeValue(forKey: oldest)
        }
    }

    func remove(conversationID: String) {
        let doomed = Set(entries.compactMap { $0.value.conversationID == conversationID ? $0.key : nil })
        guard !doomed.isEmpty else { return }
        for key in doomed { entries.removeValue(forKey: key) }
        order.removeAll { doomed.contains($0) }
    }

    func clear() {
        entries.removeAll()
        order.removeAll()
    }
}

extension EnvironmentValues {
    @Entry var localMediaImageStore: LocalMediaImageStore? = nil
}

/// Pure zoom and dismissal geometry helpers for full-screen image browsing.
enum ImageZoomGeometry {
    static let baseMaxZoomScale: CGFloat = 6.0

    /// Compute aspect-fit image frame size inside `viewportSize`.
    static func aspectFitSize(imageSize: CGSize, viewportSize: CGSize) -> CGSize {
        guard imageSize.width > 0, imageSize.height > 0,
              viewportSize.width > 0, viewportSize.height > 0 else { return .zero }
        let scale = min(viewportSize.width / imageSize.width, viewportSize.height / imageSize.height)
        return CGSize(width: imageSize.width * scale, height: imageSize.height * scale)
    }

    /// Allow zooming tall or ultra-wide design sheets well past full width so small text stays legible.
    static func maxZoomScale(imageSize: CGSize, viewportSize: CGSize) -> CGFloat {
        let fitted = aspectFitSize(imageSize: imageSize, viewportSize: viewportSize)
        guard fitted.width > 0, fitted.height > 0 else { return baseMaxZoomScale }
        let widthFillScale = viewportSize.width / fitted.width
        let heightFillScale = viewportSize.height / fitted.height
        let fillScale = max(widthFillScale, heightFillScale)
        return max(baseMaxZoomScale, min(16.0, fillScale * 2.5))
    }

    /// Target scale for a double-tap from resting 1.0x zoom; prefers reading width on tall images.
    static func doubleTapZoomScale(imageSize: CGSize, viewportSize: CGSize) -> CGFloat {
        let fitted = aspectFitSize(imageSize: imageSize, viewportSize: viewportSize)
        let maxScale = maxZoomScale(imageSize: imageSize, viewportSize: viewportSize)
        guard fitted.width > 0, fitted.height > 0 else { return min(2.75, maxScale) }
        let widthFillScale = viewportSize.width / fitted.width
        let preferred = max(2.75, widthFillScale * 1.15)
        return min(preferred, maxScale)
    }

    /// Compute the scroll-view zoom rect centered around `tapPoint` in image-view coordinates.
    static func zoomRect(scale: CGFloat, center: CGPoint, viewportSize: CGSize) -> CGRect {
        guard scale > 0, viewportSize.width > 0, viewportSize.height > 0 else { return .zero }
        let width = viewportSize.width / scale
        let height = viewportSize.height / scale
        return CGRect(
            x: center.x - width / 2,
            y: center.y - height / 2,
            width: width,
            height: height
        )
    }

    /// Decide whether a 1x vertical downward swipe should dismiss the full-screen viewer.
    static func shouldDismiss(translationY: CGFloat, velocityY: CGFloat) -> Bool {
        translationY > 110 || (translationY > 40 && velocityY > 750)
    }

    /// True when an upgraded full-resolution image shares the placeholder's aspect ratio.
    static func preservesAspectRatio(_ first: CGSize, _ second: CGSize) -> Bool {
        guard first.width > 0, first.height > 0, second.width > 0, second.height > 0 else { return false }
        let r1 = first.width / first.height
        let r2 = second.width / second.height
        return abs(r1 - r2) / max(r1, r2) < 0.03
    }
}

struct ProtectedImageView: View {
    let client: IMClient
    let source: String
    var label: String = ""
    var contentType: String?
    var fillsCell: Bool = false
    var onTapOverride: ((UIImage?) -> Void)? = nil

    var body: some View {
        ImageRow(client: client, source: source, label: label, contentType: contentType, fillsCell: fillsCell, onTapOverride: onTapOverride)
            .id(source).id(ObjectIdentifier(client))
    }
}

private struct ImageRow: View {
    let client: IMClient
    let source: String
    let label: String
    let contentType: String?
    let fillsCell: Bool
    let onTapOverride: ((UIImage?) -> Void)?
    @Environment(\.localMediaImageStore) private var localMediaStore
    @State private var image: UIImage?
    @State private var error: String?
    @State private var visible = false
    @State private var preview = false

    private var cachedLocalImage: UIImage? { localMediaStore?.image(for: source) }
    private var displayedImage: UIImage? { image ?? cachedLocalImage }

    private var thumbnail: Bool {
        if let contentType, !ChatMediaRoute.isRaster(contentType) { return false }
        guard let url = try? ServerOrigin.resource(source, base: client.baseURL), url.query == nil else { return false }
        return ChatMediaRoute(url) != nil
    }

    var body: some View {
        Group {
            if let displayed = displayedImage {
                Button {
                    if let onTapOverride { onTapOverride(displayed) }
                    else { preview = true }
                } label: {
                    if fillsCell {
                        Color.clear
                            .overlay {
                                Image(uiImage: displayed)
                                    .resizable()
                                    .scaledToFill()
                            }
                            .clipped()
                    } else {
                        Image(uiImage: displayed)
                            .resizable()
                            .scaledToFit()
                            .frame(maxHeight: 280)
                            .clipShape(RoundedRectangle(cornerRadius: 10))
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(label.isEmpty ? L("查看图片", "View image") : label)
                .accessibilityIdentifier("chat-image-preview")
            } else if let error {
                VStack(alignment: .leading, spacing: 6) {
                    ErrorNotice(message: error)
                    if thumbnail { Button(L("查看原图", "View original image")) { preview = true } }
                }
            } else {
                ProgressView()
                    .frame(maxWidth: fillsCell ? .infinity : nil, minHeight: fillsCell ? 120 : 70)
            }
        }
        .onGeometryChange(for: Bool.self) { geometry in
            guard let viewport = geometry.bounds(of: .scrollView) else { return true }
            return viewport.intersects(CGRect(origin: .zero, size: geometry.size))
        } action: { visible = $0 }
        .task(id: visible) {
            guard visible, displayedImage == nil else { return }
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
        .fullScreenCover(isPresented: $preview) {
            if let local = cachedLocalImage {
                ImagePreview(image: local)
            } else if thumbnail {
                ImagePreview(image: image) {
                    let bytes = try await client.protectedResource(source).0
                    guard let original = UIImage(data: bytes) else { throw URLError(.cannotDecodeContentData) }
                    return original
                }
            } else if let image {
                ImagePreview(image: image)
            } else {
                ImagePreview(image: nil) {
                    let bytes = try await client.protectedResource(source).0
                    guard let original = UIImage(data: bytes) else { throw URLError(.cannotDecodeContentData) }
                    return original
                }
            }
        }
    }
}

/// Native dark full-screen image viewer supporting pinch-to-zoom, double-tap zoom/reset,
/// inertial panning when zoomed, 1x downward swipe dismissal, progressive original loading,
/// failure retry, and on-demand sharing without premature disk persistence.
struct ImagePreview: View {
    let image: UIImage?
    var fetchOriginal: (() async throws -> UIImage)? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var original: UIImage?
    @State private var loadingOriginal = false
    @State private var error: String?
    @State private var chromeVisible = true
    @State private var dismissDragY: CGFloat = 0
    @State private var shareImage: UIImage?
    @State private var loadRevision = 0

    private var visibleImage: UIImage? { original ?? image }

    private var backdropOpacity: Double {
        let progress = min(1.0, max(0.0, Double(dismissDragY) / 260.0))
        return max(0.18, 1.0 - progress * 0.72)
    }

    var body: some View {
        ZStack {
            Color.black.opacity(backdropOpacity).ignoresSafeArea()

            if let visibleImage {
                ZoomableImageScrollView(
                    image: visibleImage,
                    onSingleTap: {
                        withAnimation(.easeInOut(duration: 0.18)) { chromeVisible.toggle() }
                    },
                    onDismissDragChanged: { translationY in
                        dismissDragY = max(0, translationY)
                    },
                    onDismissDragEnded: { translationY, velocityY in
                        if ImageZoomGeometry.shouldDismiss(translationY: translationY, velocityY: velocityY) {
                            dismiss()
                        } else {
                            withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                                dismissDragY = 0
                            }
                        }
                    }
                )
                .offset(y: dismissDragY)
                .ignoresSafeArea()
                .accessibilityIdentifier("image-preview.canvas")
            } else if let error {
                VStack(spacing: 14) {
                    Image(systemName: "exclamationmark.triangle")
                        .font(.system(size: 30))
                        .foregroundStyle(.white.opacity(0.85))
                    Text(error)
                        .font(.subheadline)
                        .foregroundStyle(.white.opacity(0.9))
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 28)
                    Button(L("重试", "Retry")) { loadRevision += 1 }
                        .buttonStyle(.borderedProminent)
                        .tint(NanoTheme.accent)
                        .accessibilityIdentifier("image-preview.retry")
                }
                .padding()
            } else {
                ProgressView(L("正在加载原图", "Loading original image"))
                    .tint(.white)
                    .foregroundStyle(.white.opacity(0.9))
            }

            if chromeVisible {
                VStack {
                    HStack {
                        Button { dismiss() } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundStyle(.white)
                                .frame(width: 36, height: 36)
                                .background(.black.opacity(0.55), in: Circle())
                                .frame(width: 44, height: 44)
                        }
                        .accessibilityLabel(L("关闭", "Close"))
                        .accessibilityIdentifier("image-preview.close")
                        Spacer()
                        if let ready = visibleImage {
                            Button { shareImage = ready } label: {
                                Image(systemName: "square.and.arrow.up")
                                    .font(.system(size: 16, weight: .semibold))
                                    .foregroundStyle(.white)
                                    .frame(width: 36, height: 36)
                                    .background(.black.opacity(0.55), in: Circle())
                                    .frame(width: 44, height: 44)
                            }
                            .accessibilityLabel(L("分享或保存", "Share or save"))
                            .accessibilityIdentifier("image-preview.share")
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.top, 8)
                    Spacer()
                    if loadingOriginal && image != nil && original == nil {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small).tint(.white)
                            Text(L("正在加载原图…", "Loading original…"))
                                .font(.caption)
                                .foregroundStyle(.white)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
                        .background(.black.opacity(0.62), in: Capsule())
                        .padding(.bottom, 18)
                    } else if let error, image != nil, original == nil {
                        HStack(spacing: 10) {
                            Text(error)
                                .font(.caption)
                                .foregroundStyle(.white)
                                .lineLimit(2)
                            Button(L("重试", "Retry")) { loadRevision += 1 }
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(NanoTheme.accentForeground)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(NanoTheme.accent, in: Capsule())
                                .accessibilityIdentifier("image-preview.retry")
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 9)
                        .background(.black.opacity(0.72), in: Capsule())
                        .padding(.horizontal, 20)
                        .padding(.bottom, 18)
                    }
                }
                .transition(.opacity)
            }
        }
        .statusBarHidden(!chromeVisible)
        .sheet(isPresented: Binding(get: { shareImage != nil }, set: { if !$0 { shareImage = nil } })) {
            if let shareImage {
                InMemoryImageShareSheet(image: shareImage)
            }
        }
        .task(id: loadRevision) {
            guard let fetchOriginal, original == nil else { return }
            loadingOriginal = true
            error = nil
            defer { loadingOriginal = false }
            do {
                let loaded = try await fetchOriginal()
                try Task.checkCancellation()
                original = loaded
                error = nil
            } catch {
                if !Task.isCancelled { self.error = error.localizedDescription }
            }
        }
    }
}

/// Share an already-decoded `UIImage` directly from memory without pre-writing protected bytes to disk.
private struct InMemoryImageShareSheet: UIViewControllerRepresentable {
    let image: UIImage

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [image], applicationActivities: nil)
    }

    func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}

/// UIKit `UIScrollView`-backed pinch/double-tap zoomable image canvas with gated 1x downward swipe dismissal.
private struct ZoomableImageScrollView: UIViewRepresentable {
    let image: UIImage
    let onSingleTap: () -> Void
    let onDismissDragChanged: (CGFloat) -> Void
    let onDismissDragEnded: (CGFloat, CGFloat) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(
            onSingleTap: onSingleTap,
            onDismissDragChanged: onDismissDragChanged,
            onDismissDragEnded: onDismissDragEnded
        )
    }

    func makeUIView(context: Context) -> ZoomContainerScrollView {
        let scrollView = ZoomContainerScrollView()
        scrollView.delegate = context.coordinator
        scrollView.backgroundColor = .clear
        scrollView.showsVerticalScrollIndicator = false
        scrollView.showsHorizontalScrollIndicator = false
        scrollView.bouncesZoom = true
        scrollView.alwaysBounceVertical = false
        scrollView.alwaysBounceHorizontal = false
        scrollView.contentInsetAdjustmentBehavior = .never
        scrollView.minimumZoomScale = 1.0
        scrollView.maximumZoomScale = ImageZoomGeometry.baseMaxZoomScale
        scrollView.accessibilityIdentifier = "image-preview.scroll"

        let imageView = UIImageView(image: image)
        imageView.contentMode = .scaleAspectFit
        imageView.isUserInteractionEnabled = true
        scrollView.addSubview(imageView)

        context.coordinator.scrollView = scrollView
        context.coordinator.imageView = imageView
        context.coordinator.lastImageSize = image.size

        let doubleTap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handleDoubleTap(_:)))
        doubleTap.numberOfTapsRequired = 2
        scrollView.addGestureRecognizer(doubleTap)

        let singleTap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handleSingleTap(_:)))
        singleTap.numberOfTapsRequired = 1
        singleTap.require(toFail: doubleTap)
        scrollView.addGestureRecognizer(singleTap)

        let dismissPan = UIPanGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handleDismissPan(_:)))
        dismissPan.delegate = context.coordinator
        scrollView.addGestureRecognizer(dismissPan)
        context.coordinator.dismissPan = dismissPan

        scrollView.onLayoutBoundsChanged = { [weak coordinator = context.coordinator] in
            coordinator?.layoutForCurrentBounds(resetZoom: false)
        }
        return scrollView
    }

    func updateUIView(_ scrollView: ZoomContainerScrollView, context: Context) {
        context.coordinator.onSingleTap = onSingleTap
        context.coordinator.onDismissDragChanged = onDismissDragChanged
        context.coordinator.onDismissDragEnded = onDismissDragEnded

        guard let imageView = context.coordinator.imageView else { return }
        if imageView.image !== image {
            let oldSize = context.coordinator.lastImageSize
            let preserveTransform = ImageZoomGeometry.preservesAspectRatio(oldSize, image.size)
            imageView.image = image
            context.coordinator.lastImageSize = image.size
            context.coordinator.layoutForCurrentBounds(resetZoom: !preserveTransform)
        }
    }

    final class ZoomContainerScrollView: UIScrollView {
        var onLayoutBoundsChanged: (() -> Void)?
        private var lastBoundsSize: CGSize = .zero

        override func layoutSubviews() {
            super.layoutSubviews()
            if bounds.size != lastBoundsSize && bounds.width > 0 && bounds.height > 0 {
                lastBoundsSize = bounds.size
                onLayoutBoundsChanged?()
            }
        }
    }

    final class Coordinator: NSObject, UIScrollViewDelegate, UIGestureRecognizerDelegate {
        weak var scrollView: ZoomContainerScrollView?
        weak var imageView: UIImageView?
        weak var dismissPan: UIPanGestureRecognizer?
        var lastImageSize: CGSize = .zero
        var onSingleTap: () -> Void
        var onDismissDragChanged: (CGFloat) -> Void
        var onDismissDragEnded: (CGFloat, CGFloat) -> Void

        init(
            onSingleTap: @escaping () -> Void,
            onDismissDragChanged: @escaping (CGFloat) -> Void,
            onDismissDragEnded: @escaping (CGFloat, CGFloat) -> Void
        ) {
            self.onSingleTap = onSingleTap
            self.onDismissDragChanged = onDismissDragChanged
            self.onDismissDragEnded = onDismissDragEnded
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? {
            imageView
        }

        func scrollViewDidZoom(_ scrollView: UIScrollView) {
            centerImageView()
        }

        func layoutForCurrentBounds(resetZoom: Bool) {
            guard let scrollView, let imageView, let image = imageView.image else { return }
            let viewport = scrollView.bounds.size
            guard viewport.width > 0, viewport.height > 0 else { return }

            let savedScale = resetZoom ? 1.0 : scrollView.zoomScale
            let savedOffset = scrollView.contentOffset
            let fitted = ImageZoomGeometry.aspectFitSize(imageSize: image.size, viewportSize: viewport)
            let maxScale = ImageZoomGeometry.maxZoomScale(imageSize: image.size, viewportSize: viewport)

            scrollView.minimumZoomScale = 1.0
            scrollView.maximumZoomScale = maxScale

            if resetZoom || savedScale <= 1.001 {
                scrollView.zoomScale = 1.0
                imageView.frame = CGRect(origin: .zero, size: fitted)
                scrollView.contentSize = fitted
                centerImageView()
            } else {
                scrollView.zoomScale = 1.0
                imageView.frame = CGRect(origin: .zero, size: fitted)
                scrollView.contentSize = fitted
                let clampedScale = min(savedScale, maxScale)
                scrollView.zoomScale = clampedScale
                centerImageView()
                let maxOffsetX = max(0, scrollView.contentSize.width - viewport.width)
                let maxOffsetY = max(0, scrollView.contentSize.height - viewport.height)
                scrollView.contentOffset = CGPoint(
                    x: min(max(0, savedOffset.x), maxOffsetX),
                    y: min(max(0, savedOffset.y), maxOffsetY)
                )
            }
        }

        private func centerImageView() {
            guard let scrollView, let imageView else { return }
            let boundsSize = scrollView.bounds.size
            var frameToCenter = imageView.frame
            frameToCenter.origin.x = frameToCenter.width < boundsSize.width
                ? (boundsSize.width - frameToCenter.width) / 2
                : 0
            frameToCenter.origin.y = frameToCenter.height < boundsSize.height
                ? (boundsSize.height - frameToCenter.height) / 2
                : 0
            imageView.frame = frameToCenter
        }

        @objc func handleSingleTap(_ recognizer: UITapGestureRecognizer) {
            onSingleTap()
        }

        @objc func handleDoubleTap(_ recognizer: UITapGestureRecognizer) {
            guard let scrollView, let imageView, let image = imageView.image else { return }
            if scrollView.zoomScale > scrollView.minimumZoomScale + 0.05 {
                scrollView.setZoomScale(scrollView.minimumZoomScale, animated: true)
            } else {
                let targetScale = ImageZoomGeometry.doubleTapZoomScale(
                    imageSize: image.size,
                    viewportSize: scrollView.bounds.size
                )
                let tapInImage = recognizer.location(in: imageView)
                let rect = ImageZoomGeometry.zoomRect(
                    scale: targetScale,
                    center: tapInImage,
                    viewportSize: scrollView.bounds.size
                )
                scrollView.zoom(to: rect, animated: true)
            }
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard gestureRecognizer === dismissPan, let scrollView, let pan = dismissPan else { return true }
            guard scrollView.zoomScale <= scrollView.minimumZoomScale + 0.01 else { return false }
            let velocity = pan.velocity(in: scrollView)
            return velocity.y > 0 && abs(velocity.y) > abs(velocity.x)
        }

        @objc func handleDismissPan(_ recognizer: UIPanGestureRecognizer) {
            guard let scrollView else { return }
            let translation = recognizer.translation(in: scrollView)
            let velocity = recognizer.velocity(in: scrollView)
            switch recognizer.state {
            case .began, .changed:
                onDismissDragChanged(max(0, translation.y))
            case .ended, .cancelled, .failed:
                onDismissDragEnded(max(0, translation.y), velocity.y)
            default:
                break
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
            if attachment.isRenderableRasterImage {
                ProtectedImageView(client: client, source: attachment.url, label: attachment.file_name ?? "", contentType: attachment.content_type)
            } else if attachment.isPlayableVideo && IMClient.protectedAttachmentTarget(attachment.url, base: client.baseURL) != nil {
                ProtectedVideoCardView(client: client, attachment: attachment)
            } else {
                HStack {
                    Button { download = Task { await prepare() } } label: { Label(attachment.file_name ?? L("附件", "Attachment"), systemImage: "paperclip").lineLimit(2) }.disabled(loading)
                    if loading { ProgressView() }
                    if let local { ShareLink(item: local) { Image(systemName: "square.and.arrow.up").accessibilityLabel(L("分享或保存", "Share or save")) } }
                }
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

/// Ephemeral in-memory video poster cache (never writes protected media bytes to disk).
@MainActor
final class VideoCoverMemoryCache {
    static let shared = VideoCoverMemoryCache()
    private struct Entry {
        let image: UIImage?
        let duration: Double?
        let conversationID: String
    }
    private var entries: [String: Entry] = [:]
    private var observer: NSObjectProtocol?

    private init() {
        observer = NotificationCenter.default.addObserver(
            forName: ProtectedMediaCleanup.revokedNotification,
            object: nil,
            queue: .main
        ) { [weak self] note in
            let cid = note.userInfo?[ProtectedMediaCleanup.conversationIDKey] as? String
            Task { @MainActor in
                self?.clear(conversationID: cid)
            }
        }
    }

    func lookup(_ key: String) -> (image: UIImage?, duration: Double?)? {
        guard let entry = entries[key] else { return nil }
        return (entry.image, entry.duration)
    }

    func store(_ key: String, image: UIImage?, duration: Double?, conversationID: String) {
        if entries.count > 40 { entries.removeAll() }
        entries[key] = Entry(image: image, duration: duration, conversationID: conversationID)
    }

    func clear(conversationID: String?) {
        guard let conversationID else {
            entries.removeAll()
            return
        }
        entries = entries.filter { $0.value.conversationID != conversationID }
    }
}

private func formatVideoDurationLabel(_ seconds: Double?) -> String? {
    guard let seconds, seconds.isFinite, seconds > 0 else { return nil }
    let total = max(1, Int(seconds.rounded()))
    let hrs = total / 3600
    let mins = (total % 3600) / 60
    let secs = total % 60
    return hrs > 0
        ? String(format: "%d:%02d:%02d", hrs, mins, secs)
        : String(format: "%d:%02d", mins, secs)
}

/// Compact rounded video card rendered inside chat bubbles; taps open full-screen streaming playback.
struct ProtectedVideoCardView: View {
    let client: IMClient
    let attachment: ChatAttachment
    @State private var poster: UIImage?
    @State private var duration: Double?
    @State private var showPlayer = false

    private var displayName: String {
        attachment.file_name ?? L("视频", "Video")
    }

    private var cacheKey: String {
        "\(ObjectIdentifier(client))::\(attachment.url)"
    }

    var body: some View {
        Button { showPlayer = true } label: {
            VStack(alignment: .leading, spacing: 0) {
                ZStack {
                    Color(red: 0.06, green: 0.09, blue: 0.16)
                    if let poster {
                        Image(uiImage: poster)
                            .resizable()
                            .scaledToFill()
                            .frame(maxWidth: 240, maxHeight: 152)
                            .clipped()
                    } else {
                        Image(systemName: "film")
                            .font(.system(size: 28, weight: .light))
                            .foregroundStyle(.white.opacity(0.35))
                    }
                    Circle()
                        .fill(Color.black.opacity(0.62))
                        .frame(width: 48, height: 48)
                        .overlay {
                            Circle().strokeBorder(Color.white.opacity(0.42), lineWidth: 1.5)
                        }
                        .overlay {
                            Image(systemName: "play.fill")
                                .font(.system(size: 18, weight: .semibold))
                                .foregroundStyle(.white)
                                .offset(x: 1.5)
                        }
                    if let durationText = formatVideoDurationLabel(duration) {
                        VStack {
                            Spacer()
                            HStack {
                                Spacer()
                                Text(durationText)
                                    .font(.caption2.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(.white)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 3)
                                    .background(Color.black.opacity(0.72), in: Capsule())
                            }
                        }
                        .padding(8)
                    }
                }
                .frame(width: 240, height: 146)
                .clipped()

                HStack(spacing: 6) {
                    Image(systemName: "video.fill")
                        .font(.caption2)
                        .foregroundStyle(NanoTheme.muted)
                    Text(displayName)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(NanoTheme.ink)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .frame(width: 240, alignment: .leading)
                .background(NanoTheme.surface)
            }
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .overlay {
                RoundedRectangle(cornerRadius: 12)
                    .strokeBorder(NanoTheme.border, lineWidth: 0.75)
            }
        }
        .buttonStyle(.plain)
        .id(attachment.url)
        .id(ObjectIdentifier(client))
        .accessibilityLabel(L("播放视频 \(displayName)", "Play video \(displayName)"))
        .accessibilityIdentifier("chat.videoCard")
        .task(id: cacheKey) {
            await loadPosterIfAvailable()
        }
        .fullScreenCover(isPresented: $showPlayer) {
            ProtectedVideoPlayerSheet(client: client, attachment: attachment)
        }
    }

    private func loadPosterIfAvailable() async {
        if let cached = VideoCoverMemoryCache.shared.lookup(cacheKey) {
            poster = cached.image
            duration = cached.duration
            return
        }
        guard let stream = try? await client.videoStreamURL(attachment.url) else { return }
        guard !Task.isCancelled else { return }
        let asset = AVURLAsset(url: stream.url)
        let loadedDuration = (try? await asset.load(.duration)).map { CMTimeGetSeconds($0) }
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 480, height: 480)
        let cgImage = try? await generator.image(at: .zero).image
        guard !Task.isCancelled else { return }
        let image = cgImage.map { UIImage(cgImage: $0) }
        let validDuration = loadedDuration.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
        VideoCoverMemoryCache.shared.store(
            cacheKey,
            image: image,
            duration: validDuration,
            conversationID: stream.conversationID
        )
        poster = image
        duration = validDuration
    }
}

/// Dark full-screen native AVPlayer sheet with Range streaming, failure recovery, on-demand share, and instant revocation stop.
struct ProtectedVideoPlayerSheet: View {
    let client: IMClient
    let attachment: ChatAttachment
    @Environment(\.dismiss) private var dismiss
    @State private var player: AVPlayer?
    @State private var statusObservation: NSKeyValueObservation?
    @State private var loading = true
    @State private var errorMessage: String?
    @State private var conversationID: String?
    @State private var shareFile: URL?
    @State private var sharing = false
    @State private var attempt = 0
    @State private var revoked = false

    private var targetConversationID: String? {
        conversationID ?? IMClient.protectedAttachmentTarget(attachment.url, base: client.baseURL)?.conversationID
    }

    private var displayName: String {
        attachment.file_name ?? L("视频", "Video")
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if let errorMessage {
                VStack(spacing: 14) {
                    Image(systemName: "film")
                        .font(.system(size: 36))
                        .foregroundStyle(.white.opacity(0.65))
                    Text(errorMessage)
                        .font(.subheadline)
                        .foregroundStyle(.white)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 28)
                    HStack(spacing: 12) {
                        Button(L("重试", "Retry")) {
                            attempt += 1
                        }
                        .buttonStyle(.borderedProminent)
                        if let shareFile {
                            ShareLink(item: shareFile) {
                                Label(L("分享或保存", "Share or save"), systemImage: "square.and.arrow.up")
                            }
                            .buttonStyle(.bordered)
                            .tint(.white)
                        } else {
                            Button {
                                Task { await prepareShare() }
                            } label: {
                                Label(
                                    sharing ? L("准备中…", "Preparing…") : L("下载或分享", "Download / Share"),
                                    systemImage: "square.and.arrow.up"
                                )
                            }
                            .disabled(sharing)
                            .buttonStyle(.bordered)
                            .tint(.white)
                        }
                    }
                }
            } else if let player {
                VideoPlayer(player: player)
                    .ignoresSafeArea()
            } else if loading {
                ProgressView()
                    .tint(.white)
                    .scaleEffect(1.2)
            }
        }
        .overlay(alignment: .top) {
            HStack(spacing: 12) {
                Button {
                    teardownPlayer()
                    dismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 36, height: 36)
                        .background(Color.black.opacity(0.58), in: Circle())
                }
                .accessibilityLabel(L("关闭视频播放", "Close video player"))

                Text(displayName)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.white)
                    .lineLimit(1)

                Spacer(minLength: 0)

                if let shareFile {
                    ShareLink(item: shareFile) {
                        Image(systemName: "square.and.arrow.up")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(.white)
                            .frame(width: 36, height: 36)
                            .background(Color.black.opacity(0.58), in: Circle())
                    }
                    .accessibilityLabel(L("分享或保存", "Share or save"))
                } else {
                    Button {
                        Task { await prepareShare() }
                    } label: {
                        Group {
                            if sharing {
                                ProgressView().tint(.white)
                            } else {
                                Image(systemName: "square.and.arrow.up")
                                    .font(.system(size: 16, weight: .semibold))
                                    .foregroundStyle(.white)
                            }
                        }
                        .frame(width: 36, height: 36)
                        .background(Color.black.opacity(0.58), in: Circle())
                    }
                    .disabled(sharing)
                    .accessibilityLabel(L("准备分享或保存", "Prepare share or save"))
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
        }
        .task(id: attempt) {
            await loadStream()
        }
        .onReceive(NotificationCenter.default.publisher(for: ProtectedMediaCleanup.revokedNotification)) { note in
            let revokedID = note.userInfo?[ProtectedMediaCleanup.conversationIDKey] as? String
            if revokedID == nil || revokedID == targetConversationID {
                revoked = true
                teardownPlayer()
                dismiss()
            }
        }
        .onDisappear {
            teardownPlayer()
        }
    }

    private func loadStream() async {
        guard !revoked else { return }
        teardownPlayer(keepShareFile: true)
        loading = true
        errorMessage = nil
        do {
            let stream = try await client.videoStreamURL(attachment.url)
            try Task.checkCancellation()
            guard !revoked else {
                teardownPlayer()
                return
            }
            conversationID = stream.conversationID
            let asset = AVURLAsset(url: stream.url)
            let item = AVPlayerItem(asset: asset)
            let nextPlayer = AVPlayer(playerItem: item)
            statusObservation = item.observe(\.status, options: [.new]) { observed, _ in
                if observed.status == .failed {
                    Task { @MainActor in
                        teardownPlayer(keepShareFile: true)
                        errorMessage = L(
                            "当前设备无法直接播放此视频，可重试或通过其他应用打开。",
                            "Unable to play this video on this device. Retry or share to open in another app."
                        )
                    }
                }
            }
            player = nextPlayer
            loading = false
            nextPlayer.play()
        } catch is CancellationError {
            return
        } catch {
            loading = false
            errorMessage = L("视频加载失败，请重试或下载后查看。", "Failed to load video. Please retry or download.")
        }
    }

    private func prepareShare() async {
        sharing = true
        defer { sharing = false }
        do {
            let (data, _) = try await client.protectedResource(attachment.url)
            try Task.checkCancellation()
            let folder = FileManager.default.temporaryDirectory
                .appendingPathComponent("nano-media-\(UUID().uuidString)", isDirectory: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let name = (attachment.file_name ?? "video.mp4").split(separator: "/").last.map(String.init) ?? "video.mp4"
            let file = folder.appendingPathComponent(name)
            try data.write(to: file, options: .atomic)
            if let previous = shareFile {
                try? FileManager.default.removeItem(at: previous.deletingLastPathComponent())
            }
            shareFile = file
        } catch is CancellationError {
            return
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func teardownPlayer(keepShareFile: Bool = false) {
        statusObservation?.invalidate()
        statusObservation = nil
        player?.pause()
        player?.replaceCurrentItem(with: nil)
        player = nil
        if !keepShareFile, let shareFile {
            try? FileManager.default.removeItem(at: shareFile.deletingLastPathComponent())
            self.shareFile = nil
        }
    }
}

/// Multi-photo full-screen gallery pager allowing horizontal swipe between photos in one message.
struct ImageGalleryItem: Identifiable {
    let id: String
    let image: UIImage?
    let fetchOriginal: (() async throws -> UIImage)?
}

struct ImageGalleryPreview: View {
    let items: [ImageGalleryItem]
    @State private var selection: Int
    @Environment(\.dismiss) private var dismiss

    init(items: [ImageGalleryItem], initialIndex: Int = 0) {
        self.items = items
        let clamped = items.isEmpty ? 0 : min(max(0, initialIndex), items.count - 1)
        _selection = State(initialValue: clamped)
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if items.count <= 1, let single = items.first {
                ImagePreview(image: single.image, fetchOriginal: single.fetchOriginal)
            } else {
                TabView(selection: $selection) {
                    ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                        ImagePreview(image: item.image, fetchOriginal: item.fetchOriginal)
                            .tag(index)
                    }
                }
                .tabViewStyle(.page(indexDisplayMode: .never))
                .ignoresSafeArea()
                .overlay(alignment: .top) {
                    Text("\(selection + 1) / \(items.count)")
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .foregroundStyle(.white)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(.black.opacity(0.55), in: Capsule())
                        .padding(.top, 14)
                        .allowsHitTesting(false)
                }
            }
        }
    }
}

/// Public card images never receive the authenticated IM transport.
struct InteractiveImage: View {
    let client: IMClient
    let source: String
    let label: String
    @State private var externalPreview = false

    var body: some View {
        if let url = URL(string: source), let external = ExternalImageURL(url, imOrigin: client.baseURL) {
            AsyncImage(url: external.url) { phase in
                switch phase {
                case .success(let image):
                    Button { externalPreview = true } label: {
                        image.resizable().scaledToFit().frame(maxHeight: 260)
                            .clipShape(RoundedRectangle(cornerRadius: 10))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(label.isEmpty ? L("查看图片", "View image") : label)
                case .failure: Label(label.isEmpty ? L("图片暂不可用", "Image unavailable") : label, systemImage: "photo").font(.caption)
                default: ProgressView().frame(minHeight: 44)
                }
            }
            .fullScreenCover(isPresented: $externalPreview) {
                ImagePreview(image: nil) {
                    let bytes = try await external.data()
                    guard let decoded = UIImage(data: bytes) else { throw URLError(.cannotDecodeContentData) }
                    return decoded
                }
            }
        } else { ProtectedImageView(client: client, source: source, label: label) }
    }
}
