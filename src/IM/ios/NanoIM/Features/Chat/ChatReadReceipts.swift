import Foundation
import Observation

/// Request payload for `POST /im/v1/message-receipts`.
struct MessageReceiptsRequestBody: Encodable, Sendable, IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.chatRelayReceipts]
    let message_ids: [String]
    let read_message_ids: [String]?

    init(message_ids: [String], read_message_ids: [String]? = nil) {
        self.message_ids = message_ids
        self.read_message_ids = read_message_ids
    }
}

/// Request payload for `POST /im/v1/conversations/:conversation_id/read`.
struct MarkConversationReadBody: Encodable, Sendable, IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.chatMarkConversationRead]
    let last_read_message_id: String
    let receipt_message_ids: [String]?

    init(last_read_message_id: String, receipt_message_ids: [String]? = nil) {
        self.last_read_message_id = last_read_message_id
        self.receipt_message_ids = receipt_message_ids
    }
}

extension ChatMessage {
    /// True when the message originated from an external bridged peer whose `sender_user_id` mirrors the owner.
    var isExternalPeerSender: Bool {
        sender.avatar_id?.hasPrefix("external:") == true
    }

    /// True when the viewer should acknowledge delivery or read receipts for this message.
    func requiresRecipientReceipt(for userID: String) -> Bool {
        receipts_requested == true && (sender_user_id != userID || isExternalPeerSender)
    }
}

@MainActor @Observable
final class ChatReadReceipts {
    private struct Acknowledgment: Decodable, Sendable, IMHTTPReply {
        static let imReplies: Set<IMNativeOperation> = [.chatRelayReceipts]
        let ok: Bool
    }

    private(set) var unreadThreads: [String: [UnreadThreadSummary]] = [:]
    @ObservationIgnored private var threadReads: [UInt64: (chat: String, counts: [String: Int])] = [:]

    @ObservationIgnored private var deliveryTask: Task<Void, Never>?
    @ObservationIgnored private var pendingDelivery: Set<String> = []
    @ObservationIgnored private var confirmedDelivery: Set<String> = []

    @ObservationIgnored private var readTask: Task<Void, Never>?
    @ObservationIgnored private var pendingRead: Set<String> = []
    @ObservationIgnored private(set) var confirmedRead: Set<String> = []

    @ObservationIgnored var retrySleep: @Sendable (TimeInterval) async throws -> Void = {
        try await Task.sleep(for: .seconds($0))
    }

    private static func isPermanentClientError(_ error: Error) -> Bool {
        guard let api = error as? APIError else { return false }
        return (400..<500).contains(api.status) && ![401, 408, 429].contains(api.status)
    }

    func stop() {
        deliveryTask?.cancel()
        deliveryTask = nil
        readTask?.cancel()
        readTask = nil
    }

    func reset() {
        stop()
        threadReads.removeAll()
        unreadThreads.removeAll()
        pendingDelivery.removeAll()
        confirmedDelivery.removeAll()
        pendingRead.removeAll()
        confirmedRead.removeAll()
    }

    func observeRead(_ id: String, rootID: String, remaining: Int) {
        for sequence in threadReads.keys where threadReads[sequence]?.chat == id {
            threadReads[sequence]?.counts[rootID] = remaining
        }
        if var list = unreadThreads[id] {
            if remaining == 0 {
                list.removeAll { $0.root_message_id == rootID }
            } else if let idx = list.firstIndex(where: { $0.root_message_id == rootID }) {
                list[idx].unread_count = remaining
            }
            unreadThreads[id] = list
        }
    }

    func clear(_ id: String) {
        unreadThreads[id] = nil
    }

    func replace(_ list: [UnreadThreadSummary], in id: String, request: ChatStore.ReadRequest? = nil) {
        unreadThreads[id] = request.map { applyingThreadReads(list, request: $0) } ?? list
    }

    func begin(_ request: ChatStore.ReadRequest, in id: String) {
        threadReads[request.sequence] = (id, [:])
    }

