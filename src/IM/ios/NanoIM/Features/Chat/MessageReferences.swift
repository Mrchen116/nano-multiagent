import SwiftUI
import UIKit

/// Pure parser, eligibility predicates, API models, preview cards, and native Forward sheet
/// for Slack-style pointer message links and single-message forwarding.
enum MessageReferenceParser {
    static let placeholderToken = "[message-link]"
    static let maxCardsPerMessage = 3

    private static let trailingPunctuation: Set<Character> = [
        ".", ",", ";", ":", "!", "?", "'", "\"",
        "。", "，", "；", "：", "！", "？", "、", "”", "’", "》", "）", "】", "」", "』"
    ]

    private static let matchingBrackets: [Character: Character] = [
        ")": "(",
        "]": "[",
        "}": "{"
    ]

    struct ExtractedReference: Equatable, Hashable, Sendable, Identifiable {
        let conversationID: String
        let messageID: String
        let threadRootMessageID: String?
        let canonicalURL: String
        let standalone: Bool
        var id: String { "\(conversationID)\0\(messageID)" }
    }

    struct ExtractionResult: Equatable, Sendable {
        let references: [ExtractedReference]
        let foldedLines: [Int]
    }

    private struct RawMatch {
        let startUTF16: Int
        let endUTF16: Int
        let raw: String
        let conversationID: String
        let messageID: String
        let threadRootMessageID: String?
        let canonicalURL: String
    }

    static func normalizedOrigin(_ url: URL) -> String {
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let scheme = components.scheme?.lowercased(),
              let host = components.host?.lowercased() else {
            return url.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        }
        let defaultPort = (scheme == "https" && components.port == 443) || (scheme == "http" && components.port == 80)
        components.scheme = scheme
        components.host = host
        if defaultPort { components.port = nil }
        components.path = ""
        components.query = nil
        components.fragment = nil
        return components.string ?? "\(scheme)://\(host)"
    }

    static func canonicalURLString(
        origin: URL,
        conversationID: String,
        messageID: String,
        threadRootMessageID: String? = nil
    ) -> String {
        let base = normalizedOrigin(origin)
        let encodedConv = conversationID.pathComponent
        let encodedMsg = percentEncodeQueryValue(messageID)
        if let root = threadRootMessageID?.trimmingCharacters(in: .whitespacesAndNewlines), !root.isEmpty {
            let encodedRoot = percentEncodeQueryValue(root)
            return "\(base)/chat/\(encodedConv)?thread=\(encodedRoot)&message_id=\(encodedMsg)"
        }
        return "\(base)/chat/\(encodedConv)?message_id=\(encodedMsg)"
    }

    static func canonicalURL(
        origin: URL,
        conversationID: String,
        messageID: String,
        threadRootMessageID: String? = nil
    ) -> URL? {
        URL(string: canonicalURLString(
            origin: origin,
            conversationID: conversationID,
            messageID: messageID,
            threadRootMessageID: threadRootMessageID
        ))
    }

    static func forwardContent(canonicalURL: String, note: String) -> String {
        let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? canonicalURL : "\(trimmed)\n\(canonicalURL)"
    }

