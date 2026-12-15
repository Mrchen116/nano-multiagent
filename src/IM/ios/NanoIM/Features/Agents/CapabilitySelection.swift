import Foundation

struct CapabilityTarget: Codable, Equatable, Sendable {
    var kind: String
    var name: String
}
struct CapabilityAction: Codable, Sendable {
    var kind: String
    var name: String
    var enabled: Bool
    var target: CapabilityTarget { .init(kind: kind, name: name) }
}
struct CapabilityBlock: Codable, Equatable, Sendable {
    var code: String
    var target: CapabilityTarget
    var required_by: [String]? = nil
    var plugin: String? = nil
    var message: String {
        switch code {
        case "required_by_feature":
            if let owner = required_by?.first, required_by?.count == 1 { return L("请先关闭「", "Turn off “") + agentFeatureName(owner) + L("」", "” first") }
            return L("请先关闭使用此项的功能，再调整此项", "Turn off the features using this capability first")
        case "provided_by_plugin":
            if let plugin, !plugin.isEmpty {
                return L("此工具由插件「\(plugin)」提供，请在「插件」页关闭", "Provided by plugin “\(plugin)”. Turn it off in Plugins")
            }
            return L("此工具由当前 Agent 已启用的插件提供，请在「插件」页关闭", "Provided by an enabled plugin for this Agent. Turn it off in Plugins")
        case "plugin_requires_manager":
            if let plugin, !plugin.isEmpty {
                return L("此工具由插件「\(plugin)」提供，需先开启「插件开发与管理」或 plugin_manager", "Provided by plugin “\(plugin)”. Enable Plugin development & management or plugin_manager first")
            }
            return L("此 Agent 插件工具需先开启「插件开发与管理」或 plugin_manager", "Enable Plugin development & management or plugin_manager to use this Agent plugin tool")
        case "fixed_capability": return L("这是当前模式的基础能力，不能关闭", "This capability is required by the current mode")
        case "active_tasks": return L("还有进行中或等待中的任务，请先暂停或结束这些任务，再关闭 Task", "Pause or finish active and waiting tasks before turning off Task")
        case "active_schedules": return L("还有生效中的定时任务，请先停用或删除这些安排，再关闭 Cron", "Disable or delete active schedules before turning off Cron")
        case "capability_busy": return L("该能力正在使用中，请稍后再试", "This capability is in use. Try again shortly")
        default: return L("暂时无法确认能力状态，请稍后再试", "Capability status is unavailable. Try again shortly")
        }
    }
}
struct CapabilityUsage: Decodable, Sendable {
    var checked_at: String
    var active_tasks: Int
    var active_schedules: Int
    var busy: [CapabilityTarget]
    func blocks(removing targets: [CapabilityTarget]) -> [CapabilityBlock] {
        targets.compactMap { target in
            if target.name == "task_graph" && active_tasks > 0 { return .init(code: "active_tasks", target: target) }
            if target.kind == "feature" && target.name == "cron_scheduling" && active_schedules > 0 { return .init(code: "active_schedules", target: target) }
            return busy.contains(target) ? .init(code: "capability_busy", target: target) : nil
        }
    }
}

extension AgentDraft {
    // A catalog or saved snapshot can still describe the other execution mode.
    func supportsExecutionTool(_ name: String) -> Bool {
        execution_mode == .super || (name != "delegate_worker" && name != "read_worker")
    }

    func skillOptions(capabilities: AgentCapabilities?, personal: Bool) -> [AgentOption] {
        let computer = effectiveFeatures(capabilities: capabilities, personal: personal)["computer_use"] == true
        return (capabilities?.skills ?? []).filter {
            $0.name != "skill-creator"
                && (personal || work_mode == "global" || !["nano-proactive-care", "nano-event-source-development"].contains($0.name))
                && ($0.name != "nano-computer-use" || computer)
        }
    }

    func toolOptions(capabilities: AgentCapabilities?, personal: Bool) -> (options: [AgentOption], enabled: Set<String>, missing: [String]) {
        let fixed = capabilities?.fixedTools(mode: work_mode, personal: personal) ?? AgentCapabilities.modeFixedTools(mode: work_mode, personal: personal)
        let selected = effectiveSelectedTools(capabilities: capabilities)
        let base = (capabilities?.tools ?? []).filter {
            supportsExecutionTool($0.name) && $0.name != "memory" && (main_runtime == "dsh" || Self.externalCliSupportedTools.contains($0.name))
        }
        let options = base + fixed.filter { name in supportsExecutionTool(name) && name != "memory" && !base.contains { $0.name == name } }.map { AgentOption(name: $0) }
        let enabled = options.filter { option in
            if fixed.contains(option.name) { return true }
            if option.source_group == "workspace" { return selected.contains("plugin_manager") && option.enabled != false }
            return selected.contains(option.name)
        }
        let missing = sanitizeStaticTools(personal: personal, capabilities: capabilities).filter { tool in
            tool != "memory" && !options.contains { $0.name == tool }
        }
        return (options, Set(enabled.map(\.name)), missing)
    }

