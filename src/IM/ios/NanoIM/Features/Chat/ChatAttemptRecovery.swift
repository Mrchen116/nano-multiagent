import Foundation
@MainActor
final class ChatAttemptRecovery {
    private(set) var attemptRestore: Task<Void, Never>?

    func start(_ load: @escaping @MainActor () async -> Void) {
        cancel()
        attemptRestore = Task { await load() }
    }

    func cancel() {
        attemptRestore?.cancel()
        attemptRestore = nil
    }

    /// Handoff files may enumerate attempts in a different order after relaunch.
    func ordered(_ attempts: [SendAttempt]) -> [SendAttempt] {
        attempts.enumerated().sorted { lhs, rhs in
            let lTime = lhs.element.draft.createdAt ?? ""
            let rTime = rhs.element.draft.createdAt ?? ""
            if lTime != rTime { return lTime < rTime }
            return lhs.offset < rhs.offset
        }.map(\.element)
    }
}

extension ChatStore {
    func scheduleAttemptRestore() {
        recovery.start { [weak self] in
            guard let self else { return }
            await self.readRestoredAttempts()
        }
    }

    /// Allows an entry point/test to await the constructor's single asynchronous restore.
    func restoreAttempts() async {
        if let task = recovery.attemptRestore { await task.value }
        else { await readRestoredAttempts() }
    }

    /// Degraded storage still restores frozen requests, off MainActor and through the same
    /// policy/handoff boundary as SQLite. This is never an implicit resend.
    private func readRestoredAttempts() async {
        guard !cleanupBlocked, unpersistedCleanups.isEmpty else { return }
        let token = epoch, revision = projectionRevision, pendingVersion = outbox.pendingRevision
        do {
            let owner = try await sessionRevision()
            let attempts = try await client.session.loadSendAttempts(userID: user.id, revision: owner)
            guard !Task.isCancelled, token == epoch, revision == projectionRevision,
                  pendingVersion == outbox.pendingRevision, repository == nil else { return }
            let orderedAttempts = recovery.ordered(attempts)
            for attempt in orderedAttempts {
                if let source = attempt.sourceMessageID {
                    if outbox.interactionPending[source] == nil { adopt(attempt) }
                } else if !outbox.optimisticMessages.contains(where: { $0.key == attempt.draft.key }) {
                    adopt(attempt)
                }
            }
            outbox.pendingCount = outbox.optimisticMessages.count + outbox.interactionPending.count
        } catch {
            guard token == epoch, revision == projectionRevision, !(error is CancellationError) else { return }
            inbox.listError = error.localizedDescription
        }
    }

    /// A restored attempt becomes a local outbox projection row only; nothing is submitted from here.
    private func adopt(_ attempt: SendAttempt) {
        if let source = attempt.sourceMessageID {
            outbox.interactionPending[source] = attempt
        } else {
            guard !outbox.optimisticMessages.contains(where: { $0.key == attempt.draft.key }) else { return }
            let isNonRetryable = attempt.draft.failureKind == "non_retryable"
            let isDirect = !inbox.isGroupConversation(attempt.conversationID)
            let item = OptimisticMessage(
                conversationID: attempt.conversationID,
                draft: attempt.draft,
                state: isNonRetryable ? .failedNonRetryable : .failedRetryable,
                startedAt: Date(timeIntervalSince1970: 0),
                hasPosted: true,
                needsCardFlush: attempt.draft.errorCode == "interaction_draft_save_failed"
                    || attempt.draft.errorCode == "interaction_background_too_large",
                isDirectChat: isDirect,
                errorMessage: attempt.draft.lastError ?? (isNonRetryable ? nil : unconfirmedText),
                errorCode: attempt.draft.errorCode,
                errorDetail: nil
            )
            outbox.append(item)
        }
    }

