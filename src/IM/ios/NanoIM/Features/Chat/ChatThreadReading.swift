import Foundation

extension ChatStore {
    func isThreadMessageDiscarded(_ id: String) -> Bool { history.discarded.contains(id) }

    func threadCleanupRevision(_ conversationID: String) -> Int { history.executionCleanupRevisions[conversationID] ?? 0 }

    private func isEligibleForThreadCache(_ conversationID: String) -> Bool {
        let chat = (inspectedConversation?.id == conversationID ? inspectedConversation : conversations.first { $0.id == conversationID })
        guard let chat else { return false }
        let isMember = chat.is_member ?? chat.participant_ids.contains(user.id)
        return isMember && chat.dissolved_at == nil && chat.is_observer != true
    }

    private func storeInMemoryThreadWindow(_ window: CachedThreadWindow, conversationID: String, rootID: String, cleanupRevision: Int, generation: UUID) {
        guard !cleanupBlocked, !connection.requiresSignOut,
              !checkingAccess.contains(conversationID), !revokedChats.contains(conversationID),
              !history.discarded.contains(rootID), !unavailableThreadRoots.contains(rootID),
              isEligibleForThreadCache(conversationID),
              cleanupRevision == threadCleanupRevision(conversationID),
              generation == threadCache.threadAccessGeneration,
              let cleaned = window.filteringDiscarded(history.discarded), !cleaned.isEmpty else { return }
        threadCache.insert(cleaned, conversationID: conversationID, rootID: rootID,
                           cleanupRevision: cleanupRevision, generation: generation)
    }
    /// Synchronously returns a sanitized, authorized in-memory thread window for Frame-0 painting.
    func inMemoryThreadWindow(conversationID: String, rootID: String) -> CachedThreadWindow? {
        guard !cleanupBlocked, !connection.requiresSignOut,
              !checkingAccess.contains(conversationID), !revokedChats.contains(conversationID),
              !history.discarded.contains(rootID), !unavailableThreadRoots.contains(rootID),
              isEligibleForThreadCache(conversationID) else { return nil }
        return threadCache.window(conversationID: conversationID, rootID: rootID,
                                  revision: threadCleanupRevision(conversationID), discarded: history.discarded)
    }

    /// Loads the structured cached window from local SQLite (and warms in-memory LRU if authorized).
    func cachedThreadWindow(conversationID: String, rootID: String) async -> CachedThreadWindow? {
        if let memory = inMemoryThreadWindow(conversationID: conversationID, rootID: rootID) {
            return memory
        }
        guard !cleanupBlocked, !connection.requiresSignOut,
              !checkingAccess.contains(conversationID), !revokedChats.contains(conversationID),
              !history.discarded.contains(rootID), !unavailableThreadRoots.contains(rootID),
              isEligibleForThreadCache(conversationID),
              let request = try? await readRequest(), let repository = request.repository else { return nil }
        let revision = threadCleanupRevision(conversationID), generation = threadCache.threadAccessGeneration
        let loaded = try? await repository.cachedThreadWindow(conversationID, rootID: rootID)
        guard await isCurrent(request), generation == threadCache.threadAccessGeneration, revision == threadCleanupRevision(conversationID),
              !cleanupBlocked, !connection.requiresSignOut,
              !checkingAccess.contains(conversationID), !revokedChats.contains(conversationID),
              !history.discarded.contains(rootID), !unavailableThreadRoots.contains(rootID),
              isEligibleForThreadCache(conversationID),
              let filtered = loaded?.filteringDiscarded(history.discarded), !filtered.isEmpty else { return nil }
        storeInMemoryThreadWindow(filtered, conversationID: conversationID, rootID: rootID, cleanupRevision: revision, generation: generation)
        return filtered
    }

