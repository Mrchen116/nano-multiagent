import SwiftUI

extension AgentWorkerPolicy {
    /// Include the selected models, since two policies can enable the same engines but allow different models.
    func reviewSummary(catalog: [WorkerRuntimeCatalogItem]?) -> String {
        allowed_runtimes.map { runtime in
            let entry = catalog?.first { $0.runtime == runtime }
            func modelName(_ id: String) -> String { entry?.models.first { $0.id == id }?.display_name ?? id }
            var parts = [WorkerRuntimeOrder.displayName(runtime, catalog: catalog)]
            if runtime == default_runtime { parts.append(L("首选", "Preferred")) }
            if let policy = runtime_models?[runtime] {
                if let model = policy.default_model { parts.append(L("默认模型 ", "Default model ") + modelName(model)) }
                if let effort = policy.reasoning_effort { parts.append(L("推理强度 ", "Effort ") + reasoningLevelLabel(effort)) }
                if let allowed = policy.allowed_models { parts.append(L("允许的模型 ", "Allowed models ") + allowed.map(modelName).joined(separator: ", ")) }
            }
            return parts.joined(separator: " · ")
        }.joined(separator: "\n")
    }
}

/// Progressive-disclosure summary row for Global/PA background execution engines & models (feat-845).
struct AgentWorkerPolicySection: View {
    @Binding var draft: AgentDraft
    let capabilities: AgentCapabilities?
    var client: IMClient? = nil
    var nodeID: String? = nil
    var personal = false
    var serverRevokedRuntimes: [String] = []
    var disabled = false
    var embeddedInCard = false
    var dirty = false
    var canSave = false
    var busy = false
    var error: String? = nil
    var saved = false
    var scopeWidenMessage = ""
    var switchFeedback: RuntimeFeedback? = nil
    var onDiscard: (() -> Void)? = nil
    var onSave: ((Bool) async -> AgentConfigSaveOutcome)? = nil
    var onWorkersRefreshed: (([WorkerRuntimeCatalogItem]) -> Void)? = nil

    private var summary: String {
        let catalog = capabilities?.worker_runtimes
        guard let policy = draft.effectiveWorkerPolicy(catalog: catalog) else {
            return catalog == nil
                ? L("节点尚未上报后台引擎", "Background engines not reported by node")
                : L("没有兼容的后台引擎", "No compatible background engines")
        }
        let count = policy.allowed_runtimes.count
        return L("默认：", "Default: ") + WorkerRuntimeOrder.displayName(policy.default_runtime, catalog: catalog)
            + " · " + L("已选择 \(count) 个引擎", "\(count) selected")
    }

    private var revokedRuntimes: [String] {
        draft.revokedWorkerRuntimes(capabilities: capabilities, serverRevoked: serverRevokedRuntimes)
    }

    var body: some View {
        if draft.work_mode != "single_thread" || personal {
            if embeddedInCard {
                rowContent
            } else {
                CrewdenSection(L("后台执行引擎与模型", "Background execution engines & models")) {
                    rowContent
                }
            }
        }
    }

    @ViewBuilder
    private var rowContent: some View {
        NavigationLink {
            AgentWorkerPolicyDetailView(
                draft: $draft,
                capabilities: capabilities,
                client: client,
                nodeID: nodeID,
                personal: personal,
                serverRevokedRuntimes: serverRevokedRuntimes,
                disabled: disabled,
                dirty: dirty,
                canSave: canSave,
                busy: busy,
                error: error,
                saved: saved,
                scopeWidenMessage: scopeWidenMessage,
                switchFeedback: switchFeedback,
                onDiscard: onDiscard,
                onSave: onSave,
                onWorkersRefreshed: onWorkersRefreshed
            )
        } label: {
            CrewdenNavRow(
                title: embeddedInCard
                    ? L("后台执行引擎与模型", "Background engines & models")
                    : (draft.worker_policy == nil ? L("跟随节点默认", "Inheriting node defaults") : L("已自定义", "Customized")),
                subtitle: summary,
                detail: !revokedRuntimes.isEmpty
                    ? L("\(revokedRuntimes.count) 项已失效", "\(revokedRuntimes.count) unavailable")
                    : (draft.worker_policy == nil ? L("跟随节点", "Node default") : L("已自定义", "Custom")),
                detailColor: !revokedRuntimes.isEmpty ? .orange : (draft.worker_policy == nil ? NanoTheme.muted : NanoTheme.accent),
                symbol: "cpu",
                tone: !revokedRuntimes.isEmpty ? .warm : .neutral
            )
        }
        .buttonStyle(.plain)

        Text(L("助手可以把写代码、运行命令等任务交给后台引擎。这些任务通常消耗较多 Token，请按偏好和套餐额度选择。", "Background engines can write code and run commands. These tasks often use more tokens, so consider your preferences and plan limits."))
            .font(.caption).foregroundStyle(NanoTheme.muted)
            .padding(.horizontal, 14).padding(.bottom, 10)

        if let validationError = draft.workerPolicyValidationError(capabilities: capabilities, personal: personal, serverRevoked: serverRevokedRuntimes) {
            Text(validationError)
                .font(.caption)
                .foregroundStyle(.red)
                .padding(.horizontal, 14)
                .padding(.bottom, 10)
        }
    }
}

