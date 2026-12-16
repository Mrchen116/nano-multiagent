import SwiftUI

/// Let the host row lay out these buttons alongside its other actions.
struct TaskProposalButtons: View {
    enum Placement { case chat, stage, desk }

    let placement: Placement
    let prereqBlocked: Bool
    let busy: Bool
    let approve: () -> Void
    let stash: () -> Void
    let close: () -> Void

    static func approveTitle(blocked: Bool) -> String {
        blocked ? L("批准立项", "Approve to queue") : L("批准开工", "Approve & start")
    }

    private var verticalInset: CGFloat { placement == .chat ? 5 : 6 }

    var body: some View {
        Button(action: approve) {
            Text(Self.approveTitle(blocked: prereqBlocked))
                .font(.caption.weight(.bold))
                .foregroundStyle(NanoTheme.accentForeground)
                .padding(.horizontal, placement == .chat ? 11 : 12)
                .padding(.vertical, verticalInset)
                .background(NanoTheme.accent, in: Capsule())
                .opacity(busy ? 0.45 : 1)
        }
        .buttonStyle(.plain)
        .disabled(busy)

        Button(action: stash) { stashLabel.opacity(busy ? 0.45 : 1) }
            .buttonStyle(.plain)
            .disabled(busy)

        Button(action: close) {
            Text(L("关闭", "Close"))
                .font(.caption.weight(.semibold))
                .foregroundStyle(NanoTheme.muted)
                .padding(.horizontal, placement == .desk ? 10 : 8)
                .padding(.vertical, verticalInset)
                .frame(minHeight: 30)
                .contentShape(Rectangle())
                .opacity(busy ? 0.45 : 1)
        }
        .buttonStyle(.plain)
        .disabled(busy)
    }

    @ViewBuilder private var stashLabel: some View {
        let title = Text(L("先存着", "Stash")).font(.caption.weight(.semibold))
        switch placement {
        case .chat:
            title.foregroundStyle(NanoTheme.ink)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(NanoTheme.surface, in: Capsule())
                .overlay { Capsule().stroke(NanoTheme.border, lineWidth: 1) }
        case .stage:
            title.foregroundStyle(NanoTheme.ink)
                .padding(.horizontal, 11)
                .padding(.vertical, 6)
                .background(NanoTheme.canvas, in: Capsule())
        case .desk:
            title.foregroundStyle(NanoTheme.warmText)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(NanoTheme.warmBackground, in: Capsule())
        }
    }
}

struct TaskWaitView: View {
    let wait: TaskWait?
    var waitAskedUser: ActorRef? = nil
    let health: TaskWaitHealth?
    var compact = false
    private var hasTimer: Bool {
        wait?.schedule_id != nil || (wait?.next_check_at?.isEmpty == false) || health != nil
    }
    private var state: String { health?.state ?? (hasTimer ? "unknown" : "none") }
    private var headingText: String {
        switch wait?.effectiveKind {
        case .humanReply:
            let name = waitAskedUser?.taskName ?? L("对方", "the other person")
            return L("等待 \(name) 回复", "Waiting on \(name)")
        case .eventCue:
            return L("触发条件", "Trigger condition")
        case .externalState:
            return L("外部状态", "External state")
        case .scheduled:
            return L("定时跟进", "Scheduled check")
        case nil:
            return wait?.asked_user_id != nil
                ? L("待回复问题", "Awaiting your reply")
                : L("当前等待原因与复查安排", "Waiting reason and follow-up")
        }
    }

