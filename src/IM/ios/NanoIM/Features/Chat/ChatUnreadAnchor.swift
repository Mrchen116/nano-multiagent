import CoreGraphics
import SwiftUI

/// Irreversible lifecycle phase for entry-once unread top anchoring.
enum ChatUnreadAnchorPhase: Equatable, Sendable {
    case idle
    case paging
    case anchored
    case skipped
}

/// Entry-once irreversible unread anchor state machine shared by `ConversationView` and `ThreadView`.
///
/// Guarantees that a visit anchors to `first_unread_message_id` at most once, latches the quiet
/// divider for the entire visit, protects initial paint from premature read clearing, and
/// immediately yields to manual user scroll or explicit message location.
struct ChatUnreadAnchorState: Equatable, Sendable {
    enum Action: Equatable, Sendable {
        case none
        case anchor(targetID: String)
        case fetchOlder(oldestID: String)
    }

    private(set) var scopeKey: String = ""
    private(set) var phase: ChatUnreadAnchorPhase = .idle
    private(set) var entryFirstUnreadID: String?
    private(set) var entryUnreadConsumed: Bool = false
    private(set) var awaitingServerMetadata: Bool = false
    private(set) var settling: Bool = false
    private(set) var pagesRequested: Int = 0
    private(set) var lastRequestedOldestID: String?

    /// True while initial automatic personal read watermark updates must be held back.
    var shouldSuppressInitialRead: Bool {
        if settling { return true }
        guard phase == .idle || phase == .paging else { return false }
        return awaitingServerMetadata || entryFirstUnreadID != nil
    }

    /// True when initial ScrollView offset should NOT default to `.bottom`.
    var shouldDeferBottomAnchor: Bool {
        guard phase == .idle || phase == .paging else { return false }
        return awaitingServerMetadata || entryFirstUnreadID != nil
    }

    /// Reset for a new conversation or side-thread visit.
    mutating func reset(scopeKey: String, expectingUnread: Bool, hasExplicitTarget: Bool) {
        self.scopeKey = scopeKey
        self.entryFirstUnreadID = nil
        self.entryUnreadConsumed = false
        self.pagesRequested = 0
        self.lastRequestedOldestID = nil
        self.settling = false
        if hasExplicitTarget {
            self.phase = .skipped
            self.awaitingServerMetadata = false
        } else {
            self.phase = .idle
            self.awaitingServerMetadata = expectingUnread
        }
    }

    /// Immediately cancel pending unread anchoring when the user scrolls, jumps, or sends a message.
    @discardableResult
    mutating func tripUserScroll() -> Bool {
        guard phase == .idle || phase == .paging else { return false }
        phase = .skipped
        awaitingServerMetadata = false
        settling = false
        return true
    }

    /// Immediately yield to an explicit message locator (deep link, search, or quote jump).
    mutating func applyExplicitTarget() {
        phase = .skipped
        awaitingServerMetadata = false
        settling = false
        if entryFirstUnreadID == nil {
            entryFirstUnreadID = nil
        }
    }

    /// Release the initial-read suppression shield after the anchor scroll settles.
    mutating func finishSettling() {
        settling = false
    }

    /// Place a single reading-bookmark divider above the first newly arrived peer message
    /// when the user is browsing history or the app is inactive. Never hijacks scroll.
    mutating func recordLiveUnreadBookmark(_ messageID: String) {
        guard !messageID.isEmpty, entryFirstUnreadID == nil else { return }
        entryUnreadConsumed = true
        entryFirstUnreadID = messageID
    }

    /// Clear the active reading-bookmark divider (e.g. after the user sends a new message)
    /// without allowing the initial entry unread ID to resurrect on future evaluations.
    mutating func clearBookmark() {
        entryUnreadConsumed = true
        entryFirstUnreadID = nil
    }

