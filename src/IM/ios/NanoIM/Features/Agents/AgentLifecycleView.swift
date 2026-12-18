import Observation
import SwiftUI

enum AgentLifecycleAction { case disable, enable, retry }

extension Notification.Name {
    /// Broadcast whenever any native surface receives a confirmed lifecycle write so sibling pages sync immediately.
    static let crewdenAgentLifecycleChanged = Notification.Name("Crewden.Agent.LifecycleChanged")
}

private enum AgentLifecycleNotificationKey {
    static let snapshot = "snapshot"
}

extension Notification {
    var agentLifecycleSnapshot: AgentLifecycleSnapshot? {
        userInfo?[AgentLifecycleNotificationKey.snapshot] as? AgentLifecycleSnapshot
    }
}

/// Shared observable lifecycle state so header/toolbar brake controls and status banners stay in sync without duplicate polling.
@Observable
@MainActor
final class AgentLifecycleStore {
    private(set) var agentID: String = ""
    private(set) var state: AgentLifecycleSnapshot?
    private(set) var busy = false
    private(set) var pendingAction: AgentLifecycleAction?
    private(set) var error: String?
    private(set) var actionError: String?
    private(set) var readFailed = false
    var confirmDisable = false
    var confirmRestart = false
    private(set) var restarting = false
    private(set) var restartMessage: String?
    private var requestGeneration = 0
    private var refreshing = false

    func bind(agentID: String) {
        guard self.agentID != agentID else { return }
        self.agentID = agentID
        state = nil
        busy = false
        pendingAction = nil
        error = nil
        actionError = nil
        readFailed = false
        confirmDisable = false
        clearRestart()
        refreshing = false
        requestGeneration += 1
    }

    private func clearRestart() {
        confirmRestart = false
        restarting = false
        restartMessage = nil
    }

    func canRestart(online: Bool) -> Bool {
        online && !restarting && !busy && !readFailed && state?.desired == "enabled" && state?.observed == "enabled"
    }

    func restart(client: IMClient, agentID: String, canManage: Bool, online: Bool) async {
        guard canManage, self.agentID == agentID, canRestart(online: online) else { return }
        let revision = state?.revision
        restarting = true
        restartMessage = L("正在重启助手…", "Restarting assistant…")
        let failure = L("未能重启助手。", "Could not restart the assistant. ")
        let message: String
        do {
            let result: RuntimeRestartReply = try await client.send(agentPath(agentID) + "/restart", body: [String: JSONValue](), timeout: 50)
            if result.ok {
                message = result.resumed == true
                    ? L("助手已重启，已提交继续处理未完成工作的请求。", "Assistant restarted. Requested continuation of unfinished work.")
                    : L("助手已重启，没有需要继续处理的工作。", "Assistant restarted. No work to resume.")
            } else if result.message == "resume_failed" {
                message = L("工作已中断，尚未确认能否继续。请先查看工作记录，避免重复操作。", "Work interrupted. Continuation not confirmed. Check work records before retrying.")
            } else {
                message = failure + runtimeRecoveryReason(result.message)
            }
        } catch let error as APIError where error.status < 500 {
            message = failure + runtimeRecoveryReason(error.code)
        } catch {
            message = L("尚未确认重启结果，请先查看工作记录，避免重复重启。", "Restart not confirmed. Check work records before trying again.")
        }
        guard self.agentID == agentID, state?.revision == revision, restarting else { return }
        restarting = false
        restartMessage = message
    }

    func action(online: Bool) -> AgentLifecycleAction? {
        if state?.action == .retry && (!online || state?.error_code == "node_upgrade_required") { return nil }
        return state?.action
    }

    var isConfirmedDisabled: Bool {
        state?.canEnable == true && !readFailed
    }

    func shortLabel(online: Bool) -> String {
        if busy { return pendingAction == .enable ? L("正在启用…", "Enabling…") : L("正在停用…", "Disabling…") }
        switch action(online: online) {
        case .disable: return L("停用", "Disable")
        case .enable: return L("启用", "Enable")
        case .retry: return L("重试停用", "Retry")
        case nil: return state == nil ? L("读取中…", "Loading…") : L("正在停用…", "Disabling…")
        }
    }

