import Foundation

struct ChatCardPreview: Codable, Sendable, Hashable {
    var title: String?
}

/// Only structured system notices use client-localized sidebar previews.
struct ChatPreviewNotice: Codable, Sendable, Hashable {
    let kind: String?
    let graph_id: String?
    let title: String?
    let actor_display_name: String?
    let change_kinds: [String]?
    let agent_id: String?
    let agent_display_name: String?
    let failure_category: String?

    func summary(content: String?, participants: [ActorRef] = []) -> String? {
        if kind == "agent_processing_failed" {
            let name = (agent_display_name?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
                ?? agent_id ?? "Agent"
            let reason = localizedAgentFailureReason(failure_category)
            return L("\(name) 未能完成处理：\(reason)", "\(name) couldn't process: \(reason)")
        }
        guard kind == "task_graph" else { return nil }
        if let title {
            let text = ChatText.plainPreview(content ?? "", participants: participants)
            return text.isEmpty ? [actor_display_name, title].compactMap { $0 }.joined(separator: " ") : text
        }
        let changes = change_kinds ?? []
        let action: String
        if changes.contains("created") { action = L("新建任务", "Task created") }
        else if changes.contains("deleted") { action = L("任务已删除", "Task deleted") }
        else if changes.contains("assignment") { action = L("任务分配更新", "Task assignment updated") }
        else if changes.contains("status") { action = L("任务状态更新", "Task status updated") }
        else { action = L("任务更新", "Task updated") }
        // The server caps previews at 120 characters. Require a link to this graph
        // before using its label, as the truncated content alone is ambiguous.
        guard let graph_id, !graph_id.isEmpty, let content, let start = content.range(of: "：["),
              let end = content.range(of: "](/tasks/" + graph_id, range: start.upperBound..<content.endIndex) else { return action }
        let title = MarkdownContent.copy(String(content[start.upperBound..<end.lowerBound]))
        return title.isEmpty ? action : action + " · " + title
    }
}

struct ConversationUnreadSegments: Equatable, Sendable {
    var main: Int
    var threads: Int
}

enum UnreadThreadJumpDirection: String, Equatable, Sendable {
    case above
    case below
}

struct UnreadThreadJumpTarget: Equatable, Sendable {
    var direction: UnreadThreadJumpDirection
    var targetRootID: String
    var totalUnreadThreads: Int
}

enum UnreadThreadJumpSelector {
    static func select(
        unreadThreadIDs: [String],
        loadedRootIDs: [String],
        visibleRootIDs: Set<String>
    ) -> UnreadThreadJumpTarget? {
        let total = unreadThreadIDs.count
        guard total > 0 else { return nil }

        var indexByID: [String: Int] = [:]
        indexByID.reserveCapacity(loadedRootIDs.count)
        for (idx, id) in loadedRootIDs.enumerated() {
            indexByID[id] = idx
        }

        var lastVisibleIdx = -1
        for (idx, id) in loadedRootIDs.enumerated() where visibleRootIDs.contains(id) {
            lastVisibleIdx = idx
        }

        var above: [String] = []
        var below: [String] = []
        for rootID in unreadThreadIDs {
            if visibleRootIDs.contains(rootID) { continue }
            if let loadedIdx = indexByID[rootID], lastVisibleIdx != -1, loadedIdx > lastVisibleIdx {
                below.append(rootID)
            } else {
                above.append(rootID)
            }
        }

        if let firstBelow = below.first {
            return UnreadThreadJumpTarget(direction: .below, targetRootID: firstBelow, totalUnreadThreads: total)
        }
        if let firstAbove = above.first {
            return UnreadThreadJumpTarget(direction: .above, targetRootID: firstAbove, totalUnreadThreads: total)
        }
        return nil
    }
}

struct Conversation: Codable, Identifiable, Sendable, Hashable {
    var id: String
    var title: String
    var participants: [ActorRef]
    var participant_ids: [String]
    var type: String
    var direct_kind: String?
    var owner_id: String
    var creator_id: String
    var is_pinned: Bool
    var is_muted: Bool
    var unread_count: Int
    var main_unread_count: Int? = nil
    var unread_thread_count: Int? = nil
    var last_message_preview: String?
    var last_message_sender_name: String?
    var last_message_sticker: MessageSticker? = nil
    var last_message_card: ChatCardPreview?
    var last_message_system_notice: ChatPreviewNotice?
    var last_message_at: String?
    var created_at: String
    var run_state: String?
    var source_agent_id: String?
    var source_node_id: String?
    var external_source: String?
    var external_chat_id: String?
    var visibility: String?
    var dissolved_at: String?
    var is_member: Bool?
    var can_write: Bool?
    var write_blocked_reason: String? = nil
    var is_observer: Bool?
    var can_change_visibility: Bool?
    var execution_cleanup_revision: Int?
    var category: String {
        if is_observer == true { return "network" }
        if type == "direct" { if direct_kind == "agent-agent" { return "network" }; return ["user-user", "user"].contains(direct_kind ?? "") ? "people" : "agent" }
        return !participants.isEmpty && participants.allSatisfy { $0.type == "agent" } ? "network" : "group"
    }
    var peerAgent: ActorRef? { type == "direct" ? participants.first { $0.type == "agent" } : nil }
    var directActivityAgentID: String? {
        guard type == "direct", is_observer != true, direct_kind != "agent-agent" else { return nil }
        return participants.first(where: { $0.type == "agent" })?.id
    }

