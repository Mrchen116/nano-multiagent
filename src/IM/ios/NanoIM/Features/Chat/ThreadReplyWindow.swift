import Foundation

/// The live segment starts at an inclusive server cursor. Older reads end strictly before it.
struct ThreadReplyWindow {
    enum LiveRange: Equatable {
        case latest
        case retained(from: String?)

        var lower: String? {
            if case let .retained(from) = self { return from }
            return nil
        }
    }

    private(set) var root: ChatMessage?
    var following: Bool?
    var title: String?
    var titleSource: String?
    private(set) var nextBefore: String?
    private(set) var initialFirstUnreadMessageID: String?
    private(set) var initialUnreadCount: Int = 0
    private(set) var latestUnreadCount: Int = 0
    private(set) var unreadRefreshEpoch: Int = 0
    private(set) var hasCapturedInitialUnread = false
    private(set) var range = LiveRange.latest
    private var earlier: [ChatMessage] = []
    private var live: [ChatMessage] = []
    var items: [ChatMessage] { earlier + live }
    var tailID: String? { live.last?.id ?? earlier.last?.id }

    mutating func retainReadingPosition() {
        if range == .latest, root != nil { range = .retained(from: nextBefore) }
    }

    /// Bridge any burst beyond one page before publishing, so an incomplete read cannot create a gap.
    static func readLive(_ range: LiveRange, read: (_ before: String?, _ lower: String?, _ limit: Int) async throws -> ThreadPage) async throws -> (ThreadPage, [ChatMessage]) {
        let limit = range == .latest ? 15 : 50
        let head = try await read(nil, range.lower, limit)
        var bridge: [[ChatMessage]] = []
        if case .retained = range {
            var cursor = head.next_before
            while let before = cursor {
                try Task.checkCancellation()
                let page = try await read(before, range.lower, limit)
                bridge.append(page.replies)
                cursor = page.next_before
            }
        }
        return (head, bridge.reversed().flatMap { $0 })
    }

    @discardableResult mutating func applyLive(_ head: ThreadPage, bridge: [ChatMessage], for requested: LiveRange) -> Bool {
        guard requested == range else { return false }
        root = head.root
        following = head.following
        if let pageTitle = head.title, !pageTitle.isEmpty {
            title = pageTitle
            titleSource = head.title_source
        } else if let rootTitle = head.root.thread?.title, !rootTitle.isEmpty {
            title = rootTitle
            titleSource = head.root.thread?.title_source
        }
        let freshUnreadCount = max(0, head.unread_count ?? 0)
        latestUnreadCount = freshUnreadCount
        if freshUnreadCount > 0 {
            unreadRefreshEpoch += 1
        }
        if range == .latest {
            nextBefore = head.next_before
            if !hasCapturedInitialUnread {
                hasCapturedInitialUnread = true
                initialFirstUnreadMessageID = head.first_unread_message_id
                initialUnreadCount = freshUnreadCount
            }
        } else if let lower = head.next_before {
            earlier += bridge
            // Older live pages are now fixed history; later refreshes stay bounded by the new edge.
            range = .retained(from: lower)
        }
        live = head.replies
        return true
    }

    @discardableResult mutating func prepend(_ page: ThreadPage, before cursor: String) -> Bool {
        guard nextBefore == cursor else { return false }
        earlier.insert(contentsOf: page.replies, at: 0)
        nextBefore = page.next_before
        return true
    }

    mutating func updateTitle(_ newTitle: String, source: String) {
        title = newTitle
        titleSource = source
        if var summary = root?.thread {
            summary.title = newTitle
            summary.title_source = source
            root?.thread = summary
        }
    }

    /// Merge a confirmed live thread reply in place without triggering a full page reload.
    mutating func upsertLiveReply(_ message: ChatMessage) {
        if let idx = live.firstIndex(where: { $0.id == message.id }) {
            live[idx] = message
            return
        }
        if let idx = earlier.firstIndex(where: { $0.id == message.id }) {
            earlier[idx] = message
            return
        }
        live.append(message)
        if message.system_notice == nil, var summary = root?.thread {
            summary.reply_count += 1
            root?.thread = summary
        }
    }
}

/// Tracks strictly tail-appended peer replies in a side thread so prepending older pages
/// or hydrating cached history before initial unread capture never fabricates live bookmarks.
struct ThreadIncomingReplyTracker {
    private(set) var seenReplyIDs: Set<String> = []
    private(set) var lastKnownTailReplyID: String?
    private(set) var initialized = false

    mutating func observe(
        replies: [ChatMessage],
        serverHydrated: Bool,
        selfUserID: String
    ) -> [ChatMessage] {
        guard serverHydrated, !replies.isEmpty else { return [] }
        if !initialized {
            seenReplyIDs = Set(replies.map(\.id))
            lastKnownTailReplyID = replies.last?.id
            initialized = true
            return []
        }
        var incoming: [ChatMessage] = []
        if let prevTail = lastKnownTailReplyID,
           let prevIdx = replies.lastIndex(where: { $0.id == prevTail }),
           prevIdx + 1 < replies.count {
            incoming = replies[(prevIdx + 1)...].filter { msg in
                !seenReplyIDs.contains(msg.id)
                    && !msg.isSystemMessage
                    && msg.sender_user_id != selfUserID
                    && msg.sender.id != selfUserID
            }
        }
        seenReplyIDs.formUnion(replies.map(\.id))
        lastKnownTailReplyID = replies.last?.id
        return incoming
    }
}
