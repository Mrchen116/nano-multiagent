import SwiftUI

private var modelReasoningHint: String {
    L("在「助手设置」中切换，或在聊天输入 /effort。",
      "Use assistant settings or /effort in chat.")
}

/// Select one of the signed-in owner's computers before managing its model services.
struct ModelServicesNodesView: View {
    let client: IMClient
    let ownerID: String
    @State private var nodes: [SettingsNode] = []
    @State private var loaded = false
    @State private var error: String?

    var body: some View {
        CrewdenFormPage {
            Text(L("选择节点，管理此节点上助手可用的模型服务。", "Choose a node to manage model services available to its assistants."))
                .font(.caption)
                .foregroundStyle(NanoTheme.muted)
                .padding(.horizontal, 4)

            if let error {
                CrewdenFeedbackBanner(
                    error: loaded ? error + "\n" + L("保留上次读取的设备列表，请重新检查连接。", "The last device list is preserved. Check the connection again.") : error,
                    retryTitle: L("重试", "Retry")
                ) {
                    Task { await load() }
                }
            }
            if !loaded && error == nil {
                CrewdenLoadingCard(title: L("正在读取本人节点…", "Loading your nodes…"))
            }
            if loaded && nodes.isEmpty {
                CrewdenSection(contentPadding: EdgeInsets(top: 18, leading: 16, bottom: 18, trailing: 16)) {
                    VStack(spacing: 8) {
                        CrewdenIconBadge(symbol: "desktopcomputer", tone: .brand, size: 42)
                        Text(L("尚未绑定节点", "No nodes yet")).font(.headline)
                        Text(L("返回“我的”，使用节点提供的链接绑定。", "Return to Me and bind using the link from your node."))
                            .font(.caption).foregroundStyle(NanoTheme.muted).multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                }
            }
            if !nodes.isEmpty {
                let orderedNodes = nodes.enumerated().sorted { lhs, rhs in
                    let leftRank = lhs.element.status == "online" ? 0 : 1
                    let rightRank = rhs.element.status == "online" ? 0 : 1
                    return leftRank != rightRank ? leftRank < rightRank : lhs.offset < rhs.offset
                }.map(\.element)
                CrewdenSection(L("选择节点", "Choose a node"), trailing: "\(orderedNodes.count)") {
                    ForEach(Array(orderedNodes.enumerated()), id: \.element.id) { index, node in
                        let displayTitle = orderedNodes.count > 1
                            ? "\(node.name) (\(String(node.node_id.suffix(6))))"
                            : node.name
                        if index > 0 { CrewdenDivider() }
                        NavigationLink {
                            ModelServicesView(client: client, nodeID: node.node_id, nodeName: node.name, settingsNode: node)
                        } label: {
                            CrewdenNavRow(
                                title: displayTitle,
                                subtitle: node.status != "online" ? L("节点恢复连接后可读取和修改。", "Reconnect the node to read and edit services.") : nil,
                                detail: settingsStatus(node.status),
                                detailColor: node.status == "online" ? .green : NanoTheme.muted,
                                symbol: "desktopcomputer",
                                tone: node.status == "online" ? .brand : .neutral
                            )
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .navigationTitle(L("模型服务", "Model services")).navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .task { await load() }
        .refreshable { await load() }
    }

    @MainActor private func load() async {
        do {
            let all = try await client.settingsNodes()
            try Task.checkCancellation()
            nodes = all.filter { $0.owner_id == ownerID }; loaded = true; error = nil
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }
}

/// Native service list and editor, using the same node setup contract as Web settings.
struct ModelServicesView: View {
    let client: IMClient
    let nodeID: String
    let settingsNode: SettingsNode?
    @State private var state: ModelServicesState
    @Environment(\.dismiss) private var dismiss
    private let purpose: ModelSetupLink.Purpose?
    private let onUse: ((String) -> Void)?
    @State private var confirmLeave = false
    @Environment(\.scenePhase) private var scenePhase

    private let onVerified: ((String) -> Void)?

    init(client: IMClient, nodeID: String, nodeName: String? = nil, settingsNode: SettingsNode? = nil, onVerified: ((String) -> Void)? = nil,
         purpose: ModelSetupLink.Purpose? = nil, onUse: ((String) -> Void)? = nil) {
        self.purpose = purpose; self.onUse = onUse
        self.onVerified = onVerified
        self.client = client; self.nodeID = nodeID; self.settingsNode = settingsNode
        _state = State(initialValue: ModelServicesState(client: client, nodeID: nodeID, nodeName: nodeName))
    }

    private var saveTitle: String {
        if state.draft?.removingService == true { return L("确认移除", "Confirm removal") }
        return state.draft?.provider == nil ? L("测试并保存", "Test and save") : L("保存修改", "Save changes")
    }

    var body: some View {
        ScrollViewReader { proxy in
            CrewdenFormPage {
                if let draft = state.draft {
                    if draft.removingService || !draft.removedModels.isEmpty {
                        VStack(spacing: 12) { impact(draft) }.id("model-impact")
                    }
                    if !draft.removingService { editor }
                    feedback.id("model-feedback")
                    if state.conflict { conflictReview }
                } else {
                    feedback.id("model-feedback")
                    serviceList
                }
            } footer: {
                if state.draft != nil && state.dirty && !state.pending && !state.conflict {
                    VStack(spacing: 0) {
                        if state.draft?.removingService != true {
                            Text(state.draft?.provider == nil ? L("试答所选模型可能使用少量额度。", "Testing selected models may use a small amount of credit.") : L("改名不试答。修改模型只测改动项，改连接测试全部，试答可能使用少量额度。", "Renaming skips testing. Only changed models are tested unless connection settings change. Tests may use a small amount of credit."))
                            .font(.caption).foregroundStyle(NanoTheme.muted).padding(.vertical, 6)
                        }
                        CrewdenSaveBar(
                            dirty: true,
                            canSave: state.canWrite && state.draft?.replacementsReady(state.status?.services ?? []) == true,
                            busy: state.busy || state.pending,
                            saveTitle: saveTitle,
                            busyTitle: L("保存中…", "Saving…"),
                            onDiscard: { leaveEditor() },
                            onSave: { Task { await state.save() } }
                        )
                    }.background(NanoTheme.surface)
                }
            }
            .onChange(of: state.draft?.removedModels.map(\.editorID)) { old, next in
                if (next?.count ?? 0) > (old?.count ?? 0) { proxy.scrollTo("model-impact", anchor: .top) }
            }
            .onChange(of: state.verifying) { if state.verifying { proxy.scrollTo("model-feedback", anchor: .top) } }
            .onChange(of: state.verifiedSetupID) { _, value in if let value { onVerified?(value) } }
            .onChange(of: state.error) { _, value in if value != nil { proxy.scrollTo("model-feedback", anchor: .top) } }
            .onChange(of: state.readError) { _, value in if value != nil { proxy.scrollTo("model-feedback", anchor: .top) } }
            .onChange(of: state.notice) { _, value in if value != nil { proxy.scrollTo("model-feedback", anchor: .top) } }
        }
        .onDisappear {
            state.cancelVerification()
            state.cancelDiscovery()
        }
        .interactiveDismissDisabled(state.dirty || state.pending || state.busy)
        .navigationTitle(state.draft?.removingService == true ? L("移除模型服务", "Remove model service") : state.draft == nil ? L("模型服务", "Model services") : state.draft?.provider == nil ? L("添加模型服务", "Add model service") : L("编辑模型服务", "Edit model service"))
        .navigationBarTitleDisplayMode(.inline).toolbar(.hidden, for: .tabBar)
        .navigationBarBackButtonHidden(state.draft != nil)
        .toolbar {
            if state.draft != nil {
                ToolbarItem(placement: .navigation) {
                    Button(L("模型服务", "Services"), systemImage: "chevron.left") {
                        leaveEditor()
                    }
                }
            } else {
                if let purpose {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(purpose == .approval ? L("返回审核设置", "Back to review settings") : L("返回助手", "Back to assistant")) { dismiss() }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(L("添加服务", "Add service"), systemImage: "plus") { state.open() }
                        .disabled(!state.canWrite)
                }
            }
        }
        .confirmationDialog(L("放弃未保存的草稿并返回服务列表？", "Discard the unsaved draft and return to services?"), isPresented: $confirmLeave, titleVisibility: .visible) {
            Button(L("放弃并返回", "Discard and go back"), role: .destructive) { state.closeEditor() }
            Button(L("继续编辑", "Keep editing"), role: .cancel) {}
        } message: {
            if state.verifying {
                Text(L("返回将取消验证，不保存修改。","Going back cancels verification without saving."))
            } else if state.pending || state.busy {
                Text(L("节点上的验证可能继续。返回列表后仍需重读结果，不能立即再次保存。", "Verification may continue on the node. Reload its result before saving again."))
            }
        }
        .task(id: scenePhase) { if scenePhase == .active { await state.load() } }
        .task(id: state.shouldPoll && scenePhase == .active) {
            guard state.shouldPoll, scenePhase == .active else { return }
            while !Task.isCancelled && state.shouldPoll {
                do { try await Task.sleep(for: .seconds(1)) } catch { return }
                await state.load()
            }
        }
        .refreshable { await state.load() }
    }

    private func leaveEditor() {
        if state.dirty && state.draft?.removingService != true || state.pending || state.busy {
            confirmLeave = true
        } else {
            state.closeEditor()
        }
    }

    @ViewBuilder private func impact(_ draft: ModelServiceDraft) -> some View {
        if draft.removingService {
            CrewdenSection {
                CrewdenRow(draft.display_name,
                           subtitle: draft.provider == "openai-codex"
                            ? L("仅移除模型路由，保留订阅授权。", "Removes model routes and keeps subscription authorization.")
                            : L("服务和密钥会从这台电脑移除。", "The service and key will be removed from this computer."),
                           symbol: "trash", tone: .warm)
                if (state.status?.services.count ?? 0) <= 1 {
                    Text(L("这是最后一个模型服务。移除后，外部助手仍可使用，但对外协作和电脑操作将失去额外的 AI 安全把关。基础权限与公开范围不变。", "Removing the last service turns off extra AI safety checks for team chats and computer actions. External assistants, permissions and visibility settings are unaffected."))
                        .font(.footnote).foregroundStyle(NanoTheme.warmText).padding(14)
                }
            }
        }
        let targets = draft.replacementOptions(state.status?.services ?? [])
        ForEach(draft.removedModels, id: \.editorID) { removed in
            if let name = removed.name {
                CrewdenSection {
                    ModelUsageView(model: removed, title: L("移除 ", "Remove ") + removed.id)
                    if draft.requiredNames.contains(name) {
                        if targets.isEmpty {
                            Text(L("没有可替代的模型。请保留此项，先添加另一个模型。", "Keep this model and add another before removing it."))
                                .font(.footnote).foregroundStyle(NanoTheme.warmText).padding(14)
                        } else {
                            Picker(L("改用", "Replace with"), selection: Binding(
                                get: { state.draft?.replacements[name] ?? "" },
                                set: { state.draft?.replacements[name] = $0 }
                            )) {
                                Text(L("选择保留的模型", "Choose a retained model")).tag("")
                                ForEach(targets, id: \.editorID) { target in
                                    if let key = target.name { Text(key.hasSuffix("/" + target.id) ? key : "\(key) · \(target.id)").tag(key) }
                                }
                            }.pickerStyle(.menu).padding(.horizontal, 14)
                        }
                    }
                    if !draft.removingService {
                        Button(L("保留此模型", "Keep this model")) {
                            state.draft?.models.append(removed)
                            state.draft?.replacements[name] = nil
                        }.padding(14)
                    }
                }.disabled(state.pending || state.busy)
            }
        }
    }

    @ViewBuilder private var serviceList: some View {
        if let status = state.status {
            if let guardrail = status.guardrail, guardrail.enabled, !status.services.isEmpty {
                let modelLabel = guardrail.model_display_name ?? guardrail.model ?? L("节点默认模型", "Node default model")
                if let settingsNode {
                    CrewdenSection {
                        NavigationLink {
                            NodeRuntimeSettingsView(client: client, node: settingsNode, canManage: true)
                        } label: {
                            CrewdenNavRow(
                                title: L("AI 安全把关已开启", "AI safety review is on"),
                                subtitle: L("当前审核模型：\(modelLabel) · 去节点详情调整", "Review model: \(modelLabel) · Adjust in node settings"),
                                symbol: "checkmark.shield.fill",
                                tone: .brand
                            )
                        }
                        .buttonStyle(.plain)
                    }
                } else {
                    Text(L("AI 安全把关已开启（当前审核模型：\(modelLabel)）；可在节点详情中调整。", "AI safety review is on (\(modelLabel)); adjust it in node settings."))
                        .font(.caption).foregroundStyle(NanoTheme.muted)
                        .padding(.horizontal, 4)
                }
            } else {
                Text(L("服务只作用于所选节点；在助手配置中选择具体模型。", "Services apply to this node. Choose individual models in assistant settings."))
                    .font(.caption).foregroundStyle(NanoTheme.muted)
                    .padding(.horizontal, 4)
            }

            if status.services.isEmpty && state.readError == nil {
                CrewdenSection(contentPadding: EdgeInsets(top: 18, leading: 16, bottom: 18, trailing: 16)) {
                    VStack(spacing: 10) {
                        CrewdenIconBadge(symbol: "cpu", tone: .brand, size: 42)
                        Text(L("还没有模型服务", "No model services yet")).font(.headline)
                        Text(L("模型服务可同时用于内置助手对话，以及为该节点开启 AI 隐私与安全把关（对外协作复查与电脑操作审核）。", "Model services power built-in engine chats and turn on AI privacy and safety checks on this node for team chats and computer actions."))
                            .font(.caption).foregroundStyle(NanoTheme.muted).multilineTextAlignment(.center)
                        Button(L("添加服务", "Add service")) { state.open() }
                            .buttonStyle(.crewdenPrimary)
                            .disabled(!state.canWrite)
                    }
                    .frame(maxWidth: .infinity)
                }
            }
            ForEach(status.services) { service in
                let sourceTitle = service.provider == "openai-codex"
                    ? L("订阅连接", "Subscription connection")
                    : service.source == "custom"
                        ? L("自定义 API", "Custom API")
                        : state.catalog.first(where: { $0.provider == service.source })?.display_name ?? service.source
                let activeGuardrailModel = status.guardrail?.enabled == true ? status.guardrail?.model : nil
                let matchesGuardrail: (ModelServiceModel) -> Bool = { model in
                    guard let target = activeGuardrailModel else { return false }
                    return model.name == target
                        || model.id == target
                        || "\(service.provider)/\(model.id)" == target
                        || "\(service.provider):\(model.id)" == target
                }
                let serviceHasGuardrail = service.models.contains(where: matchesGuardrail)
                CrewdenSection {
                    CrewdenRow(service.display_name, subtitle: sourceTitle, symbol: "square.stack.3d.up.fill", tone: .brand) {
                        HStack(spacing: 6) {
                            if serviceHasGuardrail {
                                CrewdenStatusPill(text: L("✓ 安全审核", "✓ Safety review"), tone: .success)
                            }
                            CrewdenStatusPill(text: L("\(service.models.count) 模型", "\(service.models.count) models"), tone: .neutral)
                        }
                    }
                    if !service.models.isEmpty {
                        CrewdenDivider()
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(service.models, id: \.id) { model in
                                let isGuardrailModel = matchesGuardrail(model)
                                HStack(alignment: .center, spacing: 8) {
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(model.display_name ?? model.id).font(.subheadline.weight(.medium))
                                        if model.display_name != nil {
                                            Text(model.id).font(.caption.monospaced()).foregroundStyle(NanoTheme.muted)
                                        }
                                    }
                                    Spacer(minLength: 4)
                                    if let onUse, let purpose, let name = model.name {
                                        Button(purpose.title) { onUse(name); dismiss() }
                                            .buttonStyle(.crewdenChip)
                                            .disabled(!state.canWrite)
                                    }
                                    if isGuardrailModel {
                                        CrewdenStatusPill(text: L("✓ 安全审核", "✓ Safety review"), tone: .success)
                                    }
                                }
                                .textSelection(.enabled)
                                .fixedSize(horizontal: false, vertical: true)
                                if model.legacy_capabilities == true {
                                    Text(L("旧上下文或输入设置已停用。编辑服务可查看当前能力。",
                                           "Previous context or input settings are inactive. Edit this service to see current capabilities."))
                                        .font(.caption).foregroundStyle(NanoTheme.muted)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                                if service.native {
                                    Text(model.reasoningSummary)
                                        .font(.caption).foregroundStyle(NanoTheme.muted)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                                if model.legacy_reasoning == true {
                                    Text(L("旧版推理档位已跟随当前模型目录更新。",
                                           "Previous reasoning levels now follow the current model catalog."))
                                        .font(.caption).foregroundStyle(NanoTheme.muted)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                            if service.native, service.models.contains(where: { $0.reasoning?.kind == "selectable" }) {
                                Text(modelReasoningHint).font(.caption).foregroundStyle(NanoTheme.muted)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                    }
                    CrewdenDivider()
                    HStack(spacing: 8) {
                        if service.provider != "openai-codex" {
                            Button(L("编辑服务", "Edit service")) { state.open(service) }
                                .buttonStyle(.crewdenSecondary)
                                .disabled(!state.canWrite)
                        }
                        Spacer()
                        Button(L("移除服务", "Remove service"), role: .destructive) {
                            state.open(service, removing: true)
                        }
                        .buttonStyle(.crewdenDestructive)
                        .disabled(!state.canWrite)
                    }
                    .padding(14)
                }
            }
        } else if state.readError == nil {
            CrewdenLoadingCard(title: L("正在读取模型服务…", "Loading model services…"))
        }
    }

    @ViewBuilder private var editor: some View {
        if let draft = state.draft {
            ModelServiceEditorFields(
                client: state.client, nodeID: state.nodeID,
                draft: Binding(get: { state.draft ?? draft }, set: { state.draft = $0; state.discoverError = nil }),
                catalog: draft.provider == nil ? state.availableCatalog : state.catalog,
                supportsReplyLimit: state.status?.supports_reply_limit == true,
                discovering: state.discovering,
                discoverError: state.discoverError,
                onDiscover: { Task { await state.discover() } }
            )
                .disabled(state.busy || state.pending)
                .sheet(isPresented: Binding(
                    get: { state.discoveredModels != nil },
                    set: { if !$0 { state.discoveredModels = nil } }
                )) {
                    if let candidates = state.discoveredModels {
                        ModelDiscoverySheet(
                            candidates: candidates,
                            existingModels: state.draft?.models ?? [],
                            onConfirm: { selectedIDs in
                                state.draft?.mergeDiscoveredModels(candidates, selectedIDs: selectedIDs)
                                state.discoveredModels = nil
                                state.discoverError = nil
                            },
                            onCancel: { state.discoveredModels = nil }
                        )
                    }
                }
        }
    }

    @ViewBuilder private var feedback: some View {
        if let readError = state.readError {
            let nodeOnline = settingsNode?.status == "online"
            CrewdenFeedbackBanner(
                error: readError + "\n" + (nodeOnline
                    ? L("节点当前在线，但状态接口响应超时或正在启动恢复中。已读取配置和当前草稿保留，请稍后重试。", "This node is online, but reading model status timed out or the node is still starting or recovering. Saved snapshots and drafts are preserved; retry shortly.")
                    : L("请在此节点启动 Crewden 并检查连接。已读取配置和当前草稿保留；无法连接不表示没有服务。", "Start Crewden on this node and check the connection. Saved snapshots and drafts are preserved; an unavailable node is not an empty service list.")),
                retryTitle: nodeOnline ? L("重新读取状态", "Retry loading status") : L("重新检查连接与结果", "Check connection and result again")
            ) {
                guard !(state.reading || state.busy) else { return }
                Task { await state.load() }
            }
        }
        if let error = state.error {
            CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                VStack(alignment: .leading, spacing: 10) {
                    CrewdenFeedbackBanner(error: formatModelServiceError(error, computer: state.nodeName))
                    if let dependencies = error.dependencies, !dependencies.isEmpty {
                        Text(L("受影响的助手", "Affected assistants"))
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(NanoTheme.muted)
                        ForEach(dependencies) { dependency in
                            if dependency.agent_id.hasPrefix("system:") {
                                Text(dependency.display_name).font(.subheadline).foregroundStyle(NanoTheme.muted)
                            } else {
                                NavigationLink {
                                    AgentConfigView(client: client, agentID: dependency.agent_id)
                                } label: {
                                    CrewdenNavRow(title: dependency.display_name + L(" · 配置", " · Settings"), symbol: "slider.horizontal.3", tone: .brand)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
            }
        }
        if let notice = state.notice {
            CrewdenFeedbackBanner(notice: notice)
        }
        if state.pending || state.busy {
            CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                VStack(alignment: .leading, spacing: 10) {
                    if state.verifying {
                        if state.canContinue {
                            Text(L("验证超时或此服务不支持标准验证。尚未保存。继续后，使用此服务的助手可能无法回复。","Verification timed out or is unsupported. Nothing saved yet. Assistants using this service may not reply if you continue."))
                            Button(L("仍然保存","Save anyway")) { Task { await state.confirmSave(allow: true) } }
                        } else {
                            HStack {
                                ProgressView().controlSize(.small)
                                Text(L("正在验证模型能否回复…","Checking for a model reply…"))
                            }
                        }
                        Button(L("取消验证","Cancel verification")) { state.cancelVerification() }
                    } else if state.applying {
                        Text(state.savingUnverified ? L("正在保存，尚未验证…","Saving without verification…") : L("已验证，正在保存…","Verified. Saving…"))
                    } else if state.busy {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small).tint(NanoTheme.accent)
                            Text(L("正在提交…", "Submitting…")).font(.subheadline.weight(.medium))
                        }
                    } else if state.stoppedWaiting {
                        Text(L("等待已停止，操作结果尚未确认。", "Waiting stopped; the result is not yet confirmed.")).font(.subheadline)
                    } else if state.uncertainSubmission {
                        Text(L("提交结果未确认，请重读状态后核对最新配置。", "The submission result is unknown. Reload status and review the latest configuration.")).font(.subheadline)
                    } else if let trackedID = state.trackedID, state.status?.operation?.id != trackedID {
                        Text(L("当前返回的操作与本次操作不同，尚无法确认本次结果。请重读状态。", "The returned operation differs from this page's operation. Its result is still unknown; reload status.")).font(.subheadline)
                    } else {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small).tint(NanoTheme.accent)
                            Text(state.trackedID == nil ? L("节点正在处理模型修改", "The node is processing a model change") : L("正在保存模型服务", "Saving model service"))
                                .font(.subheadline.weight(.medium))
                        }
                        Text(L("保存完成前，原有服务继续可用。", "Existing services remain available until changes are saved."))
                            .font(.caption).foregroundStyle(NanoTheme.muted)
                    }
                    if !state.busy && !state.verifying {
                        HStack(spacing: 8) {
                            Button(L("重读操作结果", "Reload operation result")) { Task { await state.load() } }
                                .buttonStyle(.crewdenSecondary)
                                .disabled(state.reading)
                            if state.shouldPoll && !state.applying {
                                Button(L("停止等待", "Stop waiting")) { state.stopWaiting() }
                                    .buttonStyle(.crewdenOutline)
                            }
                        }
                    }
                }
            }
        }
        if state.status?.catalog_error != nil {
            CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                VStack(alignment: .leading, spacing: 8) {
                    Text(L("内置服务商目录暂不可用，可使用自定义 API。", "The built-in provider catalog is unavailable. You can use a custom API."))
                        .font(.caption).foregroundStyle(NanoTheme.muted)
                    Button(L("重新读取目录", "Reload catalog")) { Task { await state.load() } }
                        .buttonStyle(.crewdenChipAccent)
                        .disabled(state.reading || state.busy)
                }
            }
        }
    }

    @ViewBuilder private var conflictReview: some View {
        if let draft = state.draft {
            let reason = state.effectiveReviewReason ?? .conflict
            let title: String = switch reason {
            case .conflict:
                L("核对最新配置", "Review latest configuration")
            case .unconfirmed:
                L("请求超时或连接中断，保存结果尚未确认", "Request timed out or disconnected — save unconfirmed")
            case .reconnected:
                L("连接曾中断，请核对最新配置", "Connection interrupted — review latest configuration")
            }
            let message: String = switch reason {
            case .conflict:
                L("另一页面或刚才的操作可能已更新配置。表单仍是你的草稿；读取最新内容并选择如何继续。", "Another page or the previous operation may have changed configuration. The form still contains your draft. Read the latest version and choose how to continue.")
            case .unconfirmed:
                L("无法确认上次保存是否已生效。表单仍是你的草稿；请先读取节点上的最新配置后再决定是否重新提交。", "We could not confirm whether the previous save took effect. The form still contains your draft. Read the latest configuration on the node before submitting again.")
            case .reconnected:
                L("编辑期间与节点的连接曾中断。表单仍是你的草稿；请先读取节点上的最新配置后再保存。", "The connection to this node was interrupted while editing. The form still contains your draft. Read the latest configuration before saving.")
            }
            CrewdenSection(title, contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 14, trailing: 14)) {
                VStack(alignment: .leading, spacing: 10) {
                    Text(message)
                        .font(.caption).foregroundStyle(NanoTheme.muted)
                    Button(L("读取最新配置", "Read latest configuration")) { Task { await state.load(compare: true) } }
                        .buttonStyle(.crewdenSecondaryFull)
                        .disabled(state.reading || state.busy)
                    ModelServiceComparison(title: L("你的草稿", "Your draft"), draft: draft)
                    if let latest = state.comparison {
                        if let provider = draft.provider {
                            if let service = latest.services.first(where: { $0.provider == provider }) {
                                ModelServiceComparison(title: L("节点上的最新配置", "Latest configuration on the node"), draft: .init(service: service, revision: latest.revision))
                            } else {
                                Text(L("此服务已从节点移除，不能直接重新应用。请保留所需内容后新增服务。", "This service was removed from the node. Preserve the content you need and add a new service."))
                                    .font(.caption).foregroundStyle(.orange)
                            }
                        } else if latest.services.isEmpty {
                            Text(L("节点上的最新配置：尚无服务。", "Latest configuration on the node: no services.")).font(.caption)
                        } else {
                            ForEach(latest.services) { service in
                                ModelServiceComparison(title: L("节点上的最新配置", "Latest configuration on the node"), draft: .init(service: service, revision: latest.revision))
                            }
                        }
                        Button(L("保留草稿，基于最新版本继续", "Keep draft against the latest version")) { state.keepDraft() }
                            .buttonStyle(.crewdenOutlineFull)
                            .disabled(state.pending || state.readError != nil || (draft.provider != nil && !latest.services.contains(where: { $0.provider == draft.provider })))
                        Button(draft.provider == nil ? L("放弃新增，使用最新配置", "Discard addition and use latest configuration") : L("用最新配置整份替换草稿", "Replace the entire draft with latest configuration"), role: .destructive) {
                            if draft.provider == nil || !latest.services.contains(where: { $0.provider == draft.provider }) { state.closeEditor(); state.clearFeedback() }
                            else { state.replaceDraft() }
                        }
                        .buttonStyle(.crewdenDestructiveFull)
                        .disabled(state.pending || state.readError != nil)
                    }
                }
            }
        }
    }
}

private struct OfficialModelCapabilities: View {
    let native: ModelServiceCatalog.Model?
    let saved: ModelServiceModel?
    let editable: Bool
    @Binding var edit: String?

    var body: some View {
        let unknown = L("暂未获取", "Unavailable")
        LabeledContent(L("上下文窗口", "Context window"), value: native?.contextWindow?.formatted() ?? unknown)
        LabeledContent(L("原生输出上限", "Native output limit"), value: native?.maxTokens?.formatted() ?? unknown)
        if !editable, let limit = saved?.max_tokens, let maximum = native?.maxTokens, limit < maximum {
            LabeledContent(L("已设回复上限", "Saved reply limit"), value: limit.formatted())
        }
        let input = native?.inputModalities
        LabeledContent(L("输入类型", "Input"), value: input?.isEmpty != false ? unknown :
            (input?.contains("image") == true ? L("文本和图片", "Text and images") : L("仅文本", "Text only")))
        if editable {
            let original = saved?.reply_limit.map(String.init) ?? ""
            let value = Binding<String>(get: { edit ?? original }, set: { edit = $0 == original ? nil : $0 })
            let label = L("回复上限（token）", "Reply limit (tokens)")
            VStack(alignment: .leading, spacing: 5) {
                HStack {
                    Text(label).font(.caption.weight(.medium)).foregroundStyle(NanoTheme.muted)
                    Spacer()
                    Button(L("恢复默认", "Restore default")) { value.wrappedValue = "" }
                        .font(.subheadline).disabled(value.wrappedValue.isEmpty)
                }
                TextField(L("留空使用默认值", "Blank for default"), text: value)
                    .accessibilityLabel(label)
                    .keyboardType(.numberPad)
                    .font(.subheadline)
                    .padding(.horizontal, 11).padding(.vertical, 8)
                    .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(NanoTheme.border, lineWidth: 1))
            }
        }
        if saved?.legacy_capabilities == true {
            Text(L("官方直连使用上方能力。原上下文或输入设置已保留，需自定义这些参数时请使用自定义 API。",
                   "Direct connections use the capabilities above. Your previous context or input settings are saved but inactive. Use a custom API to set them."))
                .font(.caption).foregroundStyle(NanoTheme.muted).fixedSize(horizontal: false, vertical: true)
        }
    }
}

private struct ModelServiceEditorFields: View {
    let client: IMClient
    let nodeID: String
    @Binding var draft: ModelServiceDraft
    let catalog: [ModelServiceCatalog]
    let supportsReplyLimit: Bool
    let discovering: Bool
    let discoverError: String?
    let onDiscover: () -> Void
    private var provider: ModelServiceCatalog? { catalog.first { $0.provider == draft.source } }
    private var isCustom: Bool { draft.source == "custom" }
    private var isGemini: Bool { isCustom && draft.protocolName == "google-generative-ai" }
    private var offeredLevels: [String] { isGemini ? geminiReasoningEffortLevels : allReasoningEffortLevels }

    var body: some View {
        CrewdenSection(
            L("服务连接", "Service connection"),
            footer: draft.provider == nil
                ? L("先测试连接，验证成功后才保存。", "Connections are tested before saving.")
                : draft.source == "deepseek-official" && supportsReplyLimit
                ? L("只改名称或回复上限无需测试。更改模型或连接设置时会先验证可用性，可能消耗少量额度。", "Changing only names or reply limits needs no test. Model or connection changes are verified on save and may use a small amount of credit.")
                : L("只改名称无需测试。新增或修改模型时只测试相关模型，更改连接设置时测试全部模型。", "Renaming needs no test. Only new or changed models are tested unless connection settings change, which tests all models.")
        ) {
            if draft.provider == nil {
                Menu {
                    Picker(L("连接方式", "Connection type"), selection: Binding(get: { draft.source }, set: { source in
                        let usage = draft.usageRevision
                        if let item = catalog.first(where: { $0.provider == source }) { draft = .init(catalog: item, revision: draft.revision) }
                        else { draft = .init(revision: draft.revision) }
                        draft.usageRevision = usage
                    })) {
                        Text(L("自定义 API", "Custom API")).tag("custom")
                        ForEach(catalog) { item in Text(item.display_name).tag(item.provider) }
                    }
                } label: {
                    CrewdenRow(
                        L("连接方式", "Connection type"),
                        subtitle: draft.source == "custom" ? L("自定义 API", "Custom API") : (provider?.display_name ?? draft.source),
                        symbol: "network",
                        tone: .brand
                    ) {
                        Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                    }
                }
                .buttonStyle(.plain)
            } else {
                CrewdenKeyValueRow(
                    label: L("服务商", "Provider"),
                    value: draft.source == "custom" ? L("自定义 API", "Custom API") : provider?.display_name ?? draft.source
                )
            }

            CrewdenDivider()
            CrewdenFieldRow(label: L("服务名称", "Service name"), prompt: L("例如：团队模型服务", "For example: Team models"), text: $draft.display_name)

            if draft.source == "custom" {
                CrewdenDivider()
                CrewdenFieldRow(label: L("API 地址", "API URL"), prompt: draft.baseURLPrompt, text: $draft.base_url, monospaced: true, autocapitalization: .never, autocorrectionDisabled: true, keyboardType: .URL)
                if draft.hasAnthropicTrailingV1 {
                    Text(L("Anthropic Messages 协议会自动拼接 /v1/messages，通常不需要在地址末尾填写 /v1。", "Anthropic Messages appends /v1/messages automatically; omit the trailing /v1 from the base URL."))
                        .font(.caption).foregroundStyle(.orange)
                        .padding(.horizontal, 14).padding(.bottom, 8)
                }
                CrewdenDivider()
                Menu {
                    Picker(L("协议", "Protocol"), selection: Binding(get: { draft.protocolName ?? "openai-completions" }, set: { draft.protocolName = $0 })) {
                        Text("OpenAI Chat Completions").tag("openai-completions")
                        Text("OpenAI Responses").tag("openai-responses")
                        Text("Anthropic Messages").tag("anthropic-messages")
                        Text("Gemini API").tag("google-generative-ai")
                    }
                } label: {
                    CrewdenRow(L("协议", "Protocol"), subtitle: modelServiceProtocolName(draft.protocolName ?? "openai-completions"), symbol: "chevron.left.forwardslash.chevron.right", tone: .neutral) {
                        Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                    }
                }
                .buttonStyle(.plain)
            }

            CrewdenDivider()
            CrewdenFieldRow(
                label: "API Key",
                prompt: draft.credential_stored
                    ? L("留空保留当前密钥", "Leave blank to keep the saved key")
                    : L("粘贴 API Key；免密服务可留空", "Paste API key; blank for keyless services"),
                text: $draft.api_key,
                secure: true
            )
            .modifier(NodeCredentialNotice(client: client, nodeID: nodeID, purpose: .model))
            Text(
                draft.credential_stored
                    ? L("已保存 · 留空保留，输入新密钥则替换。", "Key saved · leave blank to keep it, or enter a replacement.")
                    : L("保存后不会显示密钥。", "The saved key will not be displayed.")
            )
                .font(.caption).foregroundStyle(NanoTheme.muted)
                .padding(.horizontal, 14).padding(.bottom, 10)
        }

        if isCustom {
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    onDiscover()
                } label: {
                    if discovering {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text(L("正在获取可用模型…", "Fetching available models…"))
                        }
                    } else {
                        Label(L("获取可用模型", "Fetch available models"), systemImage: "arrow.down.circle")
                    }
                }
                .buttonStyle(.crewdenOutlineFull)
                .disabled(discovering)
                if let discoverError {
                    CrewdenFeedbackBanner(error: discoverError)
                }
            }
        }

        ForEach($draft.models, id: \.editorID) { $model in
            let number = (draft.models.firstIndex(where: { $0.editorID == model.editorID }) ?? 0) + 1
            CrewdenSection(L("模型 \(number)", "Model \(number)")) {
                CrewdenFieldRow(label: L("模型 ID", "Model ID"), prompt: L("服务提供的模型 ID", "Upstream model ID"), text: Binding(
                    get: { model.id },
                    set: { model.editID($0, catalog: provider) }
                ), monospaced: true, autocapitalization: .never, autocorrectionDisabled: true)
                if let name = model.name, let old = draft.originals.first(where: { $0.name == name }) {
                    let changed = old.id != model.id.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !old.usage.isEmpty {
                        ModelUsageView(model: old, title: changed ? "\(old.id) → \(model.id)" : L("使用情况", "Usage"))
                    }
                    if changed && draft.usageRevision != nil {
                        Button(L("保留原模型，另加一份", "Keep original and add separately")) {
                            draft.keepOriginalAndTryCopy(model.editorID)
                        }.font(.footnote).padding(12)
                    }
                }
                if let provider, !provider.models.isEmpty {
                    CrewdenDivider()
                    Menu {
                        ForEach(provider.models) { catalogModel in
                            Button(catalogModel.name.map { "\($0) · \(catalogModel.id)" } ?? catalogModel.id) {
                                let rowID = model.editorID
                                let name = model.name
                                model = catalogModel.draft; model.editorID = rowID; model.name = name
                            }
                        }
                    } label: {
                        CrewdenRow(L("从服务商目录选择", "Choose from provider catalog"), symbol: "list.bullet", tone: .brand) {
                            Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                        }
                    }
                    .buttonStyle(.plain)
                }
                CrewdenDivider()
                CrewdenFieldRow(label: L("模型显示名称", "Model display name"), prompt: L("可选，只影响显示", "Optional; changes its label only"), text: Binding(get: { model.display_name ?? "" }, set: { model.display_name = $0 }))
                CrewdenDivider()
                DisclosureGroup(L("模型能力", "Model capabilities")) {
                    VStack(alignment: .leading, spacing: 10) {
                        if draft.source == "deepseek-official" {
                            let id = model.id.trimmingCharacters(in: .whitespacesAndNewlines)
                            OfficialModelCapabilities(
                                native: provider?.models.first { $0.id == id },
                                saved: draft.savedModels.first { $0.id == id },
                                editable: supportsReplyLimit,
                                edit: $model.replyLimitEdit
                            )
                        } else {
                            VStack(alignment: .leading, spacing: 5) {
                                Text(L("上下文窗口", "Context window")).font(.caption.weight(.medium)).foregroundStyle(NanoTheme.muted)
                                TextField(
                                    L("留空使用默认值", "Blank for default"),
                                    text: Binding(
                                        get: { model.context_window.map(String.init) ?? "" },
                                        set: { next in
                                            let digits = next.filter(\.isNumber)
                                            model.context_window = digits.isEmpty ? nil : Int(digits)
                                        }
                                    )
                                )
                                    .keyboardType(.numberPad)
                                    .font(.subheadline)
                                    .padding(.horizontal, 11).padding(.vertical, 8)
                                    .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(NanoTheme.border, lineWidth: 1))
                            }
                            VStack(alignment: .leading, spacing: 5) {
                                Text(L("最大输出 token", "Maximum output tokens")).font(.caption.weight(.medium)).foregroundStyle(NanoTheme.muted)
                                TextField(
                                    L("留空使用默认值", "Blank for default"),
                                    text: Binding(
                                        get: { model.max_tokens.map(String.init) ?? "" },
                                        set: { next in
                                            let digits = next.filter(\.isNumber)
                                            model.max_tokens = digits.isEmpty ? nil : Int(digits)
                                        }
                                    )
                                )
                                    .keyboardType(.numberPad)
                                    .font(.subheadline)
                                    .padding(.horizontal, 11).padding(.vertical, 8)
                                    .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(NanoTheme.border, lineWidth: 1))
                            }
                            Toggle(L("支持图片输入", "Supports image input"), isOn: Binding(get: { model.input?.contains("image") == true }, set: { model.input = $0 ? ["text", "image"] : ["text"] }))
                                .tint(NanoTheme.toggleOn)
                        }
                        if isCustom {
                            Divider()
                            Toggle(L("推理等级", "Reasoning levels"), isOn: Binding(
                                get: { model.reasoningRows != nil },
                                set: { enabled in
                                    model.reasoningTouched = true
                                    model.reasoningRows = enabled ? ModelServiceModel.defaultRows(for: draft.protocolName) : nil
                                }
                            ))
                                .tint(NanoTheme.toggleOn)
                            if let rows = model.reasoningRows {
                                let used = Set(rows.map(\.level))
                                Text(
                                    isGemini
                                        ? L("Gemini API 仅支持 minimal、low、medium、high 四个固定档位。", "Gemini API supports minimal, low, medium, and high with fixed API values.")
                                        : L("API 参数值默认与档位名相同；off 表示关闭思考。", "API value defaults to the level name; off disables reasoning.")
                                )
                                    .font(.caption).foregroundStyle(NanoTheme.muted)
                                ForEach(rows.indices, id: \.self) { rowIndex in
                                    let row = rows[rowIndex]
                                    let choices = (offeredLevels.contains(row.level) ? [] : [row.level]) + offeredLevels.filter { $0 == row.level || !used.contains($0) }
                                    HStack(spacing: 8) {
                                        Menu {
                                            Picker(L("档位", "Level"), selection: Binding(
                                                get: { row.level },
                                                set: { nextLevel in
                                                    model.reasoningTouched = true
                                                    var updated = rows
                                                    let carried = !isGemini && !row.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && row.value != row.level && row.level != "off" && nextLevel != "off"
                                                    updated[rowIndex] = ReasoningEffortRow(level: nextLevel, value: nextLevel == "off" ? "" : (carried ? row.value : nextLevel))
                                                    model.reasoningRows = updated
                                                }
                                            )) {
                                                ForEach(choices, id: \.self) { Text($0).tag($0) }
                                            }
                                        } label: {
                                            HStack(spacing: 4) {
                                                Text(row.level).font(.subheadline.monospaced())
                                                Image(systemName: "chevron.up.chevron.down").font(.caption2)
                                            }
                                            .padding(.horizontal, 10).padding(.vertical, 7)
                                            .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(NanoTheme.border, lineWidth: 1))
                                        }
                                        .buttonStyle(.plain)

                                        TextField(
                                            row.level == "off" ? L("关闭思考", "Turns reasoning off") : row.level,
                                            text: Binding(
                                                get: { row.level == "off" ? "" : row.value },
                                                set: { nextVal in
                                                    model.reasoningTouched = true
                                                    var updated = rows
                                                    updated[rowIndex].value = nextVal
                                                    model.reasoningRows = updated
                                                }
                                            )
                                        )
                                            .disabled(row.level == "off" || isGemini)
                                            .textInputAutocapitalization(.never)
                                            .autocorrectionDisabled()
                                            .font(.subheadline.monospaced())
                                            .padding(.horizontal, 10).padding(.vertical, 7)
                                            .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(NanoTheme.border, lineWidth: 1))

                                        Button(role: .destructive) {
                                            model.reasoningTouched = true
                                            var updated = rows
                                            updated.remove(at: rowIndex)
                                            model.reasoningRows = updated
                                        } label: {
                                            Image(systemName: "trash").font(.caption)
                                        }
                                        .buttonStyle(.plain)
                                        .foregroundStyle(.red)
                                    }
                                }
                                if let err = model.reasoningValidationError(protocolName: draft.protocolName) {
                                    Text(err).font(.caption).foregroundStyle(.red)
                                }
                                if let nextLevel = offeredLevels.first(where: { !used.contains($0) }) {
                                    Button {
                                        model.reasoningTouched = true
                                        var updated = rows
                                        updated.append(ReasoningEffortRow(level: nextLevel, value: nextLevel == "off" ? "" : nextLevel))
                                        model.reasoningRows = updated
                                    } label: {
                                        Label(L("添加档位", "Add level"), systemImage: "plus")
                                            .font(.caption.weight(.medium))
                                    }
                                    .buttonStyle(.plain)
                                    .foregroundStyle(NanoTheme.accent)
                                }
                            }
                        } else if !model.id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            Divider()
                            let effective = draft.reasoningModel(for: model)
                            Text(effective.reasoningSummary).fixedSize(horizontal: false, vertical: true)
                            if effective.reasoning?.kind == "selectable" {
                                Text(modelReasoningHint).font(.caption).foregroundStyle(NanoTheme.muted)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                    .padding(.top, 8)
                }
                .font(.subheadline.weight(.medium))
                .padding(.horizontal, 14).padding(.vertical, 10)

                CrewdenDivider()
                Button(L("移除此模型", "Remove this model"), role: .destructive) {
                    draft.models.removeAll { $0.editorID == model.editorID }
                }
                .buttonStyle(.crewdenDestructiveFull)
                .padding(14)
            }
        }

        Button {
            draft.models.append(.init(id: "", input: ["text"]))
        } label: {
            Label(L("添加模型", "Add model"), systemImage: "plus.circle")
        }
        .buttonStyle(.crewdenSecondaryFull)

        if draft.allowsURLOverride {
            CrewdenSection {
                DisclosureGroup(L("高级设置", "Advanced settings")) {
                    CrewdenFieldRow(label: L("API 地址覆盖", "API URL override"), prompt: L("留空使用服务商默认地址", "Blank for provider default"), text: $draft.base_url, monospaced: true, autocapitalization: .never, autocorrectionDisabled: true, keyboardType: .URL)
                        .padding(.top, 6)
                }
                .font(.subheadline.weight(.medium))
                .padding(.horizontal, 14).padding(.vertical, 10)
            }
        }
    }
}

private struct ModelServiceComparison: View {
    let title: String
    let draft: ModelServiceDraft
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title).font(.subheadline.bold())
            Text(draft.display_name.isEmpty ? L("未命名服务", "Unnamed service") : draft.display_name)
            Text(draft.base_url.isEmpty ? L("服务商默认地址", "Provider default URL") : draft.base_url)
            Text(modelServiceProtocolName(draft.protocolName))
            ForEach(draft.models.indices, id: \.self) { index in
                let model = draft.models[index]
                Text((model.display_name.map { "\($0) · " } ?? "") + (model.id.isEmpty ? L("未填写模型 ID", "No model ID") : model.id))
            }
            Text(!draft.api_key.isEmpty ? L("密钥：已输入新密钥，不显示内容", "Key: replacement entered; hidden") : draft.credential_stored ? L("密钥：已保存", "Key: saved") : L("密钥：未保存", "Key: not saved"))
                .font(.caption).foregroundStyle(.secondary)
        }.font(.footnote).textSelection(.enabled).fixedSize(horizontal: false, vertical: true).padding(.vertical, 5)
    }
}

