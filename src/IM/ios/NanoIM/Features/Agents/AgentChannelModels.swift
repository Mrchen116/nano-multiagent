import Foundation

struct AgentChannel: Codable, Identifiable, Sendable {
    static let supportedProviders = ["feishu", "wechat"]

    static func canAddAnyChannel(in channels: [AgentChannel]) -> Bool {
        let occupied = Set(channels.map(\.provider))
        return supportedProviders.contains { !occupied.contains($0) }
    }

    var channel_id: String; var provider: String
    var resource_type: String?
    var enabled: Bool?; var config: [String: String]?; var secret_configured: Bool?
    var credential_revision: Int?
    var channel_revision: Int?; var sync_state: String?; var apply_error: ApplyError?; var observed: Observed?
    var display_config: [String: String]?; var deletion_manifest_revision: Int?; var apply_state: String?; var created_at: String?
    var id: String { channel_id }
    var isRemoval: Bool { resource_type == "removal" }
    var isFeishu: Bool { provider == "feishu" }
    var isWeChat: Bool { provider == "wechat" }
    var providerTitle: String {
        switch provider {
        case "feishu": return L("飞书", "Feishu")
        case "wechat": return L("微信", "WeChat")
        default: return provider
        }
    }
    var isTokenRevoked: Bool {
        isWeChat && observed?.status_code == "wechat_token_revoked"
    }
    var canEditInApp: Bool { isFeishu }
    var canReconnect: Bool { !isTokenRevoked }
    var identityLabel: String {
        isWeChat ? L("绑定微信", "Bound WeChat") : "App ID"
    }
    var maskedIdentitySummary: String {
        let raw = (isWeChat ? config?["owner_user_id"] : config?["app_id"])?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !raw.isEmpty else { return "—" }
        guard raw.count > 8 else { return raw }
        return "\(raw.prefix(6))••••\(raw.suffix(4))"
    }
    var removalIdentitySummary: String {
        let key = isWeChat ? "owner_user_id_suffix" : "app_id_suffix"
        guard let suffix = display_config?[key], !suffix.isEmpty else { return "—" }
        return "••••\(suffix)"
    }
    var feishuPermissionsURL: URL? {
        guard isFeishu else { return nil }
        let rawAppID = (config?["app_id"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !rawAppID.isEmpty else {
            return URL(string: "https://open.feishu.cn/page/launcher?from=backend_oneclick")
        }
        return URL(string: "https://open.feishu.cn/app/\(agentSegment(rawAppID))/auth")
    }

    struct ApplyError: Codable, Sendable { var code: String; var message: String }
    struct Observed: Codable, Sendable {
        var observed_revision: Int; var connection_state: String; var diagnostics_state: String?; var status_code: String?
        var status_message: String?; var status_updated_at: String; var status_stale: Bool?; var checks: [Check]?
    }
    struct Check: Codable, Sendable, Identifiable {
        var check_id: String; var state: String; var required: Required; var effect: String; var remediation: String
        var id: String { check_id }
        struct Required: Codable, Sendable { var accepted_scope_sets: [[String]]; var recommended_scopes: [String] }
    }
}

private struct FeishuBinding: Encodable {
    let version = 2
    let purpose = "channel"
    let provider = "feishu"
    let owner_id, node_id, key_id, agent_id, channel_id: String
    let credential_revision: Int
    let config: [String: String]
}

private struct SealedFeishuInput: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.channelsSealedCreate, .channelsSealedEdit]
    struct Credentials: Encodable, Sendable {
        let mode = "sealed"
        let channel_id, key_id: String
        let credential_revision: Int
        let envelope: CredentialHandoffEnvelope
    }
    let provider: String?
    let channel_revision: Int?
    let enabled: Bool
    let config: [String: String]
    let credentials: Credentials
}

extension IMClient {
    func saveFeishu(agentID: String, nodeID: String, baseline: AgentChannel?, enabled: Bool, appID: String,
                    secret: String?) async throws -> AgentChannel {
        let path = agentPath(agentID) + "/channels" + (baseline.map { "/" + agentSegment($0.id) } ?? "")
        let method = baseline == nil ? "POST" : "PATCH"
        let config = ["app_id": appID]
        let route = secret == nil ? nil : try await credentialRoute(nodeID: nodeID, purpose: .channel)
        if let secret, let target = route?.target {
            let revision: Int
            if let baseline {
                guard let previous = baseline.credential_revision else { throw NodeCredentialError(nodeID: nodeID) }
                revision = previous + 1
            } else { revision = 1 }
            let channelID = baseline?.id ?? UUID().uuidString.lowercased()
            let binding = FeishuBinding(owner_id: target.owner_id, node_id: target.node_id,
                key_id: target.key_id, agent_id: agentID, channel_id: channelID, credential_revision: revision, config: config)
            let envelope: CredentialHandoffEnvelope
            do {
                envelope = try CredentialHandoffCrypto.seal(nodePublicKeyBase64: target.public_key,
                    values: ["app_secret": secret], aad: binding, purpose: .channel)
            } catch { throw NodeCredentialError(nodeID: nodeID) }
            let input = SealedFeishuInput(provider: baseline == nil ? "feishu" : nil, channel_revision: baseline?.channel_revision,
                enabled: enabled, config: config, credentials: .init(channel_id: channelID, key_id: target.key_id,
                credential_revision: revision, envelope: envelope))
            return try await send(path + "/sealed", method: method, body: input, credential: route)
        }

        var credentials: [String: JSONValue] = ["mode": .string(secret == nil ? "keep" : "replace")]
        if let secret { credentials["app_secret"] = .string(secret) }
        var body: [String: JSONValue] = ["enabled": .bool(enabled), "config": .object(config.mapValues(JSONValue.string)), "credentials": .object(credentials)]
        if let baseline { body["channel_revision"] = .number(Double(baseline.channel_revision ?? 0)) }
        else { body["provider"] = .string("feishu") }
        return try await send(path, method: method, body: body, credential: route)
    }
}
