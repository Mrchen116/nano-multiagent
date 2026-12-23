import Foundation
import Observation
import os
import UIKit

struct MessageDetailEnvelope: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.chatGetMessageDetail]
    let message: ChatMessage
    let execution_cleanup_revision: Int
}

/// Projection of the local chat store plus the user's intents.
///
/// The database is the durable truth; the arrays below are what the UI renders. Every write
/// the user or the network produces goes through `ChatRepository` first and is re-projected
/// from it, so a cold start can paint from disk before any request completes.
@MainActor @Observable
final class ChatStore {
    let client: IMClient
    let user: AuthUser
    struct PendingThreadTarget: Equatable, Sendable {
        let conversationID: String
        let rootMessageID: String
        var fallbackDraft: String? = nil
        var fallbackTaskReference: TaskReferencePayload? = nil
    }

    let inbox = ChatConversationSync()
    var openThreadRoot: String?
    var pendingThreadTarget: PendingThreadTarget?
    var threadRevision = 0
    let journal = ChatEventProcessor()
    var taskCardsRevision = 0
    var joinRequestsRevision = 0
    let history = ChatTimelineReader()
    var unreadThreads: [String: [UnreadThreadSummary]] = [:]
    var drafts: [String: String] = [:]
    var draftTaskLinks: [String: [DraftTaskLink]] = [:]
    var draftEmojis: [String: [DraftEmoji]] = [:]
    var threadDrafts: [String: String] = [:]
    var threadDraftTaskLinks: [String: [DraftTaskLink]] = [:]
    var threadDraftEmojis: [String: [DraftEmoji]] = [:]
    var replies: [String: ChatReply] = [:]
    var messageLocation: ChatMessageLocation?
    let previews = ChatMessagePreviewCache()
    let threadCache = ChatThreadCache()

    var attachments: [String: [ChatAttachment]] = [:]
    var draftPhotos: [String: [DraftPhoto]] = [:]
    var uploadDrafts: [String: [AttachmentUpload]] = [:]
    /// In-memory per-thread draft assets keyed by `"\(conversationID)::\(rootMessageID)"` so leaving/re-entering a thread preserves attachments & quotes without altering SQLite schema.
    var threadDraftPhotos: [String: [DraftPhoto]] = [:]
    var threadUploadedFiles: [String: [ChatAttachment]] = [:]
    var threadUploadDrafts: [String: [AttachmentUpload]] = [:]
    var threadReplies: [String: ChatReply] = [:]
    let localMediaImages = LocalMediaImageStore()
    /// Ordered local optimistic/failed outbox covering both main chat and thread scopes.
    var optimisticMessages: [OptimisticMessage] = [] { didSet { pendingRevision = UUID() } }
    /// Confirmed thread replies delivered via HTTP 201 or WS echo pending consumption by ThreadView.
    var liveThreadConfirmations: [String: [ChatMessage]] = [:]
    /// Monotonic counter incremented on every thread confirmation (including HTTP 201 updates after WS echo).
    var liveThreadConfirmationSeq: [String: Int] = [:]
    /// Thread roots known to have been deleted or become unavailable during a send.
    var unavailableThreadRoots: Set<String> = []
    /// Maps confirmed server message.id -> original client Idempotency-Key so SwiftUI keeps stable row identity.
    @ObservationIgnored private var visualKeysByMessageID: [String: String] = [:]
    @ObservationIgnored private var scopeTasks: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var attemptPersistTasks: [String: Task<Bool, Never>] = [:]
    @ObservationIgnored private var photoUploadTasks: [UUID: (conversationID: String, task: Task<ChatAttachment, Error>)] = [:]
    @ObservationIgnored private var dmBarrierKeys: Set<String> = []
    @ObservationIgnored private var lastEnqueueTimestampMs: Int64 = 0
    private static let optimisticISOFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    private func nextOptimisticEnqueueTimestamp() -> (date: Date, iso: String) {
        let rawMs = Int64((Date().timeIntervalSince1970 * 1000.0).rounded(.down))
        let monotonicMs = max(rawMs, lastEnqueueTimestampMs + 1)
        lastEnqueueTimestampMs = monotonicMs
        let date = Date(timeIntervalSince1970: TimeInterval(monotonicMs) / 1000.0)
        return (date, Self.optimisticISOFormatter.string(from: date))
    }
    @ObservationIgnored private var syncingPendingProjection = false
    var pending: [String: PendingSend] = [:] {
        didSet {
            pendingRevision = UUID()
            guard !syncingPendingProjection else { return }
            syncOptimisticFromLegacyPending()
        }
    }
    private(set) var interactionPending: [String: SendAttempt] = [:] { didSet { pendingRevision = UUID() } }
    @ObservationIgnored private var pendingRevision = UUID()
    @ObservationIgnored var unpersistedCleanups: [String: ChatAttemptPersistence.CleanupKind] = [:]
    @ObservationIgnored var cleanupBlocked = false
    let interactionDrafts: InteractionDraftCoordinator
    private(set) var interactionEpoch = UUID()
    var interactionSending: Set<String> = []
    var sending: Set<String> = []
    var errors: [String: String] = [:]
    let directory: ChatAgentDirectory
    struct ComposeRequest: Identifiable {
        let id = UUID()
        let target: String
        let text: String
    }
    var composeRequest: ComposeRequest?
    // A wait is valid only for the live selection. Never restore it from the offline timeline.
    var currentWait: (messageID: String, wait: ChatAgentWait, received: Date)?
    var selectedID: String? {
        didSet {
            if let oldValue, oldValue != selectedID {
                currentWait = nil
                cancelThreadRefresh()
                interactionDrafts.leave(oldValue)
            }
            if let selectedID, selectedID != oldValue { interactionDrafts.resume(selectedID) }
        }
    }
    /// Connection phase: how the correction is going.
    var connection: ConnectionState = .starting {
        didSet {
            if connection != .online { currentWait = nil }
            transport.transportChanged(connection)
        }
    }
    let transport: ChatConnectionCoordinator
    /// Unconfirmed sends waiting for the first successful sync to resolve their conversation.
    var pendingCount = 0
    var lastFullAt: String?
    var storage: ChatStorageState = .opening
    var banner: ChatBanner?
    let access = ChatAccessRecovery()
    var epoch = UUID()
    var projectionRevision = UUID()
    /// An authoritative discard retires reads, not unrelated frozen send ownership.
    var discardReadRevision = UUID()
    @ObservationIgnored private var readSequence: UInt64 = 0

    /// Freeze the partition and snapshot generation before IO, never after a response arrives.
    struct ReadRequest {
        let sequence: UInt64
        let epoch: UUID
        let revision: UUID
        let discardRevision: UUID
        let repository: ChatRepository?
        let context: ChatWriteContext?
    }

    func readRequest() async throws -> ReadRequest {
        guard !cleanupBlocked else {
            throw ChatRepositoryError.databaseUnavailable(L("本机内容仍需清理，请重试。", "Local cleanup is still pending; retry storage."))
        }
        let token = epoch, revision = projectionRevision, discardRevision = discardReadRevision, repository = repository
        let context = try await repository?.writeContext()
        guard token == epoch, revision == projectionRevision, discardRevision == discardReadRevision else { throw CancellationError() }
        readSequence += 1
        return ReadRequest(sequence: readSequence, epoch: token, revision: revision, discardRevision: discardRevision, repository: repository, context: context)
    }

    func isCurrent(_ request: ReadRequest) async -> Bool {
        guard !Task.isCancelled, request.epoch == epoch, request.revision == projectionRevision,
              request.discardRevision == discardReadRevision, request.repository === repository else { return false }
        if let repository = request.repository {
            guard let context = try? await repository.writeContext(), context == request.context else { return false }
        }
        return !Task.isCancelled && request.epoch == epoch && request.revision == projectionRevision && request.discardRevision == discardReadRevision
    }
    var sendEpoch = UUID()
    private var ownerRevision: Int?
    static let maxReadingPositionBridgePages = 5
    @ObservationIgnored var threadRefresh: Task<Void, Never>?
    @ObservationIgnored var pendingThreadRoots: Set<String> = []
    let receipts = ChatReadReceipts()
    @ObservationIgnored private var attemptRestore: Task<Void, Never>?
    @ObservationIgnored private var draftFlush: Task<Void, Never>?
    @ObservationIgnored private var draftWriteTail: Task<Void, Never>?
    @ObservationIgnored var queuedDrafts: [String: String] = [:]
    @ObservationIgnored var dirtyDraftIDs: Set<String> = []
    var storageController: ChatStorageController?
    /// First-paint read interval (design D2). `log stream`/Instruments read it in the field.
    private static let signposter = OSSignposter(subsystem: "com.nanoim.app", category: "ChatStore")

    var repository: ChatRepository? {
        if case .ready(let repository) = storage { return repository }
        return nil
    }
    /// Non-empty exactly when the connection is not `.online`.
    var connectionText: String { ChatConnectionText.describe(connection, lastFullAt: lastFullAt) }
    var storageDegradedReason: String? {
        if case .degraded(let reason) = storage { return reason }
        return nil
    }

