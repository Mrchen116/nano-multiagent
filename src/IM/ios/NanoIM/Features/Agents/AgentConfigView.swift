import SwiftUI

private struct AgentConfigSnapshot: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlSettings]
    let config: AgentConfig
    let display: AgentSettingsRead<JSONValue>
    let live_capabilities: AgentCapabilities?
    let pending_operation: JSONValue?
    let ready: Bool
}

struct AgentConfigView: View {
    let client: IMClient; let agentID: String
    var personal = false
    var onDeleted: (() -> Void)? = nil
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var capabilityToast: CapabilityToastMessage?
    @State private var checkingCapability = false
    @State private var config: AgentConfig?
    @State private var draft = AgentDraft()
    @State private var capabilities: AgentCapabilities?
    @State private var settingsRead: AgentSettingsRead<JSONValue>?
    @State private var ready = false
    @State private var error: String?
    @State private var capabilityError: String?
    @State private var busy = false
    @State private var pending = false
    @State private var conflicted = false
    @State private var currentConfig: AgentConfig?
    @State private var confirmLeave = false
    @State private var confirmScopeWiden = false
    @State private var preview: AgentPrompt?
    @State private var saved = false
    @State private var lifecycleUserID: String?
    @State private var lifecycleContact: Contact?
    @State private var deleting = false
    @State private var roleHasUnsavedChanges = false
    @State private var showFallbacks = false
    @State private var showOwnership = false
    @State private var showOfflineCapabilities = false
    @State private var addingFallback = ""

    private var dirty: Bool {
        guard let config else { return false }
        var baseline = config.draft
        baseline.fixed_tools = draft.fixed_tools
        baseline.tool_allowlist = baseline.sanitizeStaticTools(personal: personal, capabilities: capabilities)
        var current = draft
        current.tool_allowlist = current.sanitizeStaticTools(personal: personal, capabilities: capabilities)
        return current != baseline
    }

    private var configurationDisabled: Bool { !ready || pending || busy || conflicted || deleting }

    private var serverRevokedRuntimes: [String] {
        settingsRead?.data?["revoked_runtimes"].agentArray.map(\.agentString).filter { !$0.isEmpty } ?? []
    }

    private var canSave: Bool {
        let workerPolicyInvalid = draft.workerPolicyValidationError(capabilities: capabilities, personal: personal, serverRevoked: serverRevokedRuntimes) != nil
        return ready && !busy && !pending && !conflicted && !deleting && dirty && !workerPolicyInvalid && !draft.display_name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var models: [AgentModelOption] { capabilities?.models ?? [] }
    private var reasoning: AgentModelOption.Reasoning? {
        models.first { $0.name == (draft.default_model.isEmpty ? capabilities?.platform_default_model : draft.default_model) }?.reasoning
    }
    private var defaultModelLabel: String {
        L("平台默认", "Platform default") + (capabilities?.platform_default_model.map { " · " + modelLabel($0) } ?? "")
    }
    private func modelLabel(_ name: String) -> String { models.first { $0.name == name }?.displayLabel ?? name }

    private var enabledToolCount: Int {
        let fixed = capabilities?.fixedTools(mode: draft.work_mode, personal: personal) ?? AgentCapabilities.modeFixedTools(mode: draft.work_mode, personal: personal)
        let effectiveStatic = draft.effectiveSelectedTools(capabilities: capabilities)
        let allowsManager = effectiveStatic.contains("plugin_manager")
        let base = (capabilities?.tools ?? []).filter { $0.name != "memory" }
        let missingFixed = fixed.filter { name in name != "memory" && !base.contains { $0.name == name } }.map { AgentOption(name: $0) }
        let visibleOptions = base + missingFixed
        let missingStored = draft.sanitizeStaticTools(personal: personal, capabilities: capabilities).filter { tool in tool != "memory" && !visibleOptions.contains { $0.name == tool } }
        return visibleOptions.filter { option in
            if option.source_group == "workspace" { return fixed.contains(option.name) || (allowsManager && option.enabled != false) }
            return fixed.contains(option.name) || effectiveStatic.contains(option.name)
        }.count + missingStored.count
    }

    private var disabledSkillsCount: Int {
        guard let capabilities else { return 0 }
        let available = capabilities.skills.filter {
            $0.name != "skill-creator" && ((($0.name != "nano-proactive-care" && $0.name != "nano-event-source-development") || personal || draft.work_mode == "global"))
        }.map(\.name)
        let enabled = Set(draft.enabledSkills(candidates: available))
        return available.filter { !enabled.contains($0) }.count
    }

    private var proactiveSummary: String? {
        let modeFeatures = capabilities?.featuresForMode(mode: draft.work_mode, personal: personal) ?? []
        guard modeFeatures.contains(where: { $0.key == "proactive_planning" }) else { return nil }
        let resolved = draft.effectiveFeatures(capabilities: capabilities, personal: personal)
        return resolved["proactive_planning"] == true ? L("主动筹划开", "Proactive on") : L("主动筹划关", "Proactive off")
    }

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
                heroCard
                if let config {
                    if let settingsRead, settingsRead.source != "current" {
                        offlineDetails(settingsRead)
                    }
                    scopeSection
                    AgentRoleEditor(
                        client: client,
                        agentID: agentID,
                        online: lifecycleContact?.status == "online" && !deleting,
                        hasUnsavedChanges: $roleHasUnsavedChanges
                    )
                    modelAndEngineSection(config)
                    capabilityGridSection
                    ownershipSection(config)
                    if let capabilityError {
                        CrewdenFeedbackBanner(error: capabilityError, retryTitle: L("重读能力", "Reload capabilities")) {
                            Task { await load() }
                        }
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
                CrewdenSaveBar(
                    dirty: dirty && !pending && !conflicted,
                    canSave: canSave,
                    busy: busy,
                    onDiscard: discardDraft,
                    onSave: { Task { await save() } }
                )
            }
            .onChange(of: error) { _, value in if value != nil { proxy.scrollTo("configuration-status", anchor: .top) } }
            .onChange(of: saved) { _, value in if value { proxy.scrollTo("configuration-status", anchor: .top) } }
        }
        .onChange(of: draft.default_model) { _, _ in
            draft.reasoning_effort = ""
            draft.model_fallbacks.removeAll { $0 == (draft.default_model.isEmpty ? capabilities?.platform_default_model : draft.default_model) }
        }
        .capabilityToast($capabilityToast)
        .navigationTitle(L("Agent 配置", "Agent configuration"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(busy ? L("保存中", "Saving") : L("保存", "Save")) { Task { await save() } }
                    .fontWeight(.semibold)
                    .disabled(!canSave)
            }
        }
        .navigationBarBackButtonHidden(dirty || pending || roleHasUnsavedChanges)
        .toolbar {
            if dirty || pending || roleHasUnsavedChanges {
                ToolbarItem(placement: .navigation) {
                    Button(L("返回", "Back")) { confirmLeave = true }
                }
            }
        }
        .confirmationDialog(L("离开并放弃未保存草稿？", "Leave and discard unsaved draft?"), isPresented: $confirmLeave, titleVisibility: .visible) {
            Button(L("离开", "Leave"), role: .destructive) { dismiss() }
        }
        .confirmationDialog(L("确认放宽协作范围？", "Confirm widening collaboration scope?"), isPresented: $confirmScopeWiden, titleVisibility: .visible) {
            Button(L("确认放宽并保存", "Confirm and save")) { Task { await save(confirmedScopeWiden: true) } }
        } message: {
            Text(scopeWidenMessage)
        }
        .sheet(item: $preview) { value in AgentTextSheet(title: L("提示词预览", "Prompt preview"), text: value.prompt, preview: true) }
        .task { lifecycleUserID = await client.session.currentUser()?.owner_id; await load() }
        .onChange(of: lifecycleContact?.status) { old, new in
            if new != "online" { ready = false }
            if old != nil && old != new { Task { await load() } }
        }
        .refreshable { await load() }
        .task { repeat { lifecycleContact = try? await client.contacts(kind: "agent").first { $0.agent_id == agentID }; try? await Task.sleep(for: .seconds(3)) } while !Task.isCancelled }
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
        let online = lifecycleContact?.status == "online"
        let deviceLabel = [
            online ? L("在线", "Online") : L("离线", "Offline"),
            lifecycleContact?.node_name?.isEmpty == false ? lifecycleContact?.node_name : nil,
        ].compactMap { $0 }.joined(separator: " · ")

        return CrewdenHeroCard(tint: personal ? NanoTheme.softAccent.opacity(0.70) : assistantPaper(agentID, config?.avatar_variant)) {
            HStack(alignment: .center, spacing: 12) {
                AvatarView(id: heroAvatarIdentity, size: 56)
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
                            .disabled(personal || configurationDisabled)
                            .accessibilityLabel(L("名称", "Name"))
                        let _ = config
                    } else {
                        Text(agentID).font(.headline).foregroundStyle(NanoTheme.ink)
                    }
                    HStack(spacing: 6) {
                        if lifecycleContact != nil {
                            CrewdenStatusPill(text: deviceLabel, tone: online ? .success : .neutral, dot: online ? .green : .secondary)
                        }
                        if personal {
                            CrewdenStatusPill(text: L("个人助手", "Personal"), tone: .brand)
                        }
                    }
                }
            }

