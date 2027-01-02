import Foundation
import Observation

@MainActor @Observable
final class ChatConversationSync {
    fileprivate(set) var conversations: [Conversation] = []
    fileprivate(set) var inspectedConversation: Conversation?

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
    @ObservationIgnored fileprivate var failedPreference: PreferenceOperation?
    @ObservationIgnored var failedReadAllID: String?
    @ObservationIgnored fileprivate var preferenceOwners: [String: UUID] = [:]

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

    func projectList(_ values: [Conversation]) {
        conversations = normalizingDeletedActors(values)
    }

    func showDetail(_ value: Conversation?) {
        inspectedConversation = value
    }

    func isHiddenMemoryOnly(_ id: String) -> Bool {
        !conversations.contains(where: { $0.id == id })
            && inspectedConversation?.id == id
            && inspectedConversation?.is_hidden == true
    }

    func setInspectedHidden(_ hidden: Bool, for id: String) {
        guard inspectedConversation?.id == id else { return }
        inspectedConversation?.is_hidden = hidden
        if hidden {
            inspectedConversation?.is_pinned = false
            inspectedConversation?.unread_count = 0
            inspectedConversation?.main_unread_count = 0
            inspectedConversation?.unread_thread_count = 0
        }
    }

    func remove(_ id: String) {
        conversations.removeAll { $0.id == id }
        if inspectedConversation?.id == id { inspectedConversation = nil }
    }

    func updateProfile(_ uid: String, name nextName: String?, avatar nextAvatar: String?, hasAvatar hasAvatarKey: Bool) {
        conversations = conversations.map { item in
            var copy = item
            copy.participants = copy.participants.map { actor in
                guard actor.type == "user", (actor.user_id ?? actor.id) == uid else { return actor }
                var next = actor
                if let nextName { next.display_name = nextName }
                if hasAvatarKey { next.avatar_version = nextAvatar }
                return next
            }
            return copy
        }
    }

    func rename(_ id: String, to title: String) -> Conversation? {
        if inspectedConversation?.id == id { inspectedConversation?.title = title }
        guard let index = conversations.firstIndex(where: { $0.id == id }) else { return nil }
        conversations[index].title = title
        return conversations[index]
    }

    func applyReadOrPreference(_ data: JSONValue, in chat: String) -> Conversation? {
        guard let index = conversations.firstIndex(where: { $0.id == chat }) else { return nil }
        if let unread = data["unread_count"].intValue { conversations[index].unread_count = max(0, unread) }
        if let mainUnread = data["main_unread_count"].intValue { conversations[index].main_unread_count = max(0, mainUnread) }
        if let threadUnread = data["unread_thread_count"].intValue { conversations[index].unread_thread_count = max(0, threadUnread) }
        if let muted = data["is_muted"].boolValue { conversations[index].is_muted = muted }
        if let pinned = data["is_pinned"].boolValue { conversations[index].is_pinned = pinned }
        return conversations[index]
    }

    func recordUnread(_ count: Int, at index: Int) {
        conversations[index].unread_count = max(0, count)
    }
}

@MainActor
protocol ChatConversationSession: ChatReadSession {
    var selectedID: String? { get set }
    var banner: ChatBanner? { get set }
    func loadChat(_ id: String, older: Bool) async
    func loadLocalTimeline(_ id: String) async
    func fullSyncSucceeded(_ request: ChatStore.ReadRequest)
    var discardReadRevision: UUID { get }
    var lastFullAt: String? { get set }
    func advanceProjection()
    @discardableResult func observeExecutionCleanup(_ id: String, revision: Int) -> Bool
    func privateDraftConversationIDs() async -> Set<String>
    func eraseDraftLedger(_ id: String) async
    func discardConversationAttempts(_ id: String) async
    func clearReadOnlyDrafts(for id: String)
    func clearConversationState(_ id: String)
    func handleCleanupFailure(_ failure: ChatCleanupFailure)
    var readStatus: ChatReadSubmission { get }
    func readSucceeded(_ scope: ChatReadScope, request: ChatStore.ReadRequest?)
    func recordReadFailure(_ scope: ChatReadScope, error: Error, request: ChatStore.ReadRequest)
}

