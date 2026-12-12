import XCTest
@testable import NanoIM

final class AuthPhase1Tests: XCTestCase {
    private var attemptDirectory: URL!
    private var attemptStore: SendAttemptStore { SendAttemptStore(directory: attemptDirectory) }
    private let origin = URL(string: "https://im.example.test")!

    override func setUpWithError() throws {
        attemptDirectory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    }

    override func tearDownWithError() throws {
        if FileManager.default.fileExists(atPath: attemptDirectory.path) {
            try FileManager.default.removeItem(at: attemptDirectory)
        }
    }

    private func sampleUser(hasPassword: Bool = true, email: String? = "alice@example.com") -> AuthUser {
        AuthUser(
            id: "u-alice",
            username: "alice",
            display_name: "Alice",
            owner_id: "o-alice",
            locale: "zh",
            membership_status: "active",
            is_company_admin: false,
            default_entry_node_id: nil,
            owned_node_ids: [],
            created_at: "2026-01-01T00:00:00Z",
            email: email,
            email_verified: email != nil,
            has_password: hasPassword,
            team_role: "member"
        )
    }

    func testRegistrationCodeWaitAppliesToTheRecipientOrToTheRateLimitedService() {
        let now = Date()
        let sent = RegistrationCodeCooldown(server: "one", email: "ali@example.com", until: now.addingTimeInterval(60))
        XCTAssertEqual(sent.remaining(server: "one", email: " ALI@example.com ", now: now), 60)
        XCTAssertEqual(sent.remaining(server: "one", email: "alice@example.com", now: now), 0)
        let limited = RegistrationCodeCooldown(server: "one", email: nil, until: now.addingTimeInterval(45))
        XCTAssertEqual(limited.remaining(server: "one", email: "alice@example.com", now: now), 45)
        XCTAssertEqual(limited.remaining(server: "two", email: "alice@example.com", now: now), 0)
        XCTAssertEqual(limited.remaining(server: "one", email: "alice@example.com", now: now.addingTimeInterval(45)), 0)
    }

    func testFetchAuthConfigDecodesCapabilitiesWithoutAuthHeader() async throws {
        let payload = Data("""
        {
          "registration_mode": "invite",
          "team_name": "Design Crew",
          "public_application_enabled": false,
          "email_enabled": true,
          "email_verification_required": true,
          "password_reset_mode": "email",
          "oauth_providers": ["google", "github"]
        }
        """.utf8)
        let transport = AuthPhase1StubTransport(routes: ["/im/v1/auth/config": (200, payload)])
        let session = Session(baseURL: origin, transport: transport, credentials: LockedMemoryCredentials(nil), sendAttempts: attemptStore)
        let config = try await session.fetchAuthConfig()
        XCTAssertEqual(config.registration_mode, "invite")
        XCTAssertEqual(config.team_name, "Design Crew")
        XCTAssertFalse(config.public_application_enabled)
        XCTAssertTrue(config.email_enabled)
        XCTAssertTrue(config.email_verification_required)
        XCTAssertEqual(config.password_reset_mode, "email")
        XCTAssertEqual(config.oauth_providers, ["google", "github"])
        let sent = await transport.recorded()
        XCTAssertEqual(sent.count, 1)
        XCTAssertNil(sent[0].value(forHTTPHeaderField: "Authorization"))
    }