    var body: some View {
        let condition = wait?.condition?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let reason = wait?.reason.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        VStack(alignment: .leading, spacing: compact ? 4 : 8) {
            if !compact {
                Text(headingText)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.orange)
            }
            if !condition.isEmpty {
                Text((compact ? L("触发条件：", "Condition: ") : L("触发/解除条件：", "Condition: ")) + condition)
                    .font((compact ? Font.caption : Font.subheadline).weight(.semibold))
                    .foregroundStyle(NanoTheme.warmText)
                    .lineLimit(compact ? 2 : nil)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if condition.isEmpty || reason != condition {
                Text(reason.isEmpty ? L("等待原因暂不可用", "Waiting reason unavailable") : reason)
                    .lineLimit(compact ? 2 : nil)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let expires = wait?.expires_at, !expires.isEmpty {
                HStack(spacing: 4) {
                    Text(L("截至：", "Until: "))
                        .foregroundStyle(NanoTheme.muted)
                    NanoDateTime(value: expires)
                }
            }
            if hasTimer {
                if state == "invalid" {
                    Text(L("安排需要处理：负责人需重新核对并安排跟进。", "Schedule needs attention. The assignee must check and arrange follow-up."))
                        .foregroundStyle(.orange)
                    Text(L("下次检查 · 暂无有效安排", "Next check · No valid schedule"))
                } else {
                    if state != "valid" && (!compact || health != nil) {
                        Text(L("暂无法核实安排，请稍后重试。", "Schedule could not be verified. Check again later."))
                            .foregroundStyle(.orange)
                    }
                    if let nextCheck = wait?.next_check_at, !nextCheck.isEmpty {
                        HStack(spacing: 4) {
                            Text(state == "valid" ? L("下次复查：", "Next check: ") : L("已保存安排：", "Saved check: "))
                                .foregroundStyle(NanoTheme.muted)
                            NanoDateTime(value: nextCheck)
                        }
                    }
                }
                if !compact {
                    Text(L("安排时间不是执行回执；以实际检查结果为准。", "A scheduled time is not an execution receipt. Check the actual outcome."))
                        .font(.footnote).foregroundStyle(NanoTheme.muted)
                }
            }
        }
        .font(compact ? .caption : .subheadline)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(compact ? 0 : 12)
        .background(compact ? Color.clear : Color.orange.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
    }
}

/// Concise waiting metadata line used in focus cards and embedded chat cards.
func taskWaitSummaryLine(wait: TaskWait, askedUser: ActorRef?) -> String {
    let condition = wait.condition?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let reason = wait.reason.trimmingCharacters(in: .whitespacesAndNewlines)
    switch wait.effectiveKind {
    case .humanReply:
        let name = askedUser?.taskName ?? L("对方", "the other person")
        let prefix = L("等待 \(name) 回复", "Waiting on \(name)")
        return reason.isEmpty ? prefix : "\(prefix) · \(reason)"
    case .eventCue:
        let body = condition.isEmpty ? reason : condition
        return body.isEmpty ? L("触发条件", "Trigger condition") : L("触发条件 · ", "Trigger · ") + body
    case .externalState:
        let body = condition.isEmpty ? reason : condition
        return body.isEmpty ? L("外部状态", "External state") : L("外部状态 · ", "External state · ") + body
    case .scheduled, nil:
        return reason.isEmpty ? L("等待中", "Waiting") : reason
    }
}

private struct TaskRuntimeState: Decodable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.tasksRuntime]
    let state: String
}

struct TaskAgentRuntimeView: View {
    let client: IMClient
    let agentID: String
    let graphID: String
    let nodeID: String
    @Environment(\.scenePhase) private var phase
    @State private var state = "unknown"
    var body: some View {
        Text(L("负责人执行状态", "Assignee execution") + " · " + (state == "offline" ? L("节点离线", "Node offline") : state == "unknown" ? L("暂无法核实", "Could not be verified") : agentWorkStatus(state)))
            .font(.footnote).foregroundStyle(NanoTheme.muted)
            .task(id: "\(graphID)/\(nodeID)/\(agentID)/\(phase == .active)") {
                state = "unknown"
                guard phase == .active else { return }
                while !Task.isCancelled {
                    do {
                        let observed: TaskRuntimeState = try await client.get("/im/v1/task-graphs/\(graphID.pathComponent)/runtime", query: IMQuery.tasksRuntime(node_id: nodeID))
                        guard !Task.isCancelled else { return }
                        state = ["running", "idle", "offline"].contains(observed.state) ? observed.state : "unknown"
                    } catch {
                        guard !Task.isCancelled else { return }
                        state = "unknown"
                    }
                    try? await Task.sleep(for: .seconds(3))
                }
            }
    }
}

func taskStatusIcon(_ status: String) -> String {
    guard let known = TaskStatusContract(rawValue: status) else {
        return "circle.dashed"
    }
    switch known {
    case .proposed: return "sparkles"
    case .todo: return "circle"
    case .doing: return "circle.lefthalf.filled"
    case .waiting: return "clock"
    case .inReview: return "eye.circle"
    case .done: return "checkmark.circle.fill"
    case .paused: return "pause.circle"
    case .backlog: return "tray"
    case .closed: return "nosign"
    }
}