    func fullLabel(online: Bool) -> String {
        if busy { return pendingAction == .enable ? L("正在启用…", "Enabling…") : L("正在停用…", "Disabling…") }
        switch action(online: online) {
        case .disable: return L("停用 Agent", "Disable Agent")
        case .enable: return L("启用 Agent", "Enable Agent")
        case .retry: return L("重试停用", "Retry disabling")
        case nil: return state == nil ? L("读取状态…", "Loading state…") : L("正在停用…", "Disabling…")
        }
    }

    func accessibilityLabel(online: Bool, displayName: String?) -> String {
        let base = fullLabel(online: online)
        guard let displayName, !displayName.isEmpty else { return base }
        return "\(base) \(displayName)"
    }

    func symbolName(online: Bool) -> String {
        switch action(online: online) {
        case .enable: return "play.fill"
        case .retry: return "arrow.clockwise"
        case .disable, nil: return "power"
        }
    }

    func applyBroadcast(_ snapshot: AgentLifecycleSnapshot, expectedAgentID: String) {
        guard snapshot.agent_id == expectedAgentID else { return }
        if agentID != expectedAgentID { bind(agentID: expectedAgentID) }
        if let current = state, snapshot.isOlderThan(current) { return }
        requestGeneration += 1
        if state?.revision != snapshot.revision { clearRestart() }
        state = snapshot
        readFailed = false
        error = nil
        actionError = nil
        if snapshot.action != .disable { confirmDisable = false }
    }

    func refresh(client: IMClient, agentID: String) async {
        bind(agentID: agentID)
        guard !busy, !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        let generation = requestGeneration
        let path = agentPath(agentID) + "/lifecycle"
        do {
            let value: AgentLifecycleSnapshot = try await client.get(path)
            guard !Task.isCancelled, generation == requestGeneration, self.agentID == agentID else { return }
            if let current = state, value.isOlderThan(current) { return }
            if let current = state, value.revision > current.revision { actionError = nil }
            if state?.revision != value.revision { clearRestart() }
            state = value
            readFailed = false
            error = nil
            if value.action != .disable { confirmDisable = false }
        } catch {
            guard !Task.isCancelled, generation == requestGeneration, self.agentID == agentID else { return }
            readFailed = true
            self.error = L("无法读取 Agent 状态，请刷新后重试。", "Could not read the Agent status. Refresh and try again.")
        }
    }

    func change(_ action: AgentLifecycleAction, client: IMClient, agentID: String, canManage: Bool) async {
        bind(agentID: agentID)
        guard canManage, !busy, !readFailed, let state, state.action == action else { return }
        busy = true
        clearRestart()
        pendingAction = action
        requestGeneration += 1
        actionError = nil
        confirmDisable = false
        defer {
            busy = false
            pendingAction = nil
        }
        let path = agentPath(agentID) + "/lifecycle"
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
            guard !Task.isCancelled, self.agentID == agentID else { return }
            let winning = (self.state.map { result.isOlderThan($0) ? $0 : result }) ?? result
            self.state = winning
            self.readFailed = false
            self.error = nil
            if winning.action != .disable { confirmDisable = false }
            NotificationCenter.default.post(
                name: .crewdenAgentLifecycleChanged,
                object: client,
                userInfo: [AgentLifecycleNotificationKey.snapshot: winning]
            )
        } catch {
            if !Task.isCancelled, self.agentID == agentID {
                actionError = L("操作未完成，请重试。", "The action did not finish. Try again.")
            }
        }
    }

    func triggerPrimary(client: IMClient, agentID: String, canManage: Bool, online: Bool) {
        guard canManage, !busy, !readFailed, let next = action(online: online) else { return }
        if next == .disable {
            confirmDisable = true
        } else {
            Task { await change(next, client: client, agentID: agentID, canManage: canManage) }
        }
    }
}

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

    var lifecycleFlags: (disabled: Bool, stopping: Bool) {
        deriveAgentLifecycleFlags(
            desired: desired,
            observed: observed,
            revision: revision,
            appliedRevision: applied_revision
        )
    }

    func isOlderThan(_ current: AgentLifecycleSnapshot) -> Bool {
        if revision != current.revision { return revision < current.revision }
        if applied_revision != current.applied_revision { return applied_revision < current.applied_revision }
        return !lifecycleFlags.disabled && current.lifecycleFlags.disabled
    }

    static func decode(from value: JSONValue) -> AgentLifecycleSnapshot? {
        guard case .object = value, let data = try? JSONEncoder().encode(value) else { return nil }
        return try? JSONDecoder().decode(AgentLifecycleSnapshot.self, from: data)
    }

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
        if !online { return L("节点离线，联网后会继续停用。", "The node is offline. Disabling will continue when it reconnects.") }
        if error_code == "node_upgrade_required" { return L("请更新节点上的 Crewden 后再停用。", "Update Crewden on the node to finish disabling.") }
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