private struct ModelDiscoverySheet: View {
    let candidates: [DiscoveredModel]
    let existingModels: [ModelServiceModel]
    let onConfirm: (Set<String>) -> Void
    let onCancel: () -> Void
    @State private var query = ""
    @State private var selected: Set<String> = []

    init(
        candidates: [DiscoveredModel],
        existingModels: [ModelServiceModel],
        onConfirm: @escaping (Set<String>) -> Void,
        onCancel: @escaping () -> Void
    ) {
        self.candidates = candidates
        self.existingModels = existingModels
        self.onConfirm = onConfirm
        self.onCancel = onCancel
        let existingIDs = Set(existingModels.map { $0.id.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })
        _selected = State(initialValue: Set(candidates.map(\.id).filter { existingIDs.contains($0) }))
    }

    private var visible: [DiscoveredModel] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !trimmed.isEmpty else { return candidates }
        return candidates.filter {
            $0.id.lowercased().contains(trimmed) || ($0.name?.lowercased().contains(trimmed) ?? false)
        }
    }

    private var preservedManualCount: Int {
        let candidateIDs = Set(candidates.map(\.id))
        return existingModels.filter {
            let trimmed = $0.id.trimmingCharacters(in: .whitespacesAndNewlines)
            return !trimmed.isEmpty && !candidateIDs.contains(trimmed)
        }.count
    }

    private var allVisibleSelected: Bool {
        !visible.isEmpty && visible.allSatisfy { selected.contains($0.id) }
    }

    private var resultingCount: Int { preservedManualCount + selected.count }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    if visible.isEmpty {
                        Text(L("没有匹配的模型。", "No matching models.")).foregroundStyle(NanoTheme.muted)
                    } else {
                        ForEach(visible) { candidate in
                            Button {
                                if selected.contains(candidate.id) { selected.remove(candidate.id) }
                                else { selected.insert(candidate.id) }
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(candidate.id).font(.subheadline.monospaced()).foregroundStyle(.primary)
                                        if let name = candidate.name, name != candidate.id {
                                            Text(name).font(.caption).foregroundStyle(NanoTheme.muted)
                                        }
                                    }
                                    Spacer()
                                    if selected.contains(candidate.id) {
                                        Image(systemName: "checkmark").foregroundStyle(NanoTheme.accent)
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                } header: {
                    HStack {
                        Text(L("勾选要加入的模型（不在列表中的手填模型会保留）", "Select models to include (unlisted hand-entered models are kept)"))
                        Spacer()
                        Button(allVisibleSelected ? L("取消全选", "Deselect shown") : L("全选当前", "Select shown")) {
                            if allVisibleSelected {
                                for item in visible { selected.remove(item.id) }
                            } else {
                                for item in visible { selected.insert(item.id) }
                            }
                        }
                        .font(.caption.weight(.medium))
                        .disabled(visible.isEmpty)
                    }
                }
            }
            .searchable(text: $query, prompt: L("搜索模型 ID 或名称", "Search model ID or name"))
            .navigationTitle(L("选择可用模型", "Choose available models"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L("取消", "Cancel")) { onCancel() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(L("更新列表", "Update list")) { onConfirm(selected) }
                        .disabled(resultingCount == 0)
                }
            }
        }
    }
}

