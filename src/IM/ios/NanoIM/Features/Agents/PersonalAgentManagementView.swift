import SwiftUI

struct PersonalAgentPolicy: Decodable, Sendable, Equatable {
    let revision: Int
    let excluded_conversation_ids: [String]

    func rebasing(_ selection: Set<String>, from previous: Self) -> Set<String> {
        let old = Set(previous.excluded_conversation_ids)
        return Set(excluded_conversation_ids).subtracting(old.subtracting(selection)).union(selection.subtracting(old))
    }
}

private struct PersonalSettings: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.personalRename, .personalState]
    struct Binding: Decodable, Sendable, PersonalAvatarBinding {
        let binding_id, agent_id, conversation_id, display_name, status: String
        let avatar_variant: Int?
        let main_runtime: String?
    }
    let binding: Binding?
    let policy: PersonalAgentPolicy?
}

private struct PersonalSavedRuntimeSettings: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlSettings]
    struct NodeState: Decodable, Sendable {
        let state: String?
    }
    let config: AgentConfig
    let node: NodeState?
    let display: AgentSettingsRead<JSONValue>?
    let live_capabilities: AgentCapabilities?
    let live_models: AgentLiveModels?
    let pending_operation: JSONValue?

    var effectiveGuardrail: GuardrailStatus? {
        live_capabilities?.guardrail ?? live_models?.guardrail ?? GuardrailStatus.decode(from: display?.data?["guardrail"])
    }

    var proactiveEnabled: Bool {
        if let explicit = config.features["proactive_planning"] { return explicit }
        if config.features["task_graph"] == false || !config.tool_allowlist.contains("task_graph") {
            return false
        }
        return true
    }

    var statusText: String {
        if pending_operation != nil {
            return L("待节点确认", "Pending confirmation")
        }
        let base = proactiveEnabled ? L("已开启", "On") : L("已关闭", "Off")
        if node?.state == "offline" {
            return base + L(" · 离线只读", " · Offline")
        }
        return base
    }
}

struct PersonalIncident: Identifiable, Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.personalDecide]
    let id, actor_name, conversation_id, source_message_id, reason, status: String
    let count: Int
}

struct PersonalBlockedContact: Identifiable, Decodable, Sendable {
    let actor_id, actor_name, reason: String
    let evidence: [Evidence]
    var id: String { actor_id }
    struct Evidence: Identifiable, Decodable, Sendable {
        let id, reason, conversation_id: String
        let message_id: String?
        let original: Bool
    }
}

