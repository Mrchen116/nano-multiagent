import Foundation

struct WorkerRuntimeModelPolicy: Codable, Sendable, Equatable {
    var default_model: String? = nil
    var allowed_models: [String]? = nil
    var reasoning_effort: String? = nil
}

struct AgentWorkerPolicy: Codable, Sendable, Equatable {
    var allowed_runtimes: [String]
    var default_runtime: String
    var runtime_models: [String: WorkerRuntimeModelPolicy]? = nil
}

struct NodeRuntimeSettingsDraft: Equatable, Sendable {
    var worker_runtimes: [String] = ["dsh"]
    var tool_approval_model: String = ""
    var runtime_default_modes: [String: String?] = [:]

    var validationError: String? {
        if worker_runtimes.isEmpty {
            return L("至少需要保留 1 个后台执行引擎。", "Keep at least one background execution engine enabled.")
        }
        return nil
    }

    func payload() -> [String: JSONValue] {
        let ordered = WorkerRuntimeOrder.ordered(worker_runtimes)
        let trimmedApproval = tool_approval_model.trimmingCharacters(in: .whitespacesAndNewlines)
        var body: [String: JSONValue] = [
            "worker_runtimes": .array(ordered.map(JSONValue.string)),
            "tool_approval_model": trimmedApproval.isEmpty ? .null : .string(trimmedApproval),
        ]
        if !runtime_default_modes.isEmpty {
            var modesObj: [String: JSONValue] = [:]
            for (rt, val) in runtime_default_modes {
                if let trimmed = val?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
                    modesObj[rt] = .string(trimmed)
                } else {
                    modesObj[rt] = .null
                }
            }
            body["runtime_default_modes"] = .object(modesObj)
        }
        return body
    }
}

enum WorkerRuntimeOrder {
    static let all = ["dsh", "codex", "claude", "antigravity"]

    static func isCustomAcp(_ runtime: String) -> Bool {
        runtime.hasPrefix("acp:") && runtime.count > 4
    }

    static func ordered(_ runtimes: [String]) -> [String] {
        var seen = Set<String>()
        var builtins: [String] = []
        var customs: [String] = []
        for rt in all where runtimes.contains(rt) {
            if seen.insert(rt).inserted { builtins.append(rt) }
        }
        for rt in runtimes where !seen.contains(rt) {
            if seen.insert(rt).inserted { customs.append(rt) }
        }
        customs.sort()
        return builtins + customs
    }

    static func defaultRuntime(for allowed: [String]) -> String {
        if allowed.contains("dsh") { return "dsh" }
        return allowed.first ?? "dsh"
    }

    static func displayName(
        _ runtime: String,
        catalog: [WorkerRuntimeCatalogItem]? = nil,
        snapshotName: String? = nil
    ) -> String {
        if let snap = snapshotName?.trimmingCharacters(in: .whitespacesAndNewlines), !snap.isEmpty {
            return snap
        }
        switch runtime {
        case "dsh": return L("内置默认引擎", "Built-in default engine")
        case "codex": return "Codex CLI"
        case "claude": return "Claude Code"
        case "antigravity": return "Antigravity CLI"
        default:
            if let catalogName = catalog?.first(where: { $0.runtime == runtime })?.display_name?.trimmingCharacters(in: .whitespacesAndNewlines),
               !catalogName.isEmpty {
                return catalogName
            }
            if isCustomAcp(runtime) {
                return String(runtime.dropFirst(4))
            }
            return runtime
        }
    }
}

enum AgentExecutionMode: String, Codable, Sendable {
    case native, `super`

    var title: String { self == .native ? "Native" : "Super" }

    static var superWorkerRequirement: String {
        L("Super 需要至少一个兼容的后台引擎。请在节点设置中启用，或改用 Native。", "Super needs a compatible background engine. Enable one in node settings or switch to Native.")
    }
}

/// Wire contracts for owner configuration and Gateway-reported capabilities.
struct AgentConfig: Codable, Sendable, Equatable {
    var avatar_variant: Int?
    var agent_id: String
    var owner_id: String
    var node_id: String?
    var node_name: String? = nil
    var display_name: String
    var description: String
    var signature: String? = nil
    var signature_source: String? = nil
    var signature_status: String? = nil