    func rowUnreadBadge(localUnseen: Bool = false) -> Int {
        let base = max(0, unread_count)
        return localUnseen ? max(1, base) : base
    }

    func unreadSegments(localUnseen: Bool = false) -> ConversationUnreadSegments {
        let total = rowUnreadBadge(localUnseen: localUnseen)
        if main_unread_count == nil && unread_thread_count == nil {
            return ConversationUnreadSegments(main: total, threads: 0)
        }
        let main = max(0, main_unread_count ?? 0)
        let threads = max(0, unread_thread_count ?? 0)
        if main == 0 && threads == 0 && total > 0 {
            return ConversationUnreadSegments(main: total, threads: 0)
        }
        return ConversationUnreadSegments(main: main, threads: threads)
    }

    static func totalUnreadBadge(_ conversations: [Conversation], localUnseenIDs: Set<String> = []) -> Int {
        conversations.reduce(0) { sum, item in
            guard !item.is_muted, item.is_observer != true else { return sum }
            return sum + item.rowUnreadBadge(localUnseen: localUnseenIDs.contains(item.id))
        }
    }
}
struct ChatAttachment: Codable, Sendable, Hashable, Identifiable {
    var url: String
    var content_type: String?
    var file_name: String?
    var id: String { url }

    /// True when the MIME type is a raster image decodable natively by UIImage (excludes SVG/vector files).
    var isRenderableRasterImage: Bool {
        guard let raw = content_type else { return false }
        let normalized = raw.split(separator: ";").first.map(String.init)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        return ChatMediaRoute.isRaster(normalized) || normalized == "image/heic" || normalized == "image/heif"
    }

    /// Resolve a canonical safe `video/*` MIME type matching shared `@nano/product-contracts` rules.
    static func canonicalVideoMime(fileName: String?, contentType: String?) -> String? {
        let deniedExtensions: Set<String> = ["html", "htm", "svg", "svgz", "xhtml", "mhtml"]
        let deniedMimes: Set<String> = ["text/html", "image/svg+xml", "application/xhtml+xml"]
        let mimeAlias: [String: String] = [
            "video/mp4": "video/mp4",
            "video/x-m4v": "video/mp4",
            "video/quicktime": "video/quicktime",
            "video/webm": "video/webm",
            "video/ogg": "video/ogg",
            "video/3gpp": "video/3gpp",
        ]
        let extToMime: [String: String] = [
            "mp4": "video/mp4",
            "m4v": "video/mp4",
            "mov": "video/quicktime",
            "webm": "video/webm",
            "ogv": "video/ogg",
            "3gp": "video/3gpp",
        ]
        let mime = contentType?
            .split(separator: ";").first.map(String.init)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased() ?? ""
        let rawName = fileName ?? ""
        let base = rawName.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? rawName
        let ext: String = {
            guard let dot = base.lastIndex(of: "."), dot > base.startIndex, base.index(after: dot) < base.endIndex else {
                return ""
            }
            return String(base[base.index(after: dot)...]).lowercased()
        }()
        if deniedExtensions.contains(ext) || deniedMimes.contains(mime) {
            return nil
        }
        if !mime.isEmpty && mime != "application/octet-stream" {
            return mimeAlias[mime]
        }
        return extToMime[ext]
    }

