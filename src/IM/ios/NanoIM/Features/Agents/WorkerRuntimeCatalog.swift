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
    var guardrail: GuardrailStatus? = nil
}

extension NodeWorkersRefreshResponse: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlRefreshWorkers]
}

extension NodeRuntimeSettingsResponse: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlUpdateRuntimeSettings]
}
