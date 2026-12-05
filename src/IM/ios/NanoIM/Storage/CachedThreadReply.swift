import Foundation

/// An offline row has no executable, interactive or media payload.
struct CachedThreadReply: Identifiable, Sendable, Equatable {
    let id: String
    let senderName: String
    let text: String
    let createdAt: String

    init(id: String, senderName: String, text: String, createdAt: String) {
        self.id = id
        self.senderName = senderName
        self.text = text
        self.createdAt = createdAt
    }

    init?(_ message: ChatMessage, participants: [ActorRef]) {
        guard message.system_notice == nil,
              (message.sender_type == "agent" && message.delivery_status == "completed")
                || (message.sender_type == "user" && ["sent", "completed", "pending"].contains(message.delivery_status))
        else { return nil }
        let source = ChatText.display(message.content, participants: participants)
        let text: String
        // Inline data may span multiple lines. Keep a placeholder rather than persisting encoded bytes.
        if source.range(of: #"\bdata:[^\s,]*,"#, options: [.regularExpression, .caseInsensitive]) != nil {
            text = ""
        } else {
            let stripped = source.replacingOccurrences(
                of: #"<(?:img|video|source|audio|iframe|picture)\b[^>]*>|(?:blob:|file:|(?:https?://[^/\s]+)?/im/v1/conversations/[^/\s]+/(?:images|attachments)/)[^\s<>"'`)]+"#,
                with: "", options: [.regularExpression, .caseInsensitive])
            let plain = message.sender_type == "agent" || stripped.contains("![")
                ? MarkdownContent.copy(stripped) : stripped
            // Limit the byte footprint even when one reply contains a very long pasted document.
            text = plain.utf8.count > 8192 ? String(decoding: plain.utf8.prefix(8192), as: UTF8.self) + "…" : plain
        }
        self.init(id: message.id, senderName: message.sender.display_name ?? message.sender.id,
                  text: text, createdAt: message.created_at)
    }
}
