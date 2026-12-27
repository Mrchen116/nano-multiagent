import Foundation

/// Avatar presence dot resolved from canonical `AgentDisplayStatusContract`.
enum AgentPresenceDot: String, Sendable, Hashable {
    case online
    case degraded
    case offline
}

/// Legacy alias kept for source compatibility; prefer `AgentPresenceDot`.
typealias AgentPresenceStatus = AgentPresenceDot

/// Host device/node connectivity tracked independently of Agent availability.
enum DeviceConnectivityStatus: String, Sendable, Hashable {
    case online
    case degraded
    case offline
    case unknown
}

/// Derive mutually exclusive confirmed-disabled and in-progress stopping flags from lifecycle fields.
func deriveAgentLifecycleFlags(
    desired: String?,
    observed: String?,
    revision: Int?,
    appliedRevision: Int?
) -> (disabled: Bool, stopping: Bool) {
    guard desired == "disabled" else { return (false, false) }
    let confirmed = observed == "disabled" && revision != nil && appliedRevision == revision
    return (confirmed, !confirmed)
}

/// Resolve the canonical 6-state Agent display availability across Web, Desktop, and iOS.
/// Precedence: deleted > disabled > stopping > offline (node_status != "online" or runtime_unavailable) > degraded > online.
func resolveAgentDisplayStatus(
    nodeStatus: String?,
    healthState: String? = nil,
    lifecycleDisabled: Bool = false,
    lifecycleStopping: Bool = false,
    isDeleted: Bool = false,
    runtimeUnavailable: Bool = false
) -> AgentDisplayStatusContract {
    if isDeleted { return .deleted }
    if lifecycleDisabled { return .disabled }
    if lifecycleStopping { return .stopping }
    guard nodeStatus == "online", !runtimeUnavailable else { return .offline }
    if healthState == "degraded" { return .degraded }
    return .online
}

/// Resolve the avatar presence dot from canonical `AgentDisplayStatusContract`.
func resolveAgentAvatarDot(_ status: AgentDisplayStatusContract) -> AgentPresenceDot? {
    switch status {
    case .online: return .online
    case .degraded: return .degraded
    case .offline: return .offline
    case .disabled, .stopping, .deleted: return nil
    }
}

/// Resolve host device/node connectivity separately from Agent availability.
func resolveDeviceConnectivity(_ nodeStatus: String?) -> DeviceConnectivityStatus {
    switch nodeStatus {
    case "online": return .online
    case "degraded": return .degraded
    case "offline": return .offline
    default: return .unknown
    }
}

struct AgentHealthSummary: Codable, Sendable, Hashable {
    var state: String
    var failure_category: String? = nil
    var failed_model: String? = nil
    var last_failure_turn_id: String? = nil
    var detail: String? = nil
    var last_failure_at: String? = nil
    var consecutive_failures: Int? = nil

    static func decode(from value: JSONValue) -> AgentHealthSummary? {
        guard case .object = value, let data = try? JSONEncoder().encode(value) else { return nil }
        return try? JSONDecoder().decode(AgentHealthSummary.self, from: data)
    }
}

func localizedAgentFailureReason(_ category: String?) -> String {
    switch category {
    case "model_unavailable": return L("模型服务暂时不可用", "Model service temporarily unavailable")
    case "auth_failed": return L("模型鉴权失败", "Model authentication failed")
    case "rate_limited": return L("模型请求频率受限", "Model rate limit reached")
    case "cli_auth_required": return L("助手需要重新登录", "The assistant needs to sign in again")
    case "cli_rate_limited": return L("助手暂时达到使用上限", "The assistant reached its usage limit")
    case "context_overflow": return L("对话上下文超出上限", "Context length exceeded")
    case "network_error": return L("模型网络连接异常", "Model network connection failed")
    default: return L("暂时没能完成这次请求", "Couldn’t complete this request right now")
    }
}