enum AgentLifecycleChatNoticePresentation {
    struct Content: Equatable {
        let title: String
        let body: String?
    }

    static func content(agentName: String, isDeleted: Bool, state: AgentLifecycleSnapshot?) -> Content? {
        if isDeleted {
            return Content(title: "\(agentName) · \(L("Agent 已删除", "Agent deleted"))", body: nil)
        }
        guard let state, state.desired == "disabled" else { return nil }
        let flags = state.lifecycleFlags
        if flags.disabled {
            return Content(
                title: "\(agentName) · \(L("已停用", "Disabled"))",
                body: L("新消息会保留，但该 Agent 不会处理。", "New messages are kept, but this Agent will not process them.")
            )
        }
        return Content(
            title: "\(agentName) · \(L("正在停用", "Stopping"))",
            body: L("新消息会保留，但该 Agent 暂不处理。", "New messages are kept, but this Agent will not process them while stopping.")
        )
    }
}

struct AgentLifecycleChatNotice: View {
    let client: IMClient
    let agent: ActorRef
    @Environment(\.scenePhase) private var phase
    @State private var state: AgentLifecycleSnapshot?
    var body: some View {
        let content = AgentLifecycleChatNoticePresentation.content(
            agentName: agent.display_name ?? agent.id,
            isDeleted: agent.is_deleted == true,
            state: state
        )
        VStack(spacing: 0) {
            if let content {
                VStack(alignment: .leading, spacing: 4) {
                    Text(content.title).font(.caption.weight(.semibold))
                    if let body = content.body {
                        Text(body).font(.caption)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(10).background(.bar)
            }
        }.task(id: "\(agent.id)-\(phase == .active)-\(agent.is_deleted == true)") {
            guard phase == .active, agent.is_deleted != true else { return }
            repeat {
                if let fetched: AgentLifecycleSnapshot = try? await client.get(agentPath(agent.id) + "/lifecycle") {
                    if state.map({ !fetched.isOlderThan($0) }) ?? true { state = fetched }
                }
                try? await Task.sleep(for: .seconds(3))
            } while !Task.isCancelled
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenContactStatus)) { note in
            guard agent.is_deleted != true,
                  note.object as? IMClient === client,
                  let data = note.userInfo?["data"] as? JSONValue,
                  data["agent_id"].stringValue == agent.id,
                  data["desired"].stringValue != nil else { return }
            if let snapshot = AgentLifecycleSnapshot.decode(from: data) {
                if let current = state, snapshot.isOlderThan(current) { return }
                state = snapshot
            } else {
                Task {
                    if let fetched: AgentLifecycleSnapshot = try? await client.get(agentPath(agent.id) + "/lifecycle") {
                        if state.map({ !fetched.isOlderThan($0) }) ?? true { state = fetched }
                    }
                }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenAgentLifecycleChanged)) { note in
            guard agent.is_deleted != true,
                  note.object as? IMClient === client,
                  let snapshot = note.agentLifecycleSnapshot,
                  snapshot.agent_id == agent.id else { return }
            if let current = state, snapshot.isOlderThan(current) { return }
            state = snapshot
        }
    }
}

enum AgentLifecycleBrakeStyle { case header, toolbar }

/// Overview and Work share the management menu and the direct enable action.
struct AgentLifecycleBrakeButton: View {
    let store: AgentLifecycleStore
    let client: IMClient
    let agentID: String
    let canManage: Bool
    let online: Bool
    var displayName: String? = nil
    var style: AgentLifecycleBrakeStyle = .header
    var supportsRestart = false

