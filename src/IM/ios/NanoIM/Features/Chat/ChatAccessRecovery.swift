import Foundation
import Observation

@MainActor @Observable
final class ChatAccessRecovery {
    private(set) var checkingAccess: Set<String> = []

    private(set) var revokedChats: Set<String> = []

    @ObservationIgnored private var accessRecovery: Task<Void, Never>?

    func stop() {
        accessRecovery?.cancel()
        accessRecovery = nil
    }

    func reset() {
        stop()
        revokedChats.removeAll()
        checkingAccess.removeAll()
    }

    func allow(_ id: String) {
        checkingAccess.remove(id)
        revokedChats.remove(id)
    }

    func canRead(_ id: String) -> Bool {
        !checkingAccess.contains(id) && !revokedChats.contains(id)
    }

    func beginChecking(_ id: String) {
        checkingAccess.insert(id)
    }

    func deny(_ id: String) {
        revokedChats.insert(id)
    }

    func restoreRevocations(_ ids: Set<String>) {
        revokedChats.formUnion(ids)
    }

    func admitMembers(_ members: Set<String>) {
        revokedChats.subtract(members)
    }

    func finishSnapshot(members: Set<String>, revoked: Set<String>) {
        revokedChats.formUnion(checkingAccess.subtracting(members))
        revokedChats.formUnion(revoked)
        checkingAccess.removeAll()
    }

    /// While storage is unavailable the selected visitor can still be waiting for a
    /// detail check. Do not remove the placeholder until cleanup has finished.
    func reconcileNetworkAccess(allowed: Set<String>) {
        revokedChats.formUnion(checkingAccess.subtracting(allowed))
        revokedChats.subtract(allowed)
    }

    func finishNetworkAccess(pendingDetail: String?) {
        checkingAccess = Set([pendingDetail].compactMap { $0 })
    }

    /// A healthy socket may never reconnect. Resolve an inconclusive membership check with
    /// bounded full-sync retries rather than leaving its placeholder there indefinitely.
    func scheduleRecovery(using updates: ChatConversationUpdates) {
        guard accessRecovery == nil else { return }
        let session = updates.session
        let token = session.epoch
        accessRecovery = Task { [weak self] in
            guard let self else { return }
            defer { if token == session.epoch { self.accessRecovery = nil } }
            for delay in [1, 2, 4] {
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                guard token == session.epoch, !Task.isCancelled, !self.checkingAccess.isEmpty else { return }
                guard let request = try? await session.readRequest() else { continue }
                do {
                    let sync: SyncSnapshot = try await updates.client.get("/im/v1/sync")
                    guard await session.isCurrent(request) else { continue }
                    try await updates.applySnapshot(sync, request: request)
                    guard token == session.epoch, !Task.isCancelled else { return }
                    session.readStatus.receipts.confirmMessageDelivery(sync.pending_receipt_message_ids ?? [], client: updates.client)
                    session.readStatus.receipts.confirmMessageRead([], client: updates.client)
                    session.fullSyncSucceeded(request)
                    if let id = session.selectedID {
                        if self.checkingAccess.contains(id) { await updates.retryAccess(id) }
                        else { await session.loadLocalTimeline(id) }
                    }
                    if self.checkingAccess.isEmpty { return }
                } catch {
                    guard token == session.epoch, !Task.isCancelled else { return }
                    if error is CancellationError || (error as? ChatRepositoryError) == .staleWrite { continue }
                    session.recordReadFailure(.list, error: error, request: request)
                    for id in self.checkingAccess { session.recordReadFailure(.access(id), error: error, request: request) }
                }
            }
            // A failed bounded recovery keeps the explicit retry available. It does not
            // infer revocation, clear the cache or introduce U7's connection coordinator.
        }
    }
}

