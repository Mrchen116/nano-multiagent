import Foundation

protocol HTTPTransport: Sendable {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

/// A protected request must never follow an off-origin redirect with credentials.
final class OriginRedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        guard let original = task.originalRequest?.url, let next = request.url,
              ServerOrigin.same(original, next) else { completionHandler(nil); return }
        completionHandler(request)
    }
}

enum ChatMediaRoute {
    case image, attachment

    static func isRaster(_ contentType: String) -> Bool {
        let mime = contentType.components(separatedBy: ";")[0].trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return ["image/jpeg", "image/png", "image/gif", "image/webp"].contains(mime)
    }

    init?(_ url: URL) {
        let parts = url.pathComponents
        guard parts.count == 7, parts.prefix(4).elementsEqual(["/", "im", "v1", "conversations"]) else { return nil }
        switch parts[5] {
        case "images": self = .image
        case "attachments": self = .attachment
        default: return nil
        }
    }
}

final class LiveTransport: HTTPTransport, @unchecked Sendable {
    private let session: URLSession
    private let previews: URLSession
    private let foreground: URLSession
    enum Lane { case standard, foreground, preview }

    static func lane(for request: URLRequest) -> Lane {
        guard request.httpMethod == "GET", let url = request.url else { return .standard }
        let parts = url.pathComponents
        if parts.count == 6, parts.prefix(4).elementsEqual(["/", "im", "v1", "users"]), parts.last == "avatar" { return .preview }
        guard parts.count >= 5, parts.prefix(4).elementsEqual(["/", "im", "v1", "conversations"]) else { return .standard }
        if ChatMediaRoute(url) != nil {
            let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            return query.contains(URLQueryItem(name: "view", value: "thumbnail")) ? .preview : .foreground
        }
        if parts.count == 5 { return .foreground }
        switch parts[5] {
        case "threads" where parts.count == 7: return .foreground
        case "messages" where parts.count == 6 || parts.count == 7: return .foreground
        case "messages" where parts.count == 8 && parts.last == "context": return .foreground
        default: return .standard
        }
    }

    init() {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 30
        session = URLSession(configuration: config, delegate: OriginRedirectDelegate(), delegateQueue: nil)
        // Separate connection pools keep long media transfers and background HTTP from queuing ahead of reading.
        foreground = URLSession(configuration: config, delegate: OriginRedirectDelegate(), delegateQueue: nil)
        config.httpMaximumConnectionsPerHost = 2
        config.networkServiceType = .background
        previews = URLSession(configuration: config, delegate: OriginRedirectDelegate(), delegateQueue: nil)
    }
    deinit {
        session.invalidateAndCancel()
        previews.invalidateAndCancel()
        foreground.invalidateAndCancel()
    }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let transport: URLSession
        switch Self.lane(for: request) {
        case .standard: transport = session
        case .foreground: transport = foreground
        case .preview: transport = previews
        }
        let (data, response) = try await transport.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return (data, http)
    }
}

/// Public card URLs can use system image loading only after excluding the configured IM origin.
struct ExternalImageURL {
    let url: URL
    init?(_ url: URL, imOrigin: URL) {
        guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
              !ServerOrigin.same(url, imOrigin) else { return nil }
        self.url = url
    }
    func data() async throws -> Data { try await URLSession.shared.data(from: url).0 }
}

enum ServerOrigin {
    static func parse(_ text: String, allowLoopback: Bool = false) throws -> URL {
        guard var c = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              let host = c.host, c.user == nil, c.password == nil, c.query == nil, c.fragment == nil,
              c.path.isEmpty || c.path == "/",
              c.scheme == "https" || (allowLoopback && c.scheme == "http" && ["localhost", "127.0.0.1", "::1"].contains(host))
        else { throw APIError(status: 0, detail: L("请输入完整 HTTPS 服务地址，不含路径。", "Enter an HTTPS server origin without a path.")) }
        c.path = ""
        guard let url = c.url else { throw URLError(.badURL) }
        return url
    }
    static func same(_ lhs: URL, _ rhs: URL) -> Bool {
        func port(_ url: URL) -> Int? { url.port ?? (url.scheme == "https" ? 443 : url.scheme == "http" ? 80 : nil) }
        return lhs.scheme?.lowercased() == rhs.scheme?.lowercased() && lhs.host?.lowercased() == rhs.host?.lowercased() && port(lhs) == port(rhs)
    }
    static func resource(_ text: String, base: URL) throws -> URL {
        guard let url = URL(string: text, relativeTo: base)?.absoluteURL,
              same(base, url), url.user == nil, url.password == nil,
              url.path.hasPrefix("/im/") else { throw APIError(status: 0, detail: L("无法读取非本服务的受保护资源。", "Protected resources must belong to this server.")) }
        return url
    }
}
