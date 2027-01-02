import SwiftUI

struct AgentLiveModels: Decodable, Sendable {
    var platform_default_model: String?
    var tool_approval_model: String? = nil
    var models: [AgentModelOption]
    var worker_runtimes: [WorkerRuntimeCatalogItem]? = nil
    var main_runtimes: [WorkerRuntimeCatalogItem]? = nil
    var guardrail: GuardrailStatus? = nil

    func asModelCapabilities(nodeID: String) -> AgentCapabilities {
        AgentCapabilities(
            node_id: nodeID,
            models: models,
            skills: [],
            tools: [],
            platform_default_model: platform_default_model,
            tool_approval_model: tool_approval_model,
            default_workspace_template: nil,
            features: [],
            worker_runtimes: worker_runtimes,
            main_runtimes: main_runtimes,
            guardrail: guardrail
        )
    }
}

struct AgentConfigSnapshot: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlSettings]
    struct Node: Decodable, Sendable { let state: String }
    let node: Node?
    let config: AgentConfig
    let display: AgentSettingsRead<JSONValue>
    let live_capabilities: AgentCapabilities?
    let live_models: AgentLiveModels?
    let pending_operation: AgentPendingOperation?
    let ready: Bool
}

@MainActor
enum ActiveAgentConfigScreen {
    struct DesktopContext {
        var computerName: String
        var permissions: DesktopPermissions?
        var desiredComputerUse: Bool?
    }
    static var activeAgentID: String?
    static var activeViewToken: UUID?
    static var cachedDisplayNames: [String: String] = [:]
    static var cachedDesktopContext: [String: DesktopContext] = [:]
}

enum AgentConfigSaveOutcome: Equatable {
    case saved
    case needsRuntimeSwitch
    case needsScopeWiden
    case conflicted
    case pending
    case blocked
    case failed
}

struct AgentSignatureField: View {
    @Binding var draft: AgentDraft
    let saved: AgentConfig?
    @State private var help = false

    private var value: String {
        if case .manual(let text) = draft.signatureIntent { return text }
        return saved?.signature ?? ""
    }

    private var automatic: Bool {
        draft.supportsAutomaticSignature && (draft.signatureIntent.map { $0 == .auto } ?? (saved == nil || saved?.signature_source == "auto"))
    }

    private func edit(_ text: String) {
        let restored = saved?.signature_source == "manual" && text == saved?.signature
        draft.signatureIntent = restored ? nil : .manual(text)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack {
                Button { help.toggle() } label: {
                    HStack(spacing: 4) {
                        Text(L("个性签名", "Signature")).foregroundStyle(NanoTheme.ink)
                        Image(systemName: "questionmark.circle")
                    }
                }
                .accessibilityLabel(L("关于个性签名", "About signatures"))
                Spacer()
                if draft.supportsAutomaticSignature {
                    Button {
                        draft.signatureIntent = saved?.signature_source == "auto" && saved?.signature_status != "failed" ? nil : .auto
                    } label: {
                        Label(L("AI 生成", "Generate with AI"), systemImage: "sparkles")
                    }
                    .disabled(draft.signatureIntent == .auto || (automatic && saved?.signature_source == "auto" && saved?.signature_status != "failed"))
                }
            }
            .font(.subheadline.weight(.medium))
            .tint(NanoTheme.accent)
            if help {
                Text(L("能看到这位助手的人都能看到签名。", "Anyone who can see this assistant can see its signature."))
                if draft.supportsAutomaticSignature {
                    Text(L("AI 根据名字和角色约定更新签名。手写或清空后，自动更新会停止。", "AI uses the name and role. Writing or clearing the signature stops updates."))
                }
            }
            HStack {
                TextField(L("比如，帮你把灵感整理成读书笔记", "I turn your ideas into reading notes"), text: Binding(get: { value }, set: { edit($0) }))
                    .font(.subheadline)
                    .foregroundStyle(NanoTheme.ink)
                    .accessibilityLabel(L("个性签名", "Signature"))
                    .accessibilityIdentifier("agent-signature")
                if !value.isEmpty || (automatic && (help || saved != nil)) {
                    Button { edit("") } label: {
                        Image(systemName: "xmark.circle.fill").font(.body).foregroundStyle(NanoTheme.muted)
                    }
                    .accessibilityLabel(automatic ? L("清空并关闭自动更新", "Clear and turn off updates") : L("清空签名", "Clear signature"))
                }
            }
            .padding(10)
            .background(NanoTheme.surface, in: RoundedRectangle(cornerRadius: 10))
            .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(NanoTheme.border, lineWidth: 1) }
            if !draft.signatureIsValid {
                Text(L("签名请写在一行内，最多 80 个字符。", "Use one line, up to 80 characters.")).foregroundStyle(.red)
            } else if draft.signatureIntent == nil, let saved, saved.signature_source == "legacy", !saved.description.isEmpty {
                Text(L("旧介绍仅自己可见 · ", "Private description · ") + saved.description)
                Button(L("用作签名", "Use as signature")) {
                    edit(saved.description.components(separatedBy: .newlines).joined(separator: " "))
                }.tint(NanoTheme.accent)
            } else if automatic {
                if draft.signatureIntent == .auto {
                    Text(saved == nil ? L("创建后自动生成，未写角色约定时留空。", "Generated after creation if a role is set.") : L("保存后开启自动生成，未写角色约定时留空。", "Save to enable AI generation. A role is required."))
                } else if saved?.signature_status == "pending" {
                    Text(L("正在生成签名…", "Generating signature…"))
                } else if saved?.signature_status == "failed" {
                    Text(L("生成失败，可再点 AI 生成并保存。", "Generation failed. Choose Generate with AI and save to retry."))
                } else if help {
                    Text(value.isEmpty ? L("写下角色约定后自动生成。", "Add a role to generate a signature.") : L("自动更新已开启", "Automatic updates are on"))
                }
            } else if draft.signatureIntent == .manual("") && draft.supportsAutomaticSignature {
                Text(L("保存后清空签名并停止自动更新。", "Save to clear the signature and stop automatic updates."))
            }
        }
        .font(.caption)
        .foregroundStyle(NanoTheme.muted)
    }
}

enum AgentConfigEntry: Hashable {
    case settings, abilities, automation

    func includesFeature(_ key: String) -> Bool {
        guard !["memory_curation", "skill_creation"].contains(key) else { return false }
        return ["heartbeat", "cron_scheduling"].contains(key) ? self == .automation : self == .abilities
    }

    var title: String {
        switch self {
        case .settings: L("助手设置", "Assistant settings")
        case .abilities: L("能力", "Capabilities")
        case .automation: L("自动化", "Automation")
        }
    }
}