            if config != nil {
                TextField(L("一句话简介，让团队知道它擅长什么", "Short bio so teammates know what it helps with"), text: $draft.description, axis: .vertical)
                    .font(.subheadline)
                    .lineLimit(1...4)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .background(NanoTheme.surface.opacity(0.82), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(NanoTheme.border.opacity(0.8), lineWidth: 1)
                    }
                    .disabled(configurationDisabled)
                    .accessibilityLabel(L("描述", "Description"))
            }

            Rectangle().fill(NanoTheme.border.opacity(0.65)).frame(height: 0.5)

            AgentLifecycleControls(
                client: client,
                agentID: agentID,
                canManage: lifecycleUserID != nil && config?.owner_id == lifecycleUserID,
                online: online,
                configuration: true,
                deletionName: (personal || onDeleted == nil) ? nil : config?.display_name,
                deletionInProgress: $deleting,
                onDeleted: onDeleted.map { finished in
                    { finished(); dismiss() }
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
                if let inherited = data["inherited_approval_rules"].stringValue {
                    CrewdenDivider()
                    CrewdenKeyValueRow(
                        label: L("继承的审批规则", "Inherited approval"),
                        value: ["cc": "CC", "codex": "Codex", "dsh": "DSH"][inherited] ?? inherited
                    )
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
            footer: explanation,
            contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)
        ) {
            CrewdenSegmentControl(options: options, selection: $draft.collaboration_scope, disabled: configurationDisabled)
        }
    }

    // MARK: - Section 4: Model, Approval & Background Engines

