import CoreGraphics
import Foundation

/// Tracks message row frames against the ScrollView viewport minus any bottom inset (composer/footer)
/// outside SwiftUI Observation so per-pixel scrolling never invalidates the timeline body.
@MainActor
final class ChatVisibleReceiptTracker {
    private(set) var viewport: CGRect = .zero
    private(set) var bottomInsetFrame: CGRect = .zero
    private var rowFrames: [String: CGRect] = [:]
    private(set) var visibleIDs: Set<String> = []
    private(set) var bottomVisibleIDs: Set<String> = []
    var onVisibleIDsChanged: ((Set<String>) -> Void)?
    var onBottomVisibleIDsChanged: ((Set<String>) -> Void)?

    /// Viewport clipped above the bottom composer/footer inset in global coordinates.
    var effectiveViewport: CGRect {
        Self.effectiveVisibleViewport(viewport: viewport, bottomInsetFrame: bottomInsetFrame)
    }

    /// Clip a global ScrollView viewport above an overlapping bottom inset (composer, footer, or keyboard bar).
    static func effectiveVisibleViewport(viewport: CGRect, bottomInsetFrame: CGRect) -> CGRect {
        guard !viewport.isEmpty else { return .zero }
        guard !bottomInsetFrame.isEmpty else { return viewport }
        let clippedMaxY = min(viewport.maxY, bottomInsetFrame.minY)
        let height = max(0, clippedMaxY - viewport.minY)
        return CGRect(x: viewport.minX, y: viewport.minY, width: viewport.width, height: height)
    }

    /// True when at least `min(44, rowFrame.height)` vertical points of the row are unobstructed in the viewport.
    static func isRowVisible(_ rowFrame: CGRect, in visibleViewport: CGRect) -> Bool {
        guard !visibleViewport.isEmpty, !rowFrame.isEmpty else { return false }
        let intersection = rowFrame.intersection(visibleViewport)
        guard !intersection.isNull, !intersection.isEmpty else { return false }
        return intersection.height >= min(44, rowFrame.height)
    }

    /// True when the row's bottom edge has entered the unobstructed viewport (preventing >1-screen replies from clearing on entry).
    static func isRowBottomVisible(_ rowFrame: CGRect, in visibleViewport: CGRect, tolerance: CGFloat = 8) -> Bool {
        guard !visibleViewport.isEmpty, !rowFrame.isEmpty else { return false }
        return rowFrame.maxY <= visibleViewport.maxY + tolerance && rowFrame.minY < visibleViewport.maxY
    }

    /// Select visible incoming message IDs eligible for per-message read receipts (`status=2`).
    static func receiptMessageIDs(visibleIDs: Set<String>, in messages: [ChatMessage], selfUserID: String) -> [String] {
        guard !visibleIDs.isEmpty else { return [] }
        return messages.compactMap { message in
            guard visibleIDs.contains(message.id), message.requiresRecipientReceipt(for: selfUserID) else {
                return nil
            }
            return message.id
        }
    }

    /// Select the latest message ID in timeline order currently visible above the bottom inset.
    static func latestVisibleMessageID(visibleIDs: Set<String>, in messages: [ChatMessage]) -> String? {
        guard !visibleIDs.isEmpty else { return nil }
        return messages.reversed().first { visibleIDs.contains($0.id) }?.id
    }

    /// Select the latest readable message ID whose bottom edge has entered the unobstructed viewport.
    static func latestBottomVisibleMessageID(bottomVisibleIDs: Set<String>, in messages: [ChatMessage]) -> String? {
        guard !bottomVisibleIDs.isEmpty else { return nil }
        return messages.reversed().first { !$0.id.contains(":relay:") && bottomVisibleIDs.contains($0.id) }?.id
    }

    func updateViewport(_ frame: CGRect) {
        guard viewport != frame else { return }
        viewport = frame
        recomputeAll()
    }

    func updateBottomInset(_ frame: CGRect) {
        guard bottomInsetFrame != frame else { return }
        bottomInsetFrame = frame
        recomputeAll()
    }

    func rowChanged(_ id: String, frame: CGRect) {
        rowFrames[id] = frame
        let rect = effectiveViewport
        let nowVisible = Self.isRowVisible(frame, in: rect)
        if nowVisible != visibleIDs.contains(id) {
            if nowVisible { visibleIDs.insert(id) } else { visibleIDs.remove(id) }
            onVisibleIDsChanged?(visibleIDs)
        }
        let nowBottomVisible = Self.isRowBottomVisible(frame, in: rect)
        if nowBottomVisible != bottomVisibleIDs.contains(id) {
            if nowBottomVisible { bottomVisibleIDs.insert(id) } else { bottomVisibleIDs.remove(id) }
            onBottomVisibleIDsChanged?(bottomVisibleIDs)
        }
    }

    func rowDisappeared(_ id: String) {
        rowFrames[id] = nil
        if visibleIDs.remove(id) != nil {
            onVisibleIDsChanged?(visibleIDs)
        }
        if bottomVisibleIDs.remove(id) != nil {
            onBottomVisibleIDsChanged?(bottomVisibleIDs)
        }
    }

    func prune(validIDs: Set<String>) {
        let removedRows = rowFrames.keys.filter { !validIDs.contains($0) }
        for id in removedRows { rowFrames[id] = nil }
        let nextVisible = visibleIDs.intersection(validIDs)
        if nextVisible != visibleIDs {
            visibleIDs = nextVisible
            onVisibleIDsChanged?(visibleIDs)
        }
        let nextBottomVisible = bottomVisibleIDs.intersection(validIDs)
        if nextBottomVisible != bottomVisibleIDs {
            bottomVisibleIDs = nextBottomVisible
            onBottomVisibleIDsChanged?(bottomVisibleIDs)
        }
    }

    func reset() {
        viewport = .zero
        bottomInsetFrame = .zero
        rowFrames.removeAll()
        if !visibleIDs.isEmpty {
            visibleIDs.removeAll()
            onVisibleIDsChanged?(visibleIDs)
        }
        if !bottomVisibleIDs.isEmpty {
            bottomVisibleIDs.removeAll()
            onBottomVisibleIDsChanged?(bottomVisibleIDs)
        }
    }

    private func recomputeAll() {
        let rect = effectiveViewport
        var next = Set<String>()
        var nextBottom = Set<String>()
        if !rect.isEmpty {
            for (id, frame) in rowFrames {
                if Self.isRowVisible(frame, in: rect) { next.insert(id) }
                if Self.isRowBottomVisible(frame, in: rect) { nextBottom.insert(id) }
            }
        }
        if next != visibleIDs {
            visibleIDs = next
            onVisibleIDsChanged?(visibleIDs)
        }
        if nextBottom != bottomVisibleIDs {
            bottomVisibleIDs = nextBottom
            onBottomVisibleIDsChanged?(bottomVisibleIDs)
        }
    }
}