/// Normal list reads and detail reads do not carry a full snapshot's authority.
@MainActor
struct ChatConversationUpdates {
    let session: any ChatConversationSession
    let client: IMClient
    let user: AuthUser
    let inbox: ChatConversationSync
    let access: ChatAccessRecovery
    let history: ChatTimelineReader
    let threadCache: ChatThreadCache
    let uploads: ChatAttachmentUploads
    let outbox: ChatOutbox
    let interactionDrafts: InteractionDraftCoordinator
    let transport: ChatConnectionCoordinator

    /// Writes the authoritative snapshot, then projects it. Only a successful full sync may
    /// conclude that a conversation disappeared with it.
    func applySnapshot(_ sync: SyncSnapshot, request: ChatStore.ReadRequest, deferSelectedDetail: Bool = false) async throws {
        guard await session.isCurrent(request) else { throw CancellationError() }
        guard let repository = request.repository, let context = request.context else {
            session.advanceProjection()
            for (id, revision) in sync.execution_cleanup_revisions ?? [:] { session.observeExecutionCleanup(id, revision: revision) }
            await reconcileNetwork(sync.items, deferSelectedDetail: deferSelectedDetail)
            guard request.epoch == session.epoch, request.discardRevision == session.discardReadRevision else { throw CancellationError() }
            session.lastFullAt = ISO8601DateFormatter().string(from: transport.continuityTiming.now())
            return
        }
        let privateDraftIDs = await session.privateDraftConversationIDs()
        guard await session.isCurrent(request) else { throw CancellationError() }
        do {
            let result = try await repository.applySnapshot(sync.items, maxEventID: sync.max_event_id,
                                                            snapshotSeq: context.snapshotSeq + 1,
                                                            executionCleanupRevisions: sync.execution_cleanup_revisions ?? [:],
                                                            privateDraftIDs: privateDraftIDs, write: context)
            guard request.epoch == session.epoch, request.discardRevision == session.discardReadRevision, session.repository === repository else { throw CancellationError() }
            guard result.conversations.allSatisfy({ ($0.execution_cleanup_revision ?? 0) >= (history.executionCleanupRevisions[$0.id] ?? 0) }) else { throw CancellationError() }
            session.advanceProjection()
            for chat in result.conversations { session.observeExecutionCleanup(chat.id, revision: chat.execution_cleanup_revision ?? 0) }
            for (id, revision) in sync.execution_cleanup_revisions ?? [:] { session.observeExecutionCleanup(id, revision: revision) }
            inbox.conversations = inbox.normalizingDeletedActors(result.conversations)
            threadCache.pruneIneligibleThreadCaches(for: inbox.conversations, userID: user.id)
            let members = Set(result.conversations.map(\.id))
            access.admitMembers(members)
            outbox.pendingCount = result.pendingCount
            session.lastFullAt = (try? await repository.connectionSeed())?.lastFullAt ?? session.lastFullAt
            for id in result.revoked {
                session.clearConversationState(id)
                access.deny(id)
            }
            // The SQLite transaction may have already recorded the revocation on a previous
            // launch. Clean up a still-present card ledger even for a known tombstone.
            let revokedDraftIDs = privateDraftIDs.subtracting(sync.items.map(\.id)).union(result.revoked)
            for id in revokedDraftIDs { interactionDrafts.remove(id) }
            for id in revokedDraftIDs {
                await session.eraseDraftLedger(id)
                guard request.epoch == session.epoch else { throw CancellationError() }
            }
            for chat in result.conversations where chat.can_write == false || chat.dissolved_at != nil {
                session.clearReadOnlyDrafts(for: chat.id)
                await session.discardConversationAttempts(chat.id)
            }
            guard request.epoch == session.epoch, request.discardRevision == session.discardReadRevision, session.repository === repository else { throw CancellationError() }
            if let selectedID = session.selectedID, !result.conversations.contains(where: { $0.id == selectedID }) {
                if !deferSelectedDetail { await inspectConversation(selectedID) }
            } else { inbox.inspectedConversation = nil }
            guard request.epoch == session.epoch, request.discardRevision == session.discardReadRevision, session.repository === repository else { throw CancellationError() }
            access.finishSnapshot(members: members, revoked: Set(result.revoked))
            inbox.listPhase = result.conversations.isEmpty && outbox.pendingCount == 0 ? .empty : (result.conversations.isEmpty ? .loadingFirst : .loaded)
        } catch {
            guard request.epoch == session.epoch, request.discardRevision == session.discardReadRevision,
                  request.repository === session.repository, (error as? ChatRepositoryError) != .staleWrite,
                  !(error is CancellationError) else { throw CancellationError() }
            if let cleanup = error as? ChatCleanupFailure { session.handleCleanupFailure(cleanup) }
            if inbox.listPhase == .loadingFirst { inbox.listPhase = .failed }
            session.recordReadFailure(.list, error: error, request: request)
            throw error
        }
    }

