import SwiftUI
import UIKit

/// Renders human plain text with built-in Crewden inline emoji PNGs inline (or enlarged for 1–3 standalone emojis).
struct HumanInlineEmojiTextView: View, Equatable {
    let text: String
    let enlarged: Bool

    private static let imageCache = NSCache<NSString, UIImage>()

    private static func sizedEmojiImage(named assetName: String, side: CGFloat) -> UIImage? {
        let key = "\(assetName)@\(Int(side))" as NSString
        if let cached = imageCache.object(forKey: key) {
            return cached
        }
        guard let source = UIImage(named: assetName) else { return nil }
        let targetSize = CGSize(width: side, height: side)
        let renderer = UIGraphicsImageRenderer(size: targetSize)
        let scaled = renderer.image { _ in
            source.draw(in: CGRect(origin: .zero, size: targetSize))
        }
        imageCache.setObject(scaled, forKey: key)
        return scaled
    }

    var body: some View {
        let segments = DefaultEmojiCatalog.shared.parseInlineEmojiSegments(text)
        let iconSide: CGFloat = enlarged ? 36 : 21
        let baseline: CGFloat = enlarged ? -4 : -4

        if enlarged {
            HStack(spacing: 4) {
                ForEach(Array(segments.enumerated()), id: \.offset) { _, segment in
                    if case .emoji(_, let emoji) = segment {
                        Image(emoji.asset_name)
                            .resizable()
                            .interpolation(.high)
                            .scaledToFit()
                            .frame(width: iconSide, height: iconSide)
                            .accessibilityLabel(DefaultEmojiCatalog.shared.label(for: emoji))
                    }
                }
            }
        } else {
            segments.reduce(Text("")) { partial, segment in
                switch segment {
                case .text(let chunk):
                    return partial + Text(chunk)
                case .emoji(let raw, let emoji):
                    if let uiImage = Self.sizedEmojiImage(named: emoji.asset_name, side: iconSide) {
                        return partial + Text(Image(uiImage: uiImage)).baselineOffset(baseline)
                    }
                    return partial + Text(raw)
                }
            }
            .font(.body)
            .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// Frameless Crewden Buddies sticker rendered in the conversation timeline and thread view.
struct StickerMessageView: View, Equatable {
    let sticker: MessageSticker

    var body: some View {
        let catalog = DefaultEmojiCatalog.shared
        let label = catalog.formatStickerPreview(sticker)
        if let spec = catalog.lookupSticker(sticker) {
            Image(spec.asset_name)
                .resizable()
                .interpolation(.high)
                .scaledToFit()
                .frame(width: 128, height: 128)
                .accessibilityLabel(label)
        } else {
            Text(label)
                .font(.footnote)
                .foregroundStyle(NanoTheme.muted)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
                .accessibilityLabel(label)
        }
    }
}

/// Mini 22pt sticker thumbnail used inside quoted reply previews.
struct StickerMiniThumbView: View, Equatable {
    let sticker: MessageSticker

    var body: some View {
        if let spec = DefaultEmojiCatalog.shared.lookupSticker(sticker) {
            Image(spec.asset_name)
                .resizable()
                .interpolation(.high)
                .scaledToFit()
                .frame(width: 22, height: 22)
                .accessibilityHidden(true)
        }
    }
}