    private static func percentEncodeQueryValue(_ value: String) -> String {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "&=?+#/;:")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
    }

    private static func stripTrailingPunctuation(_ raw: String) -> String {
        var chars = Array(raw)
        while let last = chars.last {
            if trailingPunctuation.contains(last) {
                chars.removeLast()
                continue
            }
            if let open = matchingBrackets[last] {
                var openCount = 0
                var closeCount = 0
                for ch in chars {
                    if ch == open { openCount += 1 }
                    else if ch == last { closeCount += 1 }
                }
                if closeCount > openCount {
                    chars.removeLast()
                    continue
                }
            }
            break
        }
        return String(chars)
    }

    /// Mask inline code spans and named Markdown links with spaces while preserving UTF-16 offsets.
    private static func maskNonBareRegions(_ line: String) -> String {
        var units = Array(line.utf16)
        let backtick: UInt16 = 0x60
        let lBracket: UInt16 = 0x5B
        let rBracket: UInt16 = 0x5D
        let lParen: UInt16 = 0x28
        let rParen: UInt16 = 0x29
        let space: UInt16 = 0x20

        var i = 0
        while i < units.count {
            if units[i] == backtick {
                var tickLen = 1
                while i + tickLen < units.count && units[i + tickLen] == backtick { tickLen += 1 }
                var search = i + tickLen
                var foundClose: Int?
                while search + tickLen <= units.count {
                    var matched = true
                    for offset in 0..<tickLen {
                        if units[search + offset] != backtick { matched = false; break }
                    }
                    if matched { foundClose = search; break }
                    search += 1
                }
                if let closeIdx = foundClose {
                    for k in i..<(closeIdx + tickLen) { units[k] = space }
                    i = closeIdx + tickLen
                    continue
                }
                i += tickLen
                continue
            }
            if units[i] == lBracket {
                var closeBracket: Int?
                var scan = i + 1
                while scan < units.count {
                    if units[scan] == rBracket { closeBracket = scan; break }
                    scan += 1
                }
                if let cb = closeBracket, cb + 1 < units.count, units[cb + 1] == lParen {
                    var depth = 1
                    var j = cb + 2
                    while j < units.count && depth > 0 {
                        if units[j] == lParen { depth += 1 }
                        else if units[j] == rParen { depth -= 1 }
                        j += 1
                    }
                    if depth == 0 {
                        for k in i..<j { units[k] = space }
                        i = j
                        continue
                    }
                }
            }
            i += 1
        }
        return String(decoding: units, as: UTF16.self)
    }

    private static func isFenceToggle(_ line: String, activeFence: String?) -> (toggled: Bool, next: String?) {
        var leadingSpaces = 0
        var idx = line.startIndex
        while idx < line.endIndex && leadingSpaces < 3 && line[idx] == " " {
            leadingSpaces += 1
            idx = line.index(after: idx)
        }
        let rest = String(line[idx...])
        guard let first = rest.first, first == "`" || first == "~" else {
            return (false, activeFence)
        }
        var count = 0
        for ch in rest {
            if ch == first { count += 1 } else { break }
        }
        guard count >= 3 else { return (false, activeFence) }
        let marker = String(repeating: first, count: count)
        if activeFence == nil {
            return (true, marker)
        }
        if let active = activeFence,
           active.first == first,
           count >= active.count,
           rest.dropFirst(count).trimmingCharacters(in: .whitespaces).isEmpty {
            return (true, nil)
        }
        return (false, activeFence)
    }

    private static func parseCandidate(
        _ rawURL: String,
        origin: URL
    ) -> (conversationID: String, messageID: String, threadRootMessageID: String?, canonicalURL: String)? {
        let parsed: URL
        if rawURL.hasPrefix("/chat/") {
            guard let resolved = URL(string: rawURL, relativeTo: origin)?.absoluteURL else { return nil }
            parsed = resolved
        } else {
            guard let direct = URL(string: rawURL) else { return nil }
            guard let scheme = direct.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return nil }
            guard direct.user == nil, direct.password == nil else { return nil }
            guard ServerOrigin.same(origin, direct) else { return nil }
            parsed = direct
        }
        guard let components = URLComponents(url: parsed, resolvingAgainstBaseURL: false),
              components.user == nil, components.password == nil else { return nil }
        let rawSegments = components.percentEncodedPath.split(separator: "/", omittingEmptySubsequences: true)
        guard rawSegments.count == 2, rawSegments[0] == "chat",
              let conversationID = String(rawSegments[1]).removingPercentEncoding,
              !conversationID.isEmpty,
              !conversationID.contains("/") else { return nil }
        let queryItems = components.queryItems ?? []
        guard let messageID = queryItems.first(where: { $0.name == "message_id" })?.value?.trimmingCharacters(in: .whitespacesAndNewlines),
              !messageID.isEmpty else { return nil }
        let threadRaw = queryItems.first(where: { $0.name == "thread" })?.value?.trimmingCharacters(in: .whitespacesAndNewlines)
        let threadRoot = (threadRaw?.isEmpty == false) ? threadRaw : nil
        let canonical = canonicalURLString(
            origin: origin,
            conversationID: conversationID,
            messageID: messageID,
            threadRootMessageID: threadRoot
        )
        return (conversationID, messageID, threadRoot, canonical)
    }

    private static let lineTokenRegex = try! NSRegularExpression(
        pattern: #"https?:\/\/[^\s<>]+|(?:^|(?<=[\s(\[{（【「『]))\/chat\/[^\s<>]+"#
    )

    private static func findLineMatches(_ line: String, origin: URL) -> [RawMatch] {
        let masked = maskNonBareRegions(line)
        let nsLine = line as NSString
        let nsMasked = masked as NSString
        let matches = lineTokenRegex.matches(in: masked, range: NSRange(location: 0, length: nsMasked.length))
        var out: [RawMatch] = []
        for match in matches {
            let start = match.range.location
            let rawSlice = nsLine.substring(with: match.range)
            let cleaned = stripTrailingPunctuation(rawSlice)
            guard !cleaned.isEmpty, let parsed = parseCandidate(cleaned, origin: origin) else { continue }
            out.append(RawMatch(
                startUTF16: start,
                endUTF16: start + (cleaned as NSString).length,
                raw: cleaned,
                conversationID: parsed.conversationID,
                messageID: parsed.messageID,
                threadRootMessageID: parsed.threadRootMessageID,
                canonicalURL: parsed.canonicalURL
            ))
        }
        return out
    }

    static func extract(
        from text: String,
        origin: URL,
        maxCards: Int = maxCardsPerMessage
    ) -> ExtractionResult {
        let normalized = text.replacingOccurrences(of: "\r\n", with: "\n")
        let lines = normalized.components(separatedBy: "\n")
        var references: [ExtractedReference] = []
        var seenKeys: Set<String> = []
        var lineStandaloneKeys: [(Int, String)] = []
        var activeFence: String? = nil

        for (lineIndex, line) in lines.enumerated() {
            let fence = isFenceToggle(line, activeFence: activeFence)
            if fence.toggled {
                activeFence = fence.next
                continue
            }
            if activeFence != nil { continue }
            let hits = findLineMatches(line, origin: origin)
            if hits.isEmpty { continue }
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            let isStandalone = hits.count == 1 && trimmed == hits[0].raw
            for hit in hits {
                let key = "\(hit.conversationID)\0\(hit.messageID)"
                if isStandalone {
                    lineStandaloneKeys.append((lineIndex, key))
                }
                if seenKeys.contains(key) { continue }
                if references.count >= maxCards { continue }
                seenKeys.insert(key)
                references.append(ExtractedReference(
                    conversationID: hit.conversationID,
                    messageID: hit.messageID,
                    threadRootMessageID: hit.threadRootMessageID,
                    canonicalURL: hit.canonicalURL,
                    standalone: isStandalone
                ))
            }
        }

        let foldedLines = lineStandaloneKeys
            .filter { seenKeys.contains($0.1) }
            .map(\.0)
        return ExtractionResult(references: references, foldedLines: foldedLines)
    }

    static func sanitizePreviewLinks(_ text: String, origin: URL) -> String {
        let normalized = text.replacingOccurrences(of: "\r\n", with: "\n")
        let lines = normalized.components(separatedBy: "\n")
        var outLines: [String] = []
        var activeFence: String? = nil

        for line in lines {
            let fence = isFenceToggle(line, activeFence: activeFence)
            if fence.toggled {
                activeFence = fence.next
                outLines.append(line)
                continue
            }
            if activeFence != nil {
                outLines.append(line)
                continue
            }
            let hits = findLineMatches(line, origin: origin)
            if hits.isEmpty {
                outLines.append(line)
                continue
            }
            let nsLine = line as NSString
            var cursor = 0
            var replaced = ""
            for hit in hits {
                if hit.startUTF16 > cursor {
                    replaced += nsLine.substring(with: NSRange(location: cursor, length: hit.startUTF16 - cursor))
                }
                replaced += placeholderToken
                cursor = hit.endUTF16
            }
            if cursor < nsLine.length {
                replaced += nsLine.substring(from: cursor)
            }
            outLines.append(replaced)
        }

        let joined = outLines.joined(separator: " ")
        return joined.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func formatPreviewText(_ text: String, origin: URL? = nil) -> String {
        guard !text.isEmpty else { return "" }
        let localized = L("[消息链接]", "[Message link]")
        var working = text
        if let origin, working.contains("/chat/") {
            working = sanitizePreviewLinks(working, origin: origin)
        }
        return working.replacingOccurrences(of: placeholderToken, with: localized)
    }

    static func splitFoldedContent(_ text: String, foldedLines: [Int]) -> String {
        guard !foldedLines.isEmpty else { return text }
        let foldedSet = Set(foldedLines)
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var visible = lines.enumerated().compactMap { foldedSet.contains($0.offset) ? nil : $0.element }
        while let last = visible.last, last.trimmingCharacters(in: .whitespaces).isEmpty {
            visible.removeLast()
        }
        while let first = visible.first, first.trimmingCharacters(in: .whitespaces).isEmpty {
            visible.removeFirst()
        }
        return visible.joined(separator: "\n")
    }
}

