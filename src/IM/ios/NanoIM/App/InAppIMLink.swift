import Foundation
import SwiftUI

extension Notification.Name {
    /// Broadcast before opening a new in-app route so subview-owned `.sheet` modals dismiss cleanly.
    static let nanoDismissPresentedSheets = Notification.Name("NanoIM.DismissPresentedSheets")
}

/// Read-only local lookup of already-loaded conversation titles and agent display names.
///
/// Used by rendering layers to label bare in-app IM URLs without triggering network waterfalls.
struct InAppLinkDirectory: Equatable, Sendable {
    let conversationTitles: [String: String]
    let agentNames: [String: String]

    init(conversationTitles: [String: String] = [:], agentNames: [String: String] = [:]) {
        self.conversationTitles = conversationTitles
        self.agentNames = agentNames
    }

    func conversationTitle(_ id: String) -> String? {
        guard let raw = conversationTitles[id]?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty else { return nil }
        return raw
    }

    func agentName(_ id: String) -> String? {
        guard let raw = agentNames[id]?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty else { return nil }
        return raw
    }
}

extension EnvironmentValues {
    @Entry var inAppLinkDirectory = InAppLinkDirectory()
}

/// Sub-view requested on `/settings/agents/:id?view=...`.
enum AgentDetailTab: String, Equatable, Hashable, Sendable {
    case profile
    case work
    case events
    case channels
}

/// All connected-IM application routes with native iOS destinations.
enum InAppIMRoute: Equatable, Hashable, Sendable {
    case chatList
    case chat(id: String, messageID: String?, threadRootID: String?)
    case taskOverview
    case task(id: String, scope: String?, node: String?)
    case agentsList
    case agentCreate(nodeID: String?)
    case agentDetail(id: String, requestedTab: AgentDetailTab)
    case settingsNodes(pairBrowser: Bool)
    case settingsModels
    case settingsCompany
    case settingsPolicies
    case settingsAccount
    case invitation(ref: String)

    /// Parses a URL pointing at the connected IM `origin` into a native route.
    ///
    /// Rejects cross-origin URLs, URLs with embedded credentials, and same-origin paths without
    /// a native iOS screen (such as `/about`, `/blog`, `/people`, or unknown routes).
    static func parse(_ url: URL, origin: URL) -> InAppIMRoute? {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            return nil
        }
        guard ServerOrigin.same(origin, url) else { return nil }
        guard url.user == nil, url.password == nil else { return nil }
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.user == nil, components.password == nil else {
            return nil
        }

        let rawSegments = components.percentEncodedPath.split(separator: "/", omittingEmptySubsequences: true)
        var segments: [String] = []
        segments.reserveCapacity(rawSegments.count)
        for raw in rawSegments {
            guard let decoded = String(raw).removingPercentEncoding,
                  !decoded.isEmpty,
                  !decoded.contains("/") else {
                return nil
            }
            segments.append(decoded)
        }

        let queryItems = components.queryItems ?? []
        func queryValue(_ name: String) -> String? {
            guard let value = queryItems.first(where: { $0.name == name })?.value,
                  !value.isEmpty else { return nil }
            return value
        }

