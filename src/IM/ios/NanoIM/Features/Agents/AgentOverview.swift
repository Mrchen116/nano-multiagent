import SwiftUI

struct AgentSignatureLine: View {
    let text: String
    @State private var expanded = false
    @State private var fullHeight: CGFloat = 0
    @State private var compactHeight: CGFloat = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(text)
                .lineLimit(expanded ? nil : 2)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background {
                    Text(text).lineLimit(nil).fixedSize(horizontal: false, vertical: true).hidden()
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { fullHeight = $0 }
                }
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                    if !expanded { compactHeight = height }
                }
            if expanded || fullHeight > compactHeight + 1 {
                Button(expanded ? L("收起", "Show less") : L("展开", "Show more")) { expanded.toggle() }
                    .font(.footnote.weight(.medium)).foregroundStyle(NanoTheme.accent)
            }
        }
        .font(.subheadline).foregroundStyle(NanoTheme.muted)
    }
}

struct AgentOverviewActivity: View {
    let client: IMClient
    let agentID: String
    let owned: Bool
    let name: String
    let onOpenChat: @MainActor (String) -> Void
    @State private var activity: AgentActivityPage?
    @State private var failed = false

    private var headline: String {
        if failed { return L("暂时无法更新近况", "Could not refresh activity") }
        guard let activity else { return L("正在查看近况…", "Checking activity…") }
        if activity.displayStatus != .online {
            return AgentActivityPresentation.headline(for: activity, inOverview: true)
        }
        if activity.main_execution == "idle" && !activity.confirmedChildren {
            return L("协作进度暂未确认", "Delegated work status is unavailable")
        }
        return AgentActivityPresentation.headline(for: activity, inOverview: true)
    }

    private var rowTone: CrewdenIconTone {
        guard let status = activity?.displayStatus else { return .brand }
        switch status {
        case .online: return .brand
        case .degraded: return .warm
        case .offline, .stopping, .disabled, .deleted: return .neutral
        }
    }

    var body: some View {
        CrewdenSection {
            NavigationLink {
                AgentWorkView(client: client, agentID: agentID, canManage: owned, onOpenChat: onOpenChat, displayName: name)
            } label: {
                CrewdenRow(L("工作", "Work"), subtitle: headline, symbol: "clock.arrow.circlepath", tone: rowTone) {
                    Image(systemName: "chevron.right").font(.caption)
                }
            }.buttonStyle(.plain).accessibilityLabel(L("工作记录", "Work records")).accessibilityValue(headline)
        }
        .workRefresh(client: client, agentID: agentID, every: 15) {
            do {
                let current: AgentActivityPage = try await client.get(agentPath(agentID) + "/work/activity")
                guard !Task.isCancelled else { return }
                activity = current
                failed = false
            } catch {
                guard !Task.isCancelled else { return }
                activity = nil
                failed = true
            }
        }
    }
}

struct AgentOverviewPlans: View {
    let client: IMClient
    let agentID: String
    @State private var read: AgentSettingsRead<[AgentCronJob]>?
    @State private var error: String?
    @State private var retry = 0

    var body: some View {
        CrewdenSection(L("当前计划", "Current plans"), contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
            VStack(alignment: .leading, spacing: 8) {
                if let error {
                    CrewdenFeedbackBanner(error: error, retryTitle: L("重试", "Retry")) { retry += 1 }
                } else if let read {
                    if read.source != "current" { AgentSettingsNotice(read: read) }
                    if let data = read.data {
                        let jobs = data.filter { ScheduleDisplay.isVisible(status: $0.status) }
                        if jobs.isEmpty && read.source == "current" {
                            Label(L("暂无定时任务", "No scheduled jobs"), systemImage: "calendar")
                                .foregroundStyle(NanoTheme.muted)
                        }
                        ForEach(jobs.prefix(3)) { job in
                            VStack(alignment: .leading, spacing: 3) {
                                Text(job.name).fontWeight(.medium)
                                let timing = ScheduleDisplay.rowSubtitle(schedule: job.schedule, status: job.status)
                                Text(job.status == "paused" ? L("已暂停 · ", "Paused · ") + timing : timing)
                                    .font(.caption).foregroundStyle(NanoTheme.muted)
                            }
                        }
                        if jobs.count > 3 {
                            Text(L("在自动化中查看全部 \(jobs.count) 项计划", "See all \(jobs.count) plans in Automation"))
                                .font(.caption).foregroundStyle(NanoTheme.muted)
                        }
                    }
                } else { ProgressView() }
            }.font(.subheadline)
        }
        .task(id: retry) {
            error = nil
            do {
                let result: AgentSettingsRead<[AgentCronJob]> = try await client.get(agentPath(agentID) + "/settings/sections/cron")
                guard !Task.isCancelled else { return }
                read = result
            } catch {
                guard !Task.isCancelled else { return }
                read = nil
                self.error = agentError(error)
            }
        }
    }
}

/// Authoritative PA guardrail status card rendered on iOS PA Overview directly below Work activity.
struct AgentOverviewGuardrail: View {
    let client: IMClient
    let agentID: String
    @Environment(\.teamDiscoveryEnabled) private var teamDiscoveryEnabled
    @State private var snapshot: AgentConfigSnapshot?

    private var effectiveGuardrail: GuardrailStatus? {
        snapshot?.live_capabilities?.guardrail
            ?? snapshot?.live_models?.guardrail
            ?? GuardrailStatus.decode(from: snapshot?.display.data?["guardrail"])
    }

    var body: some View {
        Group {
            if teamDiscoveryEnabled, let snapshot {
                let runtime = snapshot.config.main_runtime ?? "dsh"
                let isDsh = runtime == "dsh"
                let offline = snapshot.node?.state == "offline"
                let guardrail = effectiveGuardrail
                if isDsh {
                    let effective = guardrail ?? GuardrailStatus(enabled: true, source: "default_model", model: nil, model_display_name: L("跟随助手模型", "Follows assistant model"))
                    PersonalAssistantPrivacyNote(
                        notice: .team,
                        isCreating: false,
                        compact: true,
                        guardrail: effective,
                        offline: offline,
                        client: client,
                        nodeID: snapshot.config.node_id
                    )
                } else {
                    PersonalAssistantPrivacyNote(
                        notice: snapshot.config.collaboration_scope == "owner_only" ? .privateForwarding : .team,
                        isCreating: false,
                        compact: true,
                        guardrail: guardrail,
                        offline: offline,
                        client: client,
                        nodeID: snapshot.config.node_id
                    )
                }
            }
        }
        .task(id: agentID) {
            snapshot = try? await client.get(agentPath(agentID) + "/settings", query: IMQuery.controlSettings(view: "saved"))
        }
    }
}