/// Owner-only policy, source evidence and contact restrictions for the current PA binding.
struct PersonalAgentManagementView: View {
    let client: IMClient
    let agentID: String
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.teamDiscoveryEnabled) private var teamDiscoveryEnabled
    @State private var state: PersonalSettings?
    @State private var savedRuntime: PersonalSavedRuntimeSettings?
    @State private var chats: [Conversation] = []
    @State private var incidents: [PersonalIncident] = []
    @State private var blocked: [PersonalBlockedContact] = []
    @State private var selection: Set<String> = []
    @State private var query = ""
    @State private var name = ""
    @State private var error: String?
    @State private var actionError: String?
    @State private var notice: String?
    @State private var busy = false
    @State private var readGeneration = UUID()
    @State private var current = false
    @State private var ready = false
    @State private var showExclusions = false
    @State private var expandedIncidentID: String?
    @State private var expandedBlockedID: String?
    private let base = "/im/v1/personal-agent"

    private var dirty: Bool {
        guard let state, let policy = state.policy else { return false }
        return selection != Set(policy.excluded_conversation_ids) || name != state.binding?.display_name
    }

    var body: some View {
        CrewdenFormPage {
            CrewdenFeedbackBanner(error: error, retryTitle: L("重试", "Retry")) {
                Task { await refresh() }
            }
            CrewdenFeedbackBanner(error: actionError)
            if let notice {
                CrewdenFeedbackBanner(notice: notice)
                    .accessibilityAddTraits(.updatesFrequently)
            }
            if ready && !current && error == nil {
                CrewdenFeedbackBanner(
                    warning: L("运行节点当前离线或助手暂不可用，以下配置仅供查看。", "Node is offline or assistant is unavailable. Settings are read-only.")
                )
            }
            if !ready && error == nil {
                CrewdenLoadingCard(title: L("正在读取个人助手设置…", "Loading personal assistant settings…"))
            }
            if let binding = state?.binding, let policy = state?.policy {
                profile(binding)
                if teamDiscoveryEnabled, let savedRuntime, (savedRuntime.config.main_runtime ?? "dsh") != "dsh" {
                    PersonalAssistantPrivacyNote(
                        notice: savedRuntime.config.collaboration_scope == "owner_only" ? .privateForwarding : .team,
                        guardrail: savedRuntime.effectiveGuardrail,
                        offline: savedRuntime.node?.state == "offline" || !current,
                        client: client,
                        nodeID: savedRuntime.config.node_id
                    )
                }
                exclusions(binding, policy)
                if !incidents.isEmpty { incidentSection }
                if !blocked.isEmpty { blockedSection }
                if incidents.isEmpty && blocked.isEmpty {
                    CrewdenSection {
                        CrewdenRow(
                            L("隐私与边界安全", "Privacy & boundaries"),
                            subtitle: L("暂无风险事件或受限联系人", "No privacy incidents or blocked contacts"),
                            symbol: "checkmark.shield.fill",
                            tone: .success
                        )
                    }
                }
                runtimeSettings
            }
        }
        .navigationTitle(L("个人助手设置", "Personal assistant")).navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .nanoUnsavedChanges(dirty)
        .refreshable { await refresh() }
        .task(id: scenePhase) {
            guard scenePhase == .active else { current = false; return }
            repeat {
                await refresh()
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
            } while !Task.isCancelled
        }
    }

    private func profile(_ binding: PersonalSettings.Binding) -> some View {
        let paDisplayStatus: AgentDisplayStatusContract? = {
            if let savedRuntime {
                return resolveAgentDisplayStatus(
                    nodeStatus: savedRuntime.node?.state,
                    healthState: savedRuntime.config.health?.state,
                    lifecycleDisabled: savedRuntime.config.lifecycle_disabled == true,
                    lifecycleStopping: savedRuntime.config.lifecycle_stopping == true,
                    isDeleted: false,
                    runtimeUnavailable: savedRuntime.config.runtime_unavailable == true || binding.status == "unavailable"
                )
            }
            return binding.status == "unavailable" ? .offline : nil
        }()
        return CrewdenHeroCard(tint: NanoTheme.softAccent.opacity(0.75)) {
            HStack(spacing: 12) {
                AvatarView(id: .personal(binding), size: 56, presence: paDisplayStatus.flatMap(resolveAgentAvatarDot))
                VStack(alignment: .leading, spacing: 5) {
                    Label(L("助手名称", "Assistant name"), systemImage: "pencil")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(NanoTheme.muted)
                    TextField(L("名称", "Name"), text: $name)
                        .font(.headline)
                        .submitLabel(.done)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 7)
                        .background(NanoTheme.surface.opacity(0.88), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .overlay {
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .strokeBorder(NanoTheme.border, lineWidth: 1)
                        }
                }
                Button { openChat(binding.conversation_id) } label: {
                    Image(systemName: "bubble.left.fill")
                        .font(.subheadline.weight(.semibold))
                        .frame(width: 42, height: 42)
                        .foregroundStyle(NanoTheme.accent)
                        .background(NanoTheme.surface, in: Circle())
                        .overlay(Circle().strokeBorder(NanoTheme.accent.opacity(0.18), lineWidth: 1))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L("打开聊天", "Open chat"))
                .disabled(dirty || busy)
            }
            if name != binding.display_name {
                Button(L("保存名称", "Save name")) {
                    Task {
                        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
                        await perform {
                            let updated: PersonalSettings = try await client.send(base, method: "PATCH", body: ["display_name": trimmed])
                            if let updatedName = updated.binding?.display_name {
                                name = updatedName
                            } else {
                                name = trimmed
                            }
                        }
                    }
                }
                .buttonStyle(.crewdenPrimaryFull)
                .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !current || busy)
            }
        }
    }

    private var runtimeSettings: some View {
        CrewdenSection(L("工作设置", "Work settings")) {
            // Merged single runtime entry (no duplicate AgentConfigView links) while preserving
            // pa-proactive-planning-row identifier and live proactive-planning status.
            NavigationLink {
                AgentConfigView(client: client, agentID: agentID, personal: true, onDeleted: { dismiss() })
            } label: {
                let engineLabel = (savedRuntime?.config.main_runtime ?? state?.binding?.main_runtime).flatMap { rt in
                    rt == "dsh" ? nil : WorkerRuntimeOrder.displayName(rt)
                }
                CrewdenNavRow(
                    title: L("模型、技能与运行设置", "Model, skills & runtime"),
                    subtitle: engineLabel.map { L("主运行引擎：\($0) · 含主动筹划", "Main runtime: \($0) · Proactive planning") }
                        ?? L("包含主动筹划开关与任务图依赖", "Includes proactive planning & task graph"),
                    detail: savedRuntime.map { L("主动筹划 · ", "Proactive · ") + $0.statusText } ?? L("查看", "Inspect"),
                    detailColor: savedRuntime?.proactiveEnabled == true ? NanoTheme.accent : NanoTheme.muted,
                    symbol: "slider.horizontal.3",
                    tone: .brand
                )
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("pa-proactive-planning-row")

            CrewdenDivider()
            NavigationLink { AgentChannelsView(client: client, agentID: agentID) } label: {
                CrewdenNavRow(title: L("外部通道", "Channels"), symbol: "antenna.radiowaves.left.and.right", tone: .neutral)
            }
            .buttonStyle(.plain)

            CrewdenDivider()
            NavigationLink { AgentEventSourcesView(client: client, agentID: agentID) } label: {
                CrewdenNavRow(title: L("外部事件源", "Event sources"), symbol: "bolt.horizontal.circle", tone: .warm)
            }
            .buttonStyle(.plain)

            CrewdenDivider()
            NavigationLink {
                AgentWorkView(client: client, agentID: agentID, canManage: true, onOpenChat: openChat, displayName: state?.binding?.display_name)
            } label: {
                CrewdenNavRow(title: L("工作记录", "Work records"), symbol: "clock.arrow.circlepath", tone: .brand)
            }
            .buttonStyle(.plain)

            CrewdenDivider()
            NavigationLink {
                AgentSkillsView(client: client, agentID: agentID, canManage: true, global: true, onOpenChat: openChat)
            } label: {
                CrewdenNavRow(title: L("技能使用情况", "Skill usage"), symbol: "sparkles", tone: .brand)
            }
            .buttonStyle(.plain)
        }
    }

    private func exclusions(_ binding: PersonalSettings.Binding, _ policy: PersonalAgentPolicy) -> some View {
        let exclusionTitle = L("排除的聊天", "Excluded conversations") + " · \(selection.count)"
        let eligibleChats = chats.filter { $0.id != binding.conversation_id && (query.isEmpty || $0.title.localizedCaseInsensitiveContains(query)) }
        return CrewdenSection(
            L("聊天观察范围", "Conversation access"),
            footer: L("选中的聊天会从助手的观察范围移除。", "Selected conversations are excluded from your assistant’s observation.")
        ) {
            Button {
                withAnimation(.easeInOut(duration: 0.16)) { showExclusions.toggle() }
            } label: {
                CrewdenRow(exclusionTitle, symbol: "eye.slash", tone: .neutral) {
                    Image(systemName: showExclusions ? "chevron.up" : "chevron.down")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(NanoTheme.muted)
                }
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(exclusionTitle)

            if showExclusions {
                CrewdenDivider()
                NanoSearchField(text: $query, prompt: L("查找聊天", "Find a conversation"))
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                ForEach(eligibleChats) { chat in
                    CrewdenDivider()
                    CrewdenToggleRow(
                        title: chat.title,
                        isOn: Binding(get: { selection.contains(chat.id) }, set: { excluded in
                            notice = nil
                            if excluded { selection.insert(chat.id) } else { selection.remove(chat.id) }
                        })
                    )
                    .accessibilityIdentifier("pa-exclude-" + chat.id)
                    .disabled(!current || busy)
                }
            }

            if selection != Set(policy.excluded_conversation_ids) {
                CrewdenDivider()
                Button(L("保存排除范围", "Save exclusions")) { Task { await savePolicy(policy) } }
                    .buttonStyle(.crewdenPrimaryFull)
                    .disabled(!current || busy)
                    .padding(14)
            }
        }
    }

    private var incidentSection: some View {
        CrewdenSection(L("风险事件", "Privacy incidents"), trailing: "\(incidents.count)") {
            ForEach(Array(incidents.enumerated()), id: \.element.id) { index, item in
                if index > 0 { CrewdenDivider() }
                let isExpanded = expandedIncidentID == item.id
                Button {
                    withAnimation(.easeInOut(duration: 0.16)) { expandedIncidentID = isExpanded ? nil : item.id }
                } label: {
                    CrewdenRow(item.actor_name, subtitle: "\(item.count) · " + actionLabel(item.status), symbol: "exclamationmark.shield", tone: .warm) {
                        Image(systemName: isExpanded ? "chevron.up" : "chevron.down").font(.caption.weight(.semibold)).foregroundStyle(NanoTheme.muted)
                    }
                }
                .buttonStyle(.plain)

                if isExpanded {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(item.reason).font(.caption).foregroundStyle(NanoTheme.ink).fixedSize(horizontal: false, vertical: true)
                        source(item.conversation_id, item.source_message_id)
                        if item.status == "open" {
                            VStack(alignment: .leading, spacing: 8) {
                                HStack(spacing: 8) {
                                    ForEach(["dismiss", "misunderstanding"], id: \.self) { action in
                                        Button(actionLabel(action)) {
                                            Task {
                                                await perform {
                                                    let _: PersonalIncident = try await client.send(base + "/incidents/" + agentSegment(item.id), body: ["action": action])
                                                }
                                            }
                                        }
                                        .buttonStyle(.crewdenOutline)
                                        .disabled(!current || busy)
                                    }
                                }
                                Button(actionLabel("block"), role: .destructive) {
                                    Task {
                                        await perform {
                                            let _: PersonalIncident = try await client.send(base + "/incidents/" + agentSegment(item.id), body: ["action": "block"])
                                        }
                                    }
                                }
                                .buttonStyle(.crewdenDestructive)
                                .disabled(!current || busy)
                            }
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.bottom, 12)
                }
            }
        }
    }

    private var blockedSection: some View {
        CrewdenSection(L("已限制的联系人", "Blocked contacts"), trailing: "\(blocked.count)") {
            ForEach(Array(blocked.enumerated()), id: \.element.id) { index, contact in
                if index > 0 { CrewdenDivider() }
                let isExpanded = expandedBlockedID == contact.id
                Button {
                    withAnimation(.easeInOut(duration: 0.16)) { expandedBlockedID = isExpanded ? nil : contact.id }
                } label: {
                    CrewdenRow(contact.actor_name, subtitle: contact.reason, symbol: "hand.raised.slash", tone: .danger) {
                        Image(systemName: isExpanded ? "chevron.up" : "chevron.down").font(.caption.weight(.semibold)).foregroundStyle(NanoTheme.muted)
                    }
                }
                .buttonStyle(.plain)

                if isExpanded {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(contact.evidence) { record in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(record.reason).font(.caption).foregroundStyle(NanoTheme.ink)
                                if let id = record.message_id { source(record.conversation_id, id, original: record.original) }
                            }
                        }
                        Button(L("解除联系限制", "Unblock contact")) {
                            Task {
                                await perform {
                                    let _: JSONValue = try await client.delete(base + "/blocked-contacts/" + agentSegment(contact.id))
                                }
                            }
                        }
                        .buttonStyle(.crewdenOutlineFull)
                        .disabled(!current || busy)
                    }
                    .padding(.horizontal, 14)
                    .padding(.bottom, 12)
                }
            }
        }
    }

    private func openChat(_ id: String) {
        openURL(client.baseURL.appending(path: "chat").appending(component: id))
    }

    private func actionLabel(_ value: String) -> String {
        switch value {
        case "dismiss": L("标记已阅", "Mark reviewed")
        case "misunderstanding": L("标记为误会", "Mark as misunderstanding")
        case "block": L("限制该联系人", "Block this contact")
        case "open": L("待处理", "Open")
        case "closed": L("已标记为误会", "Marked as misunderstanding")
        case "blocked": L("已限制", "Blocked")
        case "dismissed": L("已阅", "Reviewed")
        default: value
        }
    }

    private func source(_ chatID: String, _ messageID: String, original: Bool = true) -> some View {
        Button(original ? L("查看原消息", "View original message") : L("查看通知", "View notice")) {
            let chat = client.baseURL.appending(path: "chat").appending(component: chatID)
            openURL(chat.appending(queryItems: [.init(name: "message_id", value: messageID)]))
        }
        .buttonStyle(.crewdenChipAccent)
    }

    private func savePolicy(_ policy: PersonalAgentPolicy) async {
        let body: [String: JSONValue] = ["expected_revision": .number(Double(policy.revision)),
                                        "excluded_conversation_ids": .array(selection.sorted().map(JSONValue.string))]
        await perform {
            let _: PersonalAgentPolicy = try await client.send(base + "/policy", method: "PATCH", body: body)
        }
    }

    private func perform(_ operation: () async throws -> Void) async {
        guard current, !busy else { return }
        readGeneration = UUID()
        busy = true; notice = nil; actionError = nil
        var failure: String?
        do { try await operation() }
        catch { failure = agentError(error) }
        busy = false
        await refresh()
        if let failure { actionError = failure }
        else if current { notice = L("已保存", "Saved") }
    }

    private func refresh() async {
        guard !busy else { return }
        let generation = UUID()
        readGeneration = generation
        do {
            let latest: PersonalSettings = try await client.get(base)
            try Task.checkCancellation()
            guard readGeneration == generation else { return }
            guard let binding = latest.binding, ["active", "unavailable"].contains(binding.status), binding.agent_id == agentID, let policy = latest.policy else {
                clear(); ready = true; error = L("此个人助手已无法管理。", "This personal assistant is no longer available."); return
            }
            if binding.binding_id != state?.binding?.binding_id { clear() }
            async let conversationList: ItemsPage<Conversation> = client.get("/im/v1/conversations")
            async let incidentList: ItemsPage<PersonalIncident> = client.get(base + "/incidents")
            async let blockedList: ItemsPage<PersonalBlockedContact> = client.get(base + "/blocked-contacts")
            async let runtimeSnapshot: PersonalSavedRuntimeSettings? = try? client.get(agentPath(agentID) + "/settings", query: IMQuery.controlSettings(view: "saved"))
            let lists = try await (conversationList, incidentList, blockedList)
            let savedSettings = await runtimeSnapshot
            try Task.checkCancellation()
            guard readGeneration == generation else { return }
            if let previous = state?.policy, selection != Set(previous.excluded_conversation_ids) {
                selection = policy.rebasing(selection, from: previous)
            } else { selection = Set(policy.excluded_conversation_ids) }
            if state == nil || name == state?.binding?.display_name { name = binding.display_name }
            state = latest; savedRuntime = savedSettings; chats = lists.0.items; incidents = lists.1.items; blocked = lists.2.items
            let nodeOnline = binding.status == "active" && savedSettings?.node?.state != "offline"
            current = nodeOnline; ready = true; error = nil
        } catch {
            guard !Task.isCancelled, readGeneration == generation else { return }
            if let api = error as? APIError, [401, 403, 404].contains(api.status) { clear() }
            current = false; self.error = agentError(error)
        }
    }

    private func clear() {
        state = nil; savedRuntime = nil; selection = []; chats = []; incidents = []; blocked = []; name = ""; current = false; notice = nil; actionError = nil
    }
}
