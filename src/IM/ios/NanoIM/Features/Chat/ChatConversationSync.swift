import Foundation
import Observation

@MainActor @Observable
final class ChatConversationSync {
    var conversations: [Conversation] = []
    var inspectedConversation: Conversation?

    /// Content phase: whether anything can be shown. Independent of the connection.
    var listPhase: ChatListPhase = .loadingFirst

    // Replacing the shared business notice also retires the old preference/read-all retry. A late
    // successful action must never clear a newer draft/storage/Mute failure with the same text.
    var listError: String? { didSet { failedPreference = nil; failedReadAllID = nil } }
    struct PreferenceOperation {
        let id: String
        let key: String
        let value: Bool
        var scope: String { "\(id):\(key)" }
    }
    @ObservationIgnored var failedPreference: PreferenceOperation?
    @ObservationIgnored var failedReadAllID: String?
    @ObservationIgnored var preferenceOwners: [String: UUID] = [:]

    /// Permanent facts survive list churn/degraded storage, but never an owner reset.
    private var knownDeletedActorIDs: Set<String> = []

    func isGroupConversation(_ id: String) -> Bool {
        let chat = inspectedConversation?.id == id ? inspectedConversation : conversations.first { $0.id == id }
        return chat?.type == "group"
    }

    func reset() {
        conversations = []
        inspectedConversation = nil
        knownDeletedActorIDs = []
        listPhase = .loadingFirst
        listError = nil
        preferenceOwners = [:]
    }

    /// Actor deletion is permanent across conversations, including degraded network projections.
    func normalizingDeletedActors(_ values: [Conversation], including extra: [Conversation] = []) -> [Conversation] {
        knownDeletedActorIDs.formUnion((conversations + [inspectedConversation].compactMap { $0 } + values + extra)
            .flatMap(\.participants).filter { $0.is_deleted == true }.map(\.id))
        func normalized(_ value: Conversation) -> Conversation {
            var value = value
            value.participants = value.participants.map { actor in
                var actor = actor
                if knownDeletedActorIDs.contains(actor.id) { actor.is_deleted = true }
                return actor
            }
            return value
        }
        // A list can learn a deletion in another chat while its stale detail remains open.
        if let inspectedConversation {
            let updated = normalized(inspectedConversation)
            if updated != inspectedConversation { self.inspectedConversation = updated }
        }
        return values.map(normalized)
    }
}

