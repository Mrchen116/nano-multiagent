import Foundation

/// Non-executable interactive card summary retained in local thread cache.
///
/// Stores only layout/title metadata extracted statically from the card definition;
/// raw OpenUI source and private `/interaction-state` drafts are never persisted here.
struct CachedInteractiveCardSummary: Codable, Sendable, Equatable {
    let format: String
    let catalog_version: String
    let title: String?
    let read_only: Bool?
    let superseded_by: String?

    init(format: String, catalog_version: String, title: String?, read_only: Bool? = nil, superseded_by: String? = nil) {
        self.format = format
        self.catalog_version = catalog_version
        self.title = title
        self.read_only = read_only
        self.superseded_by = superseded_by
    }

    init(_ interactive: MessageInteractive) {
        self.init(
            format: interactive.format,
            catalog_version: interactive.catalog_version,
            title: Self.extractTitle(from: interactive.source),
            read_only: interactive.read_only,
            superseded_by: interactive.superseded_by
        )
    }

    /// Statically extracts a short display title from OpenUI DSL without evaluating scripts.
    static func extractTitle(from source: String) -> String? {
        let pattern = #"\b(?:Title|CardHeader|Heading)\(\s*"([^"\n\\]{1,120})""#
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let match = regex.firstMatch(in: source, range: NSRange(source.startIndex..., in: source)),
              let range = Range(match.range(at: 1), in: source) else {
            return nil
        }
        let candidate = source[range].trimmingCharacters(in: .whitespacesAndNewlines)
        guard !candidate.isEmpty,
              candidate.range(of: #"\bdata:[^\s,]*,"#, options: [.regularExpression, .caseInsensitive]) == nil else {
            return nil
        }
        return String(candidate.prefix(120))
    }
}

/// Sanitized, structured thread message snapshot used for both memory and GRDB v13 cache.
///
/// Preserves display structure (sender identity, Markdown content, quote, attachment metadata,
/// task-card references, and non-executable card summary) while stripping media bytes,
/// private interactive drafts, raw OpenUI source, tool/thinking process, receipts, and
/// executable approval/credential payloads.
struct CachedThreadMessage: Codable, Sendable, Equatable, Identifiable {
    let id: String
    let conversation_id: String
    let thread_root_message_id: String?
    let sender: ActorRef
    let sender_user_id: String
    let sender_type: String
    let content: String
    let sticker: MessageSticker?
    let attachments: [ChatAttachment]
    let delivery_status: String
    let created_at: String
    let reply_to: ChatReply?
    let attachment_annotations: [ChatAttachmentAnnotationBatchItem]?
    let pa_agent_id: String?
    let delegation: JSONValue?
    let task_cards: [TaskCardRef]?
    let interactive_summary: CachedInteractiveCardSummary?
    let client_idempotency_key: String?

    private static let maxContentUTF8Bytes = 65_536

    /// Initializes a cached reply snapshot if the message meets display/offline safety rules.
    init?(reply message: ChatMessage) {
        guard message.system_notice == nil,
              (message.sender_type == "agent" && message.delivery_status == "completed")
                || (message.sender_type == "user" && ["sent", "completed", "pending"].contains(message.delivery_status))
        else { return nil }
        self.init(sanitizing: message, threadRootID: message.thread_root_message_id)
    }

    /// Initializes a cached root snapshot with `thread` summary stripped so discarded previews never linger.
    init?(root message: ChatMessage) {
        guard message.system_notice == nil else { return nil }
        self.init(sanitizing: message, threadRootID: nil)
    }

    private init(sanitizing message: ChatMessage, threadRootID: String?) {
        self.id = message.id
        self.conversation_id = message.conversation_id
        self.thread_root_message_id = threadRootID
        self.sender = message.sender
        self.sender_user_id = message.sender_user_id
        self.sender_type = message.sender_type
        self.content = Self.sanitizeContent(message.content)
        self.sticker = message.sticker
        self.attachments = Self.sanitizeAttachments(message.attachments)
        self.delivery_status = message.delivery_status
        self.created_at = message.created_at
        self.reply_to = Self.sanitizeReply(message.reply_to)
        self.attachment_annotations = Self.sanitizeAttachmentAnnotations(message.attachment_annotations)
        self.pa_agent_id = message.pa_agent_id
        self.delegation = message.delegation
        self.task_cards = (message.task_cards?.isEmpty == false) ? message.task_cards : nil
        self.interactive_summary = message.interactive.map(CachedInteractiveCardSummary.init)
        self.client_idempotency_key = message.client_idempotency_key
    }

