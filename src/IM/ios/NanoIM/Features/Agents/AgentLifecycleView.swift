import SwiftUI

enum AgentLifecycleAction { case disable, enable, retry }

struct AgentLifecycleSnapshot: Decodable, Sendable {
    var agent_id: String
    var desired: String
    var revision: Int
    var applied_revision: Int
    var observed: String
    var error_code: String?
    var error_detail: String?

    var desiredContract: AgentLifecycleDesiredContract? { AgentLifecycleDesiredContract(rawValue: desired) }
    var observedContract: AgentLifecycleObservedContract? { AgentLifecycleObservedContract(rawValue: observed) }

    var canEnable: Bool {
        guard let d = desiredContract, let o = observedContract else { return false }
        let isDesiredDisabled: Bool = {
            switch d {
            case .disabled: return true
            case .enabled: return false
            }
        }()
        let isObservedDisabled: Bool = {
            switch o {
            case .disabled: return true
            case .enabling, .enabled, .stopping, .stopUnconfirmed: return false
            }
        }()
        return isDesiredDisabled && isObservedDisabled && applied_revision == revision
    }
    var action: AgentLifecycleAction? {
        if let d = desiredContract {
            switch d {
            case .enabled: return .disable
            case .disabled: break
            }
        }
        if let o = observedContract {
            switch o {
            case .stopUnconfirmed: return .retry
            case .enabling, .enabled, .stopping, .disabled: break
            }
        }
        return canEnable ? .enable : nil
    }
    func disablingFeedback(online: Bool) -> String? {
        guard desiredContract == .disabled, !canEnable else { return nil }
        if !online { return L("电脑离线，联网后会继续停用。", "The computer is offline. Disabling will continue when it reconnects.") }
        if error_code == "node_upgrade_required" { return L("请更新电脑上的 Crewden 后再停用。", "Update Crewden on the computer to finish disabling.") }
        guard let o = observedContract else { return nil }
        switch o {
        case .stopUnconfirmed: return L("停用还没完成。", "Disabling did not finish.")
        case .enabling, .enabled, .stopping, .disabled: return nil
        }
    }
}
struct AgentLifecycleChange: Encodable, Sendable {
    let enabled: Bool
    let request_id: String
    let expected_revision: Int
}

struct AgentLifecycleChatNotice: View {
    let client: IMClient
    let agent: ActorRef
    @Environment(\.scenePhase) private var phase
    @State private var state: AgentLifecycleSnapshot?
    var body: some View {
        VStack(spacing: 0) {
            if agent.is_deleted == true {
                Text("\(agent.display_name ?? agent.id) · \(L("Agent 已删除", "Agent deleted"))")
                    .font(.caption.weight(.semibold)).frame(maxWidth: .infinity, alignment: .leading).padding(10).background(.bar)
            } else if state?.desired == "disabled" {
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(agent.display_name ?? agent.id) · \(L("已停用", "Disabled"))").font(.caption.weight(.semibold))
                    Text(L("新消息会保留，但该 Agent 不会处理。", "New messages are kept, but this Agent will not process them.")).font(.caption)
                }.frame(maxWidth: .infinity, alignment: .leading).padding(10).background(.bar)
            }
        }.task(id: "\(agent.id)-\(phase == .active)-\(agent.is_deleted == true)") {
            guard phase == .active, agent.is_deleted != true else { return }
            repeat {
                if let current: AgentLifecycleSnapshot = try? await client.get(agentPath(agent.id) + "/lifecycle") { state = current }
                try? await Task.sleep(for: .seconds(3))
            } while !Task.isCancelled
        }
    }
}

/// A page supplies either its configuration Toggle or one native action row.
struct AgentLifecycleControls: View {
    let client: IMClient
    let agentID: String
    let canManage: Bool
    let online: Bool
    var configuration = false
    var compact = false
    var groupDisableAction = false
    var deletionName: String? = nil
    var deletionInProgress: Binding<Bool> = .constant(false)
    var onDeleted: (() -> Void)? = nil
    @Environment(\.scenePhase) private var scenePhase
    @State private var state: AgentLifecycleSnapshot?
    @State private var busy = false
    @State private var error: String?
    @State private var actionError: String?
    @State private var confirmDisable = false
    @State private var readFailed = false
    @State private var requestGeneration = 0
    private var deleting: Bool { deletionInProgress.wrappedValue }
    private var path: String { agentPath(agentID) + "/lifecycle" }
    private var action: AgentLifecycleAction? {
        if state?.action == .retry && (!online || state?.error_code == "node_upgrade_required") { return nil }
        return state?.action
    }
    private var actionLabel: String {
        if busy { return action == .enable ? L("正在启用…", "Enabling…") : L("正在停用…", "Disabling…") }
        switch action {
        case .disable: return L("停用 Agent", "Disable Agent")
        case .enable: return L("启用 Agent", "Enable Agent")
        case .retry: return L("重试停用", "Retry disabling")
        case nil: return state == nil ? L("读取状态…", "Loading state…") : L("正在停用…", "Disabling…")
        }
    }
    private var hasFeedback: Bool {
        (state?.canEnable == true && !readFailed)
            || (!compact && !busy && state?.disablingFeedback(online: online) != nil)
            || (!compact && (actionError != nil || error != nil))
            || (readFailed && !compact)
    }

