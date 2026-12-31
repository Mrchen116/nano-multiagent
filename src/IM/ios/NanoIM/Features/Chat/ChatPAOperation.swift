import Foundation

struct ChatPAOperation: Codable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.personalOperation, .personalDecideOperation]

    struct Step: Codable, Sendable {
        let label: String
        let value: String
        let status: String
    }
    enum Decision: String, Codable, Sendable { case confirm, cancel, resume }
    let operation_ref: String
    let revision: Int
    let action: String
    let title: String
    let summary: String
    let impact: String
    let details: [ChatEventSourceProposalItem]
    let steps: [Step]?
    let status: String
    let expires_at: String?
    let actions: [Decision]
    let result_conversation_id: String?
    let confirm_label: String?
    let resume_label: String?

    func newer(_ candidate: ChatPAOperation?) -> ChatPAOperation {
        guard let candidate, candidate.operation_ref == operation_ref, candidate.revision > revision else { return self }
        return candidate
    }

    func expired(at time: Date) -> Bool {
        guard !actions.isEmpty, let expires_at else { return false }
        guard let expiry = nanoDate(expires_at) else { return true }
        return expiry <= time
    }

    func decisions(at time: Date, writable: Bool) -> [Decision] {
        guard writable, !expired(at: time), ["pending", "unknown", "needs_owner", "failed", "running"].contains(status) else { return [] }
        return actions
    }
}

extension UserEvent {
    var paOperationUpdate: ChatPAOperation? {
        guard event_type == "pa.operation.updated", let payload = data?["pa_operation"],
              let bytes = try? JSONEncoder().encode(payload) else { return nil }
        return try? JSONDecoder().decode(ChatPAOperation.self, from: bytes)
    }
}

extension IMClient {
    func paOperation(_ ref: String) async throws -> ChatPAOperation {
        try await get("/im/v1/pa/operations/\(ref.pathComponent)")
    }

    func decideOperation(_ operation: ChatPAOperation, decision: ChatPAOperation.Decision) async throws -> ChatPAOperation {
        struct Body: IMHTTPBody {
            static let imRequests: Set<IMNativeOperation> = [.personalDecideOperation]
            let revision: Int
            let decision: ChatPAOperation.Decision
        }
        return try await send("/im/v1/pa/operations/\(operation.operation_ref.pathComponent)/decision",
                              body: Body(revision: operation.revision, decision: decision))
    }
}