private func modelServiceProtocolName(_ value: String?) -> String {
    switch value {
    case "openai-completions": return "OpenAI Chat Completions"
    case "openai-responses": return "OpenAI Responses"
    case "anthropic-messages": return "Anthropic Messages"
    case "google-generative-ai": return "Gemini API"
    default: return value ?? L("服务商默认协议", "Provider default protocol")
    }
}

private struct ModelUsageView: View {
    let model: ModelServiceModel
    let title: String

    var body: some View {
        let count = Set(model.usage.map(\.agent_id).filter { !$0.isEmpty }).count
        DisclosureGroup {
            ForEach(Array(model.usage.enumerated()), id: \.offset) { _, item in
                Text(item.agent_id.isEmpty ? item.roleLabel : item.display_name + " · " + item.roleLabel)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        } label: {
            Text(title + (count > 0 ? L(" · \(count) 位助手", " · \(count) assistants") : " · " + model.usage.map(\.roleLabel).joined(separator: " / ")))
                .fontWeight(.medium)
        }
        .font(.footnote).padding(14)
    }
}

/// Keep the chooser mounted while editing the computer's independent configuration.
struct ModelSetupLink: View {
    enum Purpose: String {
        case primary, fallback, worker, approval, builtIn
        var title: String {
            switch self {
            case .primary: L("用作主模型", "Use as primary")
            case .fallback: L("添加到备用", "Add fallback")
            case .worker: L("允许此模型", "Allow model")
            case .approval: L("用作审核模型", "Use for review")
            case .builtIn: L("配置内置引擎", "Configure built-in engine")
            }
        }
    }
    let client: IMClient
    let nodeID: String
    var nodeName: String?
    let purpose: Purpose
    var onVerified: ((String) -> Void)? = nil
    var selectEnabled = true
    let returned: (String, String?) async -> Void
    @State private var presented = false
    @State private var chosen: String?

    var body: some View {
        Button {
            chosen = nil
            presented = true
        } label: {
            Label(purpose == .builtIn ? purpose.title : L("添加或管理模型", "Add or manage models"), systemImage: "plus.circle")
                .font(.subheadline.weight(.medium)).foregroundStyle(NanoTheme.accent)
                .frame(minHeight: 40)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("setup." + purpose.rawValue)
        .sheet(isPresented: $presented, onDismiss: {
            let name = chosen
            Task { await returned(nodeID, name) }
        }) {
            NavigationStack {
                ModelServicesView(client: client, nodeID: nodeID, nodeName: nodeName, onVerified: onVerified,
                                  purpose: purpose, onUse: selectEnabled ? { chosen = $0 } : nil)
            }
        }
    }
}