struct AgentConfigView: View {
    let client: IMClient; let agentID: String
    var personal = false
    var onDeleted: (() -> Void)? = nil
    var entry: AgentConfigEntry = .settings
    var onOpenChat: (@MainActor (String) -> Void)? = nil
    var onArrange: (@MainActor () async -> Void)? = nil
    @State private var leavingForChat = false
    @Environment(\.teamDiscoveryEnabled) private var teamDiscoveryEnabled
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.scenePhase) private var scenePhase
    @State private var capabilityToast: CapabilityToastMessage?
    @State private var checkingCapability = false
    @State private var config: AgentConfig?
    @State private var draft = AgentDraft()
    @State private var capabilities: AgentCapabilities?
    @State private var liveModels: AgentLiveModels?
    @State private var settingsRead: AgentSettingsRead<JSONValue>?
    @State private var ready = false
    @State private var nodeOnline = false
    @State private var nodeState: String? = nil
    @State private var error: String?
    @State private var errorDiagnostic: String?
    @State private var errorRecoveryAction: AgentConfigErrorRecoveryAction?
    @State private var jumpToDeletionTrigger = 0
    @State private var capabilityError: String?
    @State private var loadingCapabilities = false
    @State private var timeoutRetryCount = 0
    @State private var timeoutRetrying = false
    @State private var timeoutRetryTask: Task<Void, Never>?
    @State private var busy = false
    @State private var pending = false
    @State private var pendingOperation: AgentPendingOperation? = nil
    @ObservedObject private var capQueueStore = AgentCapabilityQueueStore.shared
    @State private var viewToken = UUID()
    @State private var capabilityUsageTask: Task<Void, Never>? = nil
    @State private var refreshingPermissions = false
    @State private var retryingDesktopControl = false
    @State private var desktopControlError: String? = nil
    @State private var conflicted = false
    @State private var currentConfig: AgentConfig?
    @State private var confirmLeave = false
    @State private var confirmScopeWiden = false
    @State private var confirmRuntimeSwitch = false
    @State private var runtimeCheck = RuntimeCheck()
    @State private var testingModel = false
    @State private var modelTest = RuntimeCheck()
    @State private var switchMessage: String?
    private var global: Bool { personal || config?.work_mode == "global" }
    private var changesEngine: Bool {
        guard global, let config else { return false }
        return (config.main_runtime ?? "dsh") != draft.main_runtime || (config.default_model ?? "") != draft.default_model
    }
    private var runtimeNode: String { config?.node_id ?? capabilities?.node_id ?? "" }
    private var candidate: RuntimeCandidate { .init(node: runtimeNode, draft: draft) }
    private var currentEngine: String {
        RuntimeCandidate(node: runtimeNode, draft: config?.draft ?? draft).label(catalog.external, defaultModel: modelCapabilities?.platform_default_model)
    }
    private var targetEngine: String { candidate.label(catalog.external, defaultModel: modelCapabilities?.platform_default_model) }

    @State private var preview: AgentPrompt?
    @State private var saved = false
    @State private var lifecycleUserID: String?
    @State private var lifecycleContact: Contact?
    @State private var personalComputerName: String?
    @State private var deleting = false
    @State private var roleHasUnsavedChanges = false
    @State private var showFallbacks = false
    @State private var showOwnership = false
    @State private var showOfflineCapabilities = false
    @State private var addingFallback = ""

    private var dirty: Bool {
        guard let config else { return false }
        return draft.editableValues(capabilities: capabilities, personal: personal)
            != config.draft.editableValues(capabilities: capabilities, personal: personal)
    }

    private var heartbeatFormDirty: Bool {
        guard let config else { return false }
        return draft.heartbeat != config.draft.heartbeat
    }

    private var settingsFormDirty: Bool {
        guard let config else { return false }
        let saved = config.draft
        return draft.display_name != saved.display_name
            || draft.signatureIntent != nil
            || draft.collaboration_scope != saved.collaboration_scope
            || draft.main_runtime != saved.main_runtime
            || draft.default_model != saved.default_model
            || draft.model_fallbacks != saved.model_fallbacks
            || draft.reasoning_effort != saved.reasoning_effort
            || draft.execution_mode != saved.execution_mode
            || draft.worker_policy != saved.worker_policy
            || roleHasUnsavedChanges
    }

    private var formDirty: Bool {
        switch entry {
        case .settings: return settingsFormDirty
        case .automation: return heartbeatFormDirty
        case .abilities: return false
        }
    }

    private var capQueue: [LocalCapabilityOperation] {
        capQueueStore.items(for: agentID)
    }

    private var resolvedComputerName: String {
        AgentCapabilityQueueStore.firstNonEmpty(
            lifecycleContact?.node_name,
            config?.node_name,
            personalComputerName,
            config?.node_id
        )
    }

    private var hasActivePendingCap: Bool {
        pendingOperation != nil || capQueue.contains { $0.phase != .error }
    }

    private var testDisabled: Bool {
        basicDisabled || runtimeNode.isEmpty || runtimeCheck.busy ||
        config?.lifecycle_disabled == true || config?.lifecycle_stopping == true
    }
    private var basicDisabled: Bool { !nodeOnline || pending || busy || conflicted || deleting }
    private var configurationDisabled: Bool { (!ready && capabilities == nil) || !nodeOnline || busy || conflicted || deleting }
    private var modelCapabilities: AgentCapabilities? {
        capabilities ?? liveModels?.asModelCapabilities(nodeID: config?.node_id ?? "")
    }
    private var hasCapabilityOrEnvironmentDiff: Bool {
        guard let config else { return false }
        let saved = config.draft
        return draft.features != saved.features
            || Set(draft.tool_allowlist) != Set(saved.tool_allowlist)
            || Set(draft.skills) != Set(saved.skills)
            || draft.execution_mode != saved.execution_mode
            || draft.main_runtime != saved.main_runtime
    }

    private var serverRevokedRuntimes: [String] {
        settingsRead?.data?["revoked_runtimes"].agentArray.map(\.agentString).filter { !$0.isEmpty } ?? []
    }

    private var canSave: Bool {
        if draft.main_runtime != (config?.main_runtime ?? "dsh"), !catalog.allows(draft.main_runtime) { return false }
        let workerPolicyInvalid = draft.workerPolicyValidationError(capabilities: modelCapabilities, personal: personal, serverRevoked: serverRevokedRuntimes) != nil
        let gateOpen = hasCapabilityOrEnvironmentDiff ? ready : (nodeOnline && (ready || liveModels != nil || config != nil))
        return gateOpen && !busy && !runtimeCheck.busy && !modelTest.busy && !pending && !conflicted && !deleting && dirty && !workerPolicyInvalid && draft.signatureIsValid && !checkingCapability && !draft.display_name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var isExternalCli: Bool { draft.main_runtime != "dsh" }
    private var catalog: MainRuntimeCatalog { modelCapabilities?.runtimeCatalog ?? .init(hasAPI: false, entries: nil) }
    private var models: [AgentModelOption] { modelCapabilities?.models(for: draft.main_runtime) ?? [] }
    private var activeDefaultModel: String? { modelCapabilities?.defaultModel(for: draft.main_runtime) }
    private var reasoning: AgentModelOption.Reasoning? {
        models.first { $0.name == (draft.default_model.isEmpty ? activeDefaultModel : draft.default_model) }?.reasoning
    }
    private var defaultModelLabel: String {
        if isExternalCli {
            return L("跟随引擎默认", "Engine default") + (activeDefaultModel.map { " · " + modelLabel($0) } ?? "")
        }
        return activeDefaultModel.map(modelLabel) ?? "—"
    }
    private func modelLabel(_ name: String) -> String { models.first { $0.name == name }?.displayLabel ?? name }

    private var heroAvatarIdentity: AvatarIdentity {
        AvatarIdentity.actor(ActorRef(
            type: "agent",
            id: agentID,
            display_name: config?.display_name ?? draft.display_name,
            role: personal ? "personal" : nil,
            avatar_variant: config?.avatar_variant
        ))
    }

    var body: some View {
        ScrollViewReader { proxy in
            CrewdenFormPage {
                if entry == .settings { heroCard.id("hero-deletion-section") }
                if let config {
                    if let settingsRead, settingsRead.source != "current", !nodeOnline {
                        offlineDetails(settingsRead)
                    }
                    switch entry {
                    case .settings:
                        if teamDiscoveryEnabled || (personal && isExternalCli) { scopeSection }
                        AgentRoleEditor(
                            client: client,
                            agentID: agentID,
                            online: lifecycleContact?.status == "online" && !deleting,
                            hasUnsavedChanges: $roleHasUnsavedChanges
                        )
                        modelAndEngineSection(config).id("runtime-settings")
                        ownershipSection(config)
                        connections
                    case .abilities:
                        if let capabilityError, nodeOnline, !pending, !ready {
                            CrewdenFeedbackBanner(error: capabilityError, retryTitle: loadingCapabilities ? nil : L("刷新状态", "Refresh status")) {
                                timeoutRetryCount = 0
                                timeoutRetryTask?.cancel()
                                Task { await load() }
                            }
                        }
                        capabilityGridSection
                        featureSection
                    case .automation:
                        if let capabilityError, nodeOnline, !pending, !ready {
                            CrewdenFeedbackBanner(error: capabilityError, retryTitle: loadingCapabilities ? nil : L("刷新状态", "Refresh status")) {
                                timeoutRetryCount = 0
                                timeoutRetryTask?.cancel()
                                Task { await load() }
                            }
                        }
                        automationSection
                    }
                    statusAndActionsSection
                } else {
                    if let error {
                        CrewdenFeedbackBanner(error: error, retryTitle: L("重试", "Retry")) {
                            Task { await load() }
                        }
                    } else {
                        CrewdenLoadingCard(title: L("正在读取助手配置…", "Loading assistant configuration…"))
                    }
                }
            } footer: {
                if entry == .settings || (entry == .automation && heartbeatFormDirty) {
                    VStack(spacing: 0) {
                        switchFeedback?.padding(.horizontal, 16).padding(.vertical, 8).background(NanoTheme.surface)
                        CrewdenSaveBar(
                            dirty: formDirty && !pending && !conflicted,
                            canSave: canSave,
                            busy: busy,
                            onDiscard: discardDraft,
                            onSave: { Task { await save() } }
                        )
                    }
                }
            }
            .onChange(of: error) { _, value in if value != nil { proxy.scrollTo("configuration-status", anchor: .top) } }
            .onChange(of: runtimeCheck.issue) { _, issue in
                if issue != nil { proxy.scrollTo("runtime-settings", anchor: .top) }
            }
            .onChange(of: jumpToDeletionTrigger) { _, _ in
                withAnimation { proxy.scrollTo("hero-deletion-section", anchor: .top) }
            }
            .onChange(of: conflicted) { _, value in if value { proxy.scrollTo("configuration-status", anchor: .top) } }
            .onChange(of: currentConfig?.profile_version) { _, value in
                if value != nil { proxy.scrollTo("configuration-status", anchor: .top) }
            }
            .onChange(of: saved) { _, value in if value { proxy.scrollTo("configuration-status", anchor: .top) } }
        }
        .onChange(of: draft) { runtimeCheck.cancel(client) }
        .onChange(of: config?.profile_version) { runtimeCheck.cancel(client); modelTest.cancel(client); testingModel = false }
        .onChange(of: config?.display_name) { _, name in
            if let name, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                ActiveAgentConfigScreen.cachedDisplayNames[agentID] = name
            }
        }
        .onAppear {
            if let name = config?.display_name, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                ActiveAgentConfigScreen.cachedDisplayNames[agentID] = name
            }
            ActiveAgentConfigScreen.activeAgentID = agentID
            ActiveAgentConfigScreen.activeViewToken = viewToken
            // Only advance an already-hydrated view (never seed `config` while `draft` is still blank).
            if let current = config,
               let latest = capQueueStore.latestServerBase(for: agentID),
               latest.profile_version > current.profile_version {
                config = latest
                reprojectCapabilityDraft()
            }
            syncCapabilityQueueContext()
        }
        .onDisappear {
            if ActiveAgentConfigScreen.activeViewToken == viewToken {
                ActiveAgentConfigScreen.activeAgentID = nil
                ActiveAgentConfigScreen.activeViewToken = nil
            }
            capQueueStore.detachView(agentID: agentID, viewToken: viewToken)
            capabilityUsageTask?.cancel()
            capabilityUsageTask = nil
            checkingCapability = false
            timeoutRetryTask?.cancel()
            runtimeCheck.cancel(client)
            modelTest.cancel(client)
        }
        .onChange(of: teamDiscoveryEnabled) { _, enabled in
            if !enabled, let config { draft.collaboration_scope = config.collaboration_scope }
        }
        .capabilityToast($capabilityToast)
        .onChange(of: dirty) { _, changed in if changed { saved = false } }
        .navigationTitle(entry.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .navigationBarBackButtonHidden(protectDraft)
        .interactiveDismissDisabled(protectDraft)
        .toolbar {
            if protectDraft {
                ToolbarItem(placement: .navigation) {
                    Button(L("返回", "Back")) { leavingForChat = false; confirmLeave = true }
                        .disabled(busy)
                }
            }
            if onArrange != nil {
                ToolbarItem(placement: .primaryAction) {
                    Button { requestChat() } label: { Label(L("发消息", "Message"), systemImage: "bubble.left") }
                        .disabled(busy || config == nil)
                }
            }
        }
        .confirmationDialog(
            L("「\(entry.title)」有未保存的修改", "Unsaved changes in \(entry.title)"),
            isPresented: $confirmLeave, titleVisibility: .visible) {
            Button(L("放弃修改并离开", "Discard changes and leave"), role: .destructive) {
                if leavingForChat { leaveForChat() } else { dismiss() }
            }
            Button(L("继续编辑", "Keep editing"), role: .cancel) {}
        }
        .confirmationDialog(L("确认放宽协作范围？", "Confirm widening collaboration scope?"), isPresented: $confirmScopeWiden, titleVisibility: .visible) {
            Button(L("确认放宽并保存", "Confirm and save")) { Task { await save(confirmedScopeWiden: true, confirmedRuntimeSwitch: true) } }
        } message: {
            Text(scopeWidenMessage)
        }
        .alert(L("确认切换主运行引擎？", "Confirm switching main runtime?"), isPresented: $confirmRuntimeSwitch) {
            Button(L("取消", "Cancel"), role: .cancel) {}
            Button(L("确认切换并保存", "Confirm switch and save")) { Task { await save(confirmedRuntimeSwitch: true) } }
        } message: {
            Text(runtimeSwitchMessage)
        }
        .sheet(item: $preview) { value in AgentTextSheet(title: L("提示词预览", "Prompt preview"), text: value.prompt, preview: true) }
        .task { lifecycleUserID = await client.session.currentUser()?.owner_id; await load() }
        .onChange(of: lifecycleContact?.status) { old, new in
            if new != "online" { ready = false }
            if old != nil && old != new { Task { await load() } }
        }
        .refreshable { await load() }
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                lifecycleContact = try? await client.agentContact(id: agentID, userID: lifecycleContact?.user_id)
                try? await Task.sleep(for: .seconds(3))
            }
        }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active,
                  entry == .abilities,
                  nodeOnline,
                  draft.effectiveFeatures(capabilities: capabilities, personal: personal)["computer_use"] == true,
                  let perms = capabilities?.desktop_permissions,
                  perms.needsAttention || perms.resolvedState == "starting" else { return }
            Task { await refreshPermissionsNow() }
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenContactStatus)) { note in
            guard note.object as? IMClient === client,
                  let data = note.userInfo?["data"] as? JSONValue,
                  let map = data.objectValue,
                  map["agent_id"]?.stringValue == agentID else { return }
            if let current = lifecycleContact {
                lifecycleContact = current.applyingStatusEvent(map)
            }
            if let status = map["status"]?.stringValue, ["online", "offline", "degraded"].contains(status) {
                nodeState = status
                nodeOnline = status == "online"
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenAgentConfigUpdated)) { note in
            guard note.object as? IMClient === client,
                  let data = note.userInfo?["data"] as? JSONValue,
                  data["agent_id"].stringValue == agentID else { return }
            let eventOpId = data["operation_id"].stringValue
            let eventStatus = data["status"].stringValue
            let eventMessage = data["message"].stringValue
            let eventErrorCode = data["error_code"].stringValue
            if let eventStatus {
                capQueueStore.recordServerOutcome(operationID: eventOpId, status: eventStatus, message: eventMessage, errorCode: eventErrorCode)
            }
            if eventStatus == "rejected" {
                capQueueStore.markRejected(agentID: agentID, operationID: eventOpId, message: eventMessage, errorCode: eventErrorCode)
            }
            if eventStatus == "rejected" && !pending && pendingOperation == nil && capQueue.isEmpty {
                return
            }
            Task { await loadFullSettings(preserveError: true) }
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenAgentLifecycleChanged)) { note in
            guard note.object as? IMClient === client,
                  let snapshot = note.agentLifecycleSnapshot,
                  snapshot.agent_id == agentID else { return }
            let flags = snapshot.lifecycleFlags
            if var current = lifecycleContact {
                current.lifecycle_disabled = flags.disabled
                current.lifecycle_stopping = flags.stopping
                lifecycleContact = current
            }
            if var currentConfig = config {
                currentConfig.lifecycle_disabled = flags.disabled
                currentConfig.lifecycle_stopping = flags.stopping
                config = currentConfig
            }
        }
    }

    private var switchFeedback: RuntimeFeedback? {
        guard changesEngine && !pending && !conflicted else { return nil }
        return RuntimeFeedback(client: client, check: runtimeCheck, intent: .change, target: targetEngine, current: currentEngine,
            startsNewSession: (config?.main_runtime ?? "dsh") != draft.main_runtime) {
                Task { await save(confirmedScopeWiden: true, allow: true) }
            }
    }

    private var runtimeSwitchMessage: String {
        let selection = currentEngine + " → " + targetEngine
        let handoff = L("新引擎会从近期对话摘要开始。工作文件、记忆、技能和定时任务都会保留。", "The new engine starts with a summary of your recent conversation. Files, memories, skills and schedules are preserved.")
        return [selection, handoff].filter { !$0.isEmpty }.joined(separator: "\n")
    }
    private var protectDraft: Bool { formDirty }

    private func requestChat() {
        if protectDraft {
            leavingForChat = true
            confirmLeave = true
        } else {
            leaveForChat()
        }
    }

    private func leaveForChat() {
        dismiss()
        Task { await onArrange?() }
    }

    private var scopeWidenMessage: String {
        personal
            ? L("确认将个人助手切换为「团队公开」？切换后团队同事可发现并与该助手对话；你的私人会话与个人助手工作记录仍仅你本人可见。", "Switch your personal assistant to Team public? Teammates will be able to find and chat with it; your private chat and personal assistant Work stay visible only to you.")
            : config?.work_mode == "global"
              ? L("放宽全局助手协作范围后，授权范围内的成员可查看其完整全局工作记录与轨迹（含此前私有记录）。", "Widening this Global assistant’s scope lets eligible members view its full Global Work and trajectories, including earlier private task history.")
              : L("放宽后授权范围内的同事可发现并发起会话；你此前的私有单聊历史不会公开。", "Eligible teammates will be able to discover and chat with this assistant; your existing private direct chat history remains private.")
    }

    // MARK: - Section 1: Unified Identity & Lifecycle Hero Card

    private var heroCard: some View {
        let effectiveNodeStatus = lifecycleContact?.status ?? nodeState
        let displayStatus: AgentDisplayStatusContract? = {
            if let contact = lifecycleContact {
                return contact.displayStatus
            }
            if let config {
                return resolveAgentDisplayStatus(
                    nodeStatus: nodeState,
                    healthState: config.health?.state,
                    lifecycleDisabled: config.lifecycle_disabled == true,
                    lifecycleStopping: config.lifecycle_stopping == true,
                    isDeleted: false,
                    runtimeUnavailable: config.runtime_unavailable == true
                )
            }
            return nil
        }()
        let deviceStatus = resolveDeviceConnectivity(effectiveNodeStatus)
        let online = deviceStatus == .online
        let deviceAttribution = deviceConnectivityAttribution(
            nodeName: lifecycleContact?.node_name ?? personalComputerName,
            status: deviceStatus
        )

        return CrewdenHeroCard(tint: personal ? NanoTheme.softAccent.opacity(0.70) : assistantPaper(agentID, config?.avatar_variant)) {
            HStack(alignment: .center, spacing: 12) {
                AvatarView(id: heroAvatarIdentity, size: 56, presence: displayStatus.flatMap(resolveAgentAvatarDot))
                VStack(alignment: .leading, spacing: 6) {
                    if let config {
                        TextField(L("助手名称", "Assistant name"), text: $draft.display_name)
                            .font(.headline)
                            .foregroundStyle(NanoTheme.ink)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(NanoTheme.surface.opacity(personal ? 0.55 : 0.85), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay {
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .strokeBorder(NanoTheme.border.opacity(0.8), lineWidth: 1)
                            }
                            .disabled(personal || basicDisabled)
                            .accessibilityLabel(L("名称", "Name"))
                        Text(config.agent_id).font(.caption).foregroundStyle(NanoTheme.muted).textSelection(.enabled)
                    } else {
                        Text(agentID).font(.headline).foregroundStyle(NanoTheme.ink)
                    }
                    HStack(spacing: 6) {
                        if let displayStatus {
                            CrewdenStatusPill(
                                text: agentDisplayStatusLabel(displayStatus),
                                tone: agentDisplayStatusTone(displayStatus),
                                dot: agentDisplayStatusDotColor(displayStatus)
                            )
                        }
                        if personal {
                            CrewdenStatusPill(text: L("个人助手", "Personal"), tone: .brand)
                        }
                    }
                    if let deviceAttribution {
                        Label(deviceAttribution, systemImage: "desktopcomputer")
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                    }
                }
            }

            if let config, !personal {
                AgentSignatureField(draft: $draft, saved: config)
                    .disabled(basicDisabled)
            }

            Rectangle().fill(NanoTheme.border.opacity(0.65)).frame(height: 0.5)

            AgentLifecycleControls(
                client: client,
                agentID: agentID,
                canManage: lifecycleUserID != nil && config?.owner_id == lifecycleUserID,
                online: online,
                configuration: true,
                displayName: config?.display_name ?? agentID,
                deletionName: config?.display_name ?? agentID,
                personal: personal,
                deletionInProgress: $deleting,
                onDeleted: {
                    onDeleted?()
                    dismiss()
                }
            )
        }
    }

    // MARK: - Section 2: Offline / Cached Snapshot Card

    private func offlineDetails(_ settingsRead: AgentSettingsRead<JSONValue>) -> some View {
        CrewdenSection(L("离线配置摘要", "Offline configuration summary")) {
            VStack(alignment: .leading, spacing: 8) {
                AgentSettingsNotice(read: settingsRead)
            }
            .padding(14)

            if let data = settingsRead.data {
                let labels = data["models"].agentArray.map { $0["display_name"].stringValue ?? $0["name"].agentString }.joined(separator: " · ")
                if !labels.isEmpty {
                    CrewdenDivider()
                    CrewdenKeyValueRow(label: L("已知模型", "Reported models"), value: labels)
                }
                CrewdenDivider()
                Button {
                    withAnimation(.easeInOut(duration: 0.16)) { showOfflineCapabilities.toggle() }
                } label: {
                    CrewdenRow(L("已报告的能力", "Reported capabilities"), symbol: "list.bullet.rectangle", tone: .neutral) {
                        Image(systemName: showOfflineCapabilities ? "chevron.up" : "chevron.down")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(NanoTheme.muted)
                    }
                }
                .buttonStyle(.plain)

                if showOfflineCapabilities {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(["tools", "skills", "features"], id: \.self) { field in
                            ForEach(data[field].agentArray.indices, id: \.self) { index in
                                let option = data[field].agentArray[index]
                                let label = option["name"].stringValue ?? agentFeatureName(option["key"].agentString)
                                let enabled = option["enabled"].boolValue
                                CrewdenDivider()
                                CrewdenKeyValueRow(
                                    label: label,
                                    value: enabled.map { $0 ? L("开启", "On") : L("关闭", "Off") } ?? (field == "tools" ? L("允许", "Allowed") : "—")
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: - Section 3: Collaboration Scope

    private var scopeSection: some View {
        let options: [CrewdenSegmentOption<String>] = personal
            ? [
                CrewdenSegmentOption(value: "team", title: L("团队公开", "Team public")),
                CrewdenSegmentOption(value: "owner_only", title: L("私有", "Private")),
            ]
            : [
                CrewdenSegmentOption(value: "team", title: L("团队公开", "Team public")),
                CrewdenSegmentOption(value: "project", title: L("项目级", "Project")),
                CrewdenSegmentOption(value: "owner_only", title: L("私有", "Private")),
            ]

        let explanation: String = {
            if draft.collaboration_scope == "owner_only" {
                return personal
                    ? L("对团队隐藏且不对外发言；仍按聊天访问范围静默观察你参与的聊天并向你汇报。切为私有时自动退出外部群并冻结同事历史私聊。", "Hidden from teammates and never messages externally; still observes allowed chats. Switching to Private exits external groups and makes teammate direct chats read-only.")
                    : L("仅与你及名下助手通信或组建内部私密群；切为私有时自动退出外部群并冻结同事历史私聊。", "Collaborates only with you and your assistants. Switching to Private exits external groups and makes teammate direct chats read-only.")
            }
            if draft.collaboration_scope == "project" {
                return L("仅面向与该助手共处私密群的项目同事开放发现与单聊（全局模式下含工作记录）；离开全部共用私密群后自动冻结。", "Visible only to teammates sharing an active private group; freezes automatically when no private group is shared.")
            }
            return L("团队同事可发现并私聊该助手，也可拉入协作群；私聊、@ 或回复会及时提醒。", "Teammates can find and message this assistant or add it to groups.")
        }()

        return CrewdenSection(
            L("协作范围", "Collaboration scope"),
            footer: teamDiscoveryEnabled ? explanation : nil,
            contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)
        ) {
            VStack(alignment: .leading, spacing: 10) {
                if teamDiscoveryEnabled {
                    CrewdenSegmentControl(options: options, selection: $draft.collaboration_scope, disabled: basicDisabled)
                }
                if personal && isExternalCli && teamDiscoveryEnabled {
                    PersonalAssistantPrivacyNote(
                        notice: draft.collaboration_scope == "team" ? .team : .privateForwarding,
                        guardrail: capabilities?.guardrail ?? liveModels?.guardrail ?? GuardrailStatus.decode(from: settingsRead?.data?["guardrail"]),
                        offline: !nodeOnline,
                        client: client,
                        nodeID: runtimeNode,
                        onSwitchToPrivate: !basicDisabled ? { draft.collaboration_scope = "owner_only" } : nil
                    )
                }
            }
        }
    }

    // MARK: - Section 4: Model & Background Engines

    private func connectionControls(_ config: AgentConfig) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(L("当前配置 · ", "Current · ") + currentEngine).font(.footnote).foregroundStyle(NanoTheme.muted)
                Spacer()
                if !testingModel && lifecycleUserID != nil && config.owner_id == lifecycleUserID {
                    Button(L("测试模型", "Test model")) { testingModel = true }
                        .accessibilityIdentifier("agent-test-model")
                        .disabled(testDisabled)
                }
            }
            if testingModel {
                RuntimeFeedback(client: client, check: modelTest, intent: .test, target: currentEngine)
                if !modelTest.busy {
                    HStack {
                        Button(L("开始测试", "Start test")) {
                            let current = RuntimeCandidate(node: runtimeNode, draft: config.draft)
                            Task { await modelTest.testModel(client, candidate: current) }
                        }
                        .accessibilityIdentifier("agent-start-model-test")
                        .disabled(testDisabled)
                        Button(modelTest.issue != nil || modelTest.testPassed ? L("关闭", "Close") : L("取消", "Cancel")) {
                            modelTest.cancel(client)
                            testingModel = false
                        }
                    }
                }
            }
        }.font(.footnote).buttonStyle(.borderless).padding(14)
    }

    private func setupLink(_ purpose: ModelSetupLink.Purpose) -> some View {
        ModelSetupLink(client: client, nodeID: runtimeNode, nodeName: lifecycleContact?.node_name ?? config?.node_name ?? personalComputerName, purpose: purpose) { requested, model in
            guard requested == runtimeNode else { return }
            await loadFullSettings()
            guard requested == runtimeNode, ready && nodeOnline && !conflicted && config?.owner_id == lifecycleUserID, let capabilities, let model else { return }
            if !draft.useConfiguredModel(model, fallback: purpose == .fallback, capabilities: capabilities) {
                error = L("请从最新列表选择有效的模型，主模型和备用模型不能重复。", "Choose an available model. Primary and fallback models must be distinct.")
            }
        }
        .disabled(configurationDisabled || config?.owner_id != lifecycleUserID)
        .padding(.horizontal, 14)
    }

    private func modelAndEngineSection(_ config: AgentConfig) -> some View {
        let selectedModelDisplay = draft.default_model.isEmpty ? defaultModelLabel : modelLabel(draft.default_model)
        let reasoningDisplay: String = {
            if reasoning?.kind == "selectable" {
                return draft.reasoning_effort.isEmpty
                    ? (L("模型默认", "Model default") + (reasoning?.default.map { " · \(reasoningLevelLabel($0))" } ?? ""))
                    : reasoningLevelLabel(draft.reasoning_effort)
            }
            return draft.reasoning_effort.isEmpty ? L("模型固定或未报告", "Fixed or unreported") : reasoningLevelLabel(draft.reasoning_effort)
        }()

        return CrewdenSection(L("模型与执行", "Model & execution"), footer: global && draft.execution_mode == .super
            ? L("主引擎负责对话和决策。遇到耗时的任务，助手可交给后台引擎处理。", "The main engine handles conversations and decisions. Background engines can take on longer tasks.")
            : L("主引擎负责对话和决策。", "The main engine handles conversations and decisions.")) {
            if global { connectionControls(config) }
            if capabilities != nil {
                RuntimePicker(catalog: catalog, runtime: draft.main_runtime, client: client, nodeID: runtimeNode,
                              refresh: { await loadFullSettings() },
                              computer: lifecycleContact?.node_name ?? config.node_name ?? personalComputerName ?? config.node_id ?? "") {
                    draft.switchMainRuntime(to: $0)
                    if let capabilities { draft.revalidateModel(in: capabilities) }
                }
                .disabled(configurationDisabled || config.owner_id != lifecycleUserID)
                .task(id: config.node_id) {
                    // PA contacts omit computer names even for their owner.
                    personalComputerName = nil
                    guard personal, let id = config.node_id else { return }
                    let computers = try? await client.settingsNodes()
                    if !Task.isCancelled { personalComputerName = computers?.first { $0.id == id }?.name }
                }

                if isExternalCli && !personal {
                    Text(L("该助手由电脑端外部 CLI / 自定义 ACP 引擎驱动：原生轨迹、工作区插件与备用模型链不适用。", "Powered by your computer’s external CLI / custom ACP engine: native trajectories, workspace plugins, and fallback chains do not apply."))
                        .font(.caption)
                        .foregroundStyle(NanoTheme.muted)
                        .padding(.horizontal, 14)
                        .padding(.bottom, 8)
                }

                CrewdenDivider()
            } else if isExternalCli {
                CrewdenKeyValueRow(label: L("主运行引擎", "Main runtime"), value: WorkerRuntimeOrder.displayName(draft.main_runtime))
            }

            // Primary model
            Menu {
                Picker(L("主模型", "Primary model"), selection: Binding(
                    get: { !isExternalCli && draft.default_model.isEmpty ? activeDefaultModel ?? "" : draft.default_model },
                    set: { next in
                        guard next != draft.default_model else { return }
                        draft.default_model = next
                        draft.reasoning_effort = ""
                        let effective = next.isEmpty ? activeDefaultModel : next
                        draft.model_fallbacks.removeAll { $0 == effective }
                    }
                )) {
                    if isExternalCli { Text(defaultModelLabel).tag("") }
                    if !draft.default_model.isEmpty && !models.contains(where: { $0.name == draft.default_model }) {
                        Text(draft.default_model + L("（当前不可用）", " (unavailable)")).tag(draft.default_model)
                    }
                    ForEach(models) { model in Text(model.displayLabel).tag(model.name) }
                }
            } label: {
                CrewdenRow(L("主模型", "Primary model"), subtitle: selectedModelDisplay, symbol: "sparkles", tone: .brand) {
                    Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                }
            }
            .buttonStyle(.plain)
            .disabled(modelCapabilities == nil || basicDisabled)

            if !isExternalCli { setupLink(.primary) }
            CrewdenDivider()

            // Reasoning effort
            if reasoning?.kind == "selectable" {
                Menu {
                    Picker(L("推理强度", "Reasoning effort"), selection: $draft.reasoning_effort) {
                        Text(L("模型默认", "Model default") + (reasoning?.default.map { " · \(reasoningLevelLabel($0))" } ?? "")).tag("")
                        if !draft.reasoning_effort.isEmpty && !(reasoning?.levels ?? []).contains(draft.reasoning_effort) {
                            Text(reasoningLevelLabel(draft.reasoning_effort) + L("（原配置）", " (stored)")).tag(draft.reasoning_effort)
                        }
                        ForEach(reasoning?.levels ?? [], id: \.self) { Text(reasoningLevelLabel($0)).tag($0) }
                    }
                } label: {
                    CrewdenRow(L("推理强度", "Reasoning effort"), subtitle: reasoningDisplay, symbol: "gauge.with.dots.needle.67percent", tone: .neutral) {
                        Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                    }
                }
                .buttonStyle(.plain)
                .disabled(basicDisabled)
            } else {
                CrewdenKeyValueRow(label: L("推理强度", "Reasoning effort"), value: reasoningDisplay)
            }

            if !isExternalCli {
                CrewdenDivider()

                // Fallback models (compact expandable)
                Button {
                    withAnimation(.easeInOut(duration: 0.16)) { showFallbacks.toggle() }
                } label: {
                    CrewdenRow(
                        L("备用模型", "Fallback models"),
                        subtitle: draft.model_fallbacks.isEmpty ? L("未设置", "None") : draft.model_fallbacks.map(modelLabel).joined(separator: " → "),
                        symbol: "arrow.triangle.branch",
                        tone: .neutral
                    ) {
                        HStack(spacing: 4) {
                            Text("\(draft.model_fallbacks.count)").font(.caption.monospacedDigit()).foregroundStyle(NanoTheme.muted)
                            Image(systemName: showFallbacks ? "chevron.up" : "chevron.down").font(.caption2.weight(.semibold)).foregroundStyle(NanoTheme.muted)
                        }
                    }
                }
                .buttonStyle(.plain)

                if showFallbacks {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(Array(draft.model_fallbacks.enumerated()), id: \.offset) { index, model in
                            HStack(spacing: 8) {
                                Text("\(index + 1). " + modelLabel(model))
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(NanoTheme.ink)
                                    .fixedSize(horizontal: false, vertical: true)
                                Spacer(minLength: 4)
                                Button { draft.model_fallbacks.swapAt(index, index - 1) } label: {
                                    Image(systemName: "arrow.up")
                                }
                                .buttonStyle(.crewdenChip)
                                .disabled(index == 0 || basicDisabled)
                                .accessibilityLabel(L("上移备用模型", "Move fallback up"))

                                Button { draft.model_fallbacks.remove(at: index) } label: {
                                    Image(systemName: "minus")
                                }
                                .buttonStyle(.crewdenChip)
                                .disabled(basicDisabled)
                                .accessibilityLabel(L("移除备用模型", "Remove fallback"))
                            }
                        }

                        let candidates = models.filter {
                            $0.name != (draft.default_model.isEmpty ? modelCapabilities?.platform_default_model : draft.default_model)
                                && !draft.model_fallbacks.contains($0.name)
                        }
                        Menu {
                            ForEach(candidates) { model in
                                Button(model.displayLabel) { draft.model_fallbacks.append(model.name) }
                            }
                        } label: {
                            Label(L("添加备用模型", "Add fallback model"), systemImage: "plus")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(NanoTheme.accent)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 7)
                                .background(NanoTheme.softAccent, in: Capsule())
                        }
                        .disabled(modelCapabilities == nil || candidates.isEmpty || basicDisabled)
                        setupLink(.fallback)
                    }
                    .padding(.horizontal, 14)
                    .padding(.bottom, 12)
                }
            }
            if global {
                CrewdenDivider()
                ExecutionModePicker(selection: $draft.execution_mode, saved: config.execution_mode ?? .super, disabled: configurationDisabled)
            }
            if global && draft.execution_mode == .super {
                CrewdenDivider()
                AgentWorkerPolicySection(
                    draft: $draft,
                    capabilities: modelCapabilities,
                    client: client,
                    nodeID: config.node_id ?? modelCapabilities?.node_id,
                    personal: personal,
                    serverRevokedRuntimes: serverRevokedRuntimes,
                    disabled: basicDisabled,
                    embeddedInCard: true,
                    dirty: dirty && !pending && !conflicted,
                    canSave: canSave,
                    busy: busy,
                    error: error,
                    saved: saved,
                    scopeWidenMessage: scopeWidenMessage,
                    switchFeedback: switchFeedback,
                    onDiscard: discardDraft,
                    onSave: { confirmed in await save(confirmedScopeWiden: confirmed, fromSubpage: true) },
                    onWorkersRefreshed: { refreshed in
                        capabilities?.worker_runtimes = refreshed
                        liveModels?.worker_runtimes = refreshed
                    }
                )
            }
        }
    }

    // MARK: - Connections, capabilities and automation

    private var connections: some View {
        CrewdenSection {
            NavigationLink {
                AgentChannelsView(client: client, agentID: agentID)
            } label: {
                CrewdenNavRow(title: L("外部通道", "Channels"), subtitle: L("接收其他平台的消息", "Receive messages from other platforms"), symbol: "antenna.radiowaves.left.and.right")
            }
            .buttonStyle(.plain)
            if onOpenChat == nil {
                ForEach([AgentConfigEntry.abilities, .automation], id: \.self) { page in
                    CrewdenDivider()
                    NavigationLink {
                        AgentConfigView(client: client, agentID: agentID, personal: personal, entry: page)
                    } label: {
                        CrewdenNavRow(title: page.title, symbol: page == .abilities ? "sparkles" : "calendar.badge.clock")
                    }
                    .buttonStyle(.plain)
                    .disabled(protectDraft)
                }
            }
        }
    }

    private var featureSection: some View {
        let features = capabilities?.featuresForMode(mode: draft.work_mode, personal: personal, mainRuntime: draft.main_runtime) ?? []
        let resolved = draft.effectiveFeatures(capabilities: capabilities, personal: personal)
        let computerName = resolvedComputerName
        let computerUseEnabling = capQueue.contains {
            $0.targetKey == "feature:computer_use" && $0.desiredEnabled && $0.phase != .error
        }
        let effectivePerms: DesktopPermissions? = {
            guard var perms = capabilities?.desktop_permissions else { return nil }
            if perms.isSupportedPlatform && !perms.available && computerUseEnabling {
                perms.state = "starting"
            }
            return perms
        }()
        let computerUseNeedsPerm: Bool = {
            guard resolved["computer_use"] == true, nodeOnline,
                  let perms = effectivePerms else { return false }
            return perms.needsPermissionBadge
        }()
        let computerUseNeedsRecovery: Bool = {
            guard resolved["computer_use"] == true, nodeOnline,
                  let perms = effectivePerms else { return false }
            return perms.needsRecoveryBadge
        }()
        return VStack(alignment: .leading, spacing: 10) {
            AgentFeatureRows(
                title: entry == .automation ? L("自动运行", "Automatic actions") : L("功能", "Features"),
                features: features.filter { entry.includesFeature($0.key) },
                resolvedFeatures: resolved,
                personal: personal,
                workMode: draft.work_mode,
                disabled: configurationDisabled,
                needsPermissionKeys: computerUseNeedsPerm ? ["computer_use"] : [],
                needsRecoveryKeys: computerUseNeedsRecovery ? ["computer_use"] : [],
                itemStates: derivedFeatureStatuses,
                onRetryItem: { key in
                    let targetKey = "feature:" + key
                    if let item = capQueue.first(where: { $0.targetKey == targetKey && $0.phase == .error }), !item.retryActions.isEmpty {
                        changeCapabilities(item.retryActions)
                    }
                },
                onDismissError: { key in
                    capQueueStore.dismissItem(agentID: agentID, targetKey: "feature:" + key)
                    reprojectCapabilityDraft()
                },
                onViewDeletionStatus: {
                    if entry == .settings {
                        jumpToDeletionTrigger += 1
                    } else {
                        dismiss()
                    }
                },
                onCapabilityChange: changeCapabilities
            )
            if entry == .abilities,
               resolved["computer_use"] == true,
               nodeOnline,
               let perms = effectivePerms,
               perms.needsAttention || perms.resolvedState == "starting" {
                desktopPermissionsCard(
                    perms: perms,
                    agentName: config?.display_name ?? draft.display_name,
                    computerName: computerName,
                    nodeID: config?.node_id ?? capabilities?.node_id ?? ""
                )
            }
        }
    }

    private var derivedFeatureStatuses: [String: LocalCapabilityOperation] {
        let hasWaitingIdle = capQueue.contains { $0.phase == .waitingIdle } || (pendingOperation != nil && pendingOperation?.reason != "applying")
        var map: [String: LocalCapabilityOperation] = [:]
        for item in capQueue where item.kind == "feature" {
            let existing = map[item.name]
            if item.phase == .error && existing != nil && existing?.phase != .error {
                continue
            }
            guard item.showBusy || item.phase == .error || existing != nil else { continue }
            var display = item
            if display.phase == .queued {
                display.phase = existing?.phase == .waitingIdle || hasWaitingIdle ? .waitingIdle : .applying
                display.showBusy = true
            }
            map[item.name] = display
        }
        let localTrackedKeys = Set(capQueue.map(\.targetKey))
        if let pendingOperation {
            let phase: LocalCapabilityOperation.Phase = pendingOperation.reason == "applying" ? .applying : .waitingIdle
            for changed in pendingOperation.changed_keys ?? [] where changed.hasPrefix("feature:") {
                if phase == .applying && localTrackedKeys.contains(changed) { continue }
                let key = String(changed.dropFirst("feature:".count))
                if map[key] == nil {
                    map[key] = LocalCapabilityOperation(targetKey: changed, kind: "feature", name: key, desiredEnabled: true, phase: phase, showBusy: true, operationId: pendingOperation.operation_id)
                }
            }
        }
        return map
    }

    private func derivedSubpageStatus(kind: String) -> LocalCapabilityOperation? {
        let hasWaitingIdle = capQueue.contains { $0.phase == .waitingIdle } || (pendingOperation != nil && pendingOperation?.reason != "applying")
        if var hit = capQueue.first(where: { $0.kind == kind && ($0.showBusy || $0.phase == .error) }) {
            if hit.phase == .queued { hit.phase = hasWaitingIdle ? .waitingIdle : .applying }
            return hit
        }
        guard let pendingOperation else { return nil }
        let phase: LocalCapabilityOperation.Phase = pendingOperation.reason == "applying" ? .applying : .waitingIdle
        let localTrackedKeys = Set(capQueue.map(\.targetKey))
        let prefix = kind + ":"
        if let hit = (pendingOperation.changed_keys ?? []).first(where: { $0.hasPrefix(prefix) && !(phase == .applying && localTrackedKeys.contains($0)) }) {
            let name = String(hit.dropFirst(prefix.count))
            return LocalCapabilityOperation(
                targetKey: hit,
                kind: kind,
                name: name,
                desiredEnabled: true,
                phase: phase,
                showBusy: true,
                operationId: pendingOperation.operation_id
            )
        }
        return nil
    }

    @ViewBuilder
    private func desktopPermissionsCard(
        perms: DesktopPermissions,
        agentName: String,
        computerName: String,
        nodeID: String
    ) -> some View {
        let state = perms.resolvedState
        let missingScreen = perms.screen_recording == false
        let missingAccessibility = perms.accessibility == false
        let agent = agentName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? L("该助手", "This assistant")
            : agentName
        let host = computerName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? (perms.platform == "darwin" ? L("运行电脑", "your Mac") : L("运行电脑", "this computer"))
            : computerName
        let appName = perms.displayAppName

        let title: String = {
            if state == "needs_permissions" { return L("需要 Mac 系统权限", "Mac permissions needed") }
            if state == "starting" { return L("正在准备桌面控制", "Preparing desktop control") }
            return L("桌面控制组件暂未启动", "Desktop control not started")
        }()

        let bodyCopy: String = {
            if state == "needs_permissions" {
                let missingBoth = (missingScreen && missingAccessibility) || (!missingScreen && !missingAccessibility)
                if missingBoth {
                    return L(
                        "\(agent)可以操作网页。要让它看见窗口并操作 Mac 应用，请前往「\(host)」开启「屏幕录制」和「辅助功能」。",
                        "\(agent) can control web pages. To see windows and control Mac apps, enable Screen Recording and Accessibility on \(host)."
                    )
                }
                if missingScreen {
                    return L(
                        "\(agent)可以操作网页。要让它看见 Mac 应用窗口，请前往「\(host)」开启「屏幕录制」。",
                        "\(agent) can control web pages. To see Mac app windows, enable Screen Recording on \(host)."
                    )
                }
                return L(
                    "\(agent)可以操作网页。要让它操作 Mac 应用，请前往「\(host)」开启「辅助功能」。",
                    "\(agent) can control web pages. To control Mac apps, enable Accessibility on \(host)."
                )
            }
            if state == "starting" {
                return L(
                    "\(agent)可以操作网页。正在自动准备桌面控制组件…",
                    "\(agent) can control web pages. Preparing desktop control…"
                )
            }
            return L(
                "\(agent)可以操作网页。\(host)上的桌面控制组件暂未启动，请重试恢复。",
                "\(agent) can control web pages. Desktop control on \(host) hasn't started yet. Retry to recover."
            )
        }()

        CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Label(title, systemImage: "exclamationmark.triangle")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Color.orange)
                    Spacer()
                    if state == "start_failed" || state == "not_installed" {
                        Button(retryingDesktopControl ? L("正在恢复…", "Recovering…") : L("重试", "Retry")) {
                            Task { await retryDesktopControl(nodeID: nodeID) }
                        }
                        .font(.caption.weight(.semibold))
                        .disabled(retryingDesktopControl || nodeID.isEmpty)
                    } else {
                        Button(refreshingPermissions ? L("检测中…", "Checking…") : L("刷新状态", "Refresh status")) {
                            Task { await refreshPermissionsNow() }
                        }
                        .font(.caption.weight(.semibold))
                        .disabled(refreshingPermissions)
                    }
                }
                Text(bodyCopy)
                    .font(.caption)
                    .foregroundStyle(Color.orange)
                    .fixedSize(horizontal: false, vertical: true)
                if state == "needs_permissions" {
                    Text(L(
                        "请在「\(host)」的系统设置 → 隐私与安全性中勾选「\(appName)」。",
                        "Open System Settings → Privacy & Security on \(host) and enable \"\(appName)\"."
                    ))
                    .font(.caption)
                    .foregroundStyle(NanoTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                }
                if let desktopControlError {
                    Text(desktopControlError)
                        .font(.caption)
                        .foregroundStyle(.red)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    @ViewBuilder
    private var automationSection: some View {
        let features = draft.effectiveFeatures(capabilities: capabilities, personal: personal)
        featureSection
        CrewdenSection {
            NavigationLink {
                AgentCronView(client: client, agentID: agentID, onArrange:
                    features["cron_scheduling"] == true && config?.features["cron_scheduling"] == true && !protectDraft ? onArrange : nil)
            } label: {
                CrewdenNavRow(title: L("当前计划", "Current schedules"),
                              subtitle: L("查看或取消运行中和已暂停的定时任务", "Review or cancel active and paused jobs"),
                              symbol: "calendar.badge.clock")
            }
            .buttonStyle(.plain)
            if draft.work_mode == "global" {
                CrewdenDivider()
                NavigationLink {
                    AgentEventSourcesView(client: client, agentID: agentID)
                } label: {
                    CrewdenNavRow(title: L("外部事件源", "Event sources"),
                                  subtitle: L("收到邮件或其他外部事件时唤醒助手", "Wake the assistant on new mail or other events"),
                                  symbol: "bolt.horizontal.circle", tone: .warm)
                }
                .buttonStyle(.plain)
            }
        }
        if features["heartbeat"] == true {
            AgentHeartbeatFields(draft: $draft, client: client, agentID: agentID, disabled: configurationDisabled)
        }
    }

    private var capabilityGridSection: some View {
        let columns = dynamicTypeSize.isAccessibilitySize
            ? [GridItem(.flexible())]
            : [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)]
        let tools = draft.toolOptions(capabilities: capabilities, personal: personal)
        let skills = draft.skillOptions(capabilities: capabilities, personal: personal)
        let unknown = L("目录未就绪", "Catalog unavailable")
        let toolsSubtitle = capabilities == nil ? unknown : enabledSummary(tools.enabled.count, tools.options.count)
        let skillsSubtitle = capabilities == nil ? unknown : enabledSummary(skills.filter { draft.skillSelected($0.name) }.count, skills.count)

        return VStack(alignment: .leading, spacing: 6) {
            Text(L("技能与工具", "Skills and tools"))
                .font(.footnote.weight(.semibold))
                .foregroundStyle(NanoTheme.muted)
                .padding(.horizontal, 4)
                .accessibilityAddTraits(.isHeader)

            LazyVGrid(columns: columns, spacing: 10) {
                NavigationLink {
                    AgentToolsAndFeaturesView(
                        draft: $draft,
                        showFeatures: false,
                        capabilities: capabilities,
                        personal: personal,
                        disabled: configurationDisabled,
                        onCapabilityChange: changeCapabilities,
                        capabilityToast: $capabilityToast,
                        inlineStatus: derivedSubpageStatus(kind: "tool"),
                        onRetryInline: {
                            if let item = capQueue.first(where: { $0.kind == "tool" && $0.phase == .error }), !item.retryActions.isEmpty {
                                changeCapabilities(item.retryActions)
                            }
                        },
                        onDismissInlineError: {
                            if let item = capQueue.first(where: { $0.kind == "tool" && $0.phase == .error }) {
                                capQueueStore.dismissItem(agentID: agentID, targetKey: item.targetKey)
                                reprojectCapabilityDraft()
                            }
                        }
                    )
                } label: {
                    capabilityTile(
                        title: L("工具", "Tools"),
                        subtitle: toolsSubtitle,
                        symbol: "wrench.and.screwdriver.fill",
                        tone: .brand
                    )
                }
                .buttonStyle(.plain)
                .disabled(capabilities == nil)

                NavigationLink {
                    AgentSkillsPickerView(
                        draft: $draft,
                        capabilities: capabilities,
                        personal: personal,
                        disabled: configurationDisabled,
                        onCapabilityChange: changeCapabilities,
                        capabilityToast: $capabilityToast,
                        inlineStatus: derivedSubpageStatus(kind: "skill"),
                        onRetryInline: {
                            if let item = capQueue.first(where: { $0.kind == "skill" && $0.phase == .error }), !item.retryActions.isEmpty {
                                changeCapabilities(item.retryActions)
                            }
                        },
                        onDismissInlineError: {
                            if let item = capQueue.first(where: { $0.kind == "skill" && $0.phase == .error }) {
                                capQueueStore.dismissItem(agentID: agentID, targetKey: item.targetKey)
                                reprojectCapabilityDraft()
                            }
                        }
                    )
                } label: {
                    capabilityTile(
                        title: L("技能", "Skills"),
                        subtitle: skillsSubtitle,
                        symbol: "sparkles",
                        tone: .warm
                    )
                }
                .buttonStyle(.plain)
                .disabled(capabilities == nil)

                if !isExternalCli {
                    NavigationLink {
                        AgentPluginsView(client: client, agentID: agentID, onChanged: { await load() })
                    } label: {
                        capabilityTile(
                            title: L("插件", "Plugins"),
                            subtitle: L("管理已装插件", "Manage plugins"),
                            symbol: "puzzlepiece.extension.fill",
                            tone: .neutral
                        )
                    }
                    .buttonStyle(.plain)
                }

                if let onOpenChat {
                    NavigationLink {
                        AgentSkillsView(client: client, agentID: agentID, canManage: true, global: draft.work_mode == "global", onOpenChat: onOpenChat)
                    } label: {
                        capabilityTile(title: L("技能使用情况", "Skill usage"), subtitle: L("查看调用记录", "View activity"),
                                       symbol: "chart.bar.fill", tone: .brand)
                    }
                    .buttonStyle(.plain)
                    .disabled(protectDraft)
                }
            }
        }
    }

    private func enabledSummary(_ count: Int, _ total: Int) -> String {
        L("已启用 \(count) / \(total)", "\(count) / \(total) enabled")
    }

    private func capabilityTile(title: String, subtitle: String, symbol: String, tone: CrewdenIconTone) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                CrewdenIconBadge(symbol: symbol, tone: tone, size: 30)
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NanoTheme.ink)
                    .lineLimit(1)
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(NanoTheme.muted)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, minHeight: 92, alignment: .topLeading)
        .background(NanoTheme.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(NanoTheme.border, lineWidth: 1)
        }
        .contentShape(Rectangle())
    }

    // MARK: - Section 6: Ownership & Status / Actions

    private func ownershipSection(_ config: AgentConfig) -> some View {
        CrewdenSection {
            Button {
                withAnimation(.easeInOut(duration: 0.16)) { showOwnership.toggle() }
            } label: {
                CrewdenRow(
                    L("配置归属", "Configuration details"),
                    subtitle: "\(agentID) · v\(config.profile_version)",
                    symbol: "doc.badge.gearshape",
                    tone: .neutral
                ) {
                    Image(systemName: showOwnership ? "chevron.up" : "chevron.down")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(NanoTheme.muted)
                }
            }
            .buttonStyle(.plain)

            if showOwnership {
                CrewdenDivider()
                CrewdenKeyValueRow(label: "Agent ID", value: agentID, monospaced: true, selectable: true)
                CrewdenDivider()
                CrewdenKeyValueRow(label: L("版本", "Version"), value: String(config.profile_version))
                CrewdenDivider()
                VStack(alignment: .leading, spacing: 4) {
                    Text(L("工作目录", "Working directory"))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(NanoTheme.muted)
                    Text(config.workspace_root ?? L("等待节点确认工作目录", "Waiting for the node to confirm the working directory"))
                        .font(.system(.caption, design: .monospaced))
                        .foregroundStyle(NanoTheme.ink)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(L("工作目录在创建后固定。", "The working directory is fixed after creation."))
                        .font(.caption2)
                        .foregroundStyle(NanoTheme.muted)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
            }
        }
    }

    private func reviewEngine(_ settings: AgentDraft) -> String {
        let label = RuntimeCandidate(node: runtimeNode, draft: settings).label(catalog.external, defaultModel: capabilities?.platform_default_model)
        return settings.default_model.isEmpty ? label + L("（跟随默认）", " (Follow default)") : label
    }

    private func reviewDetails(_ settings: AgentDraft, title: String) -> some View {
        DisclosureGroup(title) {
            VStack(alignment: .leading, spacing: 5) {
                if global {
                    Text(L("执行架构 · ", "Execution mode · ") + settings.execution_mode.title)
                }
                if global && settings.execution_mode == .super {
                    Text(L("后台执行引擎与模型", "Background engines & models")).fontWeight(.medium)
                    Text(settings.worker_policy?.reviewSummary(catalog: capabilities?.worker_runtimes)
                         ?? L("跟随节点默认", "Inheriting node defaults"))
                }
                if settings.main_runtime == "dsh" {
                    Text(L("备用模型：", "Fallbacks: ") + settings.model_fallbacks.joined(separator: ", "))
                }
                Text(L("工具：", "Tools: ") + settings.tool_allowlist.filter { $0 != "memory" }.joined(separator: ", "))
                Text(L("已禁用技能：", "Disabled skills: ") + settings.skills.joined(separator: ", "))
                Text(L("推理强度：", "Reasoning effort: ") + (settings.reasoning_effort.isEmpty ? L("默认", "Default") : reasoningLevelLabel(settings.reasoning_effort)))
                Text(L("协作范围：", "Collaboration scope: ") + (settings.collaboration_scope == "owner_only" ? L("私有", "Private") : settings.collaboration_scope == "project" ? L("项目级", "Project") : L("团队公开", "Team public")))
                ForEach(settings.features.keys.filter { !["memory_curation", "skill_creation"].contains($0) }.sorted(), id: \.self) { key in
                    Text("\(agentFeatureName(key)) · \(settings.features[key] == true ? L("启用", "Enabled") : L("关闭", "Disabled"))")
                }
                if let every = settings.heartbeat.every {
                    let hours = settings.heartbeat.active_hours
                    Text([L("心跳间隔", "Heartbeat interval"), every, hours?.start, hours?.end, hours?.timezone].compactMap { $0 }.joined(separator: " · "))
                }
            }
            .font(.caption).frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(.subheadline)
    }

    private var statusAndActionsSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            CrewdenFeedbackBanner(
                error: error,
                notice: saved ? switchMessage ?? L("配置已由节点确认；聊天在下一轮采用新配置。", "Configuration confirmed by the node. Chats adopt it on the next turn.") : nil
            )
            if error != nil && (errorRecoveryAction == .viewDeletion || errorDiagnostic != nil) {
                VStack(alignment: .leading, spacing: 6) {
                    if errorRecoveryAction == .viewDeletion && entry == .settings {
                        Button(L("查看删除状态", "View deletion status")) {
                            jumpToDeletionTrigger += 1
                        }
                        .font(.caption.weight(.semibold))
                        .tint(NanoTheme.accent)
                    }
                    if let errorDiagnostic {
                        DisclosureGroup(L("查看技术详情", "Technical details")) {
                            Text(errorDiagnostic)
                                .font(.system(.caption2, design: .monospaced))
                                .foregroundStyle(NanoTheme.muted)
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.top, 4)
                        }
                        .font(.caption)
                        .foregroundStyle(NanoTheme.muted)
                    }
                }
                .padding(.horizontal, 4)
            }

            if pending && entry == .settings {
                CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(L("等待生效 · 当前回复结束后生效，可先离开", "Waiting to take effect · Takes effect after the current reply — you can leave now"))
                            .font(.subheadline)
                            .foregroundStyle(Color.orange)
                        Button(L("刷新状态", "Refresh status")) { Task { await reconcile() } }
                            .buttonStyle(.crewdenSecondaryFull)
                            .disabled(busy)
                    }
                }
            } else if conflicted {
                CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(L("设置已在别处更新，草稿已保留。", "Settings changed elsewhere. Your draft has been kept."))
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                        if let currentConfig {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(L("你的草稿", "Your draft")).font(.caption).foregroundStyle(NanoTheme.muted)
                                Text(draft.display_name).font(.subheadline.weight(.semibold))
                                if !personal {
                                    switch draft.signatureIntent {
                                    case .manual(let text): Text(L("签名 · ", "Signature · ") + text).font(.caption)
                                    case .auto: Text(L("自动生成签名", "Automatic signature")).font(.caption)
                                    case nil: if let signature = config?.signature { Text(L("签名 · ", "Signature · ") + signature).font(.caption) }
                                    }
                                }
                                Text(reviewEngine(draft)).font(.caption)
                                reviewDetails(draft, title: L("其他草稿设置", "Other draft settings"))
                                Divider().padding(.vertical, 4)
                                Text(L("最新设置", "Latest settings")).font(.caption).foregroundStyle(NanoTheme.muted)
                                Text(currentConfig.display_name).font(.subheadline.weight(.semibold))
                                if !personal, let signature = currentConfig.signature { Text(L("签名 · ", "Signature · ") + signature).font(.caption) }
                                Text(reviewEngine(currentConfig.draft)).font(.caption)
                                reviewDetails(currentConfig.draft, title: L("其他已保存的设置", "Other saved settings"))
                            }
                            .textSelection(.enabled)

                            Button(L("保留草稿，基于此版本继续编辑", "Keep draft and edit against this version")) {
                                if let config {
                                    draft.rebaseUneditedFields(from: config.draft, onto: currentConfig.draft)
                                }
                                if let capabilities, ready {
                                    draft.revalidateModel(in: capabilities, saved: currentConfig.draft)
                                }
                                self.config = currentConfig; conflicted = false; self.currentConfig = nil; error = nil
                            }
                            .buttonStyle(.crewdenOutlineFull)

                            Button(L("放弃草稿，使用最新设置", "Discard draft and use latest settings"), role: .destructive) {
                                self.config = currentConfig
                                draft = currentConfig.draft
                                draft.fixed_tools = capabilities?.fixed_tools ?? []
                                draft.tool_allowlist = draft.sanitizeStaticTools(personal: personal, capabilities: capabilities)
                                conflicted = false; self.currentConfig = nil; error = nil
                            }
                            .buttonStyle(.crewdenDestructiveFull)
                        } else {
                            Button(L("查看最新设置", "View latest settings")) { Task { await readConflict() } }
                                .buttonStyle(.crewdenSecondaryFull).disabled(busy)
                        }
                    }
                }
            } else if entry == .settings {
                Button {
                    Task { await loadPreview() }
                } label: {
                    HStack(spacing: 6) {
                        if busy { ProgressView().controlSize(.mini) }
                        Label(L("提示词预览", "Preview prompt"), systemImage: "text.alignleft")
                    }
                }
                .buttonStyle(.crewdenOutlineFull)
                .disabled(capabilities == nil || busy)
            }
        }
        .id("configuration-status")
    }

    // MARK: - Actions & State Mutations

    private func discardDraft() {
        guard let config else { return }
        draft = config.draft
        draft.fixed_tools = capabilities?.fixed_tools ?? []
        draft.tool_allowlist = draft.sanitizeStaticTools(personal: personal, capabilities: capabilities)
        error = nil
        saved = false
    }

    private func showDependency(_ block: CapabilityBlock) {
        let owned = lifecycleUserID != nil && config?.owner_id == lifecycleUserID
        capabilityToast = .blocked(block, client: client, agentID: owned ? agentID : nil,
                                   draft: $draft, capabilities: capabilities, personal: personal,
                                   openChat: { id in openURL(client.baseURL.appendingPathComponent("chat").appendingPathComponent(id)) },
                                   change: changeCapabilities)
    }

    private func changeCapabilities(_ actions: [CapabilityAction]) {
        guard let action = actions.first else { return }
        capabilityToast = nil
        guard let capabilities else { return }
        let immediateCommit = entry == .abilities || entry == .automation
        var candidate = draft
        let blocks = candidate.changeCapabilities(actions, capabilities: capabilities, personal: personal)
        if let block = blocks.first {
            showDependency(block)
            return
        }
        candidate.tool_allowlist = candidate.sanitizeStaticTools(personal: personal, capabilities: capabilities)
        let prevSanitizedTools = draft.sanitizeStaticTools(personal: personal, capabilities: capabilities)
        let changed = candidate.features != draft.features
            || candidate.tool_allowlist != prevSanitizedTools
            || candidate.skills != draft.skills
        guard changed else { return }
        let removed = candidate.removingCapabilities(from: draft, capabilities: capabilities, personal: personal)
        if removed.isEmpty {
            draft = candidate
            if immediateCommit {
                syncCapabilityQueueContext()
                capQueueStore.enqueue(agentID: agentID, actions: actions, hasServerPending: pendingOperation != nil)
            }
            return
        }
        // Serialize async capability-usage checks so rapid turn-OFF taps cannot race or clobber state.
        let previousTask = capabilityUsageTask
        checkingCapability = true
        let nextTask = Task {
            await previousTask?.value
            guard !Task.isCancelled else { return }
            do {
                let usage: CapabilityUsage = try await client.get(agentPath(agentID) + "/capability-usage")
                guard !Task.isCancelled else { return }
                if let block = usage.blocks(removing: removed).first {
                    showDependency(block)
                    return
                }
                // Apply against the current draft so unrelated edits survive the request.
                var next = draft
                let blocks = next.changeCapabilities(actions, capabilities: capabilities, personal: personal)
                next.tool_allowlist = next.sanitizeStaticTools(personal: personal, capabilities: capabilities)
                draft = next
                if let block = blocks.first {
                    showDependency(block)
                    return
                }
                if immediateCommit {
                    syncCapabilityQueueContext()
                    capQueueStore.enqueue(agentID: agentID, actions: actions, hasServerPending: pendingOperation != nil)
                }
            } catch {
                guard !Task.isCancelled else { return }
                capabilityToast = .init(text: CapabilityBlock(code: "capability_unavailable", target: action.target).message, anchor: action.kind + ":" + action.name)
            }
        }
        capabilityUsageTask = nextTask
        Task {
            await nextTask.value
            if capabilityUsageTask == nextTask {
                checkingCapability = false
                capabilityUsageTask = nil
            }
        }
    }

    private func reprojectCapabilityDraft() {
        guard let base = config else { return }
        capQueueStore.projectDraft(base: base, into: &draft, agentID: agentID, capabilities: capabilities, personal: personal)
    }

    private func syncCapabilityQueueContext() {
        guard let base = config else { return }
        capQueueStore.syncContext(
            agentID: agentID,
            serverBase: base,
            capabilities: capabilities,
            personal: personal,
            computerName: resolvedComputerName,
            pendingOperation: pendingOperation,
            client: client,
            viewToken: viewToken,
            onConfirmed: { updated in
                let wasComputerUse = self.config?.features["computer_use"] == true
                self.config = updated
                self.pending = false
                self.pendingOperation = nil
                self.reprojectCapabilityDraft()
                if !wasComputerUse,
                   updated.features["computer_use"] == true,
                   self.capabilities?.desktop_permissions?.isSupportedPlatform == true,
                   self.capabilities?.desktop_permissions?.available == false {
                    Task { await self.refreshPermissionsNow() }
                }
            },
            onPending: { pendingOp in
                self.pending = true
                self.pendingOperation = pendingOp
            },
            onBlocksRejected: { blocks in
                if let block = blocks.first {
                    self.showDependency(block)
                }
                self.reprojectCapabilityDraft()
            },
            onVerifyNeeded: {
                Task { await self.loadFullSettings(preserveError: true) }
            },
            onStateChanged: { latestBase in
                if self.config == nil || latestBase.profile_version >= (self.config?.profile_version ?? 0) {
                    self.config = latestBase
                }
                self.reprojectCapabilityDraft()
            }
        )
    }

    private func refreshPermissionsNow() async {
        refreshingPermissions = true
        defer { refreshingPermissions = false }
        if let refreshed: AgentConfigSnapshot = try? await client.get(
            agentPath(agentID) + "/settings",
            query: IMQuery.controlSettings(refresh: "1")
        ), let live = refreshed.live_capabilities {
            capabilities = live
        }
    }

    private func retryDesktopControl(nodeID: String) async {
        guard !nodeID.isEmpty else { return }
        retryingDesktopControl = true
        desktopControlError = nil
        defer { retryingDesktopControl = false }
        do {
            let res = try await client.ensureNodeDesktopControl(nodeID: nodeID, repair: true)
            capabilities?.desktop_permissions = res.desktop_permissions
            await refreshPermissionsNow()
        } catch {
            desktopControlError = L("暂未恢复桌面控制组件，请稍后重试。", "Could not recover desktop control yet. Try again shortly.")
        }
    }

    private func applyFastSnapshot(_ value: AgentConfigSnapshot) {
        if let models = value.live_models {
            liveModels = models
        }
        if config == nil {
            config = value.config
            draft = value.config.draft
            settingsRead = value.display
            nodeState = value.node?.state
            nodeOnline = value.node?.state == "online" || value.ready
            pendingOperation = value.pending_operation
            pending = value.pending_operation != nil
            error = nil
        }
    }

    private func scheduleTimeoutRetryIfNeeded(isTimeout: Bool) {
        timeoutRetryTask?.cancel()
        guard isTimeout, nodeOnline, !pending, !ready, timeoutRetryCount < 2 else {
            timeoutRetrying = false
            return
        }
        guard scenePhase == .active else {
            timeoutRetrying = false
            capabilityError = L("节点较忙，能力目录刷新超时（当前展示上次确认结果），请稍后点击刷新", "Node is busy; capability refresh timed out (showing last confirmed snapshot). Click refresh shortly.")
            return
        }
        let delaySeconds: UInt64 = timeoutRetryCount == 0 ? 3 : 8
        timeoutRetrying = true
        capabilityError = L("能力目录刷新超时，正在自动重试…", "Capability refresh timed out; retrying automatically…")
        timeoutRetryTask = Task {
            try? await Task.sleep(nanoseconds: delaySeconds * 1_000_000_000)
            guard !Task.isCancelled else { return }
            await MainActor.run {
                timeoutRetryCount += 1
            }
            await loadFullSettings()
        }
    }

    private func loadFullSettings(preserveError: Bool = false) async {
        loadingCapabilities = true
        defer { loadingCapabilities = false }
        do {
            let value: AgentConfigSnapshot = try await client.get(agentPath(agentID) + "/settings")
            try Task.checkCancellation()
            let wasFormDirty = formDirty
            // Never wipe an already-loaded live catalog when a pending operation is settling.
            if let live = value.live_capabilities {
                capabilities = live
                let existing = ActiveAgentConfigScreen.cachedDesktopContext[agentID]
                let hostName = AgentCapabilityQueueStore.firstNonEmpty(
                    lifecycleContact?.node_name,
                    value.config.node_name,
                    personalComputerName,
                    value.config.node_id,
                    existing?.computerName
                )
                ActiveAgentConfigScreen.cachedDesktopContext[agentID] = .init(
                    computerName: hostName,
                    permissions: live.desktop_permissions,
                    desiredComputerUse: existing?.desiredComputerUse
                )
            }
            if let models = value.live_models { liveModels = models }
            let serverOnlineNow = value.node?.state == "online" || value.ready
            if !capQueue.isEmpty {
                let effectiveBase = capQueueStore.reconcileFromServer(
                    agentID: agentID,
                    confirmed: value.config,
                    capabilities: value.live_capabilities ?? capabilities,
                    pendingOperation: value.pending_operation,
                    nodeOnline: serverOnlineNow
                )
                if config == nil || effectiveBase.profile_version >= (config?.profile_version ?? 0) {
                    config = effectiveBase
                }
                reprojectCapabilityDraft()
            } else if !wasFormDirty {
                let monotonicBase = capQueueStore.monotonicServerBase(for: agentID, incoming: value.config)
                config = monotonicBase
                draft = monotonicBase.draft
                draft.tool_allowlist = draft.sanitizeStaticTools(personal: personal, capabilities: capabilities)
            } else if wasFormDirty && config?.profile_version != value.config.profile_version {
                conflicted = true; saved = false
            } else {
                if let capabilities, value.ready { draft.revalidateModel(in: capabilities, saved: value.config.draft) }
                draft.tool_allowlist = draft.sanitizeStaticTools(personal: personal, capabilities: capabilities)
            }
            draft.fixed_tools = capabilities?.fixed_tools ?? []
            settingsRead = value.display; ready = value.ready
            nodeState = value.node?.state
            nodeOnline = value.node?.state == "online" || value.ready
            pendingOperation = value.pending_operation
            pending = value.pending_operation != nil
            syncCapabilityQueueContext()
            if value.ready || value.pending_operation != nil {
                timeoutRetryCount = 0
                timeoutRetrying = false
                timeoutRetryTask?.cancel()
                capabilityError = nil
            } else if value.display.error?.code == "timeout" {
                if timeoutRetryCount < 2 {
                    scheduleTimeoutRetryIfNeeded(isTimeout: true)
                } else {
                    timeoutRetrying = false
                    capabilityError = L("节点较忙，能力目录刷新超时（当前展示上次确认结果），请稍后点击刷新", "Node is busy; capability refresh timed out (showing last confirmed snapshot). Click refresh shortly.")
                }
            } else {
                timeoutRetrying = false
                capabilityError = L("能力目录暂时无法确认（当前展示上次确认结果），请点击刷新重试", "Capability catalog could not be confirmed (showing last confirmed snapshot). Click refresh to retry.")
            }
            if !preserveError {
                error = nil
            }
        } catch {
            guard !Task.isCancelled else { return }
            timeoutRetrying = false
            ready = false; nodeOnline = false; self.error = agentError(error)
            if let api = error as? APIError, [401, 403, 404].contains(api.status) {
                config = nil; capabilities = nil; liveModels = nil; currentConfig = nil; settingsRead = nil; draft = AgentDraft()
            }
        }
    }

    private func load() async {
        timeoutRetryTask?.cancel()
        // Run saved, lightweight models, and full settings concurrently in a structured task group
        // so view dismissal cancels every in-flight request while fast snapshots render immediately.
        await withTaskGroup(of: Void.self) { group in
            group.addTask {
                if let savedSnap: AgentConfigSnapshot = try? await client.get(agentPath(agentID) + "/settings", query: IMQuery.controlSettings(view: "saved")), !Task.isCancelled {
                    await MainActor.run { applyFastSnapshot(savedSnap) }
                }
            }
            group.addTask {
                if let modelsSnap: AgentConfigSnapshot = try? await client.get(agentPath(agentID) + "/settings", query: IMQuery.controlSettings(view: "models")), !Task.isCancelled {
                    await MainActor.run { applyFastSnapshot(modelsSnap) }
                }
            }
            group.addTask {
                await loadFullSettings()
            }
        }
    }

    @discardableResult
    private func save(confirmedScopeWiden: Bool = false, confirmedRuntimeSwitch: Bool = false, fromSubpage: Bool = false, allow: Bool = false) async -> AgentConfigSaveOutcome {
        guard let config, canSave else { return .failed }
        if !global && !confirmedRuntimeSwitch && (config.main_runtime ?? "dsh") != draft.main_runtime {
            confirmRuntimeSwitch = true
            return .needsRuntimeSwitch
        }
        if !confirmedScopeWiden && config.collaboration_scope == "owner_only" && draft.collaboration_scope != "owner_only" {
            if !fromSubpage { confirmScopeWiden = true }
            return .needsScopeWiden
        }
        saved = false; error = nil; errorDiagnostic = nil; errorRecoveryAction = nil; switchMessage = nil
        let switching = changesEngine
        var payload = draft.payload(version: config.profile_version, confirmScopeWiden: confirmedScopeWiden, personal: personal, capabilities: capabilities)
        if switching {
            guard let receipt = await runtimeCheck.authorize(client, candidate: candidate, allow: allow) else { return .failed }
            payload["runtime_verification"] = receipt
        }
        busy = true; defer { busy = false; runtimeCheck.finish() }
        do {
            let value: AgentConfig = try await client.send(agentPath(agentID) + "/config", method: "PATCH", body: payload)
            if switching {
                switchMessage = L("已切换至 ","Switched to ") + targetEngine + (allow ? L("（未验证）"," (unverified)") : "")
            }
            self.config = value; draft = value.draft; draft.fixed_tools = capabilities?.fixed_tools ?? []; draft.tool_allowlist = draft.sanitizeStaticTools(personal: personal, capabilities: capabilities); saved = true
            return .saved
        }
        catch {
            if (error as? APIError)?.code == "scope_widen_confirmation_required" {
                if !fromSubpage { confirmScopeWiden = true }
                return .needsScopeWiden
            }
            if let blocks = (error as? APIError)?.blocks, let block = blocks.first, let capabilities {
                draft.restoreCapabilities(blocks, capabilities: capabilities, personal: personal)
                showDependency(block)
                return .blocked
            } else {
                pending = (error as? APIError)?.code == "config_apply_pending" || !(error is APIError)
                if pending { return .pending }
                if isAgentStateConflict(error) {
                    conflicted = true
                    return .conflicted
                }
                let formatted = formatAgentConfigError(error, computerName: resolvedComputerName)
                errorDiagnostic = formatted.diagnostic
                errorRecoveryAction = formatted.recoveryAction
                if (error as? APIError)?.code == "agent_busy" {
                    self.error = agentError(error)
                } else if switching, let api = error as? APIError, api.status < 500 {
                    let specificReason = (api.code != nil && api.code != "invalid_agent_config")
                        ? knownRuntimeRecoveryReason(api.code)
                        : nil
                    let reasonText = specificReason ?? formatted.summary
                    self.error = L("切换未生效，仍使用 ", "Switch declined. Still using ") + currentEngine + " · " + reasonText
                } else if (error as? APIError)?.code != nil || inferAgentConfigErrorCode(from: (error as? APIError)?.detail) != nil {
                    self.error = formatted.summary
                } else {
                    self.error = agentError(error)
                }
                return .failed
            }
        }
    }


    private func reconcile() async {
        busy = true; defer { busy = false }
        do {
            let snapshot: AgentConfigSnapshot = try await client.get(agentPath(agentID) + "/settings")
            if let live = snapshot.live_capabilities {
                capabilities = live
            }
            settingsRead = snapshot.display; ready = snapshot.ready
            pendingOperation = snapshot.pending_operation
            guard snapshot.pending_operation == nil else { return }
            pending = false
            let value = snapshot.config
            var current = value.draft
            current.fixed_tools = draft.fixed_tools
            current.tool_allowlist = current.sanitizeStaticTools(personal: personal, capabilities: capabilities)
            var expected = draft.payload(personal: personal, capabilities: capabilities)
            expected.removeValue(forKey: "signature_mode")
            if !dirty || (value.profile_version != config?.profile_version && value.matchesSignature(of: draft) && current.payload(personal: personal, capabilities: capabilities) == expected) {
                config = value; draft = current; saved = true; error = nil
            } else if value.profile_version != config?.profile_version {
                conflicted = true; saved = false; error = nil
            } else {
                if let capabilities, snapshot.ready { draft.revalidateModel(in: capabilities, saved: current) }
                error = L("服务器版本未改变；草稿已保留，可核对后重试。", "The server version is unchanged. Review the preserved draft before retrying.")
            }
        } catch { self.error = agentError(error) }
    }

    private func readConflict() async {
        busy = true; error = nil; defer { busy = false }
        do { currentConfig = try await client.get(agentPath(agentID) + "/config") } catch { self.error = agentError(error) }
    }

    private func loadPreview() async {
        busy = true; defer { busy = false }
        do { preview = try await client.send(agentPath(agentID) + "/prompt-preview", body: draft.previewPayload(capabilities: capabilities, creating: false, customWorkspace: false, personal: personal)) }
        catch { self.error = agentError(error) }
    }
}