    init(client: IMClient, user: AuthUser, controller: ChatStorageController? = nil,
         continuityTiming: ChatContinuityTiming = ChatContinuityTiming(), stream: UserStream? = nil,
         reconnectSleep: @escaping @Sendable (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) },
         isForeground: @escaping @MainActor () -> Bool = { UIApplication.shared.applicationState != .background }) {
        self.client = client
        self.user = user
        directory = ChatAgentDirectory(client: client)
        transport = ChatConnectionCoordinator(stream: stream ?? UserStream(client: client),
                                             timing: continuityTiming, sleep: reconnectSleep,
                                             isForeground: isForeground)
        self.interactionDrafts = InteractionDraftCoordinator(client: client, userID: user.id)
        self.storageController = controller
        if let controller { controller.attach(self) } else { scheduleAttemptRestore() }
    }

    /// Storage state transitions come from the controller only.
    func bind(storage next: ChatStorageState, seed: ChatBootstrapSeed? = nil) {
        let previous = repository
        storage = next
        if previous !== repository {
            projectionRevision = UUID()
            threadCache.evictAllThreadCache()
        }
        guard case .ready = next else {
            if case .degraded = next { scheduleAttemptRestore() }
            return
        }
        cleanupBlocked = false
        if let seed { applySeed(seed) }
        else { Task { await loadSeed() } }
    }

    /// `.degraded` retry point: user tap, next foreground, or the next `run()`, whichever
    /// comes first. It never silently becomes "pure network forever".
    func retryStorage() async {
        if let storageController {
            await storageController.retryOpen()
            await flushDrafts()
            return
        }
        do {
            let revision = try await sessionRevision()
            for (id, kind) in unpersistedCleanups.sorted(by: { $0.key < $1.key }) {
                try await client.session.removeConversationAttempts(id, kind: kind, userID: user.id, revision: revision)
                unpersistedCleanups[id] = nil
            }
            cleanupBlocked = false
            scheduleAttemptRestore()
            await attemptRestore?.value
        } catch { inbox.listError = error.localizedDescription }
    }

    func blockForCleanup() {
        cleanupBlocked = true
        resetProjection()
    }

    /// Read only the current partition generation; a slow seed cannot undo a newer snapshot.
    func loadSeed() async {
        guard let repository else { return }
        let signpostID = Self.signposter.makeSignpostID()
        let interval = Self.signposter.beginInterval("bootstrapSeed", id: signpostID)
        defer { Self.signposter.endInterval("bootstrapSeed", interval) }
        guard let request = try? await readRequest(),
              let seed = try? await repository.bootstrapSeed(), await isCurrent(request) else { return }
        applySeed(seed)
        if let revoked = try? await repository.revokedConversations(), await isCurrent(request) {
            access.revokedChats.formUnion(revoked)
        }
    }

    /// The controller loads this before RootTabs exists, so its very first frame has rows.
    /// This applies value types only; no synchronous file/SQLite work happens on MainActor.
    private func applySeed(_ seed: ChatBootstrapSeed) {
        inbox.conversations = inbox.normalizingDeletedActors(seed.conversations)
        for chat in seed.conversations { observeExecutionCleanup(chat.id, revision: chat.execution_cleanup_revision ?? 0) }
        let readOnlyIDs = Set(seed.conversations.filter { $0.can_write == false || $0.dissolved_at != nil }.map(\.id))
        for (id, body) in seed.drafts where !dirtyDraftIDs.contains(id) && (drafts[id] == nil || drafts[id]?.isEmpty == true) {
            if readOnlyIDs.contains(id) {
                if !body.isEmpty || seed.replies[id] != nil {
                    replies[id] = nil
                    setDraft(id, "", taskLinks: [])
                }
                continue
            }
            let decodedLinks = ComposerTaskLink.decodeStoredDraft(body, origin: client.baseURL)
            let hydrated = ComposerInlineEmoji.hydrate(text: decodedLinks.text, links: decodedLinks.links)
            drafts[id] = hydrated.text
            draftTaskLinks[id] = hydrated.links.isEmpty ? nil : hydrated.links
            draftEmojis[id] = hydrated.emojis.isEmpty ? nil : hydrated.emojis
            replies[id] = seed.replies[id]
        }
        for id in readOnlyIDs {
            clearReadOnlyDrafts(for: id)
        }
        pendingCount = seed.pendingCount
        lastFullAt = seed.connection.lastFullAt
        if journal.cursor == nil, seed.connection.maxEventID > 0 { journal.cursor = seed.connection.maxEventID }
        if inbox.listPhase == .loadingFirst, !inbox.conversations.isEmpty { inbox.listPhase = .loaded }
        if connection == .starting, !inbox.conversations.isEmpty { connection = .localOnly }
    }

    private func scheduleAttemptRestore() {
        attemptRestore?.cancel()
        attemptRestore = Task { [weak self] in
            guard let self else { return }
            await self.readRestoredAttempts()
        }
    }

    /// Allows an entry point/test to await the constructor's single asynchronous restore.
    func restoreAttempts() async {
        if let attemptRestore { await attemptRestore.value }
        else { await readRestoredAttempts() }
    }

    /// Degraded storage still restores frozen requests, off MainActor and through the same
    /// policy/handoff boundary as SQLite. This is never an implicit resend.
    private func readRestoredAttempts() async {
        guard !cleanupBlocked, unpersistedCleanups.isEmpty else { return }
        let token = epoch, revision = projectionRevision, pendingVersion = pendingRevision
        do {
            let owner = try await sessionRevision()
            let attempts = try await client.session.loadSendAttempts(userID: user.id, revision: owner)
            guard !Task.isCancelled, token == epoch, revision == projectionRevision,
                  pendingVersion == pendingRevision, repository == nil else { return }
            let orderedAttempts = attempts.enumerated().sorted { lhs, rhs in
                let lTime = lhs.element.draft.createdAt ?? ""
                let rTime = rhs.element.draft.createdAt ?? ""
                if lTime != rTime { return lTime < rTime }
                return lhs.offset < rhs.offset
            }.map(\.element)
            for attempt in orderedAttempts {
                if let source = attempt.sourceMessageID {
                    if interactionPending[source] == nil { adopt(attempt) }
                } else if !optimisticMessages.contains(where: { $0.key == attempt.draft.key }) {
                    adopt(attempt)
                }
            }
            pendingCount = optimisticMessages.count + interactionPending.count
        } catch {
            guard token == epoch, revision == projectionRevision, !(error is CancellationError) else { return }
            inbox.listError = error.localizedDescription
        }
    }

    /// A restored attempt becomes a local outbox projection row only; nothing is submitted from here.
    private func adopt(_ attempt: SendAttempt) {
        if let source = attempt.sourceMessageID {
            interactionPending[source] = attempt
        } else {
            guard !optimisticMessages.contains(where: { $0.key == attempt.draft.key }) else { return }
            let isNonRetryable = attempt.draft.failureKind == "non_retryable"
            let isDirect = !isGroupConversation(attempt.conversationID)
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
            optimisticMessages.append(item)
            syncLegacyPending()
        }
    }

    /// Rebuild the pending projection from the store: the count shown at launch and the rows
    /// that can be reconciled are the same durable source.
    /// The read seam pins continuation interleavings in tests; production always reads the
    /// repository. Local mutations after that snapshot invalidate it even without a new sync.
    func reloadPending(read: @Sendable (ChatRepository) async throws -> [SendAttempt] = { try await $0.pendingAttempts() }) async {
        let pendingVersion = pendingRevision
        guard let request = try? await readRequest(), let repository = request.repository else { return }
        do {
            let attempts = try await read(repository)
            guard await isCurrent(request), pendingVersion == pendingRevision else { return }
            // Preserve both in-flight sends and unpersisted Phase 1 photo failures (requestBody == nil).
            let retainedKeys = Set(optimisticMessages.filter {
                $0.state.isInFlight || (!$0.pendingPhotos.isEmpty && $0.draft.requestBody == nil)
            }.map(\.key))
            optimisticMessages.removeAll { !retainedKeys.contains($0.key) }
            interactionPending = [:]
            for attempt in attempts { adopt(attempt) }
            syncLegacyPending()
            pendingCount = optimisticMessages.count + interactionPending.count
        } catch {
            guard await isCurrent(request), !(error is CancellationError) else { return }
            // Preserve unresolved memory while its handoff cannot be imported; an empty DB
            // result is not permission to discard a frozen request that is still on disk.
            inbox.listError = error.localizedDescription
        }
    }

    private func syncLegacyPending() {
        syncingPendingProjection = true
        defer { syncingPendingProjection = false }
        var map: [String: PendingSend] = [:]
        for item in optimisticMessages where item.threadRootMessageID == nil {
            if map[item.conversationID] == nil {
                map[item.conversationID] = item.draft
            }
        }
        pending = map
        pendingCount = optimisticMessages.count + interactionPending.count
    }

    private func syncOptimisticFromLegacyPending() {
        // Support direct test mutations of `store.pending[cid] = draft` / `nil`.
        var next = optimisticMessages.filter { item in
            if item.threadRootMessageID != nil { return true }
            return pending[item.conversationID]?.key == item.key
        }
        for (cid, draft) in pending where !next.contains(where: { $0.key == draft.key }) {
            next.append(OptimisticMessage(
                conversationID: cid,
                draft: draft,
                state: draft.failureKind == "non_retryable" ? .failedNonRetryable : .failedRetryable,
                startedAt: Date(timeIntervalSince1970: 0),
                hasPosted: true,
                needsCardFlush: false,
                isDirectChat: !isGroupConversation(cid),
                errorMessage: draft.lastError,
                errorCode: draft.errorCode,
                errorDetail: nil
            ))
        }
        optimisticMessages = next
        pendingCount = optimisticMessages.count + interactionPending.count
    }

    /// Check the target using the signed-in viewer before changing either local draft.
    func checkComposeTarget(_ target: String) async throws {
        let destination: Conversation = try await client.get("/im/v1/conversations/\(target.pathComponent)")
        guard destination.can_write == true, destination.dissolved_at == nil, destination.external_source == nil else {
            throw APIError(status: 403, detail: L("目标聊天不可用，或你没有发送权限。", "This conversation is unavailable or you do not have permission to write."))
        }
    }
    func hasComposeConflict(_ target: String, text: String) -> Bool {
        let draft = drafts[target] ?? ""
        return (!draft.isEmpty && draft != text) || !(attachments[target] ?? []).isEmpty || !(draftPhotos[target] ?? []).isEmpty || !(uploadDrafts[target] ?? []).isEmpty
    }
    func adoptCompose(_ target: String, text: String) {
        cancelDraftPhotoUploads(for: target)
        setDraft(target, text, taskLinks: []); attachments[target] = []; draftPhotos[target] = []; uploadDrafts[target] = []
        composeRequest = ComposeRequest(target: target, text: text)
    }

    /// Returns the Markdown-serialized draft string persisted in local storage for `id`.
    func serializedDraftForStorage(_ id: String) -> String {
        let text = drafts[id] ?? ""
        let links = draftTaskLinks[id] ?? []
        let emojis = draftEmojis[id] ?? []
        let materialized = ComposerInlineEmoji.serializeForWire(text, links: links, emojis: emojis)
        return ComposerTaskLink.markdownStorageText(materialized.text, links: materialized.links)
    }

    /// Returns a readable single-line draft preview (materializing WYSIWYG emojis to tokens while preserving task-link stripping).
    func draftPreviewText(_ id: String) -> String? {
        guard let text = drafts[id] else { return nil }
        return ComposerInlineEmoji.plainText(text, emojis: draftEmojis[id] ?? [], taskLinks: draftTaskLinks[id] ?? [])
    }

    /// Composer edits land in memory only; the flush points below persist the newest text.
    func setReply(_ id: String, _ reply: ChatReply?) {
        guard access.canRead(id) else { return }
        replies[id] = reply
        setDraft(id, drafts[id] ?? "", taskLinks: draftTaskLinks[id] ?? [], emojis: draftEmojis[id] ?? [])
    }

    func setDraft(_ id: String, _ text: String, taskLinks: [DraftTaskLink]? = nil, emojis: [DraftEmoji]? = nil) {
        let previousText = drafts[id] ?? ""
        let existingLinks = draftTaskLinks[id] ?? []
        let existingEmojis = draftEmojis[id] ?? []
        let nextLinks: [DraftTaskLink]
        if let explicit = taskLinks {
            nextLinks = ComposerTaskLink.resolve(text, links: explicit)
        } else if text.isEmpty {
            nextLinks = []
        } else {
            nextLinks = ComposerTaskLink.reconcile(previousText: previousText, nextText: text, links: existingLinks)
        }
        let nextEmojis: [DraftEmoji]
        if let explicit = emojis {
            nextEmojis = ComposerInlineEmoji.resolve(text, emojis: explicit, taskLinks: nextLinks)
        } else if text.isEmpty {
            nextEmojis = []
        } else {
            nextEmojis = ComposerInlineEmoji.reconcile(previousText: previousText, nextText: text, emojis: existingEmojis, nextTaskLinks: nextLinks)
        }
        drafts[id] = text
        draftTaskLinks[id] = nextLinks.isEmpty ? nil : nextLinks
        draftEmojis[id] = nextEmojis.isEmpty ? nil : nextEmojis
        // One serial writer keeps "last text wins": a fire-and-forget task per keystroke could
        // commit an older snapshot after a newer one.
        queuedDrafts[id] = serializedDraftForStorage(id)
        dirtyDraftIDs.insert(id)
        guard draftFlush == nil else { return }
        let token = epoch
        draftFlush = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1))
            guard let self, !Task.isCancelled, token == self.epoch else { return }
            await self.flushDrafts()
        }
    }

    /// Flush points share one waiting chain: a newer snapshot cannot commit before an older
    /// flush finishes. The writer seam controls interleavings without replacing real storage.
    func flushDrafts(write: @escaping @Sendable (ChatRepository, String, String, ChatReply?) async throws -> Void = {
        try await $0.setDraft($1, body: $2, reply: $3)
    }) async {
        draftFlush?.cancel(); draftFlush = nil
        guard !queuedDrafts.isEmpty else { await draftWriteTail?.value; return }
        guard let repository else { return } // Keep edits queued while storage is unavailable.
        let writes = queuedDrafts, frozenReplies = replies
        queuedDrafts = [:]
        let previous = draftWriteTail
        // Network stop/backgrounding must not invalidate a draft flush. Only losing the
        // account owner cancels this chain; resetProjection rotates sendEpoch.
        let owner = sendEpoch
        let task = Task { [weak self] in
            await previous?.value
            guard let self, owner == self.sendEpoch, !Task.isCancelled else { return }
            var failure: String?
            for (id, body) in writes.sorted(by: { $0.key < $1.key }) {
                guard owner == self.sendEpoch, !Task.isCancelled else { return }
                guard self.drafts[id] != nil, !self.access.revokedChats.contains(id) else { continue }
                // A still-queued edit has not joined the chain yet. An already consumed newer
                // flush is ordered after this task, so it will safely win without this guard.
                guard self.queuedDrafts[id] == nil else { continue }
                do {
                    guard self.repository === repository else { throw ChatRepositoryError.databaseUnavailable("storage changed before draft flush") }
                    try await write(repository, id, body, frozenReplies[id])
                    if self.serializedDraftForStorage(id) == body, self.queuedDrafts[id] == nil { self.dirtyDraftIDs.remove(id) }
                } catch {
                    guard owner == self.sendEpoch else { return }
                    if self.serializedDraftForStorage(id) == body, self.queuedDrafts[id] == nil { self.queuedDrafts[id] = body }
                    failure = error.localizedDescription
                }
            }
            if let failure, owner == self.sendEpoch, self.repository === repository {
                self.inbox.listError = failure
                if let controller = self.storageController { controller.reportStorageFailure(failure) }
                else { self.storage = .degraded(reason: failure) }
            }
        }
        draftWriteTail = task
        await task.value
    }

    var lanAddressDraft = ""
    private(set) var connectionRevision = 0

    func restartConnection() {
        stop()
        connectionRevision += 1
    }

    func stop() {
        currentWait = nil
        cancelThreadRefresh()
        previews.stop()
        if let pending = journal.pendingPersistedCursor, let target = repository {
            journal.pendingPersistedCursor = nil
            Task {
                if let context = try? await target.writeContext() {
                    try? await target.advanceCursor(pending, write: context)
                }
            }
        }
        epoch = UUID()
        journal.stop()
        directory.stop()
        transport.stop()
        access.stop()
        receipts.stop()
    }

    /// Reset every projection to its initial value; durable rows are the controller's business.
    func resetProjection() {
        sendEpoch = UUID(); interactionEpoch = UUID(); projectionRevision = UUID()
        scopeTasks.values.forEach { $0.cancel() }; scopeTasks = [:]
        attemptPersistTasks.values.forEach { $0.cancel() }; attemptPersistTasks = [:]
        photoUploadTasks.values.forEach { $0.task.cancel() }; photoUploadTasks = [:]
        localMediaImages.clear()
        dmBarrierKeys.removeAll()
        lastEnqueueTimestampMs = 0
        attemptRestore?.cancel(); attemptRestore = nil
        draftFlush?.cancel(); draftFlush = nil
        draftWriteTail?.cancel(); draftWriteTail = nil
        queuedDrafts = [:]; dirtyDraftIDs = []
        stop()
        receipts.reset()
        history.reset()
        unreadThreads = [:]; drafts = [:]; draftTaskLinks = [:]; draftEmojis = [:]; threadDrafts = [:]; threadDraftTaskLinks = [:]; threadDraftEmojis = [:]; replies = [:]; messageLocation = nil; attachments = [:]; draftPhotos = [:]; uploadDrafts = [:]
        threadDraftPhotos = [:]; threadUploadedFiles = [:]; threadUploadDrafts = [:]; threadReplies = [:]
        optimisticMessages = []; liveThreadConfirmations = [:]; liveThreadConfirmationSeq = [:]; unavailableThreadRoots = []; visualKeysByMessageID = [:]
        syncLegacyPending()
        inbox.reset()
        openThreadRoot = nil
        interactionPending = [:]; interactionSending = []; sending = []
        access.reset()
        selectedID = nil; interactionDrafts.clear(); composeRequest = nil; banner = nil
        pendingThreadTarget = nil
        connection = .starting; pendingCount = 0; lastFullAt = nil
        journal.reset()
        errors = [:]; directory.reset()
        transport.reset()
        taskCardsRevision = 0
        threadCache.evictAllThreadCache()
    }

    static func threadDraftKey(conversationID: String, rootMessageID: String) -> String {
        "\(conversationID):\(rootMessageID)"
    }

    static func threadScopeKey(conversationID: String, rootMessageID: String) -> String {
        "\(conversationID)::\(rootMessageID)"
    }

    /// Clears main and thread drafts (text, photos, uploaded files, in-flight uploads, and quotes) when a
    /// conversation enters read-only state (`can_write == false` or `dissolved_at != nil`). Uses
    /// `setDraft(id, "")` so `flushDrafts()` erases the persisted SQLite row instead of letting it resurrect on cold restart.
    func clearReadOnlyDrafts(for id: String) {
        let hadMainText = !(drafts[id] ?? "").isEmpty || !(draftTaskLinks[id] ?? []).isEmpty || !(draftEmojis[id] ?? []).isEmpty || queuedDrafts[id] != nil || dirtyDraftIDs.contains(id)
        let hadMainReply = replies[id] != nil
        if hadMainText || hadMainReply {
            replies[id] = nil
            setDraft(id, "", taskLinks: [], emojis: [])
        }
        draftTaskLinks[id] = nil
        draftEmojis[id] = nil
        cancelDraftPhotoUploads(for: id)
        draftPhotos[id] = nil
        attachments[id] = nil
        uploadDrafts[id] = nil
        let threadPrefix = "\(id):"
        for key in threadDrafts.keys where key.hasPrefix(threadPrefix) {
            threadDrafts[key] = nil
        }
        for key in threadDraftTaskLinks.keys where key.hasPrefix(threadPrefix) {
            threadDraftTaskLinks[key] = nil
        }
        for key in threadDraftEmojis.keys where key.hasPrefix(threadPrefix) {
            threadDraftEmojis[key] = nil
        }
        let scopePrefix = "\(id)::"
        for key in threadDraftPhotos.keys where key.hasPrefix(scopePrefix) {
            threadDraftPhotos[key] = nil
        }
        for key in threadUploadedFiles.keys where key.hasPrefix(scopePrefix) {
            threadUploadedFiles[key] = nil
        }
        for key in threadUploadDrafts.keys where key.hasPrefix(scopePrefix) {
            threadUploadDrafts[key] = nil
        }
        for key in threadReplies.keys where key.hasPrefix(scopePrefix) {
            threadReplies[key] = nil
        }
    }

    @discardableResult
    func addThreadDraftPhoto(conversationID id: String, rootMessageID rootID: String, data: Data, fileName: String, contentType: String) -> UUID? {
        guard access.canRead(id) else { return nil }
        let photo = DraftPhoto(data: data, fileName: fileName, contentType: contentType)
        cacheLocalMedia(data: data, url: "draft://\(photo.id.uuidString)", conversationID: id)
        let key = Self.threadScopeKey(conversationID: id, rootMessageID: rootID)
        threadDraftPhotos[key, default: []].append(photo)
        return photo.id
    }

    func removeThreadDraftPhoto(conversationID id: String, rootMessageID rootID: String, photoID: UUID) {
        let key = Self.threadScopeKey(conversationID: id, rootMessageID: rootID)
        threadDraftPhotos[key]?.removeAll { $0.id == photoID }
        if threadDraftPhotos[key]?.isEmpty == true { threadDraftPhotos[key] = nil }
    }

    func restoreThreadDraftPhotos(conversationID id: String, rootMessageID rootID: String, photos: [DraftPhoto]) {
        let key = Self.threadScopeKey(conversationID: id, rootMessageID: rootID)
        for photo in photos {
            cacheLocalMedia(data: photo.data, url: "draft://\(photo.id.uuidString)", conversationID: id)
        }
        threadDraftPhotos[key] = photos.isEmpty ? nil : photos
    }

    func addThreadUpload(conversationID id: String, rootMessageID rootID: String, data: Data?, name: String, type: String, error: String? = nil) async {
        guard access.canRead(id),
              inbox.inspectedConversation?.id == id || inbox.conversations.contains(where: { $0.id == id }) else { return }
        let key = Self.threadScopeKey(conversationID: id, rootMessageID: rootID)
        let item = AttachmentUpload(data: data, fileName: name, contentType: type, error: error, retryable: data != nil)
        threadUploadDrafts[key, default: []].append(item)
        if data != nil { await retryThreadUpload(conversationID: id, rootMessageID: rootID, uploadID: item.id) }
    }

    func removeThreadUpload(conversationID id: String, rootMessageID rootID: String, uploadID: UUID) {
        let key = Self.threadScopeKey(conversationID: id, rootMessageID: rootID)
        threadUploadDrafts[key]?.removeAll { $0.id == uploadID && !$0.uploading }
        if threadUploadDrafts[key]?.isEmpty == true { threadUploadDrafts[key] = nil }
    }

    func retryThreadUpload(conversationID id: String, rootMessageID rootID: String, uploadID: UUID) async {
        let key = Self.threadScopeKey(conversationID: id, rootMessageID: rootID)
        guard access.canRead(id),
              let index = threadUploadDrafts[key]?.firstIndex(where: { $0.id == uploadID }),
              let item = threadUploadDrafts[key]?[index], let data = item.data,
              item.retryable, !item.uploading, (item.retryAt ?? .distantPast) <= Date() else { return }
        threadUploadDrafts[key]?[index].uploading = true
        threadUploadDrafts[key]?[index].error = nil
        do {
            let attachment = try await client.upload(data, fileName: item.fileName, contentType: item.contentType, conversationID: id)
            guard !access.revokedChats.contains(id),
                  inbox.inspectedConversation?.id == id || inbox.conversations.contains(where: { $0.id == id }),
                  threadUploadDrafts[key]?.contains(where: { $0.id == uploadID }) == true else { return }
            threadUploadDrafts[key]?.removeAll { $0.id == uploadID }
            if threadUploadDrafts[key]?.isEmpty == true { threadUploadDrafts[key] = nil }
            threadUploadedFiles[key, default: []].append(attachment)
        } catch {
            guard let current = threadUploadDrafts[key]?.firstIndex(where: { $0.id == uploadID }) else { return }
            let api = error as? APIError
            if [403, 404].contains(api?.status ?? 0) {
                await revokeConversation(id, reason: .detailForbidden)
                errors[id] = L("你已无法访问此聊天。", "You no longer have access to this conversation.")
                await loadConversations()
                return
            }
            let reason: String
            switch api?.status {
            case 413: reason = L("文件超过服务允许的大小。", "The file exceeds the server's size limit.")
            case 415: reason = L("不支持此文件格式。", "This file format is not supported.")
            case 507: reason = L("暂时无法上传附件。", "Attachments cannot be uploaded right now.")
            case 429: reason = L("上传过于频繁，请稍后重试。", "Uploads are temporarily rate limited. Try again later.")
            default: reason = L("上传失败，请重试。", "Upload failed. Please retry.")
            }
            threadUploadDrafts[key]?[current].uploading = false
            threadUploadDrafts[key]?[current].error = reason
            threadUploadDrafts[key]?[current].retryable = ![413, 415].contains(api?.status ?? 0)
            let delay = max(api?.retryAfter ?? 0, api?.status == 429 ? 2 : 0)
            threadUploadDrafts[key]?[current].retryAt = delay > 0 ? Date().addingTimeInterval(delay) : nil
        }
    }

    func threadDraft(conversationID: String, rootMessageID: String) -> String {
        threadDrafts[Self.threadDraftKey(conversationID: conversationID, rootMessageID: rootMessageID)] ?? ""
    }

    func threadTaskLinks(conversationID: String, rootMessageID: String) -> [DraftTaskLink] {
        threadDraftTaskLinks[Self.threadDraftKey(conversationID: conversationID, rootMessageID: rootMessageID)] ?? []
    }

    func threadEmojis(conversationID: String, rootMessageID: String) -> [DraftEmoji] {
        threadDraftEmojis[Self.threadDraftKey(conversationID: conversationID, rootMessageID: rootMessageID)] ?? []
    }

    func setThreadDraft(
        conversationID: String,
        rootMessageID: String,
        text: String,
        taskLinks: [DraftTaskLink]? = nil,
        emojis: [DraftEmoji]? = nil
    ) {
        let key = Self.threadDraftKey(conversationID: conversationID, rootMessageID: rootMessageID)
        let previousText = threadDrafts[key] ?? ""
        let existingLinks = threadDraftTaskLinks[key] ?? []
        let existingEmojis = threadDraftEmojis[key] ?? []
        let nextLinks: [DraftTaskLink]
        if let explicit = taskLinks {
            nextLinks = ComposerTaskLink.resolve(text, links: explicit)
        } else if text.isEmpty {
            nextLinks = []
        } else {
            nextLinks = ComposerTaskLink.reconcile(previousText: previousText, nextText: text, links: existingLinks)
        }
        let nextEmojis: [DraftEmoji]
        if let explicit = emojis {
            nextEmojis = ComposerInlineEmoji.resolve(text, emojis: explicit, taskLinks: nextLinks)
        } else if text.isEmpty {
            nextEmojis = []
        } else {
            nextEmojis = ComposerInlineEmoji.reconcile(previousText: previousText, nextText: text, emojis: existingEmojis, nextTaskLinks: nextLinks)
        }
        if text.isEmpty {
            threadDrafts[key] = nil
            threadDraftTaskLinks[key] = nil
            threadDraftEmojis[key] = nil
        } else {
            threadDrafts[key] = text
            threadDraftTaskLinks[key] = nextLinks.isEmpty ? nil : nextLinks
            threadDraftEmojis[key] = nextEmojis.isEmpty ? nil : nextEmojis
        }
    }

    func appendThreadDraft(conversationID: String, rootMessageID: String, text: String) {
        guard !text.isEmpty else { return }
        let existing = threadDraft(conversationID: conversationID, rootMessageID: rootMessageID)
        let existingLinks = threadTaskLinks(conversationID: conversationID, rootMessageID: rootMessageID)
        setThreadDraft(
            conversationID: conversationID,
            rootMessageID: rootMessageID,
            text: [existing, text].filter { !$0.isEmpty }.joined(separator: "\n\n"),
            taskLinks: existingLinks
        )
    }

    /// Prepare navigation + optional raw-text reference draft (retained for legacy callers & unit tests).
    func prepareTaskReference(conversationID: String, text: String, threadRootID: String?) {
        if let rootID = threadRootID, !rootID.isEmpty {
            if !text.isEmpty {
                appendThreadDraft(conversationID: conversationID, rootMessageID: rootID, text: text)
            }
            pendingThreadTarget = .init(conversationID: conversationID, rootMessageID: rootID,
                                        fallbackDraft: text.isEmpty ? nil : text)
        } else {
            pendingThreadTarget = nil
            if !text.isEmpty {
                let existingLinks = draftTaskLinks[conversationID] ?? []
                setDraft(
                    conversationID,
                    [drafts[conversationID] ?? "", text].filter { !$0.isEmpty }.joined(separator: "\n\n"),
                    taskLinks: existingLinks
                )
            }
        }
    }

    /// Prepare navigation + structured clickable task link draft from native task views back into a chat or thread.
    func prepareTaskReference(conversationID: String, taskReference: TaskReferencePayload?, threadRootID: String?) {
        if let rootID = threadRootID, !rootID.isEmpty {
            if let payload = taskReference {
                let existing = threadDraft(conversationID: conversationID, rootMessageID: rootID)
                let existingLinks = threadTaskLinks(conversationID: conversationID, rootMessageID: rootID)
                let appended = ComposerTaskLink.append(to: existing, existingLinks: existingLinks, payload: payload)
                setThreadDraft(
                    conversationID: conversationID,
                    rootMessageID: rootID,
                    text: appended.text,
                    taskLinks: appended.links
                )
            }
            pendingThreadTarget = .init(
                conversationID: conversationID,
                rootMessageID: rootID,
                fallbackDraft: nil,
                fallbackTaskReference: taskReference
            )
        } else {
            pendingThreadTarget = nil
            if let payload = taskReference {
                let existing = drafts[conversationID] ?? ""
                let existingLinks = draftTaskLinks[conversationID] ?? []
                let appended = ComposerTaskLink.append(to: existing, existingLinks: existingLinks, payload: payload)
                setDraft(conversationID, appended.text, taskLinks: appended.links)
            }
        }
    }

    /// Add a picked or pasted photo to the compact composer strip and begin quiet background pre-upload.
    /// Pre-upload failures stay silent here; sending always succeeds or reports failure inside the outgoing bubble.
    @discardableResult
    func addDraftPhoto(_ id: String, data: Data, fileName: String, contentType: String) -> UUID? {
        guard access.canRead(id),
              inbox.inspectedConversation?.id == id || inbox.conversations.contains(where: { $0.id == id }) else { return nil }
        let photo = DraftPhoto(data: data, fileName: fileName, contentType: contentType)
        cacheLocalMedia(data: data, url: "draft://\(photo.id.uuidString)", conversationID: id)
        draftPhotos[id, default: []].append(photo)
        startQuietPreupload(photo, conversationID: id)
        return photo.id
    }

    /// Remove a photo from the composer strip and cancel any in-flight background pre-upload for it.
    func removeDraftPhoto(_ id: String, photoID: UUID) {
        if let existing = photoUploadTasks.removeValue(forKey: photoID) {
            existing.task.cancel()
        }
        draftPhotos[id]?.removeAll { $0.id == photoID }
        if draftPhotos[id]?.isEmpty == true { draftPhotos[id] = nil }
    }

    private func startQuietPreupload(_ photo: DraftPhoto, conversationID id: String) {
        let token = sendEpoch
        let task = ensurePhotoUploadTask(photo, conversationID: id)
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let attachment = try await task.value
                guard token == self.sendEpoch, !self.access.revokedChats.contains(id),
                      self.inbox.inspectedConversation?.id == id || self.inbox.conversations.contains(where: { $0.id == id }) else { return }
                self.cacheLocalMedia(data: photo.data, url: attachment.url, conversationID: id)
                if let idx = self.draftPhotos[id]?.firstIndex(where: { $0.id == photo.id }) {
                    self.draftPhotos[id]?[idx].uploaded = attachment
                } else if let optIdx = self.optimisticMessages.firstIndex(where: { opt in
                    opt.conversationID == id && opt.pendingPhotos.contains(where: { $0.id == photo.id })
                }), let pIdx = self.optimisticMessages[optIdx].pendingPhotos.firstIndex(where: { $0.id == photo.id }) {
                    // Hand-off guard: pre-upload can finish after enqueueSend moved the photo into the outbox.
                    self.optimisticMessages[optIdx].pendingPhotos[pIdx].uploaded = attachment
                    self.optimisticMessages[optIdx].uploadingPhotoIDs.remove(photo.id)
                    self.optimisticMessages[optIdx].failedPhotoIDs.remove(photo.id)
                }
            } catch {
                guard token == self.sendEpoch, !(error is CancellationError) else { return }
                if let api = error as? APIError, [403, 404].contains(api.status) {
                    await self.revokeConversation(id, reason: .detailForbidden)
                    self.errors[id] = L("你已无法访问此聊天。", "You no longer have access to this conversation.")
                    await self.loadConversations()
                }
                // Non-revocation pre-upload failures stay silent in the composer; the outgoing bubble handles retry/failure on send.
            }
        }
    }

    private func ensurePhotoUploadTask(_ photo: DraftPhoto, conversationID id: String) -> Task<ChatAttachment, Error> {
        if let existing = photoUploadTasks[photo.id] {
            return existing.task
        }
        let client = self.client
        let uploadTask = Task<ChatAttachment, Error> {
            try await client.upload(photo.data, fileName: photo.fileName, contentType: photo.contentType, conversationID: id)
        }
        photoUploadTasks[photo.id] = (conversationID: id, task: uploadTask)
        let token = sendEpoch
        Task { @MainActor [weak self] in
            if let attachment = try? await uploadTask.value, let self,
               token == self.sendEpoch, !self.access.revokedChats.contains(id) {
                self.cacheLocalMedia(data: photo.data, url: attachment.url, conversationID: id)
                if let optIdx = self.optimisticMessages.firstIndex(where: {
                    $0.conversationID == id && $0.pendingPhotos.contains(where: { $0.id == photo.id })
                }), let pIdx = self.optimisticMessages[optIdx].pendingPhotos.firstIndex(where: { $0.id == photo.id }) {
                    self.optimisticMessages[optIdx].pendingPhotos[pIdx].uploaded = attachment
                    self.optimisticMessages[optIdx].uploadingPhotoIDs.remove(photo.id)
                    self.optimisticMessages[optIdx].failedPhotoIDs.remove(photo.id)
                }
            }
            if self?.photoUploadTasks[photo.id]?.task == uploadTask {
                self?.photoUploadTasks.removeValue(forKey: photo.id)
            }
        }
        return uploadTask
    }

    private func cacheLocalMedia(data: Data, url: String, conversationID: String) {
        guard let decoded = UIImage(data: data) else { return }
        localMediaImages.store(decoded, for: url, conversationID: conversationID)
    }

    private func cancelDraftPhotoUploads(for conversationID: String) {
        let draftIDs = Set((draftPhotos[conversationID] ?? []).map(\.id))
        for photoID in draftIDs {
            if let entry = photoUploadTasks.removeValue(forKey: photoID) {
                entry.task.cancel()
            }
        }
    }

    func cancelAllPhotoUploads(for conversationID: String) {
        let matching = photoUploadTasks.filter { $0.value.conversationID == conversationID }.map(\.key)
        for photoID in matching {
            if let entry = photoUploadTasks.removeValue(forKey: photoID) {
                entry.task.cancel()
            }
        }
    }

    private func uploadFailureReason(for error: Error) -> (reason: String, retryable: Bool) {
        let api = error as? APIError
        switch api?.status {
        case 413: return (L("文件超过服务允许的大小。", "The file exceeds the server's size limit."), false)
        case 415: return (L("不支持此文件格式。", "This file format is not supported."), false)
        case 507: return (L("暂时无法上传附件。", "Attachments cannot be uploaded right now."), true)
        case 429: return (L("上传过于频繁，请稍后重试。", "Uploads are temporarily rate limited. Try again later."), true)
        default: return (L("图片上传失败，请重试。", "Image upload failed. Please retry."), true)
        }
    }

    func addUpload(_ id: String, data: Data?, name: String, type: String, error: String? = nil) async {
        guard access.canRead(id),
              inbox.inspectedConversation?.id == id || inbox.conversations.contains(where: { $0.id == id }) else { return }
        let item = AttachmentUpload(data: data, fileName: name, contentType: type, error: error, retryable: data != nil)
        uploadDrafts[id, default: []].append(item)
        if data != nil { await retryUpload(id, uploadID: item.id) }
    }
    func removeUpload(_ id: String, uploadID: UUID) {
        uploadDrafts[id]?.removeAll { $0.id == uploadID && !$0.uploading }
    }
    func retryUpload(_ id: String, uploadID: UUID) async {
        guard access.canRead(id),
              let index = uploadDrafts[id]?.firstIndex(where: { $0.id == uploadID }),
              let item = uploadDrafts[id]?[index], let data = item.data,
              item.retryable, !item.uploading, (item.retryAt ?? .distantPast) <= Date() else { return }
        uploadDrafts[id]?[index].uploading = true
        uploadDrafts[id]?[index].error = nil
        do {
            // The server applies its current policy; a fixed client limit would reject valid files.
            let attachment = try await client.upload(data, fileName: item.fileName, contentType: item.contentType, conversationID: id)
            // Stream suspension keeps uploads alive; clear/revoke remove this UUID before a late reply.
            guard !access.revokedChats.contains(id),
                  inbox.inspectedConversation?.id == id || inbox.conversations.contains(where: { $0.id == id }),
                  uploadDrafts[id]?.contains(where: { $0.id == uploadID }) == true else { return }
            uploadDrafts[id]?.removeAll { $0.id == uploadID }
            attachments[id, default: []].append(attachment)
        } catch {
            guard let current = uploadDrafts[id]?.firstIndex(where: { $0.id == uploadID }) else { return }
            let api = error as? APIError
            if [403,404].contains(api?.status ?? 0) {
                await revokeConversation(id, reason: .detailForbidden)
                errors[id] = L("你已无法访问此聊天。", "You no longer have access to this conversation.")
                await loadConversations()
                return
            }
            let reason: String
            switch api?.status {
            case 413: reason = L("文件超过服务允许的大小。", "The file exceeds the server's size limit.")
            case 415: reason = L("不支持此文件格式。", "This file format is not supported.")
            case 507: reason = L("暂时无法上传附件。", "Attachments cannot be uploaded right now.")
            case 429: reason = L("上传过于频繁，请稍后重试。", "Uploads are temporarily rate limited. Try again later.")
            default: reason = L("上传失败，请重试。", "Upload failed. Please retry.")
            }
            uploadDrafts[id]?[current].uploading = false
            uploadDrafts[id]?[current].error = reason
            uploadDrafts[id]?[current].retryable = ![413,415].contains(api?.status ?? 0)
            let delay = max(api?.retryAfter ?? 0, api?.status == 429 ? 2 : 0)
            uploadDrafts[id]?[current].retryAt = delay > 0 ? Date().addingTimeInterval(delay) : nil
        }
    }
    private func scopeKey(conversationID: String, threadRootID: String?) -> String {
        "\(conversationID)::\(threadRootID ?? "")"
    }

    /// Stable SwiftUI row key so optimistic-to-confirmed message replacement never flickers or remounts.
    func visualKey(for message: ChatMessage) -> String {
        if let clientKey = message.client_idempotency_key, !clientKey.isEmpty { return clientKey }
        if let mapped = visualKeysByMessageID[message.id] { return mapped }
        return message.id
    }

    /// Unmerged local optimistic/failed tail bubbles for a main chat or thread timeline.
    func optimisticTail(conversationID: String, threadRootID: String? = nil, confirmedMessages: [ChatMessage]? = nil) -> [OptimisticMessage] {
        var confirmedKeys = Set<String>()
        let confirmed = confirmedMessages ?? (history.timelines[conversationID]?.compactMap(\.message) ?? [])
        for msg in confirmed {
            confirmedKeys.insert(msg.id)
            if let ck = msg.client_idempotency_key { confirmedKeys.insert(ck) }
        }
        return optimisticMessages.filter {
            $0.conversationID == conversationID
                && $0.threadRootMessageID == threadRootID
                && !confirmedKeys.contains($0.key)
        }
    }

    /// True if either the main chat or any thread within `conversationID` has a failed send bubble.
    func hasFailedSends(_ conversationID: String) -> Bool {
        optimisticMessages.contains { $0.conversationID == conversationID && $0.state.isFailed }
    }

    /// True when the main composer currently holds unsent text, attachments, draft photos, or uploads.
    func hasMainDraftConflict(_ id: String) -> Bool {
        let text = (drafts[id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return !text.isEmpty || !(attachments[id] ?? []).isEmpty || !(draftPhotos[id] ?? []).isEmpty || !(uploadDrafts[id] ?? []).isEmpty
    }

    /// Synchronously enqueue a 0ms optimistic main-chat message and release the composer immediately.
    @discardableResult
    func enqueueSend(_ id: String, textOnly: Bool = false) -> String? {
        let chat = inbox.inspectedConversation?.id == id ? inbox.inspectedConversation : inbox.conversations.first { $0.id == id }
        guard chat?.can_write != false, chat?.dissolved_at == nil else { return nil }
        guard access.canRead(id) else { return nil }
        guard !(uploadDrafts[id] ?? []).contains(where: \.uploading),
              textOnly || (uploadDrafts[id] ?? []).isEmpty else { return nil }
        let visibleContent = drafts[id] ?? ""
        let visibleLinks = ComposerTaskLink.resolve(visibleContent, links: draftTaskLinks[id] ?? [])
        let visibleEmojis = ComposerInlineEmoji.resolve(visibleContent, emojis: draftEmojis[id] ?? [], taskLinks: visibleLinks)
        let existingFiles = textOnly ? [] : (attachments[id] ?? [])
        let photos = textOnly ? [] : (draftPhotos[id] ?? [])
        guard !visibleContent.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !existingFiles.isEmpty || !photos.isEmpty else { return nil }
        let clickedReply = replies[id]
        let (now, createdAt) = nextOptimisticEnqueueTimestamp()
        let isDirect = !isGroupConversation(id)
        let needsPhotoUpload = photos.contains { $0.uploaded == nil }
        let readyAttachments = needsPhotoUpload ? existingFiles : (existingFiles + photos.compactMap(\.uploaded))
        let materialized = ComposerInlineEmoji.serializeForWire(visibleContent, links: visibleLinks, emojis: visibleEmojis)
        let displayContent = ComposerTaskLink.markdownStorageText(materialized.text, links: materialized.links)
        let frozenWire = materialized.links.isEmpty
            ? nil
            : ComposerTaskLink.wireContent(materialized.text, links: materialized.links, participants: chat?.participants ?? [])
        let rawDraft = PendingSend(
            content: displayContent,
            wireContent: frozenWire,
            attachments: readyAttachments,
            requestBody: nil,
            reply: clickedReply,
            threadRootMessageID: nil,
            createdAt: createdAt
        )
        // Delay freezing requestBody until Phase 1 finishes uploading all pending photos.
        let initialDraft = needsPhotoUpload
            ? rawDraft
            : ((try? client.prepareMessage(rawDraft, userID: user.id, participants: chat?.participants ?? [])) ?? rawDraft)
        let item = OptimisticMessage(
            conversationID: id,
            draft: initialDraft,
            state: .queued,
            startedAt: now,
            hasPosted: false,
            needsCardFlush: isDirect,
            isDirectChat: isDirect,
            errorMessage: nil,
            errorCode: nil,
            errorDetail: nil,
            pendingPhotos: photos,
            uploadingPhotoIDs: Set(photos.filter { $0.uploaded == nil }.map(\.id)),
            failedPhotoIDs: []
        )
        optimisticMessages.append(item)
        syncLegacyPending()
        errors[id] = nil
        // 0ms composer release: clear draft, quote, and sent media immediately so user can keep typing.
        replies[id] = nil
        setDraft(id, "", taskLinks: [], emojis: [])
        if !textOnly {
            attachments[id] = []
            draftPhotos[id] = nil
        }
        if isDirect {
            interactionDrafts.beginDmSend(id)
            dmBarrierKeys.insert(item.key)
        }
        for photo in photos where photo.uploaded == nil {
            _ = ensurePhotoUploadTask(photo, conversationID: id)
        }
        scheduleImmediateAttemptPersistence(key: item.key, token: sendEpoch)
        startDrainScope(conversationID: id, threadRootID: nil)
        return item.key
    }

    /// Synchronously enqueue a 0ms optimistic Crewden Buddies sticker without clearing unsent draft text.
    @discardableResult
    func enqueueStickerSend(_ id: String, sticker: MessageSticker) -> String? {
        let chat = inbox.inspectedConversation?.id == id ? inbox.inspectedConversation : inbox.conversations.first { $0.id == id }
        guard chat?.can_write != false, chat?.dissolved_at == nil else { return nil }
        guard access.canRead(id) else { return nil }
        let clickedReply = replies[id]
        let (now, createdAt) = nextOptimisticEnqueueTimestamp()
        let isDirect = !isGroupConversation(id)
        let rawDraft = PendingSend(
            content: "",
            sticker: sticker,
            attachments: [],
            requestBody: nil,
            reply: clickedReply,
            threadRootMessageID: nil,
            createdAt: createdAt
        )
        let prepared = (try? client.prepareMessage(rawDraft, userID: user.id, participants: chat?.participants ?? [])) ?? rawDraft
        let item = OptimisticMessage(
            conversationID: id,
            draft: prepared,
            state: .queued,
            startedAt: now,
            hasPosted: false,
            needsCardFlush: isDirect,
            isDirectChat: isDirect,
            errorMessage: nil,
            errorCode: nil,
            errorDetail: nil
        )
        optimisticMessages.append(item)
        syncLegacyPending()
        errors[id] = nil
        if clickedReply != nil {
            replies[id] = nil
        }
        if isDirect {
            interactionDrafts.beginDmSend(id)
            dmBarrierKeys.insert(item.key)
        }
        scheduleImmediateAttemptPersistence(key: item.key, token: sendEpoch)
        startDrainScope(conversationID: id, threadRootID: nil)
        return item.key
    }

    /// Synchronously enqueue a 0ms optimistic thread sticker reply without clearing unsent thread text.
    @discardableResult
    func enqueueThreadStickerSend(
        _ id: String,
        rootID: String,
        sticker: MessageSticker,
        reply: ChatReply? = nil
    ) -> String? {
        let chat = inbox.inspectedConversation?.id == id ? inbox.inspectedConversation : inbox.conversations.first { $0.id == id }
        guard chat?.can_write != false, chat?.dissolved_at == nil else { return nil }
        guard access.canRead(id), !unavailableThreadRoots.contains(rootID) else { return nil }
        let (now, createdAt) = nextOptimisticEnqueueTimestamp()
        let rawDraft = PendingSend(
            content: "",
            sticker: sticker,
            attachments: [],
            requestBody: nil,
            reply: reply,
            threadRootMessageID: rootID,
            createdAt: createdAt
        )
        let prepared = (try? client.prepareMessage(rawDraft, userID: user.id, participants: chat?.participants ?? [])) ?? rawDraft
        let item = OptimisticMessage(
            conversationID: id,
            draft: prepared,
            state: .queued,
            startedAt: now,
            hasPosted: false,
            needsCardFlush: false,
            isDirectChat: false,
            errorMessage: nil,
            errorCode: nil,
            errorDetail: nil
        )
        optimisticMessages.append(item)
        syncLegacyPending()
        scheduleImmediateAttemptPersistence(key: item.key, token: sendEpoch)
        startDrainScope(conversationID: id, threadRootID: rootID)
        return item.key
    }

    /// Synchronously enqueue a 0ms optimistic thread reply with Idempotency-Key and FIFO delivery.
    @discardableResult
    func enqueueThreadSend(
        _ id: String,
        rootID: String,
        text: String,
        taskLinks: [DraftTaskLink] = [],
        emojis: [DraftEmoji] = [],
        reply: ChatReply? = nil,
        photos: [DraftPhoto] = [],
        attachments: [ChatAttachment] = []
    ) -> String? {
        let materialized = ComposerInlineEmoji.serializeForWire(text, links: taskLinks, emojis: emojis)
        let trimmed = ComposerTaskLink.trim(materialized.text, links: materialized.links)
        guard !trimmed.text.isEmpty || !photos.isEmpty || !attachments.isEmpty else { return nil }
        let chat = inbox.inspectedConversation?.id == id ? inbox.inspectedConversation : inbox.conversations.first { $0.id == id }
        guard chat?.can_write != false, chat?.dissolved_at == nil else { return nil }
        guard access.canRead(id), !unavailableThreadRoots.contains(rootID) else { return nil }
        let (now, createdAt) = nextOptimisticEnqueueTimestamp()
        let needsPhotoUpload = photos.contains { $0.uploaded == nil }
        let readyAttachments = needsPhotoUpload ? attachments : (attachments + photos.compactMap(\.uploaded))
        for photo in photos {
            cacheLocalMedia(data: photo.data, url: "draft://\(photo.id.uuidString)", conversationID: id)
        }
        let displayContent = ComposerTaskLink.markdownStorageText(trimmed.text, links: trimmed.links)
        let frozenWire = trimmed.links.isEmpty
            ? nil
            : ComposerTaskLink.wireContent(trimmed.text, links: trimmed.links, participants: chat?.participants ?? [])
        let rawDraft = PendingSend(
            content: displayContent,
            wireContent: frozenWire,
            attachments: readyAttachments,
            requestBody: nil,
            reply: reply,
            threadRootMessageID: rootID,
            createdAt: createdAt
        )
        let preparedDraft = needsPhotoUpload
            ? rawDraft
            : ((try? client.prepareMessage(rawDraft, userID: user.id, participants: chat?.participants ?? [])) ?? rawDraft)
        let item = OptimisticMessage(
            conversationID: id,
            draft: preparedDraft,
            state: .queued,
            startedAt: now,
            hasPosted: false,
            needsCardFlush: false,
            isDirectChat: false,
            errorMessage: nil,
            errorCode: nil,
            errorDetail: nil,
            pendingPhotos: photos,
            uploadingPhotoIDs: Set(photos.filter { $0.uploaded == nil }.map(\.id)),
            failedPhotoIDs: []
        )
        optimisticMessages.append(item)
        syncLegacyPending()
        for photo in photos where photo.uploaded == nil {
            _ = ensurePhotoUploadTask(photo, conversationID: id)
        }
        scheduleImmediateAttemptPersistence(key: item.key, token: sendEpoch)
        startDrainScope(conversationID: id, threadRootID: rootID)
        return item.key
    }

    /// Retry one failed retryable optimistic bubble using its original immutable Idempotency-Key.
    func retryOptimistic(_ key: String) {
        guard let idx = optimisticMessages.firstIndex(where: { $0.key == key }),
              optimisticMessages[idx].state == .failedRetryable else { return }
        let item = optimisticMessages[idx]
        attemptPersistTasks.removeValue(forKey: key)?.cancel()
        if item.isDirectChat && item.threadRootMessageID == nil && !dmBarrierKeys.contains(key) {
            interactionDrafts.beginDmSend(item.conversationID)
            dmBarrierKeys.insert(key)
        }
        optimisticMessages[idx].state = .queued
        optimisticMessages[idx].startedAt = Date()
        optimisticMessages[idx].errorMessage = nil
        optimisticMessages[idx].errorCode = nil
        optimisticMessages[idx].errorDetail = nil
        optimisticMessages[idx].failedPhotoIDs = []
        optimisticMessages[idx].uploadingPhotoIDs = Set(optimisticMessages[idx].pendingPhotos.filter { $0.uploaded == nil }.map(\.id))
        optimisticMessages[idx].draft.failureKind = nil
        optimisticMessages[idx].draft.lastError = nil
        optimisticMessages[idx].draft.errorCode = nil
        syncLegacyPending()
        for photo in optimisticMessages[idx].pendingPhotos where photo.uploaded == nil {
            _ = ensurePhotoUploadTask(photo, conversationID: item.conversationID)
        }
        scheduleImmediateAttemptPersistence(key: key, token: sendEpoch)
        startDrainScope(conversationID: item.conversationID, threadRootID: item.threadRootMessageID)
    }

    /// Cancel an optimistic send while still uploading photos (`!hasPosted`) or after failure,
    /// without interrupting subsequent queued items in the same FIFO scope.
    func cancelOptimistic(_ key: String) {
        guard let idx = optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
        let target = optimisticMessages[idx]
        guard !target.hasPosted || target.state.isFailed else { return }
        for photo in target.pendingPhotos {
            if let entry = photoUploadTasks.removeValue(forKey: photo.id) {
                entry.task.cancel()
            }
        }
        deleteOptimistic(key)
    }

    /// Delete one failed or cancelled optimistic bubble immediately without extra confirmation.
    func deleteOptimistic(_ key: String) {
        guard let idx = optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
        let inflightPersist = attemptPersistTasks.removeValue(forKey: key)
        inflightPersist?.cancel()
        let removed = optimisticMessages.remove(at: idx)
        releaseDmBarrier(key: key, conversationID: removed.conversationID)
        syncLegacyPending()
        if !hasFailedSends(removed.conversationID) {
            errors[removed.conversationID] = nil
        }
        guard removed.draft.requestBody != nil || inflightPersist != nil else { return }
        var cleanupDraft = removed.draft
        if cleanupDraft.requestBody == nil {
            cleanupDraft.requestBody = Data("{}".utf8)
        }
        let attempt = SendAttempt(conversationID: removed.conversationID, sourceMessageID: nil, draft: cleanupDraft)
        Task { [weak self] in
            _ = await inflightPersist?.value
            guard let self, let revision = try? await self.sessionRevision() else { return }
            try? await self.removeAttempt(attempt, revision: revision)
        }
    }

    /// Remove a non-retryable failed bubble and return composer-safe content for re-editing.
    func consumeOptimisticForReedit(_ key: String) -> (content: String, attachments: [ChatAttachment], photos: [DraftPhoto], reply: ChatReply?, errorCode: String?)? {
        guard let item = optimisticMessages.first(where: { $0.key == key }) else { return nil }
        // Exclude already-uploaded photo URLs from file attachments so Phase 2 re-edits never duplicate photos.
        let ownedPhotoURLs = Set(item.pendingPhotos.compactMap(\.uploaded?.url))
        let keptAttachments = item.errorCode == "resource_not_found"
            ? []
            : item.draft.attachments.filter { !ownedPhotoURLs.contains($0.url) }
        var keptPhotos = item.pendingPhotos.filter { !item.failedPhotoIDs.contains($0.id) }
        if item.errorCode == "resource_not_found" {
            // Reset expired server attachment receipts so local photo bytes upload fresh on resend.
            keptPhotos = keptPhotos.map { photo in
                var reset = photo
                reset.uploaded = nil
                return reset
            }
        }
        let keptReply = item.errorCode == "reply_target_not_found" ? nil : item.draft.reply
        let payload = (content: item.draft.content, attachments: keptAttachments, photos: keptPhotos, reply: keptReply, errorCode: item.errorCode)
        cancelOptimistic(key)
        return payload
    }

    /// Apply a re-edited main-chat failed bubble directly into the main composer.
    func applyReeditToMainComposer(_ key: String) {
        guard let item = optimisticMessages.first(where: { $0.key == key }),
              item.draft.sticker == nil else { return }
        let cid = item.conversationID
        guard let payload = consumeOptimisticForReedit(key) else { return }
        cancelDraftPhotoUploads(for: cid)
        let decodedLinks = ComposerTaskLink.decodeStoredDraft(payload.content, origin: client.baseURL)
        let hydrated = ComposerInlineEmoji.hydrate(text: decodedLinks.text, links: decodedLinks.links)
        setDraft(cid, hydrated.text, taskLinks: hydrated.links, emojis: hydrated.emojis)
        replies[cid] = payload.reply
        attachments[cid] = payload.attachments
        draftPhotos[cid] = payload.photos.isEmpty ? nil : payload.photos
        uploadDrafts[cid] = []
        if payload.errorCode == "resource_not_found" {
            for photo in payload.photos {
                startQuietPreupload(photo, conversationID: cid)
            }
        }
    }

    /// Legacy async send entrypoint preserved for unit tests; delegates to the 0ms FIFO outbox and awaits its scope.
    func send(_ id: String, retry: Bool = false, textOnly: Bool = false) async {
        await attemptRestore?.value
        if retry {
            guard let target = optimisticMessages.first(where: { $0.conversationID == id && $0.threadRootMessageID == nil && $0.state == .failedRetryable })
                    ?? optimisticMessages.first(where: { $0.conversationID == id && $0.threadRootMessageID == nil }) else { return }
            retryOptimistic(target.key)
            await scopeTasks[scopeKey(conversationID: id, threadRootID: nil)]?.value
            return
        }
        guard enqueueSend(id, textOnly: textOnly) != nil else { return }
        await scopeTasks[scopeKey(conversationID: id, threadRootID: nil)]?.value
    }

    private func startDrainScope(conversationID: String, threadRootID: String?) {
        let scope = scopeKey(conversationID: conversationID, threadRootID: threadRootID)
        guard scopeTasks[scope] == nil else { return }
        let token = sendEpoch
        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            defer {
                if self.scopeTasks[scope]?.isCancelled == false || token == self.sendEpoch {
                    self.scopeTasks.removeValue(forKey: scope)
                }
            }
            while token == self.sendEpoch && !Task.isCancelled {
                guard let next = self.optimisticMessages.first(where: {
                    $0.state == .queued && self.scopeKey(conversationID: $0.conversationID, threadRootID: $0.threadRootMessageID) == scope
                }) else { break }
                await self.processOptimisticItem(key: next.key, token: token)
            }
        }
        scopeTasks[scope] = task
    }

    private func releaseDmBarrier(key: String, conversationID: String) {
        if dmBarrierKeys.remove(key) != nil {
            interactionDrafts.endDmSend(conversationID)
        }
    }

    /// Immediately uploads any pending local photos for `key`, freezes `requestBody`, and persists
    /// the `SendAttempt` without waiting for earlier in-flight `POST /messages` requests to return.
    @discardableResult
    private func scheduleImmediateAttemptPersistence(key: String, token: UUID) -> Task<Bool, Never> {
        if let existing = attemptPersistTasks[key] {
            return existing
        }
        let task = Task<Bool, Never> { @MainActor [weak self] in
            guard let self else { return false }
            return await self.prepareAndPersistOptimisticItem(key: key, token: token)
        }
        attemptPersistTasks[key] = task
        return task
    }

    private func prepareAndPersistOptimisticItem(key: String, token: UUID) async -> Bool {
        guard token == sendEpoch, let initialIdx = optimisticMessages.firstIndex(where: { $0.key == key }) else {
            return false
        }
        let conversationID = optimisticMessages[initialIdx].conversationID
        let threadRootID = optimisticMessages[initialIdx].threadRootMessageID

        do {
            let revision = try await sessionRevision()
            guard !Task.isCancelled, token == sendEpoch,
                  let idx = optimisticMessages.firstIndex(where: { $0.key == key }) else {
                return false
            }

            // Phase 1: Upload any pending local photos before freezing requestBody or persisting attempt.
            if !optimisticMessages[idx].pendingPhotos.isEmpty && optimisticMessages[idx].draft.requestBody == nil {
                var uploadedByID: [UUID: ChatAttachment] = Dictionary(
                    uniqueKeysWithValues: optimisticMessages[idx].pendingPhotos.compactMap { photo in
                        photo.uploaded.map { (photo.id, $0) }
                    }
                )
                let photoIDs = optimisticMessages[idx].pendingPhotos.map(\.id)
                for photo in optimisticMessages[idx].pendingPhotos where uploadedByID[photo.id] == nil {
                    optimisticMessages[idx].uploadingPhotoIDs.insert(photo.id)
                    _ = ensurePhotoUploadTask(photo, conversationID: conversationID)
                }
                for photoID in photoIDs {
                    guard !Task.isCancelled, token == sendEpoch,
                          let liveIdx = optimisticMessages.firstIndex(where: { $0.key == key }),
                          let photo = optimisticMessages[liveIdx].pendingPhotos.first(where: { $0.id == photoID }) else {
                        return false
                    }
                    if let already = photo.uploaded ?? uploadedByID[photo.id] {
                        uploadedByID[photo.id] = already
                        optimisticMessages[liveIdx].uploadingPhotoIDs.remove(photo.id)
                        optimisticMessages[liveIdx].failedPhotoIDs.remove(photo.id)
                        cacheLocalMedia(data: photo.data, url: already.url, conversationID: conversationID)
                        continue
                    }
                    optimisticMessages[liveIdx].uploadingPhotoIDs.insert(photo.id)
                    do {
                        let task = ensurePhotoUploadTask(photo, conversationID: conversationID)
                        let attachment = try await task.value
                        guard !Task.isCancelled, token == sendEpoch,
                              let curIdx = optimisticMessages.firstIndex(where: { $0.key == key }) else {
                            return false
                        }
                        uploadedByID[photo.id] = attachment
                        cacheLocalMedia(data: photo.data, url: attachment.url, conversationID: conversationID)
                        if let pIdx = optimisticMessages[curIdx].pendingPhotos.firstIndex(where: { $0.id == photo.id }) {
                            optimisticMessages[curIdx].pendingPhotos[pIdx].uploaded = attachment
                        }
                        optimisticMessages[curIdx].uploadingPhotoIDs.remove(photo.id)
                        optimisticMessages[curIdx].failedPhotoIDs.remove(photo.id)
                    } catch {
                        guard token == sendEpoch else { return false }
                        if error is CancellationError || Task.isCancelled || !optimisticMessages.contains(where: { $0.key == key }) {
                            return false
                        }
                        if let api = error as? APIError, [403, 404].contains(api.status) {
                            await clearOutboxScope(conversationID: conversationID, threadRootID: threadRootID, revision: revision)
                            await revokeConversation(conversationID, reason: .detailForbidden)
                            errors[conversationID] = L("你已无法访问此聊天。", "You no longer have access to this conversation.")
                            await loadConversations()
                            return false
                        }
                        if let curIdx = optimisticMessages.firstIndex(where: { $0.key == key }) {
                            optimisticMessages[curIdx].uploadingPhotoIDs.removeAll()
                            optimisticMessages[curIdx].failedPhotoIDs.insert(photo.id)
                        }
                        let classified = uploadFailureReason(for: error)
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
                      let mergeIdx = optimisticMessages.firstIndex(where: { $0.key == key }) else {
                    return false
                }
                let orderedPhotoAttachments = optimisticMessages[mergeIdx].pendingPhotos.compactMap { uploadedByID[$0.id] ?? $0.uploaded }
                let existingURLs = Set(optimisticMessages[mergeIdx].draft.attachments.map(\.url))
                let appended = orderedPhotoAttachments.filter { !existingURLs.contains($0.url) }
                optimisticMessages[mergeIdx].draft.attachments.append(contentsOf: appended)
                optimisticMessages[mergeIdx].uploadingPhotoIDs.removeAll()
                optimisticMessages[mergeIdx].failedPhotoIDs.removeAll()
                syncLegacyPending()
            }

            guard !Task.isCancelled, token == sendEpoch,
                  let prepIdx = optimisticMessages.firstIndex(where: { $0.key == key }) else {
                return false
            }
            let chat = inbox.inspectedConversation?.id == conversationID ? inbox.inspectedConversation : inbox.conversations.first { $0.id == conversationID }
            if optimisticMessages[prepIdx].draft.requestBody == nil {
                optimisticMessages[prepIdx].draft = try client.prepareMessage(
                    optimisticMessages[prepIdx].draft,
                    userID: user.id,
                    participants: chat?.participants ?? []
                )
                syncLegacyPending()
            }
            let attempt = SendAttempt(conversationID: conversationID, sourceMessageID: nil, draft: optimisticMessages[prepIdx].draft)
            // Persist immediately on enqueue/upload completion so crashes/reloads never lose queued items.
            do {
                try await persistAttempt(attempt, revision: revision)
            } catch {
                if error is CancellationError || Task.isCancelled || !optimisticMessages.contains(where: { $0.key == key }) {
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
            return !Task.isCancelled && token == sendEpoch && optimisticMessages.contains(where: { $0.key == key })
        } catch {
            if error is CancellationError || Task.isCancelled || token != sendEpoch || !optimisticMessages.contains(where: { $0.key == key }) {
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
        guard let initialIdx = optimisticMessages.firstIndex(where: { $0.key == key }),
              optimisticMessages[initialIdx].state == .queued,
              token == sendEpoch else { return }
        optimisticMessages[initialIdx].state = .sending
        let conversationID = optimisticMessages[initialIdx].conversationID
        let threadRootID = optimisticMessages[initialIdx].threadRootMessageID

        guard await scheduleImmediateAttemptPersistence(key: key, token: token).value else {
            return
        }

        do {
            let revision = try await sessionRevision()
            guard token == sendEpoch, let postIdx = optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
            let chat = inbox.inspectedConversation?.id == conversationID ? inbox.inspectedConversation : inbox.conversations.first { $0.id == conversationID }
            let cleanupRevision = try await repository?.executionCleanupRevision(conversationID) ?? history.executionCleanupRevisions[conversationID] ?? 0

            // On retry of an already-posted message, verify server state first so we never duplicate work
            // or fail because of a later unrelated card edit. Handle lookup errors locally so we never
            // fall into the outer catch and run a duplicate 8s lookup.
            if optimisticMessages[postIdx].hasPosted {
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

            guard token == sendEpoch, let flushIdx = optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
            if optimisticMessages[flushIdx].isDirectChat && threadRootID == nil && optimisticMessages[flushIdx].needsCardFlush {
                let saved = await flushDrafts(conversationID)
                guard token == sendEpoch, let afterFlushIdx = optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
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
                optimisticMessages[afterFlushIdx].needsCardFlush = false
            }

            guard token == sendEpoch, let sendIdx = optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
            optimisticMessages[sendIdx].hasPosted = true
            let frozenDraft = optimisticMessages[sendIdx].draft

            let created = try await client.sendMessage(conversationID, draft: frozenDraft, userID: user.id, participants: chat?.participants ?? [])
            guard token == sendEpoch else { return }
            try await client.session.assertOwner(user.id, revision: revision)
            await convergeOptimistic(key: key, message: created, cleanupRevision: cleanupRevision)
        } catch {
            guard token == sendEpoch, !(error is CancellationError) else { return }
            guard let item = optimisticMessages.first(where: { $0.key == key }) else { return }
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
                    unavailableThreadRoots.insert(threadRootID)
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
                    if let idx = optimisticMessages.firstIndex(where: { $0.key == key }) {
                        optimisticMessages[idx].needsCardFlush = true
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
        guard token == sendEpoch, let idx = optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
        let failureKindStr = kind == .failedNonRetryable ? "non_retryable" : "retryable"
        optimisticMessages[idx].state = kind
        optimisticMessages[idx].errorMessage = message
        optimisticMessages[idx].errorCode = code
        optimisticMessages[idx].errorDetail = detail
        optimisticMessages[idx].draft.failureKind = failureKindStr
        optimisticMessages[idx].draft.lastError = message
        optimisticMessages[idx].draft.errorCode = code
        let item = optimisticMessages[idx]
        releaseDmBarrier(key: key, conversationID: item.conversationID)
        errors[item.conversationID] = message
        syncLegacyPending()
        if persist, let revision = try? await sessionRevision() {
            guard token == sendEpoch, optimisticMessages.contains(where: { $0.key == key }) else { return }
            let attempt = SendAttempt(conversationID: item.conversationID, sourceMessageID: nil, draft: item.draft)
            if let repository, let context = try? await repository.writeContext() {
                try? await repository.updatePendingFailure(attempt, failureKind: failureKindStr, lastError: message, errorCode: code, write: context)
            } else {
                if let stamp = try? await client.session.reserveSendAttempt(item.conversationID, userID: user.id, revision: revision) {
                    guard token == sendEpoch, optimisticMessages.contains(where: { $0.key == key }) else { return }
                    try? await client.session.saveSendAttempt(attempt, stamp: stamp, userID: user.id, revision: revision)
                }
            }
        }
    }

    func convergeOptimistic(key: String, message: ChatMessage, cleanupRevision: Int) async {
        visualKeysByMessageID[message.id] = key
        let inflightPersist = attemptPersistTasks.removeValue(forKey: key)
        inflightPersist?.cancel()
        var removedItem: OptimisticMessage?
        if let idx = optimisticMessages.firstIndex(where: { $0.key == key }) {
            removedItem = optimisticMessages.remove(at: idx)
            releaseDmBarrier(key: key, conversationID: removedItem!.conversationID)
            syncLegacyPending()
        }
        if let removedItem {
            _ = await inflightPersist?.value
            if let revision = try? await sessionRevision() {
                var cleanupDraft = removedItem.draft
                if cleanupDraft.requestBody == nil {
                    cleanupDraft.requestBody = Data("{}".utf8)
                }
                let attempt = SendAttempt(conversationID: removedItem.conversationID, sourceMessageID: nil, draft: cleanupDraft)
                try? await removeAttempt(attempt, revision: revision)
            }
        }
        if let rootID = message.thread_root_message_id ?? removedItem?.threadRootMessageID {
            let threadScope = scopeKey(conversationID: message.conversation_id, threadRootID: rootID)
            var list = liveThreadConfirmations[threadScope] ?? []
            if let existing = list.firstIndex(where: { $0.id == message.id }) {
                list[existing] = message
            } else {
                list.append(message)
            }
            liveThreadConfirmations[threadScope] = list
            liveThreadConfirmationSeq[threadScope, default: 0] += 1
        } else {
            await appendSent(message, cleanupRevision: cleanupRevision)
        }
        if !hasFailedSends(message.conversation_id) {
            errors[message.conversation_id] = nil
        }
    }

    /// Consume and clear queued live confirmations for a thread scope so reopened or multi-page
    /// threads never replay stale replies or inflate `reply_count`.
    func drainLiveThreadConfirmations(scopeKey: String) -> [ChatMessage] {
        liveThreadConfirmations.removeValue(forKey: scopeKey) ?? []
    }

    /// Clear queued confirmations for a thread scope after an authoritative server page load.
    func clearLiveThreadConfirmations(scopeKey: String) {
        liveThreadConfirmations.removeValue(forKey: scopeKey)
    }

    /// Reconcile confirmed messages from history refreshes against in-flight/failed outbox items by `client_idempotency_key`.
    func reconcileConfirmedMessages(_ messages: [ChatMessage]) {
        guard !optimisticMessages.isEmpty else { return }
        for message in messages {
            guard let clientKey = message.client_idempotency_key, !clientKey.isEmpty else { continue }
            if let idx = optimisticMessages.firstIndex(where: { $0.key == clientKey }) {
                visualKeysByMessageID[message.id] = clientKey
                let inflightPersist = attemptPersistTasks.removeValue(forKey: clientKey)
                inflightPersist?.cancel()
                let removed = optimisticMessages.remove(at: idx)
                releaseDmBarrier(key: clientKey, conversationID: removed.conversationID)
                syncLegacyPending()
                var cleanupDraft = removed.draft
                if cleanupDraft.requestBody == nil {
                    cleanupDraft.requestBody = Data("{}".utf8)
                }
                let attempt = SendAttempt(conversationID: removed.conversationID, sourceMessageID: nil, draft: cleanupDraft)
                Task { [weak self] in
                    _ = await inflightPersist?.value
                    guard let self, let revision = try? await self.sessionRevision() else { return }
                    try? await self.removeAttempt(attempt, revision: revision)
                }
            }
        }
    }

    private func clearOutboxScope(conversationID: String, threadRootID: String?, revision: Int) async {
        let matching = optimisticMessages.filter {
            $0.conversationID == conversationID && (threadRootID == nil || $0.threadRootMessageID == threadRootID)
        }
        var inflightPersists: [Task<Bool, Never>] = []
        for item in matching {
            if let persistTask = attemptPersistTasks.removeValue(forKey: item.key) {
                persistTask.cancel()
                inflightPersists.append(persistTask)
            }
            for photo in item.pendingPhotos {
                if let entry = photoUploadTasks.removeValue(forKey: photo.id) {
                    entry.task.cancel()
                }
            }
            releaseDmBarrier(key: item.key, conversationID: conversationID)
        }
        optimisticMessages.removeAll {
            $0.conversationID == conversationID && (threadRootID == nil || $0.threadRootMessageID == threadRootID)
        }
        syncLegacyPending()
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

    func interactionAttempt(_ id: String, sourceMessageID: String) -> PendingSend? {
        interactionPending[sourceMessageID].flatMap { $0.conversationID == id ? $0.draft : nil }
    }

    func submitInteraction(_ id: String, input: InteractionReplyInput, key: String) async throws -> ChatMessage {
        await attemptRestore?.value
        try requireWritable(id)
        let token = sendEpoch
        guard await flushDrafts(id) else { throw APIError(status: 0, detail: errors[id] ?? "Draft not saved") }
        guard token == sendEpoch else { throw CancellationError() }
        let source = input.source_message_id
        guard interactionPending[source] == nil, !interactionSending.contains(source) else {
            throw APIError(status: 0, detail: unconfirmedText)
        }
        interactionSending.insert(source)
        defer { if token == sendEpoch { interactionSending.remove(source) } }
        let revision = try await sessionRevision()
        guard token == sendEpoch else { throw CancellationError() }
        try requireWritable(id)
        let draft = try client.prepareMessage(PendingSend(key: key, content: "", attachments: []), userID: user.id, interaction: input)
        let attempt = SendAttempt(conversationID: id, sourceMessageID: source, draft: draft)
        try await persistAttempt(attempt, revision: revision)
        guard token == sendEpoch else { throw CancellationError() }
        interactionPending[source] = attempt
        guard let message = try await resolveAttempt(attempt, lookup: false, resend: true) else { throw APIError(status: 0, detail: unconfirmedText) }
        return message
    }

    func retryInteraction(_ id: String, sourceMessageID: String) async throws -> ChatMessage {
        try requireWritable(id)
        guard let attempt = interactionPending[sourceMessageID], attempt.conversationID == id, !interactionSending.contains(sourceMessageID) else { throw CancellationError() }
        interactionSending.insert(sourceMessageID)
        defer { interactionSending.remove(sourceMessageID) }
        guard let message = try await resolveAttempt(attempt, lookup: true, resend: true) else { throw APIError(status: 0, detail: unconfirmedText) }
        return message
    }

    /// Reopening queries durable attempts read-only without ever auto-POSTing new work.
    func recoverPending(_ id: String? = nil) async {
        await attemptRestore?.value
        if repository != nil { await reloadPending() }
        let token = sendEpoch
        let ordinaryTargets = optimisticMessages.filter {
            (id == nil || $0.conversationID == id)
                && $0.state != .failedNonRetryable
                && !$0.state.isInFlight
                && ($0.hasPosted || $0.draft.requestBody != nil)
        }
        for item in ordinaryTargets {
            guard token == sendEpoch,
                  !access.revokedChats.contains(item.conversationID),
                  !access.checkingAccess.contains(item.conversationID) else { continue }
            guard let idx = optimisticMessages.firstIndex(where: { $0.key == item.key }) else { continue }
            optimisticMessages[idx].state = .recovering
            do {
                if let committed = try await client.lookupMessageAttempt(item.conversationID, key: item.key) {
                    guard token == sendEpoch else { return }
                    let cleanupRev = (try? await repository?.executionCleanupRevision(item.conversationID)) ?? history.executionCleanupRevisions[item.conversationID] ?? 0
                    await convergeOptimistic(key: item.key, message: committed, cleanupRevision: cleanupRev)
                } else if let curIdx = optimisticMessages.firstIndex(where: { $0.key == item.key }) {
                    optimisticMessages[curIdx].state = .failedRetryable
                    if optimisticMessages[curIdx].errorMessage == nil {
                        optimisticMessages[curIdx].errorMessage = unconfirmedText
                    }
                    errors[item.conversationID] = optimisticMessages[curIdx].errorMessage
                    syncLegacyPending()
                }
            } catch {
                if let curIdx = optimisticMessages.firstIndex(where: { $0.key == item.key }) {
                    optimisticMessages[curIdx].state = .failedRetryable
                    if optimisticMessages[curIdx].errorMessage == nil {
                        optimisticMessages[curIdx].errorMessage = unconfirmedText
                    }
                    errors[item.conversationID] = optimisticMessages[curIdx].errorMessage
                    syncLegacyPending()
                }
            }
        }
        let cards = interactionPending.values.filter { id == nil || $0.conversationID == id }
        for attempt in cards {
            guard !access.revokedChats.contains(attempt.conversationID), !access.checkingAccess.contains(attempt.conversationID) else { continue }
            guard let source = attempt.sourceMessageID, !interactionSending.contains(source) else { continue }
            interactionSending.insert(source)
            _ = try? await resolveAttempt(attempt, lookup: true, resend: false)
            interactionSending.remove(source)
        }
    }

    private var unconfirmedText: String { L("发送结果尚未确认。重试会核对同一条消息。", "Delivery is unconfirmed. Retry checks the same message.") }

    private func requireWritable(_ id: String) throws {
        let chat = inbox.inspectedConversation?.id == id ? inbox.inspectedConversation : inbox.conversations.first { $0.id == id }
        guard !cleanupBlocked, unpersistedCleanups.isEmpty,
              access.canRead(id), chat?.can_write != false, chat?.dissolved_at == nil else {
            throw APIError(status: 403, detail: L("此聊天不能发送消息。", "This conversation does not allow sending."))
        }
    }

    func isGroupConversation(_ id: String) -> Bool {
        let chat = inbox.inspectedConversation?.id == id ? inbox.inspectedConversation : inbox.conversations.first { $0.id == id }
        return chat?.type == "group"
    }

    @discardableResult
    func flushDrafts(_ id: String) async -> Bool {
        // Group drafts remain private until explicit submission.
        if isGroupConversation(id) { return true }
        return await interactionDrafts.flush(id)
    }

    func isCurrent(_ attempt: SendAttempt, token: UUID) -> Bool {
        guard token == sendEpoch, !access.revokedChats.contains(attempt.conversationID), !access.checkingAccess.contains(attempt.conversationID) else { return false }
        if let source = attempt.sourceMessageID { return interactionAttempt(attempt.conversationID, sourceMessageID: source)?.key == attempt.draft.key }
        return pending[attempt.conversationID]?.key == attempt.draft.key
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
            if let source = attempt.sourceMessageID { interactionPending[source] = nil }
            else {
                pending[id] = nil
                if drafts[id] == attempt.draft.content, replies[id] == attempt.draft.reply {
                    replies[id] = nil
                    setDraft(id, "")
                } else if drafts[id] == nil {
                    drafts[id] = ""
                }
                let sentIDs = Set(attempt.draft.attachments.map(\.id))
                attachments[id]?.removeAll { sentIDs.contains($0.id) }
            }
            errors[id] = nil
            return message
        } catch {
            guard isCurrent(attempt, token: token), !(error is CancellationError) else { throw CancellationError() }
            try await client.session.assertOwner(user.id, revision: revision)
            if let api = error as? APIError, (400..<500).contains(api.status), ![408, 429].contains(api.status) {
                // A rejected background leaves the original text available for a new send.
                let restoreDraft = (api.code == "interaction_background_too_large" || attempt.draft.reply != nil) && attempt.sourceMessageID == nil
                    && drafts[id] == nil
                try await removeAttempt(attempt, revision: revision, restoreDraft: restoreDraft)
                guard isCurrent(attempt, token: token) else { throw CancellationError() }
                if let source = attempt.sourceMessageID { interactionPending[source] = nil }
                else {
                    pending[id] = nil
                    if restoreDraft, drafts[id] == nil {
                        replies[id] = attempt.draft.reply
                        drafts[id] = attempt.draft.content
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

    private func persistAttempt(_ attempt: SendAttempt, revision: Int) async throws {
        let token = sendEpoch, projection = projectionRevision
        let currentRepository = repository
        if let currentRepository {
            // The pending transaction consumes composer text, so it belongs to the same
            // chain as every draft writer, not merely to the repository's SQLite queue.
            // Freeze the request before waiting; newer composer edits remain separate.
            await flushDrafts()
            let previous = draftWriteTail
            let task = Task { [weak self] in
                await previous?.value
                guard let self, token == self.sendEpoch, projection == self.projectionRevision,
                      currentRepository === self.repository else { throw CancellationError() }
                if attempt.sourceMessageID == nil {
                    guard self.optimisticMessages.contains(where: { $0.key == attempt.draft.key }) else {
                        throw CancellationError()
                    }
                }
                try await self.client.session.assertOwner(self.user.id, revision: revision)
                let context = try await currentRepository.writeContext()
                guard token == self.sendEpoch, projection == self.projectionRevision,
                      currentRepository === self.repository else { throw CancellationError() }
                if attempt.sourceMessageID == nil {
                    guard self.optimisticMessages.contains(where: { $0.key == attempt.draft.key }) else {
                        throw CancellationError()
                    }
                }
                try self.requireWritable(attempt.conversationID)
                try await currentRepository.upsertPending(attempt, write: context)
                guard token == self.sendEpoch, projection == self.projectionRevision else { throw CancellationError() }
                try self.requireWritable(attempt.conversationID)
            }
            draftWriteTail = Task { _ = try? await task.value }
            try await task.value
        } else {
            let stamp = try await client.session.reserveSendAttempt(attempt.conversationID, userID: user.id, revision: revision)
            guard token == sendEpoch, projection == projectionRevision else { throw CancellationError() }
            if attempt.sourceMessageID == nil {
                guard optimisticMessages.contains(where: { $0.key == attempt.draft.key }) else {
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

    private func removeAttempt(_ attempt: SendAttempt, revision: Int, restoreDraft: Bool = false) async throws {
        if let repository {
            try await client.session.assertOwner(user.id, revision: revision)
            let context = try await repository.writeContext()
            try await repository.removePending(attempt, restoreDraft: restoreDraft, write: context)
        } else {
            try await client.session.removeSendAttempt(attempt, userID: user.id, revision: revision)
        }
    }

    func sessionRevision() async throws -> Int {
        let revision = await client.session.revision()
        if let ownerRevision, ownerRevision != revision { throw CancellationError() }
        try await client.session.assertOwner(user.id, revision: revision)
        ownerRevision = revision
        return revision
    }

    func clearPending(_ id: String) {
        for item in optimisticMessages where item.conversationID == id {
            attemptPersistTasks.removeValue(forKey: item.key)?.cancel()
            for photo in item.pendingPhotos {
                if let entry = photoUploadTasks.removeValue(forKey: photo.id) {
                    entry.task.cancel()
                }
            }
            releaseDmBarrier(key: item.key, conversationID: id)
        }
        optimisticMessages.removeAll { $0.conversationID == id }
        for (scope, task) in scopeTasks where scope.hasPrefix("\(id)::") {
            task.cancel()
            scopeTasks.removeValue(forKey: scope)
        }
        syncLegacyPending()
        for (source, attempt) in interactionPending where attempt.conversationID == id {
            interactionPending[source] = nil; interactionSending.remove(source)
        }
    }
}