extension ChatMessage {
    /// Whether this confirmed message supports Copy Link and single-message Forward.
    var canShare: Bool {
        !id.isEmpty
            && sender.type != "system"
            && ["agent", "user"].contains(sender_type)
            && system_notice == nil
            && pa_operation == nil
            && (credential_requests?.isEmpty ?? true)
            && ["completed", "sent", "pending"].contains(delivery_status)
    }
}

extension Conversation {
    /// Whether this native conversation can be selected as a Forward target.
    var isForwardWritable: Bool {
        can_write != false
            && dissolved_at == nil
            && is_observer != true
            && is_member != false
            && external_source == nil
    }

    /// Whether forwarding from this conversation should show the private visibility reminder.
    var isNonPublicSource: Bool {
        type == "direct" || visibility != "public"
    }
}

struct MessagePreviewRefInput: Encodable, Sendable, Hashable {
    let conversation_id: String
    let message_id: String
}

struct MessagePreviewsRequestBody: Encodable, Sendable, IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.chatResolveMessagePreviews]
    let references: [MessagePreviewRefInput]
}

struct MessagePreviewAttachment: Decodable, Sendable, Equatable, Hashable {
    let url: String
    let content_type: String?
    let file_name: String?
    let size: Int?
    let is_image: Bool
}