/// Level 1 native SwiftUI screen: allowed engine subset, default engine, revoked cleanup, and model refresh.
struct AgentWorkerPolicyDetailView: View {
    @Binding var draft: AgentDraft
    let capabilities: AgentCapabilities?
    var client: IMClient? = nil
    var nodeID: String? = nil
    var personal = false
    var serverRevokedRuntimes: [String] = []
    var disabled = false
    var dirty = false
    var canSave = false
    var busy = false
    var error: String? = nil
    var saved = false
    var scopeWidenMessage = ""
    var switchFeedback: RuntimeFeedback? = nil
    var onDiscard: (() -> Void)? = nil
    var onSave: ((Bool) async -> AgentConfigSaveOutcome)? = nil
    var onWorkersRefreshed: (([WorkerRuntimeCatalogItem]) -> Void)? = nil

    @Environment(\.dismiss) private var dismiss
    @State private var localCatalog: [WorkerRuntimeCatalogItem]? = nil
    @State private var refreshing = false
    @State private var refreshError: String? = nil
    @State private var confirmScopeWiden = false

    private var catalog: [WorkerRuntimeCatalogItem] {
        localCatalog ?? capabilities?.worker_runtimes ?? []
    }

    private var currentCapabilities: AgentCapabilities? {
        var current = capabilities
        if let localCatalog { current?.worker_runtimes = localCatalog }
        return current
    }

    private var visibleRuntimes: [String] {
        WorkerRuntimeOrder.ordered(draft.compatibleWorkers(catalog) + (draft.worker_policy?.allowed_runtimes ?? []))
    }

    private var revokedRuntimes: [String] {
        draft.revokedWorkerRuntimes(capabilities: currentCapabilities, serverRevoked: serverRevokedRuntimes)
    }

    private var effectivePolicy: AgentWorkerPolicy? {
        draft.effectiveWorkerPolicy(catalog: catalog)
    }

    private var effectiveAllowed: [String] {
        effectivePolicy?.allowed_runtimes ?? []
    }