struct AgentFeatureRows: View {
    let title: String
    let features: [AgentFeature]
    let resolvedFeatures: [String: Bool]
    let personal: Bool
    let workMode: String
    let disabled: Bool
    var needsPermissionKeys: Set<String> = []
    var needsRecoveryKeys: Set<String> = []
    var itemStates: [String: LocalCapabilityOperation] = [:]
    var onRetryItem: ((String) -> Void)? = nil
    var onDismissError: ((String) -> Void)? = nil
    var onViewDeletionStatus: (() -> Void)? = nil
    let onCapabilityChange: ([CapabilityAction]) -> Void

    var body: some View {
        if !features.isEmpty {
            CrewdenSection(title) {
                ForEach(Array(features.enumerated()), id: \.element.id) { index, feature in
                    if index > 0 { CrewdenDivider() }
                    let isOn = resolvedFeatures[feature.key] ?? feature.default_on
                    let baseSubtitle = agentFeatureSubtitle(feature.key, personal: personal, workMode: workMode)
                    let unavailableText = feature.available ? nil : L("当前节点暂不支持该特性（缺少必需工具或技能）。", "Currently unavailable on this node (missing required tools or skills).")
                    let subtitle = [baseSubtitle, unavailableText].compactMap { $0 }.joined(separator: "\n")
                    let itemStatus = itemStates[feature.key]
                    let needsPerm = isOn && itemStatus == nil && needsPermissionKeys.contains(feature.key)
                    let needsRecovery = isOn && itemStatus == nil && !needsPerm && needsRecoveryKeys.contains(feature.key)
                    VStack(alignment: .leading, spacing: 4) {
                        CrewdenToggleRow(
                            title: agentFeatureName(feature.key),
                            subtitle: subtitle.isEmpty ? nil : subtitle,
                            isOn: Binding(
                                get: { isOn },
                                set: { onCapabilityChange([.init(kind: "feature", name: feature.key, enabled: $0)]) }
                            )
                        )
                        .accessibilityIdentifier("agent-feature-" + feature.key)
                        .disabled(disabled || (!feature.available && !isOn))
                        .capabilityAnchor("feature:" + feature.key)

                        if let itemStatus {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 8) {
                                    switch itemStatus.phase {
                                    case .queued, .waitingIdle:
                                        Text(L("等待生效 · 当前回复结束后生效，可先离开", "Waiting · Takes effect after current reply, you can leave"))
                                            .font(.caption.weight(.medium))
                                            .foregroundStyle(Color.orange)
                                    case .applying:
                                        Text(L("生效中", "Applying"))
                                            .font(.caption.weight(.medium))
                                            .foregroundStyle(NanoTheme.accent)
                                    case .verifying:
                                        Text(L("正在核对是否生效…", "Checking whether this took effect…"))
                                            .font(.caption.weight(.medium))
                                            .foregroundStyle(NanoTheme.muted)
                                    case .error:
                                        Text(L("未生效", "Not applied") + (itemStatus.message.map { " · \($0)" } ?? ""))
                                            .font(.caption)
                                            .foregroundStyle(Color.red)
                                        if itemStatus.recoveryAction == .viewDeletion, let onViewDeletionStatus {
                                            Button(L("查看删除状态", "View deletion status"), action: onViewDeletionStatus)
                                                .font(.caption.weight(.semibold))
                                        }
                                        if let onRetryItem {
                                            Button(L("重试", "Retry")) { onRetryItem(feature.key) }
                                                .font(.caption.weight(.semibold))
                                        }
                                        if let onDismissError {
                                            Button(L("取消", "Cancel")) { onDismissError(feature.key) }
                                                .font(.caption)
                                                .foregroundStyle(NanoTheme.muted)
                                        }
                                    }
                                }
                                if itemStatus.phase == .error, let diagnostic = itemStatus.diagnostic {
                                    DisclosureGroup(L("查看技术详情", "Technical details")) {
                                        Text(diagnostic)
                                            .font(.system(.caption2, design: .monospaced))
                                            .foregroundStyle(NanoTheme.muted)
                                            .textSelection(.enabled)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                            .padding(.top, 2)
                                    }
                                    .font(.caption)
                                    .foregroundStyle(NanoTheme.muted)
                                }
                            }
                            .padding(.horizontal, 14)
                            .padding(.bottom, 8)
                        } else if needsPerm {
                            Text(L("需本机授权", "Permission needed"))
                                .font(.caption.weight(.medium))
                                .foregroundStyle(Color.orange)
                                .padding(.horizontal, 14)
                                .padding(.bottom, 8)
                        } else if needsRecovery {
                            Text(L("待恢复", "Needs recovery"))
                                .font(.caption.weight(.medium))
                                .foregroundStyle(Color.orange)
                                .padding(.horizontal, 14)
                                .padding(.bottom, 8)
                        }
                    }
                }
            }
        }
    }
}