    private func modelAndEngineSection(_ config: AgentConfig) -> some View {
        let inherited = ["cc": "CC", "codex": "Codex", "dsh": "DSH"][capabilities?.inherited_approval_rules ?? ""] ?? L("待电脑确认", "Awaiting computer")
        let selectedModelDisplay = draft.default_model.isEmpty ? defaultModelLabel : modelLabel(draft.default_model)
        let reasoningDisplay: String = {
            if reasoning?.kind == "selectable" {
                return draft.reasoning_effort.isEmpty
                    ? (L("模型默认", "Model default") + (reasoning?.default.map { " · \($0)" } ?? ""))
                    : draft.reasoning_effort
            }
            return draft.reasoning_effort.isEmpty ? L("模型固定或未报告", "Fixed or unreported") : draft.reasoning_effort
        }()

        return CrewdenSection(L("模型与执行", "Model & execution")) {
            // Primary model
            Menu {
                Picker(L("主模型", "Primary model"), selection: $draft.default_model) {
                    Text(defaultModelLabel).tag("")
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
            .disabled(capabilities == nil || configurationDisabled)

            CrewdenDivider()

            // Reasoning effort
            if reasoning?.kind == "selectable" {
                Menu {
                    Picker(L("推理强度", "Reasoning effort"), selection: $draft.reasoning_effort) {
                        Text(L("模型默认", "Model default") + (reasoning?.default.map { " · \($0)" } ?? "")).tag("")
                        if !draft.reasoning_effort.isEmpty && !(reasoning?.levels ?? []).contains(draft.reasoning_effort) {
                            Text(draft.reasoning_effort + L("（原配置）", " (stored)")).tag(draft.reasoning_effort)
                        }
                        ForEach(reasoning?.levels ?? [], id: \.self) { Text($0).tag($0) }
                    }
                } label: {
                    CrewdenRow(L("推理强度", "Reasoning effort"), subtitle: reasoningDisplay, symbol: "gauge.with.dots.needle.67percent", tone: .neutral) {
                        Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                    }
                }
                .buttonStyle(.plain)
                .disabled(configurationDisabled)
            } else {
                CrewdenKeyValueRow(label: L("推理强度", "Reasoning effort"), value: reasoningDisplay)
            }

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
                            .disabled(index == 0 || configurationDisabled)
                            .accessibilityLabel(L("上移备用模型", "Move fallback up"))

                            Button { draft.model_fallbacks.remove(at: index) } label: {
                                Image(systemName: "minus")
                            }
                            .buttonStyle(.crewdenChip)
                            .disabled(configurationDisabled)
                            .accessibilityLabel(L("移除备用模型", "Remove fallback"))
                        }
                    }

                    let candidates = models.filter {
                        $0.name != (draft.default_model.isEmpty ? capabilities?.platform_default_model : draft.default_model)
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
                    .disabled(capabilities == nil || candidates.isEmpty || configurationDisabled)
                }
                .padding(.horizontal, 14)
                .padding(.bottom, 12)
            }

            CrewdenDivider()

            // Approval mode
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 10) {
                    CrewdenIconBadge(symbol: "checkmark.shield", tone: .warm)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(L("操作审批", "Operation approval"))
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(NanoTheme.ink)
                        Text(L("下轮生效 · 电脑默认：\(inherited)", "Next task · Computer default: \(inherited)"))
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                    }
                }
                CrewdenSegmentControl(
                    options: [
                        CrewdenSegmentOption(value: "", title: L("沿用电脑", "Follow PC")),
                        CrewdenSegmentOption(value: "cc", title: "CC"),
                        CrewdenSegmentOption(value: "codex", title: "Codex"),
                    ],
                    selection: $draft.approval_mode,
                    disabled: configurationDisabled
                )
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)

            // Background execution engines (Global / PA only)
            if draft.work_mode != "single_thread" || personal {
                CrewdenDivider()
                AgentWorkerPolicySection(
                    draft: $draft,
                    capabilities: capabilities,
                    client: client,
                    nodeID: config.node_id ?? capabilities?.node_id,
                    personal: personal,
                    serverRevokedRuntimes: serverRevokedRuntimes,
                    disabled: configurationDisabled,
                    embeddedInCard: true,
                    onWorkersRefreshed: { refreshed in capabilities?.worker_runtimes = refreshed }
                )
            }
        }
    }

    // MARK: - Section 5: 2×2 Capability & Runtime Entry Grid

    private var capabilityGridSection: some View {
        let columns = dynamicTypeSize.isAccessibilitySize
            ? [GridItem(.flexible())]
            : [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)]
        let toolsSubtitle: String = {
            let base = L("\(enabledToolCount) 项工具", "\(enabledToolCount) tools")
            return proactiveSummary.map { "\(base) · \($0)" } ?? base
        }()
        let skillsSubtitle = disabledSkillsCount == 0
            ? L("默认全启用", "All enabled")
            : L("已禁用 \(disabledSkillsCount) 项", "\(disabledSkillsCount) disabled")
        let heartbeatSubtitle = draft.heartbeat.every.flatMap { $0.isEmpty ? nil : L("每 \($0) 心跳", "Every \($0)") }
            ?? L("心跳与定时任务", "Heartbeat & jobs")

        return VStack(alignment: .leading, spacing: 6) {
            Text(L("能力与运行", "Capabilities & runtime"))
                .font(.footnote.weight(.semibold))
                .foregroundStyle(NanoTheme.muted)
                .padding(.horizontal, 4)
                .accessibilityAddTraits(.isHeader)

            LazyVGrid(columns: columns, spacing: 10) {
                NavigationLink {
                    AgentToolsAndFeaturesView(
                        draft: $draft,
                        capabilities: capabilities,
                        personal: personal,
                        disabled: configurationDisabled,
                        onCapabilityChange: changeCapabilities,
                        capabilityToast: $capabilityToast,
                        dirty: dirty && !pending && !conflicted,
                        canSave: canSave,
                        busy: busy,
                        error: error,
                        saved: saved,
                        onDiscard: discardDraft,
                        onSave: { Task { await save() } }
                    )
                } label: {
                    capabilityTile(
                        title: L("工具与特性", "Tools & features"),
                        subtitle: toolsSubtitle,
                        symbol: "wrench.and.screwdriver.fill",
                        tone: .brand
                    )
                }
                .buttonStyle(.plain)

                NavigationLink {
                    AgentSkillsPickerView(
                        draft: $draft,
                        capabilities: capabilities,
                        personal: personal,
                        disabled: configurationDisabled,
                        onCapabilityChange: changeCapabilities,
                        capabilityToast: $capabilityToast,
                        dirty: dirty && !pending && !conflicted,
                        canSave: canSave,
                        busy: busy,
                        error: error,
                        saved: saved,
                        onDiscard: discardDraft,
                        onSave: { Task { await save() } }
                    )
                } label: {
                    capabilityTile(
                        title: L("技能选择", "Skills"),
                        subtitle: skillsSubtitle,
                        symbol: "sparkles",
                        tone: .warm
                    )
                }
                .buttonStyle(.plain)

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

                NavigationLink {
                    AgentHeartbeatAndScheduleView(
                        draft: $draft,
                        client: client,
                        agentID: agentID,
                        disabled: configurationDisabled,
                        dirty: dirty && !pending && !conflicted,
                        canSave: canSave,
                        busy: busy,
                        error: error,
                        saved: saved,
                        onDiscard: discardDraft,
                        onSave: { Task { await save() } }
                    )
                } label: {
                    capabilityTile(
                        title: L("心跳与定时", "Heartbeat & jobs"),
                        subtitle: heartbeatSubtitle,
                        symbol: "clock.badge.checkmark",
                        tone: .brand
                    )
                }
                .buttonStyle(.plain)
            }
        }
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
                CrewdenKeyValueRow(
                    label: L("工作模式", "Work mode"),
                    value: config.work_mode == "global" ? L("全局模式", "Global") : L("单会话", "Single conversation")
                )
                CrewdenDivider()
                VStack(alignment: .leading, spacing: 4) {
                    Text(L("工作目录", "Working directory"))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(NanoTheme.muted)
                    Text(config.workspace_root ?? L("等待电脑确认工作目录", "Waiting for the computer to confirm the working directory"))
                        .font(.system(.caption, design: .monospaced))
                        .foregroundStyle(NanoTheme.ink)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(L("工作模式和目录在创建后固定。", "Work mode and directory are fixed after creation."))
                        .font(.caption2)
                        .foregroundStyle(NanoTheme.muted)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
            }
        }
    }

    private var statusAndActionsSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            CrewdenFeedbackBanner(
                error: error,
                notice: saved ? L("配置已由节点确认；聊天在下一轮采用新配置。", "Configuration confirmed by the node. Chats adopt it on the next turn.") : nil
            )

            if pending {
                CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(L("已提交，等待节点确认。请勿重复保存。", "Submitted; waiting for node confirmation. Do not save again."))
                            .font(.subheadline)
                        Button(L("重读确认状态", "Reload confirmation status")) { Task { await reconcile() } }
                            .buttonStyle(.crewdenSecondaryFull)
                            .disabled(busy)
                    }
                }
            } else if conflicted {
                CrewdenSection(L("版本冲突核对", "Version conflict"), contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(L("草稿仍在。先重读服务端版本，然后核对差异。", "Your draft is preserved. Reload the server version and review the differences."))
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                        Button(L("重读最新配置", "Reload latest configuration")) { Task { await readConflict() } }
                            .buttonStyle(.crewdenSecondaryFull)
                        if let currentConfig {
                            DisclosureGroup(L("查看服务端配置", "Inspect server configuration")) {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(currentConfig.display_name).font(.subheadline.weight(.semibold))
                                    if !currentConfig.description.isEmpty { Text(currentConfig.description).font(.caption) }
                                    Text(L("模型", "Model") + ": " + (currentConfig.default_model ?? "—")).font(.caption)
                                    Text(L("备用模型", "Fallbacks") + ": " + currentConfig.model_fallbacks.joined(separator: ", ")).font(.caption)
                                    Text(L("工具", "Tools") + ": " + currentConfig.tool_allowlist.filter { $0 != "memory" }.joined(separator: ", ")).font(.caption)
                                    Text((currentConfig.skills_selection_mode == "explicit_denylist" ? L("已禁用 Skills: ", "Disabled skills: ") : "Skills: ") + (currentConfig.skills ?? []).joined(separator: ", ")).font(.caption)
                                    Text(L("Skills 选择模式", "Skill selection mode") + ": " + (currentConfig.skills_selection_mode ?? "default_discovery")).font(.caption)
                                    Text(L("推理强度", "Reasoning effort") + ": " + (currentConfig.reasoning_effort ?? L("默认", "Default"))).font(.caption)
                                    Text(L("审批模式", "Approval mode") + ": " + (currentConfig.approval_mode ?? L("继承", "Inherited"))).font(.caption)
                                    Text(L("协作范围", "Collaboration scope") + ": " + (currentConfig.collaboration_scope == "owner_only" ? L("私有（仅自己与名下助手）", "Private (you & your assistants)") : currentConfig.collaboration_scope == "project" ? L("项目级（共处私密群成员）", "Project (shared private group members)") : L("团队公开", "Team public"))).font(.caption)
                                    ForEach(currentConfig.features.keys.filter { !["memory_curation", "skill_creation"].contains($0) }.sorted(), id: \.self) { key in
                                        Text("\(agentFeatureName(key)): \(currentConfig.features[key] == true ? L("启用", "Enabled") : L("关闭", "Disabled"))").font(.caption)
                                    }
                                    if let heartbeat = currentConfig.heartbeat_json { Text("Heartbeat: " + heartbeat).font(.caption2) }
                                    Text(L("版本", "Version") + ": \(currentConfig.profile_version)").font(.caption)
                                }
                                .padding(.top, 6)
                                .textSelection(.enabled)
                            }
                            .font(.subheadline.weight(.medium))

                            Button(L("保留草稿，基于此版本继续编辑", "Keep draft and edit against this version")) {
                                self.config = currentConfig; conflicted = false; self.currentConfig = nil; error = nil
                            }
                            .buttonStyle(.crewdenOutlineFull)

                            Button(L("使用服务端配置替换草稿", "Replace draft with server configuration"), role: .destructive) {
                                self.config = currentConfig
                                draft = currentConfig.draft
                                draft.fixed_tools = capabilities?.fixed_tools ?? []
                                draft.tool_allowlist = draft.sanitizeStaticTools(personal: personal, capabilities: capabilities)
                                conflicted = false; self.currentConfig = nil; error = nil
                            }
                            .buttonStyle(.crewdenDestructiveFull)
                        }
                    }
                }
            } else {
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

    private func changeCapabilities(_ actions: [CapabilityAction]) {
        guard let action = actions.first else { return }
        capabilityToast = nil
        guard let capabilities, !checkingCapability else { return }
        var candidate = draft
        let blocks = candidate.changeCapabilities(actions, capabilities: capabilities, personal: personal)
        if let block = blocks.first { capabilityToast = .init(text: block.message, anchor: action.kind + ":" + action.name); return }
        candidate.tool_allowlist = candidate.sanitizeStaticTools(personal: personal, capabilities: capabilities)
        let removed = candidate.removingCapabilities(from: draft, capabilities: capabilities, personal: personal)
        if removed.isEmpty { draft = candidate; return }
        checkingCapability = true
        Task {
            defer { checkingCapability = false }
            do {
                let usage: CapabilityUsage = try await client.get(agentPath(agentID) + "/capability-usage")
                if let block = usage.blocks(removing: removed).first { capabilityToast = .init(text: block.message, anchor: action.kind + ":" + action.name); return }
                // Apply against the current draft so unrelated edits survive the request.
                let blocks = draft.changeCapabilities(actions, capabilities: capabilities, personal: personal)
                draft.tool_allowlist = draft.sanitizeStaticTools(personal: personal, capabilities: capabilities)
                if let block = blocks.first { capabilityToast = .init(text: block.message, anchor: action.kind + ":" + action.name) }
            } catch { capabilityToast = .init(text: CapabilityBlock(code: "capability_unavailable", target: action.target).message, anchor: action.kind + ":" + action.name) }
        }
    }

    private func load() async {
        do {
            let value: AgentConfigSnapshot = try await client.get(agentPath(agentID) + "/settings")
            try Task.checkCancellation()
            let wasDirty = dirty
            capabilities = value.live_capabilities
            if !wasDirty {
                config = value.config
                draft = value.config.draft
                draft.tool_allowlist = draft.sanitizeStaticTools(personal: personal, capabilities: capabilities)
            } else if config?.profile_version != value.config.profile_version {
                currentConfig = value.config
                conflicted = true
            } else {
                draft.tool_allowlist = draft.sanitizeStaticTools(personal: personal, capabilities: capabilities)
            }
            draft.fixed_tools = capabilities?.fixed_tools ?? []
            settingsRead = value.display; ready = value.ready
            if value.pending_operation != nil { pending = true }
            capabilityError = value.ready || value.pending_operation != nil ? nil : L("等待电脑确认配置", "Waiting for configuration from the computer")
            error = nil
        } catch {
            guard !Task.isCancelled else { return }
            ready = false; self.error = agentError(error)
            if let api = error as? APIError, [401, 403, 404].contains(api.status) {
                config = nil; capabilities = nil; currentConfig = nil; settingsRead = nil; draft = AgentDraft()
            }
        }
    }

    private func save(confirmedScopeWiden: Bool = false) async {
        guard let config, ready, !deleting else { return }
        if !confirmedScopeWiden && config.collaboration_scope == "owner_only" && draft.collaboration_scope != "owner_only" {
            confirmScopeWiden = true
            return
        }
        busy = true; saved = false; error = nil; defer { busy = false }
        do {
            let value: AgentConfig = try await client.send(agentPath(agentID) + "/config", method: "PATCH", body: draft.payload(version: config.profile_version, confirmScopeWiden: confirmedScopeWiden, personal: personal, capabilities: capabilities))
            self.config = value; draft = value.draft; draft.fixed_tools = capabilities?.fixed_tools ?? []; draft.tool_allowlist = draft.sanitizeStaticTools(personal: personal, capabilities: capabilities); saved = true
        }
        catch {
            if (error as? APIError)?.code == "scope_widen_confirmation_required" {
                confirmScopeWiden = true
                return
            }
            if let blocks = (error as? APIError)?.blocks, let block = blocks.first, let capabilities {
                draft.restoreCapabilities(blocks, capabilities: capabilities, personal: personal)
                capabilityToast = .init(text: block.message, anchor: block.target.kind + ":" + actionAnchor(block))
            } else { self.error = agentError(error); pending = (error as? APIError)?.code == "config_apply_pending" || !(error is APIError); conflicted = !pending && isAgentStateConflict(error) }
        }
    }

    private func actionAnchor(_ block: CapabilityBlock) -> String { block.target.name }

    private func reconcile() async {
        busy = true; defer { busy = false }
        do {
            let snapshot: AgentConfigSnapshot = try await client.get(agentPath(agentID) + "/settings")
            capabilities = snapshot.live_capabilities; settingsRead = snapshot.display; ready = snapshot.ready
            guard snapshot.pending_operation == nil else { return }
            pending = false
            let value = snapshot.config
            var current = value.draft
            current.fixed_tools = draft.fixed_tools
            current.tool_allowlist = current.sanitizeStaticTools(personal: personal, capabilities: capabilities)
            if !dirty || current.payload(personal: personal, capabilities: capabilities) == draft.payload(personal: personal, capabilities: capabilities) {
                config = value; draft = current; saved = true; error = nil
            } else if value.profile_version != config?.profile_version {
                currentConfig = value; conflicted = true; saved = false
                error = L("电脑已确认其他配置，请核对当前版本及草稿。", "The computer confirmed different settings. Review the current version against your draft.")
            } else {
                error = L("服务器版本未改变；草稿已保留，可核对后重试。", "The server version is unchanged. Review the preserved draft before retrying.")
            }
        } catch { self.error = agentError(error) }
    }

    private func readConflict() async {
        do { currentConfig = try await client.get(agentPath(agentID) + "/config") } catch { self.error = agentError(error) }
    }

    private func loadPreview() async {
        busy = true; defer { busy = false }
        do { preview = try await client.send(agentPath(agentID) + "/prompt-preview", body: draft.previewPayload(capabilities: capabilities, creating: false, customWorkspace: false, personal: personal)) }
        catch { self.error = agentError(error) }
    }
}

