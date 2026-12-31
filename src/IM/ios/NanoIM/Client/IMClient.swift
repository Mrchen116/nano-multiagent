import Foundation

struct ContactDelta: Decodable, Sendable {
    let upserts: [Contact]
    let removed_user_ids: [String]

    func apply(to contacts: inout [String: Contact]) {
        for id in removed_user_ids { contacts[id] = nil }
        for contact in upserts { contacts[contact.id] = contact }
    }

    /// A search result or a selection may lose rows, but never gains unsolicited entries.
    func updateExisting(_ contacts: [Contact]) -> [Contact] {
        let removed = Set(removed_user_ids)
        let updates = Dictionary(upserts.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
        return contacts.compactMap { removed.contains($0.id) ? nil : updates[$0.id] ?? $0 }
    }
}

/// Completed contact reads also refresh identity views outside the requesting screen.
struct ContactDirectoryUpdate: Sendable {
    static let notification = Notification.Name("crewdenContactDirectoryUpdated")
    let userID: String
    let contacts: [Contact]
    let complete: Bool

    func apply(to current: inout [String: Contact]) {
        if complete { current.removeAll(keepingCapacity: true) }
        for contact in contacts { current[contact.user_id] = contact }
    }
}

/// Real-time profile updates keep open avatar caches and contact snapshots aligned across tabs.
struct UserProfileUpdate: Sendable {
    static let notification = Notification.Name("crewdenUserProfileUpdated")
    let viewerUserID: String
    let userID: String
    let displayName: String?
    let avatarVersion: String?
    let hasAvatarVersion: Bool

