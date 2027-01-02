import Foundation
import Observation

/// The live window and its pagination boundaries move together across cleanup generations.
@MainActor @Observable
final class ChatTimelineReader {
    fileprivate(set) var timelines: [String: [TimelineItem]] = [:]
    var receivedTimelineResults: Set<String> = []
    var before: [String: String] = [:]
    /// Conversations with a known incomplete local window: older history needs the network.
    var olderNeedsNetwork: Set<String> = []
    private(set) var discarded: Set<String> = []
    private(set) var executionCleanupRevisions: [String: Int] = [:]
    private var readingPositions: [String: String] = [:]
    var pendingReadingPositions: [String: String] = [:]
    var restoreReadingPositions: [String: String] = [:]
    /// Server-authoritative first unread main message ID captured on initial page fetch (`.some(nil)` = confirmed none).
    var initialFirstUnreadMessageID: [String: String?] = [:]

    /// Clear cached initial unread anchor metadata when leaving a conversation so the next entry gets fresh state.
    func clearUnreadAnchor(for conversationID: String) {
        initialFirstUnreadMessageID[conversationID] = nil
    }

    /// Keep the scroll anchor, while discarding all process-bearing pages from the old revision.
    func recordReadingPosition(_ messageID: String?, in conversationID: String) {
        readingPositions[conversationID] = messageID
        if messageID == nil {
            pendingReadingPositions[conversationID] = nil
            restoreReadingPositions[conversationID] = nil
        }
    }

    func reset() {
        timelines.removeAll()
        before.removeAll()
        olderNeedsNetwork.removeAll()
        receivedTimelineResults.removeAll()
        discarded.removeAll()
        executionCleanupRevisions.removeAll()
        readingPositions.removeAll()
        pendingReadingPositions.removeAll()
        restoreReadingPositions.removeAll()
        initialFirstUnreadMessageID.removeAll()
    }

    func discard(_ messageID: String, in conversationID: String?) {
        discarded.insert(messageID)
        if let conversationID { timelines[conversationID]?.removeAll { $0.id == messageID } }
    }

    func hide(_ id: String) {
        timelines[id] = nil
        before[id] = nil
        olderNeedsNetwork.remove(id)
        receivedTimelineResults.remove(id)
        initialFirstUnreadMessageID[id] = nil
    }

    func advanceCleanup(_ id: String, revision: Int) -> Bool {
        guard revision > (executionCleanupRevisions[id] ?? 0) else { return false }
        executionCleanupRevisions[id] = revision
        pendingReadingPositions[id] = readingPositions[id] ?? pendingReadingPositions[id]
        hide(id)
        return true
    }

    func merge(_ items: [TimelineItem], into id: String, older: Bool, replaceWindow: Bool = false,
               needsNetwork: Bool? = nil) {
        if let needsNetwork {
            if needsNetwork && before[id] == nil { olderNeedsNetwork.insert(id) }
            else { olderNeedsNetwork.remove(id) }
        }
        timelines[id] = TimelineMerge.merge(current: replaceWindow ? [] : (timelines[id] ?? []),
                                             page: items, older: older, discarded: discarded)
    }

    @discardableResult
    func updateOperation(in chat: String, messageID: String, operation: ChatPAOperation) -> ChatMessage? {
        guard let index = timelines[chat]?.firstIndex(where: { $0.message?.id == messageID }),
              let current = timelines[chat]?[index].message?.pa_operation,
              current.newer(operation).revision > current.revision else { return nil }
        timelines[chat]?[index].message?.pa_operation = operation
        return timelines[chat]?[index].message
    }

    func updateThreadUnread(in chat: String, root readRoot: String, remaining: Int) {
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
    }

    func updateThreadTitle(in chat: String, root rootID: String, title: String, source: String) {
        if var items = timelines[chat] {
            var patched = false
            for i in items.indices where items[i].message?.id == rootID {
                if items[i].message?.thread != nil {
                    items[i].message?.thread?.title = title
                    items[i].message?.thread?.title_source = source
                    patched = true
                }
            }
            if patched { timelines[chat] = items }
        }
    }

