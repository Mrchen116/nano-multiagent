import Foundation
import Observation
@MainActor @Observable
final class ChatAccessRecovery {
    var checkingAccess: Set<String> = []

    var revokedChats: Set<String> = []

    @ObservationIgnored var accessRecovery: Task<Void, Never>?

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
}

extension ChatStore {
    /// Targeted access check for `membership_changed` (design D11): keep the list row, hold the
    /// timeline behind the existing "checking access" placeholder, and let the detail response
    /// decide. A transport failure decides nothing — the next successful sync converges.
    func verifyAccess(_ id: String, preserveTimeline: Bool = false) async {
        if id == selectedID { cancelThreadRefresh() }
        access.checkingAccess.insert(id)
        threadCache.evictThreadCache(conversationID: id)
        if !preserveTimeline {
            history.hide(id)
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
            if inbox.inspectedConversation?.id == id || selectedID == id { inbox.inspectedConversation = value }
            access.allow(id)
            readSucceeded(.access(id), request: request)
            await loadLocalTimeline(id)
            if preserveTimeline || (history.timelines[id]?.isEmpty ?? true) { await loadChat(id) }
        } catch {
            guard await isCurrent(request), !(error is CancellationError) else { return }
            let failure = ChatFailure.from(error)
            switch failure {
            case .forbidden:
                await revokeConversation(id, reason: .membershipDenied)
                access.revokedChats.insert(id)
                inbox.conversations.removeAll { $0.id == id }
            case .unauthorized, .deactivated:
                recordReadFailure(.access(id), error: error, request: request)
            default:
                recordReadFailure(.access(id), error: error, request: request)
                scheduleAccessRecovery()
            }
        }
    }

    /// The placeholder's retry must recheck authority, not reload a list that cannot decide absence.
    func retryAccess(_ id: String) async { await verifyAccess(id, preserveTimeline: history.timelines[id] != nil) }

    /// A healthy socket may never reconnect. Resolve an inconclusive membership check with
    /// bounded full-sync retries rather than leaving its placeholder there indefinitely.
    func scheduleAccessRecovery() {
        guard access.accessRecovery == nil else { return }
        let token = epoch
        access.accessRecovery = Task { [weak self] in
            guard let self else { return }
            defer { if token == self.epoch { self.access.accessRecovery = nil } }
            for delay in [1, 2, 4] {
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                guard token == self.epoch, !Task.isCancelled, !self.access.checkingAccess.isEmpty else { return }
                guard let request = try? await self.readRequest() else { continue }
                do {
                    let sync: SyncSnapshot = try await self.client.get("/im/v1/sync")
                    guard await self.isCurrent(request) else { continue }
                    try await self.applySnapshot(sync, request: request)
                    guard token == self.epoch, !Task.isCancelled else { return }
                    self.fullSyncSucceeded(request)
                    if let id = self.selectedID {
                        if self.access.checkingAccess.contains(id) { await self.retryAccess(id) }
                        else { await self.loadLocalTimeline(id) }
                    }
                    if self.access.checkingAccess.isEmpty { return }
                } catch {
                    guard token == self.epoch, !Task.isCancelled else { return }
                    if error is CancellationError || (error as? ChatRepositoryError) == .staleWrite { continue }
                    self.recordReadFailure(.list, error: error, request: request)
                    for id in self.access.checkingAccess { self.recordReadFailure(.access(id), error: error, request: request) }
                }
            }
            // A failed bounded recovery keeps the explicit retry available. It does not
            // infer revocation, clear the cache or introduce U7's connection coordinator.
        }
    }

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
        projectionRevision = UUID()
        let token = epoch
        // Stop rendering before IO. Access revocation must not first commit the weaker
        // discardPending intent: a crash in that gap would retain readable revoked history.
        clearConversationState(id)
        access.revokedChats.insert(id)
        inbox.conversations.removeAll { $0.id == id }
        if inbox.inspectedConversation?.id == id { inbox.inspectedConversation = nil }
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
        if id == selectedID { currentWait = nil; cancelThreadRefresh() }
        threadCache.evictThreadCache(conversationID: id)
        unreadThreads[id] = nil
        queuedDrafts[id] = nil; dirtyDraftIDs.remove(id)
        cancelAllPhotoUploads(for: id)
        localMediaImages.remove(conversationID: id)
        ProtectedMediaCleanup.notifyRevoked(conversationID: id)
        readSucceeded(.detail(id)); readSucceeded(.timeline(id)); readSucceeded(.earlier(id)); readSucceeded(.access(id))
        history.recordReadingPosition(nil, in: id)
        history.hide(id)
        drafts[id] = nil; draftTaskLinks[id] = nil; replies[id] = nil; attachments[id] = nil; draftPhotos[id] = nil; uploadDrafts[id] = nil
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
        clearPending(id)
    }
}