struct TaskStatusPalette {
    let background: Color
    let foreground: Color
    let border: Color
    let dot: Color
    let dashed: Bool

    static func forStatus(_ status: String) -> TaskStatusPalette {
        guard let known = TaskStatusContract(rawValue: status) else {
            return .init(background: NanoTheme.canvas, foreground: NanoTheme.muted, border: NanoTheme.muted.opacity(0.4), dot: NanoTheme.muted, dashed: true)
        }
        switch known {
        case .proposed:
            return .init(
                background: NanoTheme.warmBackground,
                foreground: NanoTheme.warmText,
                border: NanoTheme.warmText.opacity(0.32),
                dot: NanoTheme.warmText,
                dashed: false
            )
        case .todo:
            return .init(
                background: NanoTheme.softAccent,
                foreground: NanoTheme.accent,
                border: NanoTheme.accent.opacity(0.28),
                dot: NanoTheme.accent,
                dashed: false
            )
        case .doing:
            return .init(
                background: NanoTheme.successBackground,
                foreground: NanoTheme.successText,
                border: NanoTheme.successText.opacity(0.30),
                dot: NanoTheme.successText,
                dashed: false
            )
        case .waiting:
            return .init(
                background: NanoTheme.warmBackground,
                foreground: NanoTheme.warmText,
                border: NanoTheme.warmText.opacity(0.32),
                dot: NanoTheme.warmText,
                dashed: false
            )
        case .inReview:
            return .init(
                background: NanoTheme.infoBackground,
                foreground: NanoTheme.infoText,
                border: NanoTheme.infoText.opacity(0.30),
                dot: NanoTheme.infoText,
                dashed: false
            )
        case .backlog:
            return .init(
                background: NanoTheme.canvas,
                foreground: NanoTheme.ink,
                border: NanoTheme.muted.opacity(0.45),
                dot: NanoTheme.muted,
                dashed: true
            )
        case .paused:
            return .init(
                background: NanoTheme.canvas,
                foreground: NanoTheme.muted,
                border: NanoTheme.muted.opacity(0.35),
                dot: NanoTheme.muted,
                dashed: false
            )
        case .done:
            return .init(
                background: NanoTheme.successBackground,
                foreground: NanoTheme.successText,
                border: NanoTheme.successText.opacity(0.26),
                dot: NanoTheme.successText,
                dashed: false
            )
        case .closed:
            return .init(
                background: NanoTheme.canvas,
                foreground: NanoTheme.muted,
                border: NanoTheme.border,
                dot: NanoTheme.muted,
                dashed: false
            )
        }
    }
}

/// Strictly displays one of the 9 canonical status words (or unknown fallback); wait reasons and assignees stay outside.
struct TaskStatusBadge: View {
    let status: String
    var body: some View {
        let palette = TaskStatusPalette.forStatus(status)
        Text(taskStatus(status))
            .font(.caption.weight(.bold))
            .foregroundStyle(palette.foreground)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(palette.background, in: RoundedRectangle(cornerRadius: 6))
            .overlay {
                RoundedRectangle(cornerRadius: 6)
                    .strokeBorder(palette.border, style: StrokeStyle(lineWidth: 1, dash: palette.dashed ? [4, 3] : []))
            }
            .fixedSize()
    }
}

struct TaskCrumbPill: View {
    let text: String
    var highlight = false
    var action: (() -> Void)? = nil

    var body: some View {
        if let action {
            Button(action: action) { pill }.buttonStyle(.plain)
        } else {
            pill
        }
    }

    private var pill: some View {
        Text(text)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(highlight ? NanoTheme.accent : NanoTheme.muted)
            .lineLimit(1)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(highlight ? NanoTheme.softAccent : NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 6))
    }
}

struct TaskActorLabel: View {
    let actor: ActorRef?
    var size: CGFloat = 24
    var showKind = false
    var compact = false
    var agentDisplayStatus: AgentDisplayStatusContract? = nil
    var agentAvatarDot: AgentPresenceDot? = nil

    private var resolvedPresence: AgentPresenceDot? {
        guard actor?.type == "agent" else { return nil }
        if let agentAvatarDot { return agentAvatarDot }
        if let agentDisplayStatus { return resolveAgentAvatarDot(agentDisplayStatus) }
        return nil
    }