    func end(_ request: ChatStore.ReadRequest) {
        threadReads[request.sequence] = nil
    }

    func counts(for request: ChatStore.ReadRequest) -> [String: Int]? {
        threadReads[request.sequence]?.counts
    }

    /// Only reads which overlapped the event need its watermark. The next server
    /// request is authoritative again, including replies sent after the read.
    func applyingThreadReads(_ list: [UnreadThreadSummary], request: ChatStore.ReadRequest) -> [UnreadThreadSummary] {
        guard let counts = threadReads[request.sequence]?.counts, !counts.isEmpty else { return list }
        return list.compactMap { item in
            guard let remaining = counts[item.root_message_id] else { return item }
            guard remaining > 0 else { return nil }
            var updated = item
            updated.unread_count = remaining
            return updated
        }
    }

    func confirmMessageDelivery(_ ids: [String], client: IMClient) {
        pendingDelivery.formUnion(ids.filter { !$0.isEmpty && !$0.contains(":relay:") && !confirmedDelivery.contains($0) })
        guard deliveryTask == nil, !pendingDelivery.isEmpty else { return }
        deliveryTask = Task { [weak self] in
            guard let self else { return }
            var delay: TimeInterval = 1.0
            while !Task.isCancelled, !pendingDelivery.isEmpty {
                let batch = Array(pendingDelivery.prefix(100))
                do {
                    let _: Acknowledgment = try await client.send(
                        "/im/v1/message-receipts",
                        body: MessageReceiptsRequestBody(message_ids: batch)
                    )
                } catch let error where Self.isPermanentClientError(error) {
                    // The server rejected this batch permanently (4xx except 401/408/429).
                    guard !Task.isCancelled else { return }
                    pendingDelivery.subtract(batch)
                    delay = 1
                    continue
                } catch {
                    do { try await retrySleep(delay) } catch { return }
                    delay = min(30, delay * 2)
                    continue
                }
                guard !Task.isCancelled else { return }
                pendingDelivery.subtract(batch)
                confirmedDelivery.formUnion(batch)
                delay = 1
            }
            if !Task.isCancelled { deliveryTask = nil }
        }
    }

    func confirmMessageRead(_ ids: [String], client: IMClient) {
        pendingRead.formUnion(ids.filter { !$0.isEmpty && !$0.contains(":relay:") && !confirmedRead.contains($0) })
        guard readTask == nil, !pendingRead.isEmpty else { return }
        readTask = Task { [weak self] in
            guard let self else { return }
            var delay: TimeInterval = 1.0
            while !Task.isCancelled, !pendingRead.isEmpty {
                let batch = Array(pendingRead.prefix(100))
                do {
                    let _: Acknowledgment = try await client.send(
                        "/im/v1/message-receipts",
                        body: MessageReceiptsRequestBody(message_ids: [], read_message_ids: batch)
                    )
                } catch let error where Self.isPermanentClientError(error) {
                    // Permanently rejected (4xx except 401/408/429); drop without marking confirmed.
                    guard !Task.isCancelled else { return }
                    pendingRead.subtract(batch)
                    delay = 1
                    continue
                } catch {
                    do { try await retrySleep(delay) } catch { return }
                    delay = min(30, delay * 2)
                    continue
                }
                guard !Task.isCancelled else { return }
                pendingRead.subtract(batch)
                confirmedRead.formUnion(batch)
                delay = 1
            }
            if !Task.isCancelled { readTask = nil }
        }
    }
}

@MainActor
struct ChatReadSubmission {
    let session: any ChatConversationSession
    let client: IMClient
    let conversationUpdates: ChatConversationUpdates
    let inbox: ChatConversationSync
    let history: ChatTimelineReader
    let receipts: ChatReadReceipts

