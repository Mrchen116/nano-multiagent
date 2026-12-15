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

    func verify(_ candidate: URL, transport: any HTTPTransport) async throws {
        let operation = IMNativeOperation.identityLanIdentity
        var request = URLRequest(url: candidate.appending(path: operation.template),
                                 cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        request.httpShouldHandleCookies = false
        let (data, response) = try await transport.data(for: request)
        guard response.statusCode == 200, response.url == request.url,
              let body = try? JSONDecoder().decode([String: String].self, from: data),
              body.count == 1, let actual = body["lan_im_id"] else { throw URLError(.badServerResponse) }
        guard actual == id else { throw LANIdentityMismatch() }
        try IMHTTPRoute.validateReply(data, path: operation.template, method: operation.method, operations: [operation])
    }
}

struct LANIdentityMismatch: Error {}

/// Never inherit cookies, credentials, redirects or a proxy for a LAN probe.
final class LANTransport: NSObject, HTTPTransport, URLSessionTaskDelegate, @unchecked Sendable {
    static let shared = LANTransport()
    static func configuration() -> URLSessionConfiguration {
        let config = URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary = [:]
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForResource = 5
        return config
    }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let session = URLSession(configuration: Self.configuration(), delegate: self, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return (data, http)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
