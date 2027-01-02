import Foundation

/// Worker runtime catalog and per-Agent worker policy wire contracts (feat-845).
struct WorkerModelOption: Codable, Sendable, Equatable, Identifiable {
    var id: String
    var display_name: String? = nil
    var is_default: Bool? = nil
    var reasoning_efforts: [String]? = nil
    var default_reasoning_effort: String? = nil
    var displayLabel: String {
        if let name = display_name, !name.isEmpty, name != id { return "\(name) (\(id))" }
        return id
    }
}

struct RuntimeModeOption: Codable, Sendable, Equatable, Identifiable {
    var id: String
    var name: String? = nil
    var description: String? = nil
    var risk_tier: String? = nil

    var displayLabel: String {
        if let name, !name.isEmpty { return name }
        return id
    }
}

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

struct WorkerRuntimeCatalogItem: Codable, Sendable, Equatable, Identifiable {
    var runtime: String
    var display_name: String? = nil
    var source: String? = nil
    var enabled: Bool
    var available: Bool
    var installed: Bool? = nil
    var authenticated: Bool? = nil
    var auth_status: String? = nil
    var unready_reason: String? = nil
    var ready_for_main: Bool? = nil
    var resolved_path: String? = nil
    var detail: String = ""
    var model_probe_status: String = "unprobed"
    var default_model: String? = nil
    var models: [WorkerModelOption] = []
    var checked_at: String? = nil
    var available_modes: [RuntimeModeOption]? = nil
    var default_mode: String? = nil
    var id: String { runtime }
}

struct GuardrailStatus: Codable, Sendable, Equatable {
    var enabled: Bool
    var source: String
    var model: String? = nil
    var model_display_name: String? = nil

    static func decode(from value: JSONValue?) -> GuardrailStatus? {
        guard let obj = value?.objectValue, let enabled = obj["enabled"]?.boolValue else { return nil }
        return GuardrailStatus(
            enabled: enabled,
            source: obj["source"]?.stringValue ?? (enabled ? "default_model" : "none"),
            model: obj["model"]?.stringValue,
            model_display_name: obj["model_display_name"]?.stringValue
        )
    }
}

struct NodeWorkersRefreshResponse: Decodable, Sendable {
    var node_id: String
    var worker_runtimes: [WorkerRuntimeCatalogItem]
}

struct NodeRuntimeSettingsResponse: Decodable, Sendable, Equatable {
    var node_id: String
    var worker_runtimes: [WorkerRuntimeCatalogItem]
    var tool_approval_model: String? = nil
    var guardrail: GuardrailStatus? = nil
    var runtime_default_modes: [String: String?]? = nil
}

extension NodeWorkersRefreshResponse: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlRefreshWorkers]
}

extension NodeRuntimeSettingsResponse: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlUpdateRuntimeSettings]
}
