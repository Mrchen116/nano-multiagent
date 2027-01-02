import Foundation

@MainActor
protocol ChatThreadSession: ChatReadSession {
    var cleanupBlocked: Bool { get }
    var connection: ConnectionState { get }
}

@MainActor
struct ChatThreadReading {
    let session: any ChatThreadSession
    let client: IMClient
    let user: AuthUser
    let inbox: ChatConversationSync
    let history: ChatTimelineReader
    let access: ChatAccessRecovery
    let threadCache: ChatThreadCache
    let receipts: ChatReadReceipts
    let outbox: ChatOutbox

    func isThreadMessageDiscarded(_ id: String) -> Bool { history.discarded.contains(id) }

    func threadCleanupRevision(_ conversationID: String) -> Int { history.executionCleanupRevisions[conversationID] ?? 0 }

    private func isEligibleForThreadCache(_ conversationID: String) -> Bool {
        let chat = (inbox.inspectedConversation?.id == conversationID ? inbox.inspectedConversation : inbox.conversations.first { $0.id == conversationID })
        guard let chat else { return false }
        let isMember = chat.is_member ?? chat.participant_ids.contains(user.id)
        return isMember && chat.dissolved_at == nil && chat.is_observer != true
    }

    private func storeInMemoryThreadWindow(_ window: CachedThreadWindow, conversationID: String, rootID: String, cleanupRevision: Int, generation: UUID) {
        guard !session.cleanupBlocked, !session.connection.requiresSignOut,
              access.canRead(conversationID),
              !history.discarded.contains(rootID), !outbox.unavailableThreadRoots.contains(rootID),
              isEligibleForThreadCache(conversationID),
              cleanupRevision == threadCleanupRevision(conversationID),
              generation == threadCache.threadAccessGeneration,
              let cleaned = window.filteringDiscarded(history.discarded), !cleaned.isEmpty else { return }
        threadCache.insert(cleaned, conversationID: conversationID, rootID: rootID,
                           cleanupRevision: cleanupRevision, generation: generation)
    }
    /// Synchronously returns a sanitized, authorized in-memory thread window for Frame-0 painting.
    func inMemoryThreadWindow(conversationID: String, rootID: String) -> CachedThreadWindow? {
        guard !session.cleanupBlocked, !session.connection.requiresSignOut,
              access.canRead(conversationID),
              !history.discarded.contains(rootID), !outbox.unavailableThreadRoots.contains(rootID),
              isEligibleForThreadCache(conversationID) else { return nil }
        return threadCache.window(conversationID: conversationID, rootID: rootID,
                                  revision: threadCleanupRevision(conversationID), discarded: history.discarded)
    }

    /// Loads the structured cached window from local SQLite (and warms in-memory LRU if authorized).
    func cachedThreadWindow(conversationID: String, rootID: String) async -> CachedThreadWindow? {
        if let memory = inMemoryThreadWindow(conversationID: conversationID, rootID: rootID) {
            return memory
        }
        guard !session.cleanupBlocked, !session.connection.requiresSignOut,
              access.canRead(conversationID),
              !history.discarded.contains(rootID), !outbox.unavailableThreadRoots.contains(rootID),
              isEligibleForThreadCache(conversationID),
              let request = try? await session.readRequest(), let repository = request.repository else { return nil }
        let revision = threadCleanupRevision(conversationID), generation = threadCache.threadAccessGeneration
        let loaded = try? await repository.cachedThreadWindow(conversationID, rootID: rootID)
        guard await session.isCurrent(request), generation == threadCache.threadAccessGeneration, revision == threadCleanupRevision(conversationID),
              !session.cleanupBlocked, !session.connection.requiresSignOut,
              access.canRead(conversationID),
              !history.discarded.contains(rootID), !outbox.unavailableThreadRoots.contains(rootID),
              isEligibleForThreadCache(conversationID),
              let filtered = loaded?.filteringDiscarded(history.discarded), !filtered.isEmpty else { return nil }
        storeInMemoryThreadWindow(filtered, conversationID: conversationID, rootID: rootID, cleanupRevision: revision, generation: generation)
        return filtered
    }