    @discardableResult
    private func submitReadBoundary(
        _ id: String,
        messageID: String,
        receiptMessageIDs: [String]? = nil,
        request: ChatStore.ReadRequest
    ) async -> Error? {
        do {
            let updated: Conversation = try await client.send(
                "/im/v1/conversations/\(id.pathComponent)/read",
                body: MarkConversationReadBody(
                    last_read_message_id: messageID,
                    receipt_message_ids: receiptMessageIDs
                )
            )
            guard await session.isCurrent(request) else { return nil }
            do {
                try await conversationUpdates.persistConversation(updated, request: request)
            } catch ChatRepositoryError.staleWrite {
                // Server already persisted the read boundary; a concurrent snapshot will reflect it.
            }
            // U1 records only the confirmed boundary. U3 owns monotonic read semantics.
            try? await request.repository?.markReadBoundary(id, messageID: messageID)
            return nil
        } catch {
            if error is CancellationError { return nil }
            guard await session.isCurrent(request) else { return nil }
            return error
        }
    }

    @discardableResult
    func markRead(_ id: String, messageID: String, receiptMessageIDs: [String]? = nil) async -> Bool {
        guard session.selectedID == id, let request = try? await session.readRequest() else { return false }
        return await submitReadBoundary(id, messageID: messageID, receiptMessageIDs: receiptMessageIDs, request: request) == nil
    }

    /// Marks an entire conversation (main timeline + all unread threads) as read from the chat list,
    /// fetching authoritative server tails instead of trusting potentially stale local caches.
    /// Explicitly passes `receipt_message_ids: []` to clear the reader's unread badge without marking
    /// unseen messages read for senders.
    func markConversationAllRead(_ id: String) async {
        guard let chat = (inbox.inspectedConversation?.id == id ? inbox.inspectedConversation : inbox.conversations.first(where: { $0.id == id })) else { return }
        let token = session.epoch
        let segments = chat.unreadSegments()
        var firstError: String?

        if segments.main > 0 {
            do {
                let page = try await client.latestMessageSummaries(id, limit: 5)
                guard token == session.epoch, !Task.isCancelled else { return }
                if let latestMainID = page.items.reversed().compactMap({ item -> String? in
                    guard item.type == "message", let msg = item.message, !msg.id.contains(":relay:") else { return nil }
                    return msg.id
                }).first, let request = try? await session.readRequest() {
                    if let err = await submitReadBoundary(id, messageID: latestMainID, receiptMessageIDs: [], request: request) {
                        firstError = firstError ?? err.localizedDescription
                    }
                }
            } catch {
                guard token == session.epoch, !Task.isCancelled, !(error is CancellationError) else { return }
                firstError = firstError ?? error.localizedDescription
            }
        }

        if segments.threads > 0 {
            do {
                let unread = try await client.unreadThreads(id)
                guard token == session.epoch, !Task.isCancelled else { return }
                let roots = unread.unread_threads.map(\.root_message_id)
                let batchSize = 4
                var offset = 0
                while offset < roots.count {
                    guard token == session.epoch, !Task.isCancelled else { return }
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
                        guard token == session.epoch, !Task.isCancelled else { return }
                        if let err = pair.error {
                            firstError = firstError ?? err
                            continue
                        }
                        guard let replyID = pair.replyID, let request = try? await session.readRequest() else { continue }
                        if let err = await submitReadBoundary(id, messageID: replyID, receiptMessageIDs: [], request: request) {
                            firstError = firstError ?? err.localizedDescription
                        } else {
                            history.zeroCachedThreadUnread(conversationID: id, rootID: pair.rootID)
                        }
                    }
                }
                guard token == session.epoch, !Task.isCancelled else { return }
                if let request = try? await session.readRequest(), let refreshed = try? await client.unreadThreads(id) {
                    guard await session.isCurrent(request) else { return }
                    receipts.replace(refreshed.unread_threads, in: id, request: request)
                }
            } catch {
                guard token == session.epoch, !Task.isCancelled, !(error is CancellationError) else { return }
                firstError = firstError ?? error.localizedDescription
            }
        }

        guard token == session.epoch, !Task.isCancelled else { return }
        if let firstError {
            inbox.listError = firstError
            inbox.failedReadAllID = id
        } else if inbox.failedReadAllID == id {
            inbox.listError = nil
        }
    }
}