    /// Pure-network fallback used while the partition cannot be opened (design D3 degraded).
    private func reconcileNetwork(_ values: [Conversation], deferSelectedDetail: Bool = false) async {
        let values = inbox.normalizingDeletedActors(values)
        let token = session.epoch, discardRevision = session.discardReadRevision
        let privateDraftIDs = await session.privateDraftConversationIDs()
        guard token == session.epoch, discardRevision == session.discardReadRevision else { return }
        for chat in values { session.observeExecutionCleanup(chat.id, revision: chat.execution_cleanup_revision ?? 0) }
        let selectedOutsideList = session.selectedID.flatMap { id in values.contains(where: { $0.id == id }) ? nil : id }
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
            access.beginChecking(pendingDetail)
        }
        access.reconcileNetworkAccess(allowed: allowed)
        let optimisticConversationIDs = Set(outbox.optimisticMessages.map(\.conversationID))
        let cachedThreadConversationIDs = threadCache.conversationIDs
        for id in Set(history.timelines.keys).union(uploads.uploadDrafts.keys).union(uploads.draftPhotos.keys).union(optimisticConversationIDs).union(cachedThreadConversationIDs).union(access.checkingAccess).union(outbox.pending.keys).union(outbox.interactionPending.values.map(\.conversationID)).union(privateDraftIDs) where !allowed.contains(id) {
            // A degraded partition still has old JSON/handoff qualification to revoke.
            await session.revokeConversation(id, reason: .snapshotAbsent)
        }
        for chat in values where chat.can_write == false || chat.dissolved_at != nil {
            session.clearReadOnlyDrafts(for: chat.id)
            await session.discardConversationAttempts(chat.id)
        }
        guard token == session.epoch, discardRevision == session.discardReadRevision else { return }
        access.finishNetworkAccess(pendingDetail: pendingDetail)
        inbox.conversations = values
        threadCache.pruneIneligibleThreadCaches(for: inbox.conversations, userID: user.id)
        inbox.listPhase = values.isEmpty ? .empty : .loaded
    }

    /// Hide a conversation from the user's personal list via `/hide` and converge local state immediately.
    func hideConversation(_ id: String) async throws {
        try await client.hideConversation(id)
        await applyHidden(id)
    }

    /// Converge local list, drafts, caches, and active selection after `/hide` or `conversation.hidden`.
    func applyHidden(_ id: String) async {
        inbox.conversations.removeAll { $0.id == id }
        if inbox.inspectedConversation?.id == id {
            inbox.setInspectedHidden(true, for: id)
        }
        session.clearReadOnlyDrafts(for: id)
        threadCache.evictThreadCache(conversationID: id)
        if session.banner?.conversationID == id {
            session.banner = nil
        }
        if session.selectedID == id {
            session.selectedID = nil
        }
        if let request = try? await session.readRequest(),
           let repository = request.repository,
           let context = request.context {
            try? await repository.hideConversation(id, write: context)
        }
        if inbox.conversations.isEmpty && outbox.pendingCount == 0 && inbox.listPhase == .loaded {
            inbox.listPhase = .empty
        }
    }

    /// Applies an explicit user preference; reads do not consume a failed business operation.
    func updateConversationPreference(_ id: String, key: String, value: Bool) async {
        let operation = ChatConversationSync.PreferenceOperation(id: id, key: key, value: value)
        let owner = UUID(), token = session.epoch
        inbox.preferenceOwners[operation.scope] = owner
        do {
            let _: Conversation = try await client.send("/im/v1/conversations/\(id.pathComponent)", method: "PATCH", body: [key: value])
            guard token == session.epoch, inbox.preferenceOwners[operation.scope] == owner, !Task.isCancelled else { return }
            if inbox.failedPreference?.scope == operation.scope { inbox.listError = nil }
            await loadConversations()
        } catch {
            guard token == session.epoch, inbox.preferenceOwners[operation.scope] == owner,
                  !Task.isCancelled, !(error is CancellationError) else { return }
            inbox.listError = error.localizedDescription
            inbox.failedPreference = operation
        }
    }

    /// The notice retries its actual failed action, not an unrelated successful GET.
    func retryListError() async {
        if let failedReadAllID = inbox.failedReadAllID {
            await session.readStatus.markConversationAllRead(failedReadAllID)
        } else if let failedPreference = inbox.failedPreference {
            await updateConversationPreference(failedPreference.id, key: failedPreference.key, value: failedPreference.value)
        } else { await loadConversations() }
    }

    func loadConversations() async {
        guard let request = try? await session.readRequest() else { return }
        do {
            let page: ItemsPage<Conversation> = try await client.get("/im/v1/conversations")
            guard await session.isCurrent(request) else { return }
            guard try await applyConversationList(page.items, request: request),
                  request.epoch == session.epoch, request.discardRevision == session.discardReadRevision else { return }
            session.readSucceeded(.list, request: request)
        } catch {
            guard await session.isCurrent(request), !(error is CancellationError) else { return }
            if inbox.listPhase == .loadingFirst { inbox.listPhase = .failed }
            session.recordReadFailure(.list, error: error, request: request)
        }
    }

    /// A conversation page is not authority for absence: it may add rows, never revoke them.
    /// Without a partition there is nothing durable to keep, so the page uses the same
    /// pure-network reconcile a degraded launch uses (it inspects the open conversation and
    /// drops rows the server no longer lists).
    private func applyConversationList(_ items: [Conversation], request: ChatStore.ReadRequest) async throws -> Bool {
        guard let repository = request.repository, let context = request.context else {
            await reconcileNetwork(items)
            return request.epoch == session.epoch && request.discardRevision == session.discardReadRevision
        }
        let values: [Conversation]
        do { values = try await repository.applyConversationList(items, write: context) }
        catch {
            guard request.epoch == session.epoch, request.repository === session.repository else { throw CancellationError() }
            if let cleanup = error as? ChatCleanupFailure { session.handleCleanupFailure(cleanup) }
            throw error
        }
        guard await session.isCurrent(request) else { return false }
        guard values.allSatisfy({ ($0.execution_cleanup_revision ?? 0) >= (history.executionCleanupRevisions[$0.id] ?? 0) }) else { throw CancellationError() }
        for chat in values {
            session.observeExecutionCleanup(chat.id, revision: chat.execution_cleanup_revision ?? 0)
            if chat.can_write == false || chat.dissolved_at != nil {
                session.clearReadOnlyDrafts(for: chat.id)
            }
        }
        inbox.conversations = inbox.normalizingDeletedActors(values)
        threadCache.pruneIneligibleThreadCaches(for: inbox.conversations, userID: user.id)
        inbox.listPhase = values.isEmpty && outbox.pendingCount == 0 ? .empty : (values.isEmpty ? .loadingFirst : .loaded)
        return true
    }

    func inspectConversation(_ id: String) async { _ = await confirmConversation(id) }

    func confirmConversation(_ id: String) async -> Bool {
        guard let request = try? await session.readRequest() else { return false }
        do {
            let loaded: Conversation = try await client.get("/im/v1/conversations/\(id.pathComponent)")
            guard await session.isCurrent(request) else { return false }
            if loaded.is_hidden == true {
                if let repository = request.repository, let context = request.context {
                    try? await repository.clearRevocationTombstone(id, write: context)
                }
                guard await session.isCurrent(request) else { return false }
                let value = inbox.normalizingDeletedActors([loaded])[0]
                session.observeExecutionCleanup(value.id, revision: value.execution_cleanup_revision ?? 0)
                inbox.inspectedConversation = value
                access.allow(id)
                if value.can_write == false || value.dissolved_at != nil {
                    session.clearReadOnlyDrafts(for: value.id)
                }
                session.readSucceeded(.detail(id), request: request); session.readSucceeded(.access(id), request: request)
                return true
            }
            let value = try await persistConversation(loaded, request: request)
            guard await session.isCurrent(request) else { return false }
            inbox.inspectedConversation = value; access.allow(id)
            if value.can_write == false || value.dissolved_at != nil {
                session.clearReadOnlyDrafts(for: value.id)
            }
            session.readSucceeded(.detail(id), request: request); session.readSucceeded(.access(id), request: request)
            return true
        } catch {
            guard await session.isCurrent(request), !(error is CancellationError), (error as? ChatRepositoryError) != .staleWrite else { return false }
            if [403, 404].contains((error as? APIError)?.status ?? 0) {
                await session.revokeConversation(id, reason: .detailForbidden)
                access.deny(id)
                inbox.conversations.removeAll { $0.id == id }
            } else {
                session.recordReadFailure(.detail(id), error: error, request: request)
            }
            return false
        }
    }

    @discardableResult
    func persistConversation(_ value: Conversation, request: ChatStore.ReadRequest) async throws -> Conversation {
        var projection = value
        if let repository = request.repository, let context = request.context {
            do { projection = try await repository.applyConversation(value, members: value.participants, write: context) }
            catch {
                guard request.epoch == session.epoch, request.repository === session.repository else { throw CancellationError() }
                if let cleanup = error as? ChatCleanupFailure { session.handleCleanupFailure(cleanup) }
                throw error
            }
        }
        guard await session.isCurrent(request) else { throw CancellationError() }
        guard (projection.execution_cleanup_revision ?? 0) >= (history.executionCleanupRevisions[projection.id] ?? 0) else { throw CancellationError() }
        session.observeExecutionCleanup(projection.id, revision: projection.execution_cleanup_revision ?? 0)
        projection = inbox.normalizingDeletedActors([projection])[0]
        // Visible messages can return identical conversation metadata on each read.
        // Publish one normalized projection only when it changes.
        var updated = inbox.conversations
        if let index = updated.firstIndex(where: { $0.id == projection.id }) { updated[index] = projection }
        updated = inbox.normalizingDeletedActors(updated, including: [projection])
        if updated != inbox.conversations { inbox.conversations = updated }
        threadCache.pruneIneligibleThreadCaches(for: [projection], userID: user.id)
        if projection.can_write == false || projection.dissolved_at != nil {
            session.clearReadOnlyDrafts(for: projection.id)
        }
        return projection
    }
}