        switch segments.count {
        case 1:
            switch segments[0] {
            case "join":
                guard let ref = queryValue("invitation_ref") else { return nil }
                return .invitation(ref: ref)
            case "chat":
                return .chatList
            case "tasks":
                return .taskOverview
            case "settings":
                return .agentsList
            case "me":
                return .settingsAccount
            default:
                return nil
            }

        case 2:
            switch (segments[0], segments[1]) {
            case ("chat", let conversationID):
                return .chat(
                    id: conversationID,
                    messageID: queryValue("message_id"),
                    threadRootID: queryValue("thread")
                )
            case ("tasks", let graphID):
                return .task(id: graphID, scope: queryValue("scope"), node: queryValue("node"))
            case ("settings", "agents"):
                return .agentsList
            case ("settings", "nodes"):
                return .settingsNodes(pairBrowser: queryValue("pair_browser") == "1")
            case ("settings", "models"):
                return .settingsModels
            case ("settings", "company"):
                return .settingsCompany
            case ("settings", "policies"):
                return .settingsPolicies
            case ("settings", "account"):
                return .settingsAccount
            default:
                return nil
            }

        case 3:
            if segments[0] == "settings", segments[1] == "agents" {
                // Static reserved path must take priority over `:id` entity routing.
                if segments[2] == "new" {
                    return .agentCreate(nodeID: nil)
                }
                let tab: AgentDetailTab
                switch queryValue("view") {
                case "work": tab = .work
                case "events": tab = .events
                case "channels": tab = .channels
                default: tab = .profile
                }
                return .agentDetail(id: segments[2], requestedTab: tab)
            }
            return nil

        case 5:
            if segments[0] == "settings", segments[1] == "nodes",
               segments[3] == "agents", segments[4] == "new" {
                return .agentCreate(nodeID: segments[2])
            }
            return nil

        default:
            return nil
        }
    }

    /// Builds a `ChatMessageLocation` when this route targets a specific message inside a chat.
    var chatMessageLocation: ChatMessageLocation? {
        guard case .chat(let id, let messageID?, let threadRootID) = self else { return nil }
        return ChatMessageLocation(
            conversationID: id,
            messageID: messageID,
            threadRootID: threadRootID,
            resolveThread: threadRootID == nil
        )
    }

    /// Returns whether `user` owns/manages `contact`, matching `AgentProfileView`.
    static func canManageAgent(_ contact: Contact, user: AuthUser) -> Bool {
        contact.isManaged(by: user)
    }

    /// Enforces `AgentProfileView`'s owner and `work_mode == "global"` guards, falling back to
    /// `.profile` when the requested sub-view is not permitted for the contact.
    static func effectiveAgentTab(requested: AgentDetailTab, contact: Contact, user: AuthUser) -> AgentDetailTab {
        let owned = canManageAgent(contact, user: user)
        let isGlobal = contact.work_mode == "global"
        switch requested {
        case .profile:
            return .profile
        case .work:
            return contact.offersWork(to: user) ? .work : .profile
        case .channels:
            return owned ? .channels : .profile
        case .events:
            return (owned && isGlobal) ? .events : .profile
        }
    }

    /// Truncates long entity display names to `limit` characters and appends `…`.
    static func truncateEntityName(_ raw: String, limit: Int = 24) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count > limit else { return trimmed }
        return String(trimmed.prefix(limit)) + "…"
    }

    /// Formats the compact in-app link label for bare URLs, matching the cross-platform mapping table.
    func friendlyLabel(directory: InAppLinkDirectory, locale: String? = nil) -> String {
        func text(_ zh: String, _ en: String) -> String {
            if let locale { return locale.hasPrefix("zh") ? zh : en }
            return L(zh, en)
        }

        switch self {
        case .chatList:
            return text("消息列表", "Chats")

        case .chat(let id, let messageID, let threadRootID):
            let title = directory.conversationTitle(id).map { Self.truncateEntityName($0) }
            if messageID != nil {
                if let title { return text("\(title) · 原消息", "\(title) · Original message") }
                return text("查看原消息", "View message")
            }
            if threadRootID != nil {
                if let title { return text("\(title) · 话题", "\(title) · Thread") }
                return text("查看话题", "View thread")
            }
            if let title { return title }
            return text("打开会话", "Open chat")

        case .taskOverview:
            return text("任务列表", "Tasks")

        case .task:
            return text("查看任务", "View task")

        case .agentsList:
            return text("助手列表", "Agents")

        case .agentCreate:
            return text("新建助手", "New agent")

        case .agentDetail(let id, let requestedTab):
            let name = directory.agentName(id).map { Self.truncateEntityName($0) }
            switch requestedTab {
            case .profile:
                if let name { return text("\(name) · 设置", "\(name) · Settings") }
                return text("助手设置", "Agent settings")
            case .work:
                if let name { return text("\(name) · 工作记录", "\(name) · Work") }
                return text("工作记录", "Agent work")
            case .events:
                if let name { return text("\(name) · 事件源", "\(name) · Event sources") }
                return text("事件源", "Event sources")
            case .channels:
                if let name { return text("\(name) · 外部通道", "\(name) · Channels") }
                return text("外部通道", "Channels")
            }

        case .settingsNodes(let pairBrowser):
            if pairBrowser {
                return text("连接日常 Chrome", "Connect Daily Chrome")
            }
            return text("节点管理", "Nodes")

        case .settingsModels:
            return text("模型服务", "Model services")

        case .settingsCompany:
            return text("成员管理", "Team members")

        case .settingsPolicies:
            return text("存储容量", "Storage capacity")

        case .invitation:
            return text("领取团队邀请", "Claim team invitation")
        case .settingsAccount:
            return text("账号设置", "Account settings")
        }
    }
}