    func apply(to contact: inout Contact) {
        if contact.id == userID {
            if let displayName { contact.display_name = displayName }
            if hasAvatarVersion { contact.avatar_version = avatarVersion }
        } else if (contact.owner_user_id ?? contact.owner_id) == userID, let displayName {
            contact.owner_display_name = displayName
        }
    }
}

/// Typed feature operations share this authenticated transport rather than managing tokens.
actor IMClient {
    nonisolated var baseURL: URL { session.baseURL }
    nonisolated var storageOrigin: URL { session.storageOrigin }
    private var usageGate = UsageActivityGate()
    private var usageUserID: String?
    nonisolated let session: Session
    init(baseURL: URL, session: Session? = nil) {
        self.session = session ?? Session(baseURL: baseURL)
    }
    func serverURL() -> URL { baseURL }
    /// Refreshes consent without changing authentication state; failures leave collection disabled.
    func refreshUsageConsent() async -> UsageConsent? {
        let userID = await session.currentUser()?.id
        if usageUserID != userID { usageGate.resetAccount(); usageUserID = userID }
        let revision = usageGate.revision
        do {
            let (data, response) = try await session.usageRequest(operation: .usageConsent, expectedUserID: userID)
            try IMHTTPRoute.validateReply(data, path: "/im/v1/usage/consent", method: "GET", operations: [.usageConsent], status: response.statusCode)
            var consent = try JSONDecoder().decode(UsageConsent.self, from: data)
            guard let userID, await session.currentUser()?.id == userID,
                  revision == usageGate.revision else { return nil }
            usageUserID = userID
            if let pending = usageGate.pendingChoice {
                if pending.receiver != consent.receiver || pending.policy_version != consent.policy_version {
                    usageGate.resetAccount()
                } else {
                    consent.pendingChoice = pending.enabled
                }
            }
            usageGate.update(enabled: consent.canSendActivity, generation: consent.generation)
            return consent
        } catch {
            usageGate.update(enabled: false, generation: "", expectedRevision: revision)
            return nil
        }
    }
    func setUsageConsent(_ input: UsageConsentInput, for viewer: AuthUser) async throws -> UsageConsent {
        guard let user = await session.currentUser(), user.accountEnabled, user.id == viewer.id,
              user.team_role == viewer.team_role else { throw CancellationError() }
        if usageUserID != user.id { usageGate.resetAccount(); usageUserID = user.id }
        usageGate.beginChange(input)
        let revision = usageGate.revision
        let encoded = try JSONEncoder().encode(input)
        let (data, response) = try await session.usageRequest(operation: .usageSetConsent, body: .json(encoded), expectedUserID: user.id)
        try IMHTTPRoute.validateReply(data, path: "/im/v1/usage/consent", method: "PATCH", operations: [.usageSetConsent], status: response.statusCode)
        let result = try JSONDecoder().decode(UsageConsent.self, from: data)
        guard let current = await session.currentUser(), current.id == user.id, current.accountEnabled,
              current.team_role == user.team_role, revision == usageGate.revision,
              result.confirms(input, owner: user.team_role == "owner") else { throw CancellationError() }
        usageGate.update(enabled: result.enabled, generation: result.generation, allowResume: true)
        if !result.enabled { UserDefaults.standard.removeObject(forKey: usageIdentityKey(user.id)) }
        return result
    }
    private func usageIdentityKey(_ userID: String) -> String { "crewden.usage.identity." + storageOrigin.absoluteString + "." + userID }
    /// Only a foreground touch/text edit calls this; failed delivery is intentionally dropped.
    func recordUsageInteraction() async {
        guard usageGate.interaction(at: Date().timeIntervalSince1970) else { return }
        let generation = usageGate.generation
        guard let user = await session.currentUser(), user.accountEnabled, user.id == usageUserID, usageGate.enabled, usageGate.generation == generation else { return }
        let key = usageIdentityKey(user.id)
        let previous = UserDefaults.standard.dictionary(forKey: key)
        let clientID: String
        if previous?["generation"] as? String == generation, let saved = previous?["id"] as? String, UUID(uuidString: saved) != nil { clientID = saved }
        else {
            clientID = UUID().uuidString.lowercased()
            UserDefaults.standard.set(["generation": generation, "id": clientID], forKey: key)
        }
        let rawVersion = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown"
        let version = rawVersion.range(of: "^[A-Za-z0-9._-]{1,80}$", options: .regularExpression) != nil ? rawVersion : "unknown"
        let body = UsageActivityInput(kind: "active", client_id: clientID, generation: generation, version: version)
        guard let encoded = try? JSONEncoder().encode(body) else { return }
        _ = try? await session.usageRequest(operation: .usageActivity, body: .json(encoded), expectedUserID: user.id)
    }

    /// Report each foreground activation because another device may have updated the account.
    func syncTimeZone() async throws {
        let timezone = TimeZone.autoupdatingCurrent.identifier
        struct Result: Decodable, Sendable, IMHTTPReply {
            static let imReplies: Set<IMNativeOperation> = [.settingsTimezone]
            let timezone: String
        }
        let _: Result = try await send("/im/v1/me/timezone", method: "PATCH", body: ["timezone": timezone])
    }
    func get<T: IMHTTPReply>(_ path: String, query: IMQuery = .empty, timeout: TimeInterval? = nil) async throws -> T {
        try await decode(path, query: query, timeout: timeout)
    }
    func send<T: IMHTTPReply, B: IMHTTPBody>(_ path: String, method: String = "POST", body: B, timeout: TimeInterval? = nil, credential: NodeCredentialRoute? = nil) async throws -> T {
        try await decode(path, method: method, body: .json(try JSONEncoder().encode(body)), requests: B.imRequests, timeout: timeout, credential: credential)
    }
    func delete<T: IMHTTPReply>(_ path: String, query: IMQuery = .empty, timeout: TimeInterval? = nil) async throws -> T {
        try await decode(path, method: "DELETE", query: query, timeout: timeout)
    }
    /// Persisted message bytes and binary uploads use their specific wire operation on replay.
    func encodedRequest<T: IMHTTPReply>(_ operation: IMNativeOperation, _ path: String, body: IMHTTPPayload,
                                        query: IMQuery = .empty, idempotencyKey: String? = nil, timeout: TimeInterval? = nil) async throws -> T {
        try await decode(path, method: operation.method, body: body, query: query,
                         idempotencyKey: idempotencyKey, requests: [operation], timeout: timeout)
    }
    private func decode<T: IMHTTPReply>(_ path: String, method: String = "GET", body: IMHTTPPayload = .none,
                                         query: IMQuery = .empty, idempotencyKey: String? = nil,
                                         requests: Set<IMNativeOperation>? = nil, timeout: TimeInterval? = nil, credential: NodeCredentialRoute? = nil) async throws -> T {
        let projections = requests.map(T.imReplies.intersection) ?? T.imReplies
        let (data, response) = try await session.request(path: path, method: method, body: body, query: query.items,
                                                  idempotencyKey: idempotencyKey, operations: projections, timeout: timeout, credential: credential)
        try IMHTTPRoute.validateReply(data, path: path, method: method, operations: projections, status: response.statusCode)
        return try JSONDecoder().decode(T.self, from: data.isEmpty ? Data("{}".utf8) : data)
    }
    func contactPage(kind: String? = nil, search: String = "", cursor: String? = nil) async throws -> ItemsPage<Contact> {
        try await get("/im/v1/contacts", query: IMQuery.chatListContacts(q: search, kind: kind, cursor: cursor))
    }

    func contact(userID: String) async throws -> Contact {
        try await get("/im/v1/contacts/\(userID.pathComponent)")
    }

    func agentContact(id: String, userID: String? = nil) async throws -> Contact? {
        if let userID {
            let value = try await contact(userID: userID)
            return value.agent_id == id ? value : nil
        }
        // Some deep links have only the Agent ID. Resolve an exact match inside the scoped search.
        var cursor: String?
        repeat {
            let page = try await contactPage(kind: "agent", search: id, cursor: cursor)
            if let match = page.items.first(where: { $0.agent_id == id }) { return match }
            cursor = page.next_cursor
            try Task.checkCancellation()
        } while cursor != nil
        return nil
    }

    func chatImageThumbnail(_ source: String) async throws -> (Data, String) {
        let url = try ServerOrigin.resource(source, base: baseURL)
        guard let route = ChatMediaRoute(url), url.query == nil else { throw URLError(.unsupportedURL) }
        let query: IMQuery = route == .image ? IMQuery.mediaReadImage(view: "thumbnail") : IMQuery.mediaReadFile(view: "thumbnail")
        return try await protectedResource(source, query: query)
    }

    func protectedResource(_ source: String, query: IMQuery = .empty) async throws -> (Data, String) {
        let url = try ServerOrigin.resource(source, base: baseURL)
        let path = url.path(percentEncoded: true) + (url.query(percentEncoded: true).map { "?" + $0 } ?? "")
        let (data, response) = try await session.request(path: path, query: query.items, operations: [.mediaReadAvatar, .mediaReadImage, .mediaReadFile])
        return (data, response.mimeType ?? "application/octet-stream")
    }

    func authConfig() async throws -> IMAuthConfig {
        try await session.fetchAuthConfig()
    }

    func sendEmailCode(purpose: String, email: String, inviteCode: String? = nil, locale: String = "zh") async throws -> IMEmailCodeReceipt {
        try await session.sendEmailCode(purpose: purpose, email: email, inviteCode: inviteCode, locale: locale)
    }

    func confirmPasswordReset(email: String, code: String, newPassword: String) async throws {
        try await session.confirmPasswordReset(email: email, code: code, newPassword: newPassword)
    }

    func changePassword(currentPassword: String?, newPassword: String) async throws -> AuthUser {
        try await session.changePassword(currentPassword: currentPassword, newPassword: newPassword)
    }

    func accountSecurity() async throws -> IMAccountSecurity {
        try await get("/im/v1/me/security")
    }

    func sendBindEmailCode(email: String, locale: String = "zh") async throws -> IMEmailCodeReceipt {
        try await send("/im/v1/me/email/send-code", body: IMSendBindEmailCodeBody(email: email.trimmingCharacters(in: .whitespacesAndNewlines), locale: locale))
    }

    func confirmBindEmail(email: String, code: String) async throws -> IMAccountSecurity {
        try await send("/im/v1/me/email/confirm", body: IMConfirmBindEmailBody(email: email.trimmingCharacters(in: .whitespacesAndNewlines), code: code.trimmingCharacters(in: .whitespacesAndNewlines)))
    }

    func startOAuthLink(provider: String) async throws -> URL {
        let encodedProvider = provider.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? provider
        let reply: IMStartOAuthLinkReply = try await send("/im/v1/me/oauth/\(encodedProvider)/start", body: IMStartOAuthLinkBody(client: "ios", return_to: nil))
        guard let url = URL(string: reply.authorize_url) else { throw URLError(.badURL) }
        return url
    }

    func unlinkOAuth(provider: String) async throws -> IMAccountSecurity {
        let encodedProvider = provider.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? provider
        return try await delete("/im/v1/me/oauth/\(encodedProvider)")
    }

    func createMemberResetLink(userID: String) async throws -> IMMemberResetLinkReply {
        let encodedID = userID.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? userID
        return try await send("/im/v1/company/members/\(encodedID)/password-reset-link", body: SettingsActionBody())
    }

    func protectedInvites() async throws -> [IMProtectedInvite] {
        let reply: IMProtectedInviteList = try await get("/im/v1/company/protected-invites")
        return reply.invites
    }

    func claimPublishedInvite(ref: String) async throws -> String {
        let reply: IMProtectedInviteClaim = try await send("/im/v1/team/invite-publications/\(ref.pathComponent)/claim", body: SettingsActionBody())
        return reply.invite_url
    }

    func claimProtectedInvite(id: String) async throws -> String {
        let reply: IMProtectedInviteClaim = try await send("/im/v1/company/protected-invites/\(id.pathComponent)/claim", body: SettingsActionBody())
        return reply.invite_url
    }

    func revokeProtectedInvite(id: String) async throws -> IMProtectedInvite {
        try await send("/im/v1/company/protected-invites/\(id.pathComponent)/revoke", body: SettingsActionBody())
    }

    func companyInvites() async throws -> [IMInviteCodeItem] {
        let reply: IMInviteListReply = try await get("/im/v1/company/invites")
        return reply.invites
    }

    func createCompanyInvite(note: String? = nil, maxUses: Int? = nil, expiresInHours: Int? = nil) async throws -> IMInviteCodeItem {
        let trimmed = note?.trimmingCharacters(in: .whitespacesAndNewlines)
        return try await send("/im/v1/company/invites", body: IMCreateInviteBody(
            note: trimmed?.isEmpty == false ? trimmed : nil,
            max_uses: maxUses,
            expires_in_hours: expiresInHours
        ))
    }

    func revokeCompanyInvite(id: String) async throws -> IMInviteCodeItem {
        let encodedID = id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? id
        return try await send("/im/v1/company/invites/\(encodedID)/revoke", body: SettingsActionBody())
    }
}
