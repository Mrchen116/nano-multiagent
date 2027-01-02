import SwiftUI

struct AssistantOnboarding: Decodable, Sendable {
    struct Computer: Decodable, Identifiable, Sendable {
        let node_id: String
        let node_name: String
        let alias: String?
        let status: String
        var id: String { node_id }
        var name: String { alias ?? node_name }
    }
    struct HeadlessUnix: Decodable, Sendable, Equatable {
        let mode: String
        let platforms: [String]
    }
    struct Install: Decodable, Sendable {
        let available: Bool
        let command: String
        var origin_status: String? = nil
        var release_source: String? = nil
        var headless_unix: HeadlessUnix? = nil
    }
    let nodes: [Computer]
    let install: Install
}

struct AssistantCreationDraft: Equatable {
    var nodeID = ""
    var name = L("小助理", "My assistant")
    var variant = 0
    var collaborationScope = "team"
    var executionMode: AgentExecutionMode = .native
    var mainRuntime: String = "dsh"
    var defaultModel: String = ""
    var reasoningEffort = ""

    func candidate(setupOperationID: String?) -> RuntimeCandidate {
        .init(node: nodeID, runtime: mainRuntime, model: defaultModel.trimmingCharacters(in: .whitespacesAndNewlines),
              effort: reasoningEffort, setupOperationID: setupOperationID)
    }

    mutating func selectRuntime(_ next: String) {
        guard next != mainRuntime else { return }
        mainRuntime = next
        defaultModel = ""
        reasoningEffort = ""
    }

    mutating func reconcile(_ catalog: MainRuntimeCatalog, apiModels: [String] = [], preferred: String? = nil) {
        selectRuntime(catalog.resolve(mainRuntime))
        if mainRuntime == "dsh" {
            if !apiModels.contains(defaultModel) {
                defaultModel = preferredAPIModel(apiModels, preferred: preferred) ?? ""
            }
            reasoningEffort = ""
            return
        }
        let entry = catalog.entry(mainRuntime)
        if !defaultModel.isEmpty, entry?.models.contains(where: { $0.id == defaultModel }) != true {
            defaultModel = ""
            reasoningEffort = ""
        }
        let effective = defaultModel.isEmpty ? entry?.default_model : defaultModel
        let model = entry?.models.first { $0.id == effective }
        if model?.reasoning_efforts?.contains(reasoningEffort) != true { reasoningEffort = "" }
    }
    var requestKey = UUID().uuidString
    var previousRequestKey: String?

    mutating func selectAvailableComputer(
        _ devices: AssistantOnboarding,
        binding: NativePersonalAgentState.Binding?,
        preserveOfflineSelection: Bool = false
    ) {
        if let current = devices.nodes.first(where: { $0.id == nodeID }) {
            if current.status == "online" || preserveOfflineSelection || binding?.node_id == current.id {
                return
            }
            if let online = devices.nodes.first(where: { $0.status == "online" }) {
                nodeID = online.id
            }
            return
        }
        nodeID = devices.nodes.first { $0.id == binding?.node_id }?.id
            ?? devices.nodes.first { $0.status == "online" }?.id ?? devices.nodes.first?.id ?? ""
    }

    func privacyNotice(for state: NativePersonalAgentState?, teamDiscoveryEnabled: Bool) -> PersonalAssistantPrivacyNotice? {
        guard teamDiscoveryEnabled else { return nil }
        let binding = state?.binding
        if let creation = state?.creation {
            // Until a profile is committed, a binding reports dsh even for an external operation.
            let saved = binding?.main_runtime
            let original = creation["main_runtime"].stringValue ?? (saved == "dsh" ? nil : saved)
            if original != "dsh" {
                let scope = binding?.collaboration_scope ?? creation["collaboration_scope"].stringValue ?? collaborationScope
                if scope == "owner_only" { return .privateForwarding }
                return original == nil ? .unknownTeam : .team
            }
        }
        guard mainRuntime != "dsh" else { return nil }
        return collaborationScope == "team" ? .team : .privateForwarding
    }

