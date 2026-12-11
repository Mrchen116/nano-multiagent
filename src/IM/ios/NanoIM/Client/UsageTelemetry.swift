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