    var body: some View {
        HStack(spacing: compact ? 5 : 8) {
            if let actor {
                AvatarView(id: .actor(actor), size: size, presence: resolvedPresence)
            } else {
                Image(systemName: "person")
                    .font(.system(size: size * 0.5, weight: .medium))
                    .foregroundStyle(NanoTheme.accent).frame(width: size, height: size)
                    .background(NanoTheme.softAccent, in: RoundedRectangle(cornerRadius: size * 0.3))
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Text(actor?.taskName ?? L("未分配", "Unassigned")).foregroundStyle(NanoTheme.ink)
                    if actor?.type == "agent", agentDisplayStatus == .disabled {
                        CrewdenStatusPill(text: L("已停用", "Disabled"), tone: .neutral)
                    }
                }
                if showKind, let actor {
                    Text(actor.type == "agent" ? "Agent" : L("真人", "Person"))
                        .font(.caption).foregroundStyle(NanoTheme.muted)
                }
            }
            if !showKind, actor?.type == "agent" { Text("Agent").font(.caption).foregroundStyle(NanoTheme.muted) }
        }.font(compact ? .caption : .subheadline).fixedSize(horizontal: false, vertical: true)
    }
}

struct TaskPropertyRow<Content: View>: View {
    let title: String
    @ViewBuilder var content: () -> Content
    var body: some View {
        HStack(alignment: .center, spacing: 16) {
            Text(title).font(.subheadline).foregroundStyle(NanoTheme.muted)
            Spacer(minLength: 8)
            content()
            Image(systemName: "chevron.down").font(.caption).foregroundStyle(NanoTheme.muted)
        }.padding(.vertical, 12).frame(minHeight: 48).contentShape(Rectangle())
    }
}

struct TaskActorPicker: View {
    let actors: [ActorRef]
    let selectedKey: String?
    var allowUnassigned = true
    var context = ""
    let select: (ActorRef?) -> Void
    @State private var query = ""
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if !context.isEmpty { Text(context).font(.subheadline).foregroundStyle(NanoTheme.muted) }
                    NanoSearchField(text: $query, prompt: L("搜索成员", "Search people or agents"))
                    if allowUnassigned && (query.isEmpty || L("未分配", "Unassigned").localizedCaseInsensitiveContains(query)) { row(nil) }
                    let matches = actors.filter { $0.is_stale != true && (query.isEmpty || $0.taskName.localizedCaseInsensitiveContains(query)) }
                    ForEach(matches, id: \.taskKey) { row($0) }
                    if matches.isEmpty && !query.isEmpty { Text(L("没有找到对应成员", "No matching members")).font(.subheadline).foregroundStyle(NanoTheme.muted).frame(maxWidth: .infinity).padding(.vertical, 24) }
                    if allowUnassigned {
                        Divider()
                        Text(L("仅限会话成员。分配不会自动开始工作。", "Conversation members only. Assignment does not start work."))
                            .font(.footnote).foregroundStyle(NanoTheme.muted).padding(.top, 4)
                    }
                }.padding(24)
            }.background(NanoTheme.surface).scrollDismissesKeyboard(.interactively)
                .navigationTitle(L("选择负责人", "Choose assignee")).navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("关闭", "Close"), systemImage: "xmark") { dismiss() }.labelStyle(.iconOnly) } }
        }.presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
    }
    private func row(_ actor: ActorRef?) -> some View {
        Button {
            select(actor); dismiss()
        } label: {
            HStack(spacing: 12) {
                TaskActorLabel(actor: actor, size: 36, showKind: true)
                Spacer(minLength: 8)
                if actor?.taskKey == selectedKey { Image(systemName: "checkmark").foregroundStyle(NanoTheme.accent) }
            }.padding(12).frame(minHeight: 56).frame(maxWidth: .infinity, alignment: .leading)
                .background(actor?.taskKey == selectedKey ? NanoTheme.softAccent : NanoTheme.surface, in: RoundedRectangle(cornerRadius: 12))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityAddTraits(actor?.taskKey == selectedKey ? .isSelected : [])
    }
}