    func readThreadPage(conversationID: String, rootID: String, before: String? = nil,
                        fromCursor: String? = nil, limit: Int = 15) async throws -> ThreadPage {
        let request = try await readRequest()
        let revision = threadCleanupRevision(conversationID), generation = threadCache.threadAccessGeneration
        func checkAccess() throws {
            guard !revokedChats.contains(conversationID), !history.discarded.contains(rootID) else {
                throw APIError(status: 404, detail: "thread root is not available")
            }
            guard !checkingAccess.contains(conversationID), revision == threadCleanupRevision(conversationID),
                  generation == threadCache.threadAccessGeneration else { throw CancellationError() }
        }
        try checkAccess()
        let page: ThreadPage
        do {
            page = try await client.threadMessages(conversationID, root: rootID, before: before, fromCursor: fromCursor, limit: limit)
        } catch let error as APIError where error.isThreadUnavailable {
            guard await isCurrent(request) else { throw CancellationError() }
            try checkAccess()
            threadCache.invalidateAccess()
            // The thread route checks conversation access first, then looks up the root.
            if error.status == 403 || (error.status == 404 && error.detail == "conversation_id not found") {
                await revokeConversation(conversationID, reason: .detailForbidden)
            } else {
                threadCache.evictThreadCache(conversationID: conversationID, rootID: rootID)
                if let repository = request.repository, let context = request.context {
                    try? await repository.clearThreadReplies(conversationID, rootID: rootID, write: context)
                }
            }
            throw error
        }
        guard await isCurrent(request) else { throw CancellationError() }
        try checkAccess()
        guard page.root.id == rootID, page.root.conversation_id == conversationID else {
            throw APIError(status: 0, detail: L("服务器返回了其他话题。", "The server returned a different thread."))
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
            if let repository = request.repository, let context = request.context {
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
                guard await isCurrent(request) else { throw CancellationError() }
                try checkAccess()
            }
            // Populate in-memory LRU only after the durable write fence and post-await access checks pass.
            if !cachedWindow.isEmpty {
                storeInMemoryThreadWindow(cachedWindow, conversationID: conversationID, rootID: rootID, cleanupRevision: revision, generation: generation)
            }
        }
        return page
    }

    func cancelThreadRefresh() {
        threadRefresh?.cancel()
        threadRefresh = nil
        pendingThreadRoots.removeAll()
    }