struct MessagePreviewItem: Decodable, Sendable, Equatable {
    let conversation_id: String
    let message_id: String
    let status: String
    let conversation_title: String?
    let conversation_type: String?
    let thread_root_message_id: String?
    let sender: ActorRef?
    let content_excerpt: String?
    let sticker: MessageSticker?
    let created_at: String?
    let attachments: [MessagePreviewAttachment]?
    let is_interactive: Bool?
}

struct MessagePreviewsResponse: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.chatResolveMessagePreviews]
    let items: [MessagePreviewItem]
}

/// Renders up to 3 bounded, permission-checked message reference preview cards below a message body.
struct MessageReferenceCardsView: View {
    let references: [MessageReferenceParser.ExtractedReference]
    @Bindable var chat: ChatStore
    let client: IMClient
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(references) { ref in
                cardView(for: ref)
            }
        }
        .task(id: "\(chat.previews.messagePreviewRevision.uuidString)|\(references.map(\.id).joined(separator: ","))") {
            await chat.previews.ensureMessagePreviews(references, client: chat.client)
        }
    }

    @ViewBuilder
    private func cardView(for ref: MessageReferenceParser.ExtractedReference) -> some View {
        if let cached = chat.previews.cachedMessagePreview(conversationID: ref.conversationID, messageID: ref.messageID) {
            switch cached.status {
            case "available":
                availableCard(item: cached, fallbackRef: ref)
            case "restricted":
                restrictedCard(text: L("仅原会话成员可查看此消息", "Only members of the original conversation can view this message"), icon: "lock.fill")
            default:
                restrictedCard(text: L("原消息不可查看", "Original message unavailable"), icon: "bubble.left.and.exclamationmark.bubble.right")
            }
        } else {
            HStack(spacing: 8) {
                RoundedRectangle(cornerRadius: 2)
                    .fill(Color.secondary.opacity(0.3))
                    .frame(width: 3, height: 26)
                RoundedRectangle(cornerRadius: 4)
                    .fill(Color.secondary.opacity(0.16))
                    .frame(width: 140, height: 12)
                Spacer(minLength: 0)
            }
            .padding(.vertical, 8)
            .padding(.horizontal, 10)
            .background(Color.primary.opacity(0.045), in: RoundedRectangle(cornerRadius: 10))
        }
    }

    private func availableCard(item: MessagePreviewItem, fallbackRef: MessageReferenceParser.ExtractedReference) -> some View {
        let senderName = item.sender?.display_name ?? item.sender?.id ?? ""
        let sourceTitle = item.conversation_title ?? ""
        let threadRoot = item.thread_root_message_id ?? fallbackRef.threadRootMessageID
        let timeString = Self.shortTime(item.created_at)
        let excerpt: String = {
            if let sticker = item.sticker {
                return DefaultEmojiCatalog.shared.formatStickerPreview(sticker)
            }
            return DefaultEmojiCatalog.shared.localizeInlineEmojiPreview(
                MessageReferenceParser.formatPreviewText(item.content_excerpt ?? "", origin: client.baseURL)
            )
        }()
        let attachments = item.attachments ?? []
        let imageAttachments = attachments.filter(\.is_image).prefix(2)
        let hasOtherAttachments = attachments.count > imageAttachments.count

        return Button {
            if let url = MessageReferenceParser.canonicalURL(
                origin: client.baseURL,
                conversationID: item.conversation_id,
                messageID: item.message_id,
                threadRootMessageID: threadRoot
            ) {
                openURL(url)
            }
        } label: {
            HStack(alignment: .top, spacing: 8) {
                RoundedRectangle(cornerRadius: 2)
                    .fill(NanoTheme.accent.opacity(0.75))
                    .frame(width: 3)
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 4) {
                        if !senderName.isEmpty {
                            Text(senderName)
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                        }
                        if !sourceTitle.isEmpty {
                            Text("·")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            Text(threadRoot != nil ? "\(sourceTitle) · \(L("话题", "Thread"))" : sourceTitle)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        if !timeString.isEmpty {
                            Text("· \(timeString)")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .fixedSize()
                        }
                    }

                    if !excerpt.isEmpty {
                        Text(excerpt)
                            .font(.subheadline)
                            .foregroundStyle(.primary)
                            .lineLimit(3)
                            .multilineTextAlignment(.leading)
                    } else if item.is_interactive == true {
                        Text(L("交互卡片", "Interactive card"))
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }

                    if !attachments.isEmpty {
                        let videoAttachments = attachments.filter {
                            !$0.is_image && ChatAttachment.canonicalVideoMime(fileName: $0.file_name ?? $0.url, contentType: $0.content_type) != nil
                        }
                        let otherCount = max(0, attachments.count - imageAttachments.count - videoAttachments.count)
                        HStack(spacing: 6) {
                            ForEach(Array(imageAttachments), id: \.url) { att in
                                ProtectedImageView(
                                    client: client,
                                    source: att.url,
                                    label: att.file_name ?? "",
                                    contentType: att.content_type,
                                    fillsCell: true
                                )
                                .frame(width: 40, height: 40)
                                .clipShape(RoundedRectangle(cornerRadius: 6))
                                .allowsHitTesting(false)
                            }
                            if !videoAttachments.isEmpty {
                                Label(
                                    videoAttachments.count == 1
                                        ? (videoAttachments[0].file_name ?? L("[视频]", "[Video]"))
                                        : L("\(videoAttachments.count) 个视频", "\(videoAttachments.count) videos"),
                                    systemImage: "film"
                                )
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(Color.primary.opacity(0.06), in: Capsule())
                            }
                            if otherCount > 0 {
                                Label(
                                    L("\(otherCount) 个附件", "\(otherCount) \(otherCount == 1 ? "attachment" : "attachments")"),
                                    systemImage: "paperclip"
                                )
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(Color.primary.opacity(0.06), in: Capsule())
                            }
                        }
                        .padding(.top, 2)
                    }

                    HStack(spacing: 2) {
                        Text(L("查看原消息", "View original message"))
                        Image(systemName: "chevron.right")
                    }
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .padding(.top, 1)
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 8)
            .padding(.horizontal, 10)
            .background(Color.primary.opacity(0.045), in: RoundedRectangle(cornerRadius: 10))
            .contentShape(RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("chat.message.ref.\(item.conversation_id).\(item.message_id)")
    }

    private func restrictedCard(text: String, icon: String) -> some View {
        HStack(spacing: 8) {
            RoundedRectangle(cornerRadius: 2)
                .fill(Color.secondary.opacity(0.35))
                .frame(width: 3, height: 22)
            Label(text, systemImage: icon)
                .font(.caption)
                .foregroundStyle(.secondary)
            Spacer(minLength: 0)
        }
        .padding(.vertical, 8)
        .padding(.horizontal, 10)
        .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 10))
    }

    private static let isoFractionalFormatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let isoBasicFormatter = ISO8601DateFormatter()
    private static let hmFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm"
        return f
    }()

    private static func shortTime(_ iso: String?) -> String {
        guard let iso else { return "" }
        guard let date = isoFractionalFormatter.date(from: iso) ?? isoBasicFormatter.date(from: iso) else { return "" }
        return hmFormatter.string(from: date)
    }
}