    var skills: [String]?
    var skills_selection_mode: String?
    var tool_allowlist: [String]
    var collaboration_scope: String
    var main_runtime: String? = nil
    var default_model: String?
    var model_fallbacks: [String]
    var reasoning_effort: String?
    var approval_mode: String?
    var work_mode: String
    var execution_mode: AgentExecutionMode? = nil
    var worker_policy: AgentWorkerPolicy? = nil
    var workspace_root: String?
    var workspace_is_default: Bool?
    var profile_version: Int
    var features: [String: Bool]
    var heartbeat_json: String?
    var health: AgentHealthSummary? = nil
    var lifecycle_disabled: Bool? = nil
    var lifecycle_stopping: Bool? = nil
    var runtime_unavailable: Bool? = nil
    var runtime_mode: String? = nil
    var effective_runtime_mode: String? = nil
    var effective_runtime_mode_label: String? = nil
    var effective_runtime_mode_risk: String? = nil
    var mode_apply_timing: String? = nil

    func matchesSignature(of draft: AgentDraft) -> Bool {
        switch draft.signatureIntent {
        case .manual(let text):
            return signature_source == "manual" && signature == text.trimmingCharacters(in: .whitespacesAndNewlines)
        case .auto: return signature_source == "auto"
        case nil: return true
        }
    }

    var draft: AgentDraft {
        var value = AgentDraft()
        value.agent_id = agent_id; value.display_name = display_name; value.description = description
        value.skills = skills ?? []
        value.skills_selection_mode = "explicit_denylist"
        value.tool_allowlist = tool_allowlist; value.collaboration_scope = collaboration_scope
        value.main_runtime = main_runtime ?? "dsh"
        value.runtime_mode = runtime_mode ?? ""
        value.default_model = default_model ?? ""; value.model_fallbacks = model_fallbacks
        value.reasoning_effort = reasoning_effort ?? ""; value.work_mode = work_mode
        value.execution_mode = execution_mode ?? .super
        value.worker_policy = work_mode == "single_thread" ? nil : worker_policy
        value.workspace_root = workspace_root ?? ""; value.features = features
        if let data = heartbeat_json?.data(using: .utf8), let heartbeat = try? JSONDecoder().decode(AgentHeartbeat.self, from: data) {
            value.heartbeat = heartbeat
        }
        return value
    }
}

struct AgentHeartbeat: Codable, Sendable, Equatable {
    var every: String? = nil
    var active_hours: Hours? = nil
    struct Hours: Codable, Sendable, Equatable {
        var start: String? = nil
        var end: String? = nil
        var timezone: String? = nil
    }
}

// Both creation POSTs may wait for a cold node catalog, then a separate configuration write.
let agentCreationRequestTimeout: TimeInterval = 80

struct AgentDraft: Equatable, Sendable {
    var agent_id = ""
    var display_name = ""
    var description = ""
    // A legacy description is private until the owner explicitly publishes a signature.
    enum SignatureIntent: Equatable, Sendable { case manual(String), auto }
    var signatureIntent: SignatureIntent?
    var supportsAutomaticSignature: Bool { work_mode == "global" }
    var signatureIsValid: Bool {
        guard case .manual(let text) = signatureIntent else { return true }
        return text.unicodeScalars.count <= 80 && text.rangeOfCharacter(from: CharacterSet(charactersIn: "\r\n\u{2028}\u{2029}")) == nil
    }

    var main_runtime = "dsh"
    var runtime_mode = ""
    var default_model = ""
    var model_fallbacks: [String] = []
    var reasoning_effort = ""
    var work_mode = "global"
    var execution_mode: AgentExecutionMode = .native
    var worker_policy: AgentWorkerPolicy? = nil
    var workspace_root = ""
    var skills: [String] = []
    var skills_selection_mode = "explicit_denylist"
    var fixed_tools: [String] = []
    var tool_allowlist: [String] = []
    var features: [String: Bool] = [:]
    var initial_role = ""
    var initialRoleIsValid: Bool { initial_role.utf16.count <= 2000 }
    var collaboration_scope = "team"
    var heartbeat = AgentHeartbeat()

