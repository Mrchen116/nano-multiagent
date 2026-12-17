import Foundation

enum WaitReason: String, Codable, Sendable {
    case timeout, connection, interrupted, unknown

    var label: String? {
        switch self {
        case .timeout: L("模型响应超时", "Model response timed out")
        case .connection: L("模型连接失败", "Couldn’t connect to the model")
        case .interrupted: L("模型连接中断", "Model connection interrupted")
        case .unknown: nil
        }
    }
}

struct ChatAgentWait: Codable, Sendable {
    let kind: String
    let since_ms: Int
    let server_ms: Int
    let reason: WaitReason?
    let session_id: String?
    let turn_id: String?

    func label(now: Int) -> String {
        if kind == "retrying" {
            guard let reason = reason?.label else { return L("正在自动重试…", "Retrying automatically…") }
            return L("\(reason)，正在自动重试…", "\(reason). Retrying automatically…")
        }
        let minutes = max(1, (now - since_ms) / 60_000)
        return L("仍在处理，已等待 \(minutes) 分钟", "Still working. Waited \(minutes) min")
    }
}

struct WorkStopTarget: Codable, Sendable, Equatable {
    let session_id: String
    let turn_id: String
    let native_turn: Int
    let segment_id: String
    let node_epoch: Int
}

struct WorkStopRequest: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.workStop]
    let operation_id = UUID().uuidString
    let target: WorkStopTarget
}

struct WorkStopReply: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.workStop]
    let status: String
    var feedback: String {
        switch status {
        case "stopped": L("本轮已停止", "Turn stopped")
        case "stale": L("重试状态已变化，未停止", "Retry status changed. Nothing was stopped.")
        case "ended": L("本轮已结束", "This turn has ended")
        default: L("停止结果待确认", "Stop result unconfirmed")
        }
    }
}

struct WorkRetrySummary: Codable, Sendable {
    let segment_id: String
    let started_ms: Int?
    let retry_count: Int
    let last_retry_ms: Int?
    let reason: WaitReason
    let ended_ms: Int?
    let outcome: String?

    var title: String {
        switch outcome {
        case "recovered": return L("模型已恢复响应", "Model response resumed")
        case "failed": return L("重试后仍未完成", "Retries failed")
        case "interrupted": return L("本轮已停止", "Turn stopped")
        default:
            guard let reason = reason.label else { return L("正在自动重试", "Retrying automatically") }
            return L("\(reason)，正在重试", "\(reason). Retrying")
        }
    }

    func duration(now: Int) -> String {
        guard let started_ms else { return L("未知", "Unknown") }
        let seconds = max(0, (ended_ms ?? now) - started_ms) / 1000
        if seconds < 60 { return L("\(seconds) 秒", "\(seconds) s") }
        let minutes = seconds / 60
        if minutes < 60 { return L("\(minutes) 分钟", "\(minutes) min") }
        let hours = minutes / 60
        if hours >= 24 { return L("\(hours / 24) 天 \(hours % 24) 小时 \(minutes % 60) 分钟", "\(hours / 24) d \(hours % 24) h \(minutes % 60) min") }
        return L("\(minutes / 60) 小时 \(minutes % 60) 分钟", "\(minutes / 60) h \(minutes % 60) min")
    }
}

struct AgentWorkProgress: Codable, Sendable {
    let session_id: String
    let turn_id: String
    let phase: String
    let since_ms: Int
    let server_ms: Int
    let quiet: Bool
    let retry: WorkRetrySummary?
    let stop_target: WorkStopTarget?

    func activityDetail(now: Int) -> String? {
        if let retry {
            let elapsed = retry.duration(now: now)
            let waiting = L("已等待 \(elapsed)", "Waited \(elapsed)")
            return [retry.reason.label, waiting].compactMap { $0 }.joined(separator: L("，", ". "))
        }
        guard quiet else { return nil }
        let minutes = max(1, (now - since_ms) / 60_000)
        return L("\(minutes) 分钟未收到新进展", "No new progress for \(minutes) min")
    }

    func step(items: [AgentWorkItem]) -> String? {
        switch phase {
        case "retrying": nil
        case "preparing": L("正在准备上下文", "Preparing context")
        case "waiting": L("等待模型响应", "Waiting for model response")
        case "generating": L("正在生成回复", "Generating a reply")
        case "tool": items.contains { $0.kind == "tool" && $0.payload["status"]?.stringValue == "running" }
            ? nil : L("正在执行工具", "Running a tool")
        default: L("尚未收到新进展", "No new progress yet")
        }
    }
}

extension AgentWorkPage {
    func confirmedProgress(for turn: AgentWorkTurn) -> AgentWorkProgress? {
        guard displayStatus == .online, (main_execution == nil || main_execution == "running"), turn.status == "running",
              let progress, progress.session_id == turn.session_id, progress.turn_id == turn.turn_id else { return nil }
        return progress
    }
}

extension AgentWorkItem {
    var retrySummary: WorkRetrySummary? {
        guard kind == "retry_summary", let data = try? JSONEncoder().encode(payload) else { return nil }
        return try? JSONDecoder().decode(WorkRetrySummary.self, from: data)
    }
}

extension AgentWorkProgress {
    func liveRetry(items: [AgentWorkItem]) -> WorkRetrySummary? {
        guard phase == "retrying", let retry,
              !items.contains(where: { $0.kind == "retry_summary" && $0.payload["segment_id"]?.stringValue == retry.segment_id })
        else { return nil }
        return retry
    }
}

let workClock = Date.VerbatimFormatStyle(
    format: "\(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)):\(minute: .twoDigits):\(second: .twoDigits)",
    timeZone: .autoupdatingCurrent, calendar: .autoupdatingCurrent
)

extension WorkRetrySummary {
    private func timestamp(_ ms: Int) -> String {
        let date = Date(timeIntervalSince1970: Double(ms) / 1000)
        let time = date.formatted(workClock)
        if Calendar.current.isDateInToday(date) { return time }
        return date.formatted(date: .numeric, time: .omitted) + " " + time
    }
    var startLabel: String { started_ms.map(timestamp) ?? L("未知", "Unknown") }
    var lastLabel: String {
        if retry_count == 0 { return L("尚未开始", "Not started") }
        return last_retry_ms.map(timestamp) ?? L("未知", "Unknown")
    }
}
