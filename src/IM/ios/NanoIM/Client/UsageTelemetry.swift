import Foundation

struct UsageConsent: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.usageConsent, .usageSetConsent]
    let enabled: Bool
    let available: Bool
    let receiver: String
    let policy_version: String
    let retention_days: Int
    let scope: String
    let generation: String
    let suspended: Bool
    var pendingChoice: Bool?
    let team_enabled: Bool?
    let team_suspended: Bool?
    var summary_available: Bool? = nil

    var hasSuspendedChoice: Bool { suspended || team_suspended == true }
    var canSendActivity: Bool { available && pendingChoice == nil && enabled && !hasSuspendedChoice && !generation.isEmpty }
    var summaryAvailable: Bool { summary_available == true }

    func confirms(_ choice: UsageConsentInput, owner: Bool) -> Bool {
        // A successful withdrawal can report the new receiver. It never authorizes it.
        guard !choice.enabled || (available && receiver == choice.receiver && policy_version == choice.policy_version),
              !hasSuspendedChoice, enabled == choice.enabled, !enabled || !generation.isEmpty else { return false }
        if owner && available { return team_enabled == enabled && team_suspended == false }
        return team_enabled == nil
    }
}

struct UsageConsentInput: Encodable, Sendable, IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.usageSetConsent]
    let enabled: Bool
    let receiver: String
    let policy_version: String
}
struct UsageActivityInput: Encodable, Sendable, IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.usageActivity]
    let kind: String
    let client_id: String
    let generation: String
    let platform = "ios"
    let version: String
}
struct UsageActivityReceipt: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.usageActivity]
    let status: String
}
