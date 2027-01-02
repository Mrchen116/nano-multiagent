import Foundation
import Observation

@MainActor @Observable
final class ChatComposerDrafts {
    var drafts: [String: String] = [:]
    var draftTaskLinks: [String: [DraftTaskLink]] = [:]
    var draftEmojis: [String: [DraftEmoji]] = [:]
    var threadDrafts: [String: String] = [:]
    var threadDraftTaskLinks: [String: [DraftTaskLink]] = [:]
    var threadDraftEmojis: [String: [DraftEmoji]] = [:]
    var replies: [String: ChatReply] = [:]

    @ObservationIgnored var draftFlush: Task<Void, Never>?
    @ObservationIgnored private var draftWriteTail: Task<Void, Never>?
    @ObservationIgnored var queuedDrafts: [String: String] = [:]
    @ObservationIgnored var dirtyDraftIDs: Set<String> = []

    func reset() {
        draftFlush?.cancel()
        draftFlush = nil
        draftWriteTail?.cancel()
        draftWriteTail = nil
        queuedDrafts.removeAll()
        dirtyDraftIDs.removeAll()
        drafts.removeAll()
        draftTaskLinks.removeAll()
        draftEmojis.removeAll()
        threadDrafts.removeAll()
        threadDraftTaskLinks.removeAll()
        threadDraftEmojis.removeAll()
        replies.removeAll()
    }

    func waitForWrites() async {
        await draftWriteTail?.value
    }

    /// Install the successor before yielding. A pending transaction consumes the
    /// matching composer draft and must not race either side of a text flush.
    func enqueueFlush(_ write: @escaping @MainActor () async -> Void) -> Task<Void, Never> {
        let previous = draftWriteTail
        let task = Task {
            await previous?.value
            await write()
        }
        draftWriteTail = task
        return task
    }

    func enqueuePending(_ write: @escaping @MainActor () async throws -> Void) -> Task<Void, Error> {
        let previous = draftWriteTail
        let task = Task {
            await previous?.value
            try await write()
        }
        draftWriteTail = Task { _ = try? await task.value }
        return task
    }

    func edit(_ id: String, _ text: String, taskLinks: [DraftTaskLink]? = nil, emojis: [DraftEmoji]? = nil) {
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
    }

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

    static func threadDraftKey(conversationID: String, rootMessageID: String) -> String {
        "\(conversationID):\(rootMessageID)"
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
}

extension ChatStore {
    /// Check the target using the signed-in viewer before changing either local draft.
    func checkComposeTarget(_ target: String) async throws {
        let destination: Conversation = try await client.get("/im/v1/conversations/\(target.pathComponent)")
        guard destination.can_write == true, destination.dissolved_at == nil, destination.external_source == nil else {
            throw APIError(status: 403, detail: L("目标聊天不可用，或你没有发送权限。", "This conversation is unavailable or you do not have permission to write."))
        }
    }
    func hasComposeConflict(_ target: String, text: String) -> Bool {
        let draft = composer.drafts[target] ?? ""
        return (!draft.isEmpty && draft != text) || !(uploads.attachments[target] ?? []).isEmpty || !(uploads.draftPhotos[target] ?? []).isEmpty || !(uploads.uploadDrafts[target] ?? []).isEmpty
    }
    func adoptCompose(_ target: String, text: String) {
        uploads.cancelDraftPhotoUploads(for: target)
        setDraft(target, text, taskLinks: []); uploads.attachments[target] = []; uploads.draftPhotos[target] = []; uploads.uploadDrafts[target] = []
        composeRequest = ComposeRequest(target: target, text: text)
    }

    /// Returns the Markdown-serialized draft string persisted in local storage for `id`.
    /// Composer edits land in memory only; the flush points below persist the newest text.
    func setReply(_ id: String, _ reply: ChatReply?) {
        guard access.canRead(id) else { return }
        composer.replies[id] = reply
        setDraft(id, composer.drafts[id] ?? "", taskLinks: composer.draftTaskLinks[id] ?? [], emojis: composer.draftEmojis[id] ?? [])
    }

