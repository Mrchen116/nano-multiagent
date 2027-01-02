import SwiftUI

/// Localized permission mode catalog and risk classification helpers kept alongside UI views
/// so `WorkerRuntimeCatalog.swift` stays standalone for native HTTP projection fixture compilation.
enum RuntimeModeCatalog {
    static let dshPresets: [RuntimeModeOption] = [
        RuntimeModeOption(
            id: "ask",
            name: L("手动确认", "Ask before actions"),
            description: L("修改文件或执行命令前需经主人逐次确认；适合初次使用或高敏任务。", "Ask the owner before modifying files or running commands."),
            risk_tier: "conservative"
        ),
        RuntimeModeOption(
            id: "smart",
            name: L("智能守护（推荐）", "Smart Guard (Recommended)"),
            description: L("专为多助手与团队协作设计，结合主人身份、PA 委托与角色约定自动把关并放行工作区常规文件修改。", "Built for multi-agent and team collaboration with automatic approval and workspace safeguards."),
            risk_tier: "balanced"
        ),
        RuntimeModeOption(
            id: "full-auto",
            name: L("本地全自动", "Local Full Auto"),
            description: L("本助手在工作区执行常规文件与命令不再弹窗确认；PA 入站出站审核、凭据保护与外部事件红线仍独立生效。", "Auto-runs local workspace file edits and commands while product safety redlines remain independent."),
            risk_tier: "elevated"
        ),
    ]

    static let claudePresets: [RuntimeModeOption] = [
        RuntimeModeOption(id: "default", name: "default", description: L("Claude Code 默认模式：编辑文件或执行命令前逐次请求确认。", "Ask before edits and commands."), risk_tier: "conservative"),
        RuntimeModeOption(id: "acceptEdits", name: "acceptEdits", description: L("自动接受工作区文件编辑，执行高风险命令仍需确认。", "Auto-accept workspace file edits; confirm risky commands."), risk_tier: "balanced"),
        RuntimeModeOption(id: "auto", name: "auto", description: L("由 Claude Code 自动分类审核常规文件与命令操作。", "Classifier approves routine actions automatically."), risk_tier: "balanced"),
        RuntimeModeOption(id: "bypassPermissions", name: "bypassPermissions", description: L("跳过本地工具权限确认弹窗；Crewden 级 PA 与安全红线仍独立生效。", "Skip local tool prompts; Crewden safety redlines still apply."), risk_tier: "elevated"),
    ]

    static let codexPresets: [RuntimeModeOption] = [
        RuntimeModeOption(id: "read-only", name: "read-only · on-request", description: L("只读沙箱，任何写入或越界操作均需主人确认。", "Read-only sandbox; confirm all writes."), risk_tier: "conservative"),
        RuntimeModeOption(id: "on-request", name: "workspace-write · on-request", description: L("工作区可写，需审批的命令由主人逐次确认。", "Workspace writable; confirm escalated commands."), risk_tier: "conservative"),
        RuntimeModeOption(id: "auto-review", name: "workspace-write · auto_review", description: L("工作区可写，默认由 Codex auto_review 自动审核命令审批。", "Workspace writable with Codex auto_review approvals."), risk_tier: "balanced"),
        RuntimeModeOption(id: "workspace-full-auto", name: "workspace-write · never", description: L("工作区可写且本地工具不弹窗确认；受限于工作区沙箱。", "Workspace writable without local tool prompts."), risk_tier: "elevated"),
        RuntimeModeOption(id: "danger-full-access", name: "danger-full-access · never", description: L("关闭本地沙箱与工具确认弹窗，具备完整本机操作权限，请谨慎开启。", "Full host access without sandbox or tool prompts."), risk_tier: "elevated"),
    ]

