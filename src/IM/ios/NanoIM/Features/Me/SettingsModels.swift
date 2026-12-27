import Foundation

struct SettingsAccount: Codable, Sendable, Equatable {
    let id: String
    let user_id: String
    let username: String
    var display_name: String
    var avatar_version: String? = nil
    let owner_id: String
    let owned_node_ids: [String]
    var default_entry_node_id: String?
    var locale: String
    let created_at: String
    var signature: String? = nil
}

struct SettingsAccountUpdate: Encodable, Sendable {
    let display_name: String
    let default_entry_node_id: String?
    let locale: String

    var signature: String? = nil

    static func validSignature(_ value: String) -> Bool {
        value.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars.count <= 80
            && value.rangeOfCharacter(from: .newlines) == nil
    }

    // Preserve the Web account-update shape when explicitly clearing the default device.
    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(display_name, forKey: .display_name)
        try values.encode(default_entry_node_id, forKey: .default_entry_node_id)
        try values.encode(locale, forKey: .locale)
        try values.encodeIfPresent(signature, forKey: .signature)
    }
    private enum CodingKeys: String, CodingKey { case display_name, default_entry_node_id, locale, signature }
}

struct SettingsNode: Codable, Sendable, Identifiable, Equatable {
    let node_id: String
    let owner_id: String
    let node_name: String
    let status: String
    let last_heartbeat_at: String
    let agent_count: Int
    let version: String
    var relay_enabled: Bool
    var reporting_enabled: Bool
    var alias: String?
    let last_error: String?
    var update: ComputerUpdate? = nil
    var id: String { node_id }
    var name: String { alias?.isEmpty == false ? alias! : node_name }
}

struct SettingsNodeUpdate: Encodable, Sendable, Equatable {
    var alias: String
    var relay_enabled: Bool
    var reporting_enabled: Bool
    init(_ node: SettingsNode) {
        alias = node.alias ?? ""
        relay_enabled = node.relay_enabled
        reporting_enabled = node.reporting_enabled
    }
}

struct SettingsPolicy: Codable, Sendable, Equatable {
    var default_model: String
    var max_turn_per_run: Int
    var max_attachment_size_mb: Int
    var retention_days: Int
    var audit_level: String
    var rate_limit_per_min: Int
    var valid: Bool {
        !default_model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
        max_turn_per_run > 0 && max_attachment_size_mb > 0 && retention_days > 0 && rate_limit_per_min > 0
    }
}

struct SettingsCapacity: Codable, Sendable {
    struct Usage: Codable, Sendable {
        let used_bytes: Int64
        let reserved_bytes: Int64
        let limit_bytes: Int64
        let full: Bool
        let owner_id: String?
        let username: String?
        let display_name: String?
    }
    let service: Usage
    let owners: [Usage]
}

struct SettingsMember: Codable, Sendable, Identifiable {
    let id: String
    let username: String
    let display_name: String
    var avatar_version: String? = nil
    var membership_status: String
    let is_company_admin: Bool
    var team_role: String? = nil
    let node_count: Int
    let agent_count: Int
    var name: String { display_name.isEmpty ? username : display_name }
}

struct SettingsMemberPage: Codable, Sendable {
    let members: [SettingsMember]
    let next_cursor: String?
}

struct SettingsBinding: Codable, Sendable {
    let node_id: String
    let node_name: String
    let agents: [String]
    let state: String
}

struct SettingsBindingState: Codable, Sendable { let state: String }
struct SettingsBindingRequest: Encodable, Sendable { let browser_token: String }
struct SettingsActionBody: Encodable, Sendable {}

/// Extract only a binding secret for this server; never navigate to the pasted URL.
enum SettingsBindingLink {
    enum Invalid: Error { case invalidLink }
    static func token(from text: String, server: URL) throws -> String {
        guard let url = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              let expected = URLComponents(url: server, resolvingAgainstBaseURL: false),
              url.scheme?.lowercased() == expected.scheme?.lowercased(),
              url.host?.lowercased() == expected.host?.lowercased(),
              effectivePort(url) == effectivePort(expected),
              url.user == nil, url.password == nil,
              url.path == "/bind/confirm", url.query == nil,
              let fragment = url.fragment else { throw Invalid.invalidLink }
        var fragmentQuery = URLComponents()
        fragmentQuery.query = fragment
        let tokens = (fragmentQuery.queryItems ?? []).filter { $0.name == "token" }
        guard tokens.count == 1, let token = tokens.first?.value,
              !token.isEmpty, token.count <= 128 else { throw Invalid.invalidLink }
        return token
    }
    private static func effectivePort(_ url: URLComponents) -> Int? {
        url.port ?? (url.scheme?.lowercased() == "https" ? 443 : url.scheme?.lowercased() == "http" ? 80 : nil)
    }
}