    mutating func submission(for state: NativePersonalAgentState, teamDiscoveryEnabled: Bool = true) -> [String: JSONValue] {
        let binding = state.binding
        let pendingKey = state.creation?["request_key"].stringValue
        let samePendingDraft = pendingKey == requestKey || (pendingKey != nil && pendingKey == previousRequestKey)
        var key = pendingKey ?? requestKey
        let scope = binding?.collaboration_scope ?? state.creation?["collaboration_scope"].stringValue
            ?? (binding == nil || samePendingDraft ? collaborationScope : nil)
        let avatar = binding?.avatar_variant ?? (binding == nil || samePendingDraft ? variant : nil)
        if let binding {
            name = binding.display_name
            if let scope { collaborationScope = scope }
            if let avatar { variant = avatar }
            if pendingKey != nil, binding.node_id != nodeID {
                // A new key asks the server to reconcile the old operation before replacing an orphan.
                if key == requestKey {
                    previousRequestKey = requestKey
                    requestKey = UUID().uuidString
                }
                key = requestKey
            }
        }
        var input: [String: JSONValue] = [
            "node_id": .string(nodeID),
            "display_name": .string(name.trimmingCharacters(in: .whitespacesAndNewlines)),
            "request_key": .string(key)
        ]
        // A retry must defer to the binding, even if the team became single-member since creation.
        if key != pendingKey {
            input["execution_mode"] = .string(executionMode.rawValue)
            input["collaboration_scope"] = .string(teamDiscoveryEnabled ? (scope ?? "owner_only") : "owner_only")
        }
        if let avatar { input["avatar_variant"] = .number(Double(avatar)) }
        if mainRuntime != "dsh" || (key != pendingKey && !defaultModel.isEmpty) {
            input["main_runtime"] = .string(mainRuntime)
            if !reasoningEffort.isEmpty { input["reasoning_effort"] = .string(reasoningEffort) }
            if !defaultModel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                input["default_model"] = .string(defaultModel.trimmingCharacters(in: .whitespacesAndNewlines))
            }
        }
        return input
    }
}

struct PersonalAssistantSetup: View {
    let client: IMClient
    let user: AuthUser
    let openChat: (String) -> Void
    @Environment(\.scenePhase) private var phase
    @State private var personal: NativePersonalAgentState?
    @State private var onboarding: AssistantOnboarding?
    @State private var draft = AssistantCreationDraft()
    @State private var userSelectedNode = false
    @State private var refreshID = UUID()
    @State private var modelReadID = UUID()
    @Environment(\.teamDiscoveryEnabled) private var teamDiscoveryEnabled
    @State private var setupNodeID = ""
    @State private var setup: ModelState?
    @State private var error: String?
    @State private var modelError: String?
    @State private var creationError: String?
    @State private var busy = false
    @State private var runtimeCheck = RuntimeCheck()
    @State private var verifiedSetupID: String?
    private var candidate: RuntimeCandidate { draft.candidate(setupOperationID: verifiedSetupID) }
    private var continuing: Bool { personal?.creation != nil && personal?.binding?.node_id == draft.nodeID }
    @State private var copyDone = false
    @State private var choosingAppearance = false
    @State private var choosingRuntime = false

    private struct ModelState: Decodable, IMHTTPReply {
        static let imReplies: Set<IMNativeOperation> = [.onboardingSetup]
        struct Choice: Decodable { let model: String; let provider: String; let display_name: String? }
        struct Service: Decodable { let provider: String; let display_name: String }
        let services: [Service]
        func label(_ id: String) -> String {
            guard let choice = models.first(where: { $0.model == id }),
                  let service = services.first(where: { $0.provider == choice.provider }) else { return id }
            return (choice.display_name ?? id) + " · " + service.display_name
        }
        let default_model: String
        let models: [Choice]
        let main_runtimes: [WorkerRuntimeCatalogItem]?
        let guardrail: GuardrailStatus?
        var apiModels: [String] { models.map(\.model).filter { !$0.isEmpty } }
        var catalog: MainRuntimeCatalog { .init(hasAPI: !apiModels.isEmpty, entries: main_runtimes) }
        var ready: Bool { catalog.hasReadyRuntime }
    }
    private var draftKey: String { "crewden.pa-setup:\(client.storageOrigin.absoluteString):\(user.id)" }
    private var node: AssistantOnboarding.Computer? { onboarding?.nodes.first { $0.id == draft.nodeID } }
    private var boundChat: String? {
        guard personal?.creation == nil else { return nil }
        return personal?.binding?.conversation_id
    }

