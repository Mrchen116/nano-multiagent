import Foundation
import Observation

@MainActor @Observable
final class ChatReadReceipts {
    private(set) var unreadThreads: [String: [UnreadThreadSummary]] = [:]
    @ObservationIgnored private var threadReads: [UInt64: (chat: String, counts: [String: Int])] = [:]

    @ObservationIgnored private var deliveryTask: Task<Void, Never>?
    @ObservationIgnored private var pendingDelivery: Set<String> = []

    func stop() {
        deliveryTask?.cancel()
        deliveryTask = nil
    }

    func reset() {
        stop()
        threadReads.removeAll()
        unreadThreads.removeAll()
        pendingDelivery.removeAll()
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
    private func submitReadBoundary(_ id: String, messageID: String, request: ChatStore.ReadRequest) async -> Error? {
        do {
            let updated: Conversation = try await client.send("/im/v1/conversations/\(id.pathComponent)/read", body: ["last_read_message_id": messageID])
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

    func markRead(_ id: String, messageID: String) async {
        guard session.selectedID == id, let request = try? await session.readRequest() else { return }
        _ = await submitReadBoundary(id, messageID: messageID, request: request)
    }

    /// Marks an entire conversation (main timeline + all unread threads) as read from the chat list,
    /// fetching authoritative server tails instead of trusting potentially stale local caches.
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
                    if let err = await submitReadBoundary(id, messageID: latestMainID, request: request) {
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
                        if let err = await submitReadBoundary(id, messageID: replyID, request: request) {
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
