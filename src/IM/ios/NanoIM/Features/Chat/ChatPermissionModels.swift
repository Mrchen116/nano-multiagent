import Foundation

struct ChatPermissionOption: Codable, Sendable, Identifiable {
    var id: String
    var label: String
    var description: String

    init(id: String, label: String = "", description: String = "") {
        self.id = id
        self.label = label
        self.description = description
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        label = try c.decodeIfPresent(String.self, forKey: .label) ?? id
        description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
    }
}

struct ChatPermissionWorker: Codable, Sendable, Equatable {
    var workerId: String
    var label: String
    var runtime: String
    var runtime_display_name: String?
    var runtimeDisplayName: String?
    var isMainAgent: Bool?
}

struct ChatPermission: Codable, Sendable, Identifiable {
    var request_id: String
    var call_id: String?
    var tool_name: String
    var tool_input: JSONValue
    var question: String
    var options: [ChatPermissionOption]
    var status: String
    var decided_by: String?
    var decision: String?
    var reason: String?
    var agent_id: String?
    var action_kind: String?
    var action_title: String?
    var locations: [String]?
    var reason_code: String?
    var request_reason: String?
    var decision_reason: String?
    var expires_at: Double?
    var worker: ChatPermissionWorker?
    var id: String { request_id }

    init(
        request_id: String,
        call_id: String? = nil,
        tool_name: String = "",
        tool_input: JSONValue = .object([:]),
        question: String = "",
        options: [ChatPermissionOption] = [],
        status: String = "pending",
        decided_by: String? = nil,
        decision: String? = nil,
        reason: String? = nil,
        agent_id: String? = nil,
        action_kind: String? = nil,
        action_title: String? = nil,
        locations: [String]? = nil,
        reason_code: String? = nil,
        request_reason: String? = nil,
        decision_reason: String? = nil,
        expires_at: Double? = nil,
        worker: ChatPermissionWorker? = nil
    ) {
        self.request_id = request_id
        self.call_id = call_id
        self.tool_name = tool_name
        self.tool_input = tool_input
        self.question = question
        self.options = options
        self.status = status
        self.decided_by = decided_by
        self.decision = decision
        self.reason = reason
        self.agent_id = agent_id
        self.action_kind = action_kind
        self.action_title = action_title
        self.locations = locations
        self.reason_code = reason_code
        self.request_reason = request_reason
        self.decision_reason = decision_reason
        self.expires_at = expires_at
        self.worker = worker
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        request_id = try c.decode(String.self, forKey: .request_id)
        call_id = try c.decodeIfPresent(String.self, forKey: .call_id)
        tool_name = try c.decodeIfPresent(String.self, forKey: .tool_name) ?? ""
        tool_input = try c.decodeIfPresent(JSONValue.self, forKey: .tool_input) ?? .object([:])
        question = try c.decodeIfPresent(String.self, forKey: .question) ?? ""
        options = try c.decodeIfPresent([ChatPermissionOption].self, forKey: .options) ?? []
        status = try c.decodeIfPresent(String.self, forKey: .status) ?? "pending"
        decided_by = try c.decodeIfPresent(String.self, forKey: .decided_by)
        decision = try c.decodeIfPresent(String.self, forKey: .decision)
        reason = try c.decodeIfPresent(String.self, forKey: .reason)
        agent_id = try c.decodeIfPresent(String.self, forKey: .agent_id)
        action_kind = try c.decodeIfPresent(String.self, forKey: .action_kind)
        action_title = try c.decodeIfPresent(String.self, forKey: .action_title)
        locations = try c.decodeIfPresent([String].self, forKey: .locations)
        reason_code = try c.decodeIfPresent(String.self, forKey: .reason_code)
        request_reason = try c.decodeIfPresent(String.self, forKey: .request_reason)
        decision_reason = try c.decodeIfPresent(String.self, forKey: .decision_reason)
        expires_at = try c.decodeIfPresent(Double.self, forKey: .expires_at)
        worker = try c.decodeIfPresent(ChatPermissionWorker.self, forKey: .worker)
    }
}