/// Resolves safe absolute or origin-relative links from task metadata and interactive actions.
enum InAppIMLinkResolver {
    /// Accepts `http(s)://` URLs and safe root-relative paths (`/...`, excluding `//...`),
    /// resolving relative paths against `origin` while rejecting credentialed or non-HTTP schemes.
    static func resolveOpenURL(_ raw: String, origin: URL) -> URL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if trimmed.hasPrefix("/") {
            guard !trimmed.hasPrefix("//"), !trimmed.contains("\\") else { return nil }
            guard let resolved = URL(string: trimmed, relativeTo: origin)?.absoluteURL,
                  ServerOrigin.same(origin, resolved),
                  resolved.user == nil, resolved.password == nil,
                  let scheme = resolved.scheme?.lowercased(),
                  scheme == "http" || scheme == "https" else {
                return nil
            }
            return resolved
        }
        guard let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = url.host, !host.isEmpty else {
            return nil
        }
        return url
    }
}

/// Scans plain text for bare `http(s)://` URLs, including URLs immediately adjacent to CJK
/// punctuation, while preserving balanced parentheses and stripping trailing punctuation.
enum InAppIMLinkScanner {
    private static let previewCompleteLinkRegex: NSRegularExpression = {
        let pattern = #"\[([^\]]+)\]\((?:\/(?:chat|tasks|settings|people|me|onboarding|bind)(?:\/|\?|#)|https?:\/\/)[^)\s]*\)"#
        return try! NSRegularExpression(pattern: pattern, options: [])
    }()

    private static let previewExactRouteLinkRegex: NSRegularExpression = {
        let pattern = #"\[([^\]]+)\]\(\/(?:chat|tasks|settings|people|me|onboarding|bind)\)"#
        return try! NSRegularExpression(pattern: pattern, options: [])
    }()

    private static let inAppTopSegments = ["chat", "tasks", "settings", "people", "me", "onboarding", "bind"]

    private static let previewTruncatedTailRegex: NSRegularExpression = {
        let pattern = #"\[([^\]]+)\]\(([^)\n]*)$"#
        return try! NSRegularExpression(pattern: pattern, options: [])
    }()