struct TaskStatusPicker: View {
    @Binding var status: String
    var originalStatus: String?
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 6) {
                    ForEach(taskEditableStatuses(originalStatus), id: \.self) { value in
                        Button {
                            status = value; dismiss()
                        } label: {
                            HStack(spacing: 12) {
                                TaskStatusBadge(status: value)
                                Spacer()
                                if status == value { Image(systemName: "checkmark").foregroundStyle(NanoTheme.accent) }
                            }.padding(14).frame(minHeight: 50)
                                .background(status == value ? NanoTheme.softAccent : NanoTheme.surface, in: RoundedRectangle(cornerRadius: 12))
                        }.buttonStyle(.plain).accessibilityAddTraits(status == value ? .isSelected : [])
                    }
                    Text(L("选择后返回编辑，保存时才会生效。", "Your selection takes effect when you save."))
                        .font(.footnote).foregroundStyle(NanoTheme.muted).padding(.top, 14)
                }.padding(24)
            }.background(NanoTheme.surface).navigationTitle(L("任务状态", "Task status")).navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("关闭", "Close"), systemImage: "xmark") { dismiss() }.labelStyle(.iconOnly) } }
        }.presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
    }
}

/// Explains the 9 canonical task statuses, lifecycle flow, and page zones.
struct TaskStatusHelpSheet: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    Text(L("彩色状态框固定只有以下 9 个状态词；等待原因、复查时间与负责人独立显示在状态框旁边。",
                           "Status badges strictly use these 9 canonical words; wait reasons, check times, and assignees appear alongside."))
                        .font(.footnote).foregroundStyle(NanoTheme.muted)

                    VStack(alignment: .leading, spacing: 12) {
                        Text(L("1. 状态流转主线（从想法到完成）", "1. Primary lifecycle (from proposal to done)"))
                            .font(.subheadline.bold())
                        flowRow("proposed", arrow: L("批准 →", "Approve →"), note: L("助手提议 · 未批不执行", "Proposed · never auto-runs"))
                        flowRow("todo", arrow: L("动手 →", "Start →"), note: L("已定要做 · 排队待开工", "Queued and ready"))
                        flowRow("doing", arrow: L("交成果 →", "Submit →"), note: L("你或助手正在推进", "Actively advancing"))
                        flowRow("in_review", arrow: L("确认 →", "Confirm →"), note: L("等你扫一眼验收", "Awaiting confirmation"))
                        flowRow("done", arrow: nil, note: L("彻底搞定", "Completed"))
                    }
                    .padding(14)
                    .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 14))

                    VStack(alignment: .leading, spacing: 10) {
                        Text(L("2. 旁路留存与中途等待", "2. Stashing, waiting, and pausing"))
                            .font(.subheadline.bold())
                        branchRow("backlog", text: L("暂不排期、收进「先存着」免催促，随时可点「提上日程」回待办。", "Saved without reminders; tap Schedule anytime to move to To do."))
                        branchRow("waiting", text: L("卡在外部条件（如跨天定时复查或等你回话拍板）。", "Waiting on a scheduled check or a person's reply."))
                        branchRow("paused", text: L("推进中途被人工暂缓（如 /stop），等待明确恢复。", "Explicitly paused mid-work until resumed."))
                        branchRow("closed", text: L("决定不做，或探索后归档保留负结果的分支。", "Declined or archived exploration branch."))
                    }
                    .padding(14)
                    .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 14))

                    VStack(alignment: .leading, spacing: 10) {
                        Text(L("3. 页面分区说明", "3. Focus desk zones"))
                            .font(.subheadline.bold())
                        zoneRow(title: L("① 顶部候选池（待你拍板 ⇄ 先存着）", "① Top pool (Needs decision ⇄ Stashed)"),
                                badges: ["proposed", "in_review", "backlog", "paused"],
                                detail: L("等拿主意的事项与暂不急做的点子并列一键切换。", "Switch between items needing your call and stashed ideas."))
                        zoneRow(title: L("② 进行中（当前行动主区）", "② Active (Current actions)"),
                                badges: ["doing", "todo", "waiting"],
                                detail: L("已在日程上的具体步骤；长线目标当下正在推进的阶段也会自动出现在这里。", "Active leaf steps, including the current stage of multi-step goals."))
                        zoneRow(title: L("③ 底部折叠（已完结）", "③ Completed history"),
                                badges: ["done", "closed"],
                                detail: L("已完成或关闭的历史事项收在底部，平时不占视线。", "Completed and closed items stay folded at the bottom."))
                    }
                    .padding(14)
                    .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 14))
                }
                .padding(20)
            }
            .background(NanoTheme.surface)
            .navigationTitle(L("状态与分区说明", "Statuses & zones"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L("关闭", "Close")) { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private func flowRow(_ status: String, arrow: String?, note: String) -> some View {
        HStack(spacing: 10) {
            TaskStatusBadge(status: status)
            Text(note).font(.caption).foregroundStyle(NanoTheme.muted)
            Spacer()
            if let arrow {
                Text(arrow).font(.caption2.weight(.semibold)).foregroundStyle(NanoTheme.accent)
            }
        }
    }

    private func branchRow(_ status: String, text: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            TaskStatusBadge(status: status)
            Text(text).font(.caption).foregroundStyle(NanoTheme.muted).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func zoneRow(title: String, badges: [String], detail: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.caption.bold()).foregroundStyle(NanoTheme.ink)
            HStack(spacing: 6) {
                ForEach(badges, id: \.self) { TaskStatusBadge(status: $0) }
            }
            Text(detail).font(.caption).foregroundStyle(NanoTheme.muted)
        }
    }
}