    func skillSelected(_ name: String) -> Bool {
        !skills.contains(name)
    }

    func isImplicitLegacyComputerUse(capabilities: AgentCapabilities?, personal: Bool = false) -> Bool {
        let definitions = capabilities?.featuresForMode(mode: work_mode, personal: personal) ?? []
        guard let computerFeature = definitions.first(where: { $0.key == "computer_use" }),
              features["computer_use"] == nil else { return false }
        let hasTool = tool_allowlist.contains("computer_use")
        let notExplicitlyDenied = skillSelected("nano-computer-use")
        let toolsAvailable = capabilities.map { caps in computerFeature.requires.tools.allSatisfy { req in caps.tools.contains { $0.name == req } } } ?? true
        let skillsAvailable = capabilities.map { caps in computerFeature.requires.skills.allSatisfy { req in caps.skills.contains { $0.name == req } } } ?? true
        return hasTool && notExplicitlyDenied && toolsAvailable && skillsAvailable
    }

    func effectiveFeatures(capabilities: AgentCapabilities?, personal: Bool = false) -> [String: Bool] {
        let definitions = capabilities?.featuresForMode(mode: work_mode, personal: personal) ?? []
        var result = Dictionary(uniqueKeysWithValues: definitions.map { ($0.key, features[$0.key] ?? $0.default_on) })
        for (key, value) in features where result[key] == nil && !["memory_curation", "skill_creation"].contains(key) && (personal || work_mode == "global" || key != "proactive_planning") {
            result[key] = value
        }
        if definitions.contains(where: { $0.key == "proactive_planning" }),
           features["proactive_planning"] == nil,
           (result["task_graph"] == false || !tool_allowlist.contains("task_graph")) {
            result["proactive_planning"] = false
        }
        if let pluginFeature = definitions.first(where: { $0.key == "plugin_management" }), features["plugin_management"] == nil {
            let hasManager = tool_allowlist.contains("plugin_manager")
            let hasSkills = pluginFeature.requires.skills.allSatisfy { skillSelected($0) }
            let toolsAvailable = capabilities.map { caps in pluginFeature.requires.tools.allSatisfy { req in caps.tools.contains { $0.name == req } } } ?? true
            let skillsAvailable = capabilities.map { caps in pluginFeature.requires.skills.allSatisfy { req in caps.skills.contains { $0.name == req } } } ?? true
            result["plugin_management"] = hasManager && hasSkills && toolsAvailable && skillsAvailable
        }
        if definitions.contains(where: { $0.key == "computer_use" }), features["computer_use"] == nil {
            result["computer_use"] = isImplicitLegacyComputerUse(capabilities: capabilities, personal: personal)
        }
        return result
    }

    func isComputerUseSkillActive(capabilities: AgentCapabilities?, personal: Bool = false) -> Bool {
        let effective = effectiveFeatures(capabilities: capabilities, personal: personal)
        guard effective["computer_use"] == true else { return false }
        return skillSelected("nano-computer-use")
    }

    func effectiveSelectedTools(capabilities: AgentCapabilities?) -> [String] {
        var result = tool_allowlist
        if features["plugin_management"] == nil, result.contains("plugin_manager") {
            for name in ["cordis_inspect_list", "cordis_inspect_query"] where (capabilities?.tools.contains { $0.name == name } ?? true) && !result.contains(name) {
                result.append(name)
            }
        }
        return result
    }

    func sanitizeStaticTools(personal: Bool = false, capabilities: AgentCapabilities? = nil) -> [String] {
        let excluded = Set(
            AgentCapabilities.modeFixedTools(mode: work_mode, personal: personal)
            + ["notes", "history", "new_context", "get_context_remaining"]
            + (capabilities?.tools.filter { $0.source_group == "workspace" }.map(\.name) ?? [])
        )
        var seen = Set<String>()
        return tool_allowlist.compactMap { raw in
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, !excluded.contains(trimmed), seen.insert(trimmed).inserted else { return nil }
            return trimmed
        }
    }

