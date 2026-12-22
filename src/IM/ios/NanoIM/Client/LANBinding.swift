import Foundation
import CryptoKit

struct LANBinding: Codable, Equatable, Sendable {
    let id: String
    let userID: String
    var origin: URL
    var legacyScope: URL? = nil

    // A private scheme keeps new bindings disjoint from every valid server origin;
    // legacy bindings keep their original storage origin so Keychain, chats, drafts,
    // and send ledgers survive an IP change.
    var scope: URL {
        if let legacyScope { return legacyScope }
        let digest = SHA256.hash(data: Data("\(id)\n\(userID)".utf8)).map { String(format: "%02x", $0) }.joined()
        return URL(string: "nano-lan://\(digest)")!
    }

    static func isValidID(_ id: String) -> Bool {
        id.range(of: #"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"#, options: .regularExpression) != nil
    }

    static var file: URL { URL.applicationSupportDirectory.appending(path: "lan-session.json") }

    static func load(from file: URL) -> Self? {
        try? JSONDecoder().decode(Self.self, from: Data(contentsOf: file))
    }

    func save(to file: URL) throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(self).write(to: file, options: .atomic)
    }

    static func parse(_ input: String) -> URL? {
        let tokens = input.components(separatedBy: .whitespacesAndNewlines.union(CharacterSet(charactersIn: "，。；：、")))
            .filter { $0.contains("://") || $0.range(of: #"[0-9]+(?:\.[0-9]+){3}"#, options: .regularExpression) != nil }
        guard tokens.count == 1, let token = tokens.first else { return nil }
        let raw = token.hasPrefix("http://") ? String(token.dropFirst(7)) : token
        let parts = raw.components(separatedBy: ":")
        guard parts.count == 2, ServerOrigin.isRFC1918IPv4(parts[0]),
              let port = UInt16(parts[1]), port > 0, String(port) == parts[1] else { return nil }
        return URL(string: "http://" + raw)
    }
}

struct LANIdentityMismatch: Error {}