    /// True when the attachment is a supported playable video across Web, Desktop, and iOS.
    var isPlayableVideo: Bool {
        Self.canonicalVideoMime(fileName: file_name ?? url, contentType: content_type) != nil
    }
}
struct DraftPhoto: Identifiable, Sendable, Equatable {
    let id: UUID
    let data: Data
    let fileName: String
    let contentType: String
    var uploaded: ChatAttachment?

    init(id: UUID = UUID(), data: Data, fileName: String, contentType: String, uploaded: ChatAttachment? = nil) {
        self.id = id
        self.data = data
        self.fileName = fileName
        self.contentType = contentType
        self.uploaded = uploaded
    }
}
struct AttachmentUpload: Identifiable, Sendable {
    let id = UUID()
    let data: Data?
    let fileName: String
    let contentType: String
    var uploading = false
    var error: String?
    var retryAt: Date?
    var retryable = true
}
struct ChatToolCall: Codable, Sendable, Identifiable {
    var id: String
    var name: String
    var status: String
    var input: JSONValue?
    var output: String?
    var detail: JSONValue?
    var reason: String?
    var approval: String?
    var emoji: String?
    var duration_ms: Double?
    var seq: Int?
}
struct ChatThinking: Codable, Sendable { var seq: Int; var text: String }
struct ChatPermissionOption: Codable, Sendable, Identifiable {
    var id: String; var label: String; var description: String
}
struct ChatPermission: Codable, Sendable, Identifiable {
    var request_id: String
    var tool_name: String
    var tool_input: JSONValue
    var question: String
    var options: [ChatPermissionOption]
    var status: String
    var decided_by: String?
    var decision: String?
    var reason: String?
    var agent_id: String?
    var id: String { request_id }
}
struct MessageReceipt: Codable, Sendable, Identifiable {
    enum Status: String, Codable, Sendable { case sent, received, read }
    var recipient: ActorRef?
    var recipient_id: String
    var display_name: String
    var status: Status
    var id: String { recipient_id }
}

struct ChatReply: Codable, Sendable, Equatable {
    let message_id: String
    let sender: ActorRef
    let content: String
    let attachments: [ChatAttachment]
    var quoted_text: String? = nil
    var sticker: MessageSticker? = nil

    /// Truncates quoted selection text on full Swift `Character` (extended grapheme cluster) boundaries
    /// so the result never splits compound emoji/surrogate pairs and strictly satisfies `utf16.count <= maxUTF16CodeUnits`.
    static func truncateQuotedText(_ raw: String, maxUTF16CodeUnits: Int = 1200) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, maxUTF16CodeUnits > 0 else { return "" }
        if trimmed.utf16.count <= maxUTF16CodeUnits {
            return trimmed
        }
        var out = ""
        out.reserveCapacity(min(trimmed.utf8.count, maxUTF16CodeUnits * 3))
        var usedUTF16 = 0
        for ch in trimmed {
            let units = ch.utf16.count
            if usedUTF16 + units > maxUTF16CodeUnits {
                break
            }
            out.append(ch)
            usedUTF16 += units
        }
        while let last = out.last, last.isWhitespace || last.isNewline {
            out.removeLast()
        }
        return out
    }

    func preview(participants: [ActorRef]) -> String {
        let excerpt = quoted_text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !excerpt.isEmpty { return ChatText.display(String(excerpt.prefix(180)), participants: participants) }
        if let sticker {
            return DefaultEmojiCatalog.shared.formatStickerPreview(sticker)
        }
        let text = content.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty {
            return DefaultEmojiCatalog.shared.localizeInlineEmojiPreview(
                ChatText.display(String(text.prefix(180)), participants: participants)
            )
        }
        let names = attachments.map { file in
            file.file_name ?? (
                file.isRenderableRasterImage
                    ? L("图片", "Image")
                    : file.isPlayableVideo
                        ? L("视频", "Video")
                        : L("文件", "File")
            )
        }
        return names.isEmpty ? L("消息", "Message") : names.joined(separator: " · ")
    }
}