extension IMClient {
    func settingsAccount() async throws -> SettingsAccount { try await get("/im/v1/me") }
    func settingsNodes() async throws -> [SettingsNode] { try await get("/im/v1/nodes") }
    func saveSettingsAccount(_ account: SettingsAccountUpdate) async throws -> SettingsAccount {
        try await send("/im/v1/me", method: "PATCH", body: account)
    }
    func uploadSettingsAvatar(_ data: Data, mimeType: String) async throws -> SettingsAccount {
        try await encodedRequest(.mediaSetAvatar, "/im/v1/me/avatar", body: .binary(data, contentType: mimeType))
    }
    func deleteSettingsAvatar() async throws -> SettingsAccount {
        try await delete("/im/v1/me/avatar")
    }
    func saveSettingsNode(_ id: String, update: SettingsNodeUpdate) async throws -> SettingsNode {
        try await send("/im/v1/nodes/\(settingsPathComponent(id))/config", method: "PATCH", body: update)
    }
    func nodeCapabilities(nodeID: String) async throws -> AgentCapabilities {
        try await get("/im/v1/nodes/\(settingsPathComponent(nodeID))/capabilities")
    }
    func refreshNodeWorkers(nodeID: String) async throws -> NodeWorkersRefreshResponse {
        try await send("/im/v1/nodes/\(settingsPathComponent(nodeID))/workers/refresh", body: EmptyResponse())
    }
    func ensureNodeDesktopControl(nodeID: String, repair: Bool = true) async throws -> DesktopControlEnsureResponse {
        try await send("/im/v1/nodes/\(settingsPathComponent(nodeID))/desktop-control/ensure", body: DesktopControlEnsureRequest(repair: repair))
    }
    func updateNodeRuntimeSettings(nodeID: String, draft: NodeRuntimeSettingsDraft) async throws -> NodeRuntimeSettingsResponse {
        try await send("/im/v1/nodes/\(settingsPathComponent(nodeID))/runtime-settings", method: "PATCH", body: draft)
    }
    func settingsPolicies() async throws -> SettingsPolicy { try await get("/im/v1/policies") }
    func saveSettingsPolicies(_ policy: SettingsPolicy) async throws -> SettingsPolicy {
        try await send("/im/v1/policies", method: "PATCH", body: policy)
    }
    func settingsCapacity() async throws -> SettingsCapacity { try await get("/im/v1/attachments/capacity") }
    func teamSettings() async throws -> IMTeamSettings { try await get("/im/v1/team/settings") }
    func saveTeamSettings(_ settings: IMTeamSettings) async throws -> IMTeamSettings {
        try await send("/im/v1/team/settings", method: "PUT", body: settings)
    }
    func settingsMembers(cursor: String = "", status: String? = nil) async throws -> SettingsMemberPage {
        try await get("/im/v1/company/members", query: IMQuery.identityMembers(cursor: cursor, status: status))
    }
    func changeSettingsMember(_ id: String, approve: Bool) async throws -> AuthUser {
        try await send("/im/v1/company/members/\(settingsPathComponent(id))/\(approve ? "approve" : "suspend")", body: SettingsActionBody())
    }
    func reviewJoinRequest(_ id: String, approve: Bool) async throws -> AuthUser {
        try await send("/im/v1/company/members/\(settingsPathComponent(id))/\(approve ? "approve" : "reject")", body: SettingsActionBody())
    }
    func inspectSettingsBinding(token: String) async throws -> SettingsBinding {
        try await send("/im/v1/device-binding/inspect", body: SettingsBindingRequest(browser_token: token))
    }
    func acceptSettingsBinding(token: String) async throws -> SettingsBinding {
        try await send("/im/v1/device-binding/accept", body: SettingsBindingRequest(browser_token: token))
    }
    func declineSettingsBinding(token: String) async throws -> SettingsBindingState {
        try await send("/im/v1/device-binding/decline", body: SettingsBindingRequest(browser_token: token))
    }
}

private func settingsPathComponent(_ value: String) -> String {
    value.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? value
}