struct Contact: Codable, Identifiable, Sendable, Hashable {
    var user_id: String
    var kind: String
    var display_name: String
    var agent_id: String?
    var owner_id: String?
    var owner_user_id: String? = nil
    var owner_display_name: String?
    var node_name: String?
    var status: String?
    var health: AgentHealthSummary? = nil
    var work_mode: String?
    var collaboration_scope: String?
    var lifecycle_disabled: Bool?
    var role: String?
    var avatar_variant: Int?
    var avatar_version: String? = nil
    var username: String? = nil
    var signature: String? = nil
    var lifecycle_stopping: Bool? = nil
    var runtime_unavailable: Bool? = nil
    var visibleSignature: String? {
        guard role != "personal", let signature, !signature.isEmpty else { return nil }
        return signature
    }
    var id: String { user_id }
    /// Canonical 6-state display availability for an Agent contact.
    var displayStatus: AgentDisplayStatusContract {
        resolveAgentDisplayStatus(
            nodeStatus: status,
            healthState: health?.state,
            lifecycleDisabled: lifecycle_disabled == true,
            lifecycleStopping: lifecycle_stopping == true,
            isDeleted: false,
            runtimeUnavailable: runtime_unavailable == true
        )
    }
    /// Canonical avatar presence dot derived from `displayStatus` (`nil` when disabled/stopping/deleted).
    var avatarDotStatus: AgentPresenceDot? {
        resolveAgentAvatarDot(displayStatus)
    }
    /// Underlying host device connectivity tracked independently of Agent lifecycle/health.
    var deviceConnectivity: DeviceConnectivityStatus {
        resolveDeviceConnectivity(status)
    }
    /// Legacy accessor forwarding to `avatarDotStatus` so callers cannot return `.online` for disabled/stopping/unavailable Agents.
    var presenceStatus: AgentPresenceDot? {
        avatarDotStatus
    }
    /// Single unified event merger for `agent.status_changed` and `agent.lifecycle.changed` payloads.
    func applyingStatusEvent(_ data: [String: JSONValue]) -> Contact {
        var copy = self
        if let rawStatus = data["status"]?.stringValue,
           ["online", "offline", "degraded"].contains(rawStatus) {
            copy.status = rawStatus
        }
        if let rawHealth = data["health"] {
            copy.health = AgentHealthSummary.decode(from: rawHealth)
        }
        if let unavailable = data["runtime_unavailable"]?.boolValue {
            copy.runtime_unavailable = unavailable
        }
        if let desired = data["desired"]?.stringValue {
            let flags = deriveAgentLifecycleFlags(
                desired: desired,
                observed: data["observed"]?.stringValue,
                revision: data["revision"]?.intValue,
                appliedRevision: data["applied_revision"]?.intValue
            )
            copy.lifecycle_disabled = flags.disabled
            copy.lifecycle_stopping = flags.stopping
        } else {
            let explicitDisabled = data["lifecycle_disabled"]?.boolValue
            let explicitStopping = data["lifecycle_stopping"]?.boolValue
            if let explicitDisabled {
                copy.lifecycle_disabled = explicitDisabled
                if explicitDisabled && explicitStopping == nil {
                    copy.lifecycle_stopping = false
                }
            }
            if let explicitStopping {
                copy.lifecycle_stopping = explicitStopping
                if explicitStopping && explicitDisabled == nil {
                    copy.lifecycle_disabled = false
                }
            }
        }
        return copy
    }
    var actor: ActorRef {
        ActorRef(type: kind == "agent" ? "agent" : "user", id: agent_id ?? user_id,
                 display_name: display_name, user_id: user_id, role: role,
                 avatar_variant: avatar_variant, avatar_version: avatar_version)
    }
}

struct ActorRef: Codable, Sendable, Hashable {
    var avatar_id: String?
    var type: String
    var id: String
    var display_name: String?
    var user_id: String?
    var is_stale: Bool?
    var is_deleted: Bool?
    var role: String?
    var avatar_variant: Int?
    var avatar_version: String? = nil
}