    // Toggling back can reorder sets and materialize implicit feature defaults.
    func editableValues(capabilities: AgentCapabilities?, personal: Bool) -> AgentDraft {
        var value = self
        value.features = effectiveFeatures(capabilities: capabilities, personal: personal)
        value.skills.sort()
        value.fixed_tools = []
        value.tool_allowlist = sanitizeStaticTools(personal: personal, capabilities: capabilities).sorted()
        return value
    }

    // The API accepts a complete configuration. Preserve server edits outside the local draft.
    mutating func rebaseUneditedFields(from previous: AgentDraft, onto latest: AgentDraft) {
        if display_name == previous.display_name { display_name = latest.display_name }
        description = latest.description
        if collaboration_scope == previous.collaboration_scope { collaboration_scope = latest.collaboration_scope }
        if heartbeat == previous.heartbeat { heartbeat = latest.heartbeat }
        if execution_mode == previous.execution_mode { execution_mode = latest.execution_mode }
        if main_runtime == previous.main_runtime {
            main_runtime = latest.main_runtime
            if runtime_mode == previous.runtime_mode { runtime_mode = latest.runtime_mode }
            if default_model == previous.default_model { default_model = latest.default_model }
            if reasoning_effort == previous.reasoning_effort { reasoning_effort = latest.reasoning_effort }
            if model_fallbacks == previous.model_fallbacks { model_fallbacks = latest.model_fallbacks }
            if worker_policy == previous.worker_policy { worker_policy = latest.worker_policy }
        }
        if skills == previous.skills { skills = latest.skills }
        if tool_allowlist == previous.tool_allowlist { tool_allowlist = latest.tool_allowlist }
        for key in Set(previous.features.keys).union(latest.features.keys) where features[key] == previous.features[key] {
            features[key] = latest.features[key]
        }
    }

    func enabledSkills(candidates: [String]) -> [String] {
        candidates.filter { !skills.contains($0) }
    }
    func isFeatureEnabled(_ feature: AgentFeature) -> Bool {
        if let explicit = features[feature.key] { return explicit }
        if feature.key == "proactive_planning" && (features["task_graph"] == false || (!tool_allowlist.isEmpty && !effectiveTools.contains("task_graph"))) {
            return false
        }
        return feature.default_on
    }
    var effectiveTools: [String] {
        effectiveTools(capabilities: nil, personal: false)
    }
    func effectiveTools(capabilities: AgentCapabilities?, personal: Bool) -> [String] {
        Array(Set(effectiveSelectedTools(capabilities: capabilities) + fixed_tools + AgentCapabilities.modeFixedTools(mode: work_mode, personal: personal))).filter(supportsExecutionTool).sorted()
    }
    static let externalCliSupportedTools: Set<String> = [
        "inbox", "conversations", "read_messages", "search_messages", "threads",
        "download_attachment", "send_message", "events", "propose_event_source",
        "task_graph", "schedule_create", "schedule_list", "schedule_view", "schedule_edit",
        "delegate_worker", "read_worker", "external_credential", "dynamic_mcp",
        "memory_maintenance", "computer_use", "read", "skill",
        "agent_creation", "agent_management", "node_management"
    ]

    mutating func switchMainRuntime(to next: String) {
        guard next != main_runtime else { return }
        main_runtime = next
        runtime_mode = ""
        default_model = ""
        reasoning_effort = ""
        if next != "dsh" {
            model_fallbacks = []
            features.removeValue(forKey: "plugin_management")
            tool_allowlist.removeAll { !Self.externalCliSupportedTools.contains($0) }
        }
    }

