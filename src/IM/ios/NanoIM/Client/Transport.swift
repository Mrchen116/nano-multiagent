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
        if request.url?.path.hasPrefix("/im/v1/usage/") == true { return .preview }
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

    init(directLAN: Bool = false) {
        let config = directLAN ? LANTransport.configuration() : URLSessionConfiguration.ephemeral
        config.timeoutIntervalForResource = URLSessionConfiguration.ephemeral.timeoutIntervalForResource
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
    private static func hasLeadingZeroIPv4Octet(_ trimmed: String) -> Bool {
        let lower = trimmed.lowercased()
        let afterScheme: Substring
        if lower.hasPrefix("http://") {
            afterScheme = trimmed.dropFirst("http://".count)
        } else if lower.hasPrefix("https://") {
            afterScheme = trimmed.dropFirst("https://".count)
        } else {
            return false
        }
        let authority = afterScheme.prefix { $0 != "/" && $0 != "?" && $0 != "#" }
        guard !authority.hasPrefix("[") else { return false }
        let hostPart = authority.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false).first ?? ""
        let parts = hostPart.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4, hostPart.allSatisfy({ $0.isASCII && ($0.isNumber || $0 == ".") }) else {
            return false
        }
        return parts.contains { $0.count > 1 && $0.hasPrefix("0") }
    }

    static func isRFC1918IPv4(_ host: String) -> Bool {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return false }
        var octets: [Int] = []
        octets.reserveCapacity(4)
        for part in parts {
            guard !part.isEmpty, part.count <= 3,
                  !(part.count > 1 && part.hasPrefix("0")),
                  part.allSatisfy({ $0.isASCII && $0.isNumber }),
                  let val = Int(part), (0...255).contains(val) else {
                return false
            }
            octets.append(val)
        }
        let a = octets[0], b = octets[1]
        return a == 10 || (a == 172 && (16...31).contains(b)) || (a == 192 && b == 168)
    }

    static func isValidDotLocalHost(_ host: String) -> Bool {
        let lower = host.lowercased()
        guard lower.hasSuffix(".local"), lower.count > ".local".count,
              !lower.hasPrefix("."), !lower.contains("..") else {
            return false
        }
        let labels = lower.split(separator: ".", omittingEmptySubsequences: false)
        guard labels.count >= 2, labels.last == "local" else { return false }
        for label in labels.dropLast() {
            guard !label.isEmpty, label.count <= 63,
                  label.first != "-", label.last != "-",
                  label.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }) else {
                return false
            }
        }
        return labels.dropLast().contains { $0.contains(where: { $0.isASCII && $0.isLetter }) }
    }

    private static func isLoopbackHost(_ host: String) -> Bool {
        let lower = host.lowercased()
        let stripped = (lower.hasPrefix("[") && lower.hasSuffix("]"))
            ? String(lower.dropFirst().dropLast())
            : lower
        return stripped == "localhost" || stripped == "127.0.0.1" || stripped == "::1"
    }

    static func parse(_ text: String, allowLoopback: Bool = false) throws -> URL {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !hasLeadingZeroIPv4Octet(trimmed),
              var c = URLComponents(string: trimmed),
              let host = c.host, !host.isEmpty,
              c.user == nil, c.password == nil, c.query == nil, c.fragment == nil,
              c.path.isEmpty || c.path == "/",
              let scheme = c.scheme?.lowercased()
        else {
            throw APIError(status: 0, detail: L("请输入完整 HTTPS 服务地址（或局域网私网 HTTP 地址），不含路径。", "Enter an HTTPS server origin (or private LAN HTTP origin) without a path."))
        }
        let lowerHost = host.lowercased()
        let allowed: Bool
        if scheme == "https" {
            allowed = true
        } else if scheme == "http" {
            if lowerHost == "crewden.work" || lowerHost.hasSuffix(".crewden.work") {
                allowed = false
            } else {
                allowed = (allowLoopback && isLoopbackHost(lowerHost))
                    || isRFC1918IPv4(lowerHost)
                    || isValidDotLocalHost(lowerHost)
            }
        } else {
            allowed = false
        }
        guard allowed else {
            throw APIError(status: 0, detail: L("公网服务必须使用 HTTPS 地址（仅局域网私网地址允许 HTTP），且不含路径。", "Public servers require an HTTPS origin without a path (HTTP is only allowed for private LAN hosts)."))
        }
        c.scheme = scheme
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