extension ChatConversationUpdates {
    /// Targeted access check for `membership_changed` (design D11): keep the list row, hold the
    /// timeline behind the existing "checking access" placeholder, and let the detail response
    /// decide. A transport failure decides nothing — the next successful sync converges.
    func verifyAccess(_ id: String, preserveTimeline: Bool = false) async {
        if id == session.selectedID { threadCache.cancelThreadRefresh() }
        access.beginChecking(id)
        threadCache.evictThreadCache(conversationID: id)
        if !preserveTimeline {
            history.hide(id)
            session.readSucceeded(.earlier(id), request: nil)
        }
        if session.banner?.conversationID == id { session.banner = nil }
        guard let request = try? await session.readRequest() else { return }
        do {
            let loaded: Conversation = try await client.get("/im/v1/conversations/\(id.pathComponent)")
            guard await session.isCurrent(request) else { return }
            let value = try await persistConversation(loaded, request: request)
            guard await session.isCurrent(request) else { return }
            // The open view prefers inspected detail. Publish the access check here,
            // not in the shared writer: a late /read DTO must not replace that detail.
            if inbox.inspectedConversation?.id == id || session.selectedID == id { inbox.showDetail(value) }
            access.allow(id)
            session.readSucceeded(.access(id), request: request)
            await session.loadLocalTimeline(id)
            if preserveTimeline || (history.timelines[id]?.isEmpty ?? true) { await session.loadChat(id, older: false) }
        } catch {
            guard await session.isCurrent(request), !(error is CancellationError) else { return }
            let failure = ChatFailure.from(error)
            switch failure {
            case .forbidden:
                await session.revokeConversation(id, reason: .membershipDenied)
                access.deny(id)
                inbox.remove(id)
            case .unauthorized, .deactivated:
                session.recordReadFailure(.access(id), error: error, request: request)
            default:
                session.recordReadFailure(.access(id), error: error, request: request)
                access.scheduleRecovery(using: self)
            }
        }
    }

    /// The placeholder's retry must recheck authority, not reload a list that cannot decide absence.
    func retryAccess(_ id: String) async { await verifyAccess(id, preserveTimeline: history.timelines[id] != nil) }
}

extension ChatStore {
    func discardConversationAttempts(_ id: String) async {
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

    func handleCleanupFailure(_ failure: ChatCleanupFailure) {
        for intent in failure.intents {
            handleCleanupFailure(failure, conversationID: intent.conversationID, kind: intent.kind)
        }
    }

    func handleCleanupFailure(_ error: Error, conversationID: String, kind: ChatAttemptPersistence.CleanupKind) {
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
        inbox.listError = reason
    }

    /// Removes one conversation's rendered state and books the revocation in the store, so a
    /// restart or an offline launch cannot show it again once access is known to be gone.
    func revokeConversation(_ id: String, reason: ChatRevokeReason?) async {
        advanceProjection()
        let token = epoch
        // Stop rendering before IO. Access revocation must not first commit the weaker
        // discardPending intent: a crash in that gap would retain readable revoked history.
        clearConversationState(id)
        access.deny(id)
        inbox.remove(id)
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

    func privateDraftConversationIDs() async -> Set<String> {
        let live = Set(interactionDrafts.watermarks.keys)
        guard let revision = try? await sessionRevision(),
              let stored = try? await client.session.draftLedgerConversationIDs(userID: user.id, revision: revision) else { return live }
        return live.union(stored)
    }

    private func forgetInteractionDrafts(_ id: String) async {
        interactionDrafts.remove(id)
        await eraseDraftLedger(id)
    }

    func eraseDraftLedger(_ id: String) async {
        if let revision = try? await sessionRevision() {
            try? await client.session.removeDraftLedger(id, userID: user.id, revision: revision)
        }
    }

    func clearConversationState(_ id: String) {
        if id == selectedID { currentWait = nil; threadCache.cancelThreadRefresh() }
        threadCache.evictThreadCache(conversationID: id)
        receipts.clear(id)
        composer.queuedDrafts[id] = nil; composer.dirtyDraftIDs.remove(id)
        uploads.cancelAllPhotoUploads(for: id)
        uploads.localMediaImages.remove(conversationID: id)
        ProtectedMediaCleanup.notifyRevoked(conversationID: id)
        readSucceeded(.detail(id)); readSucceeded(.timeline(id)); readSucceeded(.earlier(id)); readSucceeded(.access(id))
        history.recordReadingPosition(nil, in: id)
        history.hide(id)
        composer.drafts[id] = nil; composer.draftTaskLinks[id] = nil; composer.replies[id] = nil; uploads.attachments[id] = nil; uploads.draftPhotos[id] = nil; uploads.uploadDrafts[id] = nil
        let threadPrefix = "\(id):"
        for key in composer.threadDrafts.keys where key.hasPrefix(threadPrefix) {
            composer.threadDrafts[key] = nil
        }
        for key in composer.threadDraftTaskLinks.keys where key.hasPrefix(threadPrefix) {
            composer.threadDraftTaskLinks[key] = nil
        }
        uploads.clearThreadAssets(for: id)
        clearPending(id)
    }
}
