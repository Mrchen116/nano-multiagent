import SwiftUI

/// Native iOS screen for online node-level background execution engines and tool approval model (feat-850).
struct NodeRuntimeSettingsView: View {
    let client: IMClient
    let node: SettingsNode
    let canManage: Bool

    @State private var capabilities: AgentCapabilities?
    @State private var draft = NodeRuntimeSettingsDraft()
    @State private var baseline = NodeRuntimeSettingsDraft()
    @State private var loading = false
    @State private var saving = false
    @State private var refreshing = false
    @State private var error: String?
    @State private var success: String?
    @State private var pendingModeEscalation: PendingNodeModeEscalation? = nil

    private struct PendingNodeModeEscalation: Identifiable {
        let runtime: String
        let runtimeName: String
        let modeID: String
        let option: RuntimeModeOption
        var id: String { "\(runtime)::\(modeID)" }
    }

    private var dirty: Bool { capabilities != nil && draft != baseline }
    private var updateBlocked: Bool {
        node.update?.operation?.switching == true || node.update?.operation?.relay_gated == true
    }
    private var editable: Bool { canManage && node.status == "online" && !updateBlocked }

    var body: some View {
        CrewdenFormPage {
            CrewdenFeedbackBanner(error: error, notice: success)

            if !editable {
                CrewdenSection {
                    CrewdenRow(
                        node.status != "online" ? L("节点当前离线", "Node offline") : L("暂不可编辑", "Editing unavailable"),
                        subtitle: node.status != "online"
                            ? L("恢复在线后可查看或修改后台执行引擎与安全审核模型。", "Reconnect to view or edit execution engines and safety review model.")
                            : updateBlocked
                                ? L("节点正在升级切换或恢复中，完成后可修改后台执行引擎与安全审核模型。", "Node is updating or recovering. Wait until ready to edit these settings.")
                                : L("暂时无法编辑此节点的运行设置，请刷新状态后重试。", "Unable to edit this node's runtime settings right now. Refresh status and try again."),
                        symbol: node.status != "online" ? "wifi.slash" : "clock",
                        tone: .warm
                    )
                    CrewdenDivider()
                    Button(L("重新检查", "Retry")) {
                        Task { await load() }
                    }
                    .buttonStyle(.crewdenSecondaryFull)
                    .disabled(loading)
                    .padding(14)
                }
            } else if loading && capabilities == nil {
                CrewdenLoadingCard(title: L("正在读取节点执行引擎与模型…", "Loading node execution engines and models…"))
            } else if let capabilities {
                let catalog = capabilities.worker_runtimes ?? []
                let models = capabilities.models

                CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(L("修改后免重启即时生效，不会中断正在运行的助手与任务。", "Changes apply live without restarting the node or interrupting running tasks."))
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                        Button {
                            Task { await refreshWorkers() }
                        } label: {
                            HStack(spacing: 6) {
                                if refreshing { ProgressView().controlSize(.mini).tint(NanoTheme.accent) }
                                Text(refreshing ? L("正在刷新模型…", "Refreshing models…") : L("刷新节点可用模型", "Refresh available models"))
                            }
                        }
                        .buttonStyle(.crewdenSecondaryFull)
                        .disabled(saving || refreshing)
                    }
                }

                let orderedRuntimes = WorkerRuntimeOrder.ordered(WorkerRuntimeOrder.all + catalog.map(\.runtime))
                CrewdenSection(L("节点开放的后台执行引擎", "Enabled background execution engines")) {
                    ForEach(Array(orderedRuntimes.enumerated()), id: \.element) { index, rt in
                        if index > 0 { CrewdenDivider() }
                        let entry = catalog.first(where: { $0.runtime == rt })
                        let isCustom = WorkerRuntimeOrder.isCustomAcp(rt)
                        let available = rt == "dsh" ? true : (entry?.available ?? false)
                        let status = entry?.model_probe_status ?? (rt == "dsh" ? "ready" : "unprobed")
                        let count = rt == "dsh" ? max(entry?.models.count ?? 0, models.count) : (entry?.models.count ?? 0)
                        let defModel = rt == "dsh" ? (capabilities.platform_default_model ?? entry?.default_model) : entry?.default_model
                        let shownDefault = defModel.flatMap { $0 == "default" ? nil : $0 }
                        let detailLine = !available
                            ? (isCustom && !(entry?.detail.isEmpty ?? true) ? entry!.detail : L("该节点尚未检测到此引擎 CLI", "CLI not detected on this node yet"))
                            : (status == "ready" || status == "cached")
                                ? L("已发现 \(count) 个模型", "\(count) models discovered") + (shownDefault.map { L(" · 默认 \($0)", " · default \($0)") } ?? "")
                                : status == "unavailable"
                                    ? (isCustom && !(entry?.detail.isEmpty ?? true) ? entry!.detail : L("暂无法列出模型（可使用默认模型或稍后刷新）", "Unable to list models right now (use CLI default or refresh later)"))
                                    : L("暂未探测模型列表（点击上方刷新模型）", "Models not probed yet (tap Refresh above)")

                        Toggle(isOn: Binding(
                            get: { draft.worker_runtimes.contains(rt) },
                            set: { on in
                                success = nil; error = nil
                                if on {
                                    if !draft.worker_runtimes.contains(rt) {
                                        draft.worker_runtimes = WorkerRuntimeOrder.ordered(draft.worker_runtimes + [rt])
                                    }
                                } else {
                                    draft.worker_runtimes.removeAll { $0 == rt }
                                }
                            }
                        )) {
                            HStack(alignment: .top, spacing: 10) {
                                CrewdenIconBadge(symbol: rt == "dsh" ? "sparkles" : "terminal", tone: available ? .brand : .neutral)
                                    .padding(.top, 1)
                                VStack(alignment: .leading, spacing: 3) {
                                    HStack(spacing: 6) {
                                        Text(WorkerRuntimeOrder.displayName(rt, catalog: catalog)).font(.subheadline.weight(.semibold))
                                        CrewdenStatusPill(text: available ? L("可用", "Ready") : (isCustom ? L("不可用", "Unavailable") : L("未安装", "Not installed")), tone: available ? .success : .warm)
                                    }
                                    Text(detailLine)
                                        .font(.caption)
                                        .foregroundStyle(NanoTheme.muted)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        }
                        .tint(NanoTheme.toggleOn)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .disabled(saving)

                        let modeOptions = RuntimeModeCatalog.options(for: rt, catalogItem: entry)
                        if available && (!modeOptions.isEmpty || rt == "dsh") {
                            let hasLocalOverride = draft.runtime_default_modes.keys.contains(rt)
                            let storedNodeMode: String? = hasLocalOverride ? (draft.runtime_default_modes[rt] ?? nil) : entry?.default_mode
                            let effectiveDefaultID = storedNodeMode ?? RuntimeModeCatalog.effectiveDefaultMode(for: rt, catalogItem: entry)
                            let effectiveOpt = RuntimeModeCatalog.resolveOption(runtime: rt, modeID: effectiveDefaultID, catalogItem: entry)
                            let currentRisk = effectiveOpt?.risk_tier ?? RuntimeModeCatalog.inferRiskTier(effectiveDefaultID ?? "")
                            let effectiveLabel = effectiveOpt?.displayLabel ?? L("引擎默认", "Engine default")
                            HStack {
                                Text(L("默认权限模式", "Default permission mode"))
                                    .font(.caption)
                                    .foregroundStyle(NanoTheme.muted)
                                Spacer()
                                Menu {
                                    Picker(L("默认权限模式", "Default permission mode"), selection: Binding<String>(
                                        get: { storedNodeMode ?? "" },
                                        set: { next in
                                            success = nil; error = nil
                                            let nextOpt = RuntimeModeCatalog.resolveOption(runtime: rt, modeID: next.isEmpty ? nil : next, catalogItem: entry)
                                            let nextRisk = nextOpt?.risk_tier ?? RuntimeModeCatalog.inferRiskTier(next)
                                            if !next.isEmpty && nextRisk == "elevated" && currentRisk != "elevated", let nextOpt {
                                                let rtName = WorkerRuntimeOrder.displayName(rt, catalog: capabilities.worker_runtimes)
                                                pendingModeEscalation = PendingNodeModeEscalation(runtime: rt, runtimeName: rtName, modeID: next, option: nextOpt)
                                            } else {
                                                draft.runtime_default_modes[rt] = next.isEmpty ? nil : next
                                            }
                                        }
                                    )) {
                                        Text(L("跟随引擎默认", "Follow engine default")).tag("")
                                        ForEach(modeOptions) { opt in
                                            Text(opt.displayLabel).tag(opt.id)
                                        }
                                    }
                                } label: {
                                    HStack(spacing: 4) {
                                        Text(effectiveLabel)
                                            .font(.caption.weight(.medium))
                                            .foregroundStyle(NanoTheme.accent)
                                        Image(systemName: "chevron.up.chevron.down")
                                            .font(.caption2)
                                            .foregroundStyle(NanoTheme.accent)
                                    }
                                }
                                .disabled(saving)
                            }
                            .padding(.horizontal, 14)
                            .padding(.bottom, 10)
                        }
                    }

                    if let validationError = draft.validationError {
                        CrewdenDivider()
                        Text(validationError).font(.caption).foregroundStyle(.red).padding(14)
                    }
                }

                let approvalModelLabel: String = {
                    if draft.tool_approval_model.isEmpty {
                        if let defaultModel = capabilities.platform_default_model, !defaultModel.isEmpty {
                            let label = models.first(where: { $0.name == defaultModel })?.displayLabel ?? defaultModel
                            return L("自动跟随节点默认模型（\(label)）", "Auto follow node default (\(label))")
                        }
                        return L("自动跟随节点默认模型", "Auto follow node default")
                    }
                    return models.first(where: { $0.name == draft.tool_approval_model })?.displayLabel ?? draft.tool_approval_model
                }()

                CrewdenSection(
                    L("安全审核模型", "Safety review model"),
                    footer: L("用于对外协作时的隐私与安全复查以及电脑操作审核；默认自动跟随节点默认模型，也可指定轻量专用模型。", "Used for AI privacy and safety checks during team collaboration and computer actions. Defaults to this node's default model or a dedicated lightweight model.")
                ) {
                    if models.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            CrewdenRow(
                                L("尚未开启 AI 安全把关（未配模型 API）", "AI safety review is off (no model API)"),
                                subtitle: L("如果主要自己使用外部助手，可以不配模型 API；需要和同事协作，或在操作电脑前多一层 AI 把关时，添一个轻量模型 API 即可自动开启。", "Optional for solo external-assistant use. Add a lightweight model API anytime when collaborating with teammates or wanting extra AI checks before computer actions."),
                                symbol: "exclamationmark.shield",
                                tone: .warm
                            )
                            NavigationLink {
                                ModelServicesView(client: client, nodeID: node.node_id, nodeName: node.name)
                            } label: {
                                Text(L("前往模型设置添加模型 API", "Add model API under Models"))
                                    .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.crewdenSecondaryFull)
                            .padding(.horizontal, 14)
                            .padding(.bottom, 12)
                        }
                    } else {
                        Menu {
                            Picker(L("当前模型", "Model"), selection: Binding(
                                get: { draft.tool_approval_model },
                                set: { nextVal in
                                    success = nil; error = nil
                                    draft.tool_approval_model = nextVal
                                }
                            )) {
                                Text(L("自动跟随节点默认模型（默认）", "Auto follow node default (default)")).tag("")
                                if !draft.tool_approval_model.isEmpty && !models.contains(where: { $0.name == draft.tool_approval_model }) {
                                    Text(draft.tool_approval_model).tag(draft.tool_approval_model)
                                }
                                ForEach(models) { model in
                                    Text(model.displayLabel).tag(model.name)
                                }
                            }
                        } label: {
                            CrewdenRow(L("安全审核模型", "Safety review model"), subtitle: approvalModelLabel, symbol: "checkmark.shield", tone: .brand) {
                                Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                            }
                        }
                        .buttonStyle(.plain)
                        .disabled(saving)
                    }
                }
            } else {
                Button(L("重试加载", "Retry")) {
                    Task { await load() }
                }
                .buttonStyle(.crewdenSecondaryFull)
            }
        } footer: {
            CrewdenSaveBar(
                dirty: editable && dirty,
                canSave: draft.validationError == nil,
                busy: saving,
                onDiscard: {
                    draft = baseline
                    error = nil
                    success = nil
                },
                onSave: { Task { await save() } }
            )
        }
        .navigationTitle(L("后台执行引擎与安全审核模型", "Engines & safety review model"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .nanoUnsavedChanges(dirty)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(saving ? L("保存中…", "Saving…") : L("保存", "Save")) {
                    Task { await save() }
                }
                .fontWeight(.semibold)
                .disabled(!editable || !dirty || draft.validationError != nil || saving)
            }
        }
        .task(id: "\(node.node_id):\(editable)") {
            if editable { await load() }
        }
        .alert(
            L("确认设为高权限默认模式", "Confirm elevated default mode"),
            isPresented: Binding(
                get: { pendingModeEscalation != nil },
                set: { if !$0 { pendingModeEscalation = nil } }
            ),
            presenting: pendingModeEscalation
        ) { target in
            Button(L("取消", "Cancel"), role: .cancel) { pendingModeEscalation = nil }
            Button(L("确认切换", "Switch mode")) {
                draft.runtime_default_modes[target.runtime] = target.modeID
                pendingModeEscalation = nil
            }
        } message: { target in
            Text(
                L(
                    "即将把此电脑「\(target.runtimeName)」的默认权限模式设为「\(target.option.displayLabel)」，所有跟随电脑默认的该引擎助手都会受影响；PA 入站/出站审核与产品安全红线仍独立生效。",
                    "Setting \"\(target.runtimeName)\" default permission mode to \"\(target.option.displayLabel)\" affects all inheriting assistants on this computer. PA review and product safety redlines remain independent."
                )
            )
        }
    }

    @MainActor private func load() async {
        loading = true; error = nil; defer { loading = false }
        let wasDirty = dirty
        do {
            let caps = try await client.nodeCapabilities(nodeID: node.node_id)
            capabilities = caps
            let enabled = (caps.worker_runtimes ?? []).filter(\.enabled).map(\.runtime)
            let initial = NodeRuntimeSettingsDraft(
                worker_runtimes: enabled.isEmpty ? ["dsh"] : WorkerRuntimeOrder.ordered(enabled),
                tool_approval_model: caps.tool_approval_model ?? "",
                runtime_default_modes: [:]
            )
            baseline = initial
            if !wasDirty { draft = initial }
        } catch {
            self.error = settingsError(error)
        }
    }

    @MainActor private func refreshWorkers() async {
        refreshing = true; error = nil; defer { refreshing = false }
        do {
            let res = try await client.refreshNodeWorkers(nodeID: node.node_id)
            capabilities?.worker_runtimes = res.worker_runtimes
            success = L("已刷新节点可用模型。", "Refreshed available models.")
        } catch {
            self.error = settingsError(error)
        }
    }

    @MainActor private func save() async {
        guard draft.validationError == nil else { return }
        saving = true; error = nil; success = nil; defer { saving = false }
        do {
            let res = try await client.updateNodeRuntimeSettings(nodeID: node.node_id, draft: draft)
            capabilities?.worker_runtimes = res.worker_runtimes
            capabilities?.tool_approval_model = res.tool_approval_model
            capabilities?.guardrail = res.guardrail
            let enabled = res.worker_runtimes.filter(\.enabled).map(\.runtime)
            let committed = NodeRuntimeSettingsDraft(
                worker_runtimes: enabled.isEmpty ? draft.worker_runtimes : WorkerRuntimeOrder.ordered(enabled),
                tool_approval_model: res.tool_approval_model ?? "",
                runtime_default_modes: [:]
            )
            baseline = committed
            draft = committed
            success = L("已免重启热更新生效。", "Saved and applied without restart.")
        } catch {
            self.error = settingsError(error)
        }
    }
}