    /// Reconstructs a read-only display `ChatMessage` with no executable or private payloads.
    func toDisplayMessage() -> ChatMessage {
        ChatMessage(
            id: id,
            conversation_id: conversation_id,
            sender: sender,
            sender_user_id: sender_user_id,
            sender_type: sender_type,
            content: content,
            sticker: sticker,
            attachments: attachments,
            delivery_status: delivery_status,
            created_at: created_at,
            tool_calls: nil,
            process_summary: nil,
            thinking: nil,
            background_returns: nil,
            reply_process: nil,
            reply_to: reply_to,
            attachment_annotations: attachment_annotations,
            work_record_deleted: nil,
            permission_requests: nil,
            event_source_proposals: nil,
            event_source_service_card: nil,
            credential_requests: nil,
            token_usage: nil,
            elapsed_ms: nil,
            kernel_message_id: nil,
            system_notice: nil,
            interactive: nil,
            interaction_reply: nil,
            pa_agent_id: pa_agent_id,
            agent_handling: nil,
            receipts_requested: nil,
            receipts: nil,
            delegation: delegation,
            task_cards: task_cards,
            thread_root_message_id: thread_root_message_id,
            thread: nil,
            client_idempotency_key: client_idempotency_key
        )
    }

    private static func sanitizeContent(_ source: String) -> String {
        guard !source.isEmpty else { return "" }
        // Strip inline base64/data URIs so encoded media bytes never enter SQLite.
        let stripped: String
        if source.range(of: #"\bdata:[^\s,]*,"#, options: [.regularExpression, .caseInsensitive]) != nil {
            let withoutMarkdownData = source.replacingOccurrences(
                of: #"!\[[^\]]*\]\(\s*data:[^)]+\)"#,
                with: "",
                options: [.regularExpression, .caseInsensitive]
            )
            stripped = withoutMarkdownData.replacingOccurrences(
                of: #"\bdata:[^\s<>"'`)]+"#,
                with: "",
                options: [.regularExpression, .caseInsensitive]
            ).trimmingCharacters(in: .whitespacesAndNewlines)
        } else {
            stripped = source
        }
        guard stripped.utf8.count > maxContentUTF8Bytes else { return stripped }
        return String(decoding: stripped.utf8.prefix(maxContentUTF8Bytes), as: UTF8.self) + "…"
    }

    private static func sanitizeAttachments(_ items: [ChatAttachment]) -> [ChatAttachment] {
        items.filter { item in
            let trimmed = item.url.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            return !trimmed.isEmpty && !trimmed.hasPrefix("data:")
        }
    }

    private static func sanitizeReply(_ reply: ChatReply?) -> ChatReply? {
        guard let reply else { return nil }
        let cleanedContent = sanitizeContent(reply.content)
        let cleanedQuoted: String? = reply.quoted_text.flatMap { raw in
            let truncated = ChatReply.truncateQuotedText(sanitizeContent(raw))
            return truncated.isEmpty ? nil : truncated
        }
        return ChatReply(
            message_id: reply.message_id,
            sender: reply.sender,
            content: String(cleanedContent.prefix(180)),
            attachments: sanitizeAttachments(reply.attachments),
            quoted_text: cleanedQuoted,
            sticker: reply.sticker
        )
    }

    private static func sanitizeAttachmentAnnotations(
        _ items: [ChatAttachmentAnnotationBatchItem]?
    ) -> [ChatAttachmentAnnotationBatchItem]? {
        guard let items, !items.isEmpty else { return nil }
        let cleaned = items.map { item -> ChatAttachmentAnnotationBatchItem in
            let trimmedURL = item.attachment_url.trimmingCharacters(in: .whitespacesAndNewlines)
            let safeURL = trimmedURL.lowercased().hasPrefix("data:") ? "" : item.attachment_url
            let safeFileName = String(sanitizeContent(item.file_name).prefix(512))
            let safeComment = String(sanitizeContent(item.comment).prefix(4_000))
            return ChatAttachmentAnnotationBatchItem(
                attachment_message_id: item.attachment_message_id,
                attachment_url: safeURL,
                file_name: safeFileName,
                content_type: item.content_type,
                anchor: item.anchor,
                comment: safeComment
            )
        }
        return cleaned.isEmpty ? nil : cleaned
    }
}

/// Bounded cached snapshot for one thread (sanitized root + latest <= 15 replies + reply count).
struct CachedThreadWindow: Sendable, Equatable {
    let root: CachedThreadMessage?
    let replies: [CachedThreadMessage]
    let replyCount: Int?

    var isEmpty: Bool { root == nil && replies.isEmpty }

    func filteringDiscarded(_ discarded: Set<String>) -> CachedThreadWindow? {
        if let root, discarded.contains(root.id) { return nil }
        let kept = replies.filter { !discarded.contains($0.id) }
        guard root != nil || !kept.isEmpty else { return nil }
        return CachedThreadWindow(root: root, replies: kept, replyCount: replyCount)
    }
}