/// Native single-message pointer Forward sheet (writable native conversations only).
struct ForwardMessageSheet: View {
    @Bindable var store: ChatStore
    let sourceConversation: Conversation
    let sourceMessage: ChatMessage
    let onForwarded: (Conversation) -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var search = ""
    @State private var creatingChat = false
    @State private var selecting = false
    @State private var selectedID: String?
    @State private var note = ""
    @State private var sending = false
    @State private var errorMessage: String?
    @State private var idempotencyState: (signature: String, key: String)?

    static func writableConversations(
        from conversations: [Conversation],
        search: String,
        viewerUserID: String
    ) -> [Conversation] {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        return conversations
            .filter(\.isForwardWritable)
            .filter { conv in
                guard !query.isEmpty else { return true }
                if conv.title.localizedCaseInsensitiveContains(query) { return true }
                return conv.participants.contains {
                    $0.id != viewerUserID && ($0.display_name ?? $0.id).localizedCaseInsensitiveContains(query)
                }
            }
            .sorted { a, b in
                a.is_pinned != b.is_pinned ? a.is_pinned : (a.last_message_at ?? a.created_at) > (b.last_message_at ?? b.created_at)
            }
    }

    static func reconciledSelectionID(
        _ selectedID: String?,
        visibleConversations: [Conversation]
    ) -> String? {
        guard let selectedID else { return nil }
        return visibleConversations.contains(where: { $0.id == selectedID }) ? selectedID : nil
    }