// MARK: - Subpage 1: Tools & Features

/// Dedicated subpage for runtime features (including Proactive planning ↔ Task graph dependency) and tool toggles.
struct AgentToolsAndFeaturesView: View {
    @Binding var draft: AgentDraft
    var showFeatures = true
    let capabilities: AgentCapabilities?
    var personal = false
    var disabled = false
    let onCapabilityChange: ([CapabilityAction]) -> Void
    @Binding var capabilityToast: CapabilityToastMessage?
    var dirty = false
    var canSave = false
    var busy = false
    var error: String? = nil
    var saved = false
    var scopeWidenMessage = ""
    var switchFeedback: RuntimeFeedback? = nil
    var onDiscard: (() -> Void)? = nil
    var onSave: ((Bool) async -> AgentConfigSaveOutcome)? = nil
    var inlineStatus: LocalCapabilityOperation? = nil
    var onRetryInline: (() -> Void)? = nil
    var onDismissInlineError: (() -> Void)? = nil

    @Environment(\.dismiss) private var dismiss
    @State private var search = ""
    @State private var enabledOnly = false
    @State private var expandedTool: String?
    @State private var confirmScopeWiden = false

    var body: some View {
        let resolvedFeatures = draft.effectiveFeatures(capabilities: capabilities, personal: personal)
        let features = (capabilities?.featuresForMode(mode: draft.work_mode, personal: personal, mainRuntime: draft.main_runtime) ?? [])
            .filter { !["memory_curation", "skill_creation"].contains($0.key) }

        let tools = draft.toolOptions(capabilities: capabilities, personal: personal)
        let trimmed = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let visibleTools = tools.options.filter {
            (!enabledOnly || tools.enabled.contains($0.name)) &&
            (trimmed.isEmpty || $0.name.localizedCaseInsensitiveContains(trimmed)
                || ($0.description?.localizedCaseInsensitiveContains(trimmed) ?? false))
        }
        let missingStored = tools.missing.filter { trimmed.isEmpty || $0.localizedCaseInsensitiveContains(trimmed) }

        CrewdenFormPage {
            if let inlineStatus {
                CapabilityInlineStatusBanner(
                    status: inlineStatus,
                    onRetry: onRetryInline,
                    onDismiss: onDismissInlineError
                )
            }
            CrewdenFeedbackBanner(
                error: error,
                notice: saved ? L("配置已保存。", "Configuration saved.") : nil
            )

            if showFeatures {
                AgentFeatureRows(title: L("功能", "Features"), features: features, resolvedFeatures: resolvedFeatures,
                                 personal: personal, workMode: draft.work_mode, disabled: disabled, onCapabilityChange: onCapabilityChange)
            }

            NanoSearchField(text: $search, prompt: L("搜索工具名称或说明", "Search tools"))

            Toggle(L("仅看已启用", "Enabled only"), isOn: $enabledOnly).tint(NanoTheme.toggleOn).font(.subheadline).padding(.horizontal, 4)

            CrewdenSection(L("可用工具", "Available tools"), trailing: "\(visibleTools.count)") {
                if visibleTools.isEmpty {
                    Text(L("没有匹配的工具", "No matching tools"))
                        .font(.caption)
                        .foregroundStyle(NanoTheme.muted)
                        .padding(14)
                } else {
                    ForEach(Array(visibleTools.enumerated()), id: \.element.id) { index, option in
                        if index > 0 { CrewdenDivider() }
                        let isOn = tools.enabled.contains(option.name)
                        let description = option.description ?? ""
                        let needsExpansion = description.count > 72 || description.contains("\n")
                        let isExpanded = expandedTool == option.name
                        let collapsedPreview: String? = {
                            guard !description.isEmpty, !isExpanded else { return nil }
                            if !needsExpansion { return description }
                            let firstLine = description.split(separator: "\n", maxSplits: 1).first.map(String.init) ?? description
                            return firstLine.count > 72 ? String(firstLine.prefix(72)) + "…" : firstLine + "…"
                        }()

                        VStack(alignment: .leading, spacing: 4) {
                            CrewdenToggleRow(
                                title: option.name,
                                subtitle: collapsedPreview,
                                isOn: Binding(
                                    get: { isOn },
                                    set: { onCapabilityChange([.init(kind: "tool", name: option.name, enabled: $0)]) }
                                )
                            )
                            .disabled(disabled)
                            .capabilityAnchor("tool:" + option.name)

                            if needsExpansion {
                                HStack {
                                    Button(isExpanded ? L("收起说明", "Hide details") : L("查看完整说明", "Full description")) {
                                        withAnimation(.easeInOut(duration: 0.15)) {
                                            expandedTool = isExpanded ? nil : option.name
                                        }
                                    }
                                    .buttonStyle(.crewdenChip)
                                    Spacer()
                                }
                                .padding(.horizontal, 14)
                                .padding(.bottom, isExpanded ? 4 : 8)

                                if isExpanded {
                                    Text(description)
                                        .font(.caption)
                                        .foregroundStyle(NanoTheme.muted)
                                        .textSelection(.enabled)
                                        .fixedSize(horizontal: false, vertical: true)
                                        .padding(.horizontal, 14)
                                        .padding(.bottom, 10)
                                }
                            }
                        }
                    }
                }

                ForEach(missingStored, id: \.self) { tool in
                    CrewdenDivider()
                    CrewdenRow(tool, subtitle: L("已保存，目录未报告", "Stored; not reported in catalog"))
                }
            }
        } footer: {
            if let onDiscard, let onSave {
                switchFeedback?.padding(.horizontal, 16).padding(.vertical, 8)
                CrewdenSaveBar(dirty: dirty, canSave: canSave, busy: busy, onDiscard: onDiscard) {
                    Task { await triggerSave(onSave, confirmed: false) }
                }
            }
        }
        .capabilityToast($capabilityToast)
        .confirmationDialog(L("确认放宽协作范围？", "Confirm widening collaboration scope?"), isPresented: $confirmScopeWiden, titleVisibility: .visible) {
            if let onSave {
                Button(L("确认放宽并保存", "Confirm and save")) {
                    Task { await triggerSave(onSave, confirmed: true) }
                }
            }
        } message: {
            Text(scopeWidenMessage)
        }
        .navigationTitle(showFeatures ? L("工具与特性", "Tools & features") : L("工具", "Tools"))
        .toolbar(.hidden, for: .tabBar)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func triggerSave(_ action: (Bool) async -> AgentConfigSaveOutcome, confirmed: Bool) async {
        switch await action(confirmed) {
        case .needsScopeWiden:
            confirmScopeWiden = true
        case .needsRuntimeSwitch, .conflicted, .pending:
            dismiss()
        case .saved, .blocked, .failed:
            break
        }
    }
}

// MARK: - Subpage 2: Skills Picker

/// Dedicated subpage for grouped skill enable/disable controls with local CapabilityToast support.
struct AgentSkillsPickerView: View {
    @Binding var draft: AgentDraft
    let capabilities: AgentCapabilities?
    var personal = false
    var disabled = false
    let onCapabilityChange: ([CapabilityAction]) -> Void
    @Binding var capabilityToast: CapabilityToastMessage?
    var dirty = false
    var canSave = false
    var busy = false
    var error: String? = nil
    var saved = false
    var scopeWidenMessage = ""
    var switchFeedback: RuntimeFeedback? = nil
    var onDiscard: (() -> Void)? = nil
    var onSave: ((Bool) async -> AgentConfigSaveOutcome)? = nil
    var inlineStatus: LocalCapabilityOperation? = nil
    var onRetryInline: (() -> Void)? = nil
    var onDismissInlineError: (() -> Void)? = nil