    func payload(version: Int? = nil, creating: Bool = false, customWorkspace: Bool = false, confirmed: Bool = false, confirmScopeWiden: Bool = false, personal: Bool = false, capabilities: AgentCapabilities? = nil) -> [String: JSONValue] {
        let isExternalCli = main_runtime != "dsh"
        var cleanFeatures = features
        if isExternalCli { cleanFeatures.removeValue(forKey: "plugin_management") }
        let rawTools = sanitizeStaticTools(personal: personal, capabilities: capabilities)
        let cleanTools = isExternalCli ? rawTools.filter { Self.externalCliSupportedTools.contains($0) && (personal || ($0 != "agent_creation" && $0 != "agent_management" && $0 != "node_management")) } : rawTools
        var body: [String: JSONValue] = [
            "display_name": .string(display_name.trimmingCharacters(in: .whitespacesAndNewlines)),
            "description": .string(description),
            "main_runtime": .string(main_runtime),
            "runtime_mode": runtime_mode.isEmpty ? .null : .string(runtime_mode),
            "default_model": default_model.isEmpty ? .null : .string(default_model),
            "model_fallbacks": .array((isExternalCli ? [] : model_fallbacks).map(JSONValue.string)),
            "reasoning_effort": reasoning_effort.isEmpty ? .null : .string(reasoning_effort),
            "skills": .array(skills.map(JSONValue.string)), "skills_selection_mode": .string(skills_selection_mode),
            "tool_allowlist": .array(cleanTools.map(JSONValue.string)),
            "features": .object(cleanFeatures.mapValues(JSONValue.bool)),
            "collaboration_scope": .string(collaboration_scope)
        ]
        if work_mode != "single_thread" || personal {
            body["execution_mode"] = .string(execution_mode.rawValue)
            if let worker_policy, let data = try? JSONEncoder().encode(worker_policy), let encoded = try? JSONDecoder().decode(JSONValue.self, from: data) {
                body["worker_policy"] = encoded
            } else {
                body["worker_policy"] = .null
            }
        }
        if !personal {
            switch signatureIntent {
            case .manual(let text):
                body["signature_mode"] = .string("manual")
                body["description"] = .string(text.trimmingCharacters(in: .whitespacesAndNewlines))
            case .auto where supportsAutomaticSignature, nil where creating && supportsAutomaticSignature:
                body["signature_mode"] = .string("auto")
            default: break
            }
        }
        if confirmScopeWiden { body["confirm_scope_widen"] = .bool(true) }
        if let version { body["profile_version"] = .number(Double(version)) }
        if let data = try? JSONEncoder().encode(heartbeat), let value = try? JSONDecoder().decode(JSONValue.self, from: data) { body["heartbeat"] = value }
        if creating {
            if !initial_role.isEmpty { body["initial_role"] = .string(initial_role) }
            body["agent_id"] = .string(agent_id.trimmingCharacters(in: .whitespacesAndNewlines))
            body["work_mode"] = .string(work_mode)
            body["workspace_root"] = customWorkspace ? .string(workspace_root.trimmingCharacters(in: .whitespacesAndNewlines)) : .null
            body["confirm_existing_workspace"] = .bool(confirmed)
        }
        return body
    }

    func compatibleWorkers(_ catalog: [WorkerRuntimeCatalogItem]) -> [String] {
        catalog.filter { $0.enabled && (main_runtime == "dsh" || $0.runtime != "dsh") }.map(\.runtime)
    }

    /// The first model edit must freeze exactly the preference shown in the summary.
    func effectiveWorkerPolicy(catalog: [WorkerRuntimeCatalogItem]?) -> AgentWorkerPolicy? {
        if let worker_policy { return worker_policy }
        let enabled = compatibleWorkers(catalog ?? [])
        guard let first = enabled.first else { return nil }
        return AgentWorkerPolicy(allowed_runtimes: enabled, default_runtime: enabled.contains(main_runtime) ? main_runtime : first)
    }

    func revokedWorkerRuntimes(capabilities: AgentCapabilities?, serverRevoked: [String] = []) -> [String] {
        guard let policy = worker_policy else { return [] }
        if let catalog = capabilities?.worker_runtimes {
            let enabled = compatibleWorkers(catalog)
            return policy.allowed_runtimes.filter { !enabled.contains($0) }
        }
        return policy.allowed_runtimes.filter { serverRevoked.contains($0) || (main_runtime != "dsh" && $0 == "dsh") }
    }

