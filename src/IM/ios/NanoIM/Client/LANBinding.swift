import Foundation
import CryptoKit

struct LANBinding: Codable, Equatable, Sendable {
    let id: String
    let userID: String
    var origin: URL

    // A private scheme keeps these keys disjoint from every valid server origin.
    var scope: URL {
        let digest = SHA256.hash(data: Data("\(id)\n\(userID)".utf8)).map { String(format: "%02x", $0) }.joined()
        return URL(string: "nano-lan://\(digest)")!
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