    static func sourceExcerpt(
        for sourceMessage: ChatMessage,
        in sourceConversation: Conversation,
        origin: URL
    ) -> String {
        if let sticker = sourceMessage.sticker {
            return DefaultEmojiCatalog.shared.formatStickerPreview(sticker)
        }
        let readable = ChatText.plainPreview(sourceMessage.content, participants: sourceConversation.participants)
        let formatted = MessageReferenceParser.formatPreviewText(readable, origin: origin)
        if !formatted.isEmpty { return String(formatted.prefix(120)) }
        let annotationSummary = ChatAttachmentAnnotationBatchItem.summary(sourceMessage.attachment_annotations, maxChars: 120)
        if !annotationSummary.isEmpty { return annotationSummary }
        if sourceMessage.interactive != nil { return L("交互卡片", "Interactive card") }
        if !sourceMessage.attachments.isEmpty {
            return L("\(sourceMessage.attachments.count) 个附件", "\(sourceMessage.attachments.count) attachments")
        }
        return ""
    }

    private var writableConversations: [Conversation] {
        Self.writableConversations(from: store.inbox.conversations, search: search, viewerUserID: store.user.id)
    }

    private var selectedConversation: Conversation? {
        guard let selectedID else { return nil }
        return writableConversations.first { $0.id == selectedID }
    }

    private var sourceExcerpt: String {
        Self.sourceExcerpt(for: sourceMessage, in: sourceConversation, origin: store.client.baseURL)
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 4) {
                            Text(sourceMessage.sender.display_name ?? sourceMessage.sender.id)
                                .font(.caption.weight(.semibold))
                            Text("· \(sourceConversation.title)")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        if !sourceExcerpt.isEmpty {
                            Text(sourceExcerpt)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                        }
                    }
                    .padding(.vertical, 2)

