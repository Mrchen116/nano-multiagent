import SwiftUI

struct EventSourceCoverageGap: Codable, Sendable {
    var from: String
    var to: String
    var reason: String
}

struct AgentEventSourceObserved: Codable, Sendable {
    var runtime_state: String
    var health_phase: String?
    var observed_revision: Int?
    var observed_seq: Int?
    var error_code: String?
    var error_message: String?
    var last_activity_at: String?
    var last_success_at: String?
    var covered_through: String?
    var coverage_gap: EventSourceCoverageGap?
    var incident_id: String?
    var next_probe_at: String?
    var agent_notified_at: String?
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

    var resolvedHealthPhase: String {
        if !enabled || observed.runtime_state == "disabled" { return "disabled" }
        if source_type == "gmail" && secret_configured == false { return "auth_expired" }
        if let phase = observed.health_phase, !phase.isEmpty { return phase }
        switch observed.runtime_state {
        case "auth_expired": return "auth_expired"
        case "error": return "paused_error"
        case "starting": return "starting"
        default: return "healthy"
        }
    }

    var stateTitle: String {
        switch resolvedHealthPhase {
        case "disabled": return L("已停用", "Disabled")
        case "reconnecting": return L("网络重连中", "Reconnecting")
        case "auth_expired": return L("需重新授权", "Reauth required")
        case "paused_error": return L("已暂停 · 需处理", "Paused · action needed")
        case "starting": return L("启动中", "Starting")
        default: return L("运行中", "Running")
        }
    }

    var stateTone: CrewdenIconTone {
        switch resolvedHealthPhase {
        case "disabled": return .neutral
        case "healthy": return .success
        case "paused_error": return .danger
        default: return .warm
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
                                .background(item.delivery_mode == "immediate_wake" ? NanoTheme.softAccent : Color.secondary.opacity(0.14), in: Capsule())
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
                        Text(L("直接告诉助手想关注什么，或在网页端/桌面端完成首次 Gmail 授权与 Webhook 创建。", "Tell your assistant what to watch in chat, or complete first-time Gmail OAuth / Webhook setup on Web or Desktop."))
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
            Text(L("iOS 端支持查看真实状态与覆盖进度、最近事件、启停、重试与删除。首次 Gmail 授权、Webhook 一次性令牌展示及本地监听配置请在网页端或桌面端完成。", "On iOS you can inspect health status, coverage progress, recent events, toggle, retry, and delete sources. Complete first-time Gmail OAuth, Webhook tokens, and local plugin editing on Web or Desktop."))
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
        let phase = source.resolvedHealthPhase
        let coveredAt = source.observed.covered_through ?? source.observed.last_success_at ?? source.observed.last_activity_at

        HStack(spacing: 10) {
            CrewdenStatusPill(text: source.stateTitle, tone: source.stateTone)
            Spacer()
            Toggle(
                "",
                isOn: Binding(
                    get: { source.enabled },
                    set: { _ in Task { await toggle(source) } }
                )
            )
            .labelsHidden()
            .tint(NanoTheme.toggleOn)
            .disabled(busy || !nodeOnline)

            Menu {
                if source.enabled && source.source_type != "webhook" {
                    Button {
                        Task { await retry(source) }
                    } label: {
                        Label(L("立即重试", "Retry now"), systemImage: "arrow.clockwise")
                    }
                }
                Button(role: .destructive) {
                    deleting = source
                } label: {
                    Label(L("删除事件源", "Delete"), systemImage: "trash")
                }
            } label: {
                Image(systemName: "ellipsis.circle")
                    .font(.body)
                    .foregroundStyle(NanoTheme.muted)
                    .frame(width: 32, height: 32)
                    .contentShape(Rectangle())
            }
            .disabled(busy || !nodeOnline)
            .accessibilityLabel(L("更多操作", "More actions"))
        }
        .padding(.horizontal, 14).padding(.vertical, 10)

        if let coveredAt {
            CrewdenDivider()
            HStack {
                Text(L("已覆盖至", "Covered through")).font(.subheadline).foregroundStyle(NanoTheme.muted)
                Spacer()
                NanoDateTime(value: coveredAt).font(.caption)
            }
            .padding(.horizontal, 14).padding(.vertical, 9)
        } else if phase == "starting" {
            CrewdenDivider()
            Text(L("等待首次检查成功…", "Waiting for first successful check…"))
                .font(.caption).foregroundStyle(NanoTheme.muted)
                .padding(.horizontal, 14).padding(.vertical, 9)
        }

        if let gap = source.observed.coverage_gap {
            CrewdenDivider()
            HStack(spacing: 6) {
                Image(systemName: "exclamationmark.triangle.fill").font(.caption).foregroundStyle(.orange)
                Text(L("期间存在断档：", "Coverage gap: "))
                    .font(.caption).foregroundStyle(.orange)
                NanoDateTime(value: gap.from).font(.caption2).foregroundStyle(.orange)
                Text("–").font(.caption2).foregroundStyle(.orange)
                NanoDateTime(value: gap.to).font(.caption2).foregroundStyle(.orange)
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
        }

        if let endpoint = source.webhook_endpoint {
            CrewdenDivider()
            CrewdenKeyValueRow(label: L("推送地址", "Webhook URL"), value: endpoint, monospaced: true, selectable: true)
        }
        if let email = source.config?["account_email"]?.stringValue, !email.isEmpty {
            CrewdenDivider()
            CrewdenKeyValueRow(label: L("绑定邮箱", "Account"), value: email)
        }

        if phase == "reconnecting" {
            CrewdenDivider()
            Text(L("网络波动，后台静默重连中，恢复后自动继续。", "Transient network issue. Reconnecting quietly in the background."))
                .font(.caption).foregroundStyle(.orange).padding(14)
        } else if phase == "auth_expired" {
            CrewdenDivider()
            Text(L("授权已过期，监听已暂停。请前往网页端或桌面端重新完成授权。", "Authorization expired. Re-authorize on Web or Desktop to resume."))
                .font(.caption).foregroundStyle(.orange).padding(14)
        } else if phase == "paused_error" {
            CrewdenDivider()
            VStack(alignment: .leading, spacing: 8) {
                Text(L("连续出错已暂停重试，可立即重试或在网页端/桌面端查看详情。", "Paused after repeated errors. Retry now or inspect diagnostics on Web or Desktop."))
                    .font(.caption).foregroundStyle(.red)
                if let msg = source.observed.error_message, !msg.isEmpty {
                    DisclosureGroup(L("查看诊断详情", "View diagnostics")) {
                        Text(msg)
                            .font(.caption2)
                            .foregroundStyle(NanoTheme.muted)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.top, 4)
                    }
                    .font(.caption2.weight(.medium))
                }
                Button(L("立即重试", "Retry now")) {
                    Task { await retry(source) }
                }
                .buttonStyle(.crewdenSecondary)
                .disabled(busy || !nodeOnline)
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