struct ChatProcessCounts: Codable, Sendable {
    let tool_count: Int
    let thinking_count: Int
    let background_return_count: Int
    let reply_process_counts: [String: Int]
    var total: Int { tool_count + thinking_count + background_return_count + reply_process_counts.values.reduce(0, +) }
}

struct ChatAttachmentAnnotationBatchItem: Codable, Sendable, Equatable {
    var attachment_message_id: String
    var attachment_url: String
    var file_name: String
    var content_type: String?
    var anchor: JSONValue?
    var comment: String

    /// Compact single-line summary for empty-body batch annotation messages in reply banners and forward sheets.
    static func summary(_ items: [ChatAttachmentAnnotationBatchItem]?, maxChars: Int = 180) -> String {
        guard let items, !items.isEmpty, maxChars > 0 else { return "" }
        var files: [String] = []
        var comments: [String] = []
        for item in items {
            let fileName = item.file_name.trimmingCharacters(in: .whitespacesAndNewlines)
            if !fileName.isEmpty, !files.contains(fileName) {
                files.append(fileName)
            }
            let normalizedComment = item.comment
                .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if !normalizedComment.isEmpty {
                comments.append(normalizedComment)
            }
        }
        if files.isEmpty && comments.isEmpty { return "" }
        let primaryFile = files.first ?? "attachment"
        let extraFiles = files.count > 1 ? " +\(files.count - 1)" : ""
        let countBadge = items.count > 1 ? " (\(items.count))" : ""
        let prefix = "re: \(primaryFile)\(extraFiles)\(countBadge)"
        let joinedComments = comments.joined(separator: " · ")
        let raw = joinedComments.isEmpty ? prefix : "\(prefix): \(joinedComments)"
        guard raw.count > maxChars else { return raw }
        if maxChars == 1 { return "…" }
        let head = String(raw.prefix(maxChars - 1)).trimmingCharacters(in: .whitespacesAndNewlines)
        return head + "…"
    }

    /// Multi-line plain text representation used when copying an empty-body batch annotation message.
    static func copyText(_ items: [ChatAttachmentAnnotationBatchItem]?) -> String {
        guard let items, !items.isEmpty else { return "" }
        var blocks: [String] = []
        for item in items {
            let fileName = item.file_name.trimmingCharacters(in: .whitespacesAndNewlines)
            let quote = item.anchor?["quote"].stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let comment = item.comment.trimmingCharacters(in: .whitespacesAndNewlines)
            if fileName.isEmpty && quote.isEmpty && comment.isEmpty { continue }
            var lines: [String] = ["re: \(fileName.isEmpty ? "attachment" : fileName)"]
            if !quote.isEmpty {
                lines.append("“\(quote)”")
            }
            if !comment.isEmpty {
                lines.append(comment)
            }
            blocks.append(lines.joined(separator: "\n"))
        }
        return blocks.joined(separator: "\n\n")
    }
}

enum MessageUpdateWait: String, Codable, Sendable {
    case updating
    case recoveryRequired = "recovery_required"

    var notice: String {
        switch self {
        case .updating: L("等待节点更新完成", "Waiting for node update")
        case .recoveryRequired: L("节点恢复后继续处理，无需重发", "Will continue when the node recovers. No need to resend.")
        }
    }
}

struct ChatMessage: Codable, Sendable, Identifiable {
    var id: String
    var conversation_id: String
    var sender: ActorRef
    var sender_user_id: String
    var sender_type: String
    var content: String
    var sticker: MessageSticker? = nil
    var attachments: [ChatAttachment]
    var delivery_status: String
    var created_at: String
    var tool_calls: [ChatToolCall]?
    var process_summary: ChatProcessCounts?
    var thinking: [ChatThinking]?
    var background_returns: [JSONValue]?
    var reply_process: [JSONValue]?
    var reply_to: ChatReply?
    var attachment_annotations: [ChatAttachmentAnnotationBatchItem]?
    var work_record_deleted: Bool?
    var isSystemMessage: Bool { system_notice != nil || sender.type == "system" || sender_type == "system" }

    func taskNoticeActor(in participants: [ActorRef]) -> ActorRef? {
        guard system_notice?["kind"].stringValue == "task_graph",
              let type = system_notice?["actor"]["type"].stringValue,
              let id = system_notice?["actor"]["id"].stringValue else { return nil }
        return participants.first { $0.type == type && ($0.id == id || $0.user_id == id) && $0.is_deleted != true }
    }

