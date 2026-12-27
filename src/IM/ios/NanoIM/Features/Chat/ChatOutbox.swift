import Foundation
import Observation

@MainActor @Observable
final class ChatOutbox {
    private let inbox: ChatConversationSync

    init(inbox: ChatConversationSync) {
        self.inbox = inbox
    }

    /// Ordered local optimistic/failed outbox covering both main chat and thread scopes.
    private(set) var optimisticMessages: [OptimisticMessage] = [] { didSet { pendingRevision = UUID() } }
    /// Confirmed thread replies delivered via HTTP 201 or WS echo pending consumption by ThreadView.
    private(set) var liveThreadConfirmations: [String: [ChatMessage]] = [:]
    /// Monotonic counter incremented on every thread confirmation (including HTTP 201 updates after WS echo).
    private(set) var liveThreadConfirmationSeq: [String: Int] = [:]
    /// Thread roots known to have been deleted or become unavailable during a send.
    var unavailableThreadRoots: Set<String> = []
    /// Maps confirmed server message.id -> original client Idempotency-Key so SwiftUI keeps stable row identity.
    @ObservationIgnored private var visualKeysByMessageID: [String: String] = [:]

    @ObservationIgnored private var lastEnqueueTimestampMs: Int64 = 0
    private static let optimisticISOFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    func nextOptimisticEnqueueTimestamp() -> (date: Date, iso: String) {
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
    @ObservationIgnored private(set) var pendingRevision = UUID()

    private(set) var interactionSending: Set<String> = []
    var sending: Set<String> = []

    /// Unconfirmed sends waiting for the first successful sync to resolve their conversation.
    var pendingCount = 0

    func reset() {
        lastEnqueueTimestampMs = 0
        optimisticMessages.removeAll()
        interactionPending.removeAll()
        interactionSending.removeAll()
        sending.removeAll()
        liveThreadConfirmations.removeAll()
        liveThreadConfirmationSeq.removeAll()
        unavailableThreadRoots.removeAll()
        visualKeysByMessageID.removeAll()
        syncLegacyPending()
    }

    func rememberKey(_ key: String, for messageID: String) {
        visualKeysByMessageID[messageID] = key
    }

    func append(_ item: OptimisticMessage) {
        optimisticMessages.append(item)
        syncLegacyPending()
    }

    func requeue(_ key: String) -> OptimisticMessage? {
        guard let idx = optimisticMessages.firstIndex(where: { $0.key == key }),
              optimisticMessages[idx].state == .failedRetryable else { return nil }
        let item = optimisticMessages[idx]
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
        return item
    }

    func completePhoto(_ photoID: UUID, with attachment: ChatAttachment, in id: String) {
        guard let index = optimisticMessages.firstIndex(where: {
            $0.conversationID == id && $0.pendingPhotos.contains(where: { $0.id == photoID })
        }) else { return }
        finishPhoto(photoID, at: index, attachment: attachment)
    }

    func confirm(_ message: ChatMessage, in threadScope: String) {
        var list = liveThreadConfirmations[threadScope] ?? []
        if let existing = list.firstIndex(where: { $0.id == message.id }) {
            list[existing] = message
        } else {
            list.append(message)
        }
        liveThreadConfirmations[threadScope] = list
        liveThreadConfirmationSeq[threadScope, default: 0] += 1
    }

    func restoreHandoff(_ attempts: [SendAttempt], unconfirmedText: String) {
        for attempt in attempts {
            if let source = attempt.sourceMessageID, interactionPending[source] != nil { continue }
            adopt(attempt, unconfirmedText: unconfirmedText)
        }
        pendingCount = optimisticMessages.count + interactionPending.count
    }

    func restoreRepository(_ attempts: [SendAttempt], unconfirmedText: String) {
        // Preserve both in-flight sends and unpersisted Phase 1 photo failures (requestBody == nil).
        let retainedKeys = Set(optimisticMessages.filter {
            $0.state.isInFlight || (!$0.pendingPhotos.isEmpty && $0.draft.requestBody == nil)
        }.map(\.key))
        optimisticMessages.removeAll { !retainedKeys.contains($0.key) }
        interactionPending = [:]
        for attempt in attempts { adopt(attempt, unconfirmedText: unconfirmedText) }
        syncLegacyPending()
    }

    /// A restored attempt becomes a local outbox projection row only; nothing is submitted from here.
    private func adopt(_ attempt: SendAttempt, unconfirmedText: String) {
        if let source = attempt.sourceMessageID {
            interactionPending[source] = attempt
        } else {
            guard !optimisticMessages.contains(where: { $0.key == attempt.draft.key }) else { return }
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
            append(item)
        }
    }

    func beginRecovery(_ key: String) -> Bool {
        guard let index = optimisticMessages.firstIndex(where: { $0.key == key }) else { return false }
        optimisticMessages[index].state = .recovering
        return true
    }

    func unconfirmed(_ key: String, fallback: String) -> String? {
        guard let index = optimisticMessages.firstIndex(where: { $0.key == key }) else { return nil }
        optimisticMessages[index].state = .failedRetryable
        let failure = optimisticMessages[index].errorMessage ?? fallback
        optimisticMessages[index].errorMessage = failure
        syncLegacyPending()
        return failure
    }

    func remove(at index: Int) -> OptimisticMessage {
        let removed = optimisticMessages.remove(at: index)
        syncLegacyPending()
        return removed
    }

    func clear(_ id: String, root: String? = nil) {
        optimisticMessages.removeAll {
            $0.conversationID == id && (root == nil || $0.threadRootMessageID == root)
        }
        syncLegacyPending()
    }

    func startPhoto(_ id: UUID, at index: Int) {
        optimisticMessages[index].uploadingPhotoIDs.insert(id)
    }

    func finishPhoto(_ id: UUID, at index: Int, attachment: ChatAttachment? = nil) {
        if let attachment, let photo = optimisticMessages[index].pendingPhotos.firstIndex(where: { $0.id == id }) {
            optimisticMessages[index].pendingPhotos[photo].uploaded = attachment
        }
        optimisticMessages[index].uploadingPhotoIDs.remove(id)
        optimisticMessages[index].failedPhotoIDs.remove(id)
    }

    func failPhoto(_ id: UUID, at index: Int) {
        optimisticMessages[index].uploadingPhotoIDs.removeAll()
        optimisticMessages[index].failedPhotoIDs.insert(id)
    }

    func attachPhotos(_ uploaded: [UUID: ChatAttachment], at index: Int) {
        let ordered = optimisticMessages[index].pendingPhotos.compactMap { uploaded[$0.id] ?? $0.uploaded }
        let existing = Set(optimisticMessages[index].draft.attachments.map(\.url))
        optimisticMessages[index].draft.attachments.append(contentsOf: ordered.filter { !existing.contains($0.url) })
        optimisticMessages[index].uploadingPhotoIDs.removeAll()
        optimisticMessages[index].failedPhotoIDs.removeAll()
        syncLegacyPending()
    }

    func freeze(_ draft: PendingSend, at index: Int) {
        optimisticMessages[index].draft = draft
        syncLegacyPending()
    }

    func beginSending(at index: Int) {
        optimisticMessages[index].state = .sending
    }

    func requireCardFlush(_ required: Bool, at index: Int) {
        optimisticMessages[index].needsCardFlush = required
    }

    func markPosted(at index: Int) {
        optimisticMessages[index].hasPosted = true
    }

    func markFailed(at index: Int, kind: OptimisticSendState, message: String,
                    code: String?, detail: String?, failureKind: String) -> OptimisticMessage {
        optimisticMessages[index].state = kind
        optimisticMessages[index].errorMessage = message
        optimisticMessages[index].errorCode = code
        optimisticMessages[index].errorDetail = detail
        optimisticMessages[index].draft.failureKind = failureKind
        optimisticMessages[index].draft.lastError = message
        optimisticMessages[index].draft.errorCode = code
        syncLegacyPending()
        return optimisticMessages[index]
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
                isDirectChat: !inbox.isGroupConversation(cid),
                errorMessage: draft.lastError,
                errorCode: draft.errorCode,
                errorDetail: nil
            ))
        }
        optimisticMessages = next
        pendingCount = optimisticMessages.count + interactionPending.count
    }

    /// Stable SwiftUI row key so optimistic-to-confirmed message replacement never flickers or remounts.
    func visualKey(for message: ChatMessage) -> String {
        if let clientKey = message.client_idempotency_key, !clientKey.isEmpty { return clientKey }
        if let mapped = visualKeysByMessageID[message.id] { return mapped }
        return message.id
    }

    /// True if either the main chat or any thread within `conversationID` has a failed send bubble.
    func hasFailedSends(_ conversationID: String) -> Bool {
        optimisticMessages.contains { $0.conversationID == conversationID && $0.state.isFailed }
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
    static func scopeKey(conversationID: String, threadRootID: String?) -> String {
        "\(conversationID)::\(threadRootID ?? "")"
    }


    func beginInteraction(_ source: String) -> Bool {
        interactionSending.insert(source).inserted
    }

    func endInteraction(_ source: String) {
        interactionSending.remove(source)
    }

    func trackInteraction(_ attempt: SendAttempt) {
        guard let source = attempt.sourceMessageID else { return }
        interactionPending[source] = attempt
    }

    func resolveInteraction(_ source: String) {
        interactionPending[source] = nil
    }

    func clearInteractions(in id: String) {
        for (source, attempt) in interactionPending where attempt.conversationID == id {
            interactionPending[source] = nil
            interactionSending.remove(source)
        }
    }
}