    var body: some View {
        let action = store.action(online: online)
        let disabled = store.busy || store.readFailed || action == nil
        if supportsRestart && action == .disable && !store.busy && canManage {
            Menu {
                Button {
                    store.confirmRestart = true
                } label: {
                    Label(L("重启助手", "Restart assistant"), systemImage: "arrow.clockwise")
                }
                .disabled(!store.canRestart(online: online))
                .accessibilityIdentifier("agent-restart")
                Button(role: .destructive) {
                    store.confirmDisable = true
                } label: {
                    Label(L("停用助手", "Disable assistant"), systemImage: "power")
                }
            } label: {
                actionLabel(manage: true)
            }
            .disabled(disabled)
            .accessibilityLabel(L("管理", "Manage"))
            .accessibilityIdentifier("agent-manage")
        } else {
            Button {
                store.triggerPrimary(client: client, agentID: agentID, canManage: canManage, online: online)
            } label: {
                actionLabel(manage: false)
            }
            .buttonStyle(.plain)
            .disabled(disabled)
            .opacity(disabled ? 0.55 : 1)
            .accessibilityLabel(store.accessibilityLabel(online: online, displayName: displayName))
        }
    }

    @ViewBuilder private func actionLabel(manage: Bool) -> some View {
        let action = store.action(online: online)
        let isDestructive = !manage && (action == .disable || action == .retry)
        let isEnable = action == .enable || manage
        let label = manage ? L("管理", "Manage") : store.shortLabel(online: online)
        let symbol = manage ? "chevron.down" : store.symbolName(online: online)
        switch style {
        case .header:
            HStack(spacing: 6) {
                if !store.busy {
                    Image(systemName: symbol)
                        .font(.subheadline.weight(.semibold))
                }
                Text(label)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 46)
            .foregroundStyle(
                isDestructive ? Color(red: 0.64, green: 0.20, blue: 0.20)
                    : isEnable ? NanoTheme.accent
                    : NanoTheme.muted
            )
            .background(
                isDestructive ? Color(red: 1.0, green: 0.96, blue: 0.95)
                    : isEnable ? NanoTheme.softAccent
                    : NanoTheme.surface,
                in: RoundedRectangle(cornerRadius: 14, style: .continuous)
            )
            .overlay {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(
                        isDestructive ? Color(red: 0.92, green: 0.78, blue: 0.77)
                            : isEnable ? NanoTheme.accent.opacity(0.32)
                            : NanoTheme.border,
                        lineWidth: 1
                    )
            }
        case .toolbar:
            Label(label, systemImage: symbol)
                .labelStyle(.titleAndIcon)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(
                    isDestructive ? Color(red: 0.64, green: 0.20, blue: 0.20)
                        : isEnable ? NanoTheme.accent
                        : NanoTheme.muted
                )
        }
    }
}

/// Inline status, offline notice, retry/refresh feedback rendered only when actionable or disabled.
struct AgentLifecycleFeedbackBanner: View {
    let store: AgentLifecycleStore
    let client: IMClient
    let agentID: String
    let online: Bool
    var showDisabledPill = false
    var compactBanner = false

