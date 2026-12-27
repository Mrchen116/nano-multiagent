import Foundation

struct ChatBanner: Identifiable, Equatable {
    enum Destination: Equatable {
        case conversation(id: String, threadRootID: String?)
    }

    let id = UUID()
    let destination: Destination
    var kind: UserNotificationKindContract?
    var fallbackTitle: String?
    var threadTitle: String?

    init(
        conversationID: String,
        threadRootID: String? = nil,
        kind: UserNotificationKindContract? = nil,
        fallbackTitle: String? = nil,
        threadTitle: String? = nil
    ) {
        self.destination = .conversation(id: conversationID, threadRootID: threadRootID)
        self.kind = kind
        self.fallbackTitle = fallbackTitle
        self.threadTitle = threadTitle
    }

    var conversationID: String? {
        switch destination {
        case .conversation(let id, _): return id
        }
    }

    var threadRootID: String? {
        switch destination {
        case .conversation(_, let root): return root
        }
    }

    /// Status-only summary preserving the foreground privacy guarantee (never reveals message body).
    var summaryLabel: String {
        guard let kind else { return L("新消息", "New message") }
        switch kind {
        case .humanMessage: return L("新消息", "New message")
        case .mention: return L("有人提及你", "Mentioned you")
        case .messageCompleted: return L("回复已完成", "Reply ready")
        case .chatPermission: return L("待确认权限", "Approval needed")
        }
    }
}

/// Keeps readable composer mentions separate from the relay's stable member identity.
enum ChatText {
    static let threadTitleManualMaxLength = 60
    static let threadTitleFallbackMaxLength = 48

    /// Validate and normalize a user-entered manual thread title (1–60 single-line graphemes).
    static func validateManualThreadTitle(_ raw: String) -> String? {
        let disallowed = CharacterSet.newlines.union(.controlCharacters)
        if raw.unicodeScalars.contains(where: { disallowed.contains($0) || $0.value == 0x2028 || $0.value == 0x2029 }) {
            return nil
        }
        let normalized = raw.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ").trimmingCharacters(in: .whitespaces)
        guard !normalized.isEmpty, normalized.count <= threadTitleManualMaxLength else { return nil }
        return normalized
    }

