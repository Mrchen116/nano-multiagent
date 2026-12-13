import Foundation

struct TeamInvite: Equatable, Sendable {
    let origin: URL
    let code: String

    static func parse(_ input: String, currentOrigin: URL, allowLoopback: Bool = false) throws -> TeamInvite {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.range(of: "^[A-Za-z0-9_-]{1,128}$", options: .regularExpression) != nil {
            return TeamInvite(origin: currentOrigin, code: text)
        }
        guard var components = URLComponents(string: text),
              ["https", "http"].contains(components.scheme?.lowercased() ?? ""),
              components.user == nil, components.password == nil,
              components.path == "/register", components.fragment == nil,
              let invites = components.queryItems?.filter({ $0.name == "invite" }), invites.count == 1,
              let code = invites[0].value, code.range(of: "^[A-Za-z0-9_-]{1,128}$", options: .regularExpression) != nil else {
            throw APIError(status: 0, detail: L("请粘贴有效的团队邀请链接或邀请码。", "Paste a valid team invitation link or code."))
        }
        components.path = ""; components.query = nil
        guard let originText = components.string else { throw URLError(.badURL) }
        return TeamInvite(origin: try ServerOrigin.parse(originText, allowLoopback: allowLoopback), code: code)
    }
}
