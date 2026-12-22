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

    var conversations: [Conversation] = []
    var inspectedConversation: Conversation?
    var openThreadRoot: String?
    var pendingThreadTarget: PendingThreadTarget?
    var threadRevision = 0
    private var notifiedDedupeKeys: [String] = []
    var taskCardsRevision = 0
    var joinRequestsRevision = 0
    var timelines: [String: [TimelineItem]] = [:]
    var unreadThreads: [String: [UnreadThreadSummary]] = [:]
    private var receivedTimelineResults: Set<String> = []
    var before: [String: String] = [:]
    /// Conversations with a known incomplete local window: older history needs the network.
    var olderNeedsNetwork: Set<String> = []
    var drafts: [String: String] = [:]
    var draftTaskLinks: [String: [DraftTaskLink]] = [:]
    var draftEmojis: [String: [DraftEmoji]] = [:]
    var threadDrafts: [String: String] = [:]
    var threadDraftTaskLinks: [String: [DraftTaskLink]] = [:]
    var threadDraftEmojis: [String: [DraftEmoji]] = [:]
    private(set) var replies: [String: ChatReply] = [:]
    var messageLocation: ChatMessageLocation?
    struct CachedMessagePreview: Equatable {
        let item: MessagePreviewItem
        let fetchedAt: Date
    }
    var messagePreviews: [String: CachedMessagePreview] = [:]
    var messagePreviewRevision = UUID()
    private var inflightMessagePreviewKeys: Set<String> = []
    private static let messagePreviewTTL: TimeInterval = 60

    func cachedMessagePreview(conversationID: String, messageID: String) -> MessagePreviewItem? {
        messagePreviews["\(conversationID)\0\(messageID)"]?.item
    }

    func invalidateMessagePreviews(conversationID: String? = nil, messageID: String? = nil) {
        if let conversationID {
            let prefix = "\(conversationID)\0"
            if let messageID {
                messagePreviews.removeValue(forKey: "\(prefix)\(messageID)")
            } else {
                messagePreviews = messagePreviews.filter { !$0.key.hasPrefix(prefix) }
            }
        } else {
            messagePreviews.removeAll()
        }
        messagePreviewRevision = UUID()
    }

    func ensureMessagePreviews(_ references: [MessageReferenceParser.ExtractedReference]) async {
        let now = Date()
        var pending: [MessagePreviewRefInput] = []
        var pendingKeys: [String] = []
        var seen: Set<String> = []
        for ref in references {
            let key = "\(ref.conversationID)\0\(ref.messageID)"
            guard !seen.contains(key), !inflightMessagePreviewKeys.contains(key) else { continue }
            seen.insert(key)
            if let cached = messagePreviews[key], now.timeIntervalSince(cached.fetchedAt) < Self.messagePreviewTTL {
                continue
            }
            pending.append(MessagePreviewRefInput(conversation_id: ref.conversationID, message_id: ref.messageID))
            pendingKeys.append(key)
        }
        guard !pending.isEmpty else { return }
        for key in pendingKeys { inflightMessagePreviewKeys.insert(key) }
        defer { for key in pendingKeys { inflightMessagePreviewKeys.remove(key) } }

        let token = epoch
        let viewerID = user.id
        for start in stride(from: 0, to: pending.count, by: 20) {
            let end = min(start + 20, pending.count)
            let chunk = Array(pending[start..<end])
            do {
                let response = try await client.resolveMessagePreviews(chunk)
                guard token == epoch, user.id == viewerID else { return }
                let fetchedAt = Date()
                let byKey = Dictionary(uniqueKeysWithValues: response.items.map { ("\($0.conversation_id)\0\($0.message_id)", $0) })
                for item in chunk {
                    let key = "\(item.conversation_id)\0\(item.message_id)"
                    let resolved = byKey[key] ?? MessagePreviewItem(
                        conversation_id: item.conversation_id,
                        message_id: item.message_id,
                        status: "unavailable",
                        conversation_title: nil,
                        conversation_type: nil,
                        thread_root_message_id: nil,
                        sender: nil,
                        content_excerpt: nil,
                        sticker: nil,
                        created_at: nil,
                        attachments: nil,
                        is_interactive: nil
                    )
                    messagePreviews[key] = CachedMessagePreview(item: resolved, fetchedAt: fetchedAt)
                }
            } catch {
                // Keep quiet on transient network failures so normal chat scrolling stays smooth.
            }
        }
    }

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
    @ObservationIgnored private var unpersistedCleanups: [String: ChatAttemptPersistence.CleanupKind] = [:]
    @ObservationIgnored private var cleanupBlocked = false
    let interactionDrafts: InteractionDraftCoordinator
    private(set) var interactionEpoch = UUID()
    var interactionSending: Set<String> = []
    var sending: Set<String> = []
    var errors: [String: String] = [:]
    /// Cached agent contacts keyed by agent_id so chat list rows and conversation health banners stay live.
    private(set) var agentContacts: [String: Contact] = [:]
    @ObservationIgnored private var agentContactRead: UUID?
    @ObservationIgnored private var agentContactRefresh: Task<Void, Never>?
    struct ComposeRequest: Identifiable {
        let id = UUID()
        let target: String
        let text: String
    }
    var composeRequest: ComposeRequest?
    // A wait is valid only for the live selection. Never restore it from the offline timeline.
    private(set) var currentWait: (messageID: String, wait: ChatAgentWait, received: Date)?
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
    /// Content phase: whether anything can be shown. Independent of the connection.
    var listPhase: ChatListPhase = .loadingFirst
    /// Connection phase: how the correction is going.
    var connection: ConnectionState = .starting {
        didSet {
            if connection != .online { currentWait = nil }
            continuity.updateTransport(connection, now: continuityTiming.now())
            scheduleContinuityDeadline()
        }
    }
    private(set) var continuity = ChatConnectionContinuity()
    @ObservationIgnored private let reconnectSleep: @Sendable (TimeInterval) async throws -> Void
    @ObservationIgnored private let continuityTiming: ChatContinuityTiming
    @ObservationIgnored private var continuityTimer: Task<Void, Never>?
    @ObservationIgnored private var continuityTimerID = UUID()
    private(set) var continuityDeadline: Date?
    @ObservationIgnored private var continuitySuspended = false
    private var continuityRevision = UUID()
    /// Unconfirmed sends waiting for the first successful sync to resolve their conversation.
    var pendingCount = 0
    var lastFullAt: String?
    var storage: ChatStorageState = .opening
    // Replacing the shared business notice also retires the old preference/read-all retry. A late
    // successful action must never clear a newer draft/storage/Mute failure with the same text.
    var listError: String? { didSet { failedPreference = nil; failedReadAllID = nil } }
    private struct PreferenceOperation {
        let id: String
        let key: String
        let value: Bool
        var scope: String { "\(id):\(key)" }
    }
    @ObservationIgnored private var failedPreference: PreferenceOperation?
    @ObservationIgnored private var failedReadAllID: String?
    @ObservationIgnored private var preferenceOwners: [String: UUID] = [:]
    var banner: ChatBanner?
    var checkingAccess: Set<String> = []
    private var cursor: Int?
    private var epoch = UUID()
    @ObservationIgnored private var streamStop: Task<Void, Never>?
    @ObservationIgnored private var foregroundCorrection: Task<Void, Never>?
    @ObservationIgnored private var foregroundCorrectionID: UUID?
    private var projectionRevision = UUID()
    /// An authoritative discard retires reads, not unrelated frozen send ownership.
    private var discardReadRevision = UUID()
    @ObservationIgnored private var threadAccessGeneration = UUID()
    private struct CachedThreadMemoryEntry {
        var window: CachedThreadWindow
        let cleanupRevision: Int
        let accessGeneration: UUID
    }
    @ObservationIgnored private var recentThreadWindows: [String: CachedThreadMemoryEntry] = [:]
    @ObservationIgnored private var recentThreadOrder: [String] = []
    private static let recentThreadMemoryLimit = 16
    @ObservationIgnored private var readSequence: UInt64 = 0
    @ObservationIgnored private var latestReadResult: [ChatReadScope: UInt64] = [:]

    /// Freeze the partition and snapshot generation before IO, never after a response arrives.
    private struct ReadRequest {
        let sequence: UInt64
        let epoch: UUID
        let revision: UUID
        let discardRevision: UUID
        let repository: ChatRepository?
        let context: ChatWriteContext?
    }

    private func readRequest() async throws -> ReadRequest {
        guard !cleanupBlocked else {
            throw ChatRepositoryError.databaseUnavailable(L("本机内容仍需清理，请重试。", "Local cleanup is still pending; retry storage."))
        }
        let token = epoch, revision = projectionRevision, discardRevision = discardReadRevision, repository = repository
        let context = try await repository?.writeContext()
        guard token == epoch, revision == projectionRevision, discardRevision == discardReadRevision else { throw CancellationError() }
        readSequence += 1
        return ReadRequest(sequence: readSequence, epoch: token, revision: revision, discardRevision: discardRevision, repository: repository, context: context)
    }

    private func isCurrent(_ request: ReadRequest) async -> Bool {
        guard !Task.isCancelled, request.epoch == epoch, request.revision == projectionRevision,
              request.discardRevision == discardReadRevision, request.repository === repository else { return false }
        if let repository = request.repository {
            guard let context = try? await repository.writeContext(), context == request.context else { return false }
        }
        return !Task.isCancelled && request.epoch == epoch && request.revision == projectionRevision && request.discardRevision == discardReadRevision
    }
    private var sendEpoch = UUID()
    private var ownerRevision: Int?
    private let isForeground: @MainActor () -> Bool
    private var stream: UserStream
    private var discarded: Set<String> = []
    private(set) var revokedChats: Set<String> = []
    private var dirtyChats: Set<String> = []
    private var executionCleanupRevisions: [String: Int] = [:]
    /// Permanent facts survive list churn/degraded storage, but never an owner reset.
    private var knownDeletedActorIDs: Set<String> = []
    static let maxReadingPositionBridgePages = 5
    private static let nonListStreamingEventTypes: Set<String> = [
        "message.delta",
        "thinking.segment",
        "reply_process.updated",
        "reply_process.upserted",
        "tool_call.upserted",
        "tool_call.completed",
    ]

    static func isPureStreamingDeltaEvent(_ event: UserEvent) -> Bool {
        guard let type = event.event_type, nonListStreamingEventTypes.contains(type) else { return false }
        return event.notification_hint == nil
    }

    static func shouldRefreshConversationList(for event: UserEvent, hasLoadedList: Bool) -> Bool {
        if !hasLoadedList { return true }
        return !isPureStreamingDeltaEvent(event)
    }

    private var readingPositions: [String: String] = [:]
    private var pendingReadingPositions: [String: String] = [:]
    var restoreReadingPositions: [String: String] = [:]
    private var needsList = false
    @ObservationIgnored private var pendingPersistedCursor: Int?
    private var refreshTask: Task<Void, Never>?
    @ObservationIgnored private var threadRefresh: Task<Void, Never>?
    @ObservationIgnored private var pendingThreadRoots: Set<String> = []
    @ObservationIgnored private var threadReads: [UInt64: (chat: String, counts: [String: Int])] = [:]
    private var accessRecovery: Task<Void, Never>?
    @ObservationIgnored private var deliveryTask: Task<Void, Never>?
    @ObservationIgnored private var pendingDelivery: Set<String> = []
    @ObservationIgnored private var attemptRestore: Task<Void, Never>?
    @ObservationIgnored private var draftFlush: Task<Void, Never>?
    @ObservationIgnored private var draftWriteTail: Task<Void, Never>?
    @ObservationIgnored private var queuedDrafts: [String: String] = [:]
    @ObservationIgnored private var dirtyDraftIDs: Set<String> = []
    private var notificationFloor = 0
    private var storageController: ChatStorageController?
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

    func connectionPresentation(_ surface: ChatConnectionSurface) -> ChatConnectionPresentation? {
        _ = continuityRevision // One deadline wake invalidates observation, not a per-second ticker.
        let hasContent: Bool
        switch surface {
        case .list: hasContent = listPhase == .loaded || listPhase == .empty
        case .conversation(let id):
            hasContent = !checkingAccess.contains(id) && (timelinePhase(id) == .loaded || timelinePhase(id) == .empty)
        }
        return continuity.presentation(surface: surface, now: continuityTiming.now(), hasContent: hasContent)
    }

    func readFailureBody(_ scope: ChatReadScope) -> String {
        if let failure = continuity.readFailures[scope] {
            if failure.isTemporary, case .unavailable = failure.failure {
                return ChatConnectionText.loadFailureBody(.unavailable(status: 503))
            }
            return failure.message
        }
        return ChatConnectionText.loadFailureBody(connection)
    }

    /// Retry only corrections that actually failed on this surface. Transport reconnect is
    /// owned by run's existing backoff, never by an extra UI reconnect loop.
    func retryConnectionReads(_ surface: ChatConnectionSurface, loadEarlier: (() async -> Void)? = nil) async {
        let scopes: [ChatReadScope]
        switch surface {
        case .list: scopes = [.list]
        case .conversation(let id): scopes = [.access(id), .detail(id), .timeline(id), .earlier(id)]
        }
        let failed = Set(continuity.readFailures.keys)
        let token = epoch
        // Authority must recover before loadChat, which correctly refuses reads while access
        // is inconclusive. Dictionary iteration could otherwise make Retry silently skip it.
        for scope in scopes where failed.contains(scope) {
            guard token == epoch, !Task.isCancelled else { return }
            guard continuity.readFailures[scope] != nil else { continue }
            switch scope {
            case .list: await loadConversations()
            case .detail(let id): await inspectConversation(id)
            case .timeline(let id): await loadChat(id)
            case .earlier(let id):
                if let loadEarlier { await loadEarlier() }
                else { await loadChat(id, older: true) }
            case .access(let id): await retryAccess(id)
            }
        }
    }

    private func acceptReadResult(_ scope: ChatReadScope, request: ReadRequest) -> Bool {
        guard request.epoch == epoch, request.sequence >= (latestReadResult[scope] ?? 0) else { return false }
        latestReadResult[scope] = request.sequence
        return true
    }

    private func recordReadFailure(_ scope: ChatReadScope, error: Error, request: ReadRequest) {
        guard !(error is CancellationError), (error as? ChatRepositoryError) != .staleWrite else { return }
        let failure = ChatFailure.from(error)
        if failure == .unauthorized || failure == .deactivated {
            connection = failure.connection ?? connection
            return
        }
        guard acceptReadResult(scope, request: request) else { return }
        if case .timeline(let id) = scope, id == selectedID { currentWait = nil }
        // Protocol/local correction failures also belong to the read, not to a failed send or
        // pin operation. Their no-cache state must finish without diagnosing a network fault.
        // Known authority refusals are handled by the caller before reaching this adapter.
        let status = (error as? APIError)?.status
        let temporary = error is URLError || status == 0 || status == 408 || status == 429 || status.map { (500...599).contains($0) } == true
        continuity.readFailed(scope, failure: failure, message: error.localizedDescription,
                              now: continuityTiming.now(), isTemporary: temporary)
        scheduleContinuityDeadline()
    }

    private func readSucceeded(_ scope: ChatReadScope, request: ReadRequest? = nil) {
        if let request, !acceptReadResult(scope, request: request) { return }
        continuity.readSucceeded(scope)
        scheduleContinuityDeadline()
    }

    private func fullSyncSucceeded(_ request: ReadRequest) {
        readSucceeded(.list, request: request)
        for scope in Array(continuity.readFailures.keys) {
            if case .access(let id) = scope, !checkingAccess.contains(id) { readSucceeded(scope, request: request) }
        }
    }

    private func cancelContinuityDeadline() {
        continuityTimerID = UUID()
        continuityTimer?.cancel(); continuityTimer = nil; continuityDeadline = nil
    }

    private func scheduleContinuityDeadline() {
        guard !continuitySuspended else { return }
        let now = continuityTiming.now()
        let deadline = continuity.nextDeadline(after: now)
        guard deadline != continuityDeadline else { return }
        cancelContinuityDeadline()
        guard let deadline else { return }
        continuityDeadline = deadline
        let timerID = continuityTimerID, token = epoch, timing = continuityTiming
        continuityTimer = Task { [weak self] in
            do { try await timing.sleep(max(0, deadline.timeIntervalSince(now))) } catch { return }
            guard let self, !Task.isCancelled, token == self.epoch, timerID == self.continuityTimerID else { return }
            self.continuityTimer = nil; self.continuityDeadline = nil
            self.continuityRevision = UUID()
            self.scheduleContinuityDeadline()
        }
    }

    func timelinePhase(_ id: String) -> ChatTimelinePhase {
        if (timelines[id] ?? []).contains(where: { $0.message != nil }) { return .loaded }
        if receivedTimelineResults.contains(id) { return .empty }
        if let failure = continuity.readFailures[.timeline(id)] {
            return failure.isTemporary ? .needsConnection : .failed
        }
        switch connection {
        case .offline, .unavailable: return .needsConnection
        default: return .loadingFirst
        }
    }

    init(client: IMClient, user: AuthUser, controller: ChatStorageController? = nil,
         continuityTiming: ChatContinuityTiming = ChatContinuityTiming(), stream: UserStream? = nil,
         reconnectSleep: @escaping @Sendable (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) },
         isForeground: @escaping @MainActor () -> Bool = { UIApplication.shared.applicationState != .background }) {
        self.client = client; self.user = user; self.stream = stream ?? UserStream(client: client)
        self.continuityTiming = continuityTiming
        self.reconnectSleep = reconnectSleep
        self.isForeground = isForeground
        self.interactionDrafts = InteractionDraftCoordinator(client: client, userID: user.id)
        self.storageController = controller
        self.continuity.updateTransport(.starting, now: continuityTiming.now())
        if let controller { controller.attach(self) } else { scheduleAttemptRestore() }
    }

    /// Storage state transitions come from the controller only.
    func bind(storage next: ChatStorageState, seed: ChatBootstrapSeed? = nil) {
        let previous = repository
        storage = next
        if previous !== repository {
            projectionRevision = UUID()
            evictAllThreadCache()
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
        } catch { listError = error.localizedDescription }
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
            revokedChats.formUnion(revoked)
        }
    }

    /// The controller loads this before RootTabs exists, so its very first frame has rows.
    /// This applies value types only; no synchronous file/SQLite work happens on MainActor.
    private func applySeed(_ seed: ChatBootstrapSeed) {
        conversations = normalizingDeletedActors(seed.conversations)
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
        if cursor == nil, seed.connection.maxEventID > 0 { cursor = seed.connection.maxEventID }
        if listPhase == .loadingFirst, !conversations.isEmpty { listPhase = .loaded }
        if connection == .starting, !conversations.isEmpty { connection = .localOnly }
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
            listError = error.localizedDescription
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
            listError = error.localizedDescription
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
        guard !revokedChats.contains(id), !checkingAccess.contains(id) else { return }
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
                guard self.drafts[id] != nil, !self.revokedChats.contains(id) else { continue }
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
                self.listError = failure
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
        invalidateMessagePreviews()
        inflightMessagePreviewKeys.removeAll()
        if let pending = pendingPersistedCursor, let target = repository {
            pendingPersistedCursor = nil
            Task {
                if let context = try? await target.writeContext() {
                    try? await target.advanceCursor(pending, write: context)
                }
            }
        }
        epoch = UUID(); refreshTask?.cancel(); refreshTask = nil
        agentContactRead = nil
        agentContactRefresh?.cancel(); agentContactRefresh = nil
        foregroundCorrection?.cancel(); foregroundCorrection = nil; foregroundCorrectionID = nil
        continuitySuspended = true
        cancelContinuityDeadline()
        accessRecovery?.cancel(); accessRecovery = nil
        deliveryTask?.cancel(); deliveryTask = nil
        stopStream()
    }

    private func stopStream() {
        let previous = streamStop
        streamStop = Task {
            await previous?.value
            await stream.stop()
        }
    }

    /// Reset every projection to its initial value; durable rows are the controller's business.
    func resetProjection() {
        sendEpoch = UUID(); interactionEpoch = UUID(); projectionRevision = UUID()
        messagePreviews.removeAll()
        inflightMessagePreviewKeys.removeAll()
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
        pendingDelivery.removeAll()
        timelines = [:]; unreadThreads = [:]; drafts = [:]; draftTaskLinks = [:]; draftEmojis = [:]; threadDrafts = [:]; threadDraftTaskLinks = [:]; threadDraftEmojis = [:]; replies = [:]; messageLocation = nil; attachments = [:]; draftPhotos = [:]; uploadDrafts = [:]
        threadDraftPhotos = [:]; threadUploadedFiles = [:]; threadUploadDrafts = [:]; threadReplies = [:]
        optimisticMessages = []; liveThreadConfirmations = [:]; liveThreadConfirmationSeq = [:]; unavailableThreadRoots = []; visualKeysByMessageID = [:]
        syncLegacyPending()
        conversations = []
        inspectedConversation = nil; openThreadRoot = nil; before = [:]; olderNeedsNetwork = []; receivedTimelineResults = []
        interactionPending = [:]; interactionSending = []; sending = []
        discarded = []; revokedChats = []; checkingAccess = []; selectedID = nil; interactionDrafts.clear(); composeRequest = nil; banner = nil
        pendingThreadTarget = nil; notifiedDedupeKeys = []
        listPhase = .loadingFirst; connection = .starting; pendingCount = 0; lastFullAt = nil; listError = nil; failedReadAllID = nil
        cursor = nil; needsList = false; pendingPersistedCursor = nil; dirtyChats = []
        errors = [:]; preferenceOwners = [:]; agentContacts = [:]
        continuity = ChatConnectionContinuity()
        latestReadResult = [:]
        cancelContinuityDeadline()
        executionCleanupRevisions = [:]; knownDeletedActorIDs = []; readingPositions = [:]; pendingReadingPositions = [:]; restoreReadingPositions = [:]
        taskCardsRevision = 0
        evictAllThreadCache()
    }

    func isThreadMessageDiscarded(_ id: String) -> Bool { discarded.contains(id) }

    func threadCleanupRevision(_ conversationID: String) -> Int { executionCleanupRevisions[conversationID] ?? 0 }

    private func isEligibleForThreadCache(_ conversationID: String) -> Bool {
        let chat = (inspectedConversation?.id == conversationID ? inspectedConversation : conversations.first { $0.id == conversationID })
        guard let chat else { return false }
        let isMember = chat.is_member ?? chat.participant_ids.contains(user.id)
        return isMember && chat.dissolved_at == nil && chat.is_observer != true
    }

    private func threadCacheKey(_ conversationID: String, _ rootID: String) -> String {
        "\(conversationID)::\(rootID)"
    }

    private func storeInMemoryThreadWindow(_ window: CachedThreadWindow, conversationID: String, rootID: String, cleanupRevision: Int, generation: UUID) {
        guard !cleanupBlocked, !connection.requiresSignOut,
              !checkingAccess.contains(conversationID), !revokedChats.contains(conversationID),
              !discarded.contains(rootID), !unavailableThreadRoots.contains(rootID),
              isEligibleForThreadCache(conversationID),
              cleanupRevision == threadCleanupRevision(conversationID),
              generation == threadAccessGeneration,
              let cleaned = window.filteringDiscarded(discarded), !cleaned.isEmpty else { return }
        let key = threadCacheKey(conversationID, rootID)
        recentThreadWindows[key] = CachedThreadMemoryEntry(window: cleaned, cleanupRevision: cleanupRevision, accessGeneration: generation)
        recentThreadOrder.removeAll { $0 == key }
        recentThreadOrder.append(key)
        while recentThreadOrder.count > Self.recentThreadMemoryLimit {
            let oldest = recentThreadOrder.removeFirst()
            recentThreadWindows.removeValue(forKey: oldest)
        }
    }

    private func evictThreadCache(conversationID: String) {
        let prefix = "\(conversationID)::"
        recentThreadWindows = recentThreadWindows.filter { !$0.key.hasPrefix(prefix) }
        recentThreadOrder.removeAll { $0.hasPrefix(prefix) }
    }

    private func evictThreadCache(conversationID: String, rootID: String) {
        let key = threadCacheKey(conversationID, rootID)
        recentThreadWindows.removeValue(forKey: key)
        recentThreadOrder.removeAll { $0 == key }
    }

    private func evictAllThreadCache() {
        recentThreadWindows.removeAll()
        recentThreadOrder.removeAll()
    }

    private func pruneIneligibleThreadCaches(for chats: [Conversation]) {
        for chat in chats {
            let isMember = chat.is_member ?? chat.participant_ids.contains(user.id)
            if !isMember || chat.dissolved_at != nil || chat.is_observer == true {
                evictThreadCache(conversationID: chat.id)
            }
        }
    }

    private func removeDiscardedMessageFromThreadCache(conversationID: String?, messageID: String) {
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

    /// Synchronously returns a sanitized, authorized in-memory thread window for Frame-0 painting.
    func inMemoryThreadWindow(conversationID: String, rootID: String) -> CachedThreadWindow? {
        guard !cleanupBlocked, !connection.requiresSignOut,
              !checkingAccess.contains(conversationID), !revokedChats.contains(conversationID),
              !discarded.contains(rootID), !unavailableThreadRoots.contains(rootID),
              isEligibleForThreadCache(conversationID) else { return nil }
        let key = threadCacheKey(conversationID, rootID)
        guard let entry = recentThreadWindows[key],
              entry.cleanupRevision == threadCleanupRevision(conversationID),
              entry.accessGeneration == threadAccessGeneration else { return nil }
        return entry.window.filteringDiscarded(discarded)
    }

    /// Loads the structured cached window from local SQLite (and warms in-memory LRU if authorized).
    func cachedThreadWindow(conversationID: String, rootID: String) async -> CachedThreadWindow? {
        if let memory = inMemoryThreadWindow(conversationID: conversationID, rootID: rootID) {
            return memory
        }
        guard !cleanupBlocked, !connection.requiresSignOut,
              !checkingAccess.contains(conversationID), !revokedChats.contains(conversationID),
              !discarded.contains(rootID), !unavailableThreadRoots.contains(rootID),
              isEligibleForThreadCache(conversationID),
              let request = try? await readRequest(), let repository = request.repository else { return nil }
        let revision = threadCleanupRevision(conversationID), generation = threadAccessGeneration
        let loaded = try? await repository.cachedThreadWindow(conversationID, rootID: rootID)
        guard await isCurrent(request), generation == threadAccessGeneration, revision == threadCleanupRevision(conversationID),
              !cleanupBlocked, !connection.requiresSignOut,
              !checkingAccess.contains(conversationID), !revokedChats.contains(conversationID),
              !discarded.contains(rootID), !unavailableThreadRoots.contains(rootID),
              isEligibleForThreadCache(conversationID),
              let filtered = loaded?.filteringDiscarded(discarded), !filtered.isEmpty else { return nil }
        storeInMemoryThreadWindow(filtered, conversationID: conversationID, rootID: rootID, cleanupRevision: revision, generation: generation)
        return filtered
    }

    func readThreadPage(conversationID: String, rootID: String, before: String? = nil,
                        fromCursor: String? = nil, limit: Int = 15) async throws -> ThreadPage {
        let request = try await readRequest()
        let revision = threadCleanupRevision(conversationID), generation = threadAccessGeneration
        func checkAccess() throws {
            guard !revokedChats.contains(conversationID), !discarded.contains(rootID) else {
                throw APIError(status: 404, detail: "thread root is not available")
            }
            guard !checkingAccess.contains(conversationID), revision == threadCleanupRevision(conversationID),
                  generation == threadAccessGeneration else { throw CancellationError() }
        }
        try checkAccess()
        let page: ThreadPage
        do {
            page = try await client.threadMessages(conversationID, root: rootID, before: before, fromCursor: fromCursor, limit: limit)
        } catch let error as APIError where error.isThreadUnavailable {
            guard await isCurrent(request) else { throw CancellationError() }
            try checkAccess()
            threadAccessGeneration = UUID()
            // The thread route checks conversation access first, then looks up the root.
            if error.status == 403 || (error.status == 404 && error.detail == "conversation_id not found") {
                await revokeConversation(conversationID, reason: .detailForbidden)
            } else {
                evictThreadCache(conversationID: conversationID, rootID: rootID)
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
                      !discarded.contains(message.id) else { return nil }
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

    private func cancelThreadRefresh() {
        threadRefresh?.cancel()
        threadRefresh = nil
        pendingThreadRoots.removeAll()
    }

    /// Start immediately. Events received during a fetch belong to the next batch,
    /// including another event for a root that is already being fetched.
    private func scheduleThreadRefresh(_ id: String, root: String) {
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
              timelines[conversationID]?.contains(where: { $0.message?.id == rootID }) == true,
              let request = try? await readRequest() else { return }
        threadReads[request.sequence] = (conversationID, [:])
        defer { threadReads[request.sequence] = nil }
        let path = "/im/v1/conversations/\(conversationID.pathComponent)/messages/\(rootID.pathComponent)"
        guard let detail = try? await client.get(path) as MessageDetailEnvelope, await isCurrent(request),
              !revokedChats.contains(conversationID), !checkingAccess.contains(conversationID),
              detail.execution_cleanup_revision >= threadCleanupRevision(conversationID),
              let index = timelines[conversationID]?.firstIndex(where: { $0.message?.id == rootID }) else { return }
        var updated = detail.message
        if let remaining = threadReads[request.sequence]?.counts[rootID] { updated.thread?.unread_count = remaining }
        timelines[conversationID]?[index].message = updated
    }

    /// Only reads which overlapped the event need its watermark. The next server
    /// request is authoritative again, including replies sent after the read.
    private func applyingThreadReads(_ list: [UnreadThreadSummary], request: ReadRequest) -> [UnreadThreadSummary] {
        guard let counts = threadReads[request.sequence]?.counts, !counts.isEmpty else { return list }
        return list.compactMap { item in
            guard let remaining = counts[item.root_message_id] else { return item }
            guard remaining > 0 else { return nil }
            var updated = item
            updated.unread_count = remaining
            return updated
        }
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
        guard !checkingAccess.contains(id), !revokedChats.contains(id) else { return nil }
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
        guard !checkingAccess.contains(id), !revokedChats.contains(id),
              inspectedConversation?.id == id || conversations.contains(where: { $0.id == id }) else { return }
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
        guard !checkingAccess.contains(id), !revokedChats.contains(id),
              let index = threadUploadDrafts[key]?.firstIndex(where: { $0.id == uploadID }),
              let item = threadUploadDrafts[key]?[index], let data = item.data,
              item.retryable, !item.uploading, (item.retryAt ?? .distantPast) <= Date() else { return }
        threadUploadDrafts[key]?[index].uploading = true
        threadUploadDrafts[key]?[index].error = nil
        do {
            let attachment = try await client.upload(data, fileName: item.fileName, contentType: item.contentType, conversationID: id)
            guard !revokedChats.contains(id),
                  inspectedConversation?.id == id || conversations.contains(where: { $0.id == id }),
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

    /// Resolve a pending thread jump scoped strictly to `conversationID`, decoding the
    /// `{ message, execution_cleanup_revision }` detail envelope when outside the loaded window.
    func resolvePendingThreadRoot(conversationID: String) async -> ChatMessage? {
        guard let target = pendingThreadTarget, target.conversationID == conversationID else { return nil }
        if let found = timelines[conversationID]?.compactMap(\.message).first(where: { $0.id == target.rootMessageID }) {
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

    func run() async {
        guard !connection.requiresSignOut else { return }
        let token = epoch
        await streamStop?.value
        guard token == epoch, !Task.isCancelled else { return }
        // Foreground is one of the three retry points for an unopenable partition.
        if case .degraded = storage { await retryStorage() }
        guard token == epoch, !Task.isCancelled else { return }
        continuitySuspended = false
        continuity.updateTransport(connection, now: continuityTiming.now())
        scheduleContinuityDeadline()
        var attempt = 0
        defer {
            if token == epoch {
                foregroundCorrection?.cancel()
                foregroundCorrection = nil
                foregroundCorrectionID = nil
                stopStream()
            }
        }
        await loadSeed()
        await reloadPending()
        while !Task.isCancelled && token == epoch {
            do {
                connection = listPhase == .loaded ? .syncing : .starting
                let currentUser = try await client.session.updateUser()
                guard token == epoch, !Task.isCancelled else { return }
                guard currentUser.accountEnabled else { connection = .deactivated; return }
                confirmMessageDelivery([])
                let request = try await readRequest()
                let sync: SyncSnapshot
                do {
                    sync = try await client.get("/im/v1/sync")
                    guard await isCurrent(request) else { continue }
                    try await applySnapshot(sync, request: request, deferSelectedDetail: true)
                } catch {
                    guard token == epoch, !Task.isCancelled else { return }
                    recordReadFailure(.list, error: error, request: request)
                    throw error
                }
                guard token == epoch, !Task.isCancelled else { return }
                guard !connection.requiresSignOut else { return }
                // A content snapshot cannot prove that the real-time stream is usable.
                fullSyncSucceeded(request)
                contactsChanged(nil)
                notificationFloor = sync.max_event_id
                if cursor == nil { cursor = sync.max_event_id }
                correctForegroundContent(epoch: token)
                let events = try await stream.connect(after: cursor ?? sync.max_event_id, contactsRevision: sync.contacts_revision)
                guard token == epoch, !Task.isCancelled, !connection.requiresSignOut else { return }
                _ = try? await client.session.updateUser()
                guard token == epoch, !Task.isCancelled, !connection.requiresSignOut else { return }
                connection = .online; attempt = 0
                invalidateMessagePreviews()
                NotificationCenter.default.post(name: .nanoTaskAccessReset, object: client)
                var needsResync = false
                for try await event in events {
                    guard token == epoch, !Task.isCancelled else { return }
                    if event.op == "membership_changed" {
                        let id = event.data?["conversation_id"].stringValue
                        invalidateMessagePreviews(conversationID: id)
                        NotificationCenter.default.post(name: .nanoTaskAccessReset, object: client)
                        if let id {
                            await verifyAccess(id)
                        } else {
                            needsList = true; scheduleRefresh()
                        }
                        continue
                    }
                    if event.op == "resync_required" {
                        needsResync = true
                        invalidateMessagePreviews()
                        cursor = nil
                        break
                    }
                    if event.op == "event" { await consume(event) }
                }
                if !needsResync {
                    throw URLError(.networkConnectionLost)
                }
            } catch {
                guard token == epoch, !Task.isCancelled else { return }
                if error is CancellationError || (error as? ChatRepositoryError) == .staleWrite { continue }
                if let api = error as? APIError, api.code == "stream_replaced" {
                    connection = .unavailable(status: api.status)
                    if !isForeground() {
                        // Pause cleanly while backgrounded; NanoIMApp restarts run() when scenePhase becomes .active.
                        return
                    }
                    let delay = max(api.retryAfter, 30)
                    attempt = max(attempt, 1)
                    try? await reconnectSleep(delay)
                    continue
                }
                let failure = ChatFailure.from(error)
                if listPhase == .loadingFirst { listPhase = .failed }
                switch failure {
                case .unauthorized, .deactivated:
                    connection = failure.connection ?? .unauthorized
                    return
                case .forbidden:
                    // Conversation-scoped failures are handled where the conversation is known.
                    connection = .offline(attempt: attempt, nextRetryAt: nil)
                case .offline:
                    connection = .offline(attempt: attempt, nextRetryAt: Date().addingTimeInterval(max((error as? APIError)?.retryAfter ?? 0, min(30, pow(2, Double(attempt))))))
                case .unavailable(let status):
                    connection = .unavailable(status: status)
                }
                let delay = max((error as? APIError)?.retryAfter ?? 0, min(30, pow(2, Double(attempt))))
                attempt += 1
                try? await reconnectSleep(delay)
            }
        }
    }

    /// Neither a slow content read nor a failed socket handshake should block the other.
    private func correctForegroundContent(epoch token: UUID) {
        foregroundCorrection?.cancel()
        let correctionID = UUID()
        foregroundCorrectionID = correctionID
        foregroundCorrection = Task {
            defer {
                if foregroundCorrectionID == correctionID {
                    foregroundCorrection = nil
                    foregroundCorrectionID = nil
                }
            }
            await recoverPending()
            guard token == epoch, !Task.isCancelled else { return }
            await interactionDrafts.foreground(activeConversation: selectedID)
            guard token == epoch, !Task.isCancelled else { return }
            if let selectedID, interactionDrafts.failure(selectedID) != nil { _ = await flushDrafts(selectedID) }
            guard token == epoch, !Task.isCancelled else { return }
            if let selectedID {
                if checkingAccess.contains(selectedID) {
                    await retryAccess(selectedID)
                    return
                }
                if !conversations.contains(where: { $0.id == selectedID })
                    || continuity.readFailures[.detail(selectedID)] != nil {
                    await inspectConversation(selectedID)
                }
                guard token == epoch, !Task.isCancelled, self.selectedID == selectedID else { return }
                await loadChat(selectedID)
                if openThreadRoot != nil { threadRevision += 1 }
            }
        }
    }

    /// Writes the authoritative snapshot, then projects it. Only a successful full sync may
    /// conclude that a conversation disappeared with it.
    private func applySnapshot(_ sync: SyncSnapshot, request: ReadRequest, deferSelectedDetail: Bool = false) async throws {
        guard await isCurrent(request) else { throw CancellationError() }
        guard let repository = request.repository, let context = request.context else {
            projectionRevision = UUID()
            for (id, revision) in sync.execution_cleanup_revisions ?? [:] { observeExecutionCleanup(id, revision: revision) }
            await reconcileNetwork(sync.items, deferSelectedDetail: deferSelectedDetail)
            guard request.epoch == epoch, request.discardRevision == discardReadRevision else { throw CancellationError() }
            lastFullAt = ISO8601DateFormatter().string(from: continuityTiming.now())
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
            guard result.conversations.allSatisfy({ ($0.execution_cleanup_revision ?? 0) >= (executionCleanupRevisions[$0.id] ?? 0) }) else { throw CancellationError() }
            projectionRevision = UUID()
            for chat in result.conversations { observeExecutionCleanup(chat.id, revision: chat.execution_cleanup_revision ?? 0) }
            for (id, revision) in sync.execution_cleanup_revisions ?? [:] { observeExecutionCleanup(id, revision: revision) }
            conversations = normalizingDeletedActors(result.conversations)
            pruneIneligibleThreadCaches(for: conversations)
            revokedChats.subtract(Set(result.conversations.map(\.id)))
            pendingCount = result.pendingCount
            lastFullAt = (try? await repository.connectionSeed())?.lastFullAt ?? lastFullAt
            for id in result.revoked {
                clearConversationState(id)
                revokedChats.insert(id)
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
            } else { inspectedConversation = nil }
            guard request.epoch == epoch, request.discardRevision == discardReadRevision, self.repository === repository else { throw CancellationError() }
            revokedChats.formUnion(checkingAccess.subtracting(Set(result.conversations.map(\.id))))
            revokedChats.formUnion(result.revoked)
            checkingAccess = []
            listPhase = result.conversations.isEmpty && pendingCount == 0 ? .empty : (result.conversations.isEmpty ? .loadingFirst : .loaded)
        } catch {
            guard request.epoch == epoch, request.discardRevision == discardReadRevision,
                  request.repository === self.repository, (error as? ChatRepositoryError) != .staleWrite,
                  !(error is CancellationError) else { throw CancellationError() }
            if let cleanup = error as? ChatCleanupFailure { handleCleanupFailure(cleanup) }
            if listPhase == .loadingFirst { listPhase = .failed }
            recordReadFailure(.list, error: error, request: request)
            throw error
        }
    }

    /// Pure-network fallback used while the partition cannot be opened (design D3 degraded).
    private func reconcileNetwork(_ values: [Conversation], deferSelectedDetail: Bool = false) async {
        let values = normalizingDeletedActors(values)
        let token = epoch, discardRevision = discardReadRevision
        let privateDraftIDs = await privateDraftConversationIDs()
        guard token == epoch, discardRevision == discardReadRevision else { return }
        for chat in values { observeExecutionCleanup(chat.id, revision: chat.execution_cleanup_revision ?? 0) }
        let selectedOutsideList = selectedID.flatMap { id in values.contains(where: { $0.id == id }) ? nil : id }
        let pendingDetail = selectedOutsideList.flatMap { id in
            deferSelectedDetail || checkingAccess.contains(id) ? id : nil
        }
        if let id = selectedOutsideList, pendingDetail == nil { await inspectConversation(id) }
        else { inspectedConversation = nil }
        var allowed = Set(values.map(\.id))
        if let inspectedConversation { allowed.insert(inspectedConversation.id) }
        if let pendingDetail {
            // The joined list cannot decide a visitor's access. Hide its old projection
            // until the detail read resolves authority after the socket starts.
            allowed.insert(pendingDetail)
            checkingAccess.insert(pendingDetail)
        }
        revokedChats.formUnion(checkingAccess.subtracting(allowed))
        revokedChats.subtract(allowed)
        let optimisticConversationIDs = Set(optimisticMessages.map(\.conversationID))
        let cachedThreadConversationIDs = Set(recentThreadWindows.keys.compactMap { key in
            key.components(separatedBy: "::").first
        })
        for id in Set(timelines.keys).union(uploadDrafts.keys).union(draftPhotos.keys).union(optimisticConversationIDs).union(cachedThreadConversationIDs).union(checkingAccess).union(pending.keys).union(interactionPending.values.map(\.conversationID)).union(privateDraftIDs) where !allowed.contains(id) {
            // A degraded partition still has old JSON/handoff qualification to revoke.
            await revokeConversation(id, reason: .snapshotAbsent)
        }
        for chat in values where chat.can_write == false || chat.dissolved_at != nil {
            clearReadOnlyDrafts(for: chat.id)
            await discardConversationAttempts(chat.id)
        }
        guard token == epoch, discardRevision == discardReadRevision else { return }
        checkingAccess = Set([pendingDetail].compactMap { $0 })
        conversations = values
        pruneIneligibleThreadCaches(for: conversations)
        listPhase = values.isEmpty ? .empty : .loaded
    }

    /// Applies an explicit user preference; reads do not consume a failed business operation.
    func updateConversationPreference(_ id: String, key: String, value: Bool) async {
        let operation = PreferenceOperation(id: id, key: key, value: value)
        let owner = UUID(), token = epoch
        preferenceOwners[operation.scope] = owner
        do {
            let _: Conversation = try await client.send("/im/v1/conversations/\(id.pathComponent)", method: "PATCH", body: [key: value])
            guard token == epoch, preferenceOwners[operation.scope] == owner, !Task.isCancelled else { return }
            if failedPreference?.scope == operation.scope { listError = nil }
            await loadConversations()
        } catch {
            guard token == epoch, preferenceOwners[operation.scope] == owner,
                  !Task.isCancelled, !(error is CancellationError) else { return }
            listError = error.localizedDescription
            failedPreference = operation
        }
    }

    /// The notice retries its actual failed action, not an unrelated successful GET.
    func retryListError() async {
        if let failedReadAllID {
            await markConversationAllRead(failedReadAllID)
        } else if let failedPreference {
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
            if listPhase == .loadingFirst { listPhase = .failed }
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
        guard values.allSatisfy({ ($0.execution_cleanup_revision ?? 0) >= (executionCleanupRevisions[$0.id] ?? 0) }) else { throw CancellationError() }
        for chat in values {
            observeExecutionCleanup(chat.id, revision: chat.execution_cleanup_revision ?? 0)
            if chat.can_write == false || chat.dissolved_at != nil {
                clearReadOnlyDrafts(for: chat.id)
            }
        }
        conversations = normalizingDeletedActors(values)
        pruneIneligibleThreadCaches(for: conversations)
        listPhase = values.isEmpty && pendingCount == 0 ? .empty : (values.isEmpty ? .loadingFirst : .loaded)
        return true
    }

    func inspectConversation(_ id: String) async { _ = await confirmConversation(id) }

    private func confirmConversation(_ id: String) async -> Bool {
        guard let request = try? await readRequest() else { return false }
        do {
            let loaded: Conversation = try await client.get("/im/v1/conversations/\(id.pathComponent)")
            guard await isCurrent(request) else { return false }
            let value = try await persistConversation(loaded, request: request)
            guard await isCurrent(request) else { return false }
            inspectedConversation = value; revokedChats.remove(id); checkingAccess.remove(id)
            if value.can_write == false || value.dissolved_at != nil {
                clearReadOnlyDrafts(for: value.id)
            }
            readSucceeded(.detail(id), request: request); readSucceeded(.access(id), request: request)
            return true
        } catch {
            guard await isCurrent(request), !(error is CancellationError), (error as? ChatRepositoryError) != .staleWrite else { return false }
            if [403, 404].contains((error as? APIError)?.status ?? 0) {
                await revokeConversation(id, reason: .detailForbidden)
                revokedChats.insert(id)
                conversations.removeAll { $0.id == id }
            } else {
                recordReadFailure(.detail(id), error: error, request: request)
            }
            return false
        }
    }

    @discardableResult
    private func persistConversation(_ value: Conversation, request: ReadRequest) async throws -> Conversation {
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
        guard (projection.execution_cleanup_revision ?? 0) >= (executionCleanupRevisions[projection.id] ?? 0) else { throw CancellationError() }
        observeExecutionCleanup(projection.id, revision: projection.execution_cleanup_revision ?? 0)
        projection = normalizingDeletedActors([projection])[0]
        // Visible messages can return identical conversation metadata on each read.
        // Publish one normalized projection only when it changes.
        var updated = conversations
        if let index = updated.firstIndex(where: { $0.id == projection.id }) { updated[index] = projection }
        updated = normalizingDeletedActors(updated, including: [projection])
        if updated != conversations { conversations = updated }
        pruneIneligibleThreadCaches(for: [projection])
        if projection.can_write == false || projection.dissolved_at != nil {
            clearReadOnlyDrafts(for: projection.id)
        }
        return projection
    }

    /// Actor deletion is permanent across conversations, including degraded network projections.
    private func normalizingDeletedActors(_ values: [Conversation], including extra: [Conversation] = []) -> [Conversation] {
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

    /// Entering a cached chat never waits for the detail request (including its timeout).
    func openConversation(_ id: String) async {
        selectedID = id
        guard !revokedChats.contains(id), !checkingAccess.contains(id) else { return }
        await loadLocalTimeline(id)
        async let detail: Void = inspectConversation(id)
        async let messages: Void = loadChat(id)
        _ = await (detail, messages)
    }

    func locate(_ location: ChatMessageLocation) async throws -> ChatMessageDestination {
        let id = location.conversationID
        let owner = sendEpoch
        func checkLocation() throws {
            guard !Task.isCancelled, owner == sendEpoch, messageLocation == location else { throw CancellationError() }
            if revokedChats.contains(id) || checkingAccess.contains(id) {
                throw APIError(status: 403, detail: L("无法访问原文。", "The original message is unavailable."))
            }
        }
        guard !Task.isCancelled, messageLocation == location else { throw CancellationError() }
        guard await confirmConversation(id) else {
            try checkLocation()
            throw APIError(status: 0, detail: readFailureBody(.detail(id)))
        }
        try checkLocation()
        await loadLocalTimeline(id)
        try checkLocation()
        let cached = timelines[id]?.compactMap(\.message) ?? []
        var rootID = location.threadRootID
        if rootID == nil {
            if cached.contains(where: { $0.id == location.messageID && $0.thread_root_message_id == nil }) { return .live }
            if location.resolveThread {
                let detail: MessageDetailEnvelope = try await client.get("/im/v1/conversations/\(id.pathComponent)/messages/\(location.messageID.pathComponent)")
                try checkLocation()
                rootID = detail.message.thread_root_message_id
            }
        }
        if let rootID {
            if let root = cached.first(where: { $0.id == rootID }) { return .thread(root) }
            let detail: MessageDetailEnvelope = try await client.get("/im/v1/conversations/\(id.pathComponent)/messages/\(rootID.pathComponent)")
            try checkLocation()
            return .thread(detail.message)
        }
        let page = try await readMessageContext(id, cursor: location.messageID, direction: .around)
        try checkLocation()
        guard page.items.contains(where: { $0.message?.id == location.messageID }) else {
            throw APIError(status: 404, detail: L("找不到这条原文。", "The original message could not be found."))
        }
        return .history(page)
    }

    func readMessageContext(_ id: String, cursor: String, direction: MessageContextPage.Direction) async throws -> MessageContextPage {
        let owner = sendEpoch
        let page: MessageContextPage
        do {
            page = try await client.messageContext(id, cursor: cursor, direction: direction)
        } catch let error as APIError where [403, 404].contains(error.status) {
            // A missing anchor and a lost conversation have different visibility rules.
            if owner == sendEpoch && !Task.isCancelled { await inspectConversation(id) }
            throw error
        }
        guard owner == sendEpoch, !Task.isCancelled, !checkingAccess.contains(id), !revokedChats.contains(id),
              page.execution_cleanup_revision >= (executionCleanupRevisions[id] ?? 0) else { throw CancellationError() }
        observeExecutionCleanup(id, revision: page.execution_cleanup_revision)
        return page
    }

    func canDisplayContext(_ page: MessageContextPage, in id: String) -> Bool {
        !checkingAccess.contains(id) && !revokedChats.contains(id)
            && page.execution_cleanup_revision == (executionCleanupRevisions[id] ?? 0)
    }

    func visibleContext(_ page: MessageContextPage, in id: String) -> [TimelineItem]? {
        guard canDisplayContext(page, in: id) else { return nil }
        let live = Dictionary((timelines[id] ?? []).map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
        return page.items.compactMap { item in
            guard !discarded.contains(item.id), !discarded.contains(item.before_message_id ?? "") else { return nil }
            return live[item.id] ?? item
        }
    }

    func loadChat(_ id: String, older: Bool = false) async {
        guard !revokedChats.contains(id), !checkingAccess.contains(id) else { return }
        let scope: ChatReadScope = older ? .earlier(id) : .timeline(id)
        let token = epoch
        // Local first: an open conversation paints from disk before the request completes.
        await loadLocalTimeline(id)
        guard token == epoch, !Task.isCancelled else { return }
        if older, before[id] == nil { return }
        guard let request = try? await readRequest() else { return }
        threadReads[request.sequence] = (id, [:])
        defer { threadReads[request.sequence] = nil }
        do {
            var page = try await client.messages(id, before: older ? before[id] : nil)
            guard token == epoch, !Task.isCancelled, !revokedChats.contains(id), !checkingAccess.contains(id) else { return }
            let revision = page.execution_cleanup_revision ?? 0
            let advanced = observeExecutionCleanup(id, revision: revision)
            guard revision == (executionCleanupRevisions[id] ?? 0) else { return }
            if advanced && older {
                // Still persist the fence even when this older page is not admitted.
                if let repository = request.repository, let context = request.context {
                    _ = try await repository.applyPage(id, items: [], executionCleanupRevision: revision, write: context)
                }
                dirtyChats.insert(id); scheduleRefresh()
                return
            }
            let anchor = pendingReadingPositions[id]
            let existingIDs = Set((timelines[id] ?? []).map(\.id))
            var bridgedPages = 0
            if let anchor {
                // Bridge pages must share a revision; a cleanup midway restarts from the latest page.
                while !older,
                      bridgedPages < Self.maxReadingPositionBridgePages,
                      !page.items.contains(where: { $0.id == anchor }),
                      let next = page.next_before_message_id {
                    bridgedPages += 1
                    let previous = try await client.messages(id, before: next)
                    guard token == epoch, !Task.isCancelled, !revokedChats.contains(id), !checkingAccess.contains(id) else { return }
                    if observeExecutionCleanup(id, revision: previous.execution_cleanup_revision ?? 0) {
                        if let repository = request.repository, let context = request.context {
                            _ = try await repository.applyPage(id, items: [], executionCleanupRevision: previous.execution_cleanup_revision ?? 0, write: context)
                        }
                        dirtyChats.insert(id); scheduleRefresh()
                        return
                    }
                    guard revision == (executionCleanupRevisions[id] ?? 0), (previous.execution_cleanup_revision ?? 0) == revision else { return }
                    page.items = TimelineMerge.merge(current: page.items, page: previous.items, older: true, discarded: discarded)
                    page.next_before_message_id = previous.next_before_message_id
                }
            }
            let replaceWindow = !older
                && !existingIDs.isEmpty
                && !page.items.isEmpty
                && !page.items.contains(where: { existingIDs.contains($0.id) })
                && page.next_before_message_id != nil
            guard await isCurrent(request), revision == (executionCleanupRevisions[id] ?? 0) else { return }
            let waiting = try await applyNetworkPage(id, page: page, older: older, replaceWindow: replaceWindow, request: request)
            guard await isCurrent(request), revision == (executionCleanupRevisions[id] ?? 0) else { return }
            confirmMessageDelivery(page.items.compactMap(\.message).filter {
                $0.receipts_requested == true && $0.sender_user_id != user.id
            }.map(\.id))
            if older || replaceWindow || before[id] == nil { before[id] = page.next_before_message_id }
            if !older, let serverUnreadThreads = page.unread_threads {
                unreadThreads[id] = applyingThreadReads(serverUnreadThreads, request: request)
            }
            if !older, let anchor, pendingReadingPositions[id] == anchor {
                pendingReadingPositions[id] = nil
                if page.items.contains(where: { $0.id == anchor }) { restoreReadingPositions[id] = anchor }
            }
            readSucceeded(scope, request: request)
            if !older, selectedID == id, latestReadResult[scope] == request.sequence {
                currentWait = waiting.map { ($0.messageID, $0.wait, Date()) }
            }
            await recoverPending(id)
        } catch {
            guard await isCurrent(request), !(error is CancellationError) else { return }
            if (error as? ChatRepositoryError) == .staleWrite { return }
            if [403, 404].contains((error as? APIError)?.status ?? 0) {
                await revokeConversation(id, reason: .detailForbidden)
                guard token == epoch else { return }
                return
            }
            guard token == epoch else { return }
            recordReadFailure(scope, error: error, request: request)
        }
    }

    // Keep volatile waits out of the offline cache. Return only the latest hint so the
    // caller can confirm the request is still current after the repository write.
    private func applyNetworkPage(_ id: String, page: MessagePage, older: Bool, replaceWindow: Bool = false,
                                  request: ReadRequest) async throws
        -> (messageID: String, wait: ChatAgentWait)? {
        var page = page
        var latest: (messageID: String, wait: ChatAgentWait)?
        for index in page.items.indices {
            guard let message = page.items[index].message, let wait = message.agent_wait else { continue }
            latest = (message.id, wait)
            page.items[index].message?.agent_wait = nil
        }
        try await applyPage(id, page: page, older: older, replaceWindow: replaceWindow, request: request)
        return latest
    }

    /// Merge the durable window into the rendered projection. `TimelineMerge` supplies the
    /// same `(created_at, id)` order the network merge uses, so a correction cannot reorder rows.
    private func loadLocalTimeline(_ id: String) async {
        guard !revokedChats.contains(id), !checkingAccess.contains(id),
              let request = try? await readRequest(), let repository = request.repository,
              let page = try? await repository.timeline(id), await isCurrent(request),
              !revokedChats.contains(id), !checkingAccess.contains(id) else { return }
        guard page.executionCleanupRevision >= (executionCleanupRevisions[id] ?? 0) else { return }
        observeExecutionCleanup(id, revision: page.executionCleanupRevision)
        if !page.items.isEmpty {
            timelines[id] = TimelineMerge.merge(current: timelines[id] ?? [], page: page.items, older: false, discarded: discarded)
        }
        if page.olderNeedsNetwork, before[id] == nil { olderNeedsNetwork.insert(id) } else { olderNeedsNetwork.remove(id) }
    }

    private func applyPage(_ id: String, page: MessagePage, older: Bool, replaceWindow: Bool = false,
                           request: ReadRequest, recordsHistory: Bool = true) async throws {
        let revision = page.execution_cleanup_revision ?? 0
        guard revision >= (executionCleanupRevisions[id] ?? 0) else { throw ChatRepositoryError.staleWrite }
        if let repository = request.repository, let context = request.context {
            let result = try await repository.applyPage(id, items: page.items,
                                                        hasEarlierMessages: recordsHistory ? page.next_before_message_id != nil : nil,
                                                        executionCleanupRevision: revision,
                                                        replaceWindow: replaceWindow,
                                                        write: context)
            guard await isCurrent(request), result.executionCleanupRevision >= (executionCleanupRevisions[id] ?? 0) else { return }
            observeExecutionCleanup(id, revision: result.executionCleanupRevision)
            if result.olderNeedsNetwork, before[id] == nil { olderNeedsNetwork.insert(id) } else { olderNeedsNetwork.remove(id) }
            timelines[id] = TimelineMerge.merge(current: replaceWindow ? [] : (timelines[id] ?? []), page: result.items, older: true, discarded: discarded)
        } else {
            guard await isCurrent(request), revision >= (executionCleanupRevisions[id] ?? 0) else { return }
            observeExecutionCleanup(id, revision: revision)
            timelines[id] = TimelineMerge.merge(current: replaceWindow ? [] : (timelines[id] ?? []), page: page.items, older: older, discarded: discarded)
        }
        if let counts = threadReads[request.sequence]?.counts, !counts.isEmpty, var items = timelines[id] {
            for index in items.indices {
                if let remaining = counts[items[index].id] { items[index].message?.thread?.unread_count = remaining }
            }
            timelines[id] = items
        }
        if recordsHistory { receivedTimelineResults.insert(id) }
        reconcileConfirmedMessages(page.items.compactMap(\.message))
    }

    private func contactsChanged(_ delta: ContactDelta?) {
        let needsRead = delta == nil || agentContactRead != nil || agentContactRefresh != nil
        if let delta {
            let removed = Set(delta.removed_user_ids)
            agentContacts = agentContacts.filter { !removed.contains($0.value.id) }
            for contact in delta.upserts {
                if let id = contact.agent_id { agentContacts[id] = contact }
            }
        } else {
            agentContacts.removeAll()
        }
        if needsRead {
            agentContactRead = nil
            agentContactRefresh?.cancel()
            agentContactRefresh = Task {
                do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
                agentContactRefresh = nil
                await loadAgentHealthContacts()
            }
        }
        NotificationCenter.default.post(name: .crewdenContactsInvalidated, object: client, userInfo: delta.map { ["delta": $0] })
    }

    func loadAgentHealthContacts() async {
        agentContactRefresh?.cancel(); agentContactRefresh = nil
        let owner = UUID()
        agentContactRead = owner
        defer { if agentContactRead == owner { agentContactRead = nil } }
        do {
            var next: [String: Contact] = [:]
            var cursor: String? = nil
            repeat {
                let page = try await client.contactPage(kind: "agent", search: "", cursor: cursor)
                guard !Task.isCancelled, agentContactRead == owner else { return }
                for contact in page.items {
                    if let aid = contact.agent_id, !aid.isEmpty { next[aid] = contact }
                }
                cursor = page.next_cursor
            } while cursor != nil
            agentContacts = next
        } catch {
            // Keep previously cached health map on transient network error.
        }
    }

    func applyAgentStatusEvent(_ data: JSONValue) {
        guard let map = data.objectValue,
              let agentID = map["agent_id"]?.stringValue, !agentID.isEmpty else { return }
        guard let contact = agentContacts[agentID] else {
            if agentContactRead == nil && agentContactRefresh == nil {
                agentContactRefresh = Task {
                    do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
                    agentContactRefresh = nil
                    await loadAgentHealthContacts()
                }
            }
            return
        }
        agentContacts[agentID] = contact.applyingStatusEvent(map)
    }

    func agentDisplayStatus(for agentID: String?) -> AgentDisplayStatusContract? {
        guard let agentID, let contact = agentContacts[agentID] else { return nil }
        return contact.displayStatus
    }

    func agentAvatarDot(for agentID: String?) -> AgentPresenceDot? {
        guard let status = agentDisplayStatus(for: agentID) else { return nil }
        return resolveAgentAvatarDot(status)
    }

    func agentPresence(for agentID: String?) -> AgentPresenceDot? {
        agentAvatarDot(for: agentID)
    }

    func retryProcessing(_ conversationID: String, noticeMessageID: String) async throws {
        let updated = try await client.retryProcessing(conversationID, noticeMessageID: noticeMessageID)
        if var items = timelines[conversationID],
           let idx = items.firstIndex(where: { $0.message?.id == updated.id }) {
            items[idx].message = updated
            timelines[conversationID] = items
        } else {
            dirtyChats.insert(conversationID)
            scheduleRefresh()
        }
    }

    func consume(_ event: UserEvent,
                 writeCleanup: @Sendable (ChatRepository, UserEvent, ChatWriteContext) async throws -> ChatEventResult = {
                     try await $0.applyEvent($1, write: $2)
                 }) async {
        let data = event.data ?? .null
        if event.event_type == "contacts.changed" {
            // Revoke visibility before any network read. Only full invalidations also signal hosting changes.
            invalidateMessagePreviews()
            contactsChanged(event.contact_delta)
            if event.contact_delta == nil { _ = try? await client.session.updateUser() }
            return
        }
        if ["team.settings_changed", "team.join_requests_changed"].contains(event.event_type) {
            _ = try? await client.session.updateUser()
        }
        if event.event_type == "team.join_requests_changed" { joinRequestsRevision += 1 }
        if ["agent.status_changed", "agent.lifecycle.changed"].contains(event.event_type) {
            applyAgentStatusEvent(data)
            NotificationCenter.default.post(name: .crewdenContactStatus, object: client, userInfo: ["data": data])
        }
        if event.event_type == "node.status_changed", let id = data["node_id"].stringValue, let status = data["status"].stringValue {
            NotificationCenter.default.post(name: .crewdenNodeStatusChanged, object: client, userInfo: ["node_id": id, "status": status])
        }
        if ["agent.work.updated", "agent.status_changed", "agent.lifecycle.changed"].contains(event.event_type),
           let id = data["agent_id"].stringValue {
            NotificationCenter.default.post(name: .crewdenWorkUpdated, object: client, userInfo: ["agent_id": id])
        }
        if event.event_type == "task_graph.changed" || data["system_notice"]["kind"].stringValue == "task_graph" {
            taskCardsRevision += 1
            let graphID = data["graph_id"].stringValue ?? data["system_notice"]["graph_id"].stringValue ?? ""
            NotificationCenter.default.post(name: .nanoTaskGraphChanged, object: client, userInfo: ["graph_id": graphID])
            if event.event_type == "task_graph.changed", event.event_id == nil { return }
        }
        let chat = data["conversation_id"].stringValue
        if event.event_type == "conversation.execution_cleanup" {
            if let eventID = event.event_id { cursor = max(cursor ?? 0, eventID) }
            if let chat {
                let token = epoch, target = repository
                let advanced = observeExecutionCleanup(chat, revision: data["execution_cleanup_revision"].intValue ?? 0)
                if let target {
                    do {
                        // Another snapshot may supersede the context while this actor call is
                        // queued. Cleanup is monotonic: retry its qualification, not its authority.
                        while token == epoch, target === repository, !Task.isCancelled {
                            let context = try await target.writeContext()
                            guard token == epoch, target === repository, !Task.isCancelled else { return }
                            do { _ = try await writeCleanup(target, event, context); break }
                            catch ChatRepositoryError.staleWrite { continue }
                        }
                    } catch {
                        guard token == epoch, target === repository, !Task.isCancelled,
                              !(error is CancellationError) else { return }
                        // Only current, actual IO failures may degrade storage. An older owner
                        // cannot publish a failure into the partition that replaced it.
                        let reason = error.localizedDescription
                        if let storageController { storageController.reportStorageFailure(reason) }
                        else { storage = .degraded(reason: reason) }
                    }
                }
                guard token == epoch, !Task.isCancelled else { return }
                if advanced { dirtyChats.insert(chat); needsList = true; scheduleRefresh() }
            }
            return
        }
        if event.event_type == "conversation.membership_changed" || event.event_type == "conversation.deleted" {
            invalidateMessagePreviews(conversationID: chat)
            NotificationCenter.default.post(name: .nanoTaskAccessReset, object: client)
            // The cursor-free frame also covers creation, rename and member addition, so the
            // event alone cannot tell "renamed" from "removed". Ask the server.
            if let chat { await verifyAccess(chat) } else { needsList = true; scheduleRefresh() }
            return
        }
        if event.event_type == "user.profile_updated", let uid = data["user_id"].stringValue, !uid.isEmpty {
            invalidateMessagePreviews()
            let nextName = data["display_name"].stringValue
            let hasAvatarKey = event.data?.objectValue?.keys.contains("avatar_version") == true
            let nextAvatar = data["avatar_version"].stringValue
            if let repository {
                if let updated = try? await repository.updateActorProfile(userID: uid, displayName: nextName, avatarVersion: nextAvatar, hasAvatarVersion: hasAvatarKey) {
                    conversations = normalizingDeletedActors(updated)
                }
            } else {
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
            if let selectedID {
                let inParticipants = conversations.first(where: { $0.id == selectedID })?.participants.contains(where: { ($0.user_id ?? $0.id) == uid }) == true
                let inTimeline = (timelines[selectedID] ?? []).contains { item in
                    guard let message = item.message else { return false }
                    if message.sender_user_id == uid { return true }
                    return (message.receipts ?? []).contains { $0.recipient_id == uid }
                }
                if inParticipants || inTimeline {
                    dirtyChats.insert(selectedID)
                    scheduleRefresh()
                }
            }
            let update = UserProfileUpdate(viewerUserID: user.id, userID: uid, displayName: nextName, avatarVersion: nextAvatar, hasAvatarVersion: hasAvatarKey)
            for id in agentContacts.keys where (agentContacts[id]?.owner_user_id ?? agentContacts[id]?.owner_id) == uid {
                update.apply(to: &agentContacts[id]!)
            }
            NotificationCenter.default.post(name: UserProfileUpdate.notification, object: client, userInfo: ["update": update])
            return
        }
        if event.event_type == "conversation.updated", let chat, let nextTitle = data["title"].stringValue, !nextTitle.isEmpty {
            invalidateMessagePreviews(conversationID: chat)
            if let index = conversations.firstIndex(where: { $0.id == chat }) {
                conversations[index].title = nextTitle
                let updated = conversations[index]
                Task {
                    if let request = try? await readRequest() {
                        _ = try? await persistConversation(updated, request: request)
                    }
                }
            }
            if inspectedConversation?.id == chat {
                inspectedConversation?.title = nextTitle
            }
            return
        }
        if event.event_type == "conversation.read" || event.event_type == "conversation.preference_updated" {
            if let chat, let index = conversations.firstIndex(where: { $0.id == chat }) {
                if let unread = data["unread_count"].intValue { conversations[index].unread_count = max(0, unread) }
                if let mainUnread = data["main_unread_count"].intValue { conversations[index].main_unread_count = max(0, mainUnread) }
                if let threadUnread = data["unread_thread_count"].intValue { conversations[index].unread_thread_count = max(0, threadUnread) }
                if let muted = data["is_muted"].boolValue { conversations[index].is_muted = muted }
                if let pinned = data["is_pinned"].boolValue { conversations[index].is_pinned = pinned }
                let updated = conversations[index]
                Task {
                    if let request = try? await readRequest() {
                        _ = try? await persistConversation(updated, request: request)
                    }
                }
            }
            if event.event_type == "conversation.read", let chat, let readRoot = data["thread_root_message_id"].stringValue {
                let remaining = max(0, data["thread_unread_count"].intValue ?? 0)
                for sequence in threadReads.keys where threadReads[sequence]?.chat == chat {
                    threadReads[sequence]?.counts[readRoot] = remaining
                }
                if var list = unreadThreads[chat] {
                    if remaining == 0 {
                        list.removeAll { $0.root_message_id == readRoot }
                    } else if let idx = list.firstIndex(where: { $0.root_message_id == readRoot }) {
                        list[idx].unread_count = remaining
                    }
                    unreadThreads[chat] = list
                }
                if var items = timelines[chat] {
                    var patched = false
                    for i in items.indices where items[i].message?.id == readRoot {
                        if items[i].message?.thread != nil {
                            items[i].message?.thread?.unread_count = remaining
                            patched = true
                        }
                    }
                    if patched { timelines[chat] = items }
                }
                dirtyChats.insert(chat)
            }
            needsList = true
            scheduleRefresh()
            return
        }
        if event.event_type == "agent.work.updated" { return }
        // Transient receipt hints are not journal events and have no durable cursor.
        if event.event_type == "message.receipts_changed", event.event_id == nil {
            if let chat, chat == selectedID {
                dirtyChats.insert(chat)
                scheduleRefresh()
            }
            return
        }
        guard let eventID = event.event_id, eventID > (cursor ?? 0) else { return }
        cursor = eventID
        if event.event_type == "message.discarded", let id = data["message_id"].stringValue {
            if let chat { invalidateMessagePreviews(conversationID: chat, messageID: id) }
            discardReadRevision = UUID()
            if !checkingAccess.isEmpty { scheduleAccessRecovery() }
            discarded.insert(id)
            if let chat { timelines[chat]?.removeAll { $0.id == id } }
            removeDiscardedMessageFromThreadCache(conversationID: chat, messageID: id)
        }
        if event.event_type == "message.reconciled", let chat, let id = data["message_id"].stringValue {
            invalidateMessagePreviews(conversationID: chat, messageID: id)
        }
        var convergedOwnEchoInPlace = false
        if event.event_type == "message.created",
           let chat,
           data["sender_user_id"].stringValue == user.id,
           let messageID = data["message_id"].stringValue,
           let clientKey = data["client_idempotency_key"].stringValue,
           let matched = optimisticMessages.first(where: { $0.key == clientKey }) {
            var projected = matched.projectedMessage(selfUser: user)
            projected.id = messageID
            projected.delivery_status = data["delivery_status"].stringValue ?? "sent"
            if let createdAt = data["created_at"].stringValue, !createdAt.isEmpty {
                projected.created_at = createdAt
            }
            if let content = data["content"].stringValue {
                projected.content = content
            }
            convergedOwnEchoInPlace = true
            await convergeOptimistic(key: clientKey, message: projected, cleanupRevision: executionCleanupRevisions[chat] ?? 0)
        }
        if let chat, !convergedOwnEchoInPlace { dirtyChats.insert(chat) }
        let hasLoadedList = listPhase != .loadingFirst || !conversations.isEmpty || inspectedConversation != nil
        if Self.shouldRefreshConversationList(for: event, hasLoadedList: hasLoadedList) {
            needsList = true
        }
        if !convergedOwnEchoInPlace, let root = data["thread_root_message_id"].stringValue, root == openThreadRoot {
            threadRevision += 1
        }
        if let chat, chat == selectedID, let root = data["thread_root_message_id"].stringValue {
            scheduleThreadRefresh(chat, root: root)
        }
        let notifyUsers = data["thread_notify_user_ids"].arrayValue
        let shouldNotify = notifyUsers?.contains { $0.stringValue == user.id } ?? true

        if let hint = event.notification_hint {
            if let chat, chat != selectedID, let unread = hint.conversation_unread,
               let index = conversations.firstIndex(where: { $0.id == chat }) {
                conversations[index].unread_count = max(0, unread)
            }
            let effectiveMuted = chat.flatMap { id in conversations.first(where: { $0.id == id })?.is_muted } ?? hint.is_muted
            let targetRoot = hint.thread_root_message_id ?? data["thread_root_message_id"].stringValue
            let viewingTarget = chat != nil && chat == selectedID && (targetRoot == nil || targetRoot == openThreadRoot)
            if hint.eligible,
               hint.replayed != true,
               eventID > notificationFloor,
               let chat,
               !viewingTarget,
               (!effectiveMuted || hint.mentions_viewer),
               !notifiedDedupeKeys.contains(hint.dedupe_key),
               UserDefaults.standard.object(forKey: "nano.foregroundReminders") as? Bool ?? true {
                rememberDedupeKey(hint.dedupe_key)
                banner = ChatBanner(
                    conversationID: chat,
                    threadRootID: targetRoot,
                    kind: hint.kind?.knownValue,
                    fallbackTitle: hint.conversation_title ?? hint.sender_name
                )
            }
        } else {
            // Fallback for synthetic unit-test frames without `notification_hint` (`ChatStateTests`).
            let newMessage = (event.event_type == "message.sent" && data["sender_type"].stringValue == "user")
                || (event.event_type == "message.created" && (data["sender_type"].stringValue != "user" || data["pa_agent_id"].stringValue != nil))
            if newMessage, shouldNotify, eventID > notificationFloor,
               let chat, chat != selectedID, conversations.contains(where: { $0.id == chat && !$0.is_muted && $0.is_observer != true }),
               data["sender_user_id"].stringValue != user.id,
               UserDefaults.standard.object(forKey: "nano.foregroundReminders") as? Bool ?? true {
                banner = ChatBanner(conversationID: chat, threadRootID: data["thread_root_message_id"].stringValue)
            }
        }
        if Self.isPureStreamingDeltaEvent(event) {
            pendingPersistedCursor = max(pendingPersistedCursor ?? 0, eventID)
        } else {
            if let pending = pendingPersistedCursor, pending <= eventID {
                pendingPersistedCursor = nil
            }
            await persistEvent(event)
        }
        let isExternalPeer = event.notification_hint?.eligible == true && data["sender_type"].stringValue == "user"
        if shouldNotify, event.event_type == "message.created", data["receipts_requested"].boolValue == true,
           (data["sender_user_id"].stringValue != user.id || isExternalPeer), let id = data["message_id"].stringValue {
            confirmMessageDelivery([id])
        }
        scheduleRefresh()
    }

    private func rememberDedupeKey(_ key: String) {
        guard !key.isEmpty else { return }
        if notifiedDedupeKeys.count >= 128 { notifiedDedupeKeys.removeFirst() }
        notifiedDedupeKeys.append(key)
    }

    private func confirmMessageDelivery(_ ids: [String]) {
        pendingDelivery.formUnion(ids)
        guard deliveryTask == nil, !pendingDelivery.isEmpty else { return }
        deliveryTask = Task { [weak self] in
            guard let self else { return }
            struct Acknowledgment: Decodable, Sendable, IMHTTPReply {
                static let imReplies: Set<IMNativeOperation> = [.chatRelayReceipts]
                let ok: Bool
            }
            var delay = 1.0
            while !Task.isCancelled, !pendingDelivery.isEmpty {
                let batch = Array(pendingDelivery.prefix(100))
                do {
                    let _: Acknowledgment = try await client.send("/im/v1/message-receipts", body: ["message_ids": batch])
                } catch let error as APIError where (400..<500).contains(error.status) && ![408, 429].contains(error.status) {
                    // The server rejected this batch permanently.
                } catch {
                    do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                    delay = min(30, delay * 2)
                    continue
                }
                guard !Task.isCancelled else { return }
                pendingDelivery.subtract(batch)
                delay = 1
            }
            if !Task.isCancelled { deliveryTask = nil }
        }
    }

    private func persistEvent(_ event: UserEvent) async {
        guard let repository else { return }
        let token = epoch
        while token == epoch, repository === self.repository, !Task.isCancelled {
            do {
                let context = try await repository.writeContext()
                guard token == epoch, repository === self.repository, !Task.isCancelled else { return }
                _ = try await repository.applyEvent(event, write: context)
                return
            } catch ChatRepositoryError.staleWrite { continue }
            catch { return }
        }
    }

    /// Targeted access check for `membership_changed` (design D11): keep the list row, hold the
    /// timeline behind the existing "checking access" placeholder, and let the detail response
    /// decide. A transport failure decides nothing — the next successful sync converges.
    private func verifyAccess(_ id: String, preserveTimeline: Bool = false) async {
        if id == selectedID { cancelThreadRefresh() }
        checkingAccess.insert(id)
        evictThreadCache(conversationID: id)
        if !preserveTimeline {
            timelines[id] = nil; before[id] = nil; olderNeedsNetwork.remove(id); receivedTimelineResults.remove(id)
            readSucceeded(.earlier(id))
        }
        if banner?.conversationID == id { banner = nil }
        guard let request = try? await readRequest() else { return }
        do {
            let loaded: Conversation = try await client.get("/im/v1/conversations/\(id.pathComponent)")
            guard await isCurrent(request) else { return }
            let value = try await persistConversation(loaded, request: request)
            guard await isCurrent(request) else { return }
            // The open view prefers inspected detail. Publish the access check here,
            // not in the shared writer: a late /read DTO must not replace that detail.
            if inspectedConversation?.id == id || selectedID == id { inspectedConversation = value }
            checkingAccess.remove(id); revokedChats.remove(id)
            readSucceeded(.access(id), request: request)
            await loadLocalTimeline(id)
            if preserveTimeline || (timelines[id]?.isEmpty ?? true) { await loadChat(id) }
        } catch {
            guard await isCurrent(request), !(error is CancellationError) else { return }
            let failure = ChatFailure.from(error)
            switch failure {
            case .forbidden:
                await revokeConversation(id, reason: .membershipDenied)
                revokedChats.insert(id)
                conversations.removeAll { $0.id == id }
            case .unauthorized, .deactivated:
                recordReadFailure(.access(id), error: error, request: request)
            default:
                recordReadFailure(.access(id), error: error, request: request)
                scheduleAccessRecovery()
            }
        }
    }

    /// The placeholder's retry must recheck authority, not reload a list that cannot decide absence.
    func retryAccess(_ id: String) async { await verifyAccess(id, preserveTimeline: timelines[id] != nil) }

    /// A healthy socket may never reconnect. Resolve an inconclusive membership check with
    /// bounded full-sync retries rather than leaving its placeholder there indefinitely.
    private func scheduleAccessRecovery() {
        guard accessRecovery == nil else { return }
        let token = epoch
        accessRecovery = Task { [weak self] in
            guard let self else { return }
            defer { if token == self.epoch { self.accessRecovery = nil } }
            for delay in [1, 2, 4] {
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                guard token == self.epoch, !Task.isCancelled, !self.checkingAccess.isEmpty else { return }
                guard let request = try? await self.readRequest() else { continue }
                do {
                    let sync: SyncSnapshot = try await self.client.get("/im/v1/sync")
                    guard await self.isCurrent(request) else { continue }
                    try await self.applySnapshot(sync, request: request)
                    guard token == self.epoch, !Task.isCancelled else { return }
                    self.fullSyncSucceeded(request)
                    if let id = self.selectedID {
                        if self.checkingAccess.contains(id) { await self.retryAccess(id) }
                        else { await self.loadLocalTimeline(id) }
                    }
                    if self.checkingAccess.isEmpty { return }
                } catch {
                    guard token == self.epoch, !Task.isCancelled else { return }
                    if error is CancellationError || (error as? ChatRepositoryError) == .staleWrite { continue }
                    self.recordReadFailure(.list, error: error, request: request)
                    for id in self.checkingAccess { self.recordReadFailure(.access(id), error: error, request: request) }
                }
            }
            // A failed bounded recovery keeps the explicit retry available. It does not
            // infer revocation, clear the cache or introduce U7's connection coordinator.
        }
    }

    func flushPendingCursor() async {
        guard let eventID = pendingPersistedCursor else { return }
        pendingPersistedCursor = nil
        guard let repository else { return }
        let token = epoch
        while token == epoch, repository === self.repository, !Task.isCancelled {
            do {
                let context = try await repository.writeContext()
                guard token == epoch, repository === self.repository, !Task.isCancelled else { return }
                try await repository.advanceCursor(eventID, write: context)
                return
            } catch ChatRepositoryError.staleWrite { continue }
            catch { return }
        }
    }

    private func scheduleRefresh() {
        guard refreshTask == nil else { return }
        let token = epoch
        refreshTask = Task { [weak self] in
            guard let self else { return }
            defer { if token == self.epoch { self.refreshTask = nil } }
            while !Task.isCancelled, token == self.epoch,
                  self.needsList || !self.dirtyChats.isEmpty || self.pendingPersistedCursor != nil {
                try? await Task.sleep(for: .milliseconds(250))
                guard !Task.isCancelled, token == self.epoch else { return }
                let chats = self.dirtyChats; self.dirtyChats = []
                let list = self.needsList; self.needsList = false
                await self.flushPendingCursor()
                guard !Task.isCancelled, token == self.epoch else { return }
                if list { await self.loadConversations() }
                if let id = self.selectedID, chats.contains(id), (self.conversations.contains(where: { $0.id == id }) || self.inspectedConversation?.id == id) { await self.loadChat(id) }
            }
        }
    }
    /// Keep the scroll anchor, while discarding all process-bearing pages from the old revision.
    func recordReadingPosition(_ messageID: String?, in conversationID: String) {
        readingPositions[conversationID] = messageID
        if messageID == nil {
            pendingReadingPositions[conversationID] = nil
            restoreReadingPositions[conversationID] = nil
        }
    }

    @discardableResult
    private func observeExecutionCleanup(_ id: String, revision: Int) -> Bool {
        guard revision > (executionCleanupRevisions[id] ?? 0) else { return false }
        if id == selectedID { cancelThreadRefresh() }
        executionCleanupRevisions[id] = revision
        evictThreadCache(conversationID: id)
        pendingReadingPositions[id] = readingPositions[id] ?? pendingReadingPositions[id]
        timelines[id] = nil
        before[id] = nil
        readSucceeded(.earlier(id))
        olderNeedsNetwork.remove(id); receivedTimelineResults.remove(id)
        return true
    }


    @discardableResult
    private func submitReadBoundary(_ id: String, messageID: String, request: ReadRequest) async -> Error? {
        do {
            let updated: Conversation = try await client.send("/im/v1/conversations/\(id.pathComponent)/read", body: ["last_read_message_id": messageID])
            guard await isCurrent(request) else { return nil }
            do {
                try await persistConversation(updated, request: request)
            } catch ChatRepositoryError.staleWrite {
                // Server already persisted the read boundary; a concurrent snapshot will reflect it.
            }
            // U1 records only the confirmed boundary. U3 owns monotonic read semantics.
            try? await request.repository?.markReadBoundary(id, messageID: messageID)
            return nil
        } catch {
            if error is CancellationError { return nil }
            guard await isCurrent(request) else { return nil }
            return error
        }
    }

    private func zeroCachedThreadUnread(conversationID id: String, rootID: String) {
        guard var items = timelines[id],
              let idx = items.firstIndex(where: { $0.message?.id == rootID }),
              var msg = items[idx].message,
              var summary = msg.thread,
              (summary.unread_count ?? 0) > 0 else { return }
        summary.unread_count = 0
        msg.thread = summary
        items[idx].message = msg
        timelines[id] = items
    }

    func markRead(_ id: String, messageID: String) async {
        guard selectedID == id, let request = try? await readRequest() else { return }
        _ = await submitReadBoundary(id, messageID: messageID, request: request)
    }

    /// Marks an entire conversation (main timeline + all unread threads) as read from the chat list,
    /// fetching authoritative server tails instead of trusting potentially stale local caches.
    func markConversationAllRead(_ id: String) async {
        guard let chat = (inspectedConversation?.id == id ? inspectedConversation : conversations.first(where: { $0.id == id })) else { return }
        let token = epoch
        let segments = chat.unreadSegments()
        var firstError: String?

        if segments.main > 0 {
            do {
                let page = try await client.latestMessageSummaries(id, limit: 5)
                guard token == epoch, !Task.isCancelled else { return }
                if let latestMainID = page.items.reversed().compactMap({ item -> String? in
                    guard item.type == "message", let msg = item.message, !msg.id.contains(":relay:") else { return nil }
                    return msg.id
                }).first, let request = try? await readRequest() {
                    if let err = await submitReadBoundary(id, messageID: latestMainID, request: request) {
                        firstError = firstError ?? err.localizedDescription
                    }
                }
            } catch {
                guard token == epoch, !Task.isCancelled, !(error is CancellationError) else { return }
                firstError = firstError ?? error.localizedDescription
            }
        }

        if segments.threads > 0 {
            do {
                let unread = try await client.unreadThreads(id)
                guard token == epoch, !Task.isCancelled else { return }
                let roots = unread.unread_threads.map(\.root_message_id)
                let batchSize = 4
                var offset = 0
                while offset < roots.count {
                    guard token == epoch, !Task.isCancelled else { return }
                    let slice = Array(roots[offset..<min(offset + batchSize, roots.count)])
                    offset += batchSize
                    let pairs: [(rootID: String, replyID: String?, error: String?)] = await withTaskGroup(of: (String, String?, String?).self) { group in
                        for rootID in slice {
                            group.addTask { [client] in
                                do {
                                    let threadPage = try await client.threadMessages(id, root: rootID, limit: 1)
                                    let replyID = threadPage.items.reversed().compactMap { row -> String? in
                                        guard let msg = row.message, !msg.id.contains(":relay:") else { return nil }
                                        return msg.id
                                    }.first
                                    return (rootID, replyID, nil)
                                } catch {
                                    return (rootID, nil, error.localizedDescription)
                                }
                            }
                        }
                        var results: [(String, String?, String?)] = []
                        for await pair in group {
                            results.append(pair)
                        }
                        return results
                    }
                    for pair in pairs {
                        guard token == epoch, !Task.isCancelled else { return }
                        if let err = pair.error {
                            firstError = firstError ?? err
                            continue
                        }
                        guard let replyID = pair.replyID, let request = try? await readRequest() else { continue }
                        if let err = await submitReadBoundary(id, messageID: replyID, request: request) {
                            firstError = firstError ?? err.localizedDescription
                        } else {
                            zeroCachedThreadUnread(conversationID: id, rootID: pair.rootID)
                        }
                    }
                }
                guard token == epoch, !Task.isCancelled else { return }
                if let request = try? await readRequest(), let refreshed = try? await client.unreadThreads(id) {
                    guard await isCurrent(request) else { return }
                    unreadThreads[id] = applyingThreadReads(refreshed.unread_threads, request: request)
                }
            } catch {
                guard token == epoch, !Task.isCancelled, !(error is CancellationError) else { return }
                firstError = firstError ?? error.localizedDescription
            }
        }

        guard token == epoch, !Task.isCancelled else { return }
        if let firstError {
            listError = firstError
            failedReadAllID = id
        } else if failedReadAllID == id {
            listError = nil
        }
    }
    /// Add a picked or pasted photo to the compact composer strip and begin quiet background pre-upload.
    /// Pre-upload failures stay silent here; sending always succeeds or reports failure inside the outgoing bubble.
    @discardableResult
    func addDraftPhoto(_ id: String, data: Data, fileName: String, contentType: String) -> UUID? {
        guard !checkingAccess.contains(id), !revokedChats.contains(id),
              inspectedConversation?.id == id || conversations.contains(where: { $0.id == id }) else { return nil }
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
                guard token == self.sendEpoch, !self.revokedChats.contains(id),
                      self.inspectedConversation?.id == id || self.conversations.contains(where: { $0.id == id }) else { return }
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
               token == self.sendEpoch, !self.revokedChats.contains(id) {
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

    private func cancelAllPhotoUploads(for conversationID: String) {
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
        guard !checkingAccess.contains(id), !revokedChats.contains(id),
              inspectedConversation?.id == id || conversations.contains(where: { $0.id == id }) else { return }
        let item = AttachmentUpload(data: data, fileName: name, contentType: type, error: error, retryable: data != nil)
        uploadDrafts[id, default: []].append(item)
        if data != nil { await retryUpload(id, uploadID: item.id) }
    }
    func removeUpload(_ id: String, uploadID: UUID) {
        uploadDrafts[id]?.removeAll { $0.id == uploadID && !$0.uploading }
    }
    func retryUpload(_ id: String, uploadID: UUID) async {
        guard !checkingAccess.contains(id), !revokedChats.contains(id),
              let index = uploadDrafts[id]?.firstIndex(where: { $0.id == uploadID }),
              let item = uploadDrafts[id]?[index], let data = item.data,
              item.retryable, !item.uploading, (item.retryAt ?? .distantPast) <= Date() else { return }
        uploadDrafts[id]?[index].uploading = true
        uploadDrafts[id]?[index].error = nil
        do {
            // The server applies its current policy; a fixed client limit would reject valid files.
            let attachment = try await client.upload(data, fileName: item.fileName, contentType: item.contentType, conversationID: id)
            // Stream suspension keeps uploads alive; clear/revoke remove this UUID before a late reply.
            guard !revokedChats.contains(id),
                  inspectedConversation?.id == id || conversations.contains(where: { $0.id == id }),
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
        let confirmed = confirmedMessages ?? (timelines[conversationID]?.compactMap(\.message) ?? [])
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
        let chat = inspectedConversation?.id == id ? inspectedConversation : conversations.first { $0.id == id }
        guard chat?.can_write != false, chat?.dissolved_at == nil else { return nil }
        guard !checkingAccess.contains(id), !revokedChats.contains(id) else { return nil }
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
        let chat = inspectedConversation?.id == id ? inspectedConversation : conversations.first { $0.id == id }
        guard chat?.can_write != false, chat?.dissolved_at == nil else { return nil }
        guard !checkingAccess.contains(id), !revokedChats.contains(id) else { return nil }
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
        let chat = inspectedConversation?.id == id ? inspectedConversation : conversations.first { $0.id == id }
        guard chat?.can_write != false, chat?.dissolved_at == nil else { return nil }
        guard !checkingAccess.contains(id), !revokedChats.contains(id), !unavailableThreadRoots.contains(rootID) else { return nil }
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
        let chat = inspectedConversation?.id == id ? inspectedConversation : conversations.first { $0.id == id }
        guard chat?.can_write != false, chat?.dissolved_at == nil else { return nil }
        guard !checkingAccess.contains(id), !revokedChats.contains(id), !unavailableThreadRoots.contains(rootID) else { return nil }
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
            let chat = inspectedConversation?.id == conversationID ? inspectedConversation : conversations.first { $0.id == conversationID }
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
            let chat = inspectedConversation?.id == conversationID ? inspectedConversation : conversations.first { $0.id == conversationID }
            let cleanupRevision = try await repository?.executionCleanupRevision(conversationID) ?? executionCleanupRevisions[conversationID] ?? 0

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
                    threadAccessGeneration = UUID()
                    evictThreadCache(conversationID: conversationID, rootID: threadRootID)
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
                        let cleanupRev = (try? await repository?.executionCleanupRevision(conversationID)) ?? executionCleanupRevisions[conversationID] ?? 0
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
                let cleanupRev = (try? await repository?.executionCleanupRevision(conversationID)) ?? executionCleanupRevisions[conversationID] ?? 0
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

    private func convergeOptimistic(key: String, message: ChatMessage, cleanupRevision: Int) async {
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
                  !revokedChats.contains(item.conversationID),
                  !checkingAccess.contains(item.conversationID) else { continue }
            guard let idx = optimisticMessages.firstIndex(where: { $0.key == item.key }) else { continue }
            optimisticMessages[idx].state = .recovering
            do {
                if let committed = try await client.lookupMessageAttempt(item.conversationID, key: item.key) {
                    guard token == sendEpoch else { return }
                    let cleanupRev = (try? await repository?.executionCleanupRevision(item.conversationID)) ?? executionCleanupRevisions[item.conversationID] ?? 0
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
            guard !revokedChats.contains(attempt.conversationID), !checkingAccess.contains(attempt.conversationID) else { continue }
            guard let source = attempt.sourceMessageID, !interactionSending.contains(source) else { continue }
            interactionSending.insert(source)
            _ = try? await resolveAttempt(attempt, lookup: true, resend: false)
            interactionSending.remove(source)
        }
    }

    private var unconfirmedText: String { L("发送结果尚未确认。重试会核对同一条消息。", "Delivery is unconfirmed. Retry checks the same message.") }

    private func requireWritable(_ id: String) throws {
        let chat = inspectedConversation?.id == id ? inspectedConversation : conversations.first { $0.id == id }
        guard !cleanupBlocked, unpersistedCleanups.isEmpty,
              !revokedChats.contains(id), !checkingAccess.contains(id), chat?.can_write != false, chat?.dissolved_at == nil else {
            throw APIError(status: 403, detail: L("此聊天不能发送消息。", "This conversation does not allow sending."))
        }
    }

    func isGroupConversation(_ id: String) -> Bool {
        let chat = inspectedConversation?.id == id ? inspectedConversation : conversations.first { $0.id == id }
        return chat?.type == "group"
    }

    @discardableResult
    func flushDrafts(_ id: String) async -> Bool {
        // Group drafts remain private until explicit submission.
        if isGroupConversation(id) { return true }
        return await interactionDrafts.flush(id)
    }

    private func isCurrent(_ attempt: SendAttempt, token: UUID) -> Bool {
        guard token == sendEpoch, !revokedChats.contains(attempt.conversationID), !checkingAccess.contains(attempt.conversationID) else { return false }
        if let source = attempt.sourceMessageID { return interactionAttempt(attempt.conversationID, sourceMessageID: source)?.key == attempt.draft.key }
        return pending[attempt.conversationID]?.key == attempt.draft.key
    }

    private func resolveAttempt(_ attempt: SendAttempt, lookup: Bool, resend: Bool) async throws -> ChatMessage? {
        let token = sendEpoch, revision = try await sessionRevision()
        let id = attempt.conversationID
        // A sparse send acknowledgement has no page revision. Pin its qualification before
        // provider IO, not when appendSent receives a potentially pre-cleanup payload.
        let cleanupRevision = try await repository?.executionCleanupRevision(id) ?? executionCleanupRevisions[id] ?? 0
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

    /// The confirmed message joins the durable window too, so the next first paint shows it.
    private func appendSent(_ message: ChatMessage, cleanupRevision: Int) async {
        guard let request = try? await readRequest() else { return }
        let item = TimelineItem(type: "message", message: message)
        try? await applyPage(message.conversation_id, page: MessagePage(items: [item], execution_cleanup_revision: cleanupRevision), older: false, request: request, recordsHistory: false)
    }

    /// Persist authoritative terminal/updated credential card state into both in-memory timelines
    /// and the local SQLite partition so stale offline/scrolled-out pages converge immediately.
    func convergeCredentialRequest(message: ChatMessage, updated: ChatCredentialRequest) async {
        let conversationID = message.conversation_id
        var patched = (timelines[conversationID]?.compactMap(\.message).first { $0.id == message.id }) ?? message
        var list = patched.credential_requests ?? []
        if let idx = list.firstIndex(where: { $0.request_id == updated.request_id }) {
            // Never let a stale pending snapshot overwrite an authoritative terminal card.
            if list[idx].status != "pending" && updated.status == "pending" { return }
            list[idx] = updated
        } else {
            list.append(updated)
        }
        patched.credential_requests = list

        let item = TimelineItem(type: "message", message: patched)
        let revision = executionCleanupRevisions[conversationID] ?? 0
        if let request = try? await readRequest() {
            try? await applyPage(
                conversationID,
                page: MessagePage(items: [item], execution_cleanup_revision: revision),
                older: false,
                request: request,
                recordsHistory: false
            )
        } else {
            timelines[conversationID] = TimelineMerge.merge(
                current: timelines[conversationID] ?? [],
                page: [item],
                older: false,
                discarded: discarded
            )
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

    private func sessionRevision() async throws -> Int {
        let revision = await client.session.revision()
        if let ownerRevision, ownerRevision != revision { throw CancellationError() }
        try await client.session.assertOwner(user.id, revision: revision)
        ownerRevision = revision
        return revision
    }

    private func discardConversationAttempts(_ id: String) async {
        let token = epoch
        clearPending(id)
        await forgetInteractionDrafts(id)
        do {
            if let repository {
                let context = try await repository.writeContext()
                try await repository.deletePending(conversationID: id, write: context)
            } else {
                let revision = try await sessionRevision()
                try await client.session.removeConversationAttempts(id, userID: user.id, revision: revision)
            }
        } catch {
            guard token == epoch else { return }
            handleCleanupFailure(error, conversationID: id, kind: .discardPending)
        }
    }

    private func handleCleanupFailure(_ failure: ChatCleanupFailure) {
        for intent in failure.intents {
            handleCleanupFailure(failure, conversationID: intent.conversationID, kind: intent.kind)
        }
    }

    private func handleCleanupFailure(_ error: Error, conversationID: String, kind: ChatAttemptPersistence.CleanupKind) {
        if error is CancellationError { return }
        if let repositoryError = error as? ChatRepositoryError {
            switch repositoryError {
            case .staleWrite, .revokedConversation: return
            case .databaseUnavailable: break
            }
        }
        let reason = error.localizedDescription
        if let storageController {
            storageController.reportCleanupFailure(reason, conversationID: conversationID, kind: kind)
        } else {
            let previous = unpersistedCleanups[conversationID]
            unpersistedCleanups[conversationID] = previous == .revokeAccess ? .revokeAccess : kind
            blockForCleanup()
            storage = .degraded(reason: reason)
        }
        listError = reason
    }

    /// Removes one conversation's rendered state and books the revocation in the store, so a
    /// restart or an offline launch cannot show it again once access is known to be gone.
    private func revokeConversation(_ id: String, reason: ChatRevokeReason?) async {
        projectionRevision = UUID()
        let token = epoch
        // Stop rendering before IO. Access revocation must not first commit the weaker
        // discardPending intent: a crash in that gap would retain readable revoked history.
        clearConversationState(id)
        revokedChats.insert(id)
        conversations.removeAll { $0.id == id }
        if inspectedConversation?.id == id { inspectedConversation = nil }
        await forgetInteractionDrafts(id)
        do {
            if let reason, let repository {
                let context = try await repository.writeContext()
                guard token == epoch else { return }
                try await repository.revoke(id, reason: reason, write: context)
            } else if repository == nil, reason != nil {
                let revision = try await sessionRevision()
                guard token == epoch else { return }
                try await client.session.removeConversationAttempts(id, kind: .revokeAccess,
                                                                     userID: user.id, revision: revision)
            }
        } catch {
            guard token == epoch else { return }
            handleCleanupFailure(error, conversationID: id, kind: .revokeAccess)
        }
    }

    private func privateDraftConversationIDs() async -> Set<String> {
        let live = Set(interactionDrafts.watermarks.keys)
        guard let revision = try? await sessionRevision(),
              let stored = try? await client.session.draftLedgerConversationIDs(userID: user.id, revision: revision) else { return live }
        return live.union(stored)
    }

    private func forgetInteractionDrafts(_ id: String) async {
        interactionDrafts.remove(id)
        await eraseDraftLedger(id)
    }

    private func eraseDraftLedger(_ id: String) async {
        if let revision = try? await sessionRevision() {
            try? await client.session.removeDraftLedger(id, userID: user.id, revision: revision)
        }
    }

    private func clearConversationState(_ id: String) {
        if id == selectedID { currentWait = nil; cancelThreadRefresh() }
        evictThreadCache(conversationID: id)
        unreadThreads[id] = nil
        queuedDrafts[id] = nil; dirtyDraftIDs.remove(id)
        cancelAllPhotoUploads(for: id)
        localMediaImages.remove(conversationID: id)
        ProtectedMediaCleanup.notifyRevoked(conversationID: id)
        readSucceeded(.detail(id)); readSucceeded(.timeline(id)); readSucceeded(.earlier(id)); readSucceeded(.access(id))
        recordReadingPosition(nil, in: id)
        timelines[id] = nil; before[id] = nil; drafts[id] = nil; draftTaskLinks[id] = nil; replies[id] = nil; attachments[id] = nil; draftPhotos[id] = nil; uploadDrafts[id] = nil
        let threadPrefix = "\(id):"
        for key in threadDrafts.keys where key.hasPrefix(threadPrefix) {
            threadDrafts[key] = nil
        }
        for key in threadDraftTaskLinks.keys where key.hasPrefix(threadPrefix) {
            threadDraftTaskLinks[key] = nil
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
        olderNeedsNetwork.remove(id); receivedTimelineResults.remove(id)
        clearPending(id)
    }

    private func clearPending(_ id: String) {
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