    var body: some View {
        CrewdenFormPage {
            CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                VStack(alignment: .leading, spacing: 10) {
                    Text(
                        draft.worker_policy == nil
                        ? L("当前自动跟随节点开放的兼容引擎与默认模型；调整下方任意项后将切换为自定义子集。", "Automatically inherits compatible engines enabled on this node; edit any item below to customize.")
                        : L("当前已锁定为下方勾选的引擎子集；可随时恢复跟随节点默认。", "Locked to the selected engines below; you can reset to node defaults anytime.")
                    )
                    .font(.caption)
                    .foregroundStyle(NanoTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)

                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) {
                            workerHeaderButtons
                        }
                        VStack(alignment: .leading, spacing: 8) {
                            workerHeaderButtons
                        }
                    }
                }
            }

            CrewdenFeedbackBanner(error: refreshError)

            if !revokedRuntimes.isEmpty {
                CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(L("已停用或不兼容：\(revokedRuntimes.map { WorkerRuntimeOrder.displayName($0, catalog: catalog) }.joined(separator: "、"))。请保留至少一个兼容引擎，移除失效项或恢复跟随节点默认。", "Disabled or incompatible: \(revokedRuntimes.map { WorkerRuntimeOrder.displayName($0, catalog: catalog) }.joined(separator: ", ")). Keep a compatible engine and remove invalid entries, or reset to node defaults."))
                            .font(.caption)
                            .foregroundStyle(.orange)
                            .fixedSize(horizontal: false, vertical: true)
                        Button(L("移除失效引擎", "Remove invalid engines")) {
                            removeRevoked()
                        }
                        .buttonStyle(.crewdenDestructive)
                        .disabled(disabled || revokedRuntimes.count == effectiveAllowed.count)
                    }
                }
            }

            CrewdenSection(L("可用引擎", "Available engines")) {
                ForEach(Array(visibleRuntimes.enumerated()), id: \.element) { index, rt in
                    if index > 0 { CrewdenDivider() }
                    let entry = catalog.first(where: { $0.runtime == rt })
                    let isRevoked = revokedRuntimes.contains(rt)
                    let isChecked = effectiveAllowed.contains(rt)
                    let isDefault = isChecked && effectivePolicy?.default_runtime == rt

                    VStack(alignment: .leading, spacing: 6) {
                        CrewdenToggleRow(
                            title: WorkerRuntimeOrder.displayName(rt, catalog: catalog),
                            subtitle: statusLine(runtime: rt, entry: entry, isRevoked: isRevoked),
                            symbol: rt == "dsh" ? "sparkles" : "terminal",
                            tone: isRevoked ? .warm : (isDefault ? .brand : .neutral),
                            isOn: Binding(
                                get: { isChecked },
                                set: { _ in toggleRuntime(rt) }
                            )
                        )
                        .disabled(disabled || (isChecked && effectiveAllowed.count <= 1))

                        if isChecked && !isRevoked {
                            HStack(spacing: 8) {
                                if isDefault {
                                    CrewdenStatusPill(text: L("当前默认引擎", "Default engine"), tone: .brand)
                                } else {
                                    Button(L("设为默认", "Set as default")) {
                                        setDefaultRuntime(rt)
                                    }
                                    .buttonStyle(CrewdenButtonStyle(.compactChip))
                                    .disabled(disabled || effectiveAllowed.count <= 1)
                                }

                                Spacer()

                                NavigationLink {
                                    AgentWorkerRuntimeModelsView(
                                        runtime: rt,
                                        client: client,
                                        nodeID: nodeID,
                                        entry: entry,
                                        dshModels: capabilities?.models ?? [],
                                        platformDefaultModel: capabilities?.platform_default_model,
                                        draft: $draft,
                                        catalog: catalog,
                                        disabled: disabled,
                                        refreshing: refreshing,
                                        refreshError: refreshError,
                                        dirty: dirty,
                                        canSave: canSave,
                                        busy: busy,
                                        error: error,
                                        saved: saved,
                                        scopeWidenMessage: scopeWidenMessage,
                                        switchFeedback: switchFeedback,
                                        onDiscard: onDiscard,
                                        onSave: onSave,
                                        onRefreshWorkers: (client != nil && !(nodeID ?? "").isEmpty)
                                            ? { await refreshWorkers(client: client!, nodeID: nodeID!) }
                                            : nil
                                    )
                                } label: {
                                    HStack(spacing: 4) {
                                        Text(draft.worker_policy?.runtime_models?[rt] != nil ? L("模型 · 已自定义", "Models · Custom") : L("模型设置", "Models"))
                                        Image(systemName: "chevron.right").font(.caption2.weight(.semibold))
                                    }
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(NanoTheme.accent)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 6)
                                    .background(NanoTheme.softAccent, in: Capsule())
                                }
                                .buttonStyle(.plain)
                            }
                            .padding(.horizontal, 14)
                            .padding(.bottom, 10)
                        }
                    }
                }
            }

            if let error = draft.workerPolicyValidationError(capabilities: currentCapabilities, personal: personal, serverRevoked: serverRevokedRuntimes) {
                CrewdenFeedbackBanner(error: error)
            }
            if let error {
                CrewdenFeedbackBanner(error: error)
            }
            if saved {
                CrewdenFeedbackBanner(notice: L("已保存配置", "Configuration saved"))
            }
        } footer: {
            if let onDiscard, let onSave {
                switchFeedback?.padding(.horizontal, 16).padding(.vertical, 8)
                CrewdenSaveBar(dirty: dirty, canSave: canSave, busy: busy, onDiscard: onDiscard) {
                    Task { await triggerSave(onSave, confirmed: false) }
                }
            }
        }
        .confirmationDialog(L("确认放宽协作范围？", "Confirm widening collaboration scope?"), isPresented: $confirmScopeWiden, titleVisibility: .visible) {
            if let onSave {
                Button(L("确认放宽并保存", "Confirm and save")) {
                    Task { await triggerSave(onSave, confirmed: true) }
                }
            }
        } message: {
            Text(scopeWidenMessage)
        }
        .navigationTitle(L("后台执行引擎", "Background engines"))
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder
    private var workerHeaderButtons: some View {
        if draft.worker_policy != nil {
            Button(L("恢复跟随节点默认", "Reset to node defaults")) {
                draft.worker_policy = nil
            }
            .buttonStyle(.crewdenOutline)
            .disabled(disabled)
        }
        if let client, let nodeID, !nodeID.isEmpty {
            Button {
                Task { await refreshWorkers(client: client, nodeID: nodeID) }
            } label: {
                HStack(spacing: 6) {
                    if refreshing { ProgressView().controlSize(.mini).tint(NanoTheme.accent) }
                    Text(refreshing ? L("刷新中…", "Refreshing…") : L("刷新引擎与模型", "Refresh engines & models"))
                }
            }
            .buttonStyle(.crewdenSecondary)
            .disabled(disabled || refreshing)
        }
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

    private func statusLine(runtime: String, entry: WorkerRuntimeCatalogItem?, isRevoked: Bool) -> String {
        if isRevoked { return L("已停用或与主引擎不兼容", "Disabled or incompatible with the main engine") }
        let isCustom = WorkerRuntimeOrder.isCustomAcp(runtime)
        let customDetail = isCustom ? (entry?.detail.trimmingCharacters(in: .whitespacesAndNewlines) ?? "") : ""
        let available = runtime == "dsh" ? true : (entry?.available ?? false)
        if !available {
            return customDetail.isEmpty ? L("该节点尚未检测到此引擎 CLI", "CLI not installed on this node") : customDetail
        }
        let status = entry?.model_probe_status ?? (runtime == "dsh" ? "ready" : "unprobed")
        let effortSuffix = draft.worker_policy?.runtime_models?[runtime]?.reasoning_effort.map {
            L(" · 推理强度 \(reasoningLevelLabel($0))", " · effort \(reasoningLevelLabel($0))")
        } ?? ""
        if status == "ready" || status == "cached" {
            let count = runtime == "dsh" ? max(entry?.models.count ?? 0, capabilities?.models.count ?? 0) : (entry?.models.count ?? 0)
            let dshBase = draft.default_model.isEmpty ? nil : draft.default_model
            let def = runtime == "dsh"
                ? (dshBase ?? capabilities?.platform_default_model ?? entry?.default_model)
                : entry?.default_model
            return L("已发现 \(count) 个模型", "\(count) models discovered") + (def.map { L(" · 默认 \($0)", " · default \($0)") } ?? "") + effortSuffix
        }
        if !customDetail.isEmpty {
            return customDetail + effortSuffix
        }
        return L("暂无法列出模型（仍可使用引擎默认模型）", "Model list unavailable (engine default still works)") + effortSuffix
    }

    private func applyNormalized(_ policy: AgentWorkerPolicy) {
        let ordered = WorkerRuntimeOrder.ordered(policy.allowed_runtimes)
        var cleanedModels: [String: WorkerRuntimeModelPolicy] = [:]
        if let raw = policy.runtime_models {
            for rt in ordered {
                if let entry = raw[rt], (entry.default_model != nil || entry.allowed_models != nil || entry.reasoning_effort != nil) {
                    cleanedModels[rt] = entry
                }
            }
        }
        draft.worker_policy = AgentWorkerPolicy(
            allowed_runtimes: ordered,
            default_runtime: policy.default_runtime,
            runtime_models: cleanedModels.isEmpty ? nil : cleanedModels
        )
    }

    private func toggleRuntime(_ runtime: String) {
        guard var base = effectivePolicy else { return }
        if base.allowed_runtimes.contains(runtime) {
            base.allowed_runtimes.removeAll { $0 == runtime }
        } else {
            base.allowed_runtimes.append(runtime)
        }
        if !base.allowed_runtimes.contains(base.default_runtime), let fallback = base.allowed_runtimes.first {
            base.default_runtime = base.allowed_runtimes.contains("dsh") ? "dsh" : fallback
        }
        applyNormalized(base)
    }

    private func setDefaultRuntime(_ runtime: String) {
        guard var base = effectivePolicy else { return }
        guard base.allowed_runtimes.contains(runtime) else { return }
        base.default_runtime = runtime
        applyNormalized(base)
    }

    private func removeRevoked() {
        guard var policy = draft.worker_policy else { return }
        let revokedSet = Set(revokedRuntimes)
        policy.allowed_runtimes.removeAll { revokedSet.contains($0) }
        guard !policy.allowed_runtimes.isEmpty else { return }
        if !policy.allowed_runtimes.contains(policy.default_runtime) {
            policy.default_runtime = WorkerRuntimeOrder.defaultRuntime(for: policy.allowed_runtimes)
        }
        applyNormalized(policy)
    }

    private func refreshWorkers(client: IMClient, nodeID: String) async {
        refreshing = true; refreshError = nil; defer { refreshing = false }
        do {
            let res = try await client.refreshNodeWorkers(nodeID: nodeID)
            localCatalog = res.worker_runtimes
            onWorkersRefreshed?(res.worker_runtimes)
        } catch {
            refreshError = agentError(error)
        }
    }
}