extension ChatStore {
    /// Writes the authoritative snapshot, then projects it. Only a successful full sync may
    /// conclude that a conversation disappeared with it.
    func applySnapshot(_ sync: SyncSnapshot, request: ReadRequest, deferSelectedDetail: Bool = false) async throws {
        guard await isCurrent(request) else { throw CancellationError() }
        guard let repository = request.repository, let context = request.context else {
            projectionRevision = UUID()
            for (id, revision) in sync.execution_cleanup_revisions ?? [:] { observeExecutionCleanup(id, revision: revision) }
            await reconcileNetwork(sync.items, deferSelectedDetail: deferSelectedDetail)
            guard request.epoch == epoch, request.discardRevision == discardReadRevision else { throw CancellationError() }
            lastFullAt = ISO8601DateFormatter().string(from: transport.continuityTiming.now())
            return
        }
        let privateDraftIDs = await privateDraftConversationIDs()
        guard await isCurrent(request) else { throw CancellationError() }
        do {
            let result = try await repository.applySnapshot(sync.items, maxEventID: sync.max_event_id,
                                                            snapshotSeq: context.snapshotSeq + 1,
                                                            executionCleanupRevisions: sync.execution_cleanup_revisions ?? [:],
                                                            privateDraftIDs: privateDraftIDs, write: context)
            guard request.epoch == epoch, request.discardRevision == discardReadRevision, self.repository === repository else { throw CancellationError() }
            guard result.conversations.allSatisfy({ ($0.execution_cleanup_revision ?? 0) >= (history.executionCleanupRevisions[$0.id] ?? 0) }) else { throw CancellationError() }
            projectionRevision = UUID()
            for chat in result.conversations { observeExecutionCleanup(chat.id, revision: chat.execution_cleanup_revision ?? 0) }
            for (id, revision) in sync.execution_cleanup_revisions ?? [:] { observeExecutionCleanup(id, revision: revision) }
            inbox.conversations = inbox.normalizingDeletedActors(result.conversations)
            threadCache.pruneIneligibleThreadCaches(for: inbox.conversations, userID: user.id)
            access.revokedChats.subtract(Set(result.conversations.map(\.id)))
            outbox.pendingCount = result.pendingCount
            lastFullAt = (try? await repository.connectionSeed())?.lastFullAt ?? lastFullAt
            for id in result.revoked {
                clearConversationState(id)
                access.revokedChats.insert(id)
            }
            // The SQLite transaction may have already recorded the revocation on a previous
            // launch. Clean up a still-present card ledger even for a known tombstone.
            let revokedDraftIDs = privateDraftIDs.subtracting(sync.items.map(\.id)).union(result.revoked)
            for id in revokedDraftIDs { interactionDrafts.remove(id) }
            for id in revokedDraftIDs {
                await eraseDraftLedger(id)
                guard request.epoch == epoch else { throw CancellationError() }
            }
            for chat in result.conversations where chat.can_write == false || chat.dissolved_at != nil {
                clearReadOnlyDrafts(for: chat.id)
                await discardConversationAttempts(chat.id)
            }
            guard request.epoch == epoch, request.discardRevision == discardReadRevision, self.repository === repository else { throw CancellationError() }
            if let selectedID, !result.conversations.contains(where: { $0.id == selectedID }) {
                if !deferSelectedDetail { await inspectConversation(selectedID) }
            } else { inbox.inspectedConversation = nil }
            guard request.epoch == epoch, request.discardRevision == discardReadRevision, self.repository === repository else { throw CancellationError() }
            access.revokedChats.formUnion(access.checkingAccess.subtracting(Set(result.conversations.map(\.id))))
            access.revokedChats.formUnion(result.revoked)
            access.checkingAccess = []
            inbox.listPhase = result.conversations.isEmpty && outbox.pendingCount == 0 ? .empty : (result.conversations.isEmpty ? .loadingFirst : .loaded)
        } catch {
            guard request.epoch == epoch, request.discardRevision == discardReadRevision,
                  request.repository === self.repository, (error as? ChatRepositoryError) != .staleWrite,
                  !(error is CancellationError) else { throw CancellationError() }
            if let cleanup = error as? ChatCleanupFailure { handleCleanupFailure(cleanup) }
            if inbox.listPhase == .loadingFirst { inbox.listPhase = .failed }
            recordReadFailure(.list, error: error, request: request)
            throw error
        }
    }