    var availableReply: ChatReply? {
        guard !isSystemMessage, ["agent", "user"].contains(sender_type), ["completed", "sent", "pending"].contains(delivery_status) else { return nil }
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        let replyContent = trimmed.isEmpty
            ? ChatAttachmentAnnotationBatchItem.summary(attachment_annotations, maxChars: 180)
            : String(trimmed.prefix(180))
        return ChatReply(message_id: id, sender: sender, content: replyContent, attachments: attachments, sticker: sticker)
    }

    func availableReply(quotedText: String?) -> ChatReply? {
        guard let base = availableReply else { return nil }
        let normalized = quotedText.map { ChatReply.truncateQuotedText($0) } ?? ""
        guard !normalized.isEmpty else { return base }
        return ChatReply(
            message_id: base.message_id,
            sender: base.sender,
            content: base.content,
            attachments: base.attachments,
            quoted_text: normalized,
            sticker: base.sticker
        )
    }

    /// Resolves non-empty plain text for "Copy message" across Markdown text, stickers, and batch annotations.
    func copyableBodyText(participants: [ActorRef]) -> String? {
        if !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let copied = MarkdownContent.copy(ChatText.display(content, participants: participants))
            return copied.isEmpty ? nil : copied
        }
        if let sticker {
            let preview = DefaultEmojiCatalog.shared.formatStickerPreview(sticker)
            return preview.isEmpty ? nil : preview
        }
        let batchText = ChatAttachmentAnnotationBatchItem.copyText(attachment_annotations)
        return batchText.isEmpty ? nil : batchText
    }
    var permission_requests: [ChatPermission]?
    var event_source_proposals: [ChatEventSourceProposal]?
    var credential_requests: [ChatCredentialRequest]?
    var token_usage: JSONValue?
    var elapsed_ms: Double?
    var kernel_message_id: String?
    var system_notice: JSONValue?
    var interactive: MessageInteractive?
    var interaction_reply: JSONValue?
    var pa_agent_id: String?
    var agent_handling: String?
    var agent_wait: ChatAgentWait?
    var update_wait: MessageUpdateWait?
    var receipts_requested: Bool?
    var receipts: [MessageReceipt]?
    var delegation: JSONValue?
    var task_cards: [TaskCardRef]? = nil
    var thread_root_message_id: String?
    var thread: ThreadSummary?
    /// Sender-only echo of the client Idempotency-Key for zero-flicker optimistic reconciliation.
    var client_idempotency_key: String? = nil
    var canStartThread: Bool {
        thread_root_message_id == nil && availableReply != nil
    }
}
struct ThreadParticipant: Codable, Sendable { var actor: ActorRef?; var id: String; var display_name: String }
struct ChatEventSourceProposalItem: Codable, Sendable { var label: String; var value: String }
struct ChatEventSourceProposal: Codable, Sendable, Identifiable {
    var proposal_id: String
    var agent_id: String
    var action: String
    var target_source_id: String?
    var source_type: String
    var display_name: String
    var summary_items: [ChatEventSourceProposalItem]
    var status: String
    var expires_at: String
    var resolved_at: String?
    var created_source_id: String?
    var id: String { proposal_id }
}
struct ChatCredentialFieldDescriptor: Codable, Sendable, Identifiable, Hashable {
    var key: String
    var label: String
    var placeholder: String?
    var secret: Bool
    var required: Bool? = nil
    var id: String { key }
}
struct ChatCredentialRequest: Codable, Sendable, Identifiable, Hashable {
    var request_id: String
    var owner_id: String
    var agent_id: String
    var node_id: String
    var consumer_id: String
    var credential_slot: String
    var delivery_mode: String? = nil
    var requester_display_name: String? = nil
    var target_display: String? = nil
    var privacy_notice_kind: String? = nil
    var title: String
    var description: String
    var official_url: String?
    var fields: [ChatCredentialFieldDescriptor]
    var status: String
    var expires_at: String
    var resolved_at: String?
    var credential_key_id: String
    var credential_public_key: String
    var id: String { request_id }
}
struct CredentialHandoffAad: Codable, Sendable, Hashable {
    var agent_id: String
    var consumer_id: String
    var credential_slot: String
    var node_id: String
    var owner_id: String
    var request_id: String
}
struct CredentialHandoffEnvelope: Codable, Sendable, Hashable {
    var version: Int
    var algorithm: String
    var ephemeral_public_key: String
    var salt: String
    var nonce: String
    var ciphertext: String
}
struct ChatCredentialRequestReply: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.chatSubmitCredentialRequest, .chatCancelCredentialRequest]
    var credential_request: ChatCredentialRequest
}
struct ThreadSummary: Codable, Sendable { var reply_count: Int; var unread_count: Int? = nil; var title: String? = nil; var title_source: String? = nil; var latest_preview: String?; var latest_at: String?; var participants: [ThreadParticipant]? }
struct ThreadTitleUpdateReply: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.chatRelayUpdateThreadTitle]
    let root_message_id: String
    let title: String
    let title_source: String
}
struct TimelineItem: Codable, Sendable, Identifiable {
    var type: String
    var message: ChatMessage?
    var boundaryID: String?
    var conversation_id: String?
    var agent_id: String?
    var before_message_id: String?
    var applied_at: String?
    var id: String { message?.id ?? boundaryID ?? "" }
    enum CodingKeys: String, CodingKey { case type, message, boundaryID = "id", conversation_id, agent_id, before_message_id, applied_at }
}
struct ThreadPage: Codable, Sendable {
    let root: ChatMessage
    let following: Bool
    let items: [TimelineItem]
    let next_before: String?
    var title: String? = nil
    var title_source: String? = nil
    var viewer_last_read_message_id: String? = nil
    var first_unread_message_id: String? = nil
    var unread_count: Int? = nil
    var replies: [ChatMessage] { items.compactMap(\.message) }
}
struct MessagePage: Codable, Sendable {
    var items: [TimelineItem]
    var unread_threads: [UnreadThreadSummary]? = nil
    var next_before_message_id: String?
    var execution_cleanup_revision: Int?
    var viewer_last_read_message_id: String? = nil
    var first_unread_message_id: String? = nil
}
struct SyncSnapshot: Decodable, Sendable {
    var items: [Conversation]
    var max_event_id: Int
    var contacts_revision: String?
    var execution_cleanup_revisions: [String: Int]?
    var pending_receipt_message_ids: [String]? = nil
}
struct ChatCommandSet: Codable, Sendable, Identifiable {
    var agent_id: String; var display_name: String; var status: String
    var skills: [Skill]; var commands: [Command]
    var id: String { agent_id }
    struct Skill: Codable, Sendable, Identifiable { var skill_key: String; var name: String; var description: String; var id: String { skill_key } }
    struct Command: Codable, Sendable, Identifiable { var name: String; var description: String; var id: String { name } }
}
struct PendingSend: Codable, Sendable {
    var key = UUID().uuidString
    let content: String
    var sticker: MessageSticker? = nil
    /// Pre-computed single-pass wire content (preserving `@` inside task titles across deferred photo uploads).
    var wireContent: String? = nil
    var attachments: [ChatAttachment]
    var requestBody: Data?
    var reply: ChatReply?
    var threadRootMessageID: String? = nil
    var createdAt: String? = nil
    var failureKind: String? = nil
    var lastError: String? = nil
    var errorCode: String? = nil
}

