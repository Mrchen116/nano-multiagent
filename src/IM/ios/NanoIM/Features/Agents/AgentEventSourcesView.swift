import SwiftUI

struct AgentEventSourceObserved: Codable, Sendable {
    var runtime_state: String
    var observed_revision: Int?
    var error_code: String?
    var error_message: String?
    var last_activity_at: String?
    var rejected_count: Int?
    var last_rejected_at: String?
    var updated_at: String?
}

struct AgentEventSourceItem: Codable, Sendable, Identifiable {
    var source_id: String
    var agent_id: String
    var node_id: String
    var source_type: String
    var display_name: String
    var enabled: Bool
    var config: [String: JSONValue]?
    var secret_configured: Bool?
    var webhook_endpoint: String?
    var webhook_token_preview: String?
    var source_revision: Int
    var secret_revision: Int
    var created_at: String
    var updated_at: String
    var observed: AgentEventSourceObserved

    var id: String { source_id }

    var typeTitle: String {
        switch source_type {
        case "gmail": return L("Gmail 邮箱", "Gmail")
        case "webhook": return L("通用外部推送", "Webhook")
        default: return L("节点本地监听", "Local plugin")
        }
    }

    var stateTitle: String {
        if !enabled || observed.runtime_state == "disabled" { return L("已停用", "Disabled") }
        switch observed.runtime_state {
        case "running": return L("运行中", "Running")
        case "starting": return L("启动中", "Starting")
        case "auth_expired": return L("需重新授权", "Reauth required")
        case "error": return L("运行异常", "Error")
        default: return observed.runtime_state
        }
    }
}

struct AgentEventSourceListResponse: Codable, Sendable {
    var agent_id: String
    var node_id: String
    var node_online: Bool
    var sources: [AgentEventSourceItem]
}

struct AgentEventRecentItem: Codable, Sendable, Identifiable {
    var id: String
    var source_id: String
    var external_event_id: String
    var delivery_mode: String
    var title: String
    var summary: String
    var outcome: String
    var occurred_at: String
}

struct AgentEventRecentResponse: Codable, Sendable {
    var source_id: String
    var events: [AgentEventRecentItem]
}

private struct AgentEventSourceRecentView: View {
    let client: IMClient
    let agentID: String
    let sourceID: String
    @State private var events: [AgentEventRecentItem] = []
    @State private var loaded = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let error {
                ErrorNotice(message: error)
            } else if !loaded {
                ProgressView()
            } else if events.isEmpty {
                Text(L("暂无已接收事件。", "No recent events yet."))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                ForEach(events) { item in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            Text(item.delivery_mode == "immediate_wake" ? L("及时唤醒", "Immediate wake") : L("静默入箱", "Silent inbox"))
                                .font(.caption2)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(item.delivery_mode == "immediate_wake" ? Color.purple.opacity(0.14) : Color.secondary.opacity(0.14), in: Capsule())
                            Text(item.title).font(.subheadline).fontWeight(.medium)
                        }
                        if !item.summary.isEmpty {
                            Text(item.summary).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                        }
                        NanoDateTime(value: item.occurred_at).font(.caption2).foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                }
            }
        }
        .task {
            await load()
        }
    }

    private func load() async {
        do {
            let path = agentPath(agentID) + "/event-sources/" + agentSegment(sourceID) + "/recent"
            let response: AgentEventRecentResponse = try await client.get(path, query: IMQuery.eventsRecent(limit: "20"))
            events = response.events
            loaded = true
        } catch {
            self.error = agentError(error)
            loaded = true
        }
    }
}

struct AgentEventSourcesView: View {
    let client: IMClient
    let agentID: String
    @Environment(\.scenePhase) private var scenePhase
    @State private var sources: [AgentEventSourceItem] = []
    @State private var nodeOnline = true
    @State private var loaded = false
    @State private var error: String?
    @State private var busy = false
    @State private var deleting: AgentEventSourceItem?

    private var base: String { agentPath(agentID) + "/event-sources" }