extension ChatStore {
    /// Unmerged local optimistic/failed tail bubbles for a main chat or thread timeline.
    func optimisticTail(conversationID: String, threadRootID: String? = nil, confirmedMessages: [ChatMessage]? = nil) -> [OptimisticMessage] {
        var confirmedKeys = Set<String>()
        let confirmed = confirmedMessages ?? (history.timelines[conversationID]?.compactMap(\.message) ?? [])
        for msg in confirmed {
            confirmedKeys.insert(msg.id)
            if let ck = msg.client_idempotency_key { confirmedKeys.insert(ck) }
        }
        return outbox.optimisticMessages.filter {
            $0.conversationID == conversationID
                && $0.threadRootMessageID == threadRootID
                && !confirmedKeys.contains($0.key)
        }
    }

    /// True when the main composer currently holds unsent text, attachments, draft photos, or uploads.
    func hasMainDraftConflict(_ id: String) -> Bool {
        let text = (composer.drafts[id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return !text.isEmpty || !(uploads.attachments[id] ?? []).isEmpty || !(uploads.draftPhotos[id] ?? []).isEmpty || !(uploads.uploadDrafts[id] ?? []).isEmpty
    }

    /// Synchronously enqueue a 0ms optimistic main-chat message and release the composer immediately.
    @discardableResult
    func enqueueSend(_ id: String, textOnly: Bool = false) -> String? {
        let chat = inbox.inspectedConversation?.id == id ? inbox.inspectedConversation : inbox.conversations.first { $0.id == id }
        guard chat?.can_write != false, chat?.dissolved_at == nil else { return nil }
        guard access.canRead(id) else { return nil }
        guard !(uploads.uploadDrafts[id] ?? []).contains(where: \.uploading),
              textOnly || (uploads.uploadDrafts[id] ?? []).isEmpty else { return nil }
        let visibleContent = composer.drafts[id] ?? ""
        let visibleLinks = ComposerTaskLink.resolve(visibleContent, links: composer.draftTaskLinks[id] ?? [])
        let visibleEmojis = ComposerInlineEmoji.resolve(visibleContent, emojis: composer.draftEmojis[id] ?? [], taskLinks: visibleLinks)
        let existingFiles = textOnly ? [] : (uploads.attachments[id] ?? [])
        let photos = textOnly ? [] : (uploads.draftPhotos[id] ?? [])
        guard !visibleContent.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !existingFiles.isEmpty || !photos.isEmpty else { return nil }
        let clickedReply = composer.replies[id]
        let (now, createdAt) = outbox.nextOptimisticEnqueueTimestamp()
        let isDirect = !inbox.isGroupConversation(id)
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
        outbox.append(item)
        errors[id] = nil
        // 0ms composer release: clear draft, quote, and sent media immediately so user can keep typing.
        composer.replies[id] = nil
        setDraft(id, "", taskLinks: [], emojis: [])
        if !textOnly {
            uploads.attachments[id] = []
            uploads.draftPhotos[id] = nil
        }
        pipeline.beginDirectSend(item, drafts: interactionDrafts)
        for photo in photos where photo.uploaded == nil {
            _ = media.ensurePhotoUploadTask(photo, conversationID: id)
        }
        submission.scheduleImmediateAttemptPersistence(key: item.key, token: sendEpoch)
        submission.startDrainScope(conversationID: id, threadRootID: nil)
        return item.key
    }

    /// Synchronously enqueue a 0ms optimistic Crewden Buddies sticker without clearing unsent draft text.
    @discardableResult
    func enqueueStickerSend(_ id: String, sticker: MessageSticker) -> String? {
        let chat = inbox.inspectedConversation?.id == id ? inbox.inspectedConversation : inbox.conversations.first { $0.id == id }
        guard chat?.can_write != false, chat?.dissolved_at == nil else { return nil }
        guard access.canRead(id) else { return nil }
        let clickedReply = composer.replies[id]
        let (now, createdAt) = outbox.nextOptimisticEnqueueTimestamp()
        let isDirect = !inbox.isGroupConversation(id)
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
        outbox.append(item)
        errors[id] = nil
        if clickedReply != nil {
            composer.replies[id] = nil
        }
        pipeline.beginDirectSend(item, drafts: interactionDrafts)
        submission.scheduleImmediateAttemptPersistence(key: item.key, token: sendEpoch)
        submission.startDrainScope(conversationID: id, threadRootID: nil)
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
        guard access.canRead(id), !outbox.unavailableThreadRoots.contains(rootID) else { return nil }
        let (now, createdAt) = outbox.nextOptimisticEnqueueTimestamp()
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
        outbox.append(item)
        submission.scheduleImmediateAttemptPersistence(key: item.key, token: sendEpoch)
        submission.startDrainScope(conversationID: id, threadRootID: rootID)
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
        guard access.canRead(id), !outbox.unavailableThreadRoots.contains(rootID) else { return nil }
        let (now, createdAt) = outbox.nextOptimisticEnqueueTimestamp()
        let needsPhotoUpload = photos.contains { $0.uploaded == nil }
        let readyAttachments = needsPhotoUpload ? attachments : (attachments + photos.compactMap(\.uploaded))
        for photo in photos {
            uploads.cacheLocalMedia(data: photo.data, url: "draft://\(photo.id.uuidString)", conversationID: id)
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
        outbox.append(item)
        for photo in photos where photo.uploaded == nil {
            _ = media.ensurePhotoUploadTask(photo, conversationID: id)
        }
        submission.scheduleImmediateAttemptPersistence(key: item.key, token: sendEpoch)
        submission.startDrainScope(conversationID: id, threadRootID: rootID)
        return item.key
    }

    /// Retry one failed retryable optimistic bubble using its original immutable Idempotency-Key.
    func retryOptimistic(_ key: String) {
        guard let item = outbox.requeue(key) else { return }
        pipeline.cancelPreparation(key)
        pipeline.beginDirectSend(item, drafts: interactionDrafts)
        for photo in item.pendingPhotos where photo.uploaded == nil {
            _ = media.ensurePhotoUploadTask(photo, conversationID: item.conversationID)
        }
        submission.scheduleImmediateAttemptPersistence(key: key, token: sendEpoch)
        submission.startDrainScope(conversationID: item.conversationID, threadRootID: item.threadRootMessageID)
    }

    /// Cancel an optimistic send while still uploading photos (`!hasPosted`) or after failure,
    /// without interrupting subsequent queued items in the same FIFO scope.
    func cancelOptimistic(_ key: String) {
        guard let idx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
        let target = outbox.optimisticMessages[idx]
        guard !target.hasPosted || target.state.isFailed else { return }
        for photo in target.pendingPhotos {
            if let entry = uploads.photoUploadTasks.removeValue(forKey: photo.id) {
                entry.task.cancel()
            }
        }
        deleteOptimistic(key)
    }

    /// Delete one failed or cancelled optimistic bubble immediately without extra confirmation.
    func deleteOptimistic(_ key: String) {
        guard let idx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) else { return }
        let inflightPersist = pipeline.cancelPreparation(key)
        let removed = outbox.remove(at: idx)
        pipeline.endDirectSend(key, in: removed.conversationID, drafts: interactionDrafts)
        if !outbox.hasFailedSends(removed.conversationID) {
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
        guard let item = outbox.optimisticMessages.first(where: { $0.key == key }) else { return nil }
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
        guard let item = outbox.optimisticMessages.first(where: { $0.key == key }),
              item.draft.sticker == nil else { return }
        let cid = item.conversationID
        guard let payload = consumeOptimisticForReedit(key) else { return }
        uploads.cancelDraftPhotoUploads(for: cid)
        let decodedLinks = ComposerTaskLink.decodeStoredDraft(payload.content, origin: client.baseURL)
        let hydrated = ComposerInlineEmoji.hydrate(text: decodedLinks.text, links: decodedLinks.links)
        setDraft(cid, hydrated.text, taskLinks: hydrated.links, emojis: hydrated.emojis)
        composer.replies[cid] = payload.reply
        uploads.attachments[cid] = payload.attachments
        uploads.draftPhotos[cid] = payload.photos.isEmpty ? nil : payload.photos
        uploads.uploadDrafts[cid] = []
        if payload.errorCode == "resource_not_found" {
            for photo in payload.photos {
                media.startQuietPreupload(photo, conversationID: cid)
            }
        }
    }

    /// Legacy async send entrypoint preserved for unit tests; delegates to the 0ms FIFO outbox and awaits its scope.
    func send(_ id: String, retry: Bool = false, textOnly: Bool = false) async {
        await recovery.attemptRestore?.value
        if retry {
            guard let target = outbox.optimisticMessages.first(where: { $0.conversationID == id && $0.threadRootMessageID == nil && $0.state == .failedRetryable })
                    ?? outbox.optimisticMessages.first(where: { $0.conversationID == id && $0.threadRootMessageID == nil }) else { return }
            retryOptimistic(target.key)
            await pipeline.waitForDrain(ChatOutbox.scopeKey(conversationID: id, threadRootID: nil))
            return
        }
        guard enqueueSend(id, textOnly: textOnly) != nil else { return }
        await pipeline.waitForDrain(ChatOutbox.scopeKey(conversationID: id, threadRootID: nil))
    }

    func convergeOptimistic(key: String, message: ChatMessage, cleanupRevision: Int) async {
        outbox.rememberKey(key, for: message.id)
        let inflightPersist = pipeline.cancelPreparation(key)
        var removedItem: OptimisticMessage?
        if let idx = outbox.optimisticMessages.firstIndex(where: { $0.key == key }) {
            let item = outbox.remove(at: idx)
            removedItem = item
            pipeline.endDirectSend(key, in: item.conversationID, drafts: interactionDrafts)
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
            let threadScope = ChatOutbox.scopeKey(conversationID: message.conversation_id, threadRootID: rootID)
            outbox.confirm(message, in: threadScope)
        } else {
            await appendSent(message, cleanupRevision: cleanupRevision)
        }
        if !outbox.hasFailedSends(message.conversation_id) {
            errors[message.conversation_id] = nil
        }
    }

    /// Reconcile confirmed messages from history refreshes against in-flight/failed outbox items by `client_idempotency_key`.
    func reconcileConfirmedMessages(_ messages: [ChatMessage]) {
        guard !outbox.optimisticMessages.isEmpty else { return }
        for message in messages {
            guard let clientKey = message.client_idempotency_key, !clientKey.isEmpty else { continue }
            if let idx = outbox.optimisticMessages.firstIndex(where: { $0.key == clientKey }) {
                outbox.rememberKey(clientKey, for: message.id)
                let inflightPersist = pipeline.cancelPreparation(clientKey)
                let removed = outbox.remove(at: idx)
                pipeline.endDirectSend(clientKey, in: removed.conversationID, drafts: interactionDrafts)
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

    func clearPending(_ id: String) {
        for item in outbox.optimisticMessages where item.conversationID == id {
            pipeline.cancelPreparation(item.key)
            for photo in item.pendingPhotos {
                if let entry = uploads.photoUploadTasks.removeValue(forKey: photo.id) {
                    entry.task.cancel()
                }
            }
            pipeline.endDirectSend(item.key, in: id, drafts: interactionDrafts)
        }
        outbox.clear(id)
        pipeline.cancelScopes(for: id)
        outbox.clearInteractions(in: id)
    }
}
