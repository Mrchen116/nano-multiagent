import Foundation

@MainActor
final class ChatSendPipeline {
    private var scopeTasks: [String: Task<Void, Never>] = [:]
    private var attemptPersistTasks: [String: Task<Bool, Never>] = [:]

    private var dmBarrierKeys: Set<String> = []

    func reset() {
        scopeTasks.values.forEach { $0.cancel() }
        scopeTasks.removeAll()
        attemptPersistTasks.values.forEach { $0.cancel() }
        attemptPersistTasks.removeAll()
        dmBarrierKeys.removeAll()
    }

    func drain(scope: String, next: @escaping @MainActor () async -> Bool) {
        guard scopeTasks[scope] == nil else { return }
        scopeTasks[scope] = Task { [weak self] in
            while !Task.isCancelled {
                guard await next() else { break }
            }
            // A cancelled drain may return after another task took its place.
            if !Task.isCancelled { self?.scopeTasks.removeValue(forKey: scope) }
        }
    }

    func waitForDrain(_ scope: String) async {
        await scopeTasks[scope]?.value
    }

    @discardableResult
    func cancelPreparation(_ key: String) -> Task<Bool, Never>? {
        let task = attemptPersistTasks.removeValue(forKey: key)
        task?.cancel()
        return task
    }

    func beginDirectSend(_ item: OptimisticMessage, drafts: InteractionDraftCoordinator) {
        guard item.isDirectChat, item.threadRootMessageID == nil,
              dmBarrierKeys.insert(item.key).inserted else { return }
        drafts.beginDmSend(item.conversationID)
    }

    func endDirectSend(_ key: String, in id: String, drafts: InteractionDraftCoordinator) {
        if dmBarrierKeys.remove(key) != nil { drafts.endDmSend(id) }
    }

    func cancelScopes(for id: String) {
        for (scope, task) in scopeTasks where scope.hasPrefix("\(id)::") {
            task.cancel()
            scopeTasks.removeValue(forKey: scope)
        }
    }

    /// Upload/freeze starts at enqueue, before the scope's previous POST can finish.
    func prepare(key: String, operation: @escaping @MainActor () async -> Bool) -> Task<Bool, Never> {
        if let existing = attemptPersistTasks[key] { return existing }
        let task = Task { await operation() }
        attemptPersistTasks[key] = task
        return task
    }
}

/// Account-level effects that a send may request after a server response.
@MainActor
protocol ChatSendSession: ChatMediaSession {
    var repository: ChatRepository? { get }
    func sessionRevision() async throws -> Int
    func readRequest() async throws -> ChatStore.ReadRequest
    func persistAttempt(_ attempt: SendAttempt, revision: Int) async throws
    var media: ChatMediaActions { get }
    func convergeOptimistic(key: String, message: ChatMessage, cleanupRevision: Int) async
    func clearReadOnlyDrafts(for id: String)
    func flushDrafts(_ id: String) async -> Bool
}

/// A send operation borrows the current account's services for the lifetime of a drain.
@MainActor
struct ChatSubmission {
    let session: any ChatSendSession
    let client: IMClient
    let user: AuthUser
    let inbox: ChatConversationSync
    let uploads: ChatAttachmentUploads
    let history: ChatTimelineReader
    let threadCache: ChatThreadCache
    let interactionDrafts: InteractionDraftCoordinator
    let pipeline: ChatSendPipeline
    let outbox: ChatOutbox

    func startDrainScope(conversationID: String, threadRootID: String?) {
        let scope = ChatOutbox.scopeKey(conversationID: conversationID, threadRootID: threadRootID)
        let token = session.sendEpoch
        pipeline.drain(scope: scope) {
            guard token == session.sendEpoch,
                  let next = self.outbox.optimisticMessages.first(where: {
                      $0.state == .queued && $0.conversationID == conversationID && $0.threadRootMessageID == threadRootID
                  }) else { return false }
            await self.processOptimisticItem(key: next.key, token: token)
            return true
        }
    }

    /// Immediately uploads any pending local photos for `key`, freezes `requestBody`, and persists
    /// the `SendAttempt` without waiting for earlier in-flight `POST /messages` requests to return.
    @discardableResult
    func scheduleImmediateAttemptPersistence(key: String, token: UUID) -> Task<Bool, Never> {
        pipeline.prepare(key: key) {
            await prepareAndPersistOptimisticItem(key: key, token: token)
        }
    }

