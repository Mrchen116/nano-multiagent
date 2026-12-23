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
/// One instance binds a signed-in user to a storage partition. A ready repository is
/// the durable source for the first frame. Volatile progress, unfinished uploads and
/// degraded-storage attempts retain their own lifetimes across stream restarts.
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
    let composer = ChatComposerDrafts()
    var messageLocation: ChatMessageLocation?
    let previews = ChatMessagePreviewCache()
    let threadCache = ChatThreadCache()

    let uploads = ChatAttachmentUploads()
    let outbox: ChatOutbox
    let pipeline = ChatSendPipeline()
    @ObservationIgnored var unpersistedCleanups: [String: ChatAttemptPersistence.CleanupKind] = [:]
    @ObservationIgnored var cleanupBlocked = false
    let interactionDrafts: InteractionDraftCoordinator
    private(set) var interactionEpoch = UUID()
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
    var lastFullAt: String?
    var storage: ChatStorageState = .opening
    var banner: ChatBanner?
    let access = ChatAccessRecovery()
    private(set) var epoch = UUID()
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
    private(set) var sendEpoch = UUID()
    private var ownerRevision: Int?
    static let maxReadingPositionBridgePages = 5
    @ObservationIgnored var threadRefresh: Task<Void, Never>?
    @ObservationIgnored var pendingThreadRoots: Set<String> = []
    let receipts = ChatReadReceipts()
    let recovery = ChatAttemptRecovery()
    let storageController: ChatStorageController?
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
        outbox = ChatOutbox(inbox: inbox)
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
            await recovery.attemptRestore?.value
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
        for (id, body) in seed.drafts where !composer.dirtyDraftIDs.contains(id) && (composer.drafts[id] == nil || composer.drafts[id]?.isEmpty == true) {
            if readOnlyIDs.contains(id) {
                if !body.isEmpty || seed.replies[id] != nil {
                    composer.replies[id] = nil
                    setDraft(id, "", taskLinks: [])
                }
                continue
            }
            let decodedLinks = ComposerTaskLink.decodeStoredDraft(body, origin: client.baseURL)
            let hydrated = ComposerInlineEmoji.hydrate(text: decodedLinks.text, links: decodedLinks.links)
            composer.drafts[id] = hydrated.text
            composer.draftTaskLinks[id] = hydrated.links.isEmpty ? nil : hydrated.links
            composer.draftEmojis[id] = hydrated.emojis.isEmpty ? nil : hydrated.emojis
            composer.replies[id] = seed.replies[id]
        }
        for id in readOnlyIDs {
            clearReadOnlyDrafts(for: id)
        }
        outbox.pendingCount = seed.pendingCount
        lastFullAt = seed.connection.lastFullAt
        if journal.cursor == nil, seed.connection.maxEventID > 0 { journal.cursor = seed.connection.maxEventID }
        if inbox.listPhase == .loadingFirst, !inbox.conversations.isEmpty { inbox.listPhase = .loaded }
        if connection == .starting, !inbox.conversations.isEmpty { connection = .localOnly }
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
        pipeline.reset()
        uploads.reset()
        recovery.cancel()
        composer.reset()
        stop()
        receipts.reset()
        history.reset()
        unreadThreads = [:]
        messageLocation = nil
        outbox.reset()
        inbox.reset()
        openThreadRoot = nil
        access.reset()
        selectedID = nil; interactionDrafts.clear(); composeRequest = nil; banner = nil
        pendingThreadTarget = nil
        connection = .starting; lastFullAt = nil
        journal.reset()
        errors = [:]; directory.reset()
        transport.reset()
        taskCardsRevision = 0
        threadCache.evictAllThreadCache()
    }

    static func threadScopeKey(conversationID: String, rootMessageID: String) -> String {
        "\(conversationID)::\(rootMessageID)"
    }

    func requireWritable(_ id: String) throws {
        let chat = inbox.inspectedConversation?.id == id ? inbox.inspectedConversation : inbox.conversations.first { $0.id == id }
        guard !cleanupBlocked, unpersistedCleanups.isEmpty,
              access.canRead(id), chat?.can_write != false, chat?.dissolved_at == nil else {
            throw APIError(status: 403, detail: L("此聊天不能发送消息。", "This conversation does not allow sending."))
        }
    }

    @discardableResult
    func flushDrafts(_ id: String) async -> Bool {
        // Group drafts remain private until explicit submission.
        if inbox.isGroupConversation(id) { return true }
        return await interactionDrafts.flush(id)
    }

    func sessionRevision() async throws -> Int {
        let revision = await client.session.revision()
        if let ownerRevision, ownerRevision != revision { throw CancellationError() }
        try await client.session.assertOwner(user.id, revision: revision)
        ownerRevision = revision
        return revision
    }
}