    func testSetupSendsTeamNameAndInstallsOwnerSession() async throws {
        var owner = sampleUser()
        owner.team_role = "owner"
        owner.team = .init(name: "Design Crew", active_member_count: 1, invite_enabled: false,
                           public_application_enabled: false, pending_request_count: 0)
        let transport = AuthPhase1StubTransport(routes: [
            "/im/v1/auth/setup": (200, try TokenPair(access_token: "owner-at", refresh_token: "owner-rt", user: owner).responseFixture()),
        ])
        let vault = LockedMemoryCredentials(nil)
        let session = Session(baseURL: origin, transport: transport, credentials: vault, sendAttempts: attemptStore)
        let result = try await session.setupTeam(username: "alice", password: "password-123", displayName: "Alice", teamName: "Design Crew", locale: "en")
        XCTAssertTrue(result.accountEnabled)
        XCTAssertTrue(result.canManageTeam)
        XCTAssertEqual(try vault.load()?.refresh_token, "owner-rt")
        let sent = await transport.recorded()
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(sent.first?.httpBody)) as? [String: Any])
        XCTAssertEqual(body["team_name"] as? String, "Design Crew")
        XCTAssertNil(sent.first?.value(forHTTPHeaderField: "X-IM-Session"))
    }

    func testPendingOAuthSessionStaysRestricted() async throws {
        var pending = sampleUser()
        pending.membership_status = "pending"
        pending.team_role = nil
        var response = try XCTUnwrap(JSONSerialization.jsonObject(with: TokenPair(access_token: "pending-at", refresh_token: "pending-rt", user: pending).responseFixture()) as? [String: Any])
        response["is_new_user"] = true
        let transport = AuthPhase1StubTransport(routes: [
            "/im/v1/auth/oauth/exchange": (200, try JSONSerialization.data(withJSONObject: response)),
        ])
        let session = Session(baseURL: origin, transport: transport, credentials: LockedMemoryCredentials(nil), sendAttempts: attemptStore)
        let result = try await session.exchangeOAuth(code: "once")
        XCTAssertFalse(result.user.accountEnabled)
        XCTAssertNil(result.user.team)
    }

    func testInvitationPreviewIsAnonymousAndJoinRequestPaginationAndReviewKeepTypedRoutes() async throws {
        let current = sampleUser()
        let transport = AuthPhase1StubTransport(routes: [
            "/im/v1/auth/invite-preview": (200, Data(#"{"valid":true,"team_name":"Design Crew","inviter_display_name":"Lin Yao"}"#.utf8)),
            "/im/v1/auth/refresh": (200, try TokenPair(access_token: "at", refresh_token: "rt", user: current).responseFixture()),
            "/im/v1/company/members": (200, Data(#"{"members":[],"next_cursor":"next-page"}"#.utf8)),
            "/im/v1/company/members/applicant/reject": (200, try wireFixture(current)),
        ])
        let session = Session(baseURL: origin, transport: transport, credentials: LockedMemoryCredentials(StoredSession(refresh_token: "old", user: current)), sendAttempts: attemptStore)
        let preview = try await session.previewInvite(code: "A_B-123")
        XCTAssertTrue(preview.valid)
        XCTAssertEqual(preview.inviter_display_name, "Lin Yao")
        let client = IMClient(baseURL: origin, session: session)
        let page = try await client.settingsMembers(cursor: "page-2", status: "pending")
        XCTAssertEqual(page.next_cursor, "next-page")
        _ = try await client.reviewJoinRequest("applicant", approve: false)
        let requests = await transport.recorded()
        let previewRequest = try XCTUnwrap(requests.first { $0.url?.path == "/im/v1/auth/invite-preview" })
        XCTAssertNil(previewRequest.value(forHTTPHeaderField: "Authorization"))
        XCTAssertNil(previewRequest.value(forHTTPHeaderField: "Cookie"))
        XCTAssertEqual(URLComponents(url: try XCTUnwrap(previewRequest.url), resolvingAgainstBaseURL: false)?.queryItems, [URLQueryItem(name: "code", value: "A_B-123")])
        let list = try XCTUnwrap(requests.first { $0.url?.path == "/im/v1/company/members" })
        let query = URLComponents(url: try XCTUnwrap(list.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        XCTAssertTrue(query.contains(URLQueryItem(name: "status", value: "pending")))
        XCTAssertTrue(query.contains(URLQueryItem(name: "cursor", value: "page-2")))
        XCTAssertEqual(requests.last?.httpMethod, "POST")
    }

    func testChangePasswordRotatesSessionInPlaceWithoutCredentialsTermination() async throws {
        let initialUser = sampleUser(hasPassword: true)
        let rotatedUser = sampleUser(hasPassword: true)
        let refreshPayload = try TokenPair(access_token: "access-1", refresh_token: "refresh-1", user: initialUser).responseFixture()
        let changePayload = try TokenPair(access_token: "access-2", refresh_token: "refresh-2", user: rotatedUser).responseFixture()
        let transport = AuthPhase1StubTransport(routes: [
            "/im/v1/auth/refresh": (200, refreshPayload),
            "/im/v1/me/password": (200, changePayload),
            "/im/v1/auth/me": (200, try wireFixture(rotatedUser)),
        ])
        let vault = LockedMemoryCredentials(StoredSession(refresh_token: "refresh-0", user: initialUser))
        let session = Session(baseURL: origin, transport: transport, credentials: vault, sendAttempts: attemptStore)
        let client = IMClient(baseURL: origin, session: session)

        let updated = try await client.changePassword(currentPassword: "old-password", newPassword: "new-password-123")
        XCTAssertEqual(updated.id, initialUser.id)
        let termination = await session.termination
        XCTAssertNil(termination)
        XCTAssertEqual(try vault.load()?.refresh_token, "refresh-2")

        // Subsequent authenticated request must use the newly rotated access token.
        let _: AuthUser = try await client.get("/im/v1/auth/me")
        let requests = await transport.recorded()
        let meReq = try XCTUnwrap(requests.last { $0.url?.path == "/im/v1/auth/me" })
        XCTAssertEqual(meReq.value(forHTTPHeaderField: "Authorization"), "Bearer access-2")
    }

    func testExchangeOAuthInstallsProgramTokenPairWithIosClient() async throws {
        let user = sampleUser(hasPassword: false, email: "oauth@example.com")
        var object: [String: Any] = [
            "access_token": "oauth-access",
            "refresh_token": "oauth-refresh",
            "user": try JSONSerialization.jsonObject(with: wireFixture(user)),
            "is_new_user": true,
            "return_to": "/chat",
        ]
        let replyData = try JSONSerialization.data(withJSONObject: object)
        let transport = AuthPhase1StubTransport(routes: ["/im/v1/auth/oauth/exchange": (200, replyData)])
        let vault = LockedMemoryCredentials(nil)
        let session = Session(baseURL: origin, transport: transport, credentials: vault, sendAttempts: attemptStore)

        let exchanged = try await session.exchangeOAuth(code: "one-time-code-xyz")
        XCTAssertTrue(exchanged.is_new_user)
        XCTAssertEqual(exchanged.user.id, user.id)
        XCTAssertEqual(try vault.load()?.refresh_token, "oauth-refresh")

        let recorded = await transport.recorded()
        let req = try XCTUnwrap(recorded.first)
        let body = try JSONDecoder().decode([String: String].self, from: try XCTUnwrap(req.httpBody))
        XCTAssertEqual(body["code"], "one-time-code-xyz")
        XCTAssertEqual(body["client"], "ios")
        object.removeAll()
    }

    func testOAuthCallbackParserHandlesLoginLinkErrorsAndInvalidURLs() throws {
        XCTAssertEqual(
            try OAuthCallbackParser.parse(URL(string: "crewden://auth/callback?code=abc123")!),
            .loginCode("abc123")
        )
        XCTAssertEqual(
            try OAuthCallbackParser.parse(URL(string: "crewden://auth/link?status=ok&provider=github")!),
            .linked(provider: "github")
        )
        XCTAssertEqual(
            try OAuthCallbackParser.parse(URL(string: "crewden://auth/callback?error=email_unverified_conflict&provider=google")!),
            .failed(code: "email_unverified_conflict", provider: "google")
        )
        XCTAssertThrowsError(try OAuthCallbackParser.parse(URL(string: "https://evil.example/auth/callback?code=abc")!))
    }

    func testNewAuthErrorCodesMapToFriendlyMessages() {
        let codes = [
            "invalid_email_code",
            "email_code_required",
            "invalid_email",
            "email_auth_disabled",
            "invite_code_required",
            "invite_code_invalid",
            "registration_closed",
            "last_auth_method",
            "current_password_required",
            "invalid_current_password",
            "email_unverified_conflict",
            "missing_verified_email",
            "oauth_code_invalid",
        ]
        for code in codes {
            let err = APIError(status: 400, detail: "raw detail", code: code)
            XCTAssertNotNil(err.errorDescription)
            XCTAssertNotEqual(err.errorDescription, "raw detail", "Expected mapped copy for \(code)")
        }
    }
}

private actor AuthPhase1StubTransport: HTTPTransport {
    let routes: [String: (Int, Data)]
    var requests: [URLRequest] = []

    init(routes: [String: (Int, Data)]) {
        self.routes = routes
    }

    func recorded() -> [URLRequest] { requests }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests.append(request)
        let path = request.url?.path ?? ""
        let (status, payload) = routes[path] ?? (404, Data("{\"detail\":\"not found\"}".utf8))
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        return (payload, response)
    }
}