    func readThreadPage(conversationID: String, rootID: String, before: String? = nil,
                        fromCursor: String? = nil, limit: Int = 15) async throws -> ThreadPage {
        let request = try await session.readRequest()
        let revision = threadCleanupRevision(conversationID), generation = threadCache.threadAccessGeneration
        func checkAccess() throws {
            guard !access.revokedChats.contains(conversationID), !history.discarded.contains(rootID) else {
                throw APIError(status: 404, detail: "thread root is not available")
            }
            guard !access.checkingAccess.contains(conversationID), revision == threadCleanupRevision(conversationID),
                  generation == threadCache.threadAccessGeneration else { throw CancellationError() }
        }
        try checkAccess()
        let page: ThreadPage
        do {
            page = try await client.threadMessages(conversationID, root: rootID, before: before, fromCursor: fromCursor, limit: limit)
        } catch let error as APIError where error.isThreadUnavailable {
            guard await session.isCurrent(request) else { throw CancellationError() }
            try checkAccess()
            threadCache.invalidateAccess()
            // The thread route checks conversation access first, then looks up the root.
            if error.status == 403 || (error.status == 404 && error.detail == "conversation_id not found") {
                await session.revokeConversation(conversationID, reason: .detailForbidden)
            } else {
                threadCache.evictThreadCache(conversationID: conversationID, rootID: rootID)
                if !inbox.isHiddenMemoryOnly(conversationID), let repository = request.repository, let context = request.context {
                    try? await repository.clearThreadReplies(conversationID, rootID: rootID, write: context)
                }
            }
            throw error
        }
        guard await session.isCurrent(request) else { throw CancellationError() }
        try checkAccess()
        guard page.root.id == rootID, page.root.conversation_id == conversationID else {
            throw APIError(status: 0, detail: L("服务器返回了其他话题。", "The server returned a different thread."))
        }
        let deliveryIDs = ([page.root] + page.replies)
            .filter { $0.requiresRecipientReceipt(for: user.id) }
            .map(\.id)
        if !deliveryIDs.isEmpty {
            receipts.confirmMessageDelivery(deliveryIDs, client: client)
        }
        // Only persist full latest windows; a short retained-range (`fromCursor != nil`) refresh must not overwrite a 15-reply cache.
        let isCacheableLatestWindow = before == nil && (fromCursor == nil || page.replies.count >= 15)
        if isCacheableLatestWindow {
            let sanitizedRoot = CachedThreadMessage(root: page.root)
            let sanitizedReplies = page.replies.suffix(15).compactMap { message -> CachedThreadMessage? in
                guard message.conversation_id == conversationID,
                      message.thread_root_message_id == rootID,
                      !history.discarded.contains(message.id) else { return nil }
                return CachedThreadMessage(reply: message)
            }
            let cachedWindow = CachedThreadWindow(
                root: sanitizedRoot,
                replies: sanitizedReplies,
                replyCount: page.root.thread?.reply_count
            )
            if !inbox.isHiddenMemoryOnly(conversationID), let repository = request.repository, let context = request.context {
                do {
                    try await repository.saveThreadWindow(
                        conversationID,
                        rootID: rootID,
                        root: page.root,
                        replies: page.replies,
                        replyCount: page.root.thread?.reply_count,
                        cleanupRevision: revision,
                        write: context
                    )
                } catch ChatRepositoryError.staleWrite { throw CancellationError() }
                catch { /* Online reading survives local storage failures. */ }
                guard await session.isCurrent(request) else { throw CancellationError() }
                try checkAccess()
            }
            // Populate in-memory LRU only after the durable write fence and post-await access checks pass.
            if !cachedWindow.isEmpty {
                storeInMemoryThreadWindow(cachedWindow, conversationID: conversationID, rootID: rootID, cleanupRevision: revision, generation: generation)
            }
        }
        return page
    }

    func scheduleThreadRefresh(_ id: String, root: String) {
        threadCache.scheduleThreadRefresh(root: root) { roots in
            await withTaskGroup(of: Void.self) { group in
                group.addTask { await self.refreshUnreadThreads(id) }
                for root in roots {
                    group.addTask { await self.refreshThreadRoot(id, rootID: root) }
                }
            }
        }
    }

    private func refreshUnreadThreads(_ id: String) async {
        guard !Task.isCancelled, access.canRead(id),
              let request = try? await session.readRequest() else { return }
        receipts.begin(request, in: id)
        defer { receipts.end(request) }
        guard let response = try? await client.unreadThreads(id), await session.isCurrent(request),
              access.canRead(id) else { return }
        receipts.replace(response.unread_threads, in: id, request: request)
    }

    func refreshThreadRoot(_ conversationID: String, rootID: String) async {
        guard !Task.isCancelled, access.canRead(conversationID),
              history.timelines[conversationID]?.contains(where: { $0.message?.id == rootID }) == true,
              let request = try? await session.readRequest() else { return }
        receipts.begin(request, in: conversationID)
        defer { receipts.end(request) }
        let path = "/im/v1/conversations/\(conversationID.pathComponent)/messages/\(rootID.pathComponent)"
        guard let detail = try? await client.get(path) as MessageDetailEnvelope, await session.isCurrent(request),
              access.canRead(conversationID),
              detail.execution_cleanup_revision >= threadCleanupRevision(conversationID),
              history.timelines[conversationID]?.contains(where: { $0.message?.id == rootID }) == true else { return }
        if detail.message.requiresRecipientReceipt(for: user.id) {
            receipts.confirmMessageDelivery([detail.message.id], client: client)
        }
        var updated = detail.message
        if let remaining = receipts.counts(for: request)?[rootID] { updated.thread?.unread_count = remaining }
        _ = history.refreshMessage(updated, in: conversationID, replacing: rootID)
    }
}