    private static func truncateThreadTitle(_ text: String, maxChars: Int) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count > maxChars else { return trimmed }
        guard maxChars > 1 else { return "…" }
        return String(trimmed.prefix(maxChars - 1)).trimmingCharacters(in: .whitespaces) + "…"
    }

    private static func cleanThreadMarkdownLine(_ rawLine: String) -> String {
        var line = rawLine.trimmingCharacters(in: .whitespaces)
        guard !line.isEmpty else { return "" }
        if line.range(of: #"^(?:`{3,}|~{3,})"#, options: .regularExpression) != nil { return "" }
        if line.range(of: #"^(?:[-*_]\s*){3,}$"#, options: .regularExpression) != nil { return "" }
        let stripPatterns = [
            (#"^(?:>\s*)+"#, ""),
            (#"^#{1,6}\s+"#, ""),
            (#"^(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)"#, ""),
            (#"!\[([^\]]*)\]\([^)]*\)"#, "$1"),
            (#"\[([^\]]+)\]\([^)]*\)"#, "$1"),
            (#"`([^`]+)`"#, "$1"),
            (#"(\*\*|\*|~~)(.+?)\1"#, "$2"),
            (#"(?<![A-Za-z0-9])(__|_)(.+?)\1(?![A-Za-z0-9])"#, "$2"),
            (#"[*~`]+"#, " "),
        ]
        for (pattern, template) in stripPatterns {
            if let regex = try? NSRegularExpression(pattern: pattern) {
                line = regex.stringByReplacingMatches(in: line, range: NSRange(line.startIndex..., in: line), withTemplate: template)
            }
        }
        return line.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ").trimmingCharacters(in: .whitespaces)
    }

    /// Derive a 0ms single-line fallback title from a thread root message matching the shared TS contract.
    static func deriveRootFallbackTitle(root: ChatMessage, participants: [ActorRef]) -> String {
        let trimmed = root.content.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            let resolved = display(root.content, participants: participants)
            let rawLines = resolved.components(separatedBy: .newlines)
            var firstLine = ""
            for rawLine in rawLines {
                let cleaned = cleanThreadMarkdownLine(rawLine)
                if !cleaned.isEmpty {
                    firstLine = cleaned
                    break
                }
            }
            if !firstLine.isEmpty {
                var stripped = firstLine
                if let regex = try? NSRegularExpression(pattern: #"^(?:@[^\s@，,：:；;。!?！？]+[\s,，:：]*)+"#) {
                    let candidate = regex.stringByReplacingMatches(in: firstLine, range: NSRange(firstLine.startIndex..., in: firstLine), withTemplate: "")
                    let cleanedCandidate = cleanThreadMarkdownLine(candidate)
                    if !cleanedCandidate.isEmpty { stripped = cleanedCandidate }
                }
                if let urlRegex = try? NSRegularExpression(pattern: #"https?://\S+"#, options: [.caseInsensitive]) {
                    let withoutUrls = urlRegex
                        .stringByReplacingMatches(in: stripped, range: NSRange(stripped.startIndex..., in: stripped), withTemplate: " ")
                        .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
                        .trimmingCharacters(in: CharacterSet.whitespacesAndNewlines)
                    if withoutUrls.count >= 4 { stripped = withoutUrls }
                }
                let fillerPatterns = [
                    #"^(?:can|could|would)\s+you(?:\s+please)?\s+"#,
                    #"^please(?:\s+|$)"#,
                    #"^i\s+(?:want|need)\s+(?:you\s+)?to\s+"#,
                    #"^help\s+me(?:\s+to)?\s+"#,
                    #"^help\s+"#,
                    #"^let'?s\s+"#,
                    #"^we\s+need\s+to\s+"#,
                    #"^(?:请帮我|麻烦帮我|能不能帮我|可以帮我|帮我看看|帮我看下|帮我查下|帮我|麻烦看看|麻烦看下|麻烦|请问)\s*"#,
                ]
                var defilled = stripped
                for _ in 0..<2 {
                    let before = defilled
                    for pattern in fillerPatterns {
                        if let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) {
                            defilled = regex
                                .stringByReplacingMatches(in: defilled, range: NSRange(defilled.startIndex..., in: defilled), withTemplate: "")
                                .trimmingCharacters(in: CharacterSet.whitespacesAndNewlines)
                        }
                    }
                    if defilled == before { break }
                }
                if defilled.count >= 4 { stripped = defilled }
                return truncateThreadTitle(stripped, maxChars: threadTitleFallbackMaxLength)
            }
        }

        if let firstBatch = root.attachment_annotations?.first {
            let firstComment = cleanThreadMarkdownLine(firstBatch.comment.components(separatedBy: .newlines).first ?? "")
            if !firstComment.isEmpty { return truncateThreadTitle(firstComment, maxChars: threadTitleFallbackMaxLength) }
            let fileName = firstBatch.file_name.trimmingCharacters(in: .whitespacesAndNewlines)
            if !fileName.isEmpty { return truncateThreadTitle("re: \(fileName)", maxChars: threadTitleFallbackMaxLength) }
        }
        if let sticker = root.sticker {
            let label = DefaultEmojiCatalog.shared.formatStickerPreview(sticker)
            if !label.isEmpty { return truncateThreadTitle(label, maxChars: threadTitleFallbackMaxLength) }
        }
        if root.interactive != nil {
            return L("[交互卡片]", "[Interactive card]")
        }
        if !root.attachments.isEmpty {
            let allImages = root.attachments.allSatisfy { $0.isRenderableRasterImage }
            if allImages { return L("[图片]", "[Image]") }
            let allVideos = root.attachments.allSatisfy { ChatAttachment.canonicalVideoMime(fileName: $0.file_name ?? "", contentType: $0.content_type) != nil }
            if allVideos { return L("[视频]", "[Video]") }
            if let fileName = root.attachments.compactMap({ $0.file_name?.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines) }).first(where: { !$0.isEmpty }) {
                return truncateThreadTitle(fileName, maxChars: threadTitleFallbackMaxLength)
            }
            return L("[文件]", "[File]")
        }
        return ""
    }

    static func command(_ name: String, agentID: String?) -> String {
        (agentID.map { "@\($0) " } ?? "") + "/\(name) "
    }
    static func skill(_ name: String) -> String { "/skill:\(name) " }

    static func mention(_ actor: ActorRef, participants: [ActorRef]) -> String {
        let name = actor.display_name ?? actor.id
        return "@" + (mentionTargets(participants)[name] == targetID(actor) ? name : actor.id)
    }
    private static func targetID(_ actor: ActorRef) -> String? {
        actor.user_id ?? (actor.type == "user" ? actor.id : nil)
    }
    private static func mentionTargets(_ participants: [ActorRef]) -> [String: String] {
        var targets: [String: String] = [:]
        for actor in participants { if let id = targetID(actor) { targets[actor.id] = id } }
        for (name, actors) in Dictionary(grouping: participants, by: { $0.display_name ?? $0.id }) {
            let ids = Set(actors.compactMap(targetID))
            if !name.isEmpty, ids.count == 1, let id = ids.first, targets[name] == nil || targets[name] == id { targets[name] = id }
        }
        return targets
    }
    static func wire(_ text: String, participants: [ActorRef]) -> String {
        let targets = mentionTargets(participants)
        guard !targets.isEmpty else { return text }
        // Match longer names first, so “Plan Two” never resolves as “Plan”.
        let names = targets.keys.sorted { $0.count > $1.count }.map(NSRegularExpression.escapedPattern).joined(separator: "|")
        // Allow punctuation or CJK before/after @mention while keeping email addresses (a@Plan) and ASCII prefix collisions (@PlanTwo) intact.
        guard let regex = try? NSRegularExpression(pattern: "(?<![A-Za-z0-9._%+-])[@＠](" + names + ")(?![A-Za-z0-9_])") else { return text }
        var result = text
        for match in regex.matches(in: text, range: NSRange(text.startIndex..., in: text)).reversed() {
            guard let nameRange = Range(match.range(at: 1), in: text), let range = Range(match.range, in: result), let id = targets[String(text[nameRange])] else { continue }
            result.replaceSubrange(range, with: "<mention type=\"user\" target_id=\"\(id)\"/>")
        }
        return result
    }
    static func display(_ text: String, participants: [ActorRef]) -> String {
        guard let regex = try? NSRegularExpression(pattern: #"<mention\s+type="user"\s+target_id="([^"]+)"\s*/>"#) else { return text }
        var result = text
        for match in regex.matches(in: text, range: NSRange(text.startIndex..., in: text)).reversed() {
            guard let targetRange = Range(match.range(at: 1), in: text), let range = Range(match.range, in: result) else { continue }
            let target = String(text[targetRange])
            let actor = participants.first { targetID($0) == target }
            result.replaceSubrange(range, with: "@" + (actor?.display_name ?? actor?.id ?? target))
        }
        return result
    }

    /// Formats plain-text chat list and thread previews by resolving mentions and unwrapping in-app/web markdown links (including truncated tails).
    static func plainPreview(_ text: String, participants: [ActorRef]) -> String {
        var result = InAppIMLinkScanner.unwrapPreviewMarkdownLinks(display(text, participants: participants))
        if let truncatedMention = try? NSRegularExpression(pattern: #"<mention\b[^>]*$"#) {
            result = truncatedMention.stringByReplacingMatches(in: result, range: NSRange(result.startIndex..., in: result), withTemplate: "")
        }
        while let last = result.last, last.isWhitespace {
            result.removeLast()
        }
        return DefaultEmojiCatalog.shared.localizeInlineEmojiPreview(
            MessageReferenceParser.formatPreviewText(result)
        )
    }

    /// Parses inline Markdown links inside system notices against the connected IM origin, dropping unsafe schemes.
    static func systemNoticeAttributedText(_ text: String, participants: [ActorRef], baseURL: URL) -> AttributedString {
        let rendered = display(text, participants: participants)
        guard var attributed = try? AttributedString(
            markdown: rendered,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace),
            baseURL: baseURL
        ) else {
            return AttributedString(rendered)
        }
        let allowedSchemes: Set<String> = ["http", "https", "mailto", "tel"]
        for run in attributed.runs {
            guard let url = run.link else { continue }
            let scheme = url.scheme?.lowercased() ?? ""
            if !allowedSchemes.contains(scheme) {
                attributed[run.range].link = nil
            }
        }
        return attributed
    }

    struct Completion: Equatable {
        enum Kind: Equatable { case mention, command }
        let kind: Kind
        let query: String
        let range: NSRange
        let skillMode: Bool
        let hasLeadingMention: Bool
        let leadingAgentID: String?
        let leadingAgentIDs: Set<String>

        init(
            kind: Kind,
            query: String,
            range: NSRange,
            skillMode: Bool = false,
            hasLeadingMention: Bool = false,
            leadingAgentID: String? = nil,
            leadingAgentIDs: Set<String> = []
        ) {
            self.kind = kind
            self.query = query
            self.range = range
            self.skillMode = skillMode
            self.hasLeadingMention = hasLeadingMention
            self.leadingAgentID = leadingAgentID
            self.leadingAgentIDs = leadingAgentIDs
        }
    }

    struct CommandChoice: Identifiable, Equatable {
        let id: String
        let label: String
        let source: String
        let description: String
        let insertion: String
        let isSkill: Bool
        let agentID: String
    }

    /// Validates that `leading` contains only one or more `@mention` tokens followed by whitespace.
    /// When `participants` is non-empty, multi-word participant display names (such as `@Plan Two`)
    /// are recognized longest-first, and all matched active Agent IDs are collected into `leadingAgentIDs`.
    private static func parseLeadingMentions(_ leading: String, participants: [ActorRef]) -> (valid: Bool, leadingAgentID: String?, leadingAgentIDs: Set<String>) {
        guard let last = leading.last, last.isWhitespace else { return (false, nil, []) }
        if participants.isEmpty {
            let valid = leading.range(of: #"^(?:\s*[@＠][^\s@＠]+)+\s+$"#, options: .regularExpression) != nil
            return (valid, nil, [])
        }
        let targets = mentionTargets(participants)
        let sortedNames = targets.keys.sorted { $0.count > $1.count }
        var idx = leading.startIndex
        var matchedTargetIDs = Set<String>()
        var matchedCount = 0

        while idx < leading.endIndex {
            while idx < leading.endIndex, leading[idx].isWhitespace {
                idx = leading.index(after: idx)
            }
            if idx == leading.endIndex { break }
            guard leading[idx] == "@" || leading[idx] == "＠" else { return (false, nil, []) }
            let afterAt = leading.index(after: idx)
            var matchedName: String?
            for name in sortedNames {
                if leading[afterAt...].hasPrefix(name) {
                    let endIdx = leading.index(afterAt, offsetBy: name.count)
                    if endIdx == leading.endIndex || leading[endIdx].isWhitespace {
                        matchedName = name
                        idx = endIdx
                        break
                    }
                }
            }
            if let name = matchedName, let target = targets[name] {
                matchedTargetIDs.insert(target)
                matchedCount += 1
            } else {
                return (false, nil, [])
            }
        }
        guard matchedCount > 0 else { return (false, nil, []) }
        var leadingAgentIDs = Set<String>()
        for target in matchedTargetIDs {
            if let agent = participants.first(where: { $0.type == "agent" && $0.is_deleted != true && targetID($0) == target }) {
                leadingAgentIDs.insert(agent.id)
            }
        }
        let leadingAgentID = leadingAgentIDs.count == 1 ? leadingAgentIDs.first : nil
        return (true, leadingAgentID, leadingAgentIDs)
    }

    /// Scans only ASCII slash-token characters immediately following the caret so mid-token
    /// completion replaces `/ef|fort` cleanly without ever swallowing following CJK prose (`/|帮我看看`).
    private static func commandTailLength(in string: NSString, from location: Int) -> Int {
        guard location < string.length,
              let regex = try? NSRegularExpression(pattern: #"^[A-Za-z0-9_:-]*"#),
              let match = regex.firstMatch(in: string as String, range: NSRange(location: location, length: string.length - location)) else {
            return 0
        }
        return match.range.length
    }

    /// Uses UIKit's UTF-16 caret range. Mentions strictly replace `[triggerStart, selection.location)`
    /// so inserting `@` before prose never swallows following text; slash commands additionally cover
    /// the remaining ASCII command token tail after the caret.
    static func completion(
        _ text: String,
        selection: NSRange,
        mentions: Bool,
        participants: [ActorRef] = [],
        taskLinks: [DraftTaskLink] = []
    ) -> Completion? {
        let string = text as NSString
        guard selection.length == 0, selection.location >= 0, selection.location <= string.length else { return nil }
        let prefix = string.substring(to: selection.location)
        let prefixNS = prefix as NSString
        let prefixRange = NSRange(location: 0, length: prefixNS.length)

        if mentions,
           let mentionRegex = try? NSRegularExpression(pattern: #"(?<![A-Za-z0-9._%+-])[@＠]([^@＠\s]*)\z"#),
           let match = mentionRegex.firstMatch(in: prefix, range: prefixRange) {
            let start = match.range.location
            let matchRange = NSRange(location: start, length: selection.location - start)
            if ComposerTaskLink.isOffsetBlocked(in: text, cursor: selection.location, matchRange: matchRange, links: taskLinks) {
                return nil
            }
            let query = prefixNS.substring(with: match.range(at: 1))
            return Completion(
                kind: .mention,
                query: query,
                range: matchRange
            )
        }

        if let lineStartRegex = try? NSRegularExpression(pattern: #"^/(skill:)?([^\s/]*)\z"#),
           let match = lineStartRegex.firstMatch(in: prefix, range: prefixRange) {
            let tailLength = commandTailLength(in: string, from: selection.location)
            let replaceRange = NSRange(location: 0, length: selection.location + tailLength)
            if ComposerTaskLink.isOffsetBlocked(in: text, cursor: selection.location, matchRange: replaceRange, links: taskLinks) {
                return nil
            }
            let skillMode = match.range(at: 1).location != NSNotFound
            let query = prefixNS.substring(with: match.range(at: 2))
            return Completion(
                kind: .command,
                query: query,
                range: replaceRange,
                skillMode: skillMode,
                hasLeadingMention: false,
                leadingAgentID: nil,
                leadingAgentIDs: []
            )
        }

        if let trailingRegex = try? NSRegularExpression(pattern: #"(\s)/(skill:)?([^\s/]*)\z"#),
           let match = trailingRegex.firstMatch(in: prefix, range: prefixRange) {
            let slashStart = match.range.location + match.range(at: 1).length
            let tailLength = commandTailLength(in: string, from: selection.location)
            let replaceRange = NSRange(location: slashStart, length: (selection.location - slashStart) + tailLength)
            if ComposerTaskLink.isOffsetBlocked(in: text, cursor: selection.location, matchRange: replaceRange, links: taskLinks) {
                return nil
            }
            let leading = prefixNS.substring(to: slashStart)
            let parsed = parseLeadingMentions(leading, participants: participants)
            if parsed.valid {
                let skillMode = match.range(at: 2).location != NSNotFound
                let query = prefixNS.substring(with: match.range(at: 3))
                return Completion(
                    kind: .command,
                    query: query,
                    range: replaceRange,
                    skillMode: skillMode,
                    hasLeadingMention: true,
                    leadingAgentID: parsed.leadingAgentID,
                    leadingAgentIDs: parsed.leadingAgentIDs
                )
            }
        }

        return nil
    }

    static func replacing(_ text: String, completion: Completion, with value: String) -> (text: String, selection: NSRange) {
        let string = text as NSString
        let existingSpace = NSMaxRange(completion.range) < string.length && string.substring(with: NSRange(location: NSMaxRange(completion.range), length: 1)) == " "
        let replacement = value + (existingSpace ? "" : " ")
        return (string.replacingCharacters(in: completion.range, with: replacement), NSRange(location: completion.range.location + (value as NSString).length + 1, length: 0))
    }

    /// Filters and ranks `@mention` participants: display name prefix > display name substring >
    /// human `@username` prefix/substring > actor id fallback, excluding self and deleted members.
    static func filterMentionParticipants(
        _ participants: [ActorRef],
        selfID: String,
        query: String,
        usernameFor: (ActorRef) -> String?
    ) -> [ActorRef] {
        let eligible = participants.filter {
            $0.is_deleted != true && ($0.user_id ?? $0.id) != selfID
        }
        let normalized = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !normalized.isEmpty else { return eligible }
        let stripped = normalized.hasPrefix("@") ? String(normalized.dropFirst()) : normalized

        let scored: [(tier: Int, index: Int, actor: ActorRef)] = eligible.enumerated().compactMap { index, actor in
            let displayName = (actor.display_name ?? actor.id).lowercased()
            if displayName.hasPrefix(normalized) { return (0, index, actor) }
            if displayName.contains(normalized) { return (1, index, actor) }
            if let username = usernameFor(actor)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !username.isEmpty {
                let cleanUsername = username.hasPrefix("@") ? String(username.dropFirst()) : username
                if !stripped.isEmpty && cleanUsername.hasPrefix(stripped) { return (2, index, actor) }
                if !stripped.isEmpty && cleanUsername.contains(stripped) { return (3, index, actor) }
            }
            if actor.id.lowercased().contains(normalized) { return (4, index, actor) }
            return nil
        }

        return scored
            .sorted { $0.tier != $1.tier ? $0.tier < $1.tier : $0.index < $1.index }
            .map(\.actor)
    }

    /// Shared command and skill filtering/insertion logic for both `ConversationView` and `ThreadView`.
    /// Matches by command/skill name only (prefix > substring), respects `skillMode`, preserves leading
    /// `@mentions` while routing to the target Agent via readable `@DisplayName` (or safe `@agent_id`
    /// fallback on ambiguous names), deduplicates skills by `skill_key`, provides offline built-in
    /// commands when active agents exist, and returns empty for human-only conversations.
    static func filterCommandChoices(
        _ commandSets: [ChatCommandSet],
        participants: [ActorRef],
        isGroup: Bool,
        completion: Completion
    ) -> [CommandChoice] {
        let deletedAgents = Set(participants.filter { $0.is_deleted == true }.map(\.id))
        let activeAgents = participants.filter { $0.type == "agent" && $0.is_deleted != true }
        if !participants.isEmpty && activeAgents.isEmpty {
            return []
        }

        var activeSets = commandSets.filter { !deletedAgents.contains($0.agent_id) }
        if isGroup, completion.hasLeadingMention, let targetAgentID = completion.leadingAgentID {
            activeSets = activeSets.filter { $0.agent_id == targetAgentID }
        }

        let query = completion.query.lowercased()
        func rank(_ items: [(name: String, choice: CommandChoice)]) -> [CommandChoice] {
            guard !query.isEmpty else { return items.map(\.choice) }
            var prefixMatches: [CommandChoice] = []
            var substringMatches: [CommandChoice] = []
            for item in items {
                let lower = item.name.lowercased()
                if lower.hasPrefix(query) {
                    prefixMatches.append(item.choice)
                } else if lower.contains(query) {
                    substringMatches.append(item.choice)
                }
            }
            return prefixMatches + substringMatches
        }

        var rawCommands: [(name: String, choice: CommandChoice)] = []
        var rawSkills: [(name: String, choice: CommandChoice)] = []

        if activeSets.isEmpty && !activeAgents.isEmpty {
            if !completion.skillMode {
                let builtIns: [(name: String, description: String)] = [
                    ("stop", L("停止当前回复", "Stop current reply")),
                    ("new", isGroup
                        ? L("为群内所有助手开始新会话", "Start a new session for all assistants in this group")
                        : L("在当前聊天中开始新会话", "Start a new session in this chat")),
                    ("compact", L("压缩当前上下文", "Compact current context")),
                ]
                for item in builtIns {
                    rawCommands.append((
                        item.name,
                        CommandChoice(
                            id: "builtin/\(item.name)",
                            label: "/" + item.name,
                            source: L("通用", "Built-in"),
                            description: item.description,
                            insertion: "/" + item.name,
                            isSkill: false,
                            agentID: ""
                        )
                    ))
                }
            }
            return rank(rawCommands)
        }

        let effectiveLeadingAgentIDs: Set<String> = {
            if !completion.leadingAgentIDs.isEmpty { return completion.leadingAgentIDs }
            if let single = completion.leadingAgentID { return [single] }
            return []
        }()

        var skillIndexByKey: [String: Int] = [:]
        var skillSourcesByKey: [String: [String]] = [:]

        for group in activeSets {
            if !completion.skillMode {
                let needsAgentPrefix = isGroup && !effectiveLeadingAgentIDs.contains(group.agent_id)
                let mentionPrefix: String? = needsAgentPrefix
                    ? (participants.first(where: { $0.id == group.agent_id && $0.type == "agent" })
                        .map { ChatText.mention($0, participants: participants) }
                        ?? "@\(group.agent_id)")
                    : nil
                for command in group.commands {
                    let insertion = mentionPrefix.map { "\($0) /\(command.name)" } ?? "/\(command.name)"
                    rawCommands.append((
                        command.name,
                        CommandChoice(
                            id: "\(group.agent_id)/\(command.name)",
                            label: "/" + command.name,
                            source: group.display_name,
                            description: command.description,
                            insertion: insertion,
                            isSkill: false,
                            agentID: group.agent_id
                        )
                    ))
                }
            }
            for skill in group.skills {
                if let existingIdx = skillIndexByKey[skill.skill_key] {
                    var sources = skillSourcesByKey[skill.skill_key] ?? []
                    if !sources.contains(group.display_name) {
                        sources.append(group.display_name)
                        skillSourcesByKey[skill.skill_key] = sources
                        let prev = rawSkills[existingIdx].choice
                        rawSkills[existingIdx].choice = CommandChoice(
                            id: prev.id,
                            label: prev.label,
                            source: sources.joined(separator: ", "),
                            description: prev.description,
                            insertion: prev.insertion,
                            isSkill: true,
                            agentID: prev.agentID
                        )
                    }
                    continue
                }
                skillIndexByKey[skill.skill_key] = rawSkills.count
                skillSourcesByKey[skill.skill_key] = [group.display_name]
                rawSkills.append((
                    skill.name,
                    CommandChoice(
                        id: "\(group.agent_id)/skill:\(skill.skill_key)",
                        label: "/skill:" + skill.name,
                        source: group.display_name,
                        description: skill.description,
                        insertion: ChatText.skill(skill.name).trimmingCharacters(in: .whitespaces),
                        isSkill: true,
                        agentID: group.agent_id
                    )
                ))
            }
        }
        return rank(rawCommands) + rank(rawSkills)
    }
}