enum OptimisticSendState: String, Sendable, Equatable {
    case queued
    case sending
    case recovering
    case failedRetryable = "failed_retryable"
    case failedNonRetryable = "failed_non_retryable"

    var isInFlight: Bool { self == .queued || self == .sending || self == .recovering }
    var isFailed: Bool { self == .failedRetryable || self == .failedNonRetryable }
}

struct OptimisticMessage: Identifiable, Sendable {
    let conversationID: String
    var draft: PendingSend
    var state: OptimisticSendState
    var startedAt: Date
    var hasPosted: Bool
    var needsCardFlush: Bool
    var isDirectChat: Bool
    var errorMessage: String?
    var errorCode: String?
    var errorDetail: String?
    /// Local photos captured at enqueue time for instant bubble rendering and Phase 1 upload.
    var pendingPhotos: [DraftPhoto] = []
    var uploadingPhotoIDs: Set<UUID> = []
    var failedPhotoIDs: Set<UUID> = []

    var id: String { draft.key }
    var key: String { draft.key }
    var threadRootMessageID: String? { draft.threadRootMessageID }
    var hasUnuploadedPhotos: Bool { pendingPhotos.contains { $0.uploaded == nil } }
    var canCancelUpload: Bool { !hasPosted || state.isFailed }

    func projectedMessage(selfUser: AuthUser) -> ChatMessage {
        let sender = ActorRef(
            type: "user",
            id: selfUser.id,
            display_name: selfUser.display_name,
            user_id: selfUser.id,
            avatar_version: selfUser.avatar_version
        )
        return ChatMessage(
            id: draft.key,
            conversation_id: conversationID,
            sender: sender,
            sender_user_id: selfUser.id,
            sender_type: "user",
            content: draft.content,
            sticker: draft.sticker,
            attachments: draft.attachments,
            delivery_status: state.isFailed ? "failed" : "pending",
            created_at: draft.createdAt ?? ISO8601DateFormatter().string(from: startedAt),
            reply_to: draft.reply,
            thread_root_message_id: draft.threadRootMessageID,
            client_idempotency_key: draft.key
        )
    }
}