    @Environment(\.dismiss) private var dismiss
    @State private var search = ""
    @State private var enabledOnly = false
    @State private var confirmScopeWiden = false

    var body: some View {
        let trimmed = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let computerEnabled = draft.effectiveFeatures(capabilities: capabilities, personal: personal)["computer_use"] == true
        let availableSkills = draft.skillOptions(capabilities: capabilities, personal: personal)
        let candidateNames = availableSkills.map(\.name)
        let enabledSkillSet = Set(candidateNames.filter { draft.skillSelected($0) })
        let filteredSkills = availableSkills.filter {
            (!enabledOnly || enabledSkillSet.contains($0.name)) &&
            (trimmed.isEmpty || $0.name.localizedCaseInsensitiveContains(trimmed)
                || ($0.description?.localizedCaseInsensitiveContains(trimmed) ?? false)
                || ($0.location?.localizedCaseInsensitiveContains(trimmed) ?? false))
        }
        let uncataloged = draft.skills.filter { skill in
            !enabledOnly && (trimmed.isEmpty || skill.localizedCaseInsensitiveContains(trimmed)) && skill != "skill-creator"
                && ((skill != "nano-proactive-care" && skill != "nano-event-source-development") || personal || draft.work_mode == "global")
                && (skill != "nano-computer-use" || computerEnabled)
                && !(capabilities?.skills.contains { $0.name == skill } ?? false)
        }

        CrewdenFormPage {
            if let inlineStatus {
                CapabilityInlineStatusBanner(
                    status: inlineStatus,
                    onRetry: onRetryInline,
                    onDismiss: onDismissInlineError
                )
            }
            CrewdenFeedbackBanner(
                error: error,
                notice: saved ? L("配置已保存。", "Configuration saved.") : nil
            )

            Text(L("新技能默认启用；取消勾选的技能保持禁用。", "New skills are enabled by default; unchecked skills stay disabled."))
                .font(.caption)
                .foregroundStyle(NanoTheme.muted)
                .padding(.horizontal, 4)

            NanoSearchField(text: $search, prompt: L("搜索技能名称或说明", "Search skills"))
            Toggle(L("仅看已启用", "Enabled only"), isOn: $enabledOnly).tint(NanoTheme.toggleOn).font(.subheadline).padding(.horizontal, 4)

            if capabilities == nil {
                CrewdenLoadingCard(title: L("正在读取技能目录…", "Loading skill catalog…"))
            } else {
                ForEach(["workspace", "global", "compatibility"], id: \.self) { group in
                    let options = filteredSkills.filter { $0.skillGroup(workspaceRoot: draft.workspace_root) == group }
                    if !options.isEmpty {
                        let enabled = enabledSkillSet
                        let enableAll = !options.allSatisfy { enabled.contains($0.name) }

                        CrewdenSection(agentSkillGroupName(group), trailing: "\(options.count)") {
                            HStack {
                                Text(L("按组快捷调整", "Bulk group action"))
                                    .font(.caption)
                                    .foregroundStyle(NanoTheme.muted)
                                Spacer()
                                Button(enableAll ? L("启用本组全部", "Enable group") : L("禁用本组全部", "Disable group")) {
                                    onCapabilityChange(options.filter { enabled.contains($0.name) != enableAll }.map { CapabilityAction(kind: "skill", name: $0.name, enabled: enableAll) })
                                }
                                .buttonStyle(.crewdenChipAccent)
                                .disabled(disabled)
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 9)

                            ForEach(options) { option in
                                CrewdenDivider()
                                CrewdenToggleRow(
                                    title: option.name,
                                    subtitle: [option.description, option.location].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n"),
                                    isOn: Binding(
                                        get: { enabledSkillSet.contains(option.name) },
                                        set: { onCapabilityChange([.init(kind: "skill", name: option.name, enabled: $0)]) }
                                    )
                                )
                                .disabled(disabled)
                                .capabilityAnchor("skill:" + option.name)
                            }
                        }
                    }
                }

                if filteredSkills.isEmpty {
                    CrewdenSection(contentPadding: EdgeInsets(top: 16, leading: 14, bottom: 16, trailing: 14)) {
                        Text(L("没有匹配的技能", "No matching skills"))
                            .font(.subheadline)
                            .foregroundStyle(NanoTheme.muted)
                            .frame(maxWidth: .infinity, alignment: .center)
                    }
                }

                if !uncataloged.isEmpty {
                    CrewdenSection(L("目录未报告", "Not in catalog")) {
                        ForEach(Array(uncataloged.enumerated()), id: \.element) { index, skill in
                            if index > 0 { CrewdenDivider() }
                            CrewdenRow(skill, subtitle: L("已保存，目录未报告", "Stored; not reported in catalog"))
                        }
                    }
                }
            }
        } footer: {
            if let onDiscard, let onSave {
                switchFeedback?.padding(.horizontal, 16).padding(.vertical, 8)
                CrewdenSaveBar(dirty: dirty, canSave: canSave, busy: busy, onDiscard: onDiscard) {
                    Task { await triggerSave(onSave, confirmed: false) }
                }
            }
        }
        .capabilityToast($capabilityToast)
        .confirmationDialog(L("确认放宽协作范围？", "Confirm widening collaboration scope?"), isPresented: $confirmScopeWiden, titleVisibility: .visible) {
            if let onSave {
                Button(L("确认放宽并保存", "Confirm and save")) {
                    Task { await triggerSave(onSave, confirmed: true) }
                }
            }
        } message: {
            Text(scopeWidenMessage)
        }
        .navigationTitle(L("技能", "Skills"))
        .toolbar(.hidden, for: .tabBar)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func triggerSave(_ action: (Bool) async -> AgentConfigSaveOutcome, confirmed: Bool) async {
        switch await action(confirmed) {
        case .needsScopeWiden:
            confirmScopeWiden = true
        case .needsRuntimeSwitch, .conflicted, .pending:
            dismiss()
        case .saved, .blocked, .failed:
            break
        }
    }
}

// MARK: - Heartbeat Card

struct AgentHeartbeatFields: View {
    @Binding var draft: AgentDraft
    let client: IMClient; let agentID: String
    var disabled = false
    @State private var document: AgentPrompt?
    @State private var error: String?
    @State private var errorDiagnostic: String?
    @State private var errorRecoveryAction: AgentConfigErrorRecoveryAction?
    @State private var jumpToDeletionTrigger = 0

