import SwiftUI

struct CreationNodeDirectory {
    private(set) var nodes: [AgentNode] = []
    private var changesDuringRead: [String: String]?
    var isLoading: Bool { changesDuringRead != nil }

    mutating func beginRead() { changesDuringRead = [:] }
    mutating func finishRead(_ snapshot: [AgentNode]) {
        nodes = snapshot.map { node in
            var node = node
            if let latest = changesDuringRead?[node.id] { node.status = latest }
            return node
        }
        changesDuringRead = nil
    }

    mutating func failedRead(_ error: Error) {
        changesDuringRead = nil
        if let api = error as? APIError, [401, 403, 404].contains(api.status) { nodes = [] }
    }

    mutating func updateStatus(id: String, status: String) {
        changesDuringRead?[id] = status
        if let index = nodes.firstIndex(where: { $0.id == id }) { nodes[index].status = status }
    }
}

struct AgentCreateView: View {
    private static let singleThreadCreationEnabled = false
    let client: IMClient
    var nodeID: String? = nil
    @Environment(\.teamDiscoveryEnabled) private var teamDiscoveryEnabled
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var capabilityToast: CapabilityToastMessage?
    @Environment(\.scenePhase) private var scenePhase
    @State private var directory = CreationNodeDirectory()
    @State private var optionsRetry = 0
    @State private var nodesError: String?
    @State private var catalogError: String?
    @State private var draftCatalogNode: String?
    @State private var selectionEdited = false
    private var nodes: [AgentNode] { directory.nodes }
    private var nodeOnline: Bool { nodes.first { $0.id == selectedNode }?.status == "online" }
    @State private var selectedNode = ""
    @State private var initialNode = ""
    @State private var capabilities: AgentCapabilities?
    @State private var draft: AgentDraft
    @State private var initialDraft: AgentDraft
    @State private var identifier = NativeAgentID()
    @State private var selectedVariant = 0
    @State private var choosingAppearance = false
    @State private var advanced = false
    @State private var openingChat = false
    init(client: IMClient, nodeID: String? = nil) {
        self.client = client; self.nodeID = nodeID
        let initial = AgentDraft()
        _draft = State(initialValue: initial); _initialDraft = State(initialValue: initial)
    }
    private var hasEdits: Bool { selectedNode != initialNode || draft != initialDraft || customWorkspace || selectedVariant != 0 }

    @State private var customWorkspace = false
    @State private var proactiveDisabledInGlobal = false
    @State private var error: String?
    @State private var busy = false
    @State private var pending = false
    @State private var created: AgentConfig?
    @State private var confirmWorkspace = false
    @State private var workspaceReceipt: JSONValue?
    @State private var runtimeCheck = RuntimeCheck()
    @State private var workspaceConfirmed = false
    private var candidate: RuntimeCandidate { .init(node: selectedNode, draft: draft) }
    @State private var confirmLeave = false
    @State private var preview: AgentPrompt?
    private var isExternalCli: Bool { draft.main_runtime != "dsh" }
    private var catalog: MainRuntimeCatalog { capabilities?.runtimeCatalog ?? .init(hasAPI: false, entries: nil) }
    private var canCreate: Bool { !runtimeCheck.busy && !busy && !pending && nodesError == nil && capabilities?.node_id == selectedNode && draft.signatureIsValid && draft.initialRoleIsValid && draft.workerPolicyValidationError(capabilities: capabilities) == nil && !selectedNode.isEmpty && catalog.allows(draft.main_runtime) && !draft.agent_id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !draft.display_name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (!customWorkspace || !draft.workspace_root.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) && nodes.first(where: { $0.id == selectedNode })?.status == "online" }

    @State private var addingFallback = ""
    @State private var showFallbacks = false
    private var models: [AgentModelOption] { capabilities?.models(for: draft.main_runtime) ?? [] }
    private var activeDefaultModel: String? { capabilities?.defaultModel(for: draft.main_runtime) }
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

