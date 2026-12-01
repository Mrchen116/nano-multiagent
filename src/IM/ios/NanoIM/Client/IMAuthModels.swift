import Foundation

struct AuthUser: Codable, Sendable, Equatable {
    var id: String
    var username: String
    var display_name: String
    var avatar_version: String? = nil
    var owner_id: String
    var locale: String
    var membership_status: String
    var is_company_admin: Bool
    var default_entry_node_id: String?
    var owned_node_ids: [String]
    var created_at: String
    var personal_space_enabled: Bool?
    var accountEnabled: Bool { personal_space_enabled == true || membership_status == "active" }
}

struct TokenPair: Codable, Sendable {
    let access_token: String
    let refresh_token: String
    let user: AuthUser
}

struct StoredSession: Codable, Sendable {
    let refresh_token: String
    let user: AuthUser
}

extension AuthUser: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identityChangeMember, .identityJoin, .identityMe]
}

extension TokenPair: IMHTTPCheckedReply {
    static let imReplies: Set<IMNativeOperation> = [.identityLogin, .identityRefresh, .identityRegister]

    static func decode(_ data: Data, for operation: IMNativeOperation) throws -> Self {
        try IMHTTPRoute.validateReply(data, path: operation.template, method: operation.method, operations: imReplies.intersection([operation]))
        return try JSONDecoder().decode(Self.self, from: data)
    }
}

struct IMLoginBody: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identityLogin]
    let username, password: String
}

struct IMRegistrationBody: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identityRegister]
    let username, password, display_name, locale: String
}

struct IMRefreshCredential: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identityRefresh, .identityLogout]
    let refresh_token: String
}

struct IMLogoutReceipt: Decodable, Sendable { let ok: Bool }
extension IMLogoutReceipt: IMHTTPCheckedReply {
    static let imReplies: Set<IMNativeOperation> = [.identityLogout]
}