    func refreshMessage(_ value: ChatMessage, in id: String, replacing target: String? = nil) -> Bool {
        guard let index = timelines[id]?.firstIndex(where: { $0.message?.id == (target ?? value.id) }) else { return false }
        timelines[id]?[index].message = value
        return true
    }

    func zeroCachedThreadUnread(conversationID id: String, rootID: String) {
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

    func replaceWindow(_ items: [TimelineItem], in id: String) {
        timelines[id] = items
    }
}

extension ChatStore {
    func timelinePhase(_ id: String) -> ChatTimelinePhase {
        if (history.timelines[id] ?? []).contains(where: { $0.message != nil }) { return .loaded }
        if history.receivedTimelineResults.contains(id) { return .empty }
        if let failure = transport.continuity.readFailures[.timeline(id)] {
            return failure.isTemporary ? .needsConnection : .failed
        }
        switch connection {
        case .offline, .unavailable: return .needsConnection
        default: return .loadingFirst
        }
    }

    /// Entering a cached chat never waits for the detail request (including its timeout).
    func openConversation(_ id: String) async {
        selectedID = id
        guard access.canRead(id) else { return }
        await loadLocalTimeline(id)
        async let detail: Void = conversationUpdates.inspectConversation(id)
        async let messages: Void = loadChat(id)
        _ = await (detail, messages)
    }

    func locate(_ location: ChatMessageLocation) async throws -> ChatMessageDestination {
        let id = location.conversationID
        let owner = sendEpoch
        func checkLocation() throws {
            guard !Task.isCancelled, owner == sendEpoch, messageLocation == location else { throw CancellationError() }
            if access.revokedChats.contains(id) || access.checkingAccess.contains(id) {
                throw APIError(status: 403, detail: L("无法访问原文。", "The original message is unavailable."))
            }
        }
        guard !Task.isCancelled, messageLocation == location else { throw CancellationError() }
        guard await conversationUpdates.confirmConversation(id) else {
            try checkLocation()
            throw APIError(status: 0, detail: readFailureBody(.detail(id)))
        }
        try checkLocation()
        await loadLocalTimeline(id)
        try checkLocation()
        let cached = history.timelines[id]?.compactMap(\.message) ?? []
        var rootID = location.threadRootID
        if rootID == nil {
            if cached.contains(where: { $0.id == location.messageID && $0.thread_root_message_id == nil }) { return .live }
            if location.resolveThread {
                let detail: MessageDetailEnvelope = try await client.get("/im/v1/conversations/\(id.pathComponent)/messages/\(location.messageID.pathComponent)")
                try checkLocation()
                if detail.message.requiresRecipientReceipt(for: user.id) {
                    receipts.confirmMessageDelivery([detail.message.id], client: client)
                }
                rootID = detail.message.thread_root_message_id
            }
        }
        if let rootID {
            if let root = cached.first(where: { $0.id == rootID }) { return .thread(root) }
            let detail: MessageDetailEnvelope = try await client.get("/im/v1/conversations/\(id.pathComponent)/messages/\(rootID.pathComponent)")
            try checkLocation()
            if detail.message.requiresRecipientReceipt(for: user.id) {
                receipts.confirmMessageDelivery([detail.message.id], client: client)
            }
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
            if owner == sendEpoch && !Task.isCancelled { await conversationUpdates.inspectConversation(id) }
            throw error
        }
        guard owner == sendEpoch, !Task.isCancelled, access.canRead(id),
              page.execution_cleanup_revision >= (history.executionCleanupRevisions[id] ?? 0) else { throw CancellationError() }
        observeExecutionCleanup(id, revision: page.execution_cleanup_revision)
        let deliveryIDs = page.items.compactMap(\.message)
            .filter { $0.requiresRecipientReceipt(for: user.id) }
            .map(\.id)
        if !deliveryIDs.isEmpty {
            receipts.confirmMessageDelivery(deliveryIDs, client: client)
        }
        return page
    }

    func canDisplayContext(_ page: MessageContextPage, in id: String) -> Bool {
        access.canRead(id)
            && page.execution_cleanup_revision == (history.executionCleanupRevisions[id] ?? 0)
    }