/// Level 2 native SwiftUI screen: per-runtime default model override and allowlist restriction.
struct AgentWorkerRuntimeModelsView: View {
    let runtime: String
    var client: IMClient?
    var nodeID: String?
    let entry: WorkerRuntimeCatalogItem?
    let dshModels: [AgentModelOption]
    let platformDefaultModel: String?
    @Binding var draft: AgentDraft
    let catalog: [WorkerRuntimeCatalogItem]
    var disabled = false
    var refreshing = false
    var refreshError: String? = nil
    var dirty = false
    var canSave = false
    var busy = false
    var error: String? = nil
    var saved = false
    var scopeWidenMessage = ""
    var switchFeedback: RuntimeFeedback? = nil
    var onDiscard: (() -> Void)? = nil
    var onSave: ((Bool) async -> AgentConfigSaveOutcome)? = nil
    var onRefreshWorkers: (() async -> Void)? = nil

    @Environment(\.dismiss) private var dismiss
    @State private var confirmScopeWiden = false

    @State private var refreshedModels: [AgentModelOption]?
    @State private var setupError: String?

    private var discoveredModels: [WorkerModelOption] {
        if runtime == "dsh" {
            let dshModels = refreshedModels ?? self.dshModels
            let metaByName = Dictionary(dshModels.map { ($0.name, $0) }, uniquingKeysWith: { first, _ in first })
            if refreshedModels == nil, let existing = entry?.models, !existing.isEmpty {
                return existing.map { item in
                    if let efforts = item.reasoning_efforts, !efforts.isEmpty { return item }
                    let meta = metaByName[item.id]
                    return WorkerModelOption(
                        id: item.id,
                        display_name: item.display_name,
                        is_default: item.is_default,
                        reasoning_efforts: meta?.reasoning?.levels,
                        default_reasoning_effort: meta?.reasoning?.default
                    )
                }
            }
            return dshModels.map {
                WorkerModelOption(
                    id: $0.name,
                    display_name: $0.display_name,
                    is_default: $0.name == platformDefaultModel,
                    reasoning_efforts: $0.reasoning?.levels,
                    default_reasoning_effort: $0.reasoning?.default
                )
            }
        }
        return entry?.models ?? []
    }