    var body: some View {
        let showDisabled = store.isConfirmedDisabled
        let detail = store.busy ? nil : store.state?.disablingFeedback(online: online)
        let activeError = store.actionError ?? store.error
        let visible = (showDisabled && (showDisabledPill || !compactBanner))
            || detail != nil
            || store.restartMessage != nil
            || activeError != nil
            || store.readFailed

        if visible {
            VStack(alignment: .leading, spacing: 4) {
                if showDisabled {
                    if showDisabledPill {
                        HStack(spacing: 6) {
                            CrewdenStatusPill(text: L("已停用", "Disabled"), tone: .neutral)
                            Text(L("重新启用后可以接收新工作，旧任务继续暂停。", "Re-enabling allows new work. Previous tasks stay paused."))
                                .font(.caption)
                                .foregroundStyle(NanoTheme.muted)
                        }
                    } else {
                        Text(L("重新启用后可以接收新工作，旧任务继续暂停。", "Re-enabling allows new work. Previous tasks stay paused."))
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                    }
                }
                if let detail {
                    CrewdenStatusPill(text: detail, tone: .warm)
                }
                if let message = store.restartMessage {
                    Text(message).font(.footnote).foregroundStyle(NanoTheme.ink).fixedSize(horizontal: false, vertical: true)
                }
                if let activeError {
                    Text(activeError).font(.caption).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                }
                if store.readFailed {
                    Button(L("刷新状态", "Refresh state")) {
                        Task { await store.refresh(client: client, agentID: agentID) }
                    }
                    .buttonStyle(.crewdenChipAccent)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(compactBanner ? EdgeInsets(top: 8, leading: 20, bottom: 8, trailing: 20) : EdgeInsets())
            .background(compactBanner ? NanoTheme.surface : Color.clear)
            .overlay(alignment: .bottom) {
                if compactBanner { Divider() }
            }
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityElement(children: .contain)
        }
    }
}

private struct AgentLifecycleSyncModifier: ViewModifier {
    let store: AgentLifecycleStore
    let client: IMClient
    let agentID: String
    let enabled: Bool
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .onAppear {
                guard enabled else { return }
                Task { await store.refresh(client: client, agentID: agentID) }
            }
            .task(id: "\(agentID)-\(enabled)-\(scenePhase == .active)") {
                guard enabled, scenePhase == .active else { return }
                repeat {
                    await store.refresh(client: client, agentID: agentID)
                    try? await Task.sleep(for: .seconds(3))
                } while !Task.isCancelled
            }
            .onReceive(NotificationCenter.default.publisher(for: .crewdenAgentLifecycleChanged)) { note in
                guard enabled, note.object as? IMClient === client, let snapshot = note.agentLifecycleSnapshot else { return }
                store.applyBroadcast(snapshot, expectedAgentID: agentID)
            }
            .onReceive(NotificationCenter.default.publisher(for: .crewdenContactStatus)) { note in
                guard enabled,
                      note.object as? IMClient === client,
                      let data = note.userInfo?["data"] as? JSONValue,
                      data["agent_id"].stringValue == agentID,
                      data["desired"].stringValue != nil else { return }
                if let snapshot = AgentLifecycleSnapshot.decode(from: data) {
                    store.applyBroadcast(snapshot, expectedAgentID: agentID)
                } else {
                    Task { await store.refresh(client: client, agentID: agentID) }
                }
            }
    }
}

private struct AgentLifecycleDialogModifier: ViewModifier {
    @Bindable var store: AgentLifecycleStore
    let client: IMClient
    let agentID: String
    let canManage: Bool
    let displayName: String?
    let online: Bool

    private var title: String {
        if let displayName, !displayName.isEmpty {
            return L("停用 \(displayName)？", "Disable \(displayName)?")
        }
        return L("停用该 Agent？", "Disable this Agent?")
    }