    static func inferRiskTier(_ modeID: String) -> String {
        let normalized = modeID.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if ["ask", "safe", "plan", "default", "read-only", "readonly", "on-request", "manual", "strict", "confirm", "suggest"].contains(normalized) {
            return "conservative"
        }
        if ["full-auto", "full_auto", "workspace-full-auto", "danger-full-access", "bypasspermissions", "bypass", "turbo", "yolo", "unrestricted", "allow-all", "never"].contains(normalized) {
            return "elevated"
        }
        if normalized.contains("turbo") || normalized.contains("yolo") || normalized.contains("bypass") || normalized.contains("full-auto") || normalized.contains("full_auto") || normalized.contains("danger") || normalized.contains("unrestricted") {
            return "elevated"
        }
        if normalized.contains("read-only") || normalized.contains("readonly") || normalized.contains("on-request") || normalized.contains("ask") || normalized.contains("plan") || normalized.contains("safe") {
            return "conservative"
        }
        return "balanced"
    }

    static func defaultMode(for runtime: String) -> String? {
        switch runtime {
        case "dsh": return "smart"
        case "codex": return "auto-review"
        case "claude": return "auto"
        case "antigravity": return "auto"
        default: return nil
        }
    }

    static func options(for runtime: String, catalogItem: WorkerRuntimeCatalogItem?) -> [RuntimeModeOption] {
        if let available = catalogItem?.available_modes, !available.isEmpty {
            return available
        }
        switch runtime {
        case "dsh": return dshPresets
        case "claude": return claudePresets
        case "codex": return codexPresets
        default: return []
        }
    }

    static func effectiveDefaultMode(for runtime: String, catalogItem: WorkerRuntimeCatalogItem?) -> String? {
        if let explicit = catalogItem?.default_mode?.trimmingCharacters(in: .whitespacesAndNewlines), !explicit.isEmpty {
            return explicit
        }
        return defaultMode(for: runtime)
    }

    static func resolveOption(runtime: String, modeID: String?, catalogItem: WorkerRuntimeCatalogItem?) -> RuntimeModeOption? {
        guard let clean = modeID?.trimmingCharacters(in: .whitespacesAndNewlines), !clean.isEmpty else { return nil }
        let list = options(for: runtime, catalogItem: catalogItem)
        if let found = list.first(where: { $0.id == clean }) {
            return found
        }
        return RuntimeModeOption(id: clean, name: clean, risk_tier: inferRiskTier(clean))
    }

    static func riskTierLabel(_ tier: String) -> String {
        switch tier {
        case "conservative": return L("保守", "Conservative")
        case "elevated": return L("高权限", "Elevated")
        default: return L("平衡", "Balanced")
        }
    }

    static func riskSymbol(_ tier: String) -> String {
        switch tier {
        case "conservative": return "checkmark.shield"
        case "elevated": return "exclamationmark.shield"
        default: return "shield"
        }
    }
}

/// Pending escalation preserves the raw draft value (`""` for inherit) separately from the resolved mode option.
struct PendingModeEscalation: Identifiable, Equatable {
    let rawValue: String
    let option: RuntimeModeOption
    var id: String { "\(rawValue)::\(option.id)" }
}

/// Native iOS permission mode selector row with sheet picker and elevated-tier confirmation.
struct RuntimeModePickerRow: View {
    let runtime: String
    let runtimeDisplayName: String
    let catalogItem: WorkerRuntimeCatalogItem?
    let value: String
    let legacyApprovalMode: String?
    let collaborationScope: String
    let disabled: Bool
    let onChange: (String) -> Void

    @State private var showSheet = false
    @State private var pendingEscalation: PendingModeEscalation? = nil

    private var options: [RuntimeModeOption] {
        RuntimeModeCatalog.options(for: runtime, catalogItem: catalogItem)
    }

    private var defaultModeID: String? {
        RuntimeModeCatalog.effectiveDefaultMode(for: runtime, catalogItem: catalogItem)
    }

    private var inheritedLabel: String {
        if let def = defaultModeID,
           let opt = RuntimeModeCatalog.resolveOption(runtime: runtime, modeID: def, catalogItem: catalogItem) {
            return opt.displayLabel
        }
        return L("引擎内置默认", "Engine default")
    }

