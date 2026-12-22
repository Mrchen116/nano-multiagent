import SwiftUI
import XCTest
@testable import NanoIM

final class SessionTests: XCTestCase {
    private var attemptDirectory: URL!
    private var attemptStore: SendAttemptStore { SendAttemptStore(directory: attemptDirectory) }
    override func setUpWithError() throws {
        attemptDirectory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    }
    override func tearDownWithError() throws {
        if FileManager.default.fileExists(atPath: attemptDirectory.path) { try FileManager.default.removeItem(at: attemptDirectory) }
    }

    private let origin = URL(string: "https://im.example.test")!
    private func user(_ id: String = "alice") -> AuthUser {
        AuthUser(id: id, username: id, display_name: id, owner_id: id, locale: "en", membership_status: "active", is_company_admin: false, default_entry_node_id: nil, owned_node_ids: [], created_at: "2026-01-01")
    }
    private func pair(_ user: AuthUser, token: String = "rotated") throws -> Data {
        try TokenPair(access_token: "access-" + token, refresh_token: token, user: user).responseFixture()
    }
    func testPairPreservesLANIdentity() throws {
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: pair(user())) as? [String: Any])
        json["lan_im_id"] = "01234567-89ab-4def-89ab-0123456789ab"
        let decoded = try TokenPair.decode(JSONSerialization.data(withJSONObject: json), for: .identityPairRedeem)
        let saved = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(decoded)) as? [String: Any])
        XCTAssertEqual(saved["lan_im_id"] as? String, json["lan_im_id"] as? String)
    }

    func testOnlyActiveMembershipUnlocksProductAndTeamRoles() throws {
        var value = user()
        value.team_role = "owner"
        for status in ["pending", "rejected", "suspended"] {
            value.membership_status = status
            let restored = try JSONDecoder().decode(AuthUser.self, from: JSONEncoder().encode(value))
            XCTAssertFalse(restored.accountEnabled)
            XCTAssertFalse(restored.canManageTeam)
        }
        value.membership_status = "active"
        XCTAssertTrue(value.accountEnabled)
        XCTAssertTrue(value.canManageTeam)
        value.team_role = "member"
        XCTAssertFalse(value.canManageTeam)
    }

    func testSoloSimplificationNeverHidesOpenApplicationsOrPendingRequests() {
        let solo = IMTeamProjection(name: "My Crew", active_member_count: 1, invite_enabled: false,
                                    public_application_enabled: false, pending_request_count: 0)
        XCTAssertTrue(solo.isSimplified(soloMode: true))
        XCTAssertFalse(solo.isSimplified(soloMode: false))
        for team in [
            IMTeamProjection(name: "Crew", active_member_count: 1, invite_enabled: false, public_application_enabled: true, pending_request_count: 0),
            IMTeamProjection(name: "Crew", active_member_count: 1, invite_enabled: false, public_application_enabled: false, pending_request_count: 1),
            IMTeamProjection(name: "Crew", active_member_count: 2, invite_enabled: false, public_application_enabled: false, pending_request_count: 0),
            IMTeamProjection(name: "Crew", active_member_count: 1, invite_enabled: true, public_application_enabled: false, pending_request_count: 0),
        ] { XCTAssertFalse(team.isSimplified(soloMode: true)) }
    }
    func testOptionalUsageCannotRefreshOrInvalidateAuthentication() async throws {
        let transport = SessionTestTransport(refreshData: try pair(user()), usageStatus: 401)
        let vault = LockedMemoryCredentials(StoredSession(refresh_token: "old", user: user()))
        let session = Session(baseURL: origin, transport: transport, credentials: vault, sendAttempts: attemptStore)
        do { _ = try await session.usageRequest(operation: .usageConsent); XCTFail("No access token yet") } catch {}
        let before = await transport.recorded()
        XCTAssertTrue(before.isEmpty)
        _ = try await session.restore()
        do { _ = try await session.usageRequest(operation: .usageConsent); XCTFail("401 must be dropped") } catch {}
        let requests = await transport.recorded()
        XCTAssertEqual(requests.filter { $0.url?.path == "/im/v1/auth/refresh" }.count, 1)
        XCTAssertEqual(try vault.load()?.user.id, "alice")
        let current = await session.currentUser()
        XCTAssertEqual(current?.id, "alice")
    }

    func testConcurrentRequestsShareRefreshAndUseBearerWithoutBrowserCookies() async throws {
        let data = try pair(user())
        let transport = SessionTestTransport(refreshData: data, held: ["/im/v1/auth/refresh"])
        let vault = LockedMemoryCredentials(StoredSession(refresh_token: "old", user: user()))
        let session = Session(baseURL: origin, transport: transport, credentials: vault, sendAttempts: attemptStore)
        let first = Task { try await session.request(path: "/im/v1/policies") }
        await transport.waitFor("/im/v1/auth/refresh")
        let second = Task { try await session.request(path: "/im/v1/nodes") }
        await transport.release("/im/v1/auth/refresh")
        _ = try await first.value; _ = try await second.value
        let requests = await transport.recorded()
        XCTAssertEqual(requests.filter { $0.url?.path == "/im/v1/auth/refresh" }.count, 1)
        for request in requests where request.url?.path != "/im/v1/auth/refresh" {
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer access-rotated")
            XCTAssertNil(request.value(forHTTPHeaderField: "X-IM-Session"))
            XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        }
        XCTAssertEqual(try vault.load()?.refresh_token, "rotated")
    }
    func testThumbnailAndOriginalUseAuthorizedIMMediaRoutes() async throws {
        let transport = SessionTestTransport(refreshData: try pair(user()))
        let vault = LockedMemoryCredentials(StoredSession(refresh_token: "old", user: user()))
        let session = Session(baseURL: origin, transport: transport, credentials: vault, sendAttempts: attemptStore)
        let client = IMClient(baseURL: origin, session: session)
        let image = "/im/v1/conversations/chat/images/original"
        let attachment = "/im/v1/conversations/chat/attachments/original"
        _ = try await client.chatImageThumbnail(image)
        _ = try await client.chatImageThumbnail(attachment)
        _ = try await client.protectedResource(image)
        do {
            _ = try await client.chatImageThumbnail("https://elsewhere.example.test" + image)
            XCTFail("Off-origin thumbnail requested")
        } catch {}
        let requests = await transport.recorded().filter { $0.url?.path != "/im/v1/auth/refresh" }
        XCTAssertEqual(requests.map { $0.url?.path }, [image, attachment, image])
        XCTAssertEqual(requests.map { $0.url?.query }, ["view=thumbnail", "view=thumbnail", nil])
        XCTAssertTrue(requests.allSatisfy { $0.value(forHTTPHeaderField: "Authorization") == "Bearer access-rotated" })
    }

    func testReadingForegroundAndPreviewPoolsExcludeAuxiliaryRequestsAndWrites() {
        let prefix = "/im/v1/conversations/chat"
        func lane(_ path: String, _ method: String = "GET") -> LiveTransport.Lane {
            var request = URLRequest(url: URL(string: path, relativeTo: origin)!)
            request.httpMethod = method
            return LiveTransport.lane(for: request)
        }
        for suffix in ["", "/messages", "/messages/m", "/messages/m/context", "/threads/root", "/images/a", "/attachments/a"] {
            XCTAssertEqual(lane(prefix + suffix), .foreground, suffix)
        }
        XCTAssertEqual(lane(prefix + "/images/a?view=thumbnail"), .preview)
        XCTAssertEqual(lane(prefix + "/attachments/a?view=thumbnail"), .preview)
        XCTAssertEqual(lane("/im/v1/users/alice/avatar?v=chosen"), .preview)
        XCTAssertEqual(lane("/im/v1/contacts"), .standard)
        XCTAssertEqual(lane("/im/v1/nodes"), .standard)
        XCTAssertEqual(lane(prefix + "/read", "POST"), .standard)
        XCTAssertEqual(lane(prefix + "/messages", "POST"), .standard)
    }

    func testSwiftDTOAndDictionaryFieldDriftStopsBeforeTokenRefresh() async throws {
        let transport = SessionTestTransport(refreshData: try pair(user()))
        let vault = LockedMemoryCredentials(StoredSession(refresh_token: "old", user: user()))
        let session = Session(baseURL: origin, transport: transport, credentials: vault, sendAttempts: attemptStore)
        let client = IMClient(baseURL: origin, session: session)
        do {
            let _: AuthUser = try await client.get("/im/v1/nodes")
            XCTFail("Node directory decoded as an account")
        } catch let error as IMHTTPContractError { XCTAssertEqual(error.operation, "GET /im/v1/nodes") }
        do {
            let _: Conversation = try await client.send("/im/v1/conversations/chat/read", body: ["wrong_field":"message"])
            XCTFail("Read receipt accepted an unrelated dictionary")
        } catch let error as IMHTTPContractError { XCTAssertTrue(error.problem.contains("request fields")) }
        let sent = await transport.requests
        XCTAssertTrue(sent.isEmpty)
    }

    func testInvalidOperationsAndBodyModesFailBeforeTransport() async throws {
        let transport = SessionTestTransport(refreshData: try pair(user()))
        let session = Session(baseURL: origin, transport: transport, credentials: LockedMemoryCredentials(StoredSession(refresh_token: "old", user: user())), sendAttempts: attemptStore)
        let json = Data("{}".utf8)
        let calls: [(String, String, IMHTTPPayload)] = [
            ("GET", "/im/v1/company/join", .none),
            ("GET", "/im/v1/unregistered", .none),
            ("GET", "/im/ws/user", .none),
            ("POST", "/im/v1/company/join", .none),
            ("POST", "/im/v1/company/join", .json(Data("{".utf8))),
            ("POST", "/im/v1/company/join", .binary(json, contentType: "application/json")),
            ("POST", "/im/v1/uploads", .json(json)),
            ("GET", "/im/v1/nodes", .json(json)),
            ("GET", "/im/v1/agents/" + String(repeating: "a", count: IMHTTPRoute.maxParamLength + 1) + "/role", .none),
        ]
        for (method, path, payload) in calls {
            do {
                _ = try await session.request(path: path, method: method, body: payload)
                XCTFail("Unexpected dispatch of " + method + " " + path)
            } catch let error as IMHTTPContractError {
                XCTAssertTrue(error.operation.hasPrefix(method + " "))
            }
        }
        let recorded = await transport.recorded()
        XCTAssertTrue(recorded.isEmpty)

        let acceptedLongPath = "/im/v1/agents/" + String(repeating: "a", count: 150) + "/role"
        _ = try await session.request(path: acceptedLongPath, method: "GET", body: .none)
        let acceptedBoundaryPath = "/im/v1/agents/" + String(repeating: "a", count: IMHTTPRoute.maxParamLength) + "/role"
        _ = try await session.request(path: acceptedBoundaryPath, method: "GET", body: .none)
        let dispatchedPaths = await transport.recorded().compactMap { $0.url?.path }
        XCTAssertTrue(dispatchedPaths.contains(acceptedLongPath))
        XCTAssertTrue(dispatchedPaths.contains(acceptedBoundaryPath))
    }

    func testEncodedParameterAndFileBytesSurviveTheProductionRequestBuilder() async throws {
        let transport = SessionTestTransport(refreshData: try pair(user()))
        let session = Session(baseURL: origin, transport: transport, credentials: LockedMemoryCredentials(StoredSession(refresh_token: "old", user: user())), sendAttempts: attemptStore)
        let binary = Data([0, 255, 10])
        let client = IMClient(baseURL: origin, session: session)
        _ = try await client.protectedResource("/im/v1/conversations/a%2Fb/attachments/id%20with%20spaces?filename=a%26b")
        _ = try await session.request(path: "/im/v1/uploads", method: "POST", body: .binary(binary, contentType: "application/json"),
                                      query: IMQuery.mediaUpload(file_name: "test.json", conversation_id: "a/b").items)
        _ = try await session.request(path: "/im/v1/auth/ws-ticket", method: "POST", body: .json(Data("{}".utf8)), operations: [.chatRelayWsTicket])
        let requests = await transport.recorded()
        let read = try XCTUnwrap(requests.first { $0.url?.path(percentEncoded: true).hasSuffix("/attachments/id%20with%20spaces") == true })
        XCTAssertEqual(read.url?.path(percentEncoded: true), "/im/v1/conversations/a%2Fb/attachments/id%20with%20spaces")
        XCTAssertEqual(URLComponents(url: try XCTUnwrap(read.url), resolvingAgainstBaseURL: false)?.queryItems, [.init(name: "filename", value: "a&b")])
        let upload = try XCTUnwrap(requests.first { $0.url?.path == "/im/v1/uploads" })
        XCTAssertEqual(upload.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertEqual(upload.httpBody, binary)
        let ticket = try XCTUnwrap(requests.first { $0.url?.path == "/im/v1/auth/ws-ticket" })
        XCTAssertEqual(ticket.httpBody, Data("{}".utf8))
        XCTAssertEqual(ticket.value(forHTTPHeaderField: "Content-Type"), "application/json")
    }

    /// A same-revision IM test listener owns these disposable users. All calls use the live URLSession.
    func testProgramLoginAndCompanyActionsAgainstLocalIM() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard let endpoint = environment["NANO_IOS_CONTRACT_ORIGIN"] else { throw XCTSkip("Requires the isolated IM contract fixture") }
        let base = try XCTUnwrap(URL(string: endpoint))
        XCTAssertEqual(base.host(), "127.0.0.1")
        guard base.host() == "127.0.0.1", let port = base.port, port > 1024 else { return XCTFail("Expected a loopback test listener") }
        let username = "ios-" + UUID().uuidString.lowercased()
        let password = UUID().uuidString
        let applicant = Session(baseURL: base, credentials: LockedMemoryCredentials(nil), sendAttempts: attemptStore)
        let registered = try await applicant.login(username: username, password: password, displayName: "iOS applicant")
        let applicantClient = IMClient(baseURL: base, session: applicant)
        XCTAssertEqual(registered.membership_status, "pending")
        XCTAssertFalse(registered.accountEnabled)

        let admin = Session(baseURL: base, credentials: LockedMemoryCredentials(nil), sendAttempts: attemptStore)
        let adminUser = try await admin.login(username: "ios-contract-admin", password: "isolated-contract-password")
        XCTAssertTrue(adminUser.canManageTeam)
        let adminClient = IMClient(baseURL: base, session: admin)
        let approved = try await adminClient.changeSettingsMember(registered.id, approve: true)
        XCTAssertEqual(approved.membership_status, "active")
        let planner = try await adminClient.agentContact(id: "contract-planner")
        let assistant = try XCTUnwrap(planner)
        let personal = try await adminClient.createConversation(title: "Internal planning", type: "group",
                                                                participants: [assistant.actor], userID: adminUser.id)
        XCTAssertEqual(personal.visibility, "private")
        do {
            let _: Conversation = try await applicantClient.get("/im/v1/conversations/\(personal.id.pathComponent)")
            XCTFail("A nonmember could read the internal group")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 404)
        }
        let shared = try await adminClient.createConversation(title: "Shared planning", type: "group",
                                                              participants: [assistant.actor], userID: adminUser.id, visibility: "public")
        let visible: Conversation = try await applicantClient.get("/im/v1/conversations/\(shared.id.pathComponent)")
        XCTAssertEqual(visible.visibility, "public")
        let room = try await adminClient.createConversation(title: "Contract file transfer", type: "group",
                                                            participants: [.init(type: "user", id: registered.id)],
                                                            userID: adminUser.id, visibility: "private")
        let direct = try await adminClient.createConversation(title: "Contract direct", type: "direct",
                                                              participants: [.init(type: "user", id: registered.id)], userID: adminUser.id)
        let through = "2026-11-01T10:00:00.001Z"
        let discardedGroup = try await adminClient.discardInteractionBackground(room.id, through: through)
        let discardedDirect = try await adminClient.discardInteractionBackground(direct.id, through: through)
        XCTAssertTrue(discardedGroup && discardedDirect)
        let root = try await adminClient.sendMessage(room.id, draft: PendingSend(content: "contract root", attachments: []), userID: adminUser.id)
        let thread = try await adminClient.sendThread(room.id, root: root.id, text: "contract thread", userID: adminUser.id)
        XCTAssertEqual(thread.thread_root_message_id, root.id)
        let fileBytes = Data("{  \"file\" : true }\n".utf8)
        let attachment = try await applicantClient.upload(fileBytes, fileName: "file & sample.json", contentType: "application/json", conversationID: room.id)
        XCTAssertEqual(attachment.file_name, "file & sample.json")
        let (download, mimeType) = try await applicantClient.protectedResource(attachment.url)
        XCTAssertEqual(download, fileBytes)
        XCTAssertEqual(mimeType, "application/json")
        let suspended = try await adminClient.changeSettingsMember(registered.id, approve: false)
        XCTAssertEqual(suspended.membership_status, "suspended")
        do {
            _ = try await applicantClient.protectedResource(attachment.url)
            XCTFail("The old team session still read its protected attachment after suspension")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 401)
        }
        let signedInAgain = try await applicant.login(username: username, password: password)
        XCTAssertEqual(signedInAgain.membership_status, "suspended")
        let invite = try await adminClient.createCompanyInvite(note: "iOS join recovery", maxUses: 1)
        do {
            let _: AuthUser = try await applicantClient.send("/im/v1/team/redeem-invite", body: IMRedeemInviteBody(code: invite.code))
            XCTFail("Suspended users must not recover access with an invitation")
        } catch let error as APIError { XCTAssertEqual(error.status, 409) }

        let rejectedSession = Session(baseURL: base, credentials: LockedMemoryCredentials(nil), sendAttempts: attemptStore)
        let rejectedUser = try await rejectedSession.register(username: "ios-rejected-" + UUID().uuidString.lowercased(), password: password)
        let rejectedClient = IMClient(baseURL: base, session: rejectedSession)
        let pendingPage = try await adminClient.settingsMembers(status: "pending")
        XCTAssertTrue(pendingPage.members.contains { $0.id == rejectedUser.id })
        let rejected = try await adminClient.reviewJoinRequest(rejectedUser.id, approve: false)
        XCTAssertEqual(rejected.membership_status, "rejected")
        let preview = try await rejectedSession.previewInvite(code: invite.code)
        XCTAssertTrue(preview.valid)
        let recovered: AuthUser = try await rejectedClient.send("/im/v1/team/redeem-invite", body: IMRedeemInviteBody(code: invite.code))
        XCTAssertTrue(recovered.accountEnabled)
        let refreshed = try await rejectedSession.updateUser()
        XCTAssertTrue(refreshed.accountEnabled)
        let consumed = try await rejectedSession.previewInvite(code: invite.code)
        XCTAssertFalse(consumed.valid)
    }

    func testForegroundClientAutomaticallyReportsSystemTimezoneOnEachActivation() async throws {
        let transport = SessionTestTransport(refreshData: try pair(user()))
        let session = Session(baseURL: origin, transport: transport, credentials: LockedMemoryCredentials(StoredSession(refresh_token: "old", user: user())), sendAttempts: attemptStore)
        _ = try await session.restore()
        let client = IMClient(baseURL: origin, session: session)
        try await client.syncTimeZone()
        try await client.syncTimeZone()
        let requests = await transport.recorded().filter { $0.url?.path == "/im/v1/me/timezone" }
        XCTAssertEqual(requests.count, 2)
        let body = try XCTUnwrap(requests.first?.httpBody)
        XCTAssertEqual(try JSONDecoder().decode([String: String].self, from: body)["timezone"], TimeZone.autoupdatingCurrent.identifier)
    }
    func testLateAccountResponseCannotReturnAfterSignOut() async throws {
        let transport = SessionTestTransport(refreshData: try pair(user()), held: ["/im/v1/policies"])
        let vault = LockedMemoryCredentials(StoredSession(refresh_token: "old", user: user()))
        let session = Session(baseURL: origin, transport: transport, credentials: vault, sendAttempts: attemptStore)
        let request = Task { try await session.request(path: "/im/v1/policies") }
        await transport.waitFor("/im/v1/policies")
        let revoked = await session.signOut()
        await transport.release("/im/v1/policies")
        do { _ = try await request.value; XCTFail("Old account response was returned") } catch is CancellationError {} catch { XCTFail("Unexpected: \(error)") }
        XCTAssertTrue(revoked)
        XCTAssertNil(try vault.load())
    }
    func testSignOutRevokesCredentialRotatedByInFlightRefresh() async throws {
        let transport = SessionTestTransport(refreshData: try pair(user(), token: "newest"), held: ["/im/v1/auth/refresh"])
        let vault = LockedMemoryCredentials(StoredSession(refresh_token: "old", user: user()))
        let session = Session(baseURL: origin, transport: transport, credentials: vault, sendAttempts: attemptStore)
        let restore = Task { try await session.restore() }
        await transport.waitFor("/im/v1/auth/refresh")
        let updates = await session.updates()
        let localSignOut = Task { for await user in updates { if user == nil { return } } }
        let logout = Task { await session.signOut() }
        await localSignOut.value
        await transport.release("/im/v1/auth/refresh")
        _ = await logout.value
        do { _ = try await restore.value; XCTFail("Restore must not reauthenticate after sign-out") } catch is CancellationError {} catch { XCTFail("Unexpected: \(error)") }
        let requests = await transport.recorded()
        let body = try XCTUnwrap(requests.first { $0.url?.path == "/im/v1/auth/logout" }?.httpBody)
        XCTAssertEqual(try JSONDecoder().decode([String: String].self, from: body)["refresh_token"], "newest")
        XCTAssertNil(try vault.load())
    }
    func testTransientRefreshFailureKeepsCredentialButUnauthorizedClearsIt() async throws {
        for status in [503, 401] {
            let vault = LockedMemoryCredentials(StoredSession(refresh_token: "old", user: user()))
            let transport = SessionTestTransport(refreshData: Data("{\"detail\":\"unavailable\"}".utf8), refreshStatus: status)
            let session = Session(baseURL: origin, transport: transport, credentials: vault, sendAttempts: attemptStore)
            do { _ = try await session.restore(); XCTFail("Expected error") } catch let error as APIError { XCTAssertEqual(error.status, status) }
            XCTAssertEqual(try vault.load() != nil, status == 503)
        }
    }
    func testProtectedResourceRejectsForeignOriginBeforeTransport() throws {
        XCTAssertNil(ExternalImageURL(origin.appending(path: "/im/v1/me"), imOrigin: origin))
        XCTAssertNil(ExternalImageURL(URL(string: "file:///tmp/image.png")!, imOrigin: origin))
        XCTAssertNotNil(ExternalImageURL(URL(string: "https://images.example.test/a.png")!, imOrigin: origin))
        XCTAssertThrowsError(try ServerOrigin.resource("https://evil.test/im/v1/uploads/x", base: origin))
        XCTAssertThrowsError(try ServerOrigin.resource("https://im.example.test:9443/im/v1/uploads/x", base: origin))
        XCTAssertEqual(try ServerOrigin.resource("/im/v1/conversations/c/images/i", base: origin).host, origin.host)
        XCTAssertThrowsError(try ServerOrigin.parse("http://im.example.test", allowLoopback: true))
        XCTAssertNoThrow(try ServerOrigin.parse("http://127.0.0.1:19443", allowLoopback: true))
        XCTAssertThrowsError(try ServerOrigin.parse("http://127.0.0.1:19443"))

        // RFC1918 private IPv4 and `.local` hosts are allowed over HTTP in both Debug and Release (`allowLoopback: false`).
        for allowedLAN in [
            "http://10.0.1.8:18011",
            "http://172.16.0.5:18011",
            "http://172.31.255.254:18011",
            "http://192.168.1.25:18011",
            "http://macbook-air.local:18011",
            "https://macbook.tail1234.ts.net",
        ] {
            XCTAssertNoThrow(try ServerOrigin.parse(allowedLAN), "Expected \(allowedLAN) to be accepted")
        }

        // Public cleartext HTTP, official domains, CGNAT, link-local, and leading-zero IPv4 octets must be rejected.
        for rejectedHTTP in [
            "http://im.crewden.work",
            "http://sub.crewden.work:18011",
            "http://10.evil.com:18011",
            "http://192.168.evil.com:18011",
            "http://100.64.0.1:18011",
            "http://169.254.1.1:18011",
            "http://172.15.0.1:18011",
            "http://172.32.0.1:18011",
            "http://010.0.0.1:18011",
            "http://8.8.8.8:18011",
        ] {
            XCTAssertThrowsError(try ServerOrigin.parse(rejectedHTTP, allowLoopback: true), "Expected \(rejectedHTTP) to be rejected")
        }
    }
}