    func visibleContext(_ page: MessageContextPage, in id: String) -> [TimelineItem]? {
        guard canDisplayContext(page, in: id) else { return nil }
        let live = Dictionary((history.timelines[id] ?? []).map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
        return page.items.compactMap { item in
            guard !history.discarded.contains(item.id), !history.discarded.contains(item.before_message_id ?? "") else { return nil }
            return live[item.id] ?? item
        }
    }

    func loadChat(_ id: String, older: Bool = false) async {
        guard access.canRead(id) else { return }
        let scope: ChatReadScope = older ? .earlier(id) : .timeline(id)
        let token = epoch
        // Local first: an open conversation paints from disk before the request completes.
        await loadLocalTimeline(id)
        guard token == epoch, !Task.isCancelled else { return }
        if older, history.before[id] == nil { return }
        guard let request = try? await readRequest() else { return }
        receipts.begin(request, in: id)
        defer { receipts.end(request) }
        do {
            var page = try await client.messages(id, before: older ? history.before[id] : nil)
            guard token == epoch, !Task.isCancelled, access.canRead(id) else { return }
            let revision = page.execution_cleanup_revision ?? 0
            let advanced = observeExecutionCleanup(id, revision: revision)
            guard revision == (history.executionCleanupRevisions[id] ?? 0) else { return }
            if advanced && older {
                // Still persist the fence even when this older page is not admitted.
                if let repository = request.repository, let context = request.context {
                    _ = try await repository.applyPage(id, items: [], executionCleanupRevision: revision, write: context)
                }
                journal.dirtyChats.insert(id); scheduleRefresh()
                return
            }
            let anchor = history.pendingReadingPositions[id]
            let existingIDs = Set((history.timelines[id] ?? []).map(\.id))
            var bridgedPages = 0
            if let anchor {
                // Bridge pages must share a revision; a cleanup midway restarts from the latest page.
                while !older,
                      bridgedPages < Self.maxReadingPositionBridgePages,
                      !page.items.contains(where: { $0.id == anchor }),
                      let next = page.next_before_message_id {
                    bridgedPages += 1
                    let previous = try await client.messages(id, before: next)
                    guard token == epoch, !Task.isCancelled, access.canRead(id) else { return }
                    if observeExecutionCleanup(id, revision: previous.execution_cleanup_revision ?? 0) {
                        if let repository = request.repository, let context = request.context {
                            _ = try await repository.applyPage(id, items: [], executionCleanupRevision: previous.execution_cleanup_revision ?? 0, write: context)
                        }
                        journal.dirtyChats.insert(id); scheduleRefresh()
                        return
                    }
                    guard revision == (history.executionCleanupRevisions[id] ?? 0), (previous.execution_cleanup_revision ?? 0) == revision else { return }
                    page.items = TimelineMerge.merge(current: page.items, page: previous.items, older: true, discarded: history.discarded)
                    page.next_before_message_id = previous.next_before_message_id
                }
            }
            let replaceWindow = !older
                && !existingIDs.isEmpty
                && !page.items.isEmpty
                && !page.items.contains(where: { existingIDs.contains($0.id) })
                && page.next_before_message_id != nil
            guard await isCurrent(request), revision == (history.executionCleanupRevisions[id] ?? 0) else { return }
            let waiting = try await applyNetworkPage(id, page: page, older: older, replaceWindow: replaceWindow, request: request)
            guard await isCurrent(request), revision == (history.executionCleanupRevisions[id] ?? 0) else { return }
            receipts.confirmMessageDelivery(page.items.compactMap(\.message).filter {
                $0.requiresRecipientReceipt(for: user.id)
            }.map(\.id), client: client)
            if older || replaceWindow || history.before[id] == nil { history.before[id] = page.next_before_message_id }
            if !older, let serverUnreadThreads = page.unread_threads {
                receipts.replace(serverUnreadThreads, in: id, request: request)
            }
            if !older {
                history.initialFirstUnreadMessageID[id] = .some(page.first_unread_message_id)
            }
            if !older, let anchor, history.pendingReadingPositions[id] == anchor {
                history.pendingReadingPositions[id] = nil
                if page.items.contains(where: { $0.id == anchor }) { history.restoreReadingPositions[id] = anchor }
            }
            readSucceeded(scope, request: request)
            if !older, selectedID == id, transport.latestReadResult[scope] == request.sequence {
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
    func loadLocalTimeline(_ id: String) async {
        guard access.canRead(id),
              let request = try? await readRequest(), let repository = request.repository,
              let page = try? await repository.timeline(id), await isCurrent(request),
              access.canRead(id) else { return }
        guard page.executionCleanupRevision >= (history.executionCleanupRevisions[id] ?? 0) else { return }
        observeExecutionCleanup(id, revision: page.executionCleanupRevision)
        if !page.items.isEmpty {
            history.timelines[id] = TimelineMerge.merge(current: history.timelines[id] ?? [], page: page.items, older: false, discarded: history.discarded)
        }
        if page.olderNeedsNetwork, history.before[id] == nil { history.olderNeedsNetwork.insert(id) } else { history.olderNeedsNetwork.remove(id) }
    }

    private func applyPage(_ id: String, page: MessagePage, older: Bool, replaceWindow: Bool = false,
                           request: ReadRequest, recordsHistory: Bool = true) async throws {
        let revision = page.execution_cleanup_revision ?? 0
        guard revision >= (history.executionCleanupRevisions[id] ?? 0) else { throw ChatRepositoryError.staleWrite }
        if !inbox.isHiddenMemoryOnly(id), let repository = request.repository, let context = request.context {
            let result = try await repository.applyPage(id, items: page.items,
                                                        hasEarlierMessages: recordsHistory ? page.next_before_message_id != nil : nil,
                                                        executionCleanupRevision: revision,
                                                        replaceWindow: replaceWindow,
                                                        write: context)
            guard await isCurrent(request), result.executionCleanupRevision >= (history.executionCleanupRevisions[id] ?? 0) else { return }
            observeExecutionCleanup(id, revision: result.executionCleanupRevision)
            history.merge(result.items, into: id, older: true, replaceWindow: replaceWindow,
                          needsNetwork: result.olderNeedsNetwork)
        } else {
            guard await isCurrent(request), revision >= (history.executionCleanupRevisions[id] ?? 0) else { return }
            observeExecutionCleanup(id, revision: revision)
            history.merge(page.items, into: id, older: older, replaceWindow: replaceWindow)
        }
        if let counts = receipts.counts(for: request), !counts.isEmpty, var items = history.timelines[id] {
            for index in items.indices {
                if let remaining = counts[items[index].id] { items[index].message?.thread?.unread_count = remaining }
            }
            history.replaceWindow(items, in: id)
        }
        if recordsHistory { history.receivedTimelineResults.insert(id) }
        reconcileConfirmedMessages(page.items.compactMap(\.message))
    }

    @discardableResult
    func observeExecutionCleanup(_ id: String, revision: Int) -> Bool {
        guard history.advanceCleanup(id, revision: revision) else { return false }
        if id == selectedID { threadCache.cancelThreadRefresh() }
        threadCache.evictThreadCache(conversationID: id)
        readSucceeded(.earlier(id))
        return true
    }

    /// The confirmed message joins the durable window too, so the next first paint shows it.
    func appendSent(_ message: ChatMessage, cleanupRevision: Int) async {
        guard let request = try? await readRequest() else { return }
        let item = TimelineItem(type: "message", message: message)
        try? await applyPage(message.conversation_id, page: MessagePage(items: [item], execution_cleanup_revision: cleanupRevision), older: false, request: request, recordsHistory: false)
    }

    /// Persist authoritative terminal/updated credential card state into both in-memory timelines
    /// and the local SQLite partition so stale offline/scrolled-out pages converge immediately.
    func convergeCredentialRequest(message: ChatMessage, updated: ChatCredentialRequest) async {
        let conversationID = message.conversation_id
        var patched = (history.timelines[conversationID]?.compactMap(\.message).first { $0.id == message.id }) ?? message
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
        let revision = history.executionCleanupRevisions[conversationID] ?? 0
        if let request = try? await readRequest() {
            try? await applyPage(
                conversationID,
                page: MessagePage(items: [item], execution_cleanup_revision: revision),
                older: false,
                request: request,
                recordsHistory: false
            )
        } else {
            history.merge([item], into: conversationID, older: false)
        }
    }
}