    private var catalogDefaultModel: String? {
        if runtime == "dsh" {
            let agentBase = draft.default_model.isEmpty ? nil : draft.default_model
            return agentBase ?? platformDefaultModel ?? entry?.default_model ?? discoveredModels.first?.id
        }
        return entry?.default_model
    }

    private var currentModelPolicy: WorkerRuntimeModelPolicy? {
        draft.worker_policy?.runtime_models?[runtime]
    }

    private var isRestricted: Bool {
        currentModelPolicy?.allowed_models != nil
    }

    private var whitelist: [String] {
        currentModelPolicy?.allowed_models ?? []
    }

    private var unavailableReason: String {
        let customDetail = WorkerRuntimeOrder.isCustomAcp(runtime)
            ? (entry?.detail.trimmingCharacters(in: .whitespacesAndNewlines) ?? "")
            : ""
        if runtime != "dsh" && !(entry?.available ?? false) {
            return customDetail.isEmpty
                ? L("当前运行中的节点进程尚未检测到该引擎 CLI，安装或重启节点后刷新即可选择模型。", "The running node process has not detected this CLI yet. Install it or restart the node, then refresh.")
                : customDetail
        }
        if entry?.model_probe_status == "unavailable" {
            return customDetail.isEmpty
                ? L("暂无法从该引擎获取模型列表（请确认 CLI 已登录可用后重试）；常规任务仍可使用引擎默认模型。", "Unable to load models from this engine (verify the CLI is signed in and retry). Routine tasks still use the engine default.")
                : customDetail
        }
        return L("尚未探测到该引擎的可用模型列表，点击刷新后即可选择模型；常规任务将继续使用引擎默认模型。", "Models have not been probed yet. Refresh to choose from available models; routine tasks still use the engine default.")
    }