struct APIError: Error, LocalizedError, Sendable {
    var status: Int
    var detail: String
    var isThreadUnavailable: Bool { [401, 403, 404].contains(status) || (status == 422 && detail == "thread root is not available") }
    var retryAfter: TimeInterval = 0
    var code: String? = nil
    var blocks: [CapabilityBlock] = []
    var credentialRequest: ChatCredentialRequest? = nil
    var operationId: String? = nil
    var changedKeys: [String] = []
    var reason: String? = nil
    var startedAt: String? = nil
    var errorDescription: String? {
        if let code {
            switch code {
            case "invalid_credentials": return L("用户名、邮箱或密码不正确。", "Incorrect username, email, or password.")
            case "invalid_email_code": return L("验证码不正确或已过期，请重新获取。", "Verification code is invalid or expired. Please request a new one.")
            case "email_code_required": return L("请输入 6 位邮箱验证码。", "Please enter the 6-digit email verification code.")
            case "email_already_exists": return L("该邮箱已被其他账号使用。", "This email is already used by another account.")
            case "invalid_email": return L("请输入有效的邮箱地址。", "Please enter a valid email address.")
            case "email_required": return L("当前服务器要求通过邮箱验证码注册。", "This server requires email verification to register.")
            case "invite_code_required": return L("当前服务器需要邀请码才能注册。", "An invite code is required to register on this server.")
            case "invite_code_invalid": return L("邀请码无效、已过期或已用完。", "Invite code is invalid, expired, or has reached its usage limit.")
            case "registration_closed": return L("当前服务器已关闭公开注册，请联系管理员。", "Public registration is disabled on this server. Contact your administrator.")
            case "current_password_required": return L("请输入当前密码。", "Please enter your current password.")
            case "invalid_current_password": return L("当前密码不正确。", "Current password is incorrect.")
            case "last_auth_method": return L("请先设置密码或绑定其他登录方式，再解绑当前方式。", "Set a password or link another sign-in method before unlinking this one.")
            case "email_unverified_conflict": return L("该邮箱对应账号尚未验证邮箱，请先用密码登录并在账号安全中绑定。", "An unverified account with this email already exists. Sign in with password first and link it in Account Security.")
            case "missing_verified_email": return L("第三方账号未提供已验证邮箱，无法完成登录。", "The OAuth provider did not return a verified email address.")
            case "oauth_already_linked": return L("该第三方账号已绑定其他 Crewden 账号。", "This third-party account is already linked to another Crewden account.")
            case "oauth_state_invalid": return L("第三方授权已过期或无效，请重试。", "Authorization expired or invalid. Please try again.")
            case "oauth_cancelled": return L("已取消第三方登录。", "Third-party sign-in was cancelled.")
            case "provider_error": return L("第三方登录暂时失败，请稍后重试。", "Third-party sign-in failed. Please try again.")
            case "oauth_code_invalid": return L("登录凭据已失效，请重新发起第三方登录。", "Sign-in code expired. Please sign in again.")
            case "email_auth_disabled": return L("当前服务器未开启邮件服务，请联系管理员处理。", "Email service is not enabled on this server. Contact your administrator.")
            case "member_suspended": return L("该成员已被停用，请先恢复状态后再生成重置链接。", "This member is suspended. Restore membership before creating a reset link.")
            case "pairing_code_invalid": return L("配对码无效，请核对后重试或在主电脑上重新生成。", "This pairing code is invalid. Check it or generate a new one on your host computer.")
            case "pairing_code_expired": return L("该配对码已超过 10 分钟有效期，请在主电脑上重新生成。", "This pairing code has expired (10-minute limit). Generate a new one on your host computer.")
            case "pairing_code_consumed": return L("该一次性配对码已被使用，请在主电脑上重新生成。", "This one-time pairing code has already been used. Generate a new one on your host computer.")
            case "pairing_code_kind_mismatch": return L("该配对码仅用于连接其他节点，请在主电脑点击「添加我的手机」生成配对码。", "This code is for pairing an execution node. Click \"Add phone\" on your host computer to pair this device.")
            case "solo_mode_required": return L("当前服务器不支持本机托管团队免密配对，请使用账号密码或邀请链接登录。", "Passwordless pairing is only supported on locally hosted teams. Sign in with your account or invite link.")
            default: break
            }
        }
        switch detail {
        case "invalid credentials": return L("用户名、邮箱或密码不正确。", "Incorrect username, email, or password.")
        case "username already exists": return L("这个用户名已有人使用，换一个试试。", "That username is taken. Try another.")
        case "username uses a reserved runtime identity": return L("这个用户名无法使用，换一个试试。", "That username is unavailable. Try another.")
        case "password must be at least 8 characters": return L("密码至少需要 8 个字符。", "Use at least 8 characters for your password.")
        case "password must be at most 72 UTF-8 bytes": return L("密码太长了，请缩短后重试。", "This password is too long. Shorten it and try again.")
        default: return detail
        }
    }
}
