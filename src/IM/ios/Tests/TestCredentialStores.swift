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
