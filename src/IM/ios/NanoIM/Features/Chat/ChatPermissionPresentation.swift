import Foundation

/// Shared human-readable presentation rules for tool & worker permission approvals,
/// parity-locked with `packages/product-contracts/src/permission-presentation.ts` via
/// `src/IM/shared/permission-presentation-vectors.json`.
struct PermissionPresentation: Equatable, Sendable {
    let category: String
    let title: String
    let target: String?
    let contextReason: String?
    let decisionReason: String?
    let terminalOutcome: String?
    let statusLabel: String
    let statusTone: String
    let previewText: String
}

private let legacyPermissionOutcomeLabels = [
    "已允许本次操作",
    "已拒绝",
    "已取消",
    "审批不可用",
    "已超时",
]

private func trimmedNonEmpty(_ value: String?) -> String? {
    guard let value else { return nil }
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
}

private func jsonString(_ value: JSONValue?) -> String? {
    guard case .string(let s) = value else { return nil }
    return trimmedNonEmpty(s)
}

private func jsonObject(_ value: JSONValue?) -> [String: JSONValue]? {
    guard case .object(let dict) = value else { return nil }
    return dict
}

private func firstStringFromJSONArray(_ value: JSONValue?) -> (first: String, extraCount: Int)? {
    guard case .array(let array) = value else { return nil }
    var items: [String] = []
    for entry in array {
        if let s = jsonString(entry) {
            items.append(s)
        } else if let obj = jsonObject(entry),
                  let path = jsonString(obj["path"]) ?? jsonString(obj["Path"]) ?? jsonString(obj["file_path"]) {
            items.append(path)
        }
    }
    guard let first = items.first else { return nil }
    return (first, items.count - 1)
}

private func formatMultiValue(_ first: String, _ extraCount: Int) -> String {
    extraCount > 0 ? "\(first) (+\(extraCount))" : first
}

private func tryParseEmbeddedJSON(_ text: String) -> [String: JSONValue]? {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let braceIndex = trimmed.firstIndex(of: "{") else { return nil }
    var candidates = [String(trimmed[braceIndex...])]
    candidates.append(contentsOf: trimmed.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) })
    let decoder = JSONDecoder()
    for candidate in candidates where candidate.hasPrefix("{") {
        if let data = candidate.data(using: .utf8),
           let parsed = try? decoder.decode(JSONValue.self, from: data),
           let dict = jsonObject(parsed) {
            return dict
        }
    }
    return nil
}

