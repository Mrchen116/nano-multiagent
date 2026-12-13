import Foundation
@testable import NanoIM

struct DiscardingCredentials: CredentialStore {
    func load() throws -> StoredSession? { nil }
    func save(_ value: StoredSession) throws {}
    func remove() throws {}
}

final class LocalMemoryCredentials: CredentialStore, @unchecked Sendable {
    private var value: StoredSession?
    func load() throws -> StoredSession? { value }
    func save(_ value: StoredSession) throws { self.value = value }
    func remove() throws { value = nil }
}

final class LockedMemoryCredentials: CredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: StoredSession?
    init(_ value: StoredSession? = nil) { self.value = value }
    func load() throws -> StoredSession? { lock.withLock { value } }
    func save(_ value: StoredSession) throws { lock.withLock { self.value = value } }
    func remove() throws { lock.withLock { value = nil } }
}

extension TokenPair {
    /// IM always writes the nullable default node field, while Swift omits nil during local persistence.
    func responseFixture() throws -> Data {
        var object = try fixtureObject(self)
        object["user"] = try JSONSerialization.jsonObject(with: wireFixture(user))
        return try JSONSerialization.data(withJSONObject: object)
    }
}

/// Mirror the IM serializer when a test uses a local projection to build a successful HTTP reply.
private func fixtureObject(_ value: some Encodable) throws -> [String: Any] {
    try JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) as! [String: Any]
}

func wireFixture(_ user: AuthUser) throws -> Data {
    var object = try fixtureObject(user)
    object["default_entry_node_id"] = user.default_entry_node_id as Any? ?? NSNull()
    object["team_role"] = user.team_role as Any? ?? NSNull()
    return try JSONSerialization.data(withJSONObject: object)
}

func wireFixture(_ conversation: Conversation) throws -> Data {
    var object = try fixtureObject(conversation)
    for key in ["direct_kind", "last_message_at", "last_message_preview"] where object[key] == nil {
        object[key] = NSNull()
    }
    return try JSONSerialization.data(withJSONObject: object)
}

private func messageFixtureObject(_ message: ChatMessage) throws -> [String: Any] {
    var object = try fixtureObject(message)
    if object["permission_requests"] == nil { object["permission_requests"] = [] }
    return object
}

func wireFixture(_ message: ChatMessage) throws -> Data {
    try JSONSerialization.data(withJSONObject: messageFixtureObject(message))
}

private func itemFixtureObject(_ item: TimelineItem) throws -> [String: Any] {
    var object = try fixtureObject(item)
    if let message = item.message { object["message"] = try messageFixtureObject(message) }
    return object
}

func wireFixture(_ item: TimelineItem) throws -> Data {
    try JSONSerialization.data(withJSONObject: itemFixtureObject(item))
}

func wireFixture(_ page: MessagePage) throws -> Data {
    var object = try fixtureObject(page)
    object["next_before_message_id"] = page.next_before_message_id as Any? ?? NSNull()
    object["items"] = try page.items.map(itemFixtureObject)
    return try JSONSerialization.data(withJSONObject: object)
}

func wireFixture(_ draft: InteractionDraft) throws -> Data {
    var object = try fixtureObject(draft)
    object["submission_message_id"] = draft.submission_message_id as Any? ?? NSNull()
    return try JSONSerialization.data(withJSONObject: object)
}