    func workerPolicyValidationError(capabilities: AgentCapabilities?, personal: Bool = false, serverRevoked: [String] = []) -> String? {
        guard execution_mode == .super, work_mode != "single_thread" || personal else { return nil }
        if let catalog = capabilities?.worker_runtimes, compatibleWorkers(catalog).isEmpty {
            return AgentExecutionMode.superWorkerRequirement
        }
        guard let policy = worker_policy else { return nil }
        if policy.allowed_runtimes.isEmpty {
            return L("至少需要保留 1 个允许使用的执行引擎。", "At least one background engine must be enabled.")
        }
        let catalog = capabilities?.worker_runtimes ?? []
        let revoked = revokedWorkerRuntimes(capabilities: capabilities, serverRevoked: serverRevoked)
        if !revoked.isEmpty {
            let names = revoked.map { WorkerRuntimeOrder.displayName($0, catalog: catalog) }.joined(separator: L("、", ", "))
            return L("以下引擎已停用或与主引擎不兼容：\(names)。请先移除失效引擎后再保存。", "Disabled or incompatible: \(names). Remove them before saving.")
        }
        if !policy.allowed_runtimes.contains(policy.default_runtime) {
            return L("默认执行引擎必须在已勾选的引擎范围内。", "Default engine must be one of the enabled engines.")
        }
        for rt in policy.allowed_runtimes {
            guard let mp = policy.runtime_models?[rt] else { continue }
            let catalogEntry = catalog.first(where: { $0.runtime == rt })
            let label = WorkerRuntimeOrder.displayName(rt, catalog: catalog)
            let agentBaseDshDefault = default_model.isEmpty ? capabilities?.platform_default_model : default_model
            let entryDefault = rt == "dsh"
                ? (agentBaseDshDefault ?? catalogEntry?.default_model)
                : catalogEntry?.default_model
            let effectiveDefault = mp.default_model ?? entryDefault
            if let whitelist = mp.allowed_models {
                if whitelist.isEmpty {
                    return L("\(label) 已开启模型白名单，请至少选择 1 个允许模型。", "\(label) uses an allowlist; select at least one allowed model.")
                }
                if let explicit = mp.default_model, !whitelist.contains(explicit) {
                    return L("\(label) 的默认模型不在允许白名单内。", "\(label) default model must be in the allowlist.")
                }
                if effectiveDefault == nil || !whitelist.contains(effectiveDefault!) {
                    return L("\(label) 的允许白名单不包含引擎默认模型，请在白名单中指定一个默认模型。", "\(label) allowlist excludes the engine default; pick a default model from the allowlist.")
                }
            }
            if let effort = mp.reasoning_effort, !effort.isEmpty,
               let catalogEntry, catalogEntry.model_probe_status == "ready" || catalogEntry.model_probe_status == "cached",
               let effectiveDefault,
               let targetOpt = catalogEntry.models.first(where: { $0.id == effectiveDefault }),
               let supported = targetOpt.reasoning_efforts, !supported.isEmpty,
               !supported.contains(effort) {
                return L("\(label) 的推理强度「\(effort)」不被当前模型支持。", "\(label) reasoning effort \"\(effort)\" is not supported by the selected model.")
            }
        }
        return nil
    }
    func previewPayload(capabilities: AgentCapabilities?, creating: Bool, customWorkspace: Bool, personal: Bool = false) -> [String: JSONValue] {
        let resolvedFeatures = effectiveFeatures(capabilities: capabilities, personal: personal)
        var body: [String: JSONValue] = ["scenario": .string("direct"), "features": .object(resolvedFeatures.mapValues(JSONValue.bool)), "tool_ids": .array(effectiveTools(capabilities: capabilities, personal: personal).map(JSONValue.string)), "skill_ids": .array(skills.map(JSONValue.string)), "skills_selection_mode": .string("explicit_denylist"), "work_mode": .string(work_mode)]
        if main_runtime != "dsh" { body["main_runtime"] = .string(main_runtime) }
        if work_mode == "global" { body["execution_mode"] = .string(execution_mode.rawValue) }
        body["heartbeat_enabled"] = .bool(resolvedFeatures["heartbeat"] ?? false)
        body["cron_enabled"] = .bool(resolvedFeatures["cron_scheduling"] ?? false)
        if creating {
            body["agent_id_hint"] = .string(agent_id)
            body["workspace_mode"] = .string(customWorkspace ? "custom" : "default")
            body["workspace_root"] = customWorkspace ? .string(workspace_root) : .null
        }
        return body
    }
}

