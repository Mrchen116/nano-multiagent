import Foundation

/// The disk window stays authoritative. This bounded cache only serves synchronous first paint.
@MainActor
final class ChatThreadCache {
    private(set) var threadAccessGeneration = UUID()
    private struct CachedThreadMemoryEntry {
        var window: CachedThreadWindow
        let cleanupRevision: Int
        let accessGeneration: UUID
    }
    private var recentThreadWindows: [String: CachedThreadMemoryEntry] = [:]
    private var recentThreadOrder: [String] = []
    private static let recentThreadMemoryLimit = 16

    var conversationIDs: Set<String> {
        Set(recentThreadWindows.keys.compactMap { $0.components(separatedBy: "::").first })
    }

    func invalidateAccess() {
        threadAccessGeneration = UUID()
    }

    private func threadCacheKey(_ conversationID: String, _ rootID: String) -> String {
        "\(conversationID)::\(rootID)"
    }

    func insert(_ cleaned: CachedThreadWindow, conversationID: String, rootID: String,
                cleanupRevision: Int, generation: UUID) {
        let key = threadCacheKey(conversationID, rootID)
        recentThreadWindows[key] = CachedThreadMemoryEntry(window: cleaned, cleanupRevision: cleanupRevision, accessGeneration: generation)
        recentThreadOrder.removeAll { $0 == key }
        recentThreadOrder.append(key)
        while recentThreadOrder.count > Self.recentThreadMemoryLimit {
            let oldest = recentThreadOrder.removeFirst()
            recentThreadWindows.removeValue(forKey: oldest)
        }
    }

    func window(conversationID: String, rootID: String, revision: Int, discarded: Set<String>) -> CachedThreadWindow? {
        let key = threadCacheKey(conversationID, rootID)
        guard let entry = recentThreadWindows[key],
              entry.cleanupRevision == revision,
              entry.accessGeneration == threadAccessGeneration else { return nil }
        return entry.window.filteringDiscarded(discarded)
    }

    func evictThreadCache(conversationID: String) {
        let prefix = "\(conversationID)::"
        recentThreadWindows = recentThreadWindows.filter { !$0.key.hasPrefix(prefix) }
        recentThreadOrder.removeAll { $0.hasPrefix(prefix) }
    }

    func evictThreadCache(conversationID: String, rootID: String) {
        let key = threadCacheKey(conversationID, rootID)
        recentThreadWindows.removeValue(forKey: key)
        recentThreadOrder.removeAll { $0 == key }
    }

    func evictAllThreadCache() {
        recentThreadWindows.removeAll()
        recentThreadOrder.removeAll()
    }

    func pruneIneligibleThreadCaches(for chats: [Conversation], userID: String) {
        for chat in chats {
            let isMember = chat.is_member ?? chat.participant_ids.contains(userID)
            if !isMember || chat.dissolved_at != nil || chat.is_observer == true {
                evictThreadCache(conversationID: chat.id)
            }
        }
    }

    func removeDiscardedMessageFromThreadCache(conversationID: String?, messageID: String) {
        for key in Array(recentThreadWindows.keys) {
            if let conversationID, !key.hasPrefix("\(conversationID)::") { continue }
            guard let entry = recentThreadWindows[key] else { continue }
            if entry.window.root?.id == messageID || key.hasSuffix("::\(messageID)") {
                recentThreadWindows.removeValue(forKey: key)
                recentThreadOrder.removeAll { $0 == key }
            } else if let filtered = entry.window.filteringDiscarded([messageID]), !filtered.isEmpty {
                recentThreadWindows[key] = CachedThreadMemoryEntry(
                    window: filtered,
                    cleanupRevision: entry.cleanupRevision,
                    accessGeneration: entry.accessGeneration
                )
            } else {
                recentThreadWindows.removeValue(forKey: key)
                recentThreadOrder.removeAll { $0 == key }
            }
        }
    }

    private var threadRefresh: Task<Void, Never>?
    private var pendingThreadRoots: Set<String> = []

    func cancelThreadRefresh() {
        threadRefresh?.cancel()
        threadRefresh = nil
        pendingThreadRoots.removeAll()
    }

    /// Start immediately. Events received during a fetch belong to the next batch,
    /// including another event for a root that is already being fetched.
    func scheduleThreadRefresh(root: String, refresh: @escaping @MainActor (Set<String>) async -> Void) {
        pendingThreadRoots.insert(root)
        guard threadRefresh == nil else { return }
        threadRefresh = Task {
            defer { if !Task.isCancelled { threadRefresh = nil } }
            while !Task.isCancelled, !pendingThreadRoots.isEmpty {
                // Fast loopback reads can finish between consecutive frames. Bound
                // the start rate of follow-ups without waiting for a quiet period.
                let next = ContinuousClock.now + .milliseconds(60)
                let roots = pendingThreadRoots
                pendingThreadRoots.removeAll()
                await refresh(roots)
                try? await Task.sleep(until: next, clock: .continuous)
            }
        }
    }
}