    var body: some View {
        // Keep the 3s lifecycle polling task mounted on a permanent container even when no status text is shown.
        VStack(alignment: .leading, spacing: 6) {
            if canManage && !deleting {
                if configuration && !busy && (action == .disable || action == .enable) {
                    Toggle(isOn: Binding(get: { state?.desired == "enabled" }, set: { enabled in
                        if enabled {
                            Task { await change(.enable) }
                        } else {
                            confirmDisable = true
                        }
                    })) {
                        Text(L("启用 Agent", "Enable Agent"))
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(NanoTheme.ink)
                    }
                    .tint(NanoTheme.accent)
                    .disabled(readFailed)
                    .frame(minHeight: 36)
                } else if groupDisableAction && action == .disable && !busy {
                    Menu {
                        Button(actionLabel, role: .destructive) { confirmDisable = true }
                    } label: {
                        Label(L("管理助手", "Manage assistant"), systemImage: "ellipsis.circle")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(NanoTheme.ink)
                    }
                    .disabled(readFailed)
                } else {
                    actionButton
                }
            }
            if hasFeedback {
                VStack(alignment: .leading, spacing: 4) {
                    if state?.canEnable == true && !readFailed {
                        if compact {
                            CrewdenStatusPill(text: L("已停用", "Disabled"), tone: .neutral)
                        } else {
                            HStack(spacing: 6) {
                                CrewdenStatusPill(text: L("已停用", "Disabled"), tone: .warm)
                            }
                            Text(L("重新启用后可以接收新工作，旧任务继续暂停。", "Re-enabling allows new work. Previous tasks stay paused."))
                                .font(.caption)
                                .foregroundStyle(NanoTheme.muted)
                        }
                    }
                    if !compact && !busy, let detail = state?.disablingFeedback(online: online) {
                        Text(detail).font(.caption).foregroundStyle(NanoTheme.muted)
                    }
                    if !compact, let activeError = actionError ?? error {
                        Text(activeError).font(.caption).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                    }
                    if readFailed && !compact {
                        Button(L("刷新状态", "Refresh state")) {
                            actionError = nil
                            Task { await refresh() }
                        }
                        .buttonStyle(.crewdenChipAccent)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .contain)
            }
            if canManage, let deletionName, state?.canEnable == true || deleting {
                AgentDeletionControl(client: client, agentID: agentID, name: deletionName, online: online, deleting: deletionInProgress, onDeleted: onDeleted)
            }
        }
        .confirmationDialog(L("停用该 Agent？", "Disable this Agent?"), isPresented: $confirmDisable, titleVisibility: .visible) {
            Button(L("停用 Agent", "Disable Agent"), role: .destructive) { Task { await change(.disable) } }
        } message: {
            Text(L("停用后该 Agent 将停止处理新消息与任务，稍后可随时重新启用。", "This Agent will stop processing new messages and tasks until you re-enable it."))
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            repeat { await refresh(); try? await Task.sleep(for: .seconds(3)) } while !Task.isCancelled
        }
    }
    private var actionButton: some View {
        Button(actionLabel, role: action == .disable || action == .retry ? .destructive : nil) {
            guard let action else { return }
            if action == .disable {
                confirmDisable = true
            } else {
                Task { await change(action) }
            }
        }
        .buttonStyle(CrewdenButtonStyle(action == .disable || action == .retry ? .destructive : .secondary))
        .disabled(busy || readFailed || action == nil)
    }
    private func refresh() async {
        guard !busy else { return }
        let generation = requestGeneration
        do {
            let value: AgentLifecycleSnapshot = try await client.get(path)
            guard !Task.isCancelled, generation == requestGeneration else { return }
            state = value; readFailed = false
            error = nil
        } catch {
            guard !Task.isCancelled, generation == requestGeneration else { return }
            readFailed = true
            self.error = L("无法读取 Agent 状态，请刷新后重试。", "Could not read the Agent status. Refresh and try again.")
        }
    }
    private func change(_ action: AgentLifecycleAction) async {
        guard canManage, !busy, !readFailed, let state, state.action == action else { return }
        busy = true; requestGeneration += 1; actionError = nil
        defer { busy = false }
        let requestID = UUID().uuidString
        do {
            let result: AgentLifecycleSnapshot
            if action == .retry {
                result = try await client.send(path + "/retry", body: ["request_id": requestID])
            } else {
                do {
                    result = try await client.send(path, method: "PUT", body: AgentLifecycleChange(enabled: action == .enable, request_id: requestID, expected_revision: state.revision))
                } catch let conflict as APIError where conflict.status == 409 {
                    let latest: AgentLifecycleSnapshot = try await client.get(path)
                    self.state = latest
                    guard action == .disable else { throw conflict }
                    if latest.desired == "disabled" { result = latest }
                    else { result = try await client.send(path, method: "PUT", body: AgentLifecycleChange(enabled: false, request_id: requestID, expected_revision: latest.revision)) }
                }
            }
            guard !Task.isCancelled else { return }
            self.state = result
        } catch { if !Task.isCancelled { actionError = L("操作未完成，请重试。", "The action did not finish. Try again.") } }
    }
}

private struct AgentDeletionSnapshot: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.settingsDeleteAgent, .settingsDeletion, .settingsRetryDeletion]
    struct Workspace: Decodable, Sendable { let path: String; let witness: String }
    struct Operation: Decodable, Sendable {
        let operation_id: String
        let state: String
        let error_detail: String?
    }
    let eligible: Bool
    let reason: String?
    let revision: Int
    let profile_version: Int
    let workspace: Workspace?
    let operation: Operation?
}

