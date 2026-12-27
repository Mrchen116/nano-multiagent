import Foundation
import Observation

@MainActor @Observable
final class ChatConnectionCoordinator {
    private(set) var continuity = ChatConnectionContinuity()
    @ObservationIgnored let reconnectSleep: @Sendable (TimeInterval) async throws -> Void
    @ObservationIgnored let continuityTiming: ChatContinuityTiming
    @ObservationIgnored private var continuityTimer: Task<Void, Never>?
    @ObservationIgnored private var continuityTimerID = UUID()
    private(set) var continuityDeadline: Date?
    @ObservationIgnored private var continuitySuspended = false
    private var continuityRevision = UUID()

    @ObservationIgnored private(set) var streamStop: Task<Void, Never>?
    @ObservationIgnored var foregroundCorrection: Task<Void, Never>?
    @ObservationIgnored var foregroundCorrectionID: UUID?

    @ObservationIgnored var latestReadResult: [ChatReadScope: UInt64] = [:]

    let isForeground: @MainActor () -> Bool
    let stream: UserStream

    init(stream: UserStream, timing: ChatContinuityTiming,
         sleep: @escaping @Sendable (TimeInterval) async throws -> Void,
         isForeground: @escaping @MainActor () -> Bool) {
        self.stream = stream
        continuityTiming = timing
        reconnectSleep = sleep
        self.isForeground = isForeground
        continuity.updateTransport(.starting, now: timing.now())
    }

    func transportChanged(_ state: ConnectionState) {
        continuity.updateTransport(state, now: continuityTiming.now())
        scheduleContinuityDeadline()
    }

    func resume(_ state: ConnectionState) {
        continuitySuspended = false
        transportChanged(state)
    }

    func stop() {
        foregroundCorrection?.cancel()
        foregroundCorrection = nil
        foregroundCorrectionID = nil
        continuitySuspended = true
        cancelContinuityDeadline()
        stopStream()
    }

    func reset() {
        continuity = ChatConnectionContinuity()
        latestReadResult.removeAll()
        cancelContinuityDeadline()
    }

    func presentation(_ surface: ChatConnectionSurface, hasContent: Bool) -> ChatConnectionPresentation? {
        _ = continuityRevision // One deadline wake invalidates observation, not a per-second ticker.
        return continuity.presentation(surface: surface, now: continuityTiming.now(), hasContent: hasContent)
    }

    func readSucceeded(_ scope: ChatReadScope) {
        continuity.readSucceeded(scope)
        scheduleContinuityDeadline()
    }

    func readFailed(_ scope: ChatReadScope, failure: ChatFailure, message: String, temporary: Bool) {
        continuity.readFailed(scope, failure: failure, message: message, now: continuityTiming.now(), isTemporary: temporary)
        scheduleContinuityDeadline()
    }

    func acceptReadResult(_ scope: ChatReadScope, request: ChatStore.ReadRequest, epoch: UUID) -> Bool {
        guard request.epoch == epoch, request.sequence >= (latestReadResult[scope] ?? 0) else { return false }
        latestReadResult[scope] = request.sequence
        return true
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
        let timerID = continuityTimerID, timing = continuityTiming
        continuityTimer = Task { [weak self] in
            do { try await timing.sleep(max(0, deadline.timeIntervalSince(now))) } catch { return }
            guard let self, !Task.isCancelled, timerID == self.continuityTimerID else { return }
            self.continuityTimer = nil; self.continuityDeadline = nil
            self.continuityRevision = UUID()
            self.scheduleContinuityDeadline()
        }
    }

    func stopStream() {
        let previous = streamStop
        streamStop = Task {
            await previous?.value
            await stream.stop()
        }
    }
}