    var body: some View {
        CrewdenSection(
            L("定期检查设置", "Check-in settings"),
            footer: L("按你所在地时间生效；修改后随主配置保存。", "Uses your local time; saved with the assistant configuration.")
        ) {
            CrewdenFieldRow(
                label: L("检查间隔", "Interval"),
                prompt: L("例如 30m / 1h", "e.g. 30m / 1h"),
                text: Binding(get: { draft.heartbeat.every ?? "" }, set: { draft.heartbeat.every = $0.isEmpty ? nil : $0 }),
                autocapitalization: .never,
                autocorrectionDisabled: true,
                disabled: disabled
            )
            CrewdenDivider()
            CrewdenFieldRow(
                label: L("活跃开始（可选）", "Active from (optional)"),
                prompt: "HH:mm",
                text: hour(\.start),
                autocapitalization: .never,
                autocorrectionDisabled: true,
                disabled: disabled
            )
            CrewdenDivider()
            CrewdenFieldRow(
                label: L("活跃结束（可选）", "Active until (optional)"),
                prompt: "HH:mm",
                text: hour(\.end),
                autocapitalization: .never,
                autocorrectionDisabled: true,
                disabled: disabled
            )
            CrewdenDivider()
            VStack(alignment: .leading, spacing: 8) {
                Button(L("查看 HEARTBEAT.md", "View HEARTBEAT.md")) {
                    Task {
                        do {
                            let value: AgentHeartbeatDocument = try await client.get(agentPath(agentID) + "/heartbeat-md")
                            if value.node_online { document = AgentPrompt(prompt: value.content); error = nil }
                            else { error = L("节点离线，无法读取 HEARTBEAT.md", "Node offline; HEARTBEAT.md is unavailable") }
                        } catch { self.error = agentError(error) }
                    }
                }
                .buttonStyle(.crewdenOutlineFull)

                CrewdenFeedbackBanner(error: error)
            }
            .padding(14)
        }
        .sheet(item: $document) { AgentTextSheet(title: "HEARTBEAT.md", text: $0.prompt) }
    }