private struct AgentDeleteRequest: Encodable, Sendable, IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.settingsDeleteAgent]
    let request_id: String
    let expected_revision: Int
    let expected_profile_version: Int
    let workspace_witness: String?
}

private struct AgentDeletionControl: View {
    private struct Confirmation: Identifiable {
        let id = UUID().uuidString
        let scope: AgentDeletionSnapshot
    }

    let client: IMClient
    let agentID: String
    let name: String
    let online: Bool
    @Binding var deleting: Bool
    let onDeleted: (() -> Void)?
    @Environment(\.scenePhase) private var scenePhase
    @State private var snapshot: AgentDeletionSnapshot?
    @State private var pendingConfirmation: Confirmation?
    @State private var includeWorkspace = false
    @State private var busy = false
    @State private var readError = false
    @State private var error: String?
    @State private var generation = 0
    private var path: String { agentPath(agentID) + "/deletion" }

    var body: some View {
        // Keep the refresh task mounted before the first deletion snapshot arrives.
        VStack(alignment: .leading, spacing: 8) {
            if let operation = snapshot?.operation {
                Text(statusTitle(operation.state)).font(.subheadline.weight(.semibold))
                if let detail = operation.error_detail { CrewdenFeedbackBanner(error: detail) }
                if operation.state == "failed" {
                    Button(L("重试清理", "Retry cleanup")) { Task { await retry(operation) } }
                        .buttonStyle(.crewdenSecondary)
                        .disabled(!online || busy)
                }
            } else if let snapshot, snapshot.eligible {
                Button(L("永久删除 Agent", "Permanently delete Agent"), role: .destructive) {
                    includeWorkspace = false
                    error = nil
                    pendingConfirmation = Confirmation(scope: snapshot)
                }
                .buttonStyle(.crewdenDestructiveFull)
                .disabled(!online || busy || readError)
            } else if let reason = snapshot?.reason, !reason.isEmpty {
                Text(availabilityMessage(reason)).font(.caption).foregroundStyle(NanoTheme.muted)
            }
            if let error, pendingConfirmation == nil { CrewdenFeedbackBanner(error: error) }
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            repeat {
                await refresh()
                if snapshot?.operation?.state == "deleted" { return }
                try? await Task.sleep(for: .seconds(3))
            } while !Task.isCancelled
        }
        .sheet(item: $pendingConfirmation) { confirmation($0) }
    }

    private func scopeCurrent(_ scope: AgentDeletionSnapshot) -> Bool {
        guard let snapshot else { return false }
        return snapshot.eligible && snapshot.revision == scope.revision
            && snapshot.profile_version == scope.profile_version
            && (!includeWorkspace || snapshot.workspace?.witness == scope.workspace?.witness)
    }

    private func availabilityMessage(_ reason: String) -> String {
        switch reason {
        case "node_offline": return L("节点重新在线后可永久删除。", "Permanent deletion is available when the device comes online.")
        case "node_upgrade_required": return L("升级节点后可永久删除。", "Update the device to enable permanent deletion.")
        case "stop_not_confirmed": return L("确认停止后可永久删除。", "Permanent deletion is available once the stop is confirmed.")
        default: return L("当前无法永久删除此 Agent。", "This Agent cannot be permanently deleted right now.")
        }
    }