struct AgentNode: Codable, Identifiable, Sendable {
    var node_id: String; var owner_id: String; var node_name: String; var status: String; var alias: String?
    var id: String { node_id }
    var name: String { alias.flatMap { $0.isEmpty ? nil : $0 } ?? node_name }
}
struct AgentOption: Codable, Identifiable, Sendable {
    var name: String; var description: String?; var default_on: Bool?; var enabled: Bool?; var location: String?; var source_group: String?
    var plugin_bundle: String?; var plugin_title: JSONValue?
    var id: String { location ?? name }
    var localizedPluginTitle: String? {
        if let plugin_title {
            if let string = plugin_title.stringValue, !string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return string }
            if let values = plugin_title.objectValue {
                let candidate = values[L("zh", "en")]?.stringValue ?? values[L("zh-CN", "en-US")]?.stringValue ?? values["en"]?.stringValue ?? values.sorted { $0.key < $1.key }.first?.value.stringValue
                if let candidate, !candidate.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return candidate }
            }
        }
        if let plugin_bundle, !plugin_bundle.isEmpty { return plugin_bundle }
        return nil
    }
    func skillGroup(workspaceRoot: String) -> String {
        if let source_group { return source_group }
        let path = (location ?? "").replacingOccurrences(of: "\\", with: "/")
        let root = workspaceRoot.replacingOccurrences(of: "\\", with: "/")
        if !root.isEmpty, path.hasPrefix(root.hasSuffix("/") ? root : root + "/") { return "workspace" }
        if default_on == true || path.contains("/.agents/skills/") || path.contains("/.nanoassistant/builtin-skills/") || path.contains("/.nanoassistant/skills/") { return "global" }
        return "compatibility"
    }
}
struct AgentModelOption: Codable, Identifiable, Sendable {
    var name: String; var provider: String?; var reasoning: Reasoning?
    var display_name: String?; var provider_display_name: String?
    var id: String { name }
    var displayLabel: String {
        let model = display_name ?? name.split(separator: "/", maxSplits: 1).last.map(String.init) ?? name
        return model + ((provider_display_name ?? provider).map { " · " + $0 } ?? "")
    }
    struct Reasoning: Codable, Sendable, Equatable { var kind: String; var `default`: String?; var levels: [String]? }
}
struct AgentFeature: Codable, Identifiable, Sendable {
    var key: String; var roles: [String]? = nil; var modes: [String]? = nil; var label_i18n: String; var help_i18n: String; var default_on: Bool; var available: Bool; var requires: Requirements
    struct Requirements: Codable, Sendable {
        var features: [String]; var tools: [String]; var skills: [String]
        func values(for kind: String) -> [String] { kind == "feature" ? features : kind == "tool" ? tools : skills }
    }
    var id: String { key }
}
struct DesktopPermissions: Codable, Sendable, Equatable {
    var platform: String
    var available: Bool
    var state: String? = nil
    var accessibility: Bool? = nil
    var screen_recording: Bool? = nil
    var app_name: String? = nil
    var install_source: String? = nil
    var message: String? = nil

    var isSupportedPlatform: Bool {
        platform == "darwin" || platform == "win32"
    }

    var resolvedState: String {
        guard isSupportedPlatform else { return "unsupported" }
        if platform == "win32" {
            if state == "needs_permissions" {
                return available ? "ready" : "start_failed"
            }
            if let state, !state.isEmpty { return state }
            return available ? "ready" : "start_failed"
        }
        if let state, !state.isEmpty { return state }
        if available && accessibility == true && screen_recording == true { return "ready" }
        return available ? "needs_permissions" : "start_failed"
    }