    mutating func changeCapabilities(_ actions: [CapabilityAction], capabilities: AgentCapabilities, personal: Bool = false) -> [CapabilityBlock] {
        var candidate = self
        for action in actions {
            let blocks = candidate.changeCapability(action, capabilities: capabilities, personal: personal)
            if !blocks.isEmpty { return blocks }
        }
        self = candidate
        return []
    }

    func removingCapabilities(from previous: AgentDraft, capabilities: AgentCapabilities, personal: Bool = false) -> [CapabilityTarget] {
        let prevFeatures = previous.effectiveFeatures(capabilities: capabilities, personal: personal)
        let nextFeatures = effectiveFeatures(capabilities: capabilities, personal: personal)
        let prevTools = previous.effectiveSelectedTools(capabilities: capabilities)
        let nextTools = effectiveSelectedTools(capabilities: capabilities)
        let fixed = capabilities.fixedTools(mode: work_mode, personal: personal)
        let definitions = capabilities.featuresForMode(mode: work_mode, personal: personal)
        return definitions.filter { prevFeatures[$0.key] == true && nextFeatures[$0.key] != true }.map { .init(kind: "feature", name: $0.key) }
        + prevTools.filter { !nextTools.contains($0) && !fixed.contains($0) }.map { .init(kind: "tool", name: $0) }
        + capabilities.skills.map(\.name).filter { name in
            let prevEnabled = name == "nano-computer-use"
                ? previous.isComputerUseSkillActive(capabilities: capabilities, personal: personal)
                : previous.skillSelected(name)
            let nextEnabled = name == "nano-computer-use"
                ? isComputerUseSkillActive(capabilities: capabilities, personal: personal)
                : skillSelected(name)
            return prevEnabled && !nextEnabled
        }.map { .init(kind: "skill", name: $0) }
    }
    /// Applies the dependency data supplied by the owning node without inferring a feature from a tool.
    mutating func changeCapability(_ action: CapabilityAction, capabilities: AgentCapabilities, personal: Bool = false) -> [CapabilityBlock] {
        var next = self
        let definitions = capabilities.featuresForMode(mode: work_mode, personal: personal)
        let fixed = capabilities.fixedTools(mode: work_mode, personal: personal)
        if action.kind == "tool", let option = capabilities.tools.first(where: { $0.name == action.name && $0.source_group == "workspace" }) {
            let active = fixed.contains(action.name) || (effectiveSelectedTools(capabilities: capabilities).contains("plugin_manager") && option.enabled != false)
            let code = (!action.enabled || active) ? "provided_by_plugin" : "plugin_requires_manager"
            return [.init(code: code, target: action.target, plugin: option.localizedPluginTitle)]
        }
        next.features = effectiveFeatures(capabilities: capabilities, personal: personal)
        next.tool_allowlist = effectiveSelectedTools(capabilities: capabilities)
        func owners(_ target: CapabilityTarget, _ draft: AgentDraft) -> [String] {
            definitions.filter { feature in
                draft.features[feature.key] == true && feature.requires.values(for: target.kind).contains(target.name)
            }.map(\.key)
        }
        if !action.enabled {
            let required = owners(action.target, next)
            if !required.isEmpty { return [.init(code: "required_by_feature", target: action.target, required_by: required)] }
            if action.kind == "tool" && fixed.contains(action.name) { return [.init(code: "fixed_capability", target: action.target)] }
        }
        func setSkill(_ name: String, _ enabled: Bool, _ draft: inout AgentDraft) {
            draft.skills_selection_mode = "explicit_denylist"
            if enabled {
                draft.skills.removeAll { $0 == name }
            } else if !draft.skills.contains(name) {
                draft.skills.append(name)
            }
        }
        let preserveUnavailableDreaming = !(action.kind == "feature" && action.name == "dreaming") && definitions.contains { feature in
            feature.key == "dreaming" && next.features[feature.key] == true && feature.requires.tools.contains { name in !next.tool_allowlist.contains(name) || !capabilities.tools.contains { $0.name == name } }
        }
        if action.kind == "feature" {
            guard let feature = definitions.first(where: { $0.key == action.name }) else { return [.init(code: "capability_unavailable", target: action.target)] }
            next.features[action.name] = action.enabled
            if action.enabled {
                var changed = true
                while changed {
                    changed = false
                    for item in definitions where next.features[item.key] == true {
                        for key in item.requires.features where next.features[key] != true { next.features[key] = true; changed = true }
                    }
                }
                for item in definitions where next.features[item.key] == true && !(preserveUnavailableDreaming && item.key == "dreaming") {
                    for name in item.requires.tools where !next.tool_allowlist.contains(name) { next.tool_allowlist.append(name) }
                    for name in item.requires.skills { setSkill(name, true, &next) }
                }
            } else if feature.key != "dreaming" {
                // Closing automatic Dreaming keeps ordinary memory read/write tools.
                for name in feature.requires.tools where !fixed.contains(name) && owners(.init(kind: "tool", name: name), next).isEmpty { next.tool_allowlist.removeAll { $0 == name } }
                for name in feature.requires.skills where owners(.init(kind: "skill", name: name), next).isEmpty { setSkill(name, false, &next) }
            }
        } else if action.kind == "tool" {
            if action.enabled { if !next.tool_allowlist.contains(action.name) { next.tool_allowlist.append(action.name) } }
            else { next.tool_allowlist.removeAll { $0 == action.name } }
        } else { setSkill(action.name, action.enabled, &next) }
        var blocks: [CapabilityBlock] = []
        for feature in definitions where next.features[feature.key] == true && !(preserveUnavailableDreaming && feature.key == "dreaming") {
            for kind in ["feature", "tool", "skill"] {
                for name in feature.requires.values(for: kind) {
                    let available = kind == "feature" ? definitions.contains { $0.key == name } : kind == "tool" ? capabilities.tools.contains { $0.name == name } : capabilities.skills.contains { $0.name == name }
                    let selected = kind == "feature" ? next.features[name] == true : kind == "tool" ? next.tool_allowlist.contains(name) || fixed.contains(name) : next.enabledSkills(candidates: [name]).contains(name)
                    if !available || !selected {
                        let code = available ? "required_by_feature" : "capability_unavailable"
                        let target = CapabilityTarget(kind: kind, name: name)
                        if let index = blocks.firstIndex(where: { $0.code == code && $0.target == target }) { blocks[index].required_by?.append(feature.key) }
                        else { blocks.append(.init(code: code, target: target, required_by: [feature.key])) }
                    }
                }
            }
        }
        if blocks.isEmpty { self = next }
        return blocks
    }
    mutating func initializeCapabilities(_ capabilities: AgentCapabilities, personal: Bool = false) {
        fixed_tools = capabilities.fixed_tools ?? []
        let definitions = capabilities.featuresForMode(mode: work_mode, personal: personal)
        features = Dictionary(uniqueKeysWithValues: definitions.map { ($0.key, $0.default_on) })
        for feature in definitions where feature.default_on { _ = changeCapability(.init(kind: "feature", name: feature.key, enabled: true), capabilities: capabilities, personal: personal) }
        tool_allowlist = sanitizeStaticTools(personal: personal, capabilities: capabilities)
    }
    mutating func restoreCapabilities(_ blocks: [CapabilityBlock], capabilities: AgentCapabilities, personal: Bool = false) {
        for block in blocks where block.code != "capability_unavailable" {
            let name = block.target.name
            if block.target.kind == "feature" { features[name] = true }
            if block.target.kind == "tool" && !tool_allowlist.contains(name) { tool_allowlist.append(name) }
            if block.target.kind == "skill" {
                skills_selection_mode = "explicit_denylist"
                skills.removeAll { $0 == name }
            }
        }
        let definitions = capabilities.featuresForMode(mode: work_mode, personal: personal)
        let resolved = effectiveFeatures(capabilities: capabilities, personal: personal)
        if let feature = definitions.first(where: { resolved[$0.key] ?? $0.default_on }) { _ = changeCapability(.init(kind: "feature", name: feature.key, enabled: true), capabilities: capabilities, personal: personal) }
        tool_allowlist = sanitizeStaticTools(personal: personal, capabilities: capabilities)
    }
}

extension AgentCapabilities {
    static func modeFixedTools(mode: String, personal: Bool = false) -> [String] {
        guard mode == "global" else { return [] }
        return ["inbox", "conversations", "read_messages", "search_messages", "threads", "send_message", "download_attachment", "delegate_worker", "read_worker"] + (personal ? ["personal_sources", "send_user_message"] : [])
    }

    func fixedTools(mode: String, personal: Bool = false) -> [String] {
        Array(Set((fixed_tools ?? []) + Self.modeFixedTools(mode: mode, personal: personal)))
    }
}