    var body: some View {
        CrewdenFormPage {
            CrewdenSection(L("默认模型覆盖", "Default model override")) {
                let hasDiscovered = !discoveredModels.isEmpty
                let staleSavedDefault: String? = {
                    guard let saved = currentModelPolicy?.default_model, !saved.isEmpty,
                          !discoveredModels.contains(where: { $0.id == saved }) else { return nil }
                    return saved
                }()
                let options: [WorkerModelOption] = isRestricted
                    ? whitelist.map { id in discoveredModels.first(where: { $0.id == id }) ?? WorkerModelOption(id: id) }
                    : discoveredModels
                let excludesDefault = isRestricted && (catalogDefaultModel == nil || !whitelist.contains(catalogDefaultModel!))

                if hasDiscovered && !options.isEmpty {
                    let selectedModelLabel: String = {
                        let current = currentModelPolicy?.default_model ?? ""
                        if current.isEmpty {
                            return catalogDefaultModel.map { L("跟随引擎默认（\($0)）", "Follow engine default (\($0))") } ?? L("跟随引擎默认", "Follow engine default")
                        }
                        if let matched = options.first(where: { $0.id == current }) {
                            return discoveredModels.contains(where: { $0.id == matched.id })
                                ? matched.displayLabel
                                : L("已保存：\(matched.id)（不在当前可用列表中）", "Saved: \(matched.id) (not in current catalog)")
                        }
                        return current
                    }()
                    Menu {
                        Picker(L("默认模型", "Default model"), selection: Binding(
                            get: { currentModelPolicy?.default_model ?? "" },
                            set: { nextVal in
                                updateModelPolicy(defaultModel: nextVal.isEmpty ? nil : nextVal, allowedModels: currentModelPolicy?.allowed_models)
                            }
                        )) {
                            if !excludesDefault {
                                Text(catalogDefaultModel.map { L("跟随引擎默认（\($0)）", "Follow engine default (\($0))") } ?? L("跟随引擎默认", "Follow engine default")).tag("")
                            }
                            if let saved = currentModelPolicy?.default_model, !saved.isEmpty,
                               !options.contains(where: { $0.id == saved }) {
                                let outsideOnly = discoveredModels.contains(where: { $0.id == saved })
                                Text(
                                    outsideOnly
                                    ? L("已保存：\(saved)（不在当前白名单内）", "Saved: \(saved) (outside allowlist)")
                                    : L("已保存：\(saved)（不在当前可用列表中）", "Saved: \(saved) (not in current catalog)")
                                ).tag(saved)
                            }
                            ForEach(options) { opt in
                                let isStale = !discoveredModels.contains(where: { $0.id == opt.id })
                                Text(
                                    isStale
                                    ? L("已保存：\(opt.id)（不在当前可用列表中）", "Saved: \(opt.id) (not in current catalog)")
                                    : opt.displayLabel
                                ).tag(opt.id)
                            }
                        }
                    } label: {
                        CrewdenRow(L("默认模型", "Default model"), subtitle: selectedModelLabel, symbol: "cpu", tone: .brand) {
                            Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                        }
                    }
                    .buttonStyle(.plain)
                    .disabled(disabled)
                } else if hasDiscovered && isRestricted {
                    Text(L("请先在下方白名单勾选至少 1 个允许模型，随后可在此指定默认模型。", "Select at least one allowed model below first to choose a default model."))
                        .font(.caption)
                        .foregroundStyle(NanoTheme.muted)
                        .padding(14)
                } else {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(unavailableReason)
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                            .fixedSize(horizontal: false, vertical: true)

                        if let onRefreshWorkers {
                            Button {
                                Task { await onRefreshWorkers() }
                            } label: {
                                HStack(spacing: 6) {
                                    if refreshing { ProgressView().controlSize(.mini).tint(NanoTheme.accent) }
                                    Text(refreshing ? L("正在刷新模型…", "Refreshing models…") : L("刷新可用模型", "Refresh available models"))
                                }
                            }
                            .buttonStyle(.crewdenSecondary)
                            .disabled(disabled || refreshing)
                        }

                        if let stale = staleSavedDefault {
                            VStack(alignment: .leading, spacing: 6) {
                                Text(L("已保存默认模型：\(stale)（不在当前可用列表中）", "Saved default model: \(stale) (not in current catalog)"))
                                    .font(.caption)
                                    .foregroundStyle(.orange)
                                Button(L("恢复跟随引擎默认", "Reset to engine default")) {
                                    updateModelPolicy(defaultModel: nil, allowedModels: currentModelPolicy?.allowed_models)
                                }
                                .buttonStyle(.crewdenOutline)
                                .disabled(disabled)
                            }
                        }
                    }
                    .padding(14)
                }

                if runtime == "dsh", let client, let nodeID {
                    ModelSetupLink(client: client, nodeID: nodeID, purpose: .worker, selectEnabled: isRestricted) { requested, model in
                        guard requested == nodeID, draft.execution_mode == .super else { return }
                        do {
                            let updated = try await client.nodeCapabilities(nodeID: requested)
                            guard updated.node_id == requested, draft.execution_mode == .super else { return }
                            refreshedModels = updated.models
                            setupError = nil
                            if let model, isRestricted, !whitelist.contains(model),
                               updated.models.contains(where: { $0.name == model }) {
                                updateModelPolicy(defaultModel: currentModelPolicy?.default_model, allowedModels: whitelist + [model])
                            }
                            await onRefreshWorkers?()
                        } catch { setupError = agentError(error) }
                    }.disabled(disabled || refreshing).padding(.horizontal, 14)
                    if let setupError { ErrorNotice(message: setupError) }
                } else if runtime != "dsh", hasDiscovered, let onRefreshWorkers {
                    Button(L("刷新可用模型", "Refresh available models")) { Task { await onRefreshWorkers() } }
                        .disabled(disabled || refreshing).padding(.horizontal, 14)
                }

                let effectiveSelectedModel = currentModelPolicy?.default_model ?? catalogDefaultModel
                let selectedOpt = effectiveSelectedModel.flatMap { id in discoveredModels.first(where: { $0.id == id }) }
                let supportedEfforts = selectedOpt?.reasoning_efforts ?? []
                let savedEffort = currentModelPolicy?.reasoning_effort ?? ""
                if !supportedEfforts.isEmpty || !savedEffort.isEmpty {
                    CrewdenDivider()
                    let effortTitle = savedEffort.isEmpty
                        ? (selectedOpt?.default_reasoning_effort.map { L("跟随模型默认（\(reasoningLevelLabel($0))）", "Follow model default (\(reasoningLevelLabel($0)))") } ?? L("跟随模型默认", "Follow model default"))
                        : reasoningLevelLabel(savedEffort)
                    Menu {
                        Picker(L("默认推理强度", "Default reasoning effort"), selection: Binding(
                            get: { savedEffort },
                            set: { nextVal in
                                updateModelPolicy(
                                    defaultModel: currentModelPolicy?.default_model,
                                    allowedModels: currentModelPolicy?.allowed_models,
                                    reasoningEffort: nextVal.isEmpty ? nil : nextVal,
                                    explicitEffort: true
                                )
                            }
                        )) {
                            Text(
                                selectedOpt?.default_reasoning_effort.map {
                                    L("跟随模型默认（\(reasoningLevelLabel($0))）", "Follow model default (\(reasoningLevelLabel($0)))")
                                } ?? L("跟随模型默认", "Follow model default")
                            ).tag("")
                            if !savedEffort.isEmpty && !supportedEfforts.contains(savedEffort) {
                                Text(reasoningLevelLabel(savedEffort)).tag(savedEffort)
                            }
                            ForEach(supportedEfforts, id: \.self) { level in
                                Text(reasoningLevelLabel(level)).tag(level)
                            }
                        }
                    } label: {
                        CrewdenRow(L("默认推理强度", "Default reasoning effort"), subtitle: effortTitle, symbol: "gauge.with.dots.needle.67percent", tone: .neutral) {
                            Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                        }
                    }
                    .buttonStyle(.plain)
                    .disabled(disabled)
                }
            }

            CrewdenFeedbackBanner(error: refreshError)

            CrewdenSection(L("允许调用的模型范围", "Allowed models")) {
                VStack(alignment: .leading, spacing: 10) {
                    CrewdenSegmentControl(
                        options: [
                            CrewdenSegmentOption(value: "all", title: L("开放全部可用模型", "Allow all models")),
                            CrewdenSegmentOption(value: "whitelist", title: L("指定白名单", "Allowlist")),
                        ],
                        selection: Binding(
                            get: { isRestricted ? "whitelist" : "all" },
                            set: { mode in
                                if mode == "all" {
                                    updateModelPolicy(defaultModel: currentModelPolicy?.default_model, allowedModels: nil)
                                } else {
                                    let initial: [String]
                                    if !discoveredModels.isEmpty {
                                        let preferred = catalogDefaultModel.flatMap { def in discoveredModels.contains(where: { $0.id == def }) ? def : nil } ?? discoveredModels[0].id
                                        initial = [preferred]
                                    } else if let def = currentModelPolicy?.default_model, !def.isEmpty {
                                        initial = [def]
                                    } else {
                                        initial = []
                                    }
                                    let nextDefault = currentModelPolicy?.default_model.flatMap { initial.contains($0) ? $0 : nil }
                                        ?? (catalogDefaultModel.flatMap { initial.contains($0) ? nil : initial.first } ?? initial.first)
                                    updateModelPolicy(defaultModel: nextDefault, allowedModels: initial)
                                }
                            }
                        ),
                        disabled: disabled || (discoveredModels.isEmpty && !isRestricted)
                    )

                    if discoveredModels.isEmpty && !isRestricted {
                        Text(L("获取可用模型列表后即可收紧为指定白名单。", "Refresh available models first to restrict this engine to an allowlist."))
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                    }
                }
                .padding(14)

                if isRestricted {
                    ForEach(discoveredModels) { opt in
                        CrewdenDivider()
                        CrewdenToggleRow(
                            title: opt.displayLabel,
                            isOn: Binding(
                                get: { whitelist.contains(opt.id) },
                                set: { on in
                                    var next = whitelist
                                    if on { if !next.contains(opt.id) { next.append(opt.id) } }
                                    else { next.removeAll { $0 == opt.id } }
                                    var nextDefault = currentModelPolicy?.default_model
                                    if let d = nextDefault, !next.contains(d) { nextDefault = next.first }
                                    if nextDefault == nil && (catalogDefaultModel == nil || !next.contains(catalogDefaultModel!)) {
                                        nextDefault = next.first
                                    }
                                    updateModelPolicy(defaultModel: nextDefault, allowedModels: next)
                                }
                            )
                        )
                        .disabled(disabled)
                    }

                    ForEach(whitelist.filter { id in !discoveredModels.contains(where: { $0.id == id }) }, id: \.self) { customID in
                        CrewdenDivider()
                        CrewdenRow(customID, subtitle: L("不在当前可用列表中", "Not in current catalog")) {
                            Button(L("移除", "Remove"), role: .destructive) {
                                var next = whitelist
                                next.removeAll { $0 == customID }
                                var nextDefault = currentModelPolicy?.default_model
                                if let d = nextDefault, !next.contains(d) { nextDefault = next.first }
                                if nextDefault == nil && (catalogDefaultModel == nil || !next.contains(catalogDefaultModel!)) {
                                    nextDefault = next.first
                                }
                                updateModelPolicy(defaultModel: nextDefault, allowedModels: next)
                            }
                            .buttonStyle(.crewdenChip)
                            .disabled(disabled)
                        }
                    }

                    if discoveredModels.isEmpty {
                        CrewdenDivider()
                        Text(L("当前暂无可用模型列表，可先刷新模型或切回「开放全部可用模型」。", "No discovered models available yet. Refresh models or switch back to allowing all available models."))
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                            .padding(14)
                    }
                }
            }

            if let error {
                CrewdenFeedbackBanner(error: error)
            }
            if saved {
                CrewdenFeedbackBanner(notice: L("已保存配置", "Configuration saved"))
            }
        } footer: {
            if let onDiscard, let onSave {
                switchFeedback?.padding(.horizontal, 16).padding(.vertical, 8)
                CrewdenSaveBar(dirty: dirty, canSave: canSave, busy: busy, onDiscard: onDiscard) {
                    Task { await triggerSave(onSave, confirmed: false) }
                }
            }
        }
        .confirmationDialog(L("确认放宽协作范围？", "Confirm widening collaboration scope?"), isPresented: $confirmScopeWiden, titleVisibility: .visible) {
            if let onSave {
                Button(L("确认放宽并保存", "Confirm and save")) {
                    Task { await triggerSave(onSave, confirmed: true) }
                }
            }
        } message: {
            Text(scopeWidenMessage)
        }
        .navigationTitle(WorkerRuntimeOrder.displayName(runtime, snapshotName: entry?.display_name))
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