    var body: some View {
        CrewdenFormPage {
            CrewdenFeedbackBanner(error: error, retryTitle: L("重试", "Retry")) {
                Task { await load() }
            }
            if loaded && !nodeOnline {
                CrewdenSection {
                    CrewdenRow(
                        L("当前节点离线（只读）", "Node offline (read-only)"),
                        subtitle: L("设备重新上线后可启停或删除事件源。", "Reconnect the device to modify event sources."),
                        symbol: "wifi.slash",
                        tone: .warm
                    )
                }
            }
            if !loaded {
                CrewdenLoadingCard(title: L("正在加载外部事件源…", "Loading event sources…"))
            } else if sources.isEmpty {
                CrewdenSection(contentPadding: EdgeInsets(top: 18, leading: 16, bottom: 18, trailing: 16)) {
                    VStack(spacing: 10) {
                        CrewdenIconBadge(symbol: "bolt.horizontal.circle", tone: .warm, size: 42)
                        Text(L("暂无外部事件源", "No event sources")).font(.headline)
                        Text(L("请在网页端或桌面端完成首次 Gmail OAuth 授权、Webhook 令牌创建或本地监听配置。", "Use Web or Desktop to set up Gmail OAuth, Webhook tokens, or local plugin listeners."))
                            .font(.caption).foregroundStyle(NanoTheme.muted).multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                }
            } else {
                ForEach(sources) { source in
                    CrewdenSection("\(source.display_name) · \(source.typeTitle)") {
                        sourceRow(source)
                    }
                }
            }
            Text(L("iOS 端支持查看状态、最近事件、启停、重试与删除。首次 Gmail 授权、Webhook 一次性令牌展示及本地监听配置请在网页端或桌面端完成。", "On iOS you can inspect status, recent events, toggle, retry, and delete sources. Complete first-time Gmail OAuth, Webhook token setup, and local plugin editing on Web or Desktop."))
                .font(.caption)
                .foregroundStyle(NanoTheme.muted)
                .padding(.horizontal, 4)
        }
        .navigationTitle(L("外部事件源", "Event sources"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .confirmationDialog(
            L("删除这个外部事件源并停止监听？既有聊天历史会保留。", "Delete this event source and stop its listener? Existing chat history is preserved."),
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            titleVisibility: .visible
        ) {
            if let deleting {
                Button(L("删除事件源", "Delete event source"), role: .destructive) {
                    Task { await remove(deleting) }
                }
            }
        }
        .refreshable { await load() }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            var firstLoad = true
            repeat {
                await load(clearError: firstLoad)
                firstLoad = false
                try? await Task.sleep(for: .seconds(5))
            } while !Task.isCancelled
        }
    }

    @ViewBuilder
    private func sourceRow(_ source: AgentEventSourceItem) -> some View {
        let stateTone: CrewdenIconTone = {
            if !source.enabled || source.observed.runtime_state == "disabled" { return .neutral }
            switch source.observed.runtime_state {
            case "running": return .success
            case "error": return .danger
            default: return .warm
            }
        }()

        CrewdenRow(L("运行状态", "Runtime state"), symbol: "bolt.horizontal.circle", tone: stateTone) {
            CrewdenStatusPill(text: source.stateTitle, tone: stateTone)
        }
        if let endpoint = source.webhook_endpoint {
            CrewdenDivider()
            CrewdenKeyValueRow(label: L("推送地址", "Webhook URL"), value: endpoint, monospaced: true, selectable: true)
        }
        if let email = source.config?["account_email"]?.stringValue, !email.isEmpty {
            CrewdenDivider()
            CrewdenKeyValueRow(label: L("绑定邮箱", "Account"), value: email)
        }
        if let lastActivity = source.observed.last_activity_at {
            CrewdenDivider()
            HStack {
                Text(L("最近活跃", "Last activity")).font(.subheadline).foregroundStyle(NanoTheme.muted)
                Spacer()
                NanoDateTime(value: lastActivity).font(.caption)
            }
            .padding(.horizontal, 14).padding(.vertical, 9)
        }
        if source.observed.runtime_state == "auth_expired" {
            CrewdenDivider()
            Text(L("授权已过期，监听已暂停。请前往网页端或桌面端重新完成 Google 授权。", "Authorization expired. Re-authorize Gmail on Web or Desktop to resume."))
                .font(.caption).foregroundStyle(.orange).padding(14)
        } else if source.observed.runtime_state == "error" {
            CrewdenDivider()
            VStack(alignment: .leading, spacing: 4) {
                Text(L("事件源运行异常，可尝试重试或前往网页端/桌面端检查诊断。", "Event source encountered an error. Retry or inspect diagnostics on Web or Desktop."))
                    .font(.caption).foregroundStyle(.red)
                if let msg = source.observed.error_message, !msg.isEmpty {
                    Text(msg).font(.caption2).foregroundStyle(NanoTheme.muted).textSelection(.enabled)
                }
            }
            .padding(14)
        }
        CrewdenDivider()
        DisclosureGroup(L("查看最近事件", "Recent events")) {
            AgentEventSourceRecentView(client: client, agentID: agentID, sourceID: source.source_id)
                .padding(.top, 8)
        }
        .font(.subheadline.weight(.medium))
        .padding(.horizontal, 14).padding(.vertical, 10)

        CrewdenDivider()
        HStack(spacing: 8) {
            Button(source.enabled ? L("停用", "Disable") : L("启用", "Enable")) {
                Task { await toggle(source) }
            }
            .buttonStyle(.crewdenOutline)
            if source.observed.runtime_state == "error" {
                Button(L("立即重试", "Retry")) {
                    Task { await retry(source) }
                }
                .buttonStyle(.crewdenSecondary)
            }
            Spacer()
            Button(L("删除", "Delete"), role: .destructive) {
                deleting = source
            }
            .buttonStyle(.crewdenDestructive)
        }
        .disabled(busy || !nodeOnline)
        .padding(14)
    }

    private func load(clearError: Bool = true) async {
        do {
            let response: AgentEventSourceListResponse = try await client.get(base)
            guard !Task.isCancelled else { return }
            sources = response.sources
            nodeOnline = response.node_online
            loaded = true
            if clearError || sources.isEmpty { error = nil }
        } catch {
            if !Task.isCancelled {
                self.error = agentError(error)
                loaded = true
            }
        }
    }

    private func toggle(_ source: AgentEventSourceItem) async {
        busy = true; error = nil; defer { busy = false }
        do {
            let body: [String: JSONValue] = [
                "enabled": .bool(!source.enabled),
                "expected_revision": .number(Double(source.source_revision)),
            ]
            let _: JSONValue = try await client.send(base + "/" + agentSegment(source.source_id), method: "PUT", body: body)
            await load()
        } catch {
            self.error = agentError(error)
        }
    }

    private func retry(_ source: AgentEventSourceItem) async {
        busy = true; error = nil; defer { busy = false }
        do {
            let _: JSONValue = try await client.send(base + "/" + agentSegment(source.source_id) + "/retry", body: [String: String]())
            await load()
        } catch {
            self.error = agentError(error)
        }
    }

    private func remove(_ source: AgentEventSourceItem) async {
        busy = true; error = nil; defer { busy = false }
        do {
            let _: JSONValue = try await client.delete(base + "/" + agentSegment(source.source_id))
            sources.removeAll { $0.source_id == source.source_id }
            deleting = nil
        } catch {
            self.error = agentError(error)
        }
    }
}