    /// Pure-network fallback used while the partition cannot be opened (design D3 degraded).
    private func reconcileNetwork(_ values: [Conversation], deferSelectedDetail: Bool = false) async {
        let values = inbox.normalizingDeletedActors(values)
        let token = epoch, discardRevision = discardReadRevision
        let privateDraftIDs = await privateDraftConversationIDs()
        guard token == epoch, discardRevision == discardReadRevision else { return }
        for chat in values { observeExecutionCleanup(chat.id, revision: chat.execution_cleanup_revision ?? 0) }
        let selectedOutsideList = selectedID.flatMap { id in values.contains(where: { $0.id == id }) ? nil : id }
        let pendingDetail = selectedOutsideList.flatMap { id in
            deferSelectedDetail || access.checkingAccess.contains(id) ? id : nil
        }
        if let id = selectedOutsideList, pendingDetail == nil { await inspectConversation(id) }
        else { inbox.inspectedConversation = nil }
        var allowed = Set(values.map(\.id))
        if let detail = inbox.inspectedConversation { allowed.insert(detail.id) }
        if let pendingDetail {
            // The joined list cannot decide a visitor's access. Hide its old projection
            // until the detail read resolves authority after the socket starts.
            allowed.insert(pendingDetail)
            access.checkingAccess.insert(pendingDetail)
        }
        access.revokedChats.formUnion(access.checkingAccess.subtracting(allowed))
        access.revokedChats.subtract(allowed)
        let optimisticConversationIDs = Set(outbox.optimisticMessages.map(\.conversationID))
        let cachedThreadConversationIDs = threadCache.conversationIDs
        for id in Set(history.timelines.keys).union(uploads.uploadDrafts.keys).union(uploads.draftPhotos.keys).union(optimisticConversationIDs).union(cachedThreadConversationIDs).union(access.checkingAccess).union(outbox.pending.keys).union(outbox.interactionPending.values.map(\.conversationID)).union(privateDraftIDs) where !allowed.contains(id) {
            // A degraded partition still has old JSON/handoff qualification to revoke.
            await revokeConversation(id, reason: .snapshotAbsent)
        }
        for chat in values where chat.can_write == false || chat.dissolved_at != nil {
            clearReadOnlyDrafts(for: chat.id)
            await discardConversationAttempts(chat.id)
        }
        guard token == epoch, discardRevision == discardReadRevision else { return }
        access.checkingAccess = Set([pendingDetail].compactMap { $0 })
        inbox.conversations = values
        threadCache.pruneIneligibleThreadCaches(for: inbox.conversations, userID: user.id)
        inbox.listPhase = values.isEmpty ? .empty : .loaded
    }

    /// Applies an explicit user preference; reads do not consume a failed business operation.
    func updateConversationPreference(_ id: String, key: String, value: Bool) async {
        let operation = ChatConversationSync.PreferenceOperation(id: id, key: key, value: value)
        let owner = UUID(), token = epoch
        inbox.preferenceOwners[operation.scope] = owner
        do {
            let _: Conversation = try await client.send("/im/v1/conversations/\(id.pathComponent)", method: "PATCH", body: [key: value])
            guard token == epoch, inbox.preferenceOwners[operation.scope] == owner, !Task.isCancelled else { return }
            if inbox.failedPreference?.scope == operation.scope { inbox.listError = nil }
            await loadConversations()
        } catch {
            guard token == epoch, inbox.preferenceOwners[operation.scope] == owner,
                  !Task.isCancelled, !(error is CancellationError) else { return }
            inbox.listError = error.localizedDescription
            inbox.failedPreference = operation
        }
    }

    /// The notice retries its actual failed action, not an unrelated successful GET.
    func retryListError() async {
        if let failedReadAllID = inbox.failedReadAllID {
            await markConversationAllRead(failedReadAllID)
        } else if let failedPreference = inbox.failedPreference {
            await updateConversationPreference(failedPreference.id, key: failedPreference.key, value: failedPreference.value)
        } else { await loadConversations() }
    }

    func loadConversations() async {
        guard let request = try? await readRequest() else { return }
        do {
            let page: ItemsPage<Conversation> = try await client.get("/im/v1/conversations")
            guard await isCurrent(request) else { return }
            guard try await applyConversationList(page.items, request: request),
                  request.epoch == epoch, request.discardRevision == discardReadRevision else { return }
            readSucceeded(.list, request: request)
        } catch {
            guard await isCurrent(request), !(error is CancellationError) else { return }
            if inbox.listPhase == .loadingFirst { inbox.listPhase = .failed }
            recordReadFailure(.list, error: error, request: request)
        }
    }