    private func hour(_ key: WritableKeyPath<AgentHeartbeat.Hours, String?>) -> Binding<String> {
        Binding(
            get: { draft.heartbeat.active_hours?[keyPath: key] ?? "" },
            set: { value in
                var hours = draft.heartbeat.active_hours ?? .init()
                hours[keyPath: key] = value.isEmpty ? nil : value
                draft.heartbeat.active_hours = hours.start == nil && hours.end == nil && hours.timezone == nil ? nil : hours
            }
        )
    }
}

func agentFeatureName(_ key: String) -> String {
    switch key {
    case "intelligent_ui": return L("交互卡片", "Interactive cards")
    case "plugin_management": return L("插件开发与管理", "Plugin development & management")
    case "computer_use": return L("电脑操作", "Computer use")
    case "task_graph": return L("任务图", "Task graphs")
    case "proactive_planning": return L("主动筹划", "Proactive planning")
    case "dreaming": return L("自动整理记忆", "Auto memory")
    case "cron_scheduling": return L("定时任务", "Scheduled jobs")
    case "heartbeat": return L("定期检查", "Periodic check-ins")
    default: return key
    }
}

func agentFeatureSubtitle(_ key: String, personal: Bool = false, workMode: String = "global") -> String? {
    switch key {
    case "intelligent_ui":
        return L("优先用卡片帮你对比和选择。关闭后仍可能收到卡片。", "Favor cards so you can compare options and choose in chat. You may still get cards when this is off.")
    case "plugin_management":
        return L("需要新功能时，助手可以帮你开发、安装和管理插件。", "Build, install and manage plugins to give your assistant new capabilities.")
    case "computer_use":
        return L("让助手操作已连接电脑上的 Chrome 和桌面应用，帮你填表、录入数据。", "Click, type and fill out forms in Chrome and desktop apps on the connected computer.")
    case "task_graph" where personal || workMode == "global":
        return L("把复杂任务拆成步骤，跟踪进度，方便下次接着做。", "Break work into steps, track progress and pick up where you left off.")
    case "proactive_planning" where personal:
        return L("根据你的进展，整理明天的重点，列出需要你拍板的事。", "Review your progress, highlight tomorrow’s priorities and flag decisions for you.")
    case "proactive_planning":
        return L("跟进协作进展，在原对话里提出下一步建议，交给负责人拍板。", "Follow the team’s progress and suggest next steps for review in the original chat.")
    case "heartbeat":
        return L("按设定的间隔检查任务清单，没有需要处理的事时保持安静。", "Send proactive updates on a schedule, with a configurable frequency and active hours.")
    case "cron_scheduling":
        return L("在对话里告诉助手要做什么、什么时候做。", "Run scheduled tasks automatically when they are due.")
    case "dreaming":
        return L("自动整理重要信息，方便以后聊天时参考。关闭后仍可查阅和手动整理记忆。", "Automatically save key details for future chats. You can still use and organize saved memories when this is off.")
    default:
        return nil
    }
}

func agentSkillGroupName(_ group: String) -> String {
    switch group { case "workspace": return L("工作区", "Workspace"); case "global": return L("全局", "Global"); case "compatibility": return L("兼容来源", "Compatibility"); default: return L("其他来源", "Other sources") }
}

struct RuntimePicker: View {
    let catalog: MainRuntimeCatalog
    let runtime: String
    let client: IMClient
    let nodeID: String
    let refresh: () async -> Void
    let computer: String
    let select: (String) -> Void
    @State private var checking = false
    @State private var failure: String?