    var needsAttention: Bool {
        ["needs_permissions", "start_failed", "not_installed"].contains(resolvedState)
    }

    var needsPermissionBadge: Bool {
        resolvedState == "needs_permissions"
    }

    var needsRecoveryBadge: Bool {
        resolvedState == "start_failed" || resolvedState == "not_installed"
    }

    var displayAppName: String {
        let trimmed = app_name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? "Cua Driver" : trimmed
    }
}

struct DesktopControlEnsureRequest: Encodable, Sendable, IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.controlEnsureDesktopControl]
    var repair: Bool = true
}

struct DesktopControlEnsureResponse: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlEnsureDesktopControl]
    var node_id: String
    var desktop_permissions: DesktopPermissions
    var recovered: Bool
}

struct AgentPendingOperation: Codable, Sendable, Equatable {
    var operation_id: String
    var status: String
    var changed_keys: [String]? = nil
    var reason: String? = nil
    var started_at: String? = nil
}

struct AgentCapabilities: Codable, Sendable {
    var inherited_approval_rules: String? = nil
    var fixed_tools: [String]? = nil
    var node_id: String; var models: [AgentModelOption]; var skills: [AgentOption]; var tools: [AgentOption]
    var platform_default_model: String?; var tool_approval_model: String? = nil; var default_workspace_template: String?; var features: [AgentFeature]
    var worker_runtimes: [WorkerRuntimeCatalogItem]? = nil
    var main_runtimes: [WorkerRuntimeCatalogItem]? = nil
    var guardrail: GuardrailStatus? = nil
    var desktop_permissions: DesktopPermissions? = nil
    func featuresForMode(mode: String, personal: Bool = false, mainRuntime: String = "dsh") -> [AgentFeature] {
        let role = personal ? "personal" : "root"
        let effectiveMode = personal ? "global" : (mode == "single_thread" ? "single_thread" : "global")
        return features.filter { feature in
            if mainRuntime != "dsh" && feature.key == "plugin_management" { return false }
            let roleMatch = feature.roles.map { $0.contains(role) } ?? true
            let modeMatch = feature.modes.map { $0.contains(effectiveMode) } ?? (personal || effectiveMode == "global" || feature.key != "proactive_planning")
            return roleMatch && modeMatch
        }
    }
}
struct AgentPrompt: Decodable, Sendable { var prompt: String }
struct AgentChatCreated: Decodable, Sendable { var id: String }
struct AgentHeartbeatDocument: Decodable, Sendable { var content: String; var node_online: Bool }
struct AgentCronJob: Decodable, Sendable, Identifiable {
    var id: String; var name: String; var schedule: [String: JSONValue]; var instruction: String; var status: String; var enabled: Bool; var delete_after_run: Bool
}
struct AgentSkillUsage: Decodable, Sendable {
    var agent_id: String; var node_id: String?; var node_online: Bool; var skills: [Skill]; var heatmap_data: [Int]; var health: Health
    var statistics_since: String?; var period_start: String; var period_end: String
    var totalCalls: Int { skills.reduce(0) { $0 + $1.use_count } }
    var periodCalls: Int { heatmap_data.reduce(0, +) }
    struct Day: Identifiable { let date: String; let count: Int; var id: String { date } }
    func days(values: [Int], since: String?) -> [Day] {
        guard let since, let start = ISO8601DateFormatter().date(from: period_start + "T00:00:00Z") else { return [] }
        let formatter = ISO8601DateFormatter()
        return values.enumerated().compactMap { index, count in
            let date = String(formatter.string(from: start.addingTimeInterval(Double(index) * 86400)).prefix(10))
            return date >= String(since.prefix(10)) && date <= period_end ? Day(date: date, count: count) : nil
        }
    }
    struct Skill: Decodable, Identifiable, Sendable {
        var skill_id: String; var name: String; var source: String; var state: String; var use_count: Int
        var statistics_since: String?
        var last_used_at: String?; var created_at: String?; var archived_at: String?; var archive_error: String?
        var session_refs: [SessionRef]; var recent_call_keys: [String]; var trend_buckets: [Int]
        var id: String { skill_id }
    }
    struct SessionRef: Decodable, Sendable { var session_id: String?; var tool_call_id: String?; var timestamp: String? }
    struct Health: Decodable, Sendable { var created_auto_total: Int; var active_auto_total: Int; var used_auto_total: Int }
}