    /// Rebuild the pending projection from the store: the count shown at launch and the rows
    /// that can be reconciled are the same durable source.
    /// The read seam pins continuation interleavings in tests; production always reads the
    /// repository. Local mutations after that snapshot invalidate it even without a new sync.
    func reloadPending(read: @Sendable (ChatRepository) async throws -> [SendAttempt] = { try await $0.pendingAttempts() }) async {
        let pendingVersion = outbox.pendingRevision
        guard let request = try? await readRequest(), let repository = request.repository else { return }
        do {
            let attempts = try await read(repository)
            guard await isCurrent(request), pendingVersion == outbox.pendingRevision else { return }
            // Preserve both in-flight sends and unpersisted Phase 1 photo failures (requestBody == nil).
            let retainedKeys = Set(outbox.optimisticMessages.filter {
                $0.state.isInFlight || (!$0.pendingPhotos.isEmpty && $0.draft.requestBody == nil)
            }.map(\.key))
            outbox.optimisticMessages.removeAll { !retainedKeys.contains($0.key) }
            outbox.interactionPending = [:]
            for attempt in attempts { adopt(attempt) }
            outbox.syncLegacyPending()
            outbox.pendingCount = outbox.optimisticMessages.count + outbox.interactionPending.count
        } catch {
            guard await isCurrent(request), !(error is CancellationError) else { return }
            // Preserve unresolved memory while its handoff cannot be imported; an empty DB
            // result is not permission to discard a frozen request that is still on disk.
            inbox.listError = error.localizedDescription
        }
    }

    func interactionAttempt(_ id: String, sourceMessageID: String) -> PendingSend? {
        outbox.interactionPending[sourceMessageID].flatMap { $0.conversationID == id ? $0.draft : nil }
    }

    func submitInteraction(_ id: String, input: InteractionReplyInput, key: String) async throws -> ChatMessage {
        await recovery.attemptRestore?.value
        try requireWritable(id)
        let token = sendEpoch
        guard await flushDrafts(id) else { throw APIError(status: 0, detail: errors[id] ?? "Draft not saved") }
        guard token == sendEpoch else { throw CancellationError() }
        let source = input.source_message_id
        guard outbox.interactionPending[source] == nil, !outbox.interactionSending.contains(source) else {
            throw APIError(status: 0, detail: unconfirmedText)
        }
        outbox.interactionSending.insert(source)
        defer { if token == sendEpoch { outbox.interactionSending.remove(source) } }
        let revision = try await sessionRevision()
        guard token == sendEpoch else { throw CancellationError() }
        try requireWritable(id)
        let draft = try client.prepareMessage(PendingSend(key: key, content: "", attachments: []), userID: user.id, interaction: input)
        let attempt = SendAttempt(conversationID: id, sourceMessageID: source, draft: draft)
        try await persistAttempt(attempt, revision: revision)
        guard token == sendEpoch else { throw CancellationError() }
        outbox.interactionPending[source] = attempt
        guard let message = try await resolveAttempt(attempt, lookup: false, resend: true) else { throw APIError(status: 0, detail: unconfirmedText) }
        return message
    }

    func retryInteraction(_ id: String, sourceMessageID: String) async throws -> ChatMessage {
        try requireWritable(id)
        guard let attempt = outbox.interactionPending[sourceMessageID], attempt.conversationID == id, !outbox.interactionSending.contains(sourceMessageID) else { throw CancellationError() }
        outbox.interactionSending.insert(sourceMessageID)
        defer { outbox.interactionSending.remove(sourceMessageID) }
        guard let message = try await resolveAttempt(attempt, lookup: true, resend: true) else { throw APIError(status: 0, detail: unconfirmedText) }
        return message
    }