extension ChatStore {
    func connectionPresentation(_ surface: ChatConnectionSurface) -> ChatConnectionPresentation? {
        let hasContent: Bool
        switch surface {
        case .list: hasContent = inbox.listPhase == .loaded || inbox.listPhase == .empty
        case .conversation(let id):
            hasContent = !access.checkingAccess.contains(id) && (timelinePhase(id) == .loaded || timelinePhase(id) == .empty)
        }
        return transport.presentation(surface, hasContent: hasContent)
    }

    func readFailureBody(_ scope: ChatReadScope) -> String {
        if let failure = transport.continuity.readFailures[scope] {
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
        let failed = Set(transport.continuity.readFailures.keys)
        let token = epoch
        // Authority must recover before loadChat, which correctly refuses reads while access
        // is inconclusive. Dictionary iteration could otherwise make Retry silently skip it.
        for scope in scopes where failed.contains(scope) {
            guard token == epoch, !Task.isCancelled else { return }
            guard transport.continuity.readFailures[scope] != nil else { continue }
            switch scope {
            case .list: await conversationUpdates.loadConversations()
            case .detail(let id): await conversationUpdates.inspectConversation(id)
            case .timeline(let id): await loadChat(id)
            case .earlier(let id):
                if let loadEarlier { await loadEarlier() }
                else { await loadChat(id, older: true) }
            case .access(let id): await conversationUpdates.retryAccess(id)
            }
        }
    }

    func recordReadFailure(_ scope: ChatReadScope, error: Error, request: ReadRequest) {
        guard !(error is CancellationError), (error as? ChatRepositoryError) != .staleWrite else { return }
        let failure = ChatFailure.from(error)
        if failure == .unauthorized || failure == .deactivated {
            connection = failure.connection ?? connection
            return
        }
        guard transport.acceptReadResult(scope, request: request, epoch: epoch) else { return }
        if case .timeline(let id) = scope, id == selectedID { currentWait = nil }
        // Protocol/local correction failures also belong to the read, not to a failed send or
        // pin operation. Their no-cache state must finish without diagnosing a network fault.
        // Known authority refusals are handled by the caller before reaching this adapter.
        let status = (error as? APIError)?.status
        let temporary = error is URLError || status == 0 || status == 408 || status == 429 || status.map { (500...599).contains($0) } == true
        transport.readFailed(scope, failure: failure, message: error.localizedDescription, temporary: temporary)
    }

    func readSucceeded(_ scope: ChatReadScope, request: ReadRequest? = nil) {
        if let request, !transport.acceptReadResult(scope, request: request, epoch: epoch) { return }
        transport.readSucceeded(scope)
    }

    func fullSyncSucceeded(_ request: ReadRequest) {
        readSucceeded(.list, request: request)
        for scope in Array(transport.continuity.readFailures.keys) {
            if case .access(let id) = scope, !access.checkingAccess.contains(id) { readSucceeded(scope, request: request) }
        }
    }

    func run() async {
        guard !connection.requiresSignOut else { return }
        let token = epoch
        await transport.streamStop?.value
        guard token == epoch, !Task.isCancelled else { return }
        // Foreground is one of the three retry points for an unopenable partition.
        if case .degraded = storage { await retryStorage() }
        guard token == epoch, !Task.isCancelled else { return }
        transport.resume(connection)
        var attempt = 0
        defer {
            if token == epoch {
                transport.foregroundCorrection?.cancel()
                transport.foregroundCorrection = nil
                transport.foregroundCorrectionID = nil
                transport.stopStream()
            }
        }
        await loadSeed()
        await reloadPending()
        while !Task.isCancelled && token == epoch {
            do {
                connection = inbox.listPhase == .loaded ? .syncing : .starting
                let currentUser = try await client.session.updateUser()
                guard token == epoch, !Task.isCancelled else { return }
                guard currentUser.accountEnabled else { connection = .deactivated; return }
                receipts.confirmMessageDelivery([], client: client)
                receipts.confirmMessageRead([], client: client)
                let request = try await readRequest()
                let sync: SyncSnapshot
                do {
                    sync = try await client.get("/im/v1/sync")
                    guard await isCurrent(request) else { continue }
                    try await conversationUpdates.applySnapshot(sync, request: request, deferSelectedDetail: true)
                } catch {
                    guard token == epoch, !Task.isCancelled else { return }
                    recordReadFailure(.list, error: error, request: request)
                    throw error
                }
                guard token == epoch, !Task.isCancelled else { return }
                guard !connection.requiresSignOut else { return }
                receipts.confirmMessageDelivery(sync.pending_receipt_message_ids ?? [], client: client)
                // A content snapshot cannot prove that the real-time stream is usable.
                fullSyncSucceeded(request)
                directory.contactsChanged(nil)
                journal.notificationFloor = sync.max_event_id
                if journal.cursor == nil { journal.cursor = sync.max_event_id }
                correctForegroundContent(epoch: token)
                let events = try await transport.stream.connect(after: journal.cursor ?? sync.max_event_id, contactsRevision: sync.contacts_revision)
                guard token == epoch, !Task.isCancelled, !connection.requiresSignOut else { return }
                _ = try? await client.session.updateUser()
                guard token == epoch, !Task.isCancelled, !connection.requiresSignOut else { return }
                connection = .online; attempt = 0
                previews.invalidateMessagePreviews()
                NotificationCenter.default.post(name: .nanoTaskAccessReset, object: client)
                var needsResync = false
                for try await event in events {
                    guard token == epoch, !Task.isCancelled else { return }
                    if event.op == "membership_changed" {
                        let id = event.data?["conversation_id"].stringValue
                        previews.invalidateMessagePreviews(conversationID: id)
                        NotificationCenter.default.post(name: .nanoTaskAccessReset, object: client)
                        if let id {
                            await conversationUpdates.verifyAccess(id)
                        } else {
                            journal.needsList = true; scheduleRefresh()
                        }
                        continue
                    }
                    if event.op == "resync_required" {
                        needsResync = true
                        previews.invalidateMessagePreviews()
                        journal.cursor = nil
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
                    if !transport.isForeground() {
                        // Pause cleanly while backgrounded; NanoIMApp restarts run() when scenePhase becomes .active.
                        return
                    }
                    let delay = max(api.retryAfter, 30)
                    attempt = max(attempt, 1)
                    try? await transport.reconnectSleep(delay)
                    continue
                }
                let failure = ChatFailure.from(error)
                if inbox.listPhase == .loadingFirst { inbox.listPhase = .failed }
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
                try? await transport.reconnectSleep(delay)
            }
        }
    }

    /// Neither a slow content read nor a failed socket handshake should block the other.
    private func correctForegroundContent(epoch token: UUID) {
        transport.foregroundCorrection?.cancel()
        let correctionID = UUID()
        transport.foregroundCorrectionID = correctionID
        transport.foregroundCorrection = Task {
            defer {
                if transport.foregroundCorrectionID == correctionID {
                    transport.foregroundCorrection = nil
                    transport.foregroundCorrectionID = nil
                }
            }
            await recoverPending()
            guard token == epoch, !Task.isCancelled else { return }
            await interactionDrafts.foreground(activeConversation: selectedID)
            guard token == epoch, !Task.isCancelled else { return }
            if let selectedID, interactionDrafts.failure(selectedID) != nil { _ = await flushDrafts(selectedID) }
            guard token == epoch, !Task.isCancelled else { return }
            if let selectedID {
                if access.checkingAccess.contains(selectedID) {
                    await conversationUpdates.retryAccess(selectedID)
                    return
                }
                if !inbox.conversations.contains(where: { $0.id == selectedID })
                    || transport.continuity.readFailures[.detail(selectedID)] != nil {
                    await conversationUpdates.inspectConversation(selectedID)
                }
                guard token == epoch, !Task.isCancelled, self.selectedID == selectedID else { return }
                await loadChat(selectedID)
                if openThreadRoot != nil { threadRevision += 1 }
            }
        }
    }
}