func agentPath(_ id: String) -> String { "/im/v1/agents/" + agentSegment(id) }
func agentSegment(_ id: String) -> String { id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? id }

extension JSONValue {
    var agentObject: [String: JSONValue] { if case .object(let value) = self { return value }; return [:] }
    var agentArray: [JSONValue] { if case .array(let value) = self { return value }; return [] }
    var agentString: String { if case .string(let value) = self { return value }; return "" }
}

/// Only the selected computer's main-runtime catalog can authorize a new choice.
struct MainRuntimeCatalog {
    let hasAPI: Bool
    let external: [WorkerRuntimeCatalogItem]

    init(hasAPI: Bool, entries: [WorkerRuntimeCatalogItem]?) {
        self.hasAPI = hasAPI
        external = (entries ?? []).filter { $0.runtime != "dsh" }
    }

    var ready: [WorkerRuntimeCatalogItem] { external.filter { $0.ready_for_main == true } }
    var hasReadyRuntime: Bool { hasAPI || !ready.isEmpty }

    func unavailableReason(_ runtime: String) -> String? {
        if allows(runtime) { return nil }
        if runtime == "dsh" { return "no_llm_api" }
        return entry(runtime)?.unready_reason ?? "unknown"
    }

    func allows(_ runtime: String) -> Bool {
        runtime == "dsh" ? hasAPI : ready.contains { $0.runtime == runtime }
    }

    func resolve(_ runtime: String) -> String {
        if allows(runtime) { return runtime }
        return hasAPI ? "dsh" : ready.first?.runtime ?? "dsh"
    }

    func entry(_ runtime: String) -> WorkerRuntimeCatalogItem? {
        external.first { $0.runtime == runtime }
    }
}

func preferredAPIModel(_ models: [String], preferred: String?) -> String? {
    if let preferred, models.contains(preferred) { return preferred }
    return models.first
}

extension AgentCapabilities {
    var runtimeCatalog: MainRuntimeCatalog {
        .init(hasAPI: !models.isEmpty, entries: main_runtimes ?? worker_runtimes)
    }

    func models(for runtime: String) -> [AgentModelOption] {
        if runtime == "dsh" { return models }
        return (runtimeCatalog.entry(runtime)?.models ?? []).map { option in
            let reasoning: AgentModelOption.Reasoning? = option.reasoning_efforts?.isEmpty == false
                ? .init(kind: "selectable", default: option.default_reasoning_effort ?? option.reasoning_efforts?.first, levels: option.reasoning_efforts)
                : nil
            return AgentModelOption(name: option.id, reasoning: reasoning, display_name: option.display_name)
        }
    }

    func defaultModel(for runtime: String) -> String? {
        guard runtime == "dsh" else { return runtimeCatalog.entry(runtime)?.default_model }
        return preferredAPIModel(models.map(\.name), preferred: platform_default_model)
    }
}

extension AgentDraft {
    /// Refresh only unsaved choices. A temporarily missing catalog item must not rewrite stored settings.
    mutating func revalidateModel(in value: AgentCapabilities, saved: AgentDraft? = nil) {
        if let saved, saved.main_runtime == main_runtime, saved.default_model == default_model,
           saved.reasoning_effort == reasoning_effort { return }
        let options = value.models(for: main_runtime)
        if !default_model.isEmpty, !options.contains(where: { $0.name == default_model }) {
            default_model = ""
            reasoning_effort = ""
        }
        if main_runtime == "dsh", default_model.isEmpty {
            default_model = value.defaultModel(for: main_runtime) ?? ""
        }
        let effective = default_model.isEmpty ? value.defaultModel(for: main_runtime) : default_model
        let reasoning = options.first { $0.name == effective }?.reasoning
        if reasoning?.kind != "selectable" || reasoning?.levels?.contains(reasoning_effort) != true {
            reasoning_effort = ""
        }
    }
}
