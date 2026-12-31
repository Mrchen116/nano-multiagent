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
    var email: String? = nil
    var email_verified: Bool? = nil
    var has_password: Bool? = nil
    var is_solo_owner: Bool? = nil
    var team_role: String? = nil
    var team: IMTeamProjection? = nil
    var accountEnabled: Bool { membership_status == "active" }
    var canManageTeam: Bool { accountEnabled && (team_role == "owner" || team_role == "admin") }
}

struct IMTeamProjection: Codable, Sendable, Equatable {
    let name: String
    let active_member_count: Int
    let invite_enabled: Bool
    let public_application_enabled: Bool
    let pending_request_count: Int

    func isSimplified(soloMode: Bool) -> Bool {
        soloMode && active_member_count == 1 && !invite_enabled && !public_application_enabled && pending_request_count == 0
    }
}

struct TokenPair: Codable, Sendable {
    var lan_im_id: String? = nil
    let access_token: String
    let refresh_token: String
    let user: AuthUser
}

struct StoredSession: Codable, Sendable {
    let refresh_token: String
    let user: AuthUser
}

extension AuthUser: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identityChangeMember, .identityMe, .identityRedeemInvite]
}

extension TokenPair: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identityLogin, .identityRefresh, .identityRegister, .identityChangePassword, .identityPairRedeem, .identitySetup]

    static func decode(_ data: Data, for operation: IMNativeOperation) throws -> Self {
        try IMHTTPRoute.validateReply(data, path: operation.template, method: operation.method, operations: imReplies.intersection([operation]))
        return try JSONDecoder().decode(Self.self, from: data)
    }
}

struct IMPairRedeemBody: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identityPairRedeem]
    let code: String
    let device_name: String?
}

struct IMLoginBody: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identityLogin]
    let username: String
    let password: String
}

struct IMRegistrationBody: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identityRegister]
    let username: String?
    let password: String
    let display_name: String?
    let locale: String
    let email: String?
    let email_code: String?
    let invite_code: String?

    init(
        username: String? = nil,
        password: String,
        display_name: String? = nil,
        locale: String = "zh",
        email: String? = nil,
        email_code: String? = nil,
        invite_code: String? = nil
    ) {
        self.username = username
        self.password = password
        self.display_name = display_name
        self.locale = locale
        self.email = email
        self.email_code = email_code
        self.invite_code = invite_code
    }
}

struct IMRefreshCredential: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identityRefresh, .identityLogout]
    let refresh_token: String
}

struct IMLogoutReceipt: Decodable, Sendable { let ok: Bool }
extension IMLogoutReceipt: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identityLogout]
}

struct IMAuthConfig: Codable, Sendable, Equatable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identityConfig]
    let registration_mode: String
    let email_enabled: Bool
    let email_verification_required: Bool
    let password_reset_mode: String
    let oauth_providers: [String]
    var node_secret_policy: String? = nil
    var solo_mode: Bool? = nil
    var team_name: String = ""
    var public_application_enabled: Bool = false
    var setup_required: Bool? = nil
}

struct IMSendEmailCodeBody: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identitySendEmailCode]
    let purpose: String
    let email: String
    let invite_code: String?
    let locale: String?
}

struct IMEmailCodeReceipt: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identitySendEmailCode, .identitySendBindEmailCode]
    let ok: Bool
    let cooldown_seconds: Int
}

struct IMConfirmPasswordResetBody: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identityConfirmPasswordReset]
    let email: String
    let code: String
    let new_password: String
}

struct IMOKReceipt: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identityConfirmPasswordReset]
    let ok: Bool
}

struct IMOAuthExchangeBody: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identityOauthExchange]
    let code: String
    let client: String
}

struct IMOAuthExchangeReply: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identityOauthExchange]
    let access_token: String
    let refresh_token: String
    let user: AuthUser
    let is_new_user: Bool
    let return_to: String?

    var tokenPair: TokenPair {
        TokenPair(access_token: access_token, refresh_token: refresh_token, user: user)
    }
}

struct IMLinkedOAuthAccount: Codable, Sendable, Equatable, Identifiable {
    let provider: String
    let provider_email: String?
    let created_at: String
    var id: String { provider }
}

struct IMAccountSecurity: Codable, Sendable, Equatable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identitySecurity, .identityConfirmBindEmail, .identityUnlinkOAuth]
    let email: String?
    let email_verified: Bool
    let has_password: Bool
    let oauth_providers: [IMLinkedOAuthAccount]
    let available_oauth_providers: [String]
    let email_enabled: Bool
}

struct IMChangePasswordBody: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identityChangePassword]
    let current_password: String?
    let new_password: String
}

struct IMSendBindEmailCodeBody: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identitySendBindEmailCode]
    let email: String
    let locale: String?
}

struct IMConfirmBindEmailBody: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identityConfirmBindEmail]
    let email: String
    let code: String
}

struct IMStartOAuthLinkBody: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identityStartOAuthLink]
    let client: String
    let return_to: String?
}

struct IMStartOAuthLinkReply: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identityStartOAuthLink]
    let authorize_url: String
}

struct IMMemberResetLinkReply: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identityCreateMemberResetLink]
    let reset_url: String
    let expires_at: String
}

struct IMProtectedInvite: Decodable, Sendable, Identifiable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identityRevokeProtectedInvite]
    let id: String
    let note: String
    let created_at: String
    let status: String
    let expires_at: String?
    let max_uses: Int?
    let use_count: Int
    let can_claim: Bool
}

struct IMProtectedInviteList: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identityProtectedInvites]
    let invites: [IMProtectedInvite]
}

struct IMProtectedInviteClaim: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identityClaimProtectedInvite, .identityClaimPublishedInvite]
    let invite_url: String
}

struct IMInviteCodeItem: Codable, Sendable, Equatable, Identifiable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identityCreateInvite, .identityRevokeInvite]
    let id: String
    let code: String
    let invite_url: String
    let note: String
    let created_by: String
    let max_uses: Int?
    let use_count: Int
    let expires_at: String?
    let revoked_at: String?
    let created_at: String
    let status: String
}

struct IMInviteListReply: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identityInvites]
    let invites: [IMInviteCodeItem]
}

struct IMCreateInviteBody: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identityCreateInvite]
    let note: String?
    let max_uses: Int?
    let expires_in_hours: Int?
}


struct IMSetupBody: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identitySetup]
    let username: String
    let password: String
    let display_name: String?
    let locale: String
    let team_name: String
}

struct IMTeamSettings: Codable, Sendable, Equatable, IMHTTPReply, IMHTTPBody {
    static let imReplies: Set<IMNativeOperation> = [.identityTeamSettings, .identityUpdateTeamSettings]
    static let imRequests: Set<IMNativeOperation> = [.identityUpdateTeamSettings]
    var name: String
    var public_application_enabled: Bool
}


struct IMInvitePreview: Codable, Sendable, Equatable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identityInvitePreview]
    let valid: Bool
    let team_name: String
    var inviter_display_name: String?
}

struct IMRedeemInviteBody: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identityRedeemInvite]
    let code: String
}