    var body: some View {
        if catalog.hasReadyRuntime {
            Menu {
                option("dsh", title: L("内置引擎 (LLM API)", "Built-in engine (LLM API)"))
                ForEach(catalog.external) { item in
                    option(item.runtime, title: WorkerRuntimeOrder.displayName(item.runtime, catalog: catalog.external))
                }
            } label: {
                CrewdenRow(L("主运行引擎", "Main runtime"),
                           subtitle: runtime == "dsh" ? L("内置引擎 (LLM API)", "Built-in engine (LLM API)") : WorkerRuntimeOrder.displayName(runtime, catalog: catalog.external),
                           symbol: "terminal", tone: .brand) {
                    Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                }
            }
            .buttonStyle(.plain)
        }
        DisclosureGroup(L("配置引擎", "Set up engines")) {
            RuntimeRecovery(catalog: catalog, computer: computer)
            if runtime != "dsh" {
                ModelSetupLink(client: client, nodeID: nodeID, nodeName: computer, purpose: .builtIn, selectEnabled: false) { _, _ in
                    await refresh()
                }
            }
            if let failure { ErrorNotice(message: failure) }
            Button(checking ? L("正在检测…", "Checking…") : L("重新检测", "Check again")) {
                checking = true
                failure = nil
                Task {
                    do { _ = try await client.refreshNodeWorkers(nodeID: nodeID) }
                    catch { failure = agentError(error) }
                    await refresh()
                    checking = false
                }
            }.disabled(checking)
        }.font(.subheadline).padding(.horizontal, 14).padding(.vertical, 8)
    }

    @ViewBuilder private func option(_ id: String, title: String) -> some View {
        if let reason = catalog.unavailableReason(id) {
            Button {} label: {
                Text(title)
                Text(reasonLabel(reason))
            }
            .disabled(true)
        } else {
            Button { select(id) } label: {
                if id == runtime { Label(title, systemImage: "checkmark") }
                else { Text(title) }
            }
        }
    }

    private func reasonLabel(_ reason: String) -> String {
        switch reason {
        case "no_llm_api": return L("未配置 API", "No API configured")
        case "not_installed": return L("未安装", "Not installed")
        case "not_logged_in": return L("未登录", "Not signed in")
        case "acp_handshake_failed": return L("ACP 连接失败", "ACP connection failed")
        case "auth_probe_failed": return L("无法确认登录状态", "Couldn’t verify sign-in")
        default: return L("暂不可用", "Unavailable")
        }
    }
}

private struct RuntimeRecovery: View {
    let catalog: MainRuntimeCatalog
    let computer: String

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(L("请在「\(computer)」安装或登录所需引擎。自定义 ACP 请在电脑端的引擎设置中添加。", "Install or sign in to the engine on \(computer). Add custom ACP engines in desktop settings.")).fontWeight(.medium)
            ForEach(catalog.external) { item in
                Text(WorkerRuntimeOrder.displayName(item.runtime, catalog: catalog.external) + " · " + action(item))
            }
        }
        .font(.caption).foregroundStyle(NanoTheme.muted)
        .frame(maxWidth: .infinity, alignment: .leading).padding(.bottom, 10)
    }

    private func action(_ item: WorkerRuntimeCatalogItem) -> String {
        if item.ready_for_main == true { return L("可用", "Ready") }
        switch item.unready_reason {
        case "not_installed": return L("未安装，请在电脑上安装", "Install the missing tool")
        case "not_logged_in": return L("未登录，请在电脑上登录", "Sign in to continue")
        case "acp_handshake_failed": return L("握手失败，请检查 ACP 启动命令", "Handshake failed. Check the ACP command")
        case "auth_probe_failed": return L("无法确认登录状态，请检查登录后重试", "Could not verify sign-in. Check it and retry")
        default: return L("暂不可用，请在电脑上检查引擎设置", "Check the engine settings on your computer")
        }
    }
}

private struct CapabilityInlineStatusBanner: View {
    let status: LocalCapabilityOperation
    var onRetry: (() -> Void)? = nil
    var onDismiss: (() -> Void)? = nil

    var body: some View {
        CrewdenSection(contentPadding: EdgeInsets(top: 10, leading: 14, bottom: 10, trailing: 14)) {
            HStack(spacing: 8) {
                switch status.phase {
                case .queued, .waitingIdle:
                    Text(L("等待生效 · 当前回复结束后生效，可先离开", "Waiting · Takes effect after current reply, you can leave"))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(Color.orange)
                case .applying:
                    Text(L("生效中", "Applying"))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(NanoTheme.accent)
                case .verifying:
                    Text(L("正在核对是否生效…", "Checking whether this took effect…"))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(NanoTheme.muted)
                case .error:
                    Text(L("未生效", "Not applied") + (status.message.map { " · \($0)" } ?? ""))
                        .font(.caption)
                        .foregroundStyle(Color.red)
                    Spacer(minLength: 4)
                    if let onRetry {
                        Button(L("重试", "Retry"), action: onRetry)
                            .font(.caption.weight(.semibold))
                    }
                    if let onDismiss {
                        Button(L("取消", "Cancel"), action: onDismiss)
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}
