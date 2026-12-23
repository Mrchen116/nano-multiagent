import Foundation
import Observation

/// Owned by one account. Stopping its stream invalidates outstanding preview requests.
@MainActor @Observable
final class ChatMessagePreviewCache {
    private var generation = UUID()

    func stop() {
        generation = UUID()
        invalidateMessagePreviews()
        inflightMessagePreviewKeys.removeAll()
    }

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

    func ensureMessagePreviews(_ references: [MessageReferenceParser.ExtractedReference], client: IMClient) async {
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

        let token = generation
        for start in stride(from: 0, to: pending.count, by: 20) {
            let end = min(start + 20, pending.count)
            let chunk = Array(pending[start..<end])
            do {
                let response = try await client.resolveMessagePreviews(chunk)
                guard token == generation else { return }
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
}