    private func confirmation(_ confirmed: Confirmation) -> some View {
        NavigationStack {
            CrewdenFormPage {
                CrewdenHeroCard(tint: Color.red.opacity(0.08)) {
                    HStack(spacing: 10) {
                        CrewdenIconBadge(symbol: "trash.fill", tone: .danger, size: 32)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(name).font(.headline)
                            Text(L("永久清理执行状态与工作记录", "Permanently remove execution state & work records"))
                                .font(.caption)
                                .foregroundStyle(NanoTheme.muted)
                        }
                    }
                    Text(L("此操作会永久清理该 Agent 的执行会话、子会话和工作记录。聊天正文、附件和发送者身份会保留。", "This permanently removes this Agent’s execution sessions, child sessions, and work records. Chat messages, attachments, and sender identity are kept."))
                        .font(.caption)
                        .foregroundStyle(NanoTheme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }

                CrewdenSection(L("工作区文件", "Workspace files")) {
                    if let workspace = confirmed.scope.workspace {
                        CrewdenToggleRow(
                            title: L("同时删除专用工作区", "Also delete the dedicated workspace"),
                            subtitle: workspace.path,
                            symbol: "folder.badge.minus",
                            tone: .danger,
                            isOn: $includeWorkspace
                        )
                        .disabled(busy)
                    } else {
                        CrewdenRow(
                            L("保留工作区文件", "Keep workspace files"),
                            subtitle: L("无法确认此工作区由该 Agent 独占，文件会保留。", "We couldn't verify that this Agent has exclusive use of the workspace. Its files will be kept."),
                            symbol: "folder",
                            tone: .neutral
                        )
                    }
                }

                if !scopeCurrent(confirmed.scope) {
                    CrewdenFeedbackBanner(error: L("删除范围已变化，请关闭后重新确认。", "The deletion scope changed. Close and review it again."))
                }
                if !online {
                    CrewdenFeedbackBanner(error: L("等待设备重新在线。", "Waiting for the device to come online."))
                }
                CrewdenFeedbackBanner(error: error)

                Button(busy ? L("提交中…", "Submitting…") : L("确认永久删除", "Confirm permanent deletion"), role: .destructive) {
                    Task { await submit(confirmed) }
                }
                .buttonStyle(.crewdenDestructiveFull)
                .disabled(!scopeCurrent(confirmed.scope) || !online || readError || busy)
            }
            .navigationTitle(L("永久删除 Agent", "Permanently delete Agent"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("取消", "Cancel")) { pendingConfirmation = nil }.disabled(busy) } }
        }.interactiveDismissDisabled(busy)
    }

    private func statusTitle(_ state: String) -> String {
        switch state {
        case "waiting_node": L("等待节点恢复", "Waiting for the device")
        case "failed": L("清理失败", "Cleanup failed")
        case "deleted": L("已删除", "Deleted")
        default: L("正在永久删除…", "Deleting permanently…")
        }
    }

    private func apply(_ value: AgentDeletionSnapshot) {
        snapshot = value
        deleting = value.operation != nil
        if deleting { pendingConfirmation = nil }
        if value.operation?.state == "deleted" { onDeleted?() }
    }

    private func refresh() async {
        guard !busy else { return }
        let current = generation
        do {
            let value: AgentDeletionSnapshot = try await client.get(path)
            guard !Task.isCancelled, current == generation else { return }
            readError = false
            apply(value)
        } catch {
            guard !Task.isCancelled, current == generation else { return }
            readError = true
            if snapshot != nil { self.error = agentError(error) }
        }
    }

    private func submit(_ confirmed: Confirmation) async {
        let scope = confirmed.scope
        guard scopeCurrent(scope), online, !busy, !readError else { return }
        await send(path, AgentDeleteRequest(request_id: confirmed.id, expected_revision: scope.revision,
                                           expected_profile_version: scope.profile_version,
                                           workspace_witness: includeWorkspace ? scope.workspace?.witness : nil))
    }

    private func retry(_ operation: AgentDeletionSnapshot.Operation) async {
        guard online, !busy else { return }
        await send(path + "/retry", ["operation_id": operation.operation_id])
    }

    private func send<T: IMHTTPBody>(_ endpoint: String, _ body: T) async {
        generation += 1
        busy = true
        error = nil
        defer { busy = false }
        do {
            let result: AgentDeletionSnapshot = try await client.send(endpoint, body: body)
            apply(result)
        } catch { self.error = agentError(error) }
    }
}