struct TaskConflictView: View {
    let conflict: TaskConflict
    let confirm: (TaskDraft) -> Void
    @State private var choices: [TaskEditField: Bool] = [:]
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                Label(L("这项任务有新的修改", "This task has new changes"), systemImage: "arrow.triangle.branch")
                    .font(.subheadline).foregroundStyle(NanoTheme.accent)
                Text(conflict.fields.isEmpty ? L("更新已合并，等待确认", "Updates merged, ready to confirm") : L("确认本次保存的内容", "Choose what to save"))
                    .font(.title2.bold())
                Text(L("你的编辑已保留。确认后才会保存。", "Your edits are retained. Nothing is saved until you confirm."))
                    .foregroundStyle(NanoTheme.muted)
                ForEach(conflict.fields) { field in
                    VStack(alignment: .leading, spacing: 10) {
                        Text(field.label).font(.subheadline.weight(.semibold)).foregroundStyle(NanoTheme.muted)
                        choice(field, mine: true)
                        choice(field, mine: false)
                    }
                }
                if !conflict.retained.isEmpty {
                    summary(L("保留你的修改", "Keeping your changes"), fields: conflict.retained, draft: conflict.mine)
                }
                if !conflict.adopted.isEmpty {
                    summary(L("同时采用最新内容", "Including the latest changes"), fields: conflict.adopted, draft: conflict.latest)
                }
            }.padding(24)
        }.background(NanoTheme.surface).navigationTitle(L("确认更新", "Review changes")).navigationBarTitleDisplayMode(.inline)
            .safeAreaInset(edge: .bottom) {
                Button { if let draft = conflict.resolved(keepingMine: choices) { confirm(draft) } } label: {
                    Text(L("确认并保存", "Confirm and save")).font(.headline).frame(maxWidth: .infinity).padding(.vertical, 10)
                }.buttonStyle(.borderedProminent).disabled(conflict.resolved(keepingMine: choices) == nil).padding(20).background(NanoTheme.surface)
            }
    }
    private func choice(_ field: TaskEditField, mine: Bool) -> some View {
        Button { choices[field] = mine } label: {
            VStack(alignment: .leading, spacing: 10) {
                Label(mine ? L("我的修改", "My changes") : L("最新内容", "Latest content"), systemImage: choices[field] == mine ? "checkmark.circle.fill" : "circle")
                    .font(.subheadline.weight(.semibold)).foregroundStyle(NanoTheme.accent)
                Text(field.display(in: mine ? conflict.mine : conflict.latest)).foregroundStyle(NanoTheme.ink).textSelection(.enabled)
            }.padding(16).frame(maxWidth: .infinity, alignment: .leading)
                .background(choices[field] == mine ? NanoTheme.softAccent : NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityAddTraits(choices[field] == mine ? .isSelected : [])
    }
    private func summary(_ title: String, fields: [TaskEditField], draft: TaskDraft) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Divider()
            Text(title).font(.headline)
            ForEach(fields) { field in
                VStack(alignment: .leading, spacing: 4) {
                    Text(field.label).font(.caption).foregroundStyle(NanoTheme.muted)
                    Text(field.display(in: draft)).textSelection(.enabled)
                }
            }
        }
    }
}