private actor SessionTestTransport: HTTPTransport {
    let refreshData: Data
    let refreshStatus: Int
    let usageStatus: Int
    var held: Set<String>
    var requests: [URLRequest] = []
    var waiters: [String: [CheckedContinuation<Void, Never>]] = [:]
    var paused: [String: [CheckedContinuation<Void, Never>]] = [:]
    init(refreshData: Data, refreshStatus: Int = 200, held: Set<String> = [], usageStatus: Int = 200) { self.refreshData = refreshData; self.refreshStatus = refreshStatus; self.held = held; self.usageStatus = usageStatus }
    func recorded() -> [URLRequest] { requests }
    func waitFor(_ path: String) async {
        if requests.contains(where: { $0.url?.path == path }) { return }
        await withCheckedContinuation { waiters[path, default: []].append($0) }
    }
    func release(_ path: String) {
        held.remove(path)
        for waiter in paused.removeValue(forKey: path) ?? [] { waiter.resume() }
    }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url!.path
        requests.append(request)
        for waiter in waiters.removeValue(forKey: path) ?? [] { waiter.resume() }
        if held.contains(path) { await withCheckedContinuation { paused[path, default: []].append($0) } }
        if path.hasPrefix("/im/v1/usage/") {
            return (Data(#"{"detail":"expired"}"#.utf8), HTTPURLResponse(url:request.url!, statusCode:usageStatus, httpVersion:nil, headerFields:[:])!)
        }
        if path == "/im/v1/lan/identity" {
            return (refreshData, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let isRefresh = path == "/im/v1/auth/refresh"
        let data = path == "/im/v1/me/timezone" ? request.httpBody! : isRefresh ? refreshData : Data((path == "/im/v1/auth/logout" ? #"{"ok":true}"# : "{}").utf8)
        return (data, HTTPURLResponse(url: request.url!, statusCode: isRefresh ? refreshStatus : 200, httpVersion: nil, headerFields: [:])!)
    }
}

private actor LANTestProbe: HTTPTransport {
    var observed: [URLRequest] = []
    var reply: String
    init(_ reply: String) { self.reply = reply }
    func change(_ next: String) { reply = next }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        observed.append(request)
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        return (try JSONEncoder().encode(["lan_im_id": reply]), response)
    }
}

extension SessionTests {
    func testLANCancelledProbeCannotCommitALateMatch() async throws {
        let old = try XCTUnwrap(LANBinding.parse("10.0.0.1:8000"))
        let new = try XCTUnwrap(LANBinding.parse("10.0.0.2:8000"))
        let id = "01234567-89ab-4def-89ab-0123456789ab"
        let path = "/im/v1/lan/identity"
        let probe = SessionTestTransport(refreshData: try JSONEncoder().encode(["lan_im_id": id]), held: [path])
        let session = Session(baseURL: old, transport: probe, credentials: LockedMemoryCredentials(),
                              sendAttempts: attemptStore, probe: probe)
        let member = try await session.adopt(TokenPair(lan_im_id: id, access_token: "a", refresh_token: "r", user: user()))
        let task = Task { try await session.updateLANAddress(new, userID: member.id) }
        await probe.waitFor(path)
        task.cancel()
        await probe.release(path)
        do { try await task.value; XCTFail("Cancelled update committed") } catch is CancellationError {}
        XCTAssertEqual(session.baseURL, old)
    }

    func testLANSharedInputs() throws {
        struct Vector: Decodable { let input: String; let origin: String? }
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "shared/lan-address-vectors.json")
        for vector in try JSONDecoder().decode([Vector].self, from: Data(contentsOf: file)) {
            XCTAssertEqual(LANBinding.parse(vector.input)?.absoluteString, vector.origin, vector.input)
        }
    }

    func testLANUpdatePersistsOnlyAfterMatchingProbeAndBlocksReusedAddress() async throws {
        let id = "01234567-89ab-4def-89ab-0123456789ab"
        let old = try XCTUnwrap(LANBinding.parse("10.0.0.1:8000"))
        let new = try XCTUnwrap(LANBinding.parse("10.0.0.2:8000"))
        let file = attemptDirectory.appending(path: "lan.json")
        let probe = LANTestProbe("another")
        let http = SessionTestTransport(refreshData: try pair(user()))
        let vault = LockedMemoryCredentials()
        let session = Session(baseURL: old, transport: http, credentials: vault, sendAttempts: attemptStore,
                              bindingFile: file, probe: probe)
        let pair = TokenPair(lan_im_id: id, access_token: "access", refresh_token: "refresh", user: user())
        _ = try await session.adopt(pair)
        let scope = session.storageOrigin
        XCTAssertNotEqual(scope, old)
        do {
            try await session.updateLANAddress(new, userID: user().id)
            XCTFail("Wrong identity accepted")
        } catch is LANIdentityMismatch {}
        XCTAssertEqual(session.baseURL, old)
        XCTAssertEqual(LANBinding.load(from: file)?.origin, old)
        await probe.change(id)
        try await session.updateLANAddress(new, userID: user().id)
        XCTAssertEqual(session.storageOrigin, scope)
        XCTAssertEqual(session.baseURL, new)
        let binding = try XCTUnwrap(LANBinding.load(from: file))
        XCTAssertEqual(binding.origin, new)
        let cold = Session(baseURL: old, transport: http, credentials: vault, sendAttempts: attemptStore,
                           binding: binding, bindingFile: file, probe: probe)
        XCTAssertEqual(cold.storageOrigin, scope)
        await probe.change("reused")
        do { _ = try await cold.restore(); XCTFail("Wrong team received a refresh") } catch is LANIdentityMismatch {}
        do { _ = try await session.updateUser(); XCTFail("Wrong team received a bearer") } catch is LANIdentityMismatch {}
        let sent = await http.recorded()
        XCTAssertTrue(sent.isEmpty)
        XCTAssertEqual(try vault.load()?.refresh_token, "refresh")
        let probes = await probe.observed
        XCTAssertEqual(probes.count, 4)
        for request in probes {
            XCTAssertEqual(request.url?.absoluteString, "http://10.0.0.2:8000/im/v1/lan/identity")
            XCTAssertNil(request.httpBody)
            XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
            XCTAssertFalse(request.httpShouldHandleCookies)
        }
    }

    func testLegacyStandaloneLANSessionBackfillsBindingOnRefreshWithoutMovingStorageOrigin() async throws {
        let id = "21234567-89ab-4def-89ab-0123456789ab"
        let old = try XCTUnwrap(LANBinding.parse("192.168.10.5:8011"))
        let new = try XCTUnwrap(LANBinding.parse("192.168.10.25:8011"))
        let file = attemptDirectory.appending(path: "legacy-backfill.json")
        let vault = LockedMemoryCredentials()
        try vault.save(StoredSession(refresh_token: "rt-1", user: user()))
        let refreshReply = try TokenPair(lan_im_id: id, access_token: "at-2", refresh_token: "rt-2", user: user()).responseFixture()
        let http = SessionTestTransport(refreshData: refreshReply)
        let probe = LANTestProbe(id)
        let session = Session(baseURL: old, transport: http, credentials: vault, sendAttempts: attemptStore,
                              binding: nil, bindingFile: file, probe: probe)
        XCTAssertTrue(session.canUpdateLANAddress)
        XCTAssertEqual(session.storageOrigin, old)

        _ = try await session.restore()
        let saved = try XCTUnwrap(LANBinding.load(from: file))
        XCTAssertEqual(saved.id, id)
        XCTAssertEqual(saved.legacyScope, old)
        XCTAssertEqual(session.storageOrigin, old)

        try await session.updateLANAddress(new, userID: user().id)
        XCTAssertEqual(session.baseURL, new)
        XCTAssertEqual(session.storageOrigin, old)
        XCTAssertEqual(LANBinding.load(from: file)?.origin, new)
        XCTAssertEqual(LANBinding.load(from: file)?.scope, old)
    }

    func testLegacyUnboundStandaloneLANSessionVerifiesBeforeCommitAndProtectsSessionOnWrongServer() async throws {
        actor LegacyCandidateProbe: HTTPTransport {
            var lanID: String
            var acceptRefresh = false
            var refreshPayload: Data
            init(lanID: String, refreshPayload: Data) {
                self.lanID = lanID
                self.refreshPayload = refreshPayload
            }
            func setAcceptRefresh(_ value: Bool) { acceptRefresh = value }
            func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
                let url = request.url!
                if url.path == "/im/v1/lan/identity" {
                    let res = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
                    return (try JSONEncoder().encode(["lan_im_id": lanID]), res)
                }
                if url.path == "/im/v1/auth/refresh" {
                    if !acceptRefresh {
                        let res = HTTPURLResponse(url: url, statusCode: 401, httpVersion: nil, headerFields: nil)!
                        return (Data(#"{"detail":"unauthorized"}"#.utf8), res)
                    }
                    let res = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
                    return (refreshPayload, res)
                }
                throw URLError(.badServerResponse)
            }
        }

        let id = "31234567-89ab-4def-89ab-0123456789ab"
        let old = try XCTUnwrap(LANBinding.parse("192.168.10.5:8011"))
        let new = try XCTUnwrap(LANBinding.parse("192.168.10.25:8011"))
        let file = attemptDirectory.appending(path: "legacy-unbound.json")
        let vault = LockedMemoryCredentials()
        try vault.save(StoredSession(refresh_token: "rt-orig", user: user()))
        let refreshReply = try TokenPair(lan_im_id: id, access_token: "at-new", refresh_token: "rt-new", user: user()).responseFixture()
        let probe = LegacyCandidateProbe(lanID: id, refreshPayload: refreshReply)
        let http = SessionTestTransport(refreshData: refreshReply)
        let session = Session(baseURL: old, transport: http, credentials: vault, sendAttempts: attemptStore,
                              binding: nil, bindingFile: file, probe: probe)
        _ = try await session.storedUser()
        XCTAssertTrue(session.canUpdateLANAddress)

        // Wrong server returns 401 on refresh: rejects without wiping credentials or mutating baseURL.
        do {
            try await session.updateLANAddress(new, userID: user().id)
            XCTFail("Wrong standalone LAN server accepted")
        } catch is LANIdentityMismatch {}
        XCTAssertEqual(session.baseURL, old)
        XCTAssertNil(LANBinding.load(from: file))
        XCTAssertEqual(try vault.load()?.refresh_token, "rt-orig")

        // Right server confirms session: updates origin, preserves legacy storageOrigin, locks LANBinding.
        await probe.setAcceptRefresh(true)
        try await session.updateLANAddress(new, userID: user().id)
        XCTAssertEqual(session.baseURL, new)
        XCTAssertEqual(session.storageOrigin, old)
        XCTAssertEqual(try vault.load()?.refresh_token, "rt-new")
        let saved = try XCTUnwrap(LANBinding.load(from: file))
        XCTAssertEqual(saved.id, id)
        XCTAssertEqual(saved.origin, new)
        XCTAssertEqual(saved.scope, old)

        // Start a hung background refresh against the unreachable old IP and verify that
        // legacy unbound recovery cancels it rather than discarding the rotated token.
        let hungOld = SessionTestTransport(refreshData: refreshReply, held: ["/im/v1/auth/refresh"])
        let hungFile = attemptDirectory.appending(path: "legacy-unbound-hung.json")
        let hungVault = LockedMemoryCredentials()
        try hungVault.save(StoredSession(refresh_token: "rt-orig", user: user()))
        let hungSession = Session(baseURL: old, transport: hungOld, credentials: hungVault, sendAttempts: attemptStore,
                                  binding: nil, bindingFile: hungFile, probe: probe)
        let bgRefresh = Task { try? await hungSession.restore() }
        await hungOld.waitFor("/im/v1/auth/refresh")
        await probe.setAcceptRefresh(true)
        try await hungSession.updateLANAddress(new, userID: user().id)
        await hungOld.release("/im/v1/auth/refresh")
        _ = await bgRefresh.value
        XCTAssertEqual(hungSession.baseURL, new)
        XCTAssertEqual(hungSession.storageOrigin, old)
        XCTAssertEqual(try hungVault.load()?.refresh_token, "rt-new")
        XCTAssertEqual(LANBinding.load(from: hungFile)?.origin, new)
    }
}

extension SessionTests {
    @MainActor
    func testLANNoticePreviewUsesOnlyTheAddressAndDoesNotProbe() async throws {
        let origin = try XCTUnwrap(LANBinding.parse("192.168.1.10:8000"))
        let probe = LANTestProbe("wrong")
        var member = user()
        member.team = .init(name: "设计组", active_member_count: 3, invite_enabled: false,
                            public_application_enabled: false, pending_request_count: 0)
        let binding = LANBinding(id: "01234567-89ab-4def-89ab-0123456789ab", userID: member.id, origin: origin)
        let session = Session(baseURL: origin, transport: probe, credentials: LockedMemoryCredentials(),
                              sendAttempts: attemptStore, binding: binding, probe: probe)
        let client = IMClient(baseURL: origin, session: session)
        let store = ChatStore(client: client, user: member, controller: ChatStorageController(client: client))
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        let controller = UIHostingController(rootView: NavigationStack { LANAddressView(store: store) })
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true; window.rootViewController = nil }
        controller.view.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(250))
        store.lanAddressDraft = "设计组的新地址，请在原团队验证。\nhttp://192.168.1.20:8000"
        for _ in 0..<50 where store.lanAddressDraft.contains("设计组") {
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertEqual(store.lanAddressDraft, "http://192.168.1.20:8000")
        XCTAssertEqual(client.baseURL, origin)
        let requests = await probe.observed
        XCTAssertTrue(requests.isEmpty)
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        let attachment = XCTAttachment(image: image)
        attachment.name = "iOS-LAN-preview"
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