    private func updateModelPolicy(defaultModel: String?, allowedModels: [String]?, reasoningEffort: String? = nil, explicitEffort: Bool = false) {
        guard var base = draft.effectiveWorkerPolicy(catalog: catalog) else { return }
        var map = base.runtime_models ?? [:]
        let trimmedDefault = defaultModel?.trimmingCharacters(in: .whitespacesAndNewlines)
        let finalDefault = (trimmedDefault?.isEmpty == false) ? trimmedDefault : nil
        let rawEffort = explicitEffort ? reasoningEffort : currentModelPolicy?.reasoning_effort
        let trimmedEffort = rawEffort?.trimmingCharacters(in: .whitespacesAndNewlines)
        var finalEffort = (trimmedEffort?.isEmpty == false) ? trimmedEffort : nil
        if let effort = finalEffort,
           let nextModelId = finalDefault ?? catalogDefaultModel,
           let opt = discoveredModels.first(where: { $0.id == nextModelId }) {
            let supported = opt.reasoning_efforts ?? []
            if supported.isEmpty || !supported.contains(effort) {
                finalEffort = nil
            }
        }
        if finalDefault == nil && allowedModels == nil && finalEffort == nil {
            map.removeValue(forKey: runtime)
        } else {
            map[runtime] = WorkerRuntimeModelPolicy(default_model: finalDefault, allowed_models: allowedModels, reasoning_effort: finalEffort)
        }
        base.runtime_models = map.isEmpty ? nil : map
        draft.worker_policy = base
    }
}
