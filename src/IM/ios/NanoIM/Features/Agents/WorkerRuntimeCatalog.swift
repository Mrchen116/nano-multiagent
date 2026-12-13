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
    var id: String { runtime }
}

struct NodeWorkersRefreshResponse: Decodable, Sendable {
    var node_id: String
    var worker_runtimes: [WorkerRuntimeCatalogItem]
}

struct NodeRuntimeSettingsResponse: Decodable, Sendable, Equatable {
    var node_id: String
    var worker_runtimes: [WorkerRuntimeCatalogItem]
    var tool_approval_model: String? = nil
}

extension NodeWorkersRefreshResponse: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlRefreshWorkers]
}

extension NodeRuntimeSettingsResponse: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlUpdateRuntimeSettings]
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
        runtime == "dsh" ? platform_default_model : runtimeCatalog.entry(runtime)?.default_model
    }
}