    /// A conversation page is not authority for absence: it may add rows, never revoke them.
    /// Without a partition there is nothing durable to keep, so the page uses the same
    /// pure-network reconcile a degraded launch uses (it inspects the open conversation and
    /// drops rows the server no longer lists).
    private func applyConversationList(_ items: [Conversation], request: ReadRequest) async throws -> Bool {
        guard let repository = request.repository, let context = request.context else {
            await reconcileNetwork(items)
            return request.epoch == epoch && request.discardRevision == discardReadRevision
        }
        let values: [Conversation]
        do { values = try await repository.applyConversationList(items, write: context) }
        catch {
            guard request.epoch == epoch, request.repository === self.repository else { throw CancellationError() }
            if let cleanup = error as? ChatCleanupFailure { handleCleanupFailure(cleanup) }
            throw error
        }
        guard await isCurrent(request) else { return false }
        guard values.allSatisfy({ ($0.execution_cleanup_revision ?? 0) >= (history.executionCleanupRevisions[$0.id] ?? 0) }) else { throw CancellationError() }
        for chat in values {
            observeExecutionCleanup(chat.id, revision: chat.execution_cleanup_revision ?? 0)
            if chat.can_write == false || chat.dissolved_at != nil {
                clearReadOnlyDrafts(for: chat.id)
            }
        }
        inbox.conversations = inbox.normalizingDeletedActors(values)
        threadCache.pruneIneligibleThreadCaches(for: inbox.conversations, userID: user.id)
        inbox.listPhase = values.isEmpty && outbox.pendingCount == 0 ? .empty : (values.isEmpty ? .loadingFirst : .loaded)
        return true
    }

    func inspectConversation(_ id: String) async { _ = await confirmConversation(id) }

    func confirmConversation(_ id: String) async -> Bool {
        guard let request = try? await readRequest() else { return false }
        do {
            let loaded: Conversation = try await client.get("/im/v1/conversations/\(id.pathComponent)")
            guard await isCurrent(request) else { return false }
            let value = try await persistConversation(loaded, request: request)
            guard await isCurrent(request) else { return false }
            inbox.inspectedConversation = value; access.allow(id)
            if value.can_write == false || value.dissolved_at != nil {
                clearReadOnlyDrafts(for: value.id)
            }
            readSucceeded(.detail(id), request: request); readSucceeded(.access(id), request: request)
            return true
        } catch {
            guard await isCurrent(request), !(error is CancellationError), (error as? ChatRepositoryError) != .staleWrite else { return false }
            if [403, 404].contains((error as? APIError)?.status ?? 0) {
                await revokeConversation(id, reason: .detailForbidden)
                access.revokedChats.insert(id)
                inbox.conversations.removeAll { $0.id == id }
            } else {
                recordReadFailure(.detail(id), error: error, request: request)
            }
            return false
        }
    }

    @discardableResult
    func persistConversation(_ value: Conversation, request: ReadRequest) async throws -> Conversation {
        var projection = value
        if let repository = request.repository, let context = request.context {
            do { projection = try await repository.applyConversation(value, members: value.participants, write: context) }
            catch {
                guard request.epoch == epoch, request.repository === self.repository else { throw CancellationError() }
                if let cleanup = error as? ChatCleanupFailure { handleCleanupFailure(cleanup) }
                throw error
            }
        }
        guard await isCurrent(request) else { throw CancellationError() }
        guard (projection.execution_cleanup_revision ?? 0) >= (history.executionCleanupRevisions[projection.id] ?? 0) else { throw CancellationError() }
        observeExecutionCleanup(projection.id, revision: projection.execution_cleanup_revision ?? 0)
        projection = inbox.normalizingDeletedActors([projection])[0]
        // Visible messages can return identical conversation metadata on each read.
        // Publish one normalized projection only when it changes.
        var updated = inbox.conversations
        if let index = updated.firstIndex(where: { $0.id == projection.id }) { updated[index] = projection }
        updated = inbox.normalizingDeletedActors(updated, including: [projection])
        if updated != inbox.conversations { inbox.conversations = updated }
        threadCache.pruneIneligibleThreadCaches(for: [projection], userID: user.id)
        if projection.can_write == false || projection.dissolved_at != nil {
            clearReadOnlyDrafts(for: projection.id)
        }
        return projection
    }
}