// MARK: - Subpage 1: Tools & Features

/// Dedicated subpage for runtime features (including Proactive planning ↔ Task graph dependency) and tool toggles.
struct AgentToolsAndFeaturesView: View {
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
    var onDiscard: (() -> Void)? = nil
    var onSave: (() -> Void)? = nil

    @State private var search = ""
    @State private var expandedTool: String?

    var body: some View {
        let resolvedFeatures = draft.effectiveFeatures(capabilities: capabilities, personal: personal)
        let features = (capabilities?.featuresForMode(mode: draft.work_mode, personal: personal) ?? [])
            .filter { !["memory_curation", "skill_creation"].contains($0.key) }

        let fixed = capabilities?.fixedTools(mode: draft.work_mode, personal: personal) ?? AgentCapabilities.modeFixedTools(mode: draft.work_mode, personal: personal)
        let effectiveStatic = draft.effectiveSelectedTools(capabilities: capabilities)
        let allowsManager = effectiveStatic.contains("plugin_manager")
        let baseTools = (capabilities?.tools ?? []).filter { $0.name != "memory" }
        let missingFixed = fixed.filter { name in name != "memory" && !baseTools.contains { $0.name == name } }.map { AgentOption(name: $0) }
        let allTools = baseTools + missingFixed
        let trimmed = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let visibleTools = trimmed.isEmpty ? allTools : allTools.filter {
            $0.name.localizedCaseInsensitiveContains(trimmed)
                || ($0.description?.localizedCaseInsensitiveContains(trimmed) ?? false)
        }
        let missingStored = draft.sanitizeStaticTools(personal: personal, capabilities: capabilities).filter { tool in
            tool != "memory" && !allTools.contains { $0.name == tool }
        }

        CrewdenFormPage {
            CrewdenFeedbackBanner(
                error: error,
                notice: saved ? L("配置已保存。", "Configuration saved.") : nil
            )

            if !features.isEmpty {
                CrewdenSection(L("功能特性", "Runtime features")) {
                    ForEach(Array(features.enumerated()), id: \.element.id) { index, feature in
                        if index > 0 { CrewdenDivider() }
                        CrewdenToggleRow(
                            title: agentFeatureName(feature.key),
                            subtitle: agentFeatureSubtitle(feature.key, personal: personal, workMode: draft.work_mode),
                            isOn: Binding(
                                get: { resolvedFeatures[feature.key] ?? draft.isFeatureEnabled(feature) },
                                set: { onCapabilityChange([.init(kind: "feature", name: feature.key, enabled: $0)]) }
                            )
                        )
                        .disabled(disabled)
                        .capabilityAnchor("feature:" + feature.key)
                    }
                }
            }

            NanoSearchField(text: $search, prompt: L("搜索工具名称或说明", "Search tools"))

            CrewdenSection(L("可用工具", "Available tools"), trailing: "\(visibleTools.count)") {
                if visibleTools.isEmpty {
                    Text(L("没有匹配的工具", "No matching tools"))
                        .font(.caption)
                        .foregroundStyle(NanoTheme.muted)
                        .padding(14)
                } else {
                    ForEach(Array(visibleTools.enumerated()), id: \.element.id) { index, option in
                        if index > 0 { CrewdenDivider() }
                        let isOn = option.source_group == "workspace"
                            ? (fixed.contains(option.name) || (allowsManager && option.enabled != false))
                            : (fixed.contains(option.name) || effectiveStatic.contains(option.name))
                        let hasDesc = !(option.description ?? "").isEmpty
                        let isExpanded = expandedTool == option.name

                        VStack(alignment: .leading, spacing: 4) {
                            CrewdenToggleRow(
                                title: option.name,
                                subtitle: hasDesc && !isExpanded ? option.description : nil,
                                isOn: Binding(
                                    get: { isOn },
                                    set: { onCapabilityChange([.init(kind: "tool", name: option.name, enabled: $0)]) }
                                )
                            )
                            .disabled(disabled)
                            .capabilityAnchor("tool:" + option.name)

                            if let description = option.description, !description.isEmpty {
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
                CrewdenSaveBar(dirty: dirty, canSave: canSave, busy: busy, onDiscard: onDiscard, onSave: onSave)
            }
        }
        .capabilityToast($capabilityToast)
        .navigationTitle(L("工具与特性", "Tools & features"))
        .navigationBarTitleDisplayMode(.inline)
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
    var onDiscard: (() -> Void)? = nil
    var onSave: (() -> Void)? = nil

    @State private var search = ""

    var body: some View {
        let trimmed = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let availableSkills = (capabilities?.skills ?? []).filter {
            $0.name != "skill-creator" && ((($0.name != "nano-proactive-care" && $0.name != "nano-event-source-development") || personal || draft.work_mode == "global"))
        }
        let candidateNames = availableSkills.map(\.name)
        let filteredSkills = trimmed.isEmpty ? availableSkills : availableSkills.filter {
            $0.name.localizedCaseInsensitiveContains(trimmed)
                || ($0.description?.localizedCaseInsensitiveContains(trimmed) ?? false)
                || ($0.location?.localizedCaseInsensitiveContains(trimmed) ?? false)
        }
        let uncataloged = draft.skills.filter { skill in
            skill != "skill-creator"
                && ((skill != "nano-proactive-care" && skill != "nano-event-source-development") || personal || draft.work_mode == "global")
                && !(capabilities?.skills.contains { $0.name == skill } ?? false)
        }

        CrewdenFormPage {
            CrewdenFeedbackBanner(
                error: error,
                notice: saved ? L("配置已保存。", "Configuration saved.") : nil
            )

            Text(L("新技能默认启用；取消勾选的技能保持禁用。", "New skills are enabled by default; unchecked skills stay disabled."))
                .font(.caption)
                .foregroundStyle(NanoTheme.muted)
                .padding(.horizontal, 4)

            NanoSearchField(text: $search, prompt: L("搜索技能名称或说明", "Search skills"))

            if capabilities == nil {
                CrewdenLoadingCard(title: L("正在读取技能目录…", "Loading skill catalog…"))
            } else {
                ForEach(["workspace", "global", "compatibility"], id: \.self) { group in
                    let options = filteredSkills.filter { $0.skillGroup(workspaceRoot: draft.workspace_root) == group }
                    if !options.isEmpty {
                        let enabled = Set(draft.enabledSkills(candidates: candidateNames))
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
                                        get: { draft.enabledSkills(candidates: candidateNames).contains(option.name) },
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
                CrewdenSaveBar(dirty: dirty, canSave: canSave, busy: busy, onDiscard: onDiscard, onSave: onSave)
            }
        }
        .capabilityToast($capabilityToast)
        .navigationTitle(L("技能选择", "Skills"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: - Subpage 3: Heartbeat & Scheduled Jobs

/// Dedicated subpage pairing draft-backed heartbeat settings with separately managed cron jobs.
struct AgentHeartbeatAndScheduleView: View {
    @Binding var draft: AgentDraft
    let client: IMClient
    let agentID: String
    var disabled = false
    var dirty = false
    var canSave = false
    var busy = false
    var error: String? = nil
    var saved = false
    var onDiscard: (() -> Void)? = nil
    var onSave: (() -> Void)? = nil

    var body: some View {
        CrewdenFormPage {
            CrewdenFeedbackBanner(
                error: error,
                notice: saved ? L("配置已保存。", "Configuration saved.") : nil
            )

            AgentHeartbeatFields(draft: $draft, client: client, agentID: agentID, disabled: disabled)

            CrewdenSection(
                L("定时任务", "Scheduled jobs"),
                footer: L("定时任务独立于上方心跳设置，增删后立即生效。", "Scheduled jobs are managed independently from heartbeat settings.")
            ) {
                NavigationLink {
                    AgentCronView(client: client, agentID: agentID)
                } label: {
                    CrewdenNavRow(
                        title: L("现有定时任务", "Existing scheduled jobs"),
                        subtitle: L("查看、核对或删除已安排的周期任务", "Review or remove scheduled recurring jobs"),
                        symbol: "calendar.badge.clock",
                        tone: .brand
                    )
                }
                .buttonStyle(.plain)
            }
        } footer: {
            if let onDiscard, let onSave {
                CrewdenSaveBar(dirty: dirty, canSave: canSave, busy: busy, onDiscard: onDiscard, onSave: onSave)
            }
        }
        .navigationTitle(L("心跳与定时", "Heartbeat & jobs"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: - Heartbeat Card

struct AgentHeartbeatFields: View {
    @Binding var draft: AgentDraft
    let client: IMClient; let agentID: String
    var disabled = false
    @State private var document: AgentPrompt?
    @State private var error: String?

    var body: some View {
        CrewdenSection(
            L("心跳设置", "Heartbeat settings"),
            footer: L("按你所在地时间生效；修改后随主配置保存。", "Uses your local time; saved with the assistant configuration.")
        ) {
            CrewdenFieldRow(
                label: L("心跳间隔", "Interval"),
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

// MARK: - Transitional Form-Compatible Fields (Removed in M2 when AgentCreateView migrates)

struct AgentEditorFields: View {
    @Binding var draft: AgentDraft
    let capabilities: AgentCapabilities?
    var onCapabilityChange: (([CapabilityAction]) -> Void)? = nil
    var personal = false
    var client: IMClient? = nil
    var nodeID: String? = nil
    var serverRevokedRuntimes: [String] = []
    var onWorkersRefreshed: (([WorkerRuntimeCatalogItem]) -> Void)? = nil
    var approvalRules: String? = nil
    var customApprovalWorkspace = false
    var showProfile = true
    var showModels = true
    var showCapabilities = true
    var configurationDisabled = false
    var roleEditor: AgentRoleEditor?
    @State private var addingFallback = ""
    private var models: [AgentModelOption] { capabilities?.models ?? [] }
    private var reasoning: AgentModelOption.Reasoning? { models.first { $0.name == (draft.default_model.isEmpty ? capabilities?.platform_default_model : draft.default_model) }?.reasoning }
    var body: some View {
        Group {
        Group {
        if showProfile { Section(L("基本资料", "Profile")) {
            VStack(alignment: .leading, spacing: 7) {
                Text(L("名称", "Name")).font(.caption).foregroundStyle(NanoTheme.muted)
                TextField(L("名称", "Name"), text: $draft.display_name).disabled(personal)
            }.padding(.vertical, 4)
            VStack(alignment: .leading, spacing: 7) {
                Text(L("描述", "Description")).font(.caption).foregroundStyle(NanoTheme.muted)
                TextField(L("描述", "Description"), text: $draft.description, axis: .vertical).lineLimit(2...6)
            }.padding(.vertical, 4)
            Picker(L("协作范围", "Collaboration scope"), selection: $draft.collaboration_scope) {
                Text(L("团队公开", "Team public")).tag("team")
                if !personal { Text(L("项目级（共处私密群成员）", "Project (shared private group members)")).tag("project") }
                Text(L("私有（仅自己与名下助手）", "Private (you & your assistants)")).tag("owner_only")
            }
        } }
        if showModels { Section(L("审批模式", "Approval mode")) {
            let rules = customApprovalWorkspace ? approvalRules : capabilities?.inherited_approval_rules
            let inherited = ["cc": "CC", "codex": "Codex", "dsh": "DSH"][rules ?? ""] ?? L("待电脑确认", "Awaiting computer")
            Picker(L("审查方式", "Review strategy"), selection: $draft.approval_mode) {
                Text(L("沿用电脑", "Use computer setting") + " · " + inherited).tag("")
                Text("CC").tag("cc")
                Text("Codex").tag("codex")
            }
            Text(L("下轮任务生效，自动审批沿用电脑设置。", "Takes effect on the next task. Automatic approval follows the computer’s setting.")).font(.caption).foregroundStyle(.secondary)
        } }
        if showModels { Section(L("模型与推理", "Model and reasoning")) {
            Menu {
                Picker(L("主模型", "Primary model"), selection: $draft.default_model) {
                    Text(defaultModelLabel).tag("")
                    if !draft.default_model.isEmpty && !models.contains(where: { $0.name == draft.default_model }) { Text(draft.default_model + L("（当前不可用）", " (unavailable)")).tag(draft.default_model) }
                    ForEach(models) { model in Text(model.displayLabel).tag(model.name) }
                }
            } label: {
                VStack(alignment: .leading, spacing: 7) {
                    Text(L("主模型", "Primary model")).font(.subheadline).foregroundStyle(.secondary)
                    HStack(alignment: .top) {
                        Text(draft.default_model.isEmpty ? defaultModelLabel : modelLabel(draft.default_model))
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 8)
                        Image(systemName: "chevron.up.chevron.down").font(.caption)
                    }.foregroundStyle(NanoTheme.accent)
                }.frame(maxWidth: .infinity, alignment: .leading)
            }.disabled(capabilities == nil)
            if reasoning?.kind == "selectable" {
                Picker(L("推理强度", "Reasoning effort"), selection: $draft.reasoning_effort) {
                    Text(L("模型默认", "Model default") + (reasoning?.default.map { " · \($0)" } ?? "")).tag("")
                    if !draft.reasoning_effort.isEmpty && !(reasoning?.levels ?? []).contains(draft.reasoning_effort) { Text(draft.reasoning_effort + L("（原配置）", " (stored)")).tag(draft.reasoning_effort) }
                    ForEach(reasoning?.levels ?? [], id: \.self) { Text($0).tag($0) }
                }
            } else { LabeledContent(L("推理强度", "Reasoning effort"), value: draft.reasoning_effort.isEmpty ? L("模型固定或未报告", "Fixed or unreported") : draft.reasoning_effort) }
            DisclosureGroup(L("备用模型", "Fallback models") + " · \(draft.model_fallbacks.count)") {
            ForEach(Array(draft.model_fallbacks.enumerated()), id: \.offset) { index, model in
                HStack {
                    Text("\(index + 1). " + modelLabel(model)).fixedSize(horizontal: false, vertical: true)
                    Spacer()
                    Button { draft.model_fallbacks.swapAt(index, index - 1) } label: { Image(systemName: "arrow.up") }.disabled(index == 0).accessibilityLabel(L("上移备用模型", "Move fallback up"))
                    Button { draft.model_fallbacks.remove(at: index) } label: { Image(systemName: "minus.circle") }.accessibilityLabel(L("移除备用模型", "Remove fallback"))
                }.buttonStyle(.borderless)
            }
            Picker(L("添加备用模型", "Add fallback model"), selection: $addingFallback) {
                Text(L("选择模型", "Select model")).tag("")
                ForEach(models.filter { $0.name != (draft.default_model.isEmpty ? capabilities?.platform_default_model : draft.default_model) && !draft.model_fallbacks.contains($0.name) }) { Text($0.displayLabel).tag($0.name) }
            }.disabled(capabilities == nil)
            .onChange(of: addingFallback) { _, value in if !value.isEmpty { draft.model_fallbacks.append(value); addingFallback = "" } }
            }
        }
            AgentWorkerPolicySection(
                draft: $draft,
                capabilities: capabilities,
                client: client,
                nodeID: nodeID ?? capabilities?.node_id,
                personal: personal,
                serverRevokedRuntimes: serverRevokedRuntimes,
                disabled: configurationDisabled,
                onWorkersRefreshed: onWorkersRefreshed
            )
        }
        }.disabled(configurationDisabled)
        if let roleEditor { roleEditor }
        if showCapabilities { Group {
        Section {
            let fixed = capabilities?.fixedTools(mode: draft.work_mode, personal: personal) ?? AgentCapabilities.modeFixedTools(mode: draft.work_mode, personal: personal)
            let effectiveStatic = draft.effectiveSelectedTools(capabilities: capabilities)
            let allowsManager = effectiveStatic.contains("plugin_manager")
            let visibleOptions: [AgentOption] = {
                let base = (capabilities?.tools ?? []).filter { $0.name != "memory" }
                let missingFixed = fixed.filter { name in name != "memory" && !base.contains { $0.name == name } }.map { AgentOption(name: $0) }
                return base + missingFixed
            }()
            let missingStored = draft.sanitizeStaticTools(personal: personal, capabilities: capabilities).filter { tool in tool != "memory" && !visibleOptions.contains { $0.name == tool } }
            let enabledCount = visibleOptions.filter { option in
                if option.source_group == "workspace" { return fixed.contains(option.name) || (allowsManager && option.enabled != false) }
                return fixed.contains(option.name) || effectiveStatic.contains(option.name)
            }.count + missingStored.count
            DisclosureGroup(L("工具", "Tools") + " · \(enabledCount)") {
                ForEach(visibleOptions) { option in
                    let isOn = option.source_group == "workspace"
                        ? (fixed.contains(option.name) || (allowsManager && option.enabled != false))
                        : (fixed.contains(option.name) || effectiveStatic.contains(option.name))
                    VStack(alignment: .leading) {
                        Toggle(option.name, isOn: Binding(get: { isOn }, set: { change(.init(kind: "tool", name: option.name, enabled: $0)) })).capabilityAnchor("tool:" + option.name)
                    }
                }
                ForEach(missingStored, id: \.self) { Text($0 + L(" · 已保存，目录未报告", " · Stored; not reported in catalog")) }
            }
        }
        Section {
            DisclosureGroup("Skills") {
                if let capabilities {
                    let availableSkills = capabilities.skills.filter {
                        $0.name != "skill-creator" && ((($0.name != "nano-proactive-care" && $0.name != "nano-event-source-development") || personal || draft.work_mode == "global"))
                    }
                    let candidateNames = availableSkills.map(\.name)
                    ForEach(["workspace", "global", "compatibility"], id: \.self) { group in
                        let options = availableSkills.filter { $0.skillGroup(workspaceRoot: draft.workspace_root) == group }
                        if !options.isEmpty {
                            DisclosureGroup(agentSkillGroupName(group)) {
                                ForEach(options) { option in
                                    Toggle(option.name, isOn: Binding(get: { draft.enabledSkills(candidates: candidateNames).contains(option.name) }, set: { change(.init(kind: "skill", name: option.name, enabled: $0)) }))
                                        .capabilityAnchor("skill:" + option.name)
                                }
                            }
                        }
                    }
                }
            }
        }
        Section {
            let resolvedFeatures = draft.effectiveFeatures(capabilities: capabilities, personal: personal)
            DisclosureGroup(L("运行特性", "Runtime features")) {
                ForEach((capabilities?.featuresForMode(mode: draft.work_mode, personal: personal) ?? []).filter { !["memory_curation", "skill_creation"].contains($0.key) }) { feature in
                    Toggle(agentFeatureName(feature.key), isOn: Binding(get: { resolvedFeatures[feature.key] ?? draft.isFeatureEnabled(feature) }, set: { change(.init(kind: "feature", name: feature.key, enabled: $0)) }))
                        .capabilityAnchor("feature:" + feature.key)
                }
            }
        }
        }.disabled(configurationDisabled) }
        }
        .onChange(of: draft.default_model) { _, _ in
            draft.reasoning_effort = ""
            draft.model_fallbacks.removeAll { $0 == (draft.default_model.isEmpty ? capabilities?.platform_default_model : draft.default_model) }
        }
    }
    private var defaultModelLabel: String {
        L("平台默认", "Platform default") + (capabilities?.platform_default_model.map { " · " + modelLabel($0) } ?? "")
    }
    private func modelLabel(_ name: String) -> String { models.first { $0.name == name }?.displayLabel ?? name }
    private func change(_ action: CapabilityAction) { onCapabilityChange?([action]) }
}

func agentFeatureName(_ key: String) -> String {
    switch key {
    case "intelligent_ui": return L("交互式回复", "Intelligent UI")
    case "plugin_management": return L("插件开发与管理", "Plugin development & management")
    case "task_graph": return L("任务图", "Task graphs")
    case "proactive_planning": return L("主动筹划", "Proactive planning")
    case "dreaming": return L("Dreaming · 自动整理记忆", "Dreaming · Automatic memory organization")
    case "cron_scheduling": return L("定时任务", "Scheduled jobs")
    case "heartbeat": return L("心跳", "Heartbeat")
    default: return key
    }
}

func agentFeatureSubtitle(_ key: String, personal: Bool = false, workMode: String = "global") -> String? {
    switch key {
    case "proactive_planning" where personal:
        return L("在对话安静后静默复盘目标进展、建立「待拍板」提议卡，并在合适时机按需提供准备要点。关闭后停止自动复盘与提议立卡；你明确交办的任务与自行设定的定时提醒照常运行。",
                 "Silently reviews goal progress after quiet periods, proposes candidate cards, and prepares notes when helpful. Turning this off stops automatic quiet reviews and proposals; tasks and reminders you explicitly set continue to run.")
    case "proactive_planning":
        return L("在各协作会话安静后原位记账任务进展，并在凌晨 Dreaming 后结合 ROLE.md 在原群或 1 对 1 面板挂出有界「待拍板」提议卡（常规提议静默挂板不发早安问候，仅急需备料或时效风险发工作时段提醒）。关闭后停止自动记账与夜间唤醒；明确交办的任务与既有定时安排照常运行。",
                 "Silently updates task progress in each originating chat after activity settles, then surfaces bounded Proposed cards on the originating group or 1-on-1 board after Dreaming (silent by default with no morning greetings; working-hours nudges only for urgent prep or role-scoped risks). Explicit tasks and schedules continue to run when off.")
    case "task_graph" where personal || workMode == "global":
        return L("承载单卡事项与长线目标脉络（主动筹划开启时需保持启用）。",
                 "Powers single-card tasks and multi-stage goal graphs (required while Proactive planning is on).")
    case "dreaming":
        return L("定期更新长期记忆。关闭后仍可读取已有记忆，也可请求手动整理。",
                 "Periodically update long-term memory. When off, existing memories remain readable and you can request manual organization.")
    default:
        return nil
    }
}

func agentSkillGroupName(_ group: String) -> String {
    switch group { case "workspace": return L("工作区", "Workspace"); case "global": return L("全局", "Global"); case "compatibility": return L("兼容来源", "Compatibility"); default: return L("其他来源", "Other sources") }
}