    var body: some View {
        CrewdenFormPage {
            if let created {
                CrewdenHeroCard(tint: NanoTheme.softAccent.opacity(0.75)) {
                    VStack(spacing: 12) {
                        AvatarView(id: .created(created), size: 84)
                        Text(created.display_name).font(.title2.bold()).foregroundStyle(NanoTheme.ink)
                        CrewdenStatusPill(text: L("助手已创建", "Assistant created"), tone: .success, dot: .green)
                        Button(openingChat ? L("正在打开…", "Opening…") : L("开始聊天", "Start chatting")) {
                            Task { await openCreatedChat(created) }
                        }
                        .buttonStyle(.crewdenPrimaryFull)
                        .disabled(openingChat)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                }
                CrewdenFeedbackBanner(error: error)
            } else {
                Group {
                    // Identity & purpose hero
                    CrewdenHeroCard(tint: assistantPaper(draft.agent_id, selectedVariant)) {
                        HStack(spacing: 14) {
                            Button { choosingAppearance.toggle() } label: {
                                ZStack(alignment: .bottomTrailing) {
                                    PortraitPreview(personal: false, variant: selectedVariant, size: 58)
                                    Image(systemName: "paintpalette.fill").font(.caption2).frame(width: 22, height: 22)
                                        .foregroundStyle(NanoTheme.accent).background(NanoTheme.surface, in: Circle())
                                }
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(L("助手形象", "Appearance"))

                            VStack(alignment: .leading, spacing: 5) {
                                Text(L("名字", "Name")).font(.caption.weight(.medium)).foregroundStyle(NanoTheme.muted)
                                TextField(L("例如：研究助手", "For example: Research assistant"), text: $draft.display_name)
                                    .font(.headline)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 7)
                                    .background(NanoTheme.surface.opacity(0.88), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                    .overlay {
                                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                                            .strokeBorder(NanoTheme.border, lineWidth: 1)
                                    }
                                HStack(spacing: 6) {
                                    Text("ID")
                                    TextField(L("根据名字生成", "Based on the name"), text: Binding(
                                        get: { draft.agent_id },
                                        set: { identifier.edit($0); draft.agent_id = identifier.suggest(for: draft.display_name) }
                                    ))
                                    .accessibilityLabel("Agent ID")
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                                }
                                .font(.caption.monospaced())
                                .foregroundStyle(NanoTheme.muted)
                            }
                        }
                        if choosingAppearance {
                            PortraitPicker(personal: false, variant: $selectedVariant)
                                .padding(.top, 4)
                        }
                    }

                    CrewdenSection(L("角色与协作", "Role and collaboration")) {
                        AgentSignatureField(draft: $draft, saved: nil)
                            .padding(.horizontal, 14).padding(.vertical, 12)
                        CrewdenDivider()
                        CrewdenFieldRow(
                            label: L("角色约定", "Role agreement"),
                            prompt: L("希望助手做什么、怎么做？", "What should your assistant do, and how?"),
                            text: $draft.initial_role,
                            axis: .vertical,
                            lineLimit: 2...5,
                            accessibilityLabel: L("角色约定", "Role agreement")
                        )
                        Text(L("可以先留空，创建后再和助手一起讨论它的职责和工作方式。", "You can leave this blank and work out the role together in chat."))
                            .font(.caption).foregroundStyle(NanoTheme.muted).padding(.horizontal, 14).padding(.bottom, 10)
                        if !draft.initialRoleIsValid {
                            Text(L("角色约定太长，请缩短后再试。", "The initial role exceeds the 2,000 UTF-16 unit limit."))
                                .font(.caption)
                                .foregroundStyle(.red)
                                .padding(.horizontal, 14)
                                .padding(.bottom, 8)
                        }

                        if teamDiscoveryEnabled {
                            CrewdenDivider()

                            VStack(alignment: .leading, spacing: 8) {
                                Text(L("协作范围", "Collaboration scope"))
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(NanoTheme.muted)
                                CrewdenSegmentControl(
                                    options: [
                                        CrewdenSegmentOption(value: "team", title: L("团队公开", "Team public")),
                                        CrewdenSegmentOption(value: "project", title: L("项目级", "Project")),
                                        CrewdenSegmentOption(value: "owner_only", title: L("私有", "Private")),
                                    ],
                                    selection: $draft.collaboration_scope
                                )
                                Text(draft.collaboration_scope == "owner_only"
                                     ? L("对团队同事隐藏，仅可与你及你名下的其他助手通信或组建内部私密群。", "Hidden from teammates; collaborates only with you and your own assistants.")
                                     : draft.collaboration_scope == "project"
                                       ? L("仅面向与该助手共处同一私密群的项目同事开放发现与私聊（全局模式下含工作记录）。", "Visible and open for direct chat (and Global Work in global mode) only to teammates sharing an active private group with this assistant.")
                                       : L("团队同事可发现并私聊该助手，也可拉入协作群。", "Teammates can find and message this assistant or add it to groups."))
                                    .font(.caption)
                                    .foregroundStyle(NanoTheme.muted)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 10)
                        }
                    }

                    // Run location
                    CrewdenSection(L("运行位置", "Run on")) {
                        let selectedNodeObj = nodes.first(where: { $0.id == selectedNode })
                        let nodeTitle = selectedNodeObj.map { $0.name + " · " + settingsStatus($0.status) } ?? L("选择节点", "Select node")
                        Menu {
                            Picker(L("节点", "Node"), selection: $selectedNode) {
                                Text(L("选择节点", "Select node")).tag("")
                                ForEach(nodes) { Text($0.name + " · " + settingsStatus($0.status)).tag($0.node_id) }
                            }
                        } label: {
                            CrewdenRow(L("运行节点", "Node"), subtitle: nodeTitle, symbol: "desktopcomputer", tone: .brand) {
                                Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                            }
                        }
                        .buttonStyle(.plain)

                        if nodes.isEmpty && !directory.isLoading && nodesError == nil {
                            CrewdenDivider()
                            Text(L("还没有已连接的节点。请先在“我的”绑定节点。", "No connected nodes. Bind one in Me first."))
                                .font(.caption)
                                .foregroundStyle(NanoTheme.muted)
                                .padding(14)
                        }
                        if !selectedNode.isEmpty {
                            CrewdenDivider()
                            NavigationLink {
                                ModelServicesView(client: client, nodeID: selectedNode, nodeName: selectedNodeObj?.name)
                            } label: {
                                CrewdenNavRow(
                                    title: L("管理此节点的模型服务", "Manage this node's models"),
                                    symbol: "square.stack.3d.up",
                                    tone: .neutral
                                )
                            }
                            .buttonStyle(.plain)
                            if capabilities?.models.isEmpty == true && catalog.ready.isEmpty {
                                Text(L("还没有可用模型，请先添加模型服务或使用电脑端登录外部 CLI。", "No models are available. Add a model service or sign in to a local CLI on your computer."))
                                    .font(.caption)
                                    .foregroundStyle(.orange)
                                    .padding(.horizontal, 14)
                                    .padding(.bottom, 10)
                            }
                        }
                        if selectedNodeObj?.status == "offline" {
                            CrewdenDivider()
                            Text(L("节点离线，恢复连接后可创建助手。", "This node is offline. Reconnect it to create an assistant."))
                                .font(.caption)
                                .foregroundStyle(.orange)
                                .padding(14)
                        }
                    }

                    CrewdenSection(L("工作区", "Workspace")) {
                        CrewdenToggleRow(
                            title: L("自定义路径", "Custom path"),
                            subtitle: L("助手在这里执行任务、读写文件。创建后不能更换。", "Your assistant works with files here. This folder is fixed after creation."),
                            isOn: $customWorkspace
                        )
                        if customWorkspace {
                            CrewdenFieldRow(label: L("路径", "Path"), prompt: L("节点上的绝对路径", "Absolute path on node"), text: $draft.workspace_root, monospaced: true, autocapitalization: .never, autocorrectionDisabled: true)
                        } else if let path = NativeAgentID.workspace(capabilities?.default_workspace_template, id: draft.agent_id) {
                            Text(path).font(.caption.monospaced()).textSelection(.enabled)
                                .foregroundStyle(NanoTheme.muted).padding(.horizontal, 14).padding(.bottom, 12)
                        }
                    }

                    // Models & Background Engine
                    createModelAndEngineSection

                    // Advanced settings
                    CrewdenSection {
                        Button {
                            withAnimation(.easeInOut(duration: 0.16)) { advanced.toggle() }
                        } label: {
                            CrewdenRow(
                                L("高级设置", "Advanced settings"),
                                subtitle: L("工具与能力", "Tools and capabilities"),
                                symbol: "slider.horizontal.3",
                                tone: .neutral
                            ) {
                                Image(systemName: advanced ? "chevron.up" : "chevron.down")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(NanoTheme.muted)
                            }
                        }
                        .buttonStyle(.plain)

                        if advanced {
                            CrewdenDivider()
                            if Self.singleThreadCreationEnabled {
                                CrewdenDivider()
                                VStack(alignment: .leading, spacing: 8) {
                                    Text(L("工作模式", "Work mode"))
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(NanoTheme.muted)
                                    CrewdenSegmentControl(
                                        options: [
                                            CrewdenSegmentOption(value: "global", title: L("全局模式", "Global")),
                                            CrewdenSegmentOption(value: "single_thread", title: L("单会话", "Single chat")),
                                        ],
                                        selection: $draft.work_mode
                                    )
                                    Text(L("工作模式和目录在创建后固定。", "Work mode and directory are fixed after creation."))
                                        .font(.caption)
                                        .foregroundStyle(NanoTheme.muted)
                                }
                                .padding(.horizontal, 14)
                                .padding(.vertical, 10)

                            }
                            CrewdenDivider()
                            NavigationLink {
                                AgentToolsAndFeaturesView(
                                    draft: $draft,
                                    capabilities: capabilities,
                                    personal: false,
                                    disabled: pending,
                                    onCapabilityChange: changeCapabilities,
                                    capabilityToast: $capabilityToast
                                )
                            } label: {
                                CrewdenNavRow(
                                    title: L("工具与特性", "Tools & features"),
                                    symbol: "wrench.and.screwdriver.fill",
                                    tone: .brand
                                )
                            }
                            .buttonStyle(.plain)

                            CrewdenDivider()
                            NavigationLink {
                                AgentSkillsPickerView(
                                    draft: $draft,
                                    capabilities: capabilities,
                                    personal: false,
                                    disabled: pending,
                                    onCapabilityChange: changeCapabilities,
                                    capabilityToast: $capabilityToast
                                )
                            } label: {
                                CrewdenNavRow(
                                    title: L("技能选择", "Skills"),
                                    symbol: "sparkles",
                                    tone: .warm
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .disabled(pending)

                CrewdenFeedbackBanner(error: nodesError ?? catalogError, retryTitle: L("重新读取节点与能力", "Retry node and capabilities")) {
                    optionsRetry += 1
                }
                CrewdenFeedbackBanner(error: error)

                if pending {
                    CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                        VStack(alignment: .leading, spacing: 10) {
                            Text(L("创建已提交，等待节点确认。", "Creation submitted; waiting for the node."))
                                .font(.subheadline)
                            Button(L("重读创建结果", "Check creation result")) { Task { await reconcile() } }
                                .buttonStyle(.crewdenSecondaryFull)
                        }
                    }
                } else {
                    VStack(spacing: 10) {
                        Button {
                            Task { await create(confirmed: false) }
                        } label: {
                            HStack(spacing: 6) {
                                if busy { ProgressView().controlSize(.mini).tint(NanoTheme.surface) }
                                Text(busy ? L("创建中…", "Creating…") : L("创建助手", "Create assistant"))
                            }
                        }
                        .buttonStyle(.crewdenPrimaryFull)
                        .disabled(!canCreate)

                        Button(L("预览指令", "Preview instructions")) { Task { await loadPreview() } }
                            .buttonStyle(.crewdenOutlineFull)
                            .disabled(capabilities == nil || busy)
                    }
                }
            }
        }
        // The success card replaces a long form and must start at the top.
        .id(created != nil)
        .safeAreaInset(edge: .bottom) {
            if created == nil && !pending && draft.work_mode == "global" && catalog.allows(draft.main_runtime) {
                RuntimeFeedback(client: client, check: runtimeCheck, intent: .create, target: candidate.label(catalog.external, defaultModel: activeDefaultModel)) {
                    Task { await create(confirmed: workspaceConfirmed, allow: true) }
                }.padding(.horizontal, 16).padding(.vertical, 10).background(NanoTheme.surface)
            }
        }
        .onChange(of: draft) { workspaceReceipt = nil; runtimeCheck.cancel(client) }
        .onChange(of: selectedVariant) { workspaceReceipt = nil; runtimeCheck.cancel(client) }
        .onChange(of: customWorkspace) { workspaceReceipt = nil; runtimeCheck.cancel(client) }
        .onChange(of: selectedNode) { workspaceReceipt = nil; runtimeCheck.cancel(client) }
        .onDisappear { workspaceReceipt = nil; runtimeCheck.cancel(client) }
        .capabilityToast($capabilityToast)
        .disabled(busy)
        .navigationTitle(L("新建助手", "New assistant")).navigationBarTitleDisplayMode(.inline).toolbar(.hidden, for: .tabBar)
        .navigationBarBackButtonHidden(created == nil)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button(created == nil ? L("取消", "Cancel") : L("关闭", "Close")) { if created == nil && hasEdits { confirmLeave = true } else { dismiss() } } } }
        .toolbar { if created == nil && !pending { ToolbarItem(placement: .confirmationAction) { Button(busy ? L("创建中…", "Creating…") : L("创建", "Create")) { Task { await create(confirmed: false) } }.disabled(!canCreate) } } }
        .interactiveDismissDisabled(created == nil && hasEdits)
        .confirmationDialog(L("放弃未保存的草稿？", "Discard unsaved draft?"), isPresented: $confirmLeave, titleVisibility: .visible) { Button(L("放弃", "Discard"), role: .destructive) { dismiss() } }
        .confirmationDialog(L("该目录已存在。确认使用并初始化工作文件？", "This directory exists. Use it and initialize workspace files?"), isPresented: $confirmWorkspace, titleVisibility: .visible) { Button(L("确认使用此目录", "Use this directory")) { Task { await create(confirmed: true) } } }
        .sheet(item: $preview) { value in AgentTextSheet(title: L("指令预览", "Instruction preview"), text: value.prompt, preview: true) }
        .task(id: [String(scenePhase == .active), String(optionsRetry)]) {
            if scenePhase == .active && created == nil { await loadNodes() }
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenNodeStatusChanged)) { event in
            guard let sender = event.object as? IMClient, sender === client, scenePhase == .active, created == nil,
                  let id = event.userInfo?["node_id"] as? String, let status = event.userInfo?["status"] as? String else { return }
            let unknownNode = !nodes.contains { $0.id == id }
            directory.updateStatus(id: id, status: status)
            if unknownNode && !directory.isLoading { optionsRetry += 1 }
        }
        .task(id: [selectedNode, String(nodeOnline), String(optionsRetry), String(scenePhase == .active)]) {
            if scenePhase == .active && created == nil { await loadCapabilities() }
        }
        .onChange(of: draft.display_name) { _, name in
            draft.agent_id = identifier.suggest(for: name)
        }
        .onChange(of: draft.work_mode) { _, mode in
            guard let capabilities else { return }
            if mode == "single_thread" {
                draft.features.removeValue(forKey: "proactive_planning")
                draft.worker_policy = nil
            } else if mode == "global", proactiveDisabledInGlobal {
                draft.features["proactive_planning"] = false
            }
            let modeFeatures = capabilities.featuresForMode(mode: mode, personal: false)
            let active = draft.effectiveFeatures(capabilities: capabilities, personal: false)
            for feature in modeFeatures where active[feature.key] == true {
                _ = draft.changeCapability(.init(kind: "feature", name: feature.key, enabled: true), capabilities: capabilities)
            }
            if mode == "global", !proactiveDisabledInGlobal,
               modeFeatures.contains(where: { $0.key == "proactive_planning" }),
               draft.effectiveFeatures(capabilities: capabilities, personal: false)["task_graph"] != false {
                _ = draft.changeCapability(.init(kind: "feature", name: "proactive_planning", enabled: true), capabilities: capabilities)
            }
            draft.tool_allowlist = draft.sanitizeStaticTools(personal: false, capabilities: capabilities)
        }
    }

    private var createModelAndEngineSection: some View {
        let selectedModelDisplay = draft.default_model.isEmpty ? defaultModelLabel : modelLabel(draft.default_model)
        let reasoningDisplay: String = {
            if reasoning?.kind == "selectable" {
                return draft.reasoning_effort.isEmpty
                    ? (L("模型默认", "Model default") + (reasoning?.default.map { " · \(reasoningLevelLabel($0))" } ?? ""))
                    : reasoningLevelLabel(draft.reasoning_effort)
            }
            return draft.reasoning_effort.isEmpty ? L("模型固定或未报告", "Fixed or unreported") : reasoningLevelLabel(draft.reasoning_effort)
        }()

        return CrewdenSection(L("模型与执行", "Model & execution")) {
            Text(L("主引擎与你对话，理解需求并安排工作。", "The main engine chats with you and plans the work."))
                .font(.caption).foregroundStyle(NanoTheme.muted).padding(14)
            if capabilities != nil {
                RuntimePicker(catalog: catalog, runtime: draft.main_runtime,
                              computer: nodes.first { $0.id == selectedNode }?.name ?? selectedNode) {
                    draft.switchMainRuntime(to: $0)
                    if let capabilities { draft.revalidateModel(in: capabilities) }
                }
                if isExternalCli {
                    Text(L("该助手由电脑端外部 CLI / 自定义 ACP 引擎驱动：原生轨迹、工作区插件与备用模型链不适用。", "Powered by your computer’s external CLI / custom ACP engine: native trajectories, workspace plugins, and fallback chains do not apply."))
                        .font(.caption)
                        .foregroundStyle(NanoTheme.muted)
                        .padding(.horizontal, 14)
                        .padding(.bottom, 8)
                }

                CrewdenDivider()
            }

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
            .disabled(capabilities == nil)

            CrewdenDivider()

            RuntimeModePickerRow(
                runtime: draft.main_runtime,
                runtimeDisplayName: WorkerRuntimeOrder.displayName(draft.main_runtime, catalog: capabilities?.main_runtimes ?? capabilities?.worker_runtimes),
                catalogItem: (capabilities?.main_runtimes ?? capabilities?.worker_runtimes)?.first(where: { $0.runtime == draft.main_runtime }),
                value: draft.runtime_mode,
                legacyApprovalMode: nil,
                collaborationScope: draft.collaboration_scope,
                disabled: capabilities == nil,
                onChange: { draft.runtime_mode = $0 }
            )

            CrewdenDivider()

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
            } else {
                CrewdenKeyValueRow(label: L("推理强度", "Reasoning effort"), value: reasoningDisplay)
            }

            if !isExternalCli {
                CrewdenDivider()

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
                                Text("\(index + 1). " + modelLabel(model)).font(.caption.weight(.medium)).fixedSize(horizontal: false, vertical: true)
                                Spacer(minLength: 4)
                                Button { draft.model_fallbacks.swapAt(index, index - 1) } label: { Image(systemName: "arrow.up") }
                                    .buttonStyle(.crewdenChip).disabled(index == 0).accessibilityLabel(L("上移备用模型", "Move fallback up"))
                                Button { draft.model_fallbacks.remove(at: index) } label: { Image(systemName: "minus") }
                                    .buttonStyle(.crewdenChip).accessibilityLabel(L("移除备用模型", "Remove fallback"))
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
                        .disabled(capabilities == nil || candidates.isEmpty)
                    }
                    .padding(.horizontal, 14)
                    .padding(.bottom, 12)
                }
            }
            if draft.work_mode == "global" {
                CrewdenDivider()
                ExecutionModePicker(selection: $draft.execution_mode, disabled: busy || pending)
            }
            if draft.work_mode == "global" && draft.execution_mode == .super {
                CrewdenDivider()
                AgentWorkerPolicySection(
                    draft: $draft,
                    capabilities: capabilities,
                    client: client,
                    nodeID: selectedNode,
                    personal: false,
                    embeddedInCard: true,
                    onWorkersRefreshed: { refreshed in capabilities?.worker_runtimes = refreshed }
                )
            }
        }
    }
    private func openCreatedChat(_ agent: AgentConfig) async {
        openingChat = true; defer { openingChat = false }
        do {
            let user = await client.session.currentUser()
            guard let user else { return }
            let body: [String: JSONValue] = ["title": .string(agent.display_name), "type": .string("direct"), "participants": .array([.object(["type": .string("user"), "id": .string(user.id)]), .object(["type": .string("agent"), "id": .string(agent.agent_id)])])]
            let result: AgentChatCreated = try await client.send("/im/v1/conversations", body: body)
            dismiss()
            openURL(client.baseURL.appendingPathComponent("chat").appendingPathComponent(result.id))
        } catch { self.error = agentError(error) }
    }
    private func changeCapabilities(_ actions: [CapabilityAction]) {
        capabilityToast = nil
        guard let capabilities else { return }
        if let block = draft.changeCapabilities(actions, capabilities: capabilities).first {
            capabilityToast = .init(text: block.message, anchor: block.target.kind + ":" + block.target.name)
        } else {
            selectionEdited = true
            if draft.work_mode == "global", let toggle = actions.last(where: { $0.kind == "feature" && $0.name == "proactive_planning" }) {
                proactiveDisabledInGlobal = !toggle.enabled
            }
            draft.tool_allowlist = draft.sanitizeStaticTools(personal: false, capabilities: capabilities)
        }
    }
    private func loadNodes() async {
        directory.beginRead()
        do {
            let snapshot: [AgentNode] = try await client.get("/im/v1/nodes")
            guard !Task.isCancelled else { return }
            directory.finishRead(snapshot)
            if selectedNode.isEmpty || !nodes.contains(where: { $0.id == selectedNode }) {
                selectedNode = nodeID.flatMap { requested in nodes.first { $0.id == requested }?.id }
                    ?? nodes.first { $0.status == "online" }?.id ?? nodes.first?.id ?? ""
                initialNode = selectedNode
            }
            nodesError = nil
        } catch {
            guard !Task.isCancelled else { return }
            directory.failedRead(error)
            nodesError = agentError(error)
        }
    }
    private func loadCapabilities() async {
        let requested = selectedNode
        capabilities = nil
        catalogError = nil
        guard nodeOnline, !requested.isEmpty else { return }
        do {
            let value: AgentCapabilities = try await client.get("/im/v1/nodes/\(agentSegment(requested))/capabilities")
            guard !Task.isCancelled, requested == selectedNode, nodeOnline else { return }
            let changed = hasEdits
            if let previous = draftCatalogNode, previous != requested {
                selectionEdited = false
                draft.worker_policy = nil
                draft.default_model = ""
                draft.reasoning_effort = ""
                draft.model_fallbacks = []
                draft.skills = []
                draft.skills_selection_mode = "explicit_denylist"
                proactiveDisabledInGlobal = false
            }
            draft.applyCreationCapabilities(value, preserveSelection: selectionEdited)
            draftCatalogNode = requested
            capabilities = value
            if !changed { initialDraft = draft }
        } catch {
            if !Task.isCancelled, requested == selectedNode { catalogError = agentError(error) }
        }
    }
    private func create(confirmed: Bool, allow: Bool = false) async {
        guard canCreate else { return }
        let trimmedID = draft.agent_id.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmedID.range(of: "^[a-z0-9_-]+$", options: .regularExpression) != nil else { error = L("Agent ID 仅允许小写字母、数字、下划线和短横线。", "Agent ID accepts lowercase letters, digits, underscores, and hyphens only."); return }
        var submitted = draft
        submitted.agent_id = trimmedID
        if customWorkspace {
            submitted.workspace_root = draft.workspace_root.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        error = nil
        workspaceConfirmed = confirmed
        var payload = submitted.payload(creating: true, customWorkspace: customWorkspace, confirmed: confirmed, capabilities: capabilities)
        if !teamDiscoveryEnabled { payload["collaboration_scope"] = .string("owner_only") }
        payload["avatar_variant"] = .number(Double(selectedVariant))
        if draft.work_mode == "global" {
            // The node resolves the workspace before consuming the one-shot verification.
            let prior = workspaceReceipt
            workspaceReceipt = nil
            if confirmed, let prior {
                payload["runtime_verification"] = prior
            } else {
                guard let receipt = await runtimeCheck.authorize(client, candidate: candidate, allow: allow) else { return }
                payload["runtime_verification"] = receipt
            }
        }
        busy = true
        defer { busy = false; runtimeCheck.finish() }
        do {
            created = try await client.send("/im/v1/nodes/\(agentSegment(selectedNode))/agents", body: payload, timeout: agentCreationRequestTimeout)
        }
        catch {
            if let api = error as? APIError, api.code == "workspace_confirmation_required" {
                workspaceReceipt = payload["runtime_verification"]
                confirmWorkspace = true
            }
            else if let api = error as? APIError, api.code == "agent_id_already_exists" || api.detail == "agent_id already exists" {
                self.error = L("这个 ID 已被使用，请在名字下方换一个 ID。", "This ID is taken. Change the ID below the name.")
            }
            else if let api = error as? APIError, api.code == "role_conflict" { self.error = L("这个工作区已有不同的角色约定。清空初始角色可保留现有约定，或选择另一个工作区。", "This workspace already has a different role agreement. Leave the initial role empty to keep it, or choose another workspace.") }
            else { self.error = agentError(error) }
            if (error as? APIError)?.code == "config_apply_pending" || !(error is APIError) { pending = true }
        }
    }
    private func reconcile() async {
        busy = true; defer { busy = false }
        do { let value: AgentConfig = try await client.get(agentPath(draft.agent_id.trimmingCharacters(in: .whitespacesAndNewlines)) + "/config"); created = value; pending = false; error = nil }
        catch { self.error = agentError(error) }
    }
    private func loadPreview() async {
        busy = true; defer { busy = false }
        do { preview = try await client.send("/im/v1/nodes/\(agentSegment(selectedNode))/prompt-preview", body: draft.previewPayload(capabilities: capabilities, creating: true, customWorkspace: customWorkspace)) }
        catch { self.error = agentError(error) }
    }
}

extension AgentDraft {
    mutating func applyCreationCapabilities(_ value: AgentCapabilities, preserveSelection: Bool) {
        switchMainRuntime(to: value.runtimeCatalog.resolve(main_runtime))
        revalidateModel(in: value)
        let effective = default_model.isEmpty ? value.defaultModel(for: main_runtime) : default_model
        let availableModels = Set(value.models.map(\.name))
        model_fallbacks.removeAll { !availableModels.contains($0) || $0 == effective }
        if preserveSelection {
            fixed_tools = value.fixed_tools ?? []
            let availableTools = Set(value.tools.map(\.name))
            tool_allowlist = sanitizeStaticTools(capabilities: value).filter(availableTools.contains)
            let availableFeatures = Set(value.featuresForMode(mode: work_mode).map(\.key))
            features = features.filter { availableFeatures.contains($0.key) }
            let availableSkills = Set(value.skills.map(\.name))
            skills.removeAll { !availableSkills.contains($0) }
        } else {
            tool_allowlist = value.tools.filter { $0.default_on == true && $0.source_group != "workspace" }.map(\.name)
            initializeCapabilities(value)
        }
    }
}

extension AgentPrompt: Identifiable { var id: String { prompt } }
struct AgentTextSheet: View {
    let title: String; let text: String; var preview = false
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if preview { Text(L("当前草稿的稳定提示词；不包含角色约定、群聊、心跳及本轮运行时上下文。", "Stable prompt for the current draft; excludes role agreement, group, heartbeat, and current-turn runtime context.")).font(.callout).foregroundStyle(.secondary) }
                    Text(text.isEmpty ? L("文件不存在或内容为空", "The file is absent or empty") : text).font(.system(.body, design: .monospaced)).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                }.padding()
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !text.isEmpty {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(copied ? L("已复制", "Copied") : L("复制", "Copy")) {
                            UIPasteboard.general.string = text
                            copied = true
                            Task {
                                try? await Task.sleep(for: .seconds(1.5))
                                copied = false
                            }
                        }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(L("完成", "Done")) { dismiss() }
                }
            }
        }
    }
}

