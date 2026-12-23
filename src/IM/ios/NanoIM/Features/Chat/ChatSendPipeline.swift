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

extension ChatStore {
    func startDrainScope(conversationID: String, threadRootID: String?) {
        let scope = scopeKey(conversationID: conversationID, threadRootID: threadRootID)
        let token = sendEpoch
        pipeline.drain(scope: scope) { [weak self] in
            guard let self, token == self.sendEpoch,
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
        pipeline.prepare(key: key) { [weak self] in
            guard let self else { return false }
            return await self.prepareAndPersistOptimisticItem(key: key, token: token)
        }
    }

    private func prepareAndPersistOptimisticItem(key: String, token: UUID) async -> Bool {
        guard token == sendEpoch, let initialIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else {
            return false
        }
        let conversationID = outbox.optimisticMessages[initialIdx].conversationID
        let threadRootID = outbox.optimisticMessages[initialIdx].threadRootMessageID

        do {
            let revision = try await sessionRevision()
            guard !Task.isCancelled, token == sendEpoch,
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
                    outbox.optimisticMessages[idx].uploadingPhotoIDs.insert(photo.id)
                    _ = ensurePhotoUploadTask(photo, conversationID: conversationID)
                }
                for photoID in photoIDs {
                    guard !Task.isCancelled, token == sendEpoch,
                          let liveIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }),
                          let photo = outbox.optimisticMessages[liveIdx].pendingPhotos.first(where: { $0.id == photoID }) else {
                        return false
                    }
                    if let already = photo.uploaded ?? uploadedByID[photo.id] {
                        uploadedByID[photo.id] = already
                        outbox.optimisticMessages[liveIdx].uploadingPhotoIDs.remove(photo.id)
                        outbox.optimisticMessages[liveIdx].failedPhotoIDs.remove(photo.id)
                        uploads.cacheLocalMedia(data: photo.data, url: already.url, conversationID: conversationID)
                        continue
                    }
                    outbox.optimisticMessages[liveIdx].uploadingPhotoIDs.insert(photo.id)
                    do {
                        let task = ensurePhotoUploadTask(photo, conversationID: conversationID)
                        let attachment = try await task.value
                        guard !Task.isCancelled, token == sendEpoch,
                              let curIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else {
                            return false
                        }
                        uploadedByID[photo.id] = attachment
                        uploads.cacheLocalMedia(data: photo.data, url: attachment.url, conversationID: conversationID)
                        if let pIdx = outbox.optimisticMessages[curIdx].pendingPhotos.firstIndex(where: { $0.id == photo.id }) {
                            outbox.optimisticMessages[curIdx].pendingPhotos[pIdx].uploaded = attachment
                        }
                        outbox.optimisticMessages[curIdx].uploadingPhotoIDs.remove(photo.id)
                        outbox.optimisticMessages[curIdx].failedPhotoIDs.remove(photo.id)
                    } catch {
                        guard token == sendEpoch else { return false }
                        if error is CancellationError || Task.isCancelled || !outbox.optimisticMessages.contains(where: { $0.key == key }) {
                            return false
                        }
                        if let api = error as? APIError, [403, 404].contains(api.status) {
                            await clearOutboxScope(conversationID: conversationID, threadRootID: threadRootID, revision: revision)
                            await revokeConversation(conversationID, reason: .detailForbidden)
                            errors[conversationID] = L("你已无法访问此聊天。", "You no longer have access to this conversation.")
                            await loadConversations()
                            return false
                        }
                        if let curIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) {
                            outbox.optimisticMessages[curIdx].uploadingPhotoIDs.removeAll()
                            outbox.optimisticMessages[curIdx].failedPhotoIDs.insert(photo.id)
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
                guard !Task.isCancelled, token == sendEpoch,
                      let mergeIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else {
                    return false
                }
                let orderedPhotoAttachments = outbox.optimisticMessages[mergeIdx].pendingPhotos.compactMap { uploadedByID[$0.id] ?? $0.uploaded }
                let existingURLs = Set(outbox.optimisticMessages[mergeIdx].draft.attachments.map(\.url))
                let appended = orderedPhotoAttachments.filter { !existingURLs.contains($0.url) }
                outbox.optimisticMessages[mergeIdx].draft.attachments.append(contentsOf: appended)
                outbox.optimisticMessages[mergeIdx].uploadingPhotoIDs.removeAll()
                outbox.optimisticMessages[mergeIdx].failedPhotoIDs.removeAll()
                outbox.syncLegacyPending()
            }

            guard !Task.isCancelled, token == sendEpoch,
                  let prepIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else {
                return false
            }
            let chat = inbox.inspectedConversation?.id == conversationID ? inbox.inspectedConversation : inbox.conversations.first { $0.id == conversationID }
            if outbox.optimisticMessages[prepIdx].draft.requestBody == nil {
                outbox.optimisticMessages[prepIdx].draft = try client.prepareMessage(
                    outbox.optimisticMessages[prepIdx].draft,
                    userID: user.id,
                    participants: chat?.participants ?? []
                )
                outbox.syncLegacyPending()
            }
            let attempt = SendAttempt(conversationID: conversationID, sourceMessageID: nil, draft: outbox.optimisticMessages[prepIdx].draft)
            // Persist immediately on enqueue/upload completion so crashes/reloads never lose queued items.
            do {
                try await persistAttempt(attempt, revision: revision)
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
            return !Task.isCancelled && token == sendEpoch && outbox.optimisticMessages.contains(where: { $0.key == key })
        } catch {
            if error is CancellationError || Task.isCancelled || token != sendEpoch || !outbox.optimisticMessages.contains(where: { $0.key == key }) {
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
              token == sendEpoch else { return }
        outbox.optimisticMessages[initialIdx].state = .sending
        let conversationID = outbox.optimisticMessages[initialIdx].conversationID
        let threadRootID = outbox.optimisticMessages[initialIdx].threadRootMessageID

        guard await scheduleImmediateAttemptPersistence(key: key, token: token).value else {
            return
        }

        do {
            let revision = try await sessionRevision()
            guard token == sendEpoch, let postIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
            let chat = inbox.inspectedConversation?.id == conversationID ? inbox.inspectedConversation : inbox.conversations.first { $0.id == conversationID }
            let cleanupRevision = try await repository?.executionCleanupRevision(conversationID) ?? history.executionCleanupRevisions[conversationID] ?? 0

            // On retry of an already-posted message, verify server state first so we never duplicate work
            // or fail because of a later unrelated card edit. Handle lookup errors locally so we never
            // fall into the outer catch and run a duplicate 8s lookup.
            if outbox.optimisticMessages[postIdx].hasPosted {
                do {
                    if let committed = try await client.lookupMessageAttempt(conversationID, key: key) {
                        guard token == sendEpoch else { return }
                        await convergeOptimistic(key: key, message: committed, cleanupRevision: cleanupRevision)
                        return
                    }
                } catch {
                    guard token == sendEpoch, !(error is CancellationError) else { return }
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

            guard token == sendEpoch, let flushIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
            if outbox.optimisticMessages[flushIdx].isDirectChat && threadRootID == nil && outbox.optimisticMessages[flushIdx].needsCardFlush {
                let saved = await flushDrafts(conversationID)
                guard token == sendEpoch, let afterFlushIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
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
                outbox.optimisticMessages[afterFlushIdx].needsCardFlush = false
            }

            guard token == sendEpoch, let sendIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
            outbox.optimisticMessages[sendIdx].hasPosted = true
            let frozenDraft = outbox.optimisticMessages[sendIdx].draft

            let created = try await client.sendMessage(conversationID, draft: frozenDraft, userID: user.id, participants: chat?.participants ?? [])
            guard token == sendEpoch else { return }
            try await client.session.assertOwner(user.id, revision: revision)
            await convergeOptimistic(key: key, message: created, cleanupRevision: cleanupRevision)
        } catch {
            guard token == sendEpoch, !(error is CancellationError) else { return }
            guard let item = outbox.optimisticMessages.first(where: { $0.key == key }) else { return }
            let revision = (try? await sessionRevision()) ?? -1
            if revision < 0 { return }
            guard (try? await client.session.assertOwner(user.id, revision: revision)) != nil else { return }

            if let api = error as? APIError {
                let detailLower = api.detail.lowercased()

                // 1. Conversation dissolved or DM assistant tightened -> preserve read-only history, clear outbox & drafts.
                if (api.status == 409 && api.code == "conversation_dissolved")
                    || (api.status == 403 && ["agent_private", "agent_project_restricted"].contains(api.code ?? "")) {
                    clearReadOnlyDrafts(for: conversationID)
                    await clearOutboxScope(conversationID: conversationID, threadRootID: nil, revision: revision)
                    errors[conversationID] = api.detail
                    await inspectConversation(conversationID)
                    return
                }

                // 2. Thread root deleted / unavailable -> clear ONLY that thread scope.
                if let threadRootID, api.isThreadUnavailable {
                    await clearOutboxScope(conversationID: conversationID, threadRootID: threadRootID, revision: revision)
                    outbox.unavailableThreadRoots.insert(threadRootID)
                    threadCache.invalidateAccess()
                    threadCache.evictThreadCache(conversationID: conversationID, rootID: threadRootID)
                    if let req = try? await readRequest(), let repository = req.repository, let context = req.context {
                        try? await repository.clearThreadReplies(conversationID, rootID: threadRootID, write: context)
                    }
                    return
                }

                // 3. Explicit revocation (403 non-readonly or 404 conversation_id not found).
                if api.status == 403 || (api.status == 404 && detailLower.contains("conversation_id not found")) {
                    await clearOutboxScope(conversationID: conversationID, threadRootID: nil, revision: revision)
                    await revokeConversation(conversationID, reason: .detailForbidden)
                    errors[conversationID] = api.detail
                    return
                }

                // 4. DM interaction_background_too_large (422) -> retryable, keeps card edits, re-flushes on retry.
                if api.status == 422 && api.code == "interaction_background_too_large" {
                    if let idx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) {
                        outbox.optimisticMessages[idx].needsCardFlush = true
                    }
                    await markOptimisticFailed(key: key, kind: .failedRetryable, message: api.detail, code: api.code, detail: api.detail, token: token)
                    return
                }

                // 5. Idempotency conflict (409) -> verify once before classifying non-retryable.
                if api.status == 409 {
                    if let committed = try? await client.lookupMessageAttempt(conversationID, key: key) {
                        guard token == sendEpoch else { return }
                        let cleanupRev = (try? await repository?.executionCleanupRevision(conversationID)) ?? history.executionCleanupRevisions[conversationID] ?? 0
                        await convergeOptimistic(key: key, message: committed, cleanupRevision: cleanupRev)
                        return
                    }
                    guard token == sendEpoch else { return }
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
                            guard token == sendEpoch else { return }
                            if detail.dissolved_at != nil || detail.can_write == false {
                                clearReadOnlyDrafts(for: conversationID)
                                await clearOutboxScope(conversationID: conversationID, threadRootID: nil, revision: revision)
                                await inspectConversation(conversationID)
                                return
                            }
                        } catch let probe as APIError where [403, 404].contains(probe.status) {
                            guard token == sendEpoch else { return }
                            await clearOutboxScope(conversationID: conversationID, threadRootID: nil, revision: revision)
                            await revokeConversation(conversationID, reason: .detailForbidden)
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
                guard token == sendEpoch else { return }
                let cleanupRev = (try? await repository?.executionCleanupRevision(conversationID)) ?? history.executionCleanupRevisions[conversationID] ?? 0
                await convergeOptimistic(key: key, message: committed, cleanupRevision: cleanupRev)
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
        guard token == sendEpoch, let idx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
        let failureKindStr = kind == .failedNonRetryable ? "non_retryable" : "retryable"
        outbox.optimisticMessages[idx].state = kind
        outbox.optimisticMessages[idx].errorMessage = message
        outbox.optimisticMessages[idx].errorCode = code
        outbox.optimisticMessages[idx].errorDetail = detail
        outbox.optimisticMessages[idx].draft.failureKind = failureKindStr
        outbox.optimisticMessages[idx].draft.lastError = message
        outbox.optimisticMessages[idx].draft.errorCode = code
        let item = outbox.optimisticMessages[idx]
        pipeline.endDirectSend(key, in: item.conversationID, drafts: interactionDrafts)
        errors[item.conversationID] = message
        outbox.syncLegacyPending()
        if persist, let revision = try? await sessionRevision() {
            guard token == sendEpoch, outbox.optimisticMessages.contains(where: { $0.key == key }) else { return }
            let attempt = SendAttempt(conversationID: item.conversationID, sourceMessageID: nil, draft: item.draft)
            if let repository, let context = try? await repository.writeContext() {
                try? await repository.updatePendingFailure(attempt, failureKind: failureKindStr, lastError: message, errorCode: code, write: context)
            } else {
                if let stamp = try? await client.session.reserveSendAttempt(item.conversationID, userID: user.id, revision: revision) {
                    guard token == sendEpoch, outbox.optimisticMessages.contains(where: { $0.key == key }) else { return }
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
        outbox.optimisticMessages.removeAll {
            $0.conversationID == conversationID && (threadRootID == nil || $0.threadRootMessageID == threadRootID)
        }
        outbox.syncLegacyPending()
        for persistTask in inflightPersists {
            _ = await persistTask.value
        }
        if let repository, let context = try? await repository.writeContext() {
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