    private static func isTruncatedInAppOrWebTail(_ tail: String) -> Bool {
        if tail.hasPrefix("http://") || tail.hasPrefix("https://") { return true }
        guard tail.hasPrefix("/"), !tail.hasPrefix("//"), tail.count > 1 else { return false }
        let afterSlash = tail.dropFirst()
        if let end = afterSlash.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) {
            let firstSegment = String(afterSlash[..<end])
            return inAppTopSegments.contains(firstSegment)
        }
        let partial = String(afterSlash)
        return inAppTopSegments.contains { $0.hasPrefix(partial) }
    }

    /// Unwraps Markdown links pointing at web URLs or Crewden in-app paths into their visible labels for plain previews.
    static func unwrapPreviewMarkdownLinks(_ text: String) -> String {
        var result = previewExactRouteLinkRegex.stringByReplacingMatches(
            in: text,
            range: NSRange(text.startIndex..., in: text),
            withTemplate: "$1"
        )
        result = previewCompleteLinkRegex.stringByReplacingMatches(
            in: result,
            range: NSRange(result.startIndex..., in: result),
            withTemplate: "$1"
        )
        if let match = previewTruncatedTailRegex.firstMatch(in: result, range: NSRange(result.startIndex..., in: result)),
           let fullRange = Range(match.range, in: result),
           let labelRange = Range(match.range(at: 1), in: result),
           let tailRange = Range(match.range(at: 2), in: result),
           isTruncatedInAppOrWebTail(String(result[tailRange])) {
            result.replaceSubrange(fullRange, with: String(result[labelRange]))
        }
        return result
    }

    enum Segment: Equatable, Sendable {
        case plain(String)
        case url(raw: String, resolved: URL)
    }

    // Stops before whitespace, angle brackets, ASCII/CJK quotes, CJK punctuation, and Han ideographs
    // so adjacent Chinese clauses like `聊天：https://im.nanoim.win/chat/c1，设置：https://...`,
    // `详情见“https://im.nanoim.win/chat/c1”`, or `点击https://im.nanoim.win/chat/c1看看` stay clean.
    private static let candidateRegex: NSRegularExpression = {
        let pattern = #"https?://[^\s<>"'`\u2018\u2019\u201C\u201D\u3000-\u303F\u4E00-\u9FFF\uFF00-\uFFEF]+"#
        return try! NSRegularExpression(pattern: pattern, options: [])
    }()

    private static let trailingAlwaysStrip: Set<Character> = [
        ".", ",", ";", ":", "!", "?",
        "。", "，", "；", "：", "！", "？", "、",
        "）", "】", "》", "」", "』", "”", "’",
    ]

    /// Splits `text` into alternating plain-text and bare-URL segments.
    static func splitText(_ text: String) -> [Segment] {
        guard text.contains("://") else {
            return text.isEmpty ? [] : [.plain(text)]
        }

        let nsText = text as NSString
        let matches = candidateRegex.matches(in: text, range: NSRange(location: 0, length: nsText.length))
        guard !matches.isEmpty else { return [.plain(text)] }

        var segments: [Segment] = []
        var cursor = text.startIndex

        for match in matches {
            guard let matchRange = Range(match.range, in: text) else { continue }
            guard matchRange.lowerBound >= cursor else { continue }

            // Avoid matching mid-ASCII-word tokens such as `foohttps://example.com`, while still
            // allowing CJK characters and CJK/ASCII punctuation immediately before `http(s)://`.
            if matchRange.lowerBound > text.startIndex {
                let prevChar = text[text.index(before: matchRange.lowerBound)]
                if prevChar.isASCII && (prevChar.isLetter || prevChar.isNumber) {
                    continue
                }
            }

            let rawCandidate = String(text[matchRange])
            let cleaned = stripTrailingPunctuation(rawCandidate)
            guard !cleaned.isEmpty,
                  let resolved = URL(string: cleaned),
                  let scheme = resolved.scheme?.lowercased(),
                  scheme == "http" || scheme == "https",
                  let host = resolved.host, !host.isEmpty else {
                continue
            }

            let urlEnd = text.index(matchRange.lowerBound, offsetBy: cleaned.count)
            if cursor < matchRange.lowerBound {
                appendPlain(String(text[cursor..<matchRange.lowerBound]), to: &segments)
            }
            segments.append(.url(raw: cleaned, resolved: resolved))
            cursor = urlEnd
        }

        if cursor < text.endIndex {
            appendPlain(String(text[cursor..<text.endIndex]), to: &segments)
        }
        return segments
    }

    static func stripTrailingPunctuation(_ raw: String) -> String {
        var value = raw
        while let last = value.last {
            if trailingAlwaysStrip.contains(last) {
                value.removeLast()
                continue
            }
            if last == ")" {
                let opens = value.filter { $0 == "(" }.count
                let closes = value.filter { $0 == ")" }.count
                if closes > opens {
                    value.removeLast()
                    continue
                }
            }
            if last == "]" {
                let opens = value.filter { $0 == "[" }.count
                let closes = value.filter { $0 == "]" }.count
                if closes > opens {
                    value.removeLast()
                    continue
                }
            }
            break
        }
        return value
    }

    static func isProtectedAttachmentPath(_ path: String) -> Bool {
        path.range(of: #"^/im/v1/conversations/[^/]+/attachments/[^/]+$"#, options: .regularExpression) != nil
    }

    static func isProtectedImagePath(_ path: String) -> Bool {
        path.range(of: #"^/im/v1/conversations/[^/]+/images/[^/]+$"#, options: .regularExpression) != nil
    }

    private static func appendPlain(_ text: String, to segments: inout [Segment]) {
        guard !text.isEmpty else { return }
        if case .plain(let previous) = segments.last {
            segments[segments.count - 1] = .plain(previous + text)
        } else {
            segments.append(.plain(text))
        }
    }
}