/// Distinguish a saved-state conflict from a node availability precondition.
func isAgentStateConflict(_ error: Error) -> Bool {
    guard let failure = error as? APIError else { return false }
    return failure.status == 409 && [nil, "profile_version_conflict", "channel_revision_conflict"].contains(failure.code)
}

func agentError(_ error: Error) -> String {
    if let error = error as? APIError {
        if error.code == "config_apply_pending" { return L("已提交，等待节点确认。请重读状态，勿重复保存。", "Submitted; waiting for the node. Reload status before saving again.") }
        if error.code == "catalog_timeout" {
            return L("节点响应超时，未能完成配置校验。修改未保存，请稍后重试。", "The node timed out while validating settings. Changes were not saved. Try again shortly.")
        }
        if error.code == "catalog_busy" {
            return L("节点当前较忙，未能完成配置校验。修改未保存，请稍后重试。", "The node is busy validating capabilities. Changes were not saved. Try again shortly.")
        }
        if error.code == "capability_usage_unavailable" {
            return L("暂时无法确认助手正在使用哪些功能。修改未保存，请稍后再试。", "Couldn’t check which features are in use. Changes not saved. Try saving again shortly.")
        }
        if error.code == "agent_busy" {
            return L("仍在使用原配置，草稿已保留。请等待助手完成、结束后台工作或收回被接管的话题后再切换。", "The current configuration remains active and your draft is preserved. Wait for the assistant to finish, stop background work or take back delegated threads before switching.")
        }
        if error.code == "agent_node_offline" { return L("所属节点离线，草稿已保留，请恢复连接后重试。", "The node is offline. Your draft is preserved; reconnect before trying again.") }
        if error.status == 409 { return L("状态冲突；草稿已保留，请重读并核对。", "State conflict; draft preserved. Reload and review.") + "\n" + error.detail }
        if error.status == 403 || error.status == 404 { return L("当前账号无法访问，或资源已移除。", "This account cannot access the resource, or it was removed.") + "\n" + error.detail }
    }
    return error.localizedDescription
}