    private var canSetIdentity: Bool {
        node?.status == "online" && personal != nil && (setup?.ready == true || personal?.creation != nil)
    }

    private var canSubmit: Bool {
        !runtimeCheck.busy && !busy && error == nil && modelError == nil && canSetIdentity && setupNodeID == draft.nodeID
            && (setup?.catalog.allows(draft.mainRuntime) == true || (personal?.creation != nil && personal?.binding?.node_id == draft.nodeID))
            && !(personal?.binding?.display_name ?? draft.name).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if let creationError { ErrorNotice(message: creationError) }
                if let problem = error ?? modelError {
                    ErrorNotice(message: problem)
                    Button(L("重新检查", "Check again")) { Task { await refresh() } }.disabled(busy)
                }
                if let chat = boundChat, let binding = personal?.binding {
                    VStack(spacing: 10) {
                        AvatarView(id: .personal(binding), size: 104)
                        Text(binding.display_name).font(.largeTitle.bold())
                        if binding.status == "unavailable" {
                            Label(L("助手暂时不可用", "Assistant temporarily unavailable"), systemImage: "pause.circle").foregroundStyle(.secondary)
                        }
                    }.frame(maxWidth: .infinity).padding(.vertical, 20)
                    Button { openChat(chat) } label: { primaryLabel(L("打开聊天", "Open chat"), symbol: "bubble.left.fill") }
                        .buttonStyle(.plain)
                    if binding.status == "active" {
                        NavigationLink { PersonalAgentManagementView(client: client, agentID: binding.agent_id) } label: {
                            CrewdenDestination(title: L("个人助手设置", "Personal assistant settings"), symbol: "slider.horizontal.3")
                        }.buttonStyle(.plain)
                    }
                } else if let onboarding {
                    if canSetIdentity {
                        assistantIdentity
                        if !continuing {
                            RuntimeFeedback(client: client, check: runtimeCheck, intent: .create,
                                            target: candidate.label(setup?.main_runtimes, defaultModel: setup?.default_model)) {
                                Task { await create(allow: true) }
                            }
                        }
                        if let notice = draft.privacyNotice(for: personal, teamDiscoveryEnabled: teamDiscoveryEnabled) {
                            PersonalAssistantPrivacyNote(
                                notice: notice,
                                isCreating: true,
                                guardrail: setup?.guardrail,
                                offline: node?.status != "online",
                                client: client,
                                nodeID: draft.nodeID,
                                nodeName: node?.name,
                                onSwitchToPrivate: (!busy && personal?.creation == nil) ? { draft.collaborationScope = "owner_only" } : nil
                            )
                        }
                        Button { Task { await create() } } label: {
                            primaryLabel(personal?.creation == nil ? L("创建个人助手", "Create personal assistant") : L("继续创建", "Resume setup"), symbol: "arrow.right")
                                .opacity(canSubmit ? 1 : 0.45)
                        }.buttonStyle(.plain)
                            .accessibilityIdentifier("assistant.setup.submit")
                            .disabled(!canSubmit)
                        DisclosureGroup(isExpanded: $choosingRuntime) {
                            VStack(alignment: .leading, spacing: 14) {
                                computerOptions(onboarding)
                                modelOptions
                            }.padding(.vertical, 10)
                        } label: {
                            Label(L("工作节点与模型", "Node and model"), systemImage: "desktopcomputer").font(.subheadline.weight(.medium))
                        }
                    } else if onboarding.nodes.isEmpty {
                        firstComputer(onboarding)
                    } else {
                        VStack(alignment: .leading, spacing: 15) {
                            Label(L("工作节点", "Node"), systemImage: "desktopcomputer").font(.title3.bold())
                            computerOptions(onboarding)
                        }.padding(16).frame(maxWidth: .infinity, alignment: .leading)
                            .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 17))
                        if node?.status == "online" {
                            VStack(alignment: .leading, spacing: 12) {
                                Label(L("模型服务", "Model service"), systemImage: "square.stack.3d.up").font(.title3.bold())
                                modelOptions
                            }
                        }
                    }
                } else if error == nil { ProgressView().frame(maxWidth: .infinity) }
            }.padding(.horizontal, 20).padding(.vertical, 14)
        }.background(NanoTheme.surface)
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(L("设置个人助手", "Set up your assistant")).navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .onAppear { restoreDraft() }
        .onChange(of: draft) { runtimeCheck.cancel(client); saveDraft() }
        .onChange(of: draft.nodeID) { verifiedSetupID = nil }
        .onChange(of: runtimeCheck.issue) { _, issue in if issue != nil { choosingRuntime = true } }
        .onChange(of: draft.executionMode) { creationError = nil }
        .onDisappear { runtimeCheck.cancel(client) }
        .task(id: draft.nodeID) { setup = nil; modelError = nil; await readModel() }
        .task(id: phase) {
            guard phase == .active else { return }
            repeat {
                if !busy && !runtimeCheck.busy { await refresh() }
                try? await Task.sleep(for: .seconds(5))
            } while !Task.isCancelled
        }
    }

    private var assistantIdentity: some View {
        VStack(spacing: 14) {
            if let pending = personal?.binding {
                AvatarView(id: .personal(pending), size: 100)
                Text(pending.display_name).font(.title.bold())
            } else {
                Button { choosingAppearance.toggle() } label: {
                    ZStack(alignment: .bottomTrailing) {
                        PortraitPreview(personal: true, variant: draft.variant, size: 90)
                        Image(systemName: "paintpalette.fill").font(.caption.bold()).foregroundStyle(NanoTheme.accent)
                            .frame(width: 26, height: 26).background(NanoTheme.surface, in: Circle())
                    }.padding(6)
                }.accessibilityLabel(L("选择形象", "Choose appearance")).buttonStyle(.plain)
                if choosingAppearance {
                    PortraitPicker(personal: true, variant: $draft.variant)
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text(L("助手名称", "Assistant name")).font(.caption.weight(.medium)).foregroundStyle(NanoTheme.muted)
                    TextField(L("助手名称", "Assistant name"), text: $draft.name).font(.title3.bold()).submitLabel(.done)
                }.padding(.horizontal, 14).padding(.vertical, 10)
                    .background(NanoTheme.surface, in: RoundedRectangle(cornerRadius: 12))
                if teamDiscoveryEnabled {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(L("协作范围", "Collaboration scope")).font(.caption.weight(.medium)).foregroundStyle(NanoTheme.muted)
                        CrewdenSegmentControl(
                            options: [
                                CrewdenSegmentOption(value: "team", title: L("团队公开", "Team public")),
                                CrewdenSegmentOption(value: "owner_only", title: L("私有", "Private")),
                            ],
                            selection: $draft.collaborationScope
                        )
                        Text(draft.collaborationScope == "owner_only"
                             ? L("对团队同事隐藏且不对外发言；仍静默观察你允许查看的聊天。", "Hidden from teammates; still silently observes allowed chats.")
                             : L("团队同事可见并可发起协作；随时可在设置中改为私有。", "Visible to teammates; change to Private anytime in settings."))
                            .font(.caption2).foregroundStyle(NanoTheme.muted).fixedSize(horizontal: false, vertical: true)
                    }.padding(.horizontal, 14).padding(.vertical, 10)
                        .background(NanoTheme.surface, in: RoundedRectangle(cornerRadius: 12))
                }
            }
        }.padding(14).frame(maxWidth: .infinity)
            .background(NanoTheme.softAccent, in: RoundedRectangle(cornerRadius: 22))
    }

    private func primaryLabel(_ title: String, symbol: String) -> some View {
        HStack(spacing: 8) {
            if busy { ProgressView().tint(NanoTheme.accentForeground) } else { Image(systemName: symbol) }
            Text(title)
        }.font(.headline).padding(.vertical, 14).frame(maxWidth: .infinity)
            .background(NanoTheme.accent, in: RoundedRectangle(cornerRadius: 14)).foregroundStyle(NanoTheme.accentForeground)
    }

    private func firstComputer(_ onboarding: AssistantOnboarding) -> some View {
        VStack(alignment: .leading, spacing: 18) {
            VStack(spacing: 4) {
                PortraitPreview(personal: true, variant: draft.variant, size: 68)
                    .frame(width: 118, height: 76)
                    .background(NanoTheme.softAccent, in: RoundedRectangle(cornerRadius: 9))
                    .overlay { RoundedRectangle(cornerRadius: 9).strokeBorder(NanoTheme.ink, lineWidth: 3) }
                Capsule().fill(NanoTheme.ink).frame(width: 138, height: 6)
            }
            .frame(maxWidth: .infinity, minHeight: 135)
            .background(Color("Butter").opacity(0.7), in: RoundedRectangle(cornerRadius: 18))
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 8) {
                Text(L("先连接一个节点", "Connect your first node")).font(.title.bold())
                Text(L("助手在节点上工作，你在手机上和它聊天。先去安装并启动 Crewden 节点，再回来连接。", "Your assistant works on your node. Install Crewden there, then come back to connect and chat on your phone."))
                    .font(.body).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            connectionActions(onboarding)
        }
    }

    @ViewBuilder private func connectionActions(_ onboarding: AssistantOnboarding) -> some View {
        ShareLink(item: client.baseURL.appendingPathComponent("onboarding")) {
            primaryLabel(L("发送设置链接到电脑", "Share computer setup link"), symbol: "square.and.arrow.up")
        }.buttonStyle(.plain)
        NavigationLink {
            SettingsBindingView(client: client, user: user, onAccountUpdated: { Task { await refresh() } })
        } label: {
            Label(L("已有节点绑定链接", "I have a binding link"), systemImage: "link")
                .font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 44)
        }
        if onboarding.install.available {
            DisclosureGroup(L("用命令安装", "Install with a command")) {
                Button(copyDone ? L("已复制安装命令", "Installation command copied") : L("复制节点安装命令", "Copy node install command"), systemImage: "doc.on.doc") {
                    UIPasteboard.general.string = onboarding.install.command
                    copyDone = true
                }
            }.font(.footnote)
        }
    }

    @ViewBuilder private func computerOptions(_ onboarding: AssistantOnboarding) -> some View {
        let alternatives = onboarding.nodes.filter { $0.status == "online" && $0.id != draft.nodeID }
        if personal?.creation != nil, node?.status != "online", !alternatives.isEmpty {
            if let node { Label(nodeOptionLabel(node, in: onboarding.nodes), systemImage: "desktopcomputer") }
            ForEach(alternatives) { other in
                Button(L("改用", "Use ") + nodeOptionLabel(other, in: onboarding.nodes)) {
                    userSelectedNode = true
                    draft.nodeID = other.id
                }
                    .disabled(busy)
            }
        } else if !onboarding.nodes.isEmpty {
            Picker(L("节点", "Node"), selection: Binding(
                get: { draft.nodeID },
                set: { next in
                    userSelectedNode = true
                    draft.nodeID = next
                }
            )) {
                ForEach(onboarding.nodes) { item in
                    Text(nodeOptionLabel(item, in: onboarding.nodes)).tag(item.id)
                }
            }.pickerStyle(.menu).disabled(busy).accessibilityIdentifier("assistant.setup.computer")
        }
        if node?.status != "online" && (personal?.creation == nil || alternatives.isEmpty) {
            Text(node == nil ? L("在目标设备上安装 Crewden，然后用绑定链接连接。", "Install Crewden on your node, then connect it with the binding link.") : L("启动此节点上的 Crewden 以继续设置。", "Start Crewden on this node to continue.")).font(.callout)
            connectionActions(onboarding)
        }
    }

    @ViewBuilder private var modelOptions: some View {
        if (setup == nil || setupNodeID != draft.nodeID) && modelError == nil {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(L("正在检查模型服务…", "Checking model services…"))
                    .font(.subheadline)
                    .foregroundStyle(NanoTheme.muted)
            }
        } else if let setup, setupNodeID == draft.nodeID {
            RuntimePicker(catalog: setup.catalog, runtime: draft.mainRuntime, client: client, nodeID: draft.nodeID, refresh: { await readModel() }, computer: node?.name ?? draft.nodeID) {
                draft.selectRuntime($0)
                draft.reconcile(setup.catalog, apiModels: setup.apiModels, preferred: setup.default_model)
            }
            if draft.mainRuntime != "dsh", let cli = setup.catalog.entry(draft.mainRuntime) {
                if !cli.models.isEmpty {
                    Picker(L("模型", "Model"), selection: Binding(get: { draft.defaultModel }, set: { draft.defaultModel = $0; draft.reasoningEffort = "" })) {
                        Text(L("跟随引擎默认", "Engine default") + (cli.default_model.map { " · " + $0 } ?? "")).tag("")
                        ForEach(cli.models) { model in Text(model.displayLabel).tag(model.id) }
                    }
                    .pickerStyle(.menu)
                }
                let selected = draft.defaultModel.isEmpty ? cli.default_model : draft.defaultModel
                if let levels = cli.models.first(where: { $0.id == selected })?.reasoning_efforts, !levels.isEmpty {
                    Picker(L("推理强度", "Reasoning effort"), selection: $draft.reasoningEffort) {
                        Text(L("推理强度 · 模型默认", "Reasoning · Model default")).tag("")
                        ForEach(levels, id: \.self) { Text(reasoningLevelLabel($0)).tag($0) }
                    }.pickerStyle(.menu)
                }
            } else if setup.apiModels.count > 1 {
                Picker(L("模型", "Model"), selection: $draft.defaultModel) {
                    ForEach(setup.apiModels, id: \.self) { Text(setup.label($0)).tag($0) }
                }.pickerStyle(.menu)
            } else if !draft.defaultModel.isEmpty {
                Label(setup.label(draft.defaultModel), systemImage: "checkmark.circle").font(.subheadline)
            }
            if !continuing {
                ExecutionModePicker(selection: $draft.executionMode, disabled: busy)
                if draft.executionMode == .super {
                    Text(L("后台执行引擎跟随节点默认，创建后可在运行设置中修改。", "Background engines use node defaults. Change them in runtime settings after setup."))
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        if draft.mainRuntime == "dsh" {
            ModelSetupLink(client: client, nodeID: draft.nodeID, nodeName: node?.name, purpose: .primary,
                           onVerified: { verifiedSetupID = $0 }) { requested, model in
                guard requested == draft.nodeID else { return }
                await readModel()
                guard requested == draft.nodeID, modelError == nil, draft.mainRuntime == "dsh",
                      let model, setup?.apiModels.contains(model) == true else { return }
                draft.defaultModel = model
                draft.reasoningEffort = ""
            }
        }
    }

    private func restoreDraft() {
        let saved = UserDefaults.standard.dictionary(forKey: draftKey)
        if let raw = saved?["executionMode"] as? String, let mode = AgentExecutionMode(rawValue: raw) {
            draft.executionMode = mode
        }
        draft.name = saved?["name"] as? String ?? draft.name
        draft.requestKey = saved?["key"] as? String ?? draft.requestKey
        draft.previousRequestKey = saved?["previousKey"] as? String
        draft.nodeID = saved?["node"] as? String ?? draft.nodeID
        draft.variant = saved?["variant"] as? Int ?? PortraitPreview.defaultVariant(for: user.id)
        if let scope = saved?["scope"] as? String, ["team", "owner_only"].contains(scope) { draft.collaborationScope = scope }
    }
    private func saveDraft() {
        guard boundChat == nil else { return }
        var saved: [String: Any] = ["key": draft.requestKey, "name": draft.name, "node": draft.nodeID,
                                    "variant": draft.variant, "scope": draft.collaborationScope]
        saved["executionMode"] = draft.executionMode.rawValue
        saved["previousKey"] = draft.previousRequestKey
        UserDefaults.standard.set(saved, forKey: draftKey)
    }
    private func refresh() async {
        let id = UUID()
        refreshID = id
        do {
            let state: NativePersonalAgentState = try await client.get("/im/v1/personal-agent")
            guard !Task.isCancelled, refreshID == id else { return }
            personal = state
            if let existingScope = state.binding?.collaboration_scope ?? state.creation?["collaboration_scope"].stringValue,
               ["team", "owner_only"].contains(existingScope) {
                draft.collaborationScope = existingScope
            }
            if boundChat != nil {
                error = nil; modelError = nil; modelReadID = UUID()
                UserDefaults.standard.removeObject(forKey: draftKey)
                return
            }
            let devices: AssistantOnboarding = try await client.get("/im/v1/onboarding")
            guard !Task.isCancelled, refreshID == id else { return }
            onboarding = devices
            let previousNode = draft.nodeID
            draft.selectAvailableComputer(devices, binding: state.binding, preserveOfflineSelection: userSelectedNode)
            error = nil
            if draft.nodeID == previousNode { await readModel() }
        } catch {
            guard !Task.isCancelled, refreshID == id else { return }
            if assistantAccessLost(error) {
                personal = nil
                onboarding = nil
                setup = nil
                modelError = nil
                modelReadID = UUID()
            }
            self.error = error.localizedDescription
        }
    }
    private func readModel() async {
        let id = UUID()
        modelReadID = id
        guard let node, node.status == "online" else { setup = nil; modelError = nil; return }
        do {
            let value: ModelState = try await client.send("/im/v1/nodes/\(node.id.pathComponent)/setup", body: ModelServiceSetupInput(action: .status))
            guard !Task.isCancelled, modelReadID == id, draft.nodeID == node.id else { return }
            if setupNodeID != node.id {
                draft.defaultModel = ""
                draft.reasoningEffort = ""
            }
            draft.reconcile(value.catalog, apiModels: value.apiModels, preferred: value.default_model)
            setupNodeID = node.id
            setup = value; modelError = nil
        } catch {
            guard !Task.isCancelled, modelReadID == id, draft.nodeID == node.id else { return }
            if assistantAccessLost(error) { setup = nil }
            modelError = error.localizedDescription
        }
    }
    private func create(allow: Bool = false) async {
        guard canSubmit, let state = personal else { return }
        refreshID = UUID()
        creationError = nil; error = nil
        var receipt: JSONValue?
        if !continuing {
            guard let verified = await runtimeCheck.authorize(client, candidate: candidate, allow: allow) else { return }
            receipt = verified
        }
        busy = true
        defer { busy = false; runtimeCheck.finish() }
        var payload = draft.submission(for: state, teamDiscoveryEnabled: teamDiscoveryEnabled)
        payload["runtime_verification"] = receipt
        if setup?.ready != true, let bindingID = state.binding?.binding_id {
            payload["confirm_binding_id"] = .string(bindingID)
        }
        saveDraft()
        do {
            personal = try await client.send("/im/v1/personal-agent", body: payload, timeout: agentCreationRequestTimeout)
            if let id = boundChat {
                UserDefaults.standard.removeObject(forKey: draftKey)
                openChat(id)
            }
        } catch {
            creationError = (error as? APIError)?.code == "invalid_worker_policy"
                ? AgentExecutionMode.superWorkerRequirement : error.localizedDescription
            await refresh()
        }
    }
}

func assistantAccessLost(_ error: Error) -> Bool {
    guard let api = error as? APIError else { return false }
    return [401, 403, 404].contains(api.status)
}

func nodeOptionLabel(_ node: AssistantOnboarding.Computer, in allNodes: [AssistantOnboarding.Computer]) -> String {
    let base = node.name + " · " + settingsStatus(node.status)
    guard allNodes.count > 1 else { return base }
    return "\(base) (\(String(node.node_id.suffix(6))))"
}

enum PersonalAssistantPrivacyNotice {
    case team, unknownTeam, privateForwarding

    func message(isCreating: Bool) -> String {
        switch self {
        case .team:
            return isCreating
                ? L("你当前选了「团队公开」，同事可以直接找助手聊天。由于这台电脑还没配模型 API，助手对外回复前暂时没有额外的 AI 隐私复查。", "Team public is selected, so teammates can chat with this assistant directly. Without a model API on this computer, there is no extra AI privacy check before it replies to others.")
                : L("助手当前对团队公开，同事可以直接找它聊天。由于这台电脑还没配模型 API，助手对外回复前暂时没有额外的 AI 隐私复查。", "This assistant is currently open to your team, so teammates can chat with it directly. Without a model API on this computer, there is no extra AI privacy check before it replies to others.")
        case .unknownTeam:
            return L("助手当前对团队公开，但尚未配置模型 API，对外回复前暂时没有额外的 AI 隐私复查。", "This assistant is open to your team, and without a model API on this computer there is no extra AI privacy check before it replies to others.")
        case .privateForwarding:
            return L("当前只有你能找到这个助手，日常可放心使用。以后如果想开启团队协作，或希望它在操作电脑、转发内容给其他公开助手前多一层 AI 把关，随时配一个轻量模型 API 即可。", "Only you can see and chat with this assistant, so everyday solo use is ready to go. Add a lightweight model API anytime if you later enable team collaboration or want extra AI checks before computer actions or forwarding to public assistants.")
        }
    }
}

struct PersonalAssistantPrivacyNote: View {
    let notice: PersonalAssistantPrivacyNotice
    var isCreating: Bool = false
    var compact: Bool = false
    var guardrail: GuardrailStatus? = nil
    var offline: Bool = false
    var client: IMClient? = nil
    var nodeID: String? = nil
    var nodeName: String? = nil
    var onSwitchToPrivate: (() -> Void)? = nil

    var body: some View {
        if offline && guardrail == nil {
            VStack(alignment: .leading, spacing: 6) {
                Label(L("电脑当前离线，暂无法确认 AI 安全把关状态", "Computer offline — safety review status unavailable"), systemImage: "shield.slash")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                Text(L("恢复在线后会自动同步这台电脑的模型与安全把关状态。", "Reconnect this computer to refresh its model and safety review status."))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
            .fixedSize(horizontal: false, vertical: true)
        } else if let guardrail, guardrail.enabled {
            let modelLabel = guardrail.model_display_name ?? guardrail.model ?? L("节点默认模型", "Node default model")
            let sourceText = guardrail.source == "explicit"
                ? L("指定安全审核模型", "Dedicated safety review model")
                : L("自动使用默认模型", "Auto node default")
            VStack(alignment: .leading, spacing: compact ? 3 : 6) {
                HStack(spacing: 6) {
                    Image(systemName: "checkmark.shield.fill").foregroundStyle(.green)
                    Text(L("AI 安全把关已开启", "AI safety review is on"))
                        .font(.subheadline.weight(.semibold))
                    if offline {
                        CrewdenStatusPill(text: L("离线缓存", "Last known"), tone: .neutral)
                    }
                }
                Text(compact
                     ? "\(modelLabel) · \(sourceText)"
                     : L("当前由 \(modelLabel) 自动把关：同事发来消息、助手对外发送内容/图片，以及需要操作电脑时，都会先做一次隐私与安全复查。", "Reviewed automatically by \(modelLabel): teammate messages, outbound replies or images, and computer actions get an extra privacy and safety check."))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .padding(compact ? 10 : 12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.green.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Color.green.opacity(0.28), lineWidth: 1) }
            .fixedSize(horizontal: false, vertical: true)
        } else {
            let isWarning = notice != .privateForwarding
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: isWarning ? "exclamationmark.shield.fill" : "shield.lefthalf.filled")
                        .foregroundStyle(isWarning ? .orange : .secondary)
                    Text(isWarning
                         ? L("对外协作建议加一层 AI 隐私把关", "Add AI privacy review for team chats")
                         : L("私有模式 · 仅你可见", "Private · Only visible to you"))
                        .font(.subheadline.weight(.semibold))
                    if offline {
                        CrewdenStatusPill(text: L("离线缓存", "Last known"), tone: .neutral)
                    }
                }
                Text(notice.message(isCreating: isCreating))
                    .font(.footnote)
                    .foregroundStyle(.primary)
                if isWarning {
                    Text(L("日常权限控制始终生效——如果主要自己用，可以把协作范围改为「私有」（仅自己可见），或随时在设置里限定它能看的聊天。需要和同事协作时，配一个轻量模型 API 即可自动开启把关。", "Your regular permission controls always apply—if it’s mainly for personal use, switch the scope to Private or limit which chats it can see in settings. When collaborating with teammates, adding a lightweight model API turns on automatic AI privacy checks."))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                if !offline, let client, let nodeID, !nodeID.isEmpty {
                    NavigationLink {
                        ModelServicesView(client: client, nodeID: nodeID, nodeName: nodeName)
                    } label: {
                        Text(L("配置轻量模型 API 开启把关", "Add a lightweight model API"))
                            .font(.footnote.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.crewdenSecondaryFull)
                    .padding(.top, 2)
                }
                if isWarning, let onSwitchToPrivate {
                    Button {
                        onSwitchToPrivate()
                    } label: {
                        Text(L("先设为私有", "Switch to Private"))
                            .font(.footnote.weight(.medium))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.crewdenSecondaryFull)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background((isWarning ? Color.orange.opacity(0.07) : NanoTheme.canvas), in: RoundedRectangle(cornerRadius: 12))
            .overlay {
                if isWarning {
                    RoundedRectangle(cornerRadius: 12).strokeBorder(Color.orange.opacity(0.32), lineWidth: 1)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }
}