    func body(content: Content) -> some View {
        content
            .confirmationDialog(L("重启助手？", "Restart assistant?"), isPresented: $store.confirmRestart, titleVisibility: .visible) {
                Button(L("确认重启", "Confirm restart")) {
                    Task { await store.restart(client: client, agentID: agentID, canManage: canManage, online: online) }
                }
                .disabled(!store.canRestart(online: online) || !canManage)
                .accessibilityIdentifier("agent-confirm-restart")
                Button(L("取消", "Cancel"), role: .cancel) {}
            } message: {
                Text(L("当前处理会中断。助手将重新启动，并尝试继续未完成的工作。聊天记录、记忆和工作文件都会保留。",
                       "This will interrupt current work. The assistant will restart and try to resume unfinished work. Chat history, memories and work files will be kept."))
            }
            .confirmationDialog(title, isPresented: $store.confirmDisable, titleVisibility: .visible) {
                Button(L("确认停用", "Confirm disable"), role: .destructive) {
                    Task { await store.change(.disable, client: client, agentID: agentID, canManage: canManage) }
                }
            } message: {
                Text(L("停用后该 Agent 将停止处理新消息与任务，稍后可随时重新启用。", "This Agent will stop processing new messages and tasks until you re-enable it."))
            }
    }
}

extension View {
    /// Keep an AgentLifecycleStore polled while active and synced immediately across pushed pages.
    func agentLifecycleSync(store: AgentLifecycleStore, client: IMClient, agentID: String, enabled: Bool) -> some View {
        modifier(AgentLifecycleSyncModifier(store: store, client: client, agentID: agentID, enabled: enabled))
    }

    /// Present confirmations at page level so toolbar actions can use them.
    func agentLifecycleDialog(store: AgentLifecycleStore, client: IMClient, agentID: String, canManage: Bool, displayName: String?, online: Bool) -> some View {
        modifier(AgentLifecycleDialogModifier(store: store, client: client, agentID: agentID, canManage: canManage, displayName: displayName, online: online))
    }
}

/// Configuration-page lifecycle toggle and deletion entry backed by the shared AgentLifecycleStore.
struct AgentLifecycleControls: View {
    let client: IMClient
    let agentID: String
    let canManage: Bool
    let online: Bool
    var configuration = false
    var compact = false
    var displayName: String? = nil
    var deletionName: String? = nil
    var deletionInProgress: Binding<Bool> = .constant(false)
    var onDeleted: (() -> Void)? = nil
    @State private var store = AgentLifecycleStore()
    private var deleting: Bool { deletionInProgress.wrappedValue }

    var body: some View {
        let action = store.action(online: online)
        VStack(alignment: .leading, spacing: 6) {
            if canManage && !deleting {
                if configuration && !store.busy && (action == .disable || action == .enable) {
                    Toggle(isOn: Binding(get: { store.state?.desired == "enabled" }, set: { enabled in
                        if enabled {
                            Task { await store.change(.enable, client: client, agentID: agentID, canManage: canManage) }
                        } else {
                            store.confirmDisable = true
                        }
                    })) {
                        Text(L("启用 Agent", "Enable Agent"))
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(NanoTheme.ink)
                    }
                    .tint(NanoTheme.accent)
                    .disabled(store.readFailed)
                    .frame(minHeight: 36)
                } else {
                    Button(store.fullLabel(online: online), role: action == .disable || action == .retry ? .destructive : nil) {
                        store.triggerPrimary(client: client, agentID: agentID, canManage: canManage, online: online)
                    }
                    .buttonStyle(CrewdenButtonStyle(action == .disable || action == .retry ? .destructive : .secondary))
                    .disabled(store.busy || store.readFailed || action == nil)
                }
            }
            if compact {
                if store.isConfirmedDisabled {
                    CrewdenStatusPill(text: L("已停用", "Disabled"), tone: .neutral)
                }
            } else {
                AgentLifecycleFeedbackBanner(
                    store: store,
                    client: client,
                    agentID: agentID,
                    online: online,
                    showDisabledPill: true
                )
            }
            if canManage, let deletionName, store.state?.canEnable == true || deleting {
                AgentDeletionControl(client: client, agentID: agentID, name: deletionName, online: online, deleting: deletionInProgress, onDeleted: onDeleted)
            }
        }
        .agentLifecycleSync(store: store, client: client, agentID: agentID, enabled: true)
        .agentLifecycleDialog(store: store, client: client, agentID: agentID, canManage: canManage, displayName: displayName ?? deletionName, online: online)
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