    /// Start immediately. Events received during a fetch belong to the next batch,
    /// including another event for a root that is already being fetched.
    func scheduleThreadRefresh(_ id: String, root: String) {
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
                await withTaskGroup(of: Void.self) { group in
                    group.addTask { await self.refreshUnreadThreads(id) }
                    for root in roots {
                        group.addTask { await self.refreshThreadRoot(id, rootID: root) }
                    }
                }
                try? await Task.sleep(until: next, clock: .continuous)
            }
        }
    }

    private func refreshUnreadThreads(_ id: String) async {
        guard !Task.isCancelled, !revokedChats.contains(id), !checkingAccess.contains(id),
              let request = try? await readRequest() else { return }
        threadReads[request.sequence] = (id, [:])
        defer { threadReads[request.sequence] = nil }
        guard let response = try? await client.unreadThreads(id), await isCurrent(request),
              !revokedChats.contains(id), !checkingAccess.contains(id) else { return }
        unreadThreads[id] = applyingThreadReads(response.unread_threads, request: request)
    }

    func refreshThreadRoot(_ conversationID: String, rootID: String) async {
        guard !Task.isCancelled, !revokedChats.contains(conversationID), !checkingAccess.contains(conversationID),
              history.timelines[conversationID]?.contains(where: { $0.message?.id == rootID }) == true,
              let request = try? await readRequest() else { return }
        threadReads[request.sequence] = (conversationID, [:])
        defer { threadReads[request.sequence] = nil }
        let path = "/im/v1/conversations/\(conversationID.pathComponent)/messages/\(rootID.pathComponent)"
        guard let detail = try? await client.get(path) as MessageDetailEnvelope, await isCurrent(request),
              !revokedChats.contains(conversationID), !checkingAccess.contains(conversationID),
              detail.execution_cleanup_revision >= threadCleanupRevision(conversationID),
              let index = history.timelines[conversationID]?.firstIndex(where: { $0.message?.id == rootID }) else { return }
        var updated = detail.message
        if let remaining = threadReads[request.sequence]?.counts[rootID] { updated.thread?.unread_count = remaining }
        history.timelines[conversationID]?[index].message = updated
    }

    /// Only reads which overlapped the event need its watermark. The next server
    /// request is authoritative again, including replies sent after the read.
    func applyingThreadReads(_ list: [UnreadThreadSummary], request: ReadRequest) -> [UnreadThreadSummary] {
        guard let counts = threadReads[request.sequence]?.counts, !counts.isEmpty else { return list }
        return list.compactMap { item in
            guard let remaining = counts[item.root_message_id] else { return item }
            guard remaining > 0 else { return nil }
            var updated = item
            updated.unread_count = remaining
            return updated
        }
    }

    /// Resolve a pending thread jump scoped strictly to `conversationID`, decoding the
    /// `{ message, execution_cleanup_revision }` detail envelope when outside the loaded window.
    func resolvePendingThreadRoot(conversationID: String) async -> ChatMessage? {
        guard let target = pendingThreadTarget, target.conversationID == conversationID else { return nil }
        if let found = history.timelines[conversationID]?.compactMap(\.message).first(where: { $0.id == target.rootMessageID }) {
            pendingThreadTarget = nil
            return found
        }
        let path = "/im/v1/conversations/\(conversationID.pathComponent)/messages/\(target.rootMessageID.pathComponent)"
        let loaded: ChatMessage?
        do {
            loaded = (try await client.get(path) as MessageDetailEnvelope).message
        } catch is CancellationError {
            return nil
        } catch let error as URLError where error.code == .cancelled {
            return nil
        } catch {
            loaded = nil
        }
        // Ignore superseded targets (e.g., sign-out, conversation revocation, or a newer jump)
        // and cancelled SwiftUI .task runs so valid thread targets/drafts are never dropped or leaked.
        guard !Task.isCancelled, pendingThreadTarget == target else { return nil }
        pendingThreadTarget = nil
        if loaded == nil {
            let key = Self.threadDraftKey(conversationID: conversationID, rootMessageID: target.rootMessageID)
            if let fallbackRef = target.fallbackTaskReference {
                if let stripped = ComposerTaskLink.removeTrailingAppended(
                    from: threadDrafts[key] ?? "",
                    links: threadDraftTaskLinks[key] ?? [],
                    payload: fallbackRef
                ) {
                    setThreadDraft(
                        conversationID: conversationID,
                        rootMessageID: target.rootMessageID,
                        text: stripped.text,
                        taskLinks: stripped.links
                    )
                }
                let appended = ComposerTaskLink.append(
                    to: drafts[conversationID] ?? "",
                    existingLinks: draftTaskLinks[conversationID] ?? [],
                    payload: fallbackRef
                )
                setDraft(conversationID, appended.text, taskLinks: appended.links)
            } else if let fallback = target.fallbackDraft, !fallback.isEmpty {
                // Stale thread root could not be loaded: preserve the legacy reference draft on the main timeline.
                if threadDrafts[key] == fallback {
                    threadDrafts[key] = nil
                    threadDraftTaskLinks[key] = nil
                } else if let existing = threadDrafts[key], existing.hasSuffix("\n\n" + fallback) {
                    setThreadDraft(
                        conversationID: conversationID,
                        rootMessageID: target.rootMessageID,
                        text: String(existing.dropLast(fallback.count + 2))
                    )
                }
                setDraft(conversationID, [drafts[conversationID] ?? "", fallback].filter { !$0.isEmpty }.joined(separator: "\n\n"))
            }
        }
        return loaded
    }
}