    /// Evaluate the next one-shot action given server unread metadata and currently loaded message IDs.
    mutating func evaluate(
        firstUnreadMessageID: String?,
        serverHydrated: Bool,
        loadedMessageIDs: [String],
        hasMoreOlder: Bool,
        isLoadingOlder: Bool,
        maxAutoPages: Int
    ) -> Action {
        if serverHydrated {
            awaitingServerMetadata = false
        }
        // Passively latch entry divider at most once per visit even if user scrolled early during cached first paint.
        if !entryUnreadConsumed, let firstUnreadMessageID, entryFirstUnreadID == nil {
            entryUnreadConsumed = true
            entryFirstUnreadID = firstUnreadMessageID
        }
        // Terminal states are strictly irreversible for the remainder of this visit.
        if phase == .anchored || phase == .skipped {
            return .none
        }
        if serverHydrated && firstUnreadMessageID == nil {
            entryUnreadConsumed = true
            phase = .skipped
            settling = false
            return .none
        }
        guard let targetID = firstUnreadMessageID else {
            return .none
        }
        guard !loadedMessageIDs.isEmpty else {
            return .none
        }
        if loadedMessageIDs.contains(targetID) {
            phase = .anchored
            settling = true
            return .anchor(targetID: targetID)
        }
        if hasMoreOlder && pagesRequested < maxAutoPages {
            phase = .paging
            if !isLoadingOlder, let oldest = loadedMessageIDs.first, lastRequestedOldestID != oldest {
                pagesRequested += 1
                lastRequestedOldestID = oldest
                return .fetchOlder(oldestID: oldest)
            }
            return .none
        }
        if !isLoadingOlder, let fallbackID = loadedMessageIDs.first {
            // Bounded paging exhausted: anchor honestly to earliest loaded message.
            entryUnreadConsumed = true
            entryFirstUnreadID = fallbackID
            phase = .anchored
            settling = true
            return .anchor(targetID: fallbackID)
        }
        return .none
    }
}

/// Pure metrics for monotonic personal read watermarks and remaining unread counts below viewport.
enum ChatUnreadAnchorMetrics {
    /// Returns true if `candidateID` strictly advances past `previousID` in chronological `messages`.
    static func isMonotonicAdvance(candidateID: String, after previousID: String?, in messages: [ChatMessage]) -> Bool {
        guard let previousID else { return true }
        guard candidateID != previousID else { return false }
        guard let prevIdx = messages.firstIndex(where: { $0.id == previousID }),
              let nextIdx = messages.firstIndex(where: { $0.id == candidateID }) else {
            return true
        }
        return nextIdx > prevIdx
    }

    /// Count unread peer messages starting from `entryFirstUnreadID` (after `lastWatermarkID`) whose
    /// bottom edge has not yet entered the viewport.
    static func countUnreadBelowViewport(
        messages: [ChatMessage],
        entryFirstUnreadID: String?,
        lastWatermarkID: String?,
        bottomVisibleIDs: Set<String>,
        selfUserID: String
    ) -> Int {
        guard let entryFirstUnreadID,
              let firstIdx = messages.firstIndex(where: { $0.id == entryFirstUnreadID }) else {
            return 0
        }
        let lastReadIdx = lastWatermarkID.flatMap { id in messages.firstIndex(where: { $0.id == id }) } ?? -1
        let startIdx = max(firstIdx, lastReadIdx + 1)
        guard startIdx < messages.count else { return 0 }
        var count = 0
        for idx in startIdx..<messages.count {
            let msg = messages[idx]
            if msg.id.contains(":relay:") || msg.isSystemMessage { continue }
            if msg.sender_user_id == selfUserID || (msg.sender.type == "user" && msg.sender.id == selfUserID) {
                continue
            }
            if !bottomVisibleIDs.contains(msg.id) {
                count += 1
            }
        }
        return count
    }
}

/// Quiet visit-latched reading separator placed directly above the first unread message.
///
/// Uses muted small gray copy with subtle side hairlines (no purple pill fill, no unread count).
struct ChatUnreadDividerView: View {
    let accessibilityID: String

    var body: some View {
        HStack(spacing: 10) {
            Rectangle()
                .fill(NanoTheme.border)
                .frame(height: 1)
            Text(L("以下为新消息", "New messages"))
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(NanoTheme.muted)
                .fixedSize()
            Rectangle()
                .fill(NanoTheme.border)
                .frame(height: 1)
        }
        .padding(.vertical, 3)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(accessibilityID)
    }
}

/// Lightweight bottom-right back-to-bottom / new-messages capsule for side threads.
struct ChatScrollToBottomPill: View {
    let unreadCount: Int
    let accessibilityID: String
    let action: () -> Void

    private var labelText: String {
        if unreadCount > 0 {
            return L("\(unreadCount) 条新消息", unreadCount == 1 ? "1 new" : "\(unreadCount) new")
        }
        return L("回到底部", "Back to bottom")
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: "arrow.down")
                    .font(.caption.bold())
                Text(labelText)
                    .font(.caption.weight(.semibold))
            }
            .foregroundStyle(NanoTheme.accent)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(.regularMaterial, in: Capsule())
            .overlay {
                Capsule().strokeBorder(NanoTheme.accent.opacity(0.35), lineWidth: 0.8)
            }
            .shadow(color: .black.opacity(0.12), radius: 6, y: 2)
        }
        .buttonStyle(.plain)
        .padding(.trailing, 14)
        .padding(.bottom, 12)
        .accessibilityLabel(labelText)
        .accessibilityIdentifier(accessibilityID)
    }
}