    private var currentEffectiveOption: RuntimeModeOption? {
        let id = value.isEmpty ? defaultModeID : value
        return RuntimeModeCatalog.resolveOption(runtime: runtime, modeID: id, catalogItem: catalogItem)
    }

    private var currentRisk: String {
        currentEffectiveOption?.risk_tier ?? RuntimeModeCatalog.inferRiskTier(currentEffectiveOption?.id ?? "")
    }

    private var subtitleText: String {
        if value.isEmpty {
            return L("跟随电脑默认（\(inheritedLabel)）", "Follow computer default (\(inheritedLabel))")
        }
        return currentEffectiveOption?.displayLabel ?? value
    }

    var body: some View {
        Button {
            showSheet = true
        } label: {
            CrewdenRow(
                L("权限模式", "Permission mode"),
                subtitle: subtitleText,
                symbol: RuntimeModeCatalog.riskSymbol(currentRisk),
                tone: currentRisk == "elevated" ? .warm : (currentRisk == "conservative" ? .success : .brand)
            ) {
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(NanoTheme.muted)
            }
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .sheet(isPresented: $showSheet) {
            RuntimeModeSelectionSheet(
                title: L("\(runtimeDisplayName) · 权限模式", "\(runtimeDisplayName) · Permission mode"),
                scope: .agent,
                runtime: runtime,
                options: options,
                inheritedLabel: inheritedLabel,
                selectedMode: value,
                legacyApprovalMode: legacyApprovalMode,
                onSelect: { next in
                    let nextEffectiveID = next.isEmpty ? defaultModeID : next
                    let nextOpt = RuntimeModeCatalog.resolveOption(runtime: runtime, modeID: nextEffectiveID, catalogItem: catalogItem)
                    let nextRisk = nextOpt?.risk_tier ?? RuntimeModeCatalog.inferRiskTier(nextEffectiveID ?? "")
                    showSheet = false
                    if nextRisk == "elevated" && currentRisk != "elevated", let nextOpt {
                        pendingEscalation = PendingModeEscalation(rawValue: next, option: nextOpt)
                    } else {
                        onChange(next)
                    }
                }
            )
        }
        .alert(
            L("确认切换至高权限模式", "Confirm elevated permission mode"),
            isPresented: Binding(
                get: { pendingEscalation != nil },
                set: { if !$0 { pendingEscalation = nil } }
            ),
            presenting: pendingEscalation
        ) { target in
            Button(L("取消", "Cancel"), role: .cancel) { pendingEscalation = nil }
            Button(L("确认切换", "Switch mode")) {
                let rawValue = target.rawValue
                pendingEscalation = nil
                onChange(rawValue)
            }
        } message: { target in
            let sharedNote = collaborationScope != "owner_only"
                ? L("\n\n注意：该助手当前对团队或项目成员共享，请确认其工作区范围安全。", "\n\nHeads up: this assistant is shared with team/project members.")
                : ""
            Text(
                L(
                    "即将切换至「\(target.option.displayLabel)」。本地工作区常规文件与命令将不再逐次弹窗确认；PA 入站/出站审核与产品安全红线仍独立生效。\(sharedNote)",
                    "Switching to \"\(target.option.displayLabel)\" skips per-action prompts for local workspace tools. PA review and product safety redlines remain independent.\(sharedNote)"
                )
            )
        }
    }
}

enum RuntimeModeSheetScope {
    case node
    case agent
}

struct RuntimeModeSelectionSheet: View {
    let title: String
    let scope: RuntimeModeSheetScope
    let runtime: String
    let options: [RuntimeModeOption]
    let inheritedLabel: String
    let selectedMode: String
    let legacyApprovalMode: String?
    let onSelect: (String) -> Void

    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if scope == .agent && legacyApprovalMode == "cc" && selectedMode.isEmpty {
                    Section {
                        Text(L("当前助手沿用旧版配置（历史兼容模式），选择下方任意权限模式后将切换为统一权限体系。", "This assistant still uses a legacy setting. Choose any mode below to adopt the unified system."))
                            .font(.caption)
                            .foregroundStyle(.orange)
                    }
                }
                Section {
                    Button {
                        onSelect("")
                    } label: {
                        HStack(alignment: .top, spacing: 10) {
                            Image(systemName: selectedMode.isEmpty ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(selectedMode.isEmpty ? NanoTheme.accent : NanoTheme.muted)
                                .padding(.top, 2)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(scope == .node
                                    ? L("跟随引擎内置默认（\(inheritedLabel)）", "Follow engine default (\(inheritedLabel))")
                                    : L("跟随电脑默认（\(inheritedLabel)）", "Follow computer default (\(inheritedLabel))"))
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(NanoTheme.ink)
                                Text(scope == .node
                                    ? L("使用该引擎推荐的安全默认权限模式。", "Use this engine's safe default permission mode.")
                                    : L("跟随此电脑该引擎的默认权限模式，修改电脑默认时自动同步。", "Inherits this computer's default mode for this engine."))
                                    .font(.caption)
                                    .foregroundStyle(NanoTheme.muted)
                            }
                        }
                    }
                    .buttonStyle(.plain)

                    ForEach(options) { option in
                        let tier = option.risk_tier ?? RuntimeModeCatalog.inferRiskTier(option.id)
                        let isSelected = selectedMode == option.id
                        Button {
                            onSelect(option.id)
                        } label: {
                            HStack(alignment: .top, spacing: 10) {
                                Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(isSelected ? (tier == "elevated" ? Color.orange : NanoTheme.accent) : NanoTheme.muted)
                                    .padding(.top, 2)
                                VStack(alignment: .leading, spacing: 3) {
                                    HStack(spacing: 6) {
                                        Text(option.displayLabel)
                                            .font(.subheadline.weight(.semibold))
                                            .foregroundStyle(NanoTheme.ink)
                                        CrewdenStatusPill(
                                            text: RuntimeModeCatalog.riskTierLabel(tier),
                                            tone: tier == "elevated" ? .warm : (tier == "conservative" ? .success : .neutral)
                                        )
                                    }
                                    if let desc = option.description, !desc.isEmpty {
                                        Text(desc)
                                            .font(.caption)
                                            .foregroundStyle(NanoTheme.muted)
                                    }
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                } footer: {
                    Text(L("同引擎内切换保留原会话上下文，不打断正在进行的轮次或已有审批卡；PA 入站/出站安全审核与产品安全红线始终独立生效。", "Switches preserve context on the same engine without interrupting running turns or pending cards. Product safety redlines always remain independent."))
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L("关闭", "Close")) { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// Owner-only permission mode pill (chat toolbar) or quiet quick-switch link (pending approval card footer).
struct ChatPermissionModeButton: View {
    enum Variant { case pill, cardLink }

    let client: IMClient
    let agentID: String
    let variant: Variant
    var isPersonal: Bool = false

    @State private var snapshot: AgentConfigSnapshot? = nil
    @State private var showSheet = false
    @State private var saving = false
    @State private var pendingEscalation: PendingModeEscalation? = nil
    @State private var feedbackMessage: String? = nil

    private var mainRuntime: String { snapshot?.config.main_runtime ?? "dsh" }

    private var catalogItem: WorkerRuntimeCatalogItem? {
        let items = snapshot?.live_capabilities?.main_runtimes
            ?? snapshot?.live_capabilities?.worker_runtimes
            ?? snapshot?.live_models?.main_runtimes
            ?? snapshot?.live_models?.worker_runtimes
            ?? []
        return items.first(where: { $0.runtime == mainRuntime })
    }

    private var currentEffectiveLabel: String {
        if let label = snapshot?.config.effective_runtime_mode_label, !label.isEmpty { return label }
        let modeID = snapshot?.config.effective_runtime_mode ?? snapshot?.config.runtime_mode
            ?? RuntimeModeCatalog.effectiveDefaultMode(for: mainRuntime, catalogItem: catalogItem)
        return RuntimeModeCatalog.resolveOption(runtime: mainRuntime, modeID: modeID, catalogItem: catalogItem)?.displayLabel
            ?? L("默认", "Default")
    }

    private var currentRisk: String {
        if let risk = snapshot?.config.effective_runtime_mode_risk, !risk.isEmpty { return risk }
        let modeID = snapshot?.config.effective_runtime_mode ?? snapshot?.config.runtime_mode
            ?? RuntimeModeCatalog.effectiveDefaultMode(for: mainRuntime, catalogItem: catalogItem)
        return RuntimeModeCatalog.resolveOption(runtime: mainRuntime, modeID: modeID, catalogItem: catalogItem)?.risk_tier
            ?? RuntimeModeCatalog.inferRiskTier(modeID ?? "")
    }

    var body: some View {
        Group {
            if let snap = snapshot {
                let offline = snap.node?.state == "offline" || snap.config.lifecycle_disabled == true
                if variant == .pill {
                    Button {
                        showSheet = true
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: RuntimeModeCatalog.riskSymbol(currentRisk))
                                .font(.caption2.weight(.semibold))
                            Text(currentEffectiveLabel)
                                .font(.caption2.weight(.semibold))
                                .lineLimit(1)
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .foregroundStyle(currentRisk == "elevated" ? Color.orange : (currentRisk == "conservative" ? Color.green : NanoTheme.ink))
                        .background(
                            (currentRisk == "elevated" ? Color.orange.opacity(0.14) : NanoTheme.canvas),
                            in: Capsule()
                        )
                    }
                    .disabled(saving || offline)
                    .accessibilityLabel(L("切换权限模式：\(currentEffectiveLabel)", "Switch permission mode: \(currentEffectiveLabel)"))
                } else {
                    Button {
                        showSheet = true
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "slider.horizontal.3").font(.caption2)
                            Text(L("调整本助手权限模式（当前：\(currentEffectiveLabel)）", "Adjust permission mode (\(currentEffectiveLabel))"))
                                .font(.caption)
                        }
                        .foregroundStyle(NanoTheme.muted)
                    }
                    .buttonStyle(.plain)
                    .disabled(saving || offline)
                }
            }
        }
        .task(id: agentID) {
            // Only the agent owner can fetch /settings; non-owners get 404/403 and see nothing.
            snapshot = try? await client.get("/im/v1/agents/\(agentID.pathComponent)/settings")
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenAgentConfigUpdated)) { event in
            guard let data = event.userInfo?["data"] as? JSONValue,
                  data["agent_id"].stringValue == agentID else { return }
            Task { snapshot = try? await client.get("/im/v1/agents/\(agentID.pathComponent)/settings") }
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenNodeCapabilitiesUpdated)) { event in
            guard let data = event.userInfo?["data"] as? JSONValue,
                  let nodeID = data["node_id"].stringValue,
                  snapshot?.config.node_id == nodeID else { return }
            Task { snapshot = try? await client.get("/im/v1/agents/\(agentID.pathComponent)/settings") }
        }
        .sheet(isPresented: $showSheet) {
            if let snap = snapshot {
                let runtimeName = WorkerRuntimeOrder.displayName(mainRuntime, catalog: catalogItem.map { [$0] })
                let defID = RuntimeModeCatalog.effectiveDefaultMode(for: mainRuntime, catalogItem: catalogItem)
                let defLabel = RuntimeModeCatalog.resolveOption(runtime: mainRuntime, modeID: defID, catalogItem: catalogItem)?.displayLabel
                    ?? L("引擎默认", "Engine default")
                RuntimeModeSelectionSheet(
                    title: L("\(runtimeName) · 权限模式", "\(runtimeName) · Permission mode"),
                    scope: .agent,
                    runtime: mainRuntime,
                    options: RuntimeModeCatalog.options(for: mainRuntime, catalogItem: catalogItem),
                    inheritedLabel: defLabel,
                    selectedMode: snap.config.runtime_mode ?? "",
                    legacyApprovalMode: snap.config.approval_mode,
                    onSelect: { next in
                        let nextEffectiveID = next.isEmpty ? defID : next
                        let nextOpt = RuntimeModeCatalog.resolveOption(runtime: mainRuntime, modeID: nextEffectiveID, catalogItem: catalogItem)
                        let nextRisk = nextOpt?.risk_tier ?? RuntimeModeCatalog.inferRiskTier(nextEffectiveID ?? "")
                        showSheet = false
                        if nextRisk == "elevated" && currentRisk != "elevated", let nextOpt {
                            pendingEscalation = PendingModeEscalation(rawValue: next, option: nextOpt)
                        } else {
                            Task { await applyMode(next) }
                        }
                    }
                )
            }
        }
        .alert(
            L("确认切换至高权限模式", "Confirm elevated permission mode"),
            isPresented: Binding(
                get: { pendingEscalation != nil },
                set: { if !$0 { pendingEscalation = nil } }
            ),
            presenting: pendingEscalation
        ) { target in
            Button(L("取消", "Cancel"), role: .cancel) { pendingEscalation = nil }
            Button(L("确认切换", "Switch mode")) {
                let rawValue = target.rawValue
                pendingEscalation = nil
                Task { await applyMode(rawValue) }
            }
        } message: { target in
            let shared = (snapshot?.config.collaboration_scope ?? "owner_only") != "owner_only"
            let sharedNote = shared
                ? L("\n\n注意：该助手当前对团队或项目成员共享，请确认其工作区范围安全。", "\n\nHeads up: this assistant is shared with team/project members.")
                : ""
            Text(
                L(
                    "即将切换至「\(target.option.displayLabel)」。本地工作区常规文件与命令将不再逐次弹窗确认；PA 入站/出站审核与产品安全红线仍独立生效。\(sharedNote)",
                    "Switching to \"\(target.option.displayLabel)\" skips per-action prompts for local workspace tools. PA review and product safety redlines remain independent.\(sharedNote)"
                )
            )
        }
        .alert(
            L("权限模式已更新", "Permission mode updated"),
            isPresented: Binding(
                get: { feedbackMessage != nil },
                set: { if !$0 { feedbackMessage = nil } }
            )
        ) {
            Button(L("知道了", "OK"), role: .cancel) { feedbackMessage = nil }
        } message: {
            Text(feedbackMessage ?? "")
        }
    }

    @MainActor
    private func applyMode(_ nextMode: String) async {
        guard !saving, let snap = snapshot else { return }
        saving = true
        defer { saving = false }
        var draft = snap.config.draft
        draft.runtime_mode = nextMode
        let effectivePersonal = isPersonal || snap.config.tool_allowlist.contains(where: {
            ["agent_creation", "agent_management", "node_management"].contains($0)
        })
        let body = draft.payload(
            version: snap.config.profile_version,
            creating: false,
            personal: effectivePersonal,
            capabilities: snap.live_capabilities
        )
        do {
            let updated: AgentConfig = try await client.send(
                "/im/v1/agents/\(agentID.pathComponent)/config",
                method: "PATCH",
                body: body
            )
            snapshot = try? await client.get("/im/v1/agents/\(agentID.pathComponent)/settings")
            if updated.mode_apply_timing == "next_turn" {
                feedbackMessage = L("权限模式已保存，当前轮次结束后生效。", "Permission mode saved; takes effect next turn.")
            }
        } catch {
            feedbackMessage = L("切换权限模式失败，请稍后重试。", "Failed to switch permission mode.")
        }
    }
}