                    if sourceConversation.isNonPublicSource {
                        Label(
                            L("仅原会话成员可查看原消息内容", "Only members of the original conversation can view this message"),
                            systemImage: "lock.fill"
                        )
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    }
                }

                Section(L("选择目标会话", "Choose a conversation")) {
                    Button { creatingChat = true } label: {
                        Label(L("新建聊天", "New conversation"), systemImage: "square.and.pencil")
                    }
                    if writableConversations.isEmpty {
                        if let error = store.inbox.listError {
                            ErrorNotice(message: error)
                            Button(L("重试", "Retry")) { Task { await store.conversationUpdates.loadConversations() } }
                        } else if !search.isEmpty {
                            Button(L("没有匹配的聊天，清空搜索", "No matches. Clear search")) { search = "" }
                        } else {
                            Text(L("没有可转发的会话", "No writable conversations available"))
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                    } else {
                        ForEach(writableConversations) { conv in
                            Button {
                                selectedID = conv.id
                                errorMessage = nil
                            } label: {
                                HStack(spacing: 10) {
                                    AvatarView(id: .conversation(conv, selfID: store.user.id), size: 32)
                                    Text(conv.title)
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    Spacer()
                                    if selectedID == conv.id {
                                        Image(systemName: "checkmark.circle.fill")
                                            .foregroundStyle(NanoTheme.accent)
                                    }
                                }
                            }
                            .accessibilityIdentifier("forward.target.\(conv.id)")
                        }
                    }
                }
            }
            .disabled(sending || selecting)
            .sheet(isPresented: $creatingChat) {
                NewChatView(client: store.client, user: store.user) { chat in
                    creatingChat = false
                    selecting = true
                    search = ""
                    selectedID = nil
                    Task {
                        await store.conversationUpdates.loadConversations()
                        selecting = false
                        guard store.inbox.listError == nil, chat.isForwardWritable,
                              writableConversations.contains(where: { $0.id == chat.id }) else {
                            errorMessage = L("无法确认该聊天可转发，请重新选择。", "Could not confirm this conversation. Choose a destination again.")
                            return
                        }
                        errorMessage = nil
                        selectedID = chat.id
                    }
                }
            }
            .searchable(text: $search, prompt: L("搜索会话或成员", "Search conversations or members"))
            .onChange(of: search) { _, _ in
                if Self.reconciledSelectionID(selectedID, visibleConversations: writableConversations) == nil,
                   selectedID != nil {
                    selectedID = nil
                }
            }
            .onChange(of: writableConversations.map(\.id)) { _, _ in
                if Self.reconciledSelectionID(selectedID, visibleConversations: writableConversations) == nil,
                   selectedID != nil {
                    selectedID = nil
                }
            }
            .navigationTitle(L("转发消息", "Forward message"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L("取消", "Cancel")) { dismiss() }
                        .disabled(sending)
                }
            }
            .safeAreaInset(edge: .bottom) {
                VStack(alignment: .leading, spacing: 8) {
                    if let errorMessage {
                        Text(errorMessage)
                            .font(.caption)
                            .foregroundStyle(.red)
                    }
                    HStack(spacing: 8) {
                        TextField(L("添加附言（可选）", "Add a note (optional)"), text: $note, axis: .vertical)
                            .lineLimit(1...3)
                            .textFieldStyle(.roundedBorder)
                            .disabled(sending)
                            .onChange(of: note) { _, _ in errorMessage = nil }
                        Button {
                            Task { await sendForward() }
                        } label: {
                            if sending {
                                ProgressView().controlSize(.small)
                            } else {
                                Text(L("发送", "Forward")).fontWeight(.semibold)
                            }
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(NanoTheme.accent)
                        .disabled(selectedConversation == nil || sending)
                        .accessibilityIdentifier("forward.send")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .background(.bar)
            }
            .onReceive(NotificationCenter.default.publisher(for: .nanoDismissPresentedSheets)) { _ in
                dismiss()
            }
        }
    }

    private func sendForward() async {
        guard let target = selectedConversation, !sending else { return }
        let url = MessageReferenceParser.canonicalURLString(
            origin: store.client.baseURL,
            conversationID: sourceConversation.id,
            messageID: sourceMessage.id,
            threadRootMessageID: sourceMessage.thread_root_message_id
        )
        let content = MessageReferenceParser.forwardContent(canonicalURL: url, note: note)
        let signature = "\(target.id)\0\(content)"
        let key: String
        if let existing = idempotencyState, existing.signature == signature {
            key = existing.key
        } else {
            key = UUID().uuidString
            idempotencyState = (signature, key)
        }

        sending = true
        errorMessage = nil
        do {
            let draft = PendingSend(key: key, content: content, attachments: [])
            _ = try await store.client.sendMessage(target.id, draft: draft, userID: store.user.id, participants: target.participants)
            idempotencyState = nil
            sending = false
            onForwarded(target)
            dismiss()
        } catch {
            sending = false
            if [403, 404].contains((error as? APIError)?.status ?? 0) {
                selectedID = nil
                await store.conversationUpdates.loadConversations()
            }
            errorMessage = error.localizedDescription.isEmpty
                ? L("转发失败，请重试", "Could not forward message. Please try again.")
                : error.localizedDescription
        }
    }
}