    private func prepareAndPersistOptimisticItem(key: String, token: UUID) async -> Bool {
        guard token == session.sendEpoch, let initialIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else {
            return false
        }
        let conversationID = outbox.optimisticMessages[initialIdx].conversationID
        let threadRootID = outbox.optimisticMessages[initialIdx].threadRootMessageID

        do {
            let revision = try await session.sessionRevision()
            guard !Task.isCancelled, token == session.sendEpoch,
                  let idx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else {
                return false
            }

            // Phase 1: Upload any pending local photos before freezing requestBody or persisting attempt.
            if !outbox.optimisticMessages[idx].pendingPhotos.isEmpty && outbox.optimisticMessages[idx].draft.requestBody == nil {
                var uploadedByID: [UUID: ChatAttachment] = Dictionary(
                    uniqueKeysWithValues: outbox.optimisticMessages[idx].pendingPhotos.compactMap { photo in
                        photo.uploaded.map { (photo.id, $0) }
                    }
                )
                let photoIDs = outbox.optimisticMessages[idx].pendingPhotos.map(\.id)
                for photo in outbox.optimisticMessages[idx].pendingPhotos where uploadedByID[photo.id] == nil {
                    outbox.startPhoto(photo.id, at: idx)
                    _ = session.media.ensurePhotoUploadTask(photo, conversationID: conversationID)
                }
                for photoID in photoIDs {
                    guard !Task.isCancelled, token == session.sendEpoch,
                          let liveIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }),
                          let photo = outbox.optimisticMessages[liveIdx].pendingPhotos.first(where: { $0.id == photoID }) else {
                        return false
                    }
                    if let already = photo.uploaded ?? uploadedByID[photo.id] {
                        uploadedByID[photo.id] = already
                        outbox.finishPhoto(photo.id, at: liveIdx)
                        uploads.cacheLocalMedia(data: photo.data, url: already.url, conversationID: conversationID)
                        continue
                    }
                    outbox.startPhoto(photo.id, at: liveIdx)
                    do {
                        let task = session.media.ensurePhotoUploadTask(photo, conversationID: conversationID)
                        let attachment = try await task.value
                        guard !Task.isCancelled, token == session.sendEpoch,
                              let curIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else {
                            return false
                        }
                        uploadedByID[photo.id] = attachment
                        uploads.cacheLocalMedia(data: photo.data, url: attachment.url, conversationID: conversationID)
                        outbox.finishPhoto(photo.id, at: curIdx, attachment: attachment)
                    } catch {
                        guard token == session.sendEpoch else { return false }
                        if error is CancellationError || Task.isCancelled || !outbox.optimisticMessages.contains(where: { $0.key == key }) {
                            return false
                        }
                        if let api = error as? APIError, [403, 404].contains(api.status) {
                            await clearOutboxScope(conversationID: conversationID, threadRootID: threadRootID, revision: revision)
                            await session.revokeConversation(conversationID, reason: .detailForbidden)
                            session.errors[conversationID] = L("你已无法访问此聊天。", "You no longer have access to this conversation.")
                            await session.conversationUpdates.loadConversations()
                            return false
                        }
                        if let curIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) {
                            outbox.failPhoto(photo.id, at: curIdx)
                        }
                        let classified = uploads.uploadFailureReason(for: error)
                        // Phase 1 has requestBody == nil; never persist an unfrozen SendAttempt.
                        await markOptimisticFailed(
                            key: key,
                            kind: classified.retryable ? .failedRetryable : .failedNonRetryable,
                            message: classified.reason,
                            code: (error as? APIError)?.code,
                            detail: error.localizedDescription,
                            token: token,
                            persist: false
                        )
                        return false
                    }
                }
                guard !Task.isCancelled, token == session.sendEpoch,
                      let mergeIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else {
                    return false
                }
                outbox.attachPhotos(uploadedByID, at: mergeIdx)
            }

            guard !Task.isCancelled, token == session.sendEpoch,
                  let prepIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else {
                return false
            }
            let chat = inbox.inspectedConversation?.id == conversationID ? inbox.inspectedConversation : inbox.conversations.first { $0.id == conversationID }
            if outbox.optimisticMessages[prepIdx].draft.requestBody == nil {
                let frozen = try client.prepareMessage(
                    outbox.optimisticMessages[prepIdx].draft,
                    userID: user.id,
                    participants: chat?.participants ?? []
                )
                outbox.freeze(frozen, at: prepIdx)
            }
            let attempt = SendAttempt(conversationID: conversationID, sourceMessageID: nil, draft: outbox.optimisticMessages[prepIdx].draft)
            // Persist immediately on enqueue/upload completion so crashes/reloads never lose queued items.
            do {
                try await session.persistAttempt(attempt, revision: revision)
            } catch {
                if error is CancellationError || Task.isCancelled || !outbox.optimisticMessages.contains(where: { $0.key == key }) {
                    return false
                }
                await markOptimisticFailed(
                    key: key,
                    kind: .failedRetryable,
                    message: error.localizedDescription,
                    code: "storage_unavailable",
                    detail: error.localizedDescription,
                    token: token,
                    persist: false
                )
                return false
            }
            return !Task.isCancelled && token == session.sendEpoch && outbox.optimisticMessages.contains(where: { $0.key == key })
        } catch {
            if error is CancellationError || Task.isCancelled || token != session.sendEpoch || !outbox.optimisticMessages.contains(where: { $0.key == key }) {
                return false
            }
            await markOptimisticFailed(
                key: key,
                kind: .failedNonRetryable,
                message: error.localizedDescription,
                code: (error as? APIError)?.code,
                detail: error.localizedDescription,
                token: token,
                persist: false
            )
            return false
        }
    }

    private func processOptimisticItem(key: String, token: UUID) async {
        guard let initialIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }),
              outbox.optimisticMessages[initialIdx].state == .queued,
              token == session.sendEpoch else { return }
        outbox.beginSending(at: initialIdx)
        let conversationID = outbox.optimisticMessages[initialIdx].conversationID
        let threadRootID = outbox.optimisticMessages[initialIdx].threadRootMessageID

        guard await scheduleImmediateAttemptPersistence(key: key, token: token).value else {
            return
        }

        do {
            let revision = try await session.sessionRevision()
            guard token == session.sendEpoch, outbox.optimisticMessages.contains(where: { $0.key == key }) else { return }
            let chat = inbox.inspectedConversation?.id == conversationID ? inbox.inspectedConversation : inbox.conversations.first { $0.id == conversationID }
            let cleanupRevision = try await session.repository?.executionCleanupRevision(conversationID) ?? history.executionCleanupRevisions[conversationID] ?? 0

            // The repository hop can overlap an echo, revocation or owner reset.
            // A pre-await index may now belong to another queued message.
            guard token == session.sendEpoch, !Task.isCancelled,
                  let live = outbox.optimisticMessages.first(where: { $0.key == key }) else { return }

            // On retry of an already-posted message, verify server state first so we never duplicate work
            // or fail because of a later unrelated card edit. Handle lookup errors locally so we never
            // fall into the outer catch and run a duplicate 8s lookup.
            if live.hasPosted {
                do {
                    if let committed = try await client.lookupMessageAttempt(conversationID, key: key) {
                        guard token == session.sendEpoch else { return }
                        await session.convergeOptimistic(key: key, message: committed, cleanupRevision: cleanupRevision)
                        return
                    }
                } catch {
                    guard token == session.sendEpoch, !(error is CancellationError) else { return }
                    let message = L("发送失败", "Failed to send")
                    await markOptimisticFailed(
                        key: key,
                        kind: .failedRetryable,
                        message: message,
                        code: (error as? APIError)?.code,
                        detail: error.localizedDescription,
                        token: token
                    )
                    return
                }
            }

            guard token == session.sendEpoch, let flushIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
            if outbox.optimisticMessages[flushIdx].isDirectChat && threadRootID == nil && outbox.optimisticMessages[flushIdx].needsCardFlush {
                let saved = await session.flushDrafts(conversationID)
                guard token == session.sendEpoch, let afterFlushIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
                if !saved {
                    await markOptimisticFailed(
                        key: key,
                        kind: .failedRetryable,
                        message: L("卡片编辑尚未保存，消息未发送。请重试。", "Card edits could not be saved; message was not sent. Please retry."),
                        code: "interaction_draft_save_failed",
                        detail: nil,
                        token: token
                    )
                    return
                }
                outbox.requireCardFlush(false, at: afterFlushIdx)
            }

            guard token == session.sendEpoch, let sendIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
            outbox.markPosted(at: sendIdx)
            let frozenDraft = outbox.optimisticMessages[sendIdx].draft

            let created = try await client.sendMessage(conversationID, draft: frozenDraft, userID: user.id, participants: chat?.participants ?? [])
            guard token == session.sendEpoch else { return }
            try await client.session.assertOwner(user.id, revision: revision)
            await session.convergeOptimistic(key: key, message: created, cleanupRevision: cleanupRevision)
        } catch {
            guard token == session.sendEpoch, !(error is CancellationError) else { return }
            guard let item = outbox.optimisticMessages.first(where: { $0.key == key }) else { return }
            let revision = (try? await session.sessionRevision()) ?? -1
            if revision < 0 { return }
            guard (try? await client.session.assertOwner(user.id, revision: revision)) != nil else { return }

            if let api = error as? APIError {
                let detailLower = api.detail.lowercased()

                // 1. Conversation dissolved or DM assistant tightened -> preserve read-only history, clear outbox & drafts.
                if (api.status == 409 && api.code == "conversation_dissolved")
                    || (api.status == 403 && ["agent_private", "agent_project_restricted"].contains(api.code ?? "")) {
                    session.clearReadOnlyDrafts(for: conversationID)
                    await clearOutboxScope(conversationID: conversationID, threadRootID: nil, revision: revision)
                    session.errors[conversationID] = api.detail
                    await session.conversationUpdates.inspectConversation(conversationID)
                    return
                }

                // 2. Thread root deleted / unavailable -> clear ONLY that thread scope.
                if let threadRootID, api.isThreadUnavailable {
                    await clearOutboxScope(conversationID: conversationID, threadRootID: threadRootID, revision: revision)
                    outbox.unavailableThreadRoots.insert(threadRootID)
                    threadCache.invalidateAccess()
                    threadCache.evictThreadCache(conversationID: conversationID, rootID: threadRootID)
                    if let req = try? await session.readRequest(), let repository = req.repository, let context = req.context {
                        try? await repository.clearThreadReplies(conversationID, rootID: threadRootID, write: context)
                    }
                    return
                }

                // 3. Explicit revocation (403 non-readonly or 404 conversation_id not found).
                if api.status == 403 || (api.status == 404 && detailLower.contains("conversation_id not found")) {
                    await clearOutboxScope(conversationID: conversationID, threadRootID: nil, revision: revision)
                    await session.revokeConversation(conversationID, reason: .detailForbidden)
                    session.errors[conversationID] = api.detail
                    return
                }

                // 4. DM interaction_background_too_large (422) -> retryable, keeps card edits, re-flushes on retry.
                if api.status == 422 && api.code == "interaction_background_too_large" {
                    if let idx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) {
                        outbox.requireCardFlush(true, at: idx)
                    }
                    await markOptimisticFailed(key: key, kind: .failedRetryable, message: api.detail, code: api.code, detail: api.detail, token: token)
                    return
                }

                // 5. Idempotency conflict (409) -> verify once before classifying non-retryable.
                if api.status == 409 {
                    if let committed = try? await client.lookupMessageAttempt(conversationID, key: key) {
                        guard token == session.sendEpoch else { return }
                        let cleanupRev = (try? await session.repository?.executionCleanupRevision(conversationID)) ?? history.executionCleanupRevisions[conversationID] ?? 0
                        await session.convergeOptimistic(key: key, message: committed, cleanupRevision: cleanupRev)
                        return
                    }
                    guard token == session.sendEpoch else { return }
                    await markOptimisticFailed(
                        key: key,
                        kind: .failedNonRetryable,
                        message: L("消息发送冲突，请重新编辑后再发。", "Message send conflict. Please re-edit and send again."),
                        code: api.code ?? "message_attempt_conflict",
                        detail: api.detail,
                        token: token
                    )
                    return
                }

                // 6. 404 disambiguation: reply target / resource missing vs bare 404 probe.
                if api.status == 404 {
                    let isReplyMissing = detailLower.contains("reply target not found")
                    let isResourceMissing = detailLower.contains("resource not found")
                    if !isReplyMissing && !isResourceMissing {
                        do {
                            let detail: Conversation = try await client.get("/im/v1/conversations/\(conversationID.pathComponent)")
                            guard token == session.sendEpoch else { return }
                            if detail.dissolved_at != nil || detail.can_write == false {
                                session.clearReadOnlyDrafts(for: conversationID)
                                await clearOutboxScope(conversationID: conversationID, threadRootID: nil, revision: revision)
                                await session.conversationUpdates.inspectConversation(conversationID)
                                return
                            }
                        } catch let probe as APIError where [403, 404].contains(probe.status) {
                            guard token == session.sendEpoch else { return }
                            await clearOutboxScope(conversationID: conversationID, threadRootID: nil, revision: revision)
                            await session.revokeConversation(conversationID, reason: .detailForbidden)
                            return
                        } catch {}
                    }
                    let code = isReplyMissing ? "reply_target_not_found" : (isResourceMissing ? "resource_not_found" : "not_found")
                    let reason = isReplyMissing
                        ? L("引用的原消息已不存在，请重新编辑发送。", "Quoted message no longer exists. Re-edit to send.")
                        : isResourceMissing
                            ? L("附件已失效，请重新选择后再发。", "Attachment is unavailable. Re-edit to send.")
                            : api.detail
                    await markOptimisticFailed(key: key, kind: .failedNonRetryable, message: reason, code: code, detail: api.detail, token: token)
                    return
                }

                // 7. Other non-retryable 4xx (excluding 408, 429, 401).
                if (400..<500).contains(api.status), ![408, 429, 401].contains(api.status) {
                    await markOptimisticFailed(key: key, kind: .failedNonRetryable, message: api.detail, code: api.code, detail: api.detail, token: token)
                    return
                }
            }

            // 8. Timeout / network error / 408 / 429 / 5xx / transient 401: single read-only lookup, never silent double-POST.
            if let committed = try? await client.lookupMessageAttempt(conversationID, key: key) {
                guard token == session.sendEpoch else { return }
                let cleanupRev = (try? await session.repository?.executionCleanupRevision(conversationID)) ?? history.executionCleanupRevisions[conversationID] ?? 0
                await session.convergeOptimistic(key: key, message: committed, cleanupRevision: cleanupRev)
                return
            }
            await markOptimisticFailed(key: key, kind: .failedRetryable, message: L("发送失败", "Failed to send"), code: (error as? APIError)?.code, detail: error.localizedDescription, token: token)
            _ = item // silence unused warning when branches diverge
        }
    }

    private func markOptimisticFailed(
        key: String,
        kind: OptimisticSendState,
        message: String,
        code: String?,
        detail: String?,
        token: UUID,
        persist: Bool = true
    ) async {
        guard token == session.sendEpoch, let idx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
        let failureKindStr = kind == .failedNonRetryable ? "non_retryable" : "retryable"
        let item = outbox.markFailed(at: idx, kind: kind, message: message, code: code,
                                     detail: detail, failureKind: failureKindStr)
        pipeline.endDirectSend(key, in: item.conversationID, drafts: interactionDrafts)
        session.errors[item.conversationID] = message
        if persist, let revision = try? await session.sessionRevision() {
            guard token == session.sendEpoch, outbox.optimisticMessages.contains(where: { $0.key == key }) else { return }
            let attempt = SendAttempt(conversationID: item.conversationID, sourceMessageID: nil, draft: item.draft)
            if let repository = session.repository, let context = try? await repository.writeContext() {
                try? await repository.updatePendingFailure(attempt, failureKind: failureKindStr, lastError: message, errorCode: code, write: context)
            } else {
                if let stamp = try? await client.session.reserveSendAttempt(item.conversationID, userID: user.id, revision: revision) {
                    guard token == session.sendEpoch, outbox.optimisticMessages.contains(where: { $0.key == key }) else { return }
                    try? await client.session.saveSendAttempt(attempt, stamp: stamp, userID: user.id, revision: revision)
                }
            }
        }
    }

    private func clearOutboxScope(conversationID: String, threadRootID: String?, revision: Int) async {
        let matching = outbox.optimisticMessages.filter {
            $0.conversationID == conversationID && (threadRootID == nil || $0.threadRootMessageID == threadRootID)
        }
        var inflightPersists: [Task<Bool, Never>] = []
        for item in matching {
            if let persistTask = pipeline.cancelPreparation(item.key) {
                inflightPersists.append(persistTask)
            }
            for photo in item.pendingPhotos {
                if let entry = uploads.photoUploadTasks.removeValue(forKey: photo.id) {
                    entry.task.cancel()
                }
            }
            pipeline.endDirectSend(item.key, in: conversationID, drafts: interactionDrafts)
        }
        outbox.clear(conversationID, root: threadRootID)
        for persistTask in inflightPersists {
            _ = await persistTask.value
        }
        if let repository = session.repository, let context = try? await repository.writeContext() {
            try? await repository.removePendingScope(conversationID, threadRootID: threadRootID, write: context)
        } else {
            for item in matching {
                var cleanupDraft = item.draft
                if cleanupDraft.requestBody == nil {
                    cleanupDraft.requestBody = Data("{}".utf8)
                }
                let attempt = SendAttempt(conversationID: conversationID, sourceMessageID: nil, draft: cleanupDraft)
                try? await client.session.removeSendAttempt(attempt, userID: user.id, revision: revision)
            }
        }
    }
}
