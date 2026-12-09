import SwiftUI
import Charts

struct AgentSkillsView: View {
    let client: IMClient; let agentID: String; let canManage: Bool; let global: Bool; let onOpenChat: @MainActor (String) -> Void
    @State private var read: AgentSettingsRead<AgentSkillUsage>?
    private var usage: AgentSkillUsage? { read?.data }
    @State private var error: String?
    @State private var view = "list"
    @State private var showArchived = false
    @State private var source = "all"
    var body: some View {
        CrewdenFormPage {
            CrewdenFeedbackBanner(error: error, retryTitle: L("重试", "Retry")) {
                Task { await load() }
            }
            if let read, read.source != "current" {
                CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                    AgentSettingsNotice(read: read)
                }
            }
            if let usage {
                if !usage.node_online {
                    CrewdenSection {
                        CrewdenRow(
                            L("节点离线", "Node offline"),
                            subtitle: L("使用统计暂不可用。", "Usage statistics are unavailable."),
                            symbol: "wifi.slash",
                            tone: .warm
                        )
                    }
                }
                CrewdenSegmentControl(
                    options: [
                        CrewdenSegmentOption(value: "list", title: L("列表", "List")),
                        CrewdenSegmentOption(value: "agent", title: "Agent"),
                        CrewdenSegmentOption(value: "health", title: L("健康度", "Health")),
                    ],
                    selection: $view
                )
                if view == "list" {
                    let sources = Array(Set(usage.skills.map(\.source))).sorted()
                    let filtered = usage.skills.filter { (showArchived || $0.state != "archived") && (source == "all" || $0.source == source) }
                    CrewdenSection(L("筛选", "Filter")) {
                        Menu {
                            Picker(L("来源", "Source"), selection: $source) {
                                Text(L("全部", "All")).tag("all")
                                ForEach(sources, id: \.self) { Text(sourceName($0)).tag($0) }
                            }
                        } label: {
                            CrewdenRow(L("来源", "Source"), subtitle: source == "all" ? L("全部", "All") : sourceName(source), symbol: "line.3.horizontal.decrease.circle", tone: .neutral) {
                                Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                            }
                        }
                        .buttonStyle(.plain)
                        CrewdenDivider()
                        CrewdenToggleRow(title: L("显示已归档", "Show archived"), isOn: $showArchived)
                    }
                    if !filtered.isEmpty {
                        CrewdenSection(L("技能列表", "Skills"), trailing: "\(filtered.count)") {
                            ForEach(Array(filtered.enumerated()), id: \.element.id) { index, skill in
                                if index > 0 { CrewdenDivider() }
                                skillRow(skill)
                            }
                        }
                    }
                } else if view == "agent" {
                    CrewdenSection(L("最近 30 天（UTC）", "Last 30 days (UTC)")) {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(usage.period_start + " — " + usage.period_end).font(.caption.weight(.medium))
                            Text(statisticsLabel(usage.statistics_since)).font(.caption).foregroundStyle(NanoTheme.muted)
                            AgentUsageChart(days: usage.days(values: usage.heatmap_data, since: usage.statistics_since))
                                .padding(.top, 4)
                        }
                        .padding(14)
                        CrewdenDivider()
                        CrewdenKeyValueRow(label: L("新累计调用", "Total new calls"), value: String(usage.totalCalls))
                        CrewdenDivider()
                        CrewdenKeyValueRow(label: L("最近 30 天调用", "Calls in last 30 days"), value: String(usage.periodCalls))
                    }
                    let autoSkills = usage.skills.filter { ["F3", "F4"].contains($0.source) }
                    if !autoSkills.isEmpty {
                        CrewdenSection(L("自动 Skills", "Automated Skills"), trailing: "\(autoSkills.count)") {
                            ForEach(Array(autoSkills.enumerated()), id: \.element.id) { index, skill in
                                if index > 0 { CrewdenDivider() }
                                skillRow(skill)
                            }
                        }
                    }
                } else {
                    CrewdenSection(L("自动 Skills 健康度", "Automated Skill health")) {
                        CrewdenKeyValueRow(label: L("累计创建", "Created"), value: String(usage.health.created_auto_total))
                        CrewdenDivider()
                        CrewdenKeyValueRow(label: L("仍活跃", "Still active"), value: String(usage.health.active_auto_total))
                        CrewdenDivider()
                        CrewdenKeyValueRow(label: L("至少使用一次", "Used at least once"), value: String(usage.health.used_auto_total))
                        CrewdenDivider()
                        CrewdenKeyValueRow(
                            label: L("创建后使用比例", "Used / created"),
                            value: usage.health.created_auto_total > 0 ? "\(usage.health.used_auto_total) / \(usage.health.created_auto_total)" : L("暂无数据", "No data")
                        )
                    }
                    let autoSkills = usage.skills.filter { ["F3", "F4"].contains($0.source) }
                    if !autoSkills.isEmpty {
                        CrewdenSection(L("自动 Skills", "Automated Skills"), trailing: "\(autoSkills.count)") {
                            ForEach(Array(autoSkills.enumerated()), id: \.element.id) { index, skill in
                                if index > 0 { CrewdenDivider() }
                                skillRow(skill)
                            }
                        }
                    }
                }
                if usage.skills.isEmpty && usage.node_online {
                    CrewdenSection(contentPadding: EdgeInsets(top: 18, leading: 16, bottom: 18, trailing: 16)) {
                        VStack(spacing: 8) {
                            CrewdenIconBadge(symbol: "sparkles", tone: .brand, size: 40)
                            Text(L("暂无 Skill 使用记录", "No Skill usage records"))
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(NanoTheme.muted)
                        }
                        .frame(maxWidth: .infinity)
                    }
                }
            } else if read == nil && error == nil {
                CrewdenLoadingCard(title: L("正在加载使用统计…", "Loading usage statistics…"))
            }
        }
        .navigationTitle(L("Skills 使用情况", "Skill usage")).navigationBarTitleDisplayMode(.inline).toolbar(.hidden, for: .tabBar)
        .task { await load() }.refreshable { await load() }
    }
    @ViewBuilder private func skillRow(_ skill: AgentSkillUsage.Skill) -> some View {
        DisclosureGroup {
            VStack(alignment: .leading, spacing: 8) {
                CrewdenKeyValueRow(label: L("来源", "Source"), value: sourceName(skill.source))
                CrewdenDivider()
                CrewdenKeyValueRow(label: L("状态", "State"), value: skill.state)
                CrewdenDivider()
                CrewdenKeyValueRow(label: L("使用次数", "Uses"), value: String(skill.use_count))
                CrewdenDivider()
                CrewdenKeyValueRow(label: L("最近使用", "Last used"), value: skill.last_used_at ?? L("未使用", "Never"))
                if let date = skill.created_at {
                    CrewdenDivider()
                    CrewdenKeyValueRow(label: L("创建时间", "Created"), value: date)
                }
                if let date = skill.archived_at {
                    CrewdenDivider()
                    CrewdenKeyValueRow(label: L("归档时间", "Archived"), value: date)
                }
                Text(statisticsLabel(skill.statistics_since)).font(.caption).foregroundStyle(NanoTheme.muted).padding(.horizontal, 14)
                if let error = skill.archive_error, !error.isEmpty {
                    CrewdenFeedbackBanner(error: error).padding(.horizontal, 14)
                }
                if let usage {
                    AgentUsageChart(days: usage.days(values: skill.trend_buckets, since: skill.statistics_since))
                        .padding(.horizontal, 14)
                }
                ForEach(Array(skill.session_refs.enumerated()), id: \.offset) { _, reference in
                    VStack(alignment: .leading, spacing: 4) {
                        if let session = reference.session_id {
                            Text(L("会话：", "Session: ") + session).font(.caption).textSelection(.enabled)
                            if global {
                                NavigationLink {
                                    AgentWorkView(client: client, agentID: agentID, canManage: canManage, onOpenChat: onOpenChat, sessionID: session)
                                } label: {
                                    Label(L("查看关联工作记录", "View related Work"), systemImage: "arrow.right.circle")
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(NanoTheme.accent)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        if let call = reference.tool_call_id { Text(L("工具调用：", "Tool call: ") + call).font(.caption2).foregroundStyle(NanoTheme.muted).textSelection(.enabled) }
                        if let time = reference.timestamp { Text(time).font(.caption2).foregroundStyle(NanoTheme.muted) }
                    }
                    .padding(.horizontal, 14)
                }
                if !skill.recent_call_keys.isEmpty {
                    DisclosureGroup(L("最近调用标识", "Recent call keys")) {
                        VStack(alignment: .leading, spacing: 4) {
                            ForEach(skill.recent_call_keys, id: \.self) { Text($0).font(.caption2.monospaced()).textSelection(.enabled) }
                        }.padding(.top, 4)
                    }
                    .font(.caption.weight(.medium))
                    .padding(.horizontal, 14)
                }
            }
            .padding(.bottom, 10)
        } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(skill.name).font(.subheadline.weight(.semibold)).foregroundStyle(NanoTheme.ink)
                Text("\(sourceName(skill.source)) · \(skill.state) · \(skill.use_count)")
                    .font(.caption).foregroundStyle(NanoTheme.muted)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }
    private func sourceName(_ source: String) -> String {
        switch source { case "F1": return L("用户创建", "User created"); case "F2": return L("历史会话蒸馏", "Conversation distilled"); case "F3": return L("自动创建", "Automatically created"); case "F4": return L("自动批量优化", "Automatically optimized"); default: return source == "unknown" ? L("未知来源", "Unknown source") : source }
    }
    private func statisticsLabel(_ since: String?) -> String {
        since.map { L("新统计始于 ", "Statistics since ") + String($0.prefix(10)) + " (UTC)" } ?? L("尚无新调用", "No new calls yet")
    }
    private func load() async {
        do { read = try await client.get(agentPath(agentID) + "/settings/sections/usage"); error = nil } catch { self.error = agentError(error); if let api = error as? APIError, [401, 403, 404].contains(api.status) { read = nil } }
    }
}

struct AgentUsageChart: View {
    let days: [AgentSkillUsage.Day]
    var body: some View {
        if days.isEmpty { Text(L("尚无新调用", "No new calls yet")).font(.caption).foregroundStyle(NanoTheme.muted) }
        else {
            Chart(days) { day in
                BarMark(x: .value(L("日期（UTC）", "Date (UTC)"), day.date), y: .value(L("调用次数", "Calls"), day.count))
                    .foregroundStyle(NanoTheme.accent)
                    .cornerRadius(3)
            }.frame(height: 120).accessibilityLabel(L("最近 30 天使用趋势（UTC），仅含统计起点之后的日期", "Last 30 days (UTC), only dates since statistics began"))
        }
    }
}

struct AgentCronView: View {
    let client: IMClient; let agentID: String
    @State private var read: AgentSettingsRead<[AgentCronJob]>?
    private var jobs: [AgentCronJob] { (read?.data ?? []).filter { ScheduleDisplay.isVisible(status: $0.status) } }
    @State private var error: String?
    @State private var loaded = false
    @State private var deleting: AgentCronJob?
    @State private var busy = false
    var body: some View {
        CrewdenFormPage {
            CrewdenFeedbackBanner(error: error, retryTitle: L("重试", "Retry")) {
                Task { await load() }
            }
            if !loaded {
                CrewdenLoadingCard(title: L("正在加载定时任务…", "Loading scheduled jobs…"))
            }
            if let read, read.source != "current" {
                CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                    AgentSettingsNotice(read: read)
                }
            }
            if !jobs.isEmpty {
                CrewdenSection(L("定时任务", "Scheduled jobs"), trailing: "\(jobs.count)") {
                    ForEach(Array(jobs.enumerated()), id: \.element.id) { index, job in
                        let formatted = ScheduleDisplay.format(schedule: job.schedule)
                        let paused = !ScheduleDisplay.showsNextRun(status: job.status)
                        if index > 0 { CrewdenDivider() }
                        DisclosureGroup {
                            VStack(alignment: .leading, spacing: 8) {
                                Text(job.instruction)
                                    .font(.caption)
                                    .foregroundStyle(NanoTheme.ink)
                                    .textSelection(.enabled)
                                    .padding(10)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                CrewdenKeyValueRow(label: L("周期", "Recurrence"), value: formatted.rule)
                                CrewdenDivider()
                                if paused {
                                    CrewdenKeyValueRow(label: L("状态", "Status"), value: L("已暂停（恢复后继续）", "Paused (resumes when reactivated)"))
                                } else {
                                    CrewdenKeyValueRow(label: L("下次执行", "Next run"), value: formatted.next)
                                }
                                if let rawRule = formatted.rawRule {
                                    CrewdenDivider()
                                    CrewdenKeyValueRow(label: L("原始规则", "Raw rule"), value: rawRule, monospaced: true, selectable: true)
                                }
                                CrewdenDivider()
                                CrewdenKeyValueRow(label: "ID", value: job.id, monospaced: true, selectable: true)
                                Button(L("删除此任务", "Delete this job"), role: .destructive) { deleting = job }
                                    .buttonStyle(.crewdenDestructiveFull)
                                    .disabled(busy || error != nil || read?.source != "current")
                                    .padding(.top, 4)
                            }
                            .padding(.top, 8)
                        } label: {
                            HStack(alignment: .top, spacing: 8) {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(job.name).font(.subheadline.weight(.semibold)).foregroundStyle(NanoTheme.ink)
                                    Text(ScheduleDisplay.rowSubtitle(schedule: job.schedule, status: job.status))
                                        .font(.caption)
                                        .foregroundStyle(NanoTheme.muted)
                                        .multilineTextAlignment(.leading)
                                }
                                Spacer(minLength: 8)
                                CrewdenStatusPill(
                                    text: paused ? L("已暂停", "Paused") : L("运行中", "Active"),
                                    tone: paused ? .warm : .success
                                )
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                    }
                }
            }
            if jobs.isEmpty && read?.source == "current" {
                CrewdenSection(contentPadding: EdgeInsets(top: 18, leading: 16, bottom: 18, trailing: 16)) {
                    VStack(spacing: 8) {
                        CrewdenIconBadge(symbol: "calendar.badge.clock", tone: .brand, size: 40)
                        Text(L("暂无定时任务", "No scheduled jobs")).font(.subheadline.weight(.medium))
                        Text(L("此页仅查看和删除现有任务；通过 Agent 对话安排任务。", "View and delete existing jobs here. Arrange jobs through the Agent conversation."))
                            .font(.caption).foregroundStyle(NanoTheme.muted).multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                }
            } else {
                Text(L("此页仅查看和删除现有任务；通过 Agent 对话安排任务。", "View and delete existing jobs here. Arrange jobs through the Agent conversation."))
                    .font(.caption).foregroundStyle(NanoTheme.muted).padding(.horizontal, 4)
            }
        }
        .navigationTitle(L("定时任务", "Scheduled jobs")).navigationBarTitleDisplayMode(.inline).toolbar(.hidden, for: .tabBar)
        .task { await load() }.refreshable { await load() }
        .confirmationDialog(L("确认删除所选定时任务？", "Delete the selected scheduled job?"), isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible) {
            if let deleting { Button(deleting.name, role: .destructive) { Task { await remove(deleting) } } }
        }
    }
    private func load() async {
        do {
            read = try await client.get(agentPath(agentID) + "/settings/sections/cron")
            loaded = true; error = nil
        } catch {
            if let api = error as? APIError, [401, 403, 404].contains(api.status) { read = nil }
            self.error = agentError(error); loaded = true
        }
    }
    private func remove(_ job: AgentCronJob) async {
        busy = true; defer { busy = false }
        do { let _: EmptyResponse = try await client.delete(agentPath(agentID) + "/cron/jobs/" + agentSegment(job.id)); deleting = nil; await load() }
        catch { self.error = agentError(error) }
    }
}