enum DirectAgentHandlingState: Equatable, Sendable {
    case offline
    case waiting
    case accepted
    case thinking(messageID: String)
}

enum ChatTimelinePresentation {
    /// Resolve the active 1:1 DM waiting indicator from the latest main-timeline human message.
    /// Any subsequent non-discarded agent reply or terminal agent failure notice clears it regardless of `reply_to`.
    static func directAgentHandling(
        in items: [TimelineItem],
        selfUserID: String,
        isOffline: Bool,
        isUnavailable: Bool = false
    ) -> DirectAgentHandlingState? {
        guard !isUnavailable else { return nil }
        for item in items.reversed() {
            guard let message = item.message, message.thread_root_message_id == nil else { continue }
            if message.sender_type == "agent" { return nil }
            if message.sender_type == "system",
               message.system_notice?["kind"].stringValue == "agent_processing_failed" {
                return nil
            }
            if message.sender_type == "user" {
                guard message.sender_user_id == selfUserID,
                      message.delivery_status != "failed",
                      let status = message.agent_handling else { return nil }
                switch status {
                case "waiting":
                    return isOffline ? .offline : .waiting
                case "thinking":
                    return isOffline ? .accepted : .thinking(messageID: message.id)
                case "accepted":
                    return .accepted
                default:
                    return nil
                }
            }
        }
        return nil
    }

    /// Group nearby messages, retaining a time marker when the local date changes.
    static func timestampMessageIDs(in items: [TimelineItem], calendar: Calendar = .current) -> Set<String> {
        var dates = NanoDateParser()
        var result = Set<String>()
        var previous: Date?
        for item in items {
            guard let message = item.message, message.system_notice == nil,
                  let date = dates.date(from: message.created_at) else { continue }
            if let previous {
                if !calendar.isDate(date, inSameDayAs: previous) || date.timeIntervalSince(previous) >= 300 { result.insert(message.id) }
            } else {
                result.insert(message.id)
            }
            previous = date
        }
        return result
    }
}

/// Merge authoritative pages by stable identity; replay never appends a delta twice.
enum TimelineMerge {
    static func merge(current: [TimelineItem], page: [TimelineItem], older: Bool, discarded: Set<String>) -> [TimelineItem] {
        let byID = Dictionary((current + page).map { ($0.id, $0) }, uniquingKeysWith: { first, last in
            var merged = last
            if merged.message?.task_cards == nil, let existing = first.message?.task_cards {
                merged.message?.task_cards = existing
            }
            return merged
        })
        let retained = byID.values.filter { !discarded.contains($0.id) }
        let messages = retained.filter { $0.message != nil }.sorted {
            ($0.message?.created_at ?? "", $0.id) < ($1.message?.created_at ?? "", $1.id)
        }
        // Adoption happens after the request is cached; its marker still explains that request.
        let boundaries = Dictionary(grouping: retained.filter { $0.message == nil }, by: { $0.before_message_id ?? "" })
        let messageIDs = Set(messages.map(\.id))
        let unanchored = boundaries.filter { !messageIDs.contains($0.key) }.values.flatMap { $0 }.sorted { $0.id < $1.id }
        return unanchored + messages.flatMap { message in
            (boundaries[message.id] ?? []).sorted { $0.id < $1.id } + [message]
        }
    }
}