    /// Reopening queries durable attempts read-only without ever auto-POSTing new work.
    func recoverPending(_ id: String? = nil) async {
        await recovery.attemptRestore?.value
        if repository != nil { await reloadPending() }
        let token = sendEpoch
        let ordinaryTargets = outbox.optimisticMessages.filter {
            (id == nil || $0.conversationID == id)
                && $0.state != .failedNonRetryable
                && !$0.state.isInFlight
                && ($0.hasPosted || $0.draft.requestBody != nil)
        }
        for item in ordinaryTargets {
            guard token == sendEpoch,
                  !access.revokedChats.contains(item.conversationID),
                  !access.checkingAccess.contains(item.conversationID) else { continue }
            guard let idx = outbox.optimisticMessages.firstIndex(where: { $0.key == item.key }) else { continue }
            outbox.optimisticMessages[idx].state = .recovering
            do {
                if let committed = try await client.lookupMessageAttempt(item.conversationID, key: item.key) {
                    guard token == sendEpoch else { return }
                    let cleanupRev = (try? await repository?.executionCleanupRevision(item.conversationID)) ?? history.executionCleanupRevisions[item.conversationID] ?? 0
                    await convergeOptimistic(key: item.key, message: committed, cleanupRevision: cleanupRev)
                } else if let curIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == item.key }) {
                    outbox.optimisticMessages[curIdx].state = .failedRetryable
                    if outbox.optimisticMessages[curIdx].errorMessage == nil {
                        outbox.optimisticMessages[curIdx].errorMessage = unconfirmedText
                    }
                    errors[item.conversationID] = outbox.optimisticMessages[curIdx].errorMessage
                    outbox.syncLegacyPending()
                }
            } catch {
                if let curIdx = outbox.optimisticMessages.firstIndex(where: { $0.key == item.key }) {
                    outbox.optimisticMessages[curIdx].state = .failedRetryable
                    if outbox.optimisticMessages[curIdx].errorMessage == nil {
                        outbox.optimisticMessages[curIdx].errorMessage = unconfirmedText
                    }
                    errors[item.conversationID] = outbox.optimisticMessages[curIdx].errorMessage
                    outbox.syncLegacyPending()
                }
            }
        }
        let cards = outbox.interactionPending.values.filter { id == nil || $0.conversationID == id }
        for attempt in cards {
            guard !access.revokedChats.contains(attempt.conversationID), !access.checkingAccess.contains(attempt.conversationID) else { continue }
            guard let source = attempt.sourceMessageID, !outbox.interactionSending.contains(source) else { continue }
            outbox.interactionSending.insert(source)
            _ = try? await resolveAttempt(attempt, lookup: true, resend: false)
            outbox.interactionSending.remove(source)
        }
    }

    var unconfirmedText: String { L("发送结果尚未确认。重试会核对同一条消息。", "Delivery is unconfirmed. Retry checks the same message.") }

    func isCurrent(_ attempt: SendAttempt, token: UUID) -> Bool {
        guard token == sendEpoch, !access.revokedChats.contains(attempt.conversationID), !access.checkingAccess.contains(attempt.conversationID) else { return false }
        if let source = attempt.sourceMessageID { return interactionAttempt(attempt.conversationID, sourceMessageID: source)?.key == attempt.draft.key }
        return outbox.pending[attempt.conversationID]?.key == attempt.draft.key
    }

    private func resolveAttempt(_ attempt: SendAttempt, lookup: Bool, resend: Bool) async throws -> ChatMessage? {
        let token = sendEpoch, revision = try await sessionRevision()
        let id = attempt.conversationID
        // A sparse send acknowledgement has no page revision. Pin its qualification before
        // provider IO, not when appendSent receives a potentially pre-cleanup payload.
        let cleanupRevision = try await repository?.executionCleanupRevision(id) ?? history.executionCleanupRevisions[id] ?? 0
        let lookupKey = attempt.sourceMessageID == nil ? attempt.draft.key : "interaction:\(user.id):\(attempt.draft.key)"
        do {
            try await client.session.assertOwner(user.id, revision: revision)
            var message: ChatMessage?
            if lookup { message = try await client.lookupMessageAttempt(id, key: lookupKey) }
            guard isCurrent(attempt, token: token) else { throw CancellationError() }
            if message == nil, resend {
                do { message = try await client.sendMessage(id, draft: attempt.draft, userID: user.id) }
                catch let conflict as APIError where conflict.status == 409 {
                    // A conflict may be a lost acknowledgement; only the sender's receipt resolves it.
                    message = try await client.lookupMessageAttempt(id, key: lookupKey)
                    if message == nil { throw conflict }
                }
            }
            try await client.session.assertOwner(user.id, revision: revision)
            guard isCurrent(attempt, token: token) else { throw CancellationError() }
            guard let message else { errors[id] = unconfirmedText; return nil }
            try await removeAttempt(attempt, revision: revision)
            guard isCurrent(attempt, token: token) else { throw CancellationError() }
            await appendSent(message, cleanupRevision: cleanupRevision)
            if let source = attempt.sourceMessageID { outbox.interactionPending[source] = nil }
            else {
                outbox.pending[id] = nil
                if composer.drafts[id] == attempt.draft.content, composer.replies[id] == attempt.draft.reply {
                    composer.replies[id] = nil
                    setDraft(id, "")
                } else if composer.drafts[id] == nil {
                    composer.drafts[id] = ""
                }
                let sentIDs = Set(attempt.draft.attachments.map(\.id))
                uploads.attachments[id]?.removeAll { sentIDs.contains($0.id) }
            }
            errors[id] = nil
            return message
        } catch {
            guard isCurrent(attempt, token: token), !(error is CancellationError) else { throw CancellationError() }
            try await client.session.assertOwner(user.id, revision: revision)
            if let api = error as? APIError, (400..<500).contains(api.status), ![408, 429].contains(api.status) {
                // A rejected background leaves the original text available for a new send.
                let restoreDraft = (api.code == "interaction_background_too_large" || attempt.draft.reply != nil) && attempt.sourceMessageID == nil
                    && composer.drafts[id] == nil
                try await removeAttempt(attempt, revision: revision, restoreDraft: restoreDraft)
                guard isCurrent(attempt, token: token) else { throw CancellationError() }
                if let source = attempt.sourceMessageID { outbox.interactionPending[source] = nil }
                else {
                    outbox.pending[id] = nil
                    if restoreDraft, composer.drafts[id] == nil {
                        composer.replies[id] = attempt.draft.reply
                        composer.drafts[id] = attempt.draft.content
                    }
                }
                if api.status == 404, attempt.draft.reply != nil {
                    // A deleted quote can be missing while its conversation remains writable.
                    await inspectConversation(id)
                } else if [403, 404].contains(api.status) { await revokeConversation(id, reason: .detailForbidden) }
                errors[id] = api.detail
                throw api
            }
            errors[id] = unconfirmedText
            throw APIError(status: 0, detail: unconfirmedText)
        }
    }

    func persistAttempt(_ attempt: SendAttempt, revision: Int) async throws {
        let token = sendEpoch, projection = projectionRevision
        let currentRepository = repository
        if let currentRepository {
            // The pending transaction consumes composer text, so it belongs to the same
            // chain as every draft writer, not merely to the repository's SQLite queue.
            // Freeze the request before waiting; newer composer edits remain separate.
            await flushDrafts()
            let task = composer.enqueuePending { [weak self] in
                guard let self, token == self.sendEpoch, projection == self.projectionRevision,
                      currentRepository === self.repository else { throw CancellationError() }
                if attempt.sourceMessageID == nil {
                    guard self.outbox.optimisticMessages.contains(where: { $0.key == attempt.draft.key }) else {
                        throw CancellationError()
                    }
                }
                try await self.client.session.assertOwner(self.user.id, revision: revision)
                let context = try await currentRepository.writeContext()
                guard token == self.sendEpoch, projection == self.projectionRevision,
                      currentRepository === self.repository else { throw CancellationError() }
                if attempt.sourceMessageID == nil {
                    guard self.outbox.optimisticMessages.contains(where: { $0.key == attempt.draft.key }) else {
                        throw CancellationError()
                    }
                }
                try self.requireWritable(attempt.conversationID)
                try await currentRepository.upsertPending(attempt, write: context)
                guard token == self.sendEpoch, projection == self.projectionRevision else { throw CancellationError() }
                try self.requireWritable(attempt.conversationID)
            }
            try await task.value
        } else {
            let stamp = try await client.session.reserveSendAttempt(attempt.conversationID, userID: user.id, revision: revision)
            guard token == sendEpoch, projection == projectionRevision else { throw CancellationError() }
            if attempt.sourceMessageID == nil {
                guard outbox.optimisticMessages.contains(where: { $0.key == attempt.draft.key }) else {
                    throw CancellationError()
                }
            }
            try requireWritable(attempt.conversationID)
            // A cleanup between this UI check and the file write invalidates the captured
            // stamp under the shared lock. It cannot relabel this old request as a new one.
            try await client.session.saveSendAttempt(attempt, stamp: stamp, userID: user.id, revision: revision)
            guard token == sendEpoch, projection == projectionRevision else { throw CancellationError() }
            try requireWritable(attempt.conversationID)
        }
    }

    func removeAttempt(_ attempt: SendAttempt, revision: Int, restoreDraft: Bool = false) async throws {
        if let repository {
            try await client.session.assertOwner(user.id, revision: revision)
            let context = try await repository.writeContext()
            try await repository.removePending(attempt, restoreDraft: restoreDraft, write: context)
        } else {
            try await client.session.removeSendAttempt(attempt, userID: user.id, revision: revision)
        }
    }
}