func isMachinePlaceholderPermissionReason(_ text: String?, toolName: String? = nil) -> Bool {
    guard let trimmed = trimmedNonEmpty(text) else { return true }
    if trimmed.hasPrefix("{") || trimmed.hasPrefix("[") { return true }
    if trimmed.range(of: #"\n\s*\{"#, options: .regularExpression) != nil { return true }
    if trimmed.range(of: #"^[a-zA-Z0-9_.:-]+\s+\{"#, options: .regularExpression) != nil { return true }
    if let toolName, !toolName.isEmpty, trimmed.hasPrefix("\(toolName) {") { return true }
    if trimmed.range(of: #"^Worker requested permission\.?$"#, options: [.regularExpression, .caseInsensitive]) != nil { return true }
    if trimmed.range(of: #"^Permission required for\b"#, options: [.regularExpression, .caseInsensitive]) != nil { return true }
    if trimmed.range(of: #"^Allow\s+.+\?$"#, options: [.regularExpression, .caseInsensitive]) != nil { return true }
    if trimmed.range(of: #"^Allow this action\??$"#, options: [.regularExpression, .caseInsensitive]) != nil { return true }
    if trimmed.range(of: #"^"[^"]+"\s*\([^)]+\)\s*·\s*"#, options: .regularExpression) != nil { return true }
    return false
}

func normalizePermissionDecision(_ decision: String?) -> String? {
    guard let raw = trimmedNonEmpty(decision)?.lowercased() else { return nil }
    switch raw {
    case "allow", "allow_once", "allow_session", "allow_always", "allowed", "allowed-once":
        return "allow_once"
    case "deny", "denied", "rejected":
        return "deny"
    case "timed_out", "timed-out", "timeout", "expired":
        return "timed_out"
    case "cancelled", "canceled":
        return "cancelled"
    case "unavailable", "invalidated":
        return "unavailable"
    default:
        return nil
    }
}

private func isWriteToolName(_ lower: String) -> Bool {
    lower == "write"
        || lower == "write_file"
        || lower == "write_to_file"
        || lower == "create_file"
        || lower.hasSuffix("_write_file")
        || lower.hasSuffix(":write_file")
}

private func resolvePermissionCategory(kind: String?, toolName: String?) -> String {
    let lower = toolName?.lowercased() ?? ""
    if lower == "computer_use" { return "computer_use" }
    if lower == "send_message" || lower == "send_user_message" || lower == "thread_reply" { return "send_message" }

    if let kind {
        switch kind {
        case "edit": return isWriteToolName(lower) ? "write_file" : "edit_file"
        case "delete": return "delete_file"
        case "move": return "move_file"
        case "execute": return "execute_command"
        case "fetch": return "web_fetch"
        case "read": return "read_file"
        case "search": return "search"
        default: break
        }
    }

    if isWriteToolName(lower) { return "write_file" }
    if ["edit", "edit_file", "apply_patch", "replace_file_content", "multi_replace_file_content", "notebookedit"].contains(lower) {
        return "edit_file"
    }
    if ["delete", "delete_file", "remove_file"].contains(lower) { return "delete_file" }
    if ["move", "move_file", "rename_file"].contains(lower) { return "move_file" }
    if ["read", "read_file", "view_file"].contains(lower) { return "read_file" }
    if ["grep", "glob", "search", "web_search", "find_by_name"].contains(lower) { return "search" }
    if ["bash", "command", "run_command", "shell", "exec_command", "terminal"].contains(lower) { return "execute_command" }
    if ["web_fetch", "fetch", "http_fetch"].contains(lower) { return "web_fetch" }
    if lower.hasPrefix("mcp__") { return "mcp_tool" }
    return "generic_tool"
}

private func cleanActionTitle(_ rawTitle: String?, toolName: String?) -> String? {
    guard let rawTitle = trimmedNonEmpty(rawTitle) else { return nil }
    if isMachinePlaceholderPermissionReason(rawTitle, toolName: toolName) { return nil }
    if let toolName, rawTitle.lowercased() == toolName.lowercased() { return nil }
    let collapsed = rawTitle.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
    guard !collapsed.isEmpty else { return nil }
    if collapsed.count > 72 {
        return String(collapsed.prefix(71)) + "…"
    }
    return collapsed
}

private func resolvePermissionTitle(category: String, toolName: String?, actionTitle: String?, args: [String: JSONValue], en: Bool) -> String {
    if category == "computer_use" {
        let surface = jsonString(args["surface"])?.lowercased()
        let action = jsonString(args["action"])?.lowercased()
        if action == "read_clipboard" {
            return en ? "Request to read system clipboard" : "申请读取系统剪贴板"
        }
        if surface == "browser" {
            return en ? "Request to control browser" : "申请操作网页"
        }
        if surface == "desktop" {
            return en ? "Request to control desktop" : "申请操作桌面应用"
        }
        return en ? "Request to control computer" : "申请操作电脑"
    }
    switch category {
    case "write_file": return en ? "Request to write file" : "申请写入文件"
    case "edit_file": return en ? "Request to edit file" : "申请修改文件"
    case "delete_file": return en ? "Request to delete file" : "申请删除文件"
    case "move_file": return en ? "Request to move file" : "申请移动文件"
    case "read_file": return en ? "Request to read file" : "申请读取文件"
    case "search": return en ? "Request to search" : "申请执行检索"
    case "execute_command": return en ? "Request to run command" : "申请执行命令"
    case "web_fetch": return en ? "Request to access web page" : "申请访问网页"
    case "send_message": return en ? "Request to send message" : "申请发送消息"
    case "mcp_tool":
        if let cleaned = cleanActionTitle(actionTitle, toolName: toolName) { return cleaned }
        let label = toolName.map { name -> String in
            let stripped = name.hasPrefix("mcp__") ? String(name.dropFirst(5)) : name
            return stripped.replacingOccurrences(of: "__", with: " · ")
        } ?? ""
        if en {
            return label.isEmpty ? "Request to call external tool" : "Request to call \(label)"
        }
        return label.isEmpty ? "申请调用外部工具" : "申请调用工具 \(label)"
    default:
        if let cleaned = cleanActionTitle(actionTitle, toolName: toolName) { return cleaned }
        if en {
            return toolName.map { "Request to use \($0)" } ?? "Permission approval requested"
        }
        return toolName.map { "申请调用工具 \($0)" } ?? "申请执行操作"
    }
}

private func extractPermissionTarget(category: String, locations: [String], args: [String: JSONValue]) -> String? {
    let firstLocation = locations.first.map { formatMultiValue($0, locations.count - 1) }

    func pickKeys(_ keys: [String]) -> String? {
        for key in keys {
            guard let val = args[key] else { continue }
            if let str = jsonString(val) { return str }
            if let arr = firstStringFromJSONArray(val) { return formatMultiValue(arr.first, arr.extraCount) }
        }
        return nil
    }

    if ["write_file", "edit_file", "delete_file", "move_file", "read_file"].contains(category) {
        return firstLocation ?? pickKeys(["Path", "path", "file_path", "filePath", "target_file", "target", "paths", "Paths", "files", "directory", "cwd", "Cwd"])
    }
    if category == "execute_command" {
        if let desc = jsonString(args["description"]) ?? jsonString(args["toolSummary"]) { return desc }
        if let cmd = pickKeys(["command", "CommandLine", "command_line", "commandLine", "cmd", "script", "program"]) { return cmd }
        if case .array(let argv) = args["argv"], !argv.isEmpty {
            let joined = argv.compactMap { entry -> String? in
                switch entry {
                case .string(let s): return s
                case .number(let n):
                    return n.truncatingRemainder(dividingBy: 1) == 0 ? String(Int(n)) : String(n)
                case .bool(let b): return String(b)
                default: return nil
                }
            }.joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
            if !joined.isEmpty { return joined }
        }
        return firstLocation ?? pickKeys(["cwd", "Cwd", "WorkingDirectory"])
    }
    if category == "web_fetch" {
        return pickKeys(["url", "URL", "host", "target"]) ?? firstLocation
    }
    if category == "search" {
        return pickKeys(["query", "pattern", "Path", "path", "directory", "target"]) ?? firstLocation
    }
    if category == "computer_use" {
        let surface = jsonString(args["surface"])
        let action = jsonString(args["action"])
        if let detail = pickKeys(["url", "target", "window_title", "app", "selector", "text"]) { return detail }
        if let surface, let action { return "\(surface):\(action)" }
        return action ?? surface
    }
    if category == "send_message" {
        return pickKeys(["target", "to", "conversation_id", "recipient"])
    }
    return firstLocation ?? pickKeys([
        "description", "toolSummary", "Path", "path", "file_path", "command",
        "CommandLine", "command_line", "url", "query", "target", "resource",
        "server", "ServerName", "host", "directory",
    ])
}

private func compactTargetForPreview(_ target: String) -> String {
    let single = target.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
    if single.count <= 56 { return single }
    if single.contains("/") {
        let parts = single.split(separator: "/").map(String.init).filter { !$0.isEmpty }
        let tail = parts.suffix(2).joined(separator: "/")
        if tail.count <= 52 { return "…/\(tail)" }
    }
    return String(single.prefix(55)) + "…"
}

func presentPermissionRequest(permission: ChatPermission, locale: String = currentAppLocale()) -> PermissionPresentation {
    let en = locale.lowercased().hasPrefix("en")
    let toolName = trimmedNonEmpty(permission.tool_name)

    let topDict = jsonObject(permission.tool_input)
    let embeddedDict: [String: JSONValue]? = (topDict == nil || topDict?.isEmpty == true)
        ? trimmedNonEmpty(permission.question).flatMap(tryParseEmbeddedJSON)
        : nil
    let source = topDict ?? embeddedDict ?? [:]
    let args = jsonObject(source["input"]) ?? source

    let kind = (trimmedNonEmpty(permission.action_kind) ?? jsonString(source["kind"]))?.lowercased()
    let rawActionTitle = trimmedNonEmpty(permission.action_title) ?? jsonString(source["title"])

    var locations: [String] = []
    if let explicit = permission.locations {
        for loc in explicit {
            if let s = trimmedNonEmpty(loc), !locations.contains(s) { locations.append(s) }
        }
    }
    if case .array(let sourceLocs) = source["locations"] {
        for entry in sourceLocs {
            if let s = jsonString(entry), !locations.contains(s) {
                locations.append(s)
            } else if let obj = jsonObject(entry),
                      let p = jsonString(obj["path"]) ?? jsonString(obj["Path"]),
                      !locations.contains(p) {
                locations.append(p)
            }
        }
    }

    let category = resolvePermissionCategory(kind: kind, toolName: toolName)
    let title = resolvePermissionTitle(category: category, toolName: toolName, actionTitle: rawActionTitle, args: args, en: en)
    let target = extractPermissionTarget(category: category, locations: locations, args: args)

    let normalizedDecision = normalizePermissionDecision(permission.decision)
    let statusLower = trimmedNonEmpty(permission.status)?.lowercased() ?? "pending"

    let isDenyState = (statusLower == "resolved" || statusLower == "submitted") && normalizedDecision == "deny"
    let explicitDecisionReason = isDenyState ? trimmedNonEmpty(permission.decision_reason) : nil

    let contextReason: String? = {
        if let reqReason = trimmedNonEmpty(permission.request_reason),
           !isMachinePlaceholderPermissionReason(reqReason, toolName: toolName) {
            return reqReason
        }
        if !isDenyState && statusLower != "invalidated",
           let fallbackReason = trimmedNonEmpty(permission.reason),
           fallbackReason != explicitDecisionReason,
           !isMachinePlaceholderPermissionReason(fallbackReason, toolName: toolName) {
            return fallbackReason
        }
        if let q = trimmedNonEmpty(permission.question),
           !isMachinePlaceholderPermissionReason(q, toolName: toolName),
           !q.hasPrefix("[权限审批"), !q.hasPrefix("[Approval"), !q.hasPrefix("申请"), !q.hasPrefix("Request to ") {
            return q
        }
        return nil
    }()

    let decisionReason: String? = {
        guard normalizedDecision == "deny" else { return nil }
        if let explicit = trimmedNonEmpty(permission.decision_reason) { return explicit }
        if (statusLower == "resolved" || statusLower == "submitted"),
           let legacy = trimmedNonEmpty(permission.reason),
           !isMachinePlaceholderPermissionReason(legacy, toolName: toolName) {
            return legacy
        }
        return nil
    }()

    let terminalOutcome: String?
    let statusLabel: String
    let statusTone: String
    let shortStatus: String

    if statusLower == "invalidated" {
        switch trimmedNonEmpty(permission.reason) {
        case "agent_disabled":
            terminalOutcome = "cancelled"
            statusLabel = en ? "Cancelled · Agent disabled" : "已取消 · 助手已停用"
            statusTone = "neutral"
            shortStatus = en ? "Cancelled" : "已取消"
        case "collaboration_scope_restricted":
            terminalOutcome = "cancelled"
            statusLabel = en ? "Cancelled · Access changed" : "已取消 · 权限已变更"
            statusTone = "neutral"
            shortStatus = en ? "Cancelled" : "已取消"
        default:
            terminalOutcome = "unavailable"
            statusLabel = en ? "Unavailable · Not run" : "已失效 · 未执行"
            statusTone = "neutral"
            shortStatus = en ? "Unavailable" : "已失效"
        }
    } else if statusLower == "submitted" {
        terminalOutcome = nil
        statusLabel = en ? "Submitting" : "确认中"
        statusTone = "submitted"
        shortStatus = en ? "Confirming" : "确认中"
    } else if let outcome = (statusLower == "resolved" ? (normalizedDecision ?? "unavailable") : normalizePermissionDecision(statusLower)) {
        terminalOutcome = outcome
        switch outcome {
        case "allow_once":
            statusLabel = en ? "Allowed" : "已允许"
            statusTone = "allowed"
            shortStatus = en ? "Allowed" : "已允许"
        case "deny":
            statusLabel = en ? "Denied · Not run" : "已拒绝 · 未执行"
            statusTone = "denied"
            shortStatus = en ? "Denied" : "已拒绝"
        case "timed_out":
            statusLabel = en ? "Timed out · Not run" : "已超时 · 未执行"
            statusTone = "timed_out"
            shortStatus = en ? "Timed out" : "已超时"
        case "cancelled":
            statusLabel = en ? "Cancelled · Not run" : "已取消 · 未执行"
            statusTone = "neutral"
            shortStatus = en ? "Cancelled" : "已取消"
        default:
            statusLabel = en ? "Unavailable · Not run" : "已失效 · 未执行"
            statusTone = "neutral"
            shortStatus = en ? "Unavailable" : "已失效"
        }
    } else {
        terminalOutcome = nil
        statusLabel = en ? "Awaiting confirmation" : "等待确认"
        statusTone = "pending"
        shortStatus = en ? "Action needed" : "等待确认"
    }

    let prefix = en ? "[Approval · \(shortStatus)]" : "[权限审批 · \(shortStatus)]"
    let targetSuffix = target.map { t in
        let compact = compactTargetForPreview(t)
        return en ? ": \(compact)" : "：\(compact)"
    } ?? ""
    let notRunSuffix = (terminalOutcome != nil && terminalOutcome != "allow_once")
        ? (en ? " (not executed)" : "（未执行）")
        : ""
    let previewText = "\(prefix) \(title)\(targetSuffix)\(notRunSuffix)"

    return PermissionPresentation(
        category: category,
        title: title,
        target: target,
        contextReason: contextReason,
        decisionReason: decisionReason,
        terminalOutcome: terminalOutcome,
        statusLabel: statusLabel,
        statusTone: statusTone,
        previewText: previewText
    )
}

func presentPermissionPayload(_ payload: [String: JSONValue], locale: String = currentAppLocale()) -> PermissionPresentation {
    var locs: [String]?
    if case .array(let arr) = payload["locations"] {
        let parsed = arr.compactMap(jsonString)
        if !parsed.isEmpty { locs = parsed }
    }
    let perm = ChatPermission(
        request_id: jsonString(payload["request_id"]) ?? "",
        call_id: jsonString(payload["call_id"]),
        tool_name: jsonString(payload["tool_name"]) ?? jsonString(payload["name"]) ?? "",
        tool_input: payload["tool_input"] ?? .object([:]),
        question: jsonString(payload["question"]) ?? "",
        options: [],
        status: jsonString(payload["status"]) ?? "pending",
        decided_by: jsonString(payload["decided_by"]),
        decision: jsonString(payload["decision"]),
        reason: jsonString(payload["reason"]),
        agent_id: jsonString(payload["agent_id"]),
        action_kind: jsonString(payload["action_kind"]),
        action_title: jsonString(payload["action_title"]),
        locations: locs,
        reason_code: jsonString(payload["reason_code"]),
        request_reason: jsonString(payload["request_reason"]),
        decision_reason: jsonString(payload["decision_reason"]),
        expires_at: payload["expires_at"]?.doubleValue
    )
    return presentPermissionRequest(permission: perm, locale: locale)
}

func isLegacyPermissionFallbackContent(_ content: String?, permissions: [ChatPermission]) -> Bool {
    guard let trimmed = trimmedNonEmpty(content) else { return true }
    if trimmed.hasPrefix("[权限审批 · ") || trimmed.hasPrefix("[Approval · ") { return true }
    for perm in permissions {
        if let q = trimmedNonEmpty(perm.question) {
            if trimmed == q { return true }
            for label in legacyPermissionOutcomeLabels {
                if trimmed == "\(q)\n\n\(label)" { return true }
            }
        }
        if isMachinePlaceholderPermissionReason(trimmed, toolName: trimmedNonEmpty(perm.tool_name)) {
            return true
        }
    }
    return false
}

func toolApprovalBadgeLabel(_ approval: String) -> String {
    switch approval {
    case "user_allow":
        return L("已授权", "Authorized")
    case "approval_timed_out":
        return L("审批超时", "Approval timed out")
    case "approval_cancelled":
        return L("审批已取消", "Approval cancelled")
    case "approval_unavailable":
        return L("审批失效", "Approval unavailable")
    default:
        return L("已拒绝", "Denied")
    }
}