    func setDraft(_ id: String, _ text: String, taskLinks: [DraftTaskLink]? = nil, emojis: [DraftEmoji]? = nil) {
        composer.edit(id, text, taskLinks: taskLinks, emojis: emojis)
        guard composer.draftFlush == nil else { return }
        let token = epoch
        composer.draftFlush = Task { [weak self] in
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
        composer.draftFlush?.cancel(); composer.draftFlush = nil
        guard !composer.queuedDrafts.isEmpty else { await composer.waitForWrites(); return }
        guard let repository else { return } // Keep edits queued while storage is unavailable.
        let writes = composer.queuedDrafts, frozenReplies = composer.replies
        composer.queuedDrafts = [:]
        // Network stop/backgrounding must not invalidate a draft flush. Only losing the
        // account owner cancels this chain; resetProjection rotates sendEpoch.
        let owner = sendEpoch
        let task = composer.enqueueFlush { [weak self] in
            guard let self, owner == self.sendEpoch, !Task.isCancelled else { return }
            var failure: String?
            for (id, body) in writes.sorted(by: { $0.key < $1.key }) {
                guard owner == self.sendEpoch, !Task.isCancelled else { return }
                guard self.composer.drafts[id] != nil, !self.access.revokedChats.contains(id) else { continue }
                // A still-queued edit has not joined the chain yet. An already consumed newer
                // flush is ordered after this task, so it will safely win without this guard.
                guard self.composer.queuedDrafts[id] == nil else { continue }
                // Hidden conversations opened in memory-only mode have no SQLite `conversations` row;
                // retain their draft in memory without triggering FK errors or storage degradation.
                if self.inbox.isHiddenMemoryOnly(id) {
                    self.composer.dirtyDraftIDs.remove(id)
                    continue
                }
                do {
                    guard self.repository === repository else { throw ChatRepositoryError.databaseUnavailable("storage changed before draft flush") }
                    try await write(repository, id, body, frozenReplies[id])
                    if self.composer.serializedDraftForStorage(id) == body, self.composer.queuedDrafts[id] == nil { self.composer.dirtyDraftIDs.remove(id) }
                } catch {
                    guard owner == self.sendEpoch else { return }
                    if self.composer.serializedDraftForStorage(id) == body, self.composer.queuedDrafts[id] == nil { self.composer.queuedDrafts[id] = body }
                    failure = error.localizedDescription
                }
            }
            if let failure, owner == self.sendEpoch, self.repository === repository {
                self.inbox.listError = failure
                if let controller = self.storageController { controller.reportStorageFailure(failure) }
                else { self.storage = .degraded(reason: failure) }
            }
        }
        await task.value
    }

    /// Clears main and thread drafts (text, photos, uploaded files, in-flight uploads, and quotes) when a
    /// conversation enters read-only state (`can_write == false` or `dissolved_at != nil`). Uses
    /// `setDraft(id, "")` so `flushDrafts()` erases the persisted SQLite row instead of letting it resurrect on cold restart.
    func clearReadOnlyDrafts(for id: String) {
        let hadMainText = !(composer.drafts[id] ?? "").isEmpty || !(composer.draftTaskLinks[id] ?? []).isEmpty || !(composer.draftEmojis[id] ?? []).isEmpty || composer.queuedDrafts[id] != nil || composer.dirtyDraftIDs.contains(id)
        let hadMainReply = composer.replies[id] != nil
        if hadMainText || hadMainReply {
            composer.replies[id] = nil
            setDraft(id, "", taskLinks: [], emojis: [])
        }
        composer.draftTaskLinks[id] = nil
        composer.draftEmojis[id] = nil
        uploads.cancelDraftPhotoUploads(for: id)
        uploads.draftPhotos[id] = nil
        uploads.attachments[id] = nil
        uploads.uploadDrafts[id] = nil
        let threadPrefix = "\(id):"
        for key in composer.threadDrafts.keys where key.hasPrefix(threadPrefix) {
            composer.threadDrafts[key] = nil
        }
        for key in composer.threadDraftTaskLinks.keys where key.hasPrefix(threadPrefix) {
            composer.threadDraftTaskLinks[key] = nil
        }
        for key in composer.threadDraftEmojis.keys where key.hasPrefix(threadPrefix) {
            composer.threadDraftEmojis[key] = nil
        }
        uploads.clearThreadAssets(for: id)
    }

    /// Prepare navigation + optional raw-text reference draft (retained for legacy callers & unit tests).
    func prepareTaskReference(conversationID: String, text: String, threadRootID: String?) {
        if let rootID = threadRootID, !rootID.isEmpty {
            if !text.isEmpty {
                composer.appendThreadDraft(conversationID: conversationID, rootMessageID: rootID, text: text)
            }
            pendingThreadTarget = .init(conversationID: conversationID, rootMessageID: rootID,
                                        fallbackDraft: text.isEmpty ? nil : text)
        } else {
            pendingThreadTarget = nil
            if !text.isEmpty {
                let existingLinks = composer.draftTaskLinks[conversationID] ?? []
                setDraft(
                    conversationID,
                    [composer.drafts[conversationID] ?? "", text].filter { !$0.isEmpty }.joined(separator: "\n\n"),
                    taskLinks: existingLinks
                )
            }
        }
    }

    /// Prepare navigation + structured clickable task link draft from native task views back into a chat or thread.
    func prepareTaskReference(conversationID: String, taskReference: TaskReferencePayload?, threadRootID: String?) {
        if let rootID = threadRootID, !rootID.isEmpty {
            if let payload = taskReference {
                let existing = composer.threadDraft(conversationID: conversationID, rootMessageID: rootID)
                let existingLinks = composer.threadTaskLinks(conversationID: conversationID, rootMessageID: rootID)
                let appended = ComposerTaskLink.append(to: existing, existingLinks: existingLinks, payload: payload)
                composer.setThreadDraft(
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
                let existing = composer.drafts[conversationID] ?? ""
                let existingLinks = composer.draftTaskLinks[conversationID] ?? []
                let appended = ComposerTaskLink.append(to: existing, existingLinks: existingLinks, payload: payload)
                setDraft(conversationID, appended.text, taskLinks: appended.links)
            }
        }
    }
}
