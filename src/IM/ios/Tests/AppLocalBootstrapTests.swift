import XCTest
@testable import NanoIM

/// Exercises the real account owner rather than manually calling ChatStore.loadSeed().
@MainActor
final class AppLocalBootstrapTests: XCTestCase {
    private var root: URL!
    private var models: [AppModel] = []
    private let origin = URL(string: "https://im.example.test")!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }
    override func tearDown() async throws {
        // Refresh publications may still be queued when an assertion ends. Invalidate the
        // synthetic session before removing its directory so no enabled owner can reopen it.
        for model in models { await model.signOut() }
        models = []
        // XCTest runs its synchronous error hook before this async hook. Keep removal here
        // so the awaited owner invalidation/drain necessarily precedes directory deletion.
        if let root, FileManager.default.fileExists(atPath: root.path) { try FileManager.default.removeItem(at: root) }
    }

    func testReadyPublishesCachedRowsWithoutAnyHTTPOrSecondSeedTask() async throws {
        let (model, transport) = try await makeModel()
        await model.bootstrapLocal()
        XCTAssertTrue(model.ready)
        XCTAssertEqual(model.user?.id, "alice")
        let chat = try XCTUnwrap(model.chat)
        XCTAssertEqual(chat.inbox.conversations.map(\.id), ["cached"])
        XCTAssertEqual(chat.inbox.listPhase, .loaded)
        XCTAssertEqual(chat.connection, .localOnly)
        let requests = await transport.requests
        XCTAssertEqual(requests, 0, "the entire first-paint stage is local, even when every HTTP request could hang")
        chat.stop()
    }

    func testSameAccountRefreshKeepsTheDisplayedStoreAndControllerRecipient() async throws {
        let (model, _) = try await makeModel()
        await model.bootstrapLocal()
        let displayed = try XCTUnwrap(model.chat)
        displayed.composer.drafts["cached"] = "unsaved UI state survives an unrelated parent redraw"
        for _ in 0..<3 { await model.refreshUser() }
        XCTAssertTrue(model.chat === displayed, "publishing fresh account metadata must not create a temporary replacement")
        XCTAssertEqual(displayed.composer.drafts["cached"], "unsaved UI state survives an unrelated parent redraw")
        await model.storage.purge(reason: .signedOut)
        XCTAssertTrue(displayed.inbox.conversations.isEmpty, "the controller still addresses the store the screen retained")
        XCTAssertNil(displayed.repository)
        displayed.stop()
    }

    func testSignOutFencesLegacyWithoutChangingItsBytesAtTheActualOwner() async throws {
        let (model, _) = try await makeModel()
        let legacy = SendAttemptStore(directory: root.appendingPathComponent("legacy"))
        let attempt = SendAttempt(conversationID: "cached", sourceMessageID: nil,
                                  draft: PendingSend(key: "old", content: "private", attachments: [], requestBody: Data("{}".utf8)))
        try legacy.save(attempt, origin: origin, userID: "alice")
        let file = try XCTUnwrap(legacy.attemptFiles(origin: origin, userID: "alice").first)
        let bytes = try Data(contentsOf: file)
        await model.bootstrapLocal()
        await model.signOut()
        XCTAssertNil(model.user)
        XCTAssertNil(model.chat)
        XCTAssertEqual(try Data(contentsOf: file), bytes)
        let reopened = try ChatRepository.open(ChatPartition(origin: origin, userID: "alice"),
                                               location: .directory(root.appendingPathComponent("partition")),
                                               legacyAttemptRoot: root.appendingPathComponent("legacy"))
        let pending = try await reopened.pendingAttempts()
        XCTAssertTrue(pending.isEmpty, "the surviving legacy file is not permission to undo sign-out")
        try await reopened.close()
    }

    func testLogoutWhileBootstrapOpensCannotPublishTheStoredAccountAfterward() async throws {
        let gate = ChatReadGate()
        let (model, _) = try await makeModel(openGate: gate)
        let bootstrap = Task { await model.bootstrapLocal() }
        await gate.waitUntilEntered()
        _ = await model.client.session.signOut()
        await gate.release()
        await bootstrap.value
        await model.storage.purge(reason: .signedOut)
        XCTAssertTrue(model.ready)
        XCTAssertNil(model.user)
        XCTAssertNil(model.chat, "a stale local seed must not recreate the user/store after Session invalidation")
    }

    func testDisabledStoredOwnerPurgesItsUnopenedPartitionBeforeLaterReenable() async throws {
        let (model, transport) = try await makeModel(enabled: false)
        let partition = ChatPartition(origin: origin, userID: "alice")
        let location = ChatStorageLocation.directory(root.appendingPathComponent("partition"))
        let legacy = SendAttemptStore(directory: root.appendingPathComponent("legacy"))
        let attempt = SendAttempt(conversationID: "cached", sourceMessageID: nil,
                                  draft: PendingSend(key: "old", content: "private", attachments: [], requestBody: Data("{}".utf8)))
        try legacy.save(attempt, origin: origin, userID: "alice")
        let file = try XCTUnwrap(legacy.attemptFiles(origin: origin, userID: "alice").first)
        let original = try Data(contentsOf: file)
        // The terminated process may already have imported an unresolved request. Seed it
        // without ever registering this new controller's partition, as on the real cold path.
        let prior = try ChatRepository.open(partition, location: location, legacyAttemptRoot: root.appendingPathComponent("legacy"))
        let context = try await prior.writeContext()
        try await prior.upsertPending(attempt, write: context)
        try await prior.close()
        XCTAssertNil(model.storage.partition, "this models a fresh process after disabled credentials were saved")
        await model.bootstrapLocal()
        XCTAssertTrue(model.ready)
        XCTAssertFalse(model.user?.accountEnabled ?? true)
        XCTAssertNil(model.chat)
        XCTAssertFalse(FileManager.default.fileExists(atPath: location.directoryURL.path))
        XCTAssertEqual(try Data(contentsOf: file), original, "legacy source remains read-only")
        let requests = await transport.requests
        XCTAssertEqual(requests, 0)
        await model.storage.activate(partition)
        let reopened = try XCTUnwrap(model.storage.repository)
        let rows = try await reopened.conversations()
        let pending = try await reopened.pendingAttempts()
        XCTAssertTrue(rows.isEmpty)
        XCTAssertTrue(pending.isEmpty, "reenable cannot import the disabled owner's old frozen request")
        XCTAssertNotNil(try reopened.attemptPersistence.policy().purgeGeneration)
        try await reopened.close()
    }

    func testOriginReplacementCannotDiscardAControllerWithFailedAcceptedPurge() async throws {
        let (model, _) = try await makeModel()
        await model.bootstrapLocal()
        let originalClient = model.client, originalController = model.storage
        let repository = try XCTUnwrap(originalController.repository)
        let context = try await repository.writeContext()
        let attempt = SendAttempt(conversationID: "cached", sourceMessageID: nil,
                                  draft: PendingSend(key: "old", content: "private", attachments: [], requestBody: Data("{}".utf8)))
        try await repository.upsertPending(attempt, write: context)
        try await repository.setDraft("cached", body: "old private draft")
        let blocker = repository.attemptPersistence.policyURL.deletingLastPathComponent()
        XCTAssertFalse(FileManager.default.fileExists(atPath: blocker.path))
        try Data("fixture blocks policy IO".utf8).write(to: blocker)
        // A refused loopback port also makes a broken implementation fail promptly instead
        // of allowing this regression to contact any external origin after replacement.
        await model.authenticate(server: "http://127.0.0.1:1", username: "alice", password: "test", displayName: nil)
        XCTAssertTrue(model.client === originalClient, "failed cleanup must block replacement, preserving the only retained intent")
        XCTAssertTrue(model.storage === originalController)
        XCTAssertNotNil(model.error)
        guard model.client === originalClient, model.storage === originalController else {
            try await repository.close()
            return
        }
        guard blocker.deletingLastPathComponent().standardizedFileURL.path == root.standardizedFileURL.path else {
            return XCTFail("only this test's exact temporary policy blocker may be removed")
        }
        try FileManager.default.removeItem(at: blocker)
        await model.authenticate(server: origin.absoluteString, username: "alice", password: "test", displayName: nil)
        let reopened = try XCTUnwrap(model.storage.repository)
        let rows = try await reopened.conversations()
        let pending = try await reopened.pendingAttempts()
        let draft = try await reopened.draft("cached")
        XCTAssertTrue(rows.isEmpty, "returning to the original origin must finish accepted cleanup before any seed")
        XCTAssertTrue(pending.isEmpty)
        XCTAssertNil(draft)
        XCTAssertTrue(model.chat?.inbox.conversations.isEmpty ?? false)
        XCTAssertNotNil(try reopened.attemptPersistence.policy().purgeGeneration)
        try await reopened.close()
    }

    func testPairDeepLinkRequiresConfirmationWhenSignedInAndPreservesWorkspaceOnFailedRedeem() async throws {
        let base = try XCTUnwrap(root)
        let alice = AuthUser(id: "alice", username: "alice", display_name: "Alice", owner_id: "alice", locale: "zh",
                             membership_status: "active", is_company_admin: false, owned_node_ids: [], created_at: "now")
        let soloOwner = AuthUser(id: "u_solo", username: "local", display_name: "我", owner_id: "u_solo", locale: "zh",
                                 membership_status: "active", is_company_admin: true, owned_node_ids: ["n1"],
                                 created_at: "now", is_solo_owner: true, team_role: "owner",
                                 team: .init(name: "我的团队", active_member_count: 1, invite_enabled: false,
                                             public_application_enabled: false, pending_request_count: 0))

        let transport = PairRedeemTestTransport(initialUser: alice, pairedUser: soloOwner)
        let vaults = VaultRegistry()
        let initialVault = vaults.store(for: origin)
        try initialVault.save(StoredSession(refresh_token: "alice-rt", user: alice))

        let location = ChatStorageLocation.directory(base.appendingPathComponent("partition-pair"))
        let repo = try ChatRepository.open(ChatPartition(origin: origin, userID: alice.id), location: location,
                                           legacyAttemptRoot: base.appendingPathComponent("legacy-pair"))
        let ctx = try await repo.writeContext()
        let cachedRow = try JSONDecoder().decode(Conversation.self, from: Data("""
            {"id":"cached-team","title":"Team","participants":[],"participant_ids":["alice"],"type":"group",
             "owner_id":"alice","creator_id":"alice","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}
            """.utf8))
        _ = try await repo.applySnapshot([cachedRow], maxEventID: 1, snapshotSeq: ctx.snapshotSeq + 1, write: ctx)
        try await repo.close()

        let session = Session(baseURL: origin, transport: transport, credentials: initialVault,
                              sendAttempts: SendAttemptStore(directory: base.appendingPathComponent("legacy-pair")))
        let client = IMClient(baseURL: origin, session: session)
        let controller = ChatStorageController(client: client, opener: { partition, loc in
            try ChatRepository.open(partition, location: loc, legacyAttemptRoot: base.appendingPathComponent("legacy-pair"))
        }) { _ in location }
        let model = AppModel(
            client: client,
            storage: controller,
            transportOverride: transport,
            credentialsFactory: { [vaults] url in vaults.store(for: url) }
        )
        models.append(model)
        await model.bootstrapLocal()
        XCTAssertEqual(model.user?.id, "alice")
        XCTAssertEqual(model.chat?.inbox.conversations.map(\.id), ["cached-team"])

        // 1. Cross-server `crewden://pair` deep link MUST stage confirmation before switching or redeeming!
        let badLink = try XCTUnwrap(URL(string: "crewden://pair?im=http%3A%2F%2F192.168.1.20%3A18011&code=CRWD-EXPIRED-0000"))
        model.handleIncomingURL(badLink)
        XCTAssertEqual(model.pendingPairSwitch?.origin.absoluteString, "http://192.168.1.20:18011")
        XCTAssertEqual(model.pendingPairSwitch?.code, "CRWD-EXPIRED-0000")
        XCTAssertEqual(model.client.baseURL, origin, "Must not switch origin before user confirms")
        let preConfirmCalls = await transport.redeemCalls
        XCTAssertEqual(preConfirmCalls, 0)

        // SwiftUI dismisses the alert before the confirmation Task runs.
        let expired = try XCTUnwrap(model.pendingPairSwitch)
        model.pendingPairSwitch = nil
        await model.confirmPendingPairSwitch(expired)
        let failedCalls = await transport.redeemCalls
        XCTAssertEqual(failedCalls, 1)
        XCTAssertEqual(model.client.baseURL, origin)
        XCTAssertEqual(model.user?.id, "alice")
        XCTAssertEqual(model.chat?.inbox.conversations.map(\.id), ["cached-team"])
        XCTAssertNotNil(try initialVault.load())
        XCTAssertNotNil(model.pairAlertError)
        XCTAssertNotEqual(model.pairAlertError, "pairing code has expired")

        // 3. Valid pairing code redeems via HTTPTransport first, then switches origin and stores the new ProgramSession!
        let goodLink = try XCTUnwrap(URL(string: "crewden://pair?im=http%3A%2F%2F192.168.1.20%3A18011&code=CRWD-VALID-8888-9999"))
        model.handleIncomingURL(goodLink)
        let confirmed = try XCTUnwrap(model.pendingPairSwitch)
        await model.confirmPendingPairSwitch(expired)
        XCTAssertEqual(model.pendingPairSwitch, confirmed)
        model.pendingPairSwitch = nil
        model.busy = true
        await model.confirmPendingPairSwitch(confirmed)
        model.busy = false
        let callsBeforeRetry = await transport.redeemCalls
        XCTAssertEqual(callsBeforeRetry, 1, "Stale and concurrent confirmations must not redeem a code")
        await model.confirmPendingPairSwitch(confirmed)
        let targetOrigin = URL(string: "http://192.168.1.20:18011")!
        XCTAssertEqual(model.client.baseURL, targetOrigin)
        XCTAssertEqual(model.user?.id, "u_solo")
        XCTAssertEqual(try vaults.store(for: targetOrigin).load()?.refresh_token, "paired-rt")
        model.chat?.stop()
    }

    func testPairCodeCannotReplaceTheConfirmedDestination() async throws {
        let (model, transport) = try await makeModel()
        await model.bootstrapLocal()
        let destination = try XCTUnwrap(URL(string: "https://confirmed.example.test"))
        let pending = PendingServerSwitch(origin: destination, code: "https://other.example.test/pair#code=INVALID")
        await model.confirmPendingPairSwitch(pending)
        let host = await transport.pairingHost
        XCTAssertEqual(host, destination.host)
        XCTAssertEqual(model.user?.id, "alice")
    }

    func testCancelledPairSwitchKeepsCurrentSessionAndDraft() async throws {
        let (model, transport) = try await makeModel()
        await model.bootstrapLocal()
        let displayed = try XCTUnwrap(model.chat)
        displayed.composer.drafts["cached"] = "keep"
        model.handleIncomingURL(try XCTUnwrap(URL(string: "crewden://pair?im=https://other.example.test&code=CRWD-CANCEL")))
        XCTAssertNotNil(model.pendingPairSwitch)
        model.cancelPendingPairSwitch()
        XCTAssertNil(model.pendingPairSwitch)
        XCTAssertEqual(model.user?.id, "alice")
        XCTAssertTrue(model.chat === displayed)
        XCTAssertEqual(displayed.composer.drafts["cached"], "keep")
        let requests = await transport.requests
        XCTAssertEqual(requests, 0)
    }

    func testTeamInviteRequiresCrossServerConfirmationAndCancelPreservesTheCurrentPartition() async throws {
        let (model, transport) = try await makeModel()
        await model.bootstrapLocal()
        let displayed = try XCTUnwrap(model.chat)
        displayed.composer.drafts["cached"] = "keep this draft"
        model.handleIncomingURL(try XCTUnwrap(URL(string: "https://crew.example.test/register?invite=INVITE-123")))
        XCTAssertEqual(model.pendingInviteSwitch?.origin, URL(string: "https://crew.example.test"))
        XCTAssertEqual(model.pendingInviteSwitch?.code, "INVITE-123")
        XCTAssertEqual(model.client.baseURL, origin)
        XCTAssertEqual(model.user?.id, "alice")
        model.pendingInviteSwitch = nil
        XCTAssertTrue(model.chat === displayed)
        XCTAssertEqual(displayed.composer.drafts["cached"], "keep this draft")
        XCTAssertEqual(displayed.inbox.conversations.map(\.id), ["cached"])
        let requests = await transport.requests
        XCTAssertEqual(requests, 0, "An unconfirmed invitation must not send credentials or disturb the existing session")
        displayed.stop()
    }

    func testPendingRefreshEntersChatOnlyAfterApprovalAndSuspensionCannotRedeem() async throws {
        let (model, transport) = try await makeModel(membershipStatus: "pending")
        await model.bootstrapLocal()
        XCTAssertFalse(try XCTUnwrap(model.user).accountEnabled)
        XCTAssertNil(model.chat)
        await transport.setMembership("rejected")
        await model.refreshUser()
        XCTAssertEqual(model.user?.membership_status, "rejected")
        XCTAssertNil(model.chat)
        let beforeCrossOrigin = await transport.requests
        await model.redeemTeamInvite("https://other.example.test/register?invite=OTHER")
        let afterCrossOrigin = await transport.requests
        XCTAssertEqual(afterCrossOrigin, beforeCrossOrigin, "Rejected-account recovery cannot contact a different service")
        await transport.setMembership("active")
        await model.refreshUser()
        XCTAssertTrue(try XCTUnwrap(model.user).accountEnabled)
        XCTAssertNotNil(model.chat)
        await transport.setMembership("suspended")
        await model.refreshUser()
        XCTAssertNil(model.chat)
        let beforeSuspended = await transport.requests
        await model.redeemTeamInvite("INVITE")
        let afterSuspended = await transport.requests
        XCTAssertEqual(afterSuspended, beforeSuspended)
    }

    func testConfirmedTeamInviteSurvivesTheAlertBindingDismissal() async throws {
        let (model, transport) = try await makeModel()
        await model.bootstrapLocal()
        model.handleIncomingURL(try XCTUnwrap(URL(string: "https://crew.example.test/register?invite=INVITE-123")))
        let confirmed = try XCTUnwrap(model.pendingInviteSwitch)
        model.pendingInviteSwitch = nil
        await model.confirmInviteSwitch(confirmed)
        XCTAssertEqual(model.client.baseURL, confirmed.origin)
        XCTAssertEqual(model.inviteRegistration?.code, "INVITE-123")
        XCTAssertNil(model.user)
        let previewCalls = await transport.previewCalls
        XCTAssertEqual(previewCalls, 1)
    }

    private func makeModel(openGate: ChatReadGate? = nil, enabled: Bool = true, membershipStatus: String? = nil) async throws -> (AppModel, BootstrapTransport) {
        let base = try XCTUnwrap(root)
        let user = AuthUser(id: "alice", username: "alice", display_name: "Alice", owner_id: "alice", locale: "en",
                            membership_status: membershipStatus ?? (enabled ? "active" : "suspended"), is_company_admin: false, owned_node_ids: [], created_at: "now")
        let location = ChatStorageLocation.directory(base.appendingPathComponent("partition"))
        let repository = try ChatRepository.open(ChatPartition(origin: origin, userID: user.id), location: location,
                                                 legacyAttemptRoot: base.appendingPathComponent("legacy"))
        let context = try await repository.writeContext()
        let row = try JSONDecoder().decode(Conversation.self, from: Data("""
            {"id":"cached","title":"Cached","participants":[],"participant_ids":["alice"],"type":"group",
             "owner_id":"alice","creator_id":"alice","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}
            """.utf8))
        _ = try await repository.applySnapshot([row], maxEventID: 1, snapshotSeq: context.snapshotSeq + 1, write: context)
        try await repository.close()
        let transport = BootstrapTransport(user: user)
        let session = Session(baseURL: origin, transport: transport,
                              credentials: LockedMemoryCredentials(StoredSession(refresh_token: "test", user: user)),
                              sendAttempts: SendAttemptStore(directory: base.appendingPathComponent("legacy")))
        let client = IMClient(baseURL: origin, session: session)
        let controller = ChatStorageController(client: client, opener: { partition, location in
            if let openGate { await openGate.enter() }
            return try ChatRepository.open(partition, location: location, legacyAttemptRoot: base.appendingPathComponent("legacy"))
        }) { _ in location }
        let model = AppModel(client: client, storage: controller, transportOverride: transport,
                             credentialsFactory: { _ in LockedMemoryCredentials() })
        models.append(model)
        return (model, transport)
    }
}

private actor BootstrapTransport: HTTPTransport {
    private var user: AuthUser
    func setMembership(_ status: String) { user.membership_status = status }
    private(set) var requests = 0
    private(set) var previewCalls = 0
    private(set) var pairingHost: String?
    init(user: AuthUser) { self.user = user }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests += 1
        let data: Data
        if request.url!.path.hasSuffix("/pair-redeem") {
            pairingHost = request.url?.host
            throw URLError(.notConnectedToInternet)
        }
        if request.url!.path.hasSuffix("/invite-preview") {
            previewCalls += 1
            XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
            data = Data(#"{"valid":true,"team_name":"Other Crew"}"#.utf8)
        } else if request.url!.path.hasSuffix("/logout") {
            data = Data("{}".utf8)
        } else if request.url!.path.hasSuffix("/refresh") || request.url!.path.hasSuffix("/login") {
            data = try TokenPair(access_token: "test", refresh_token: "test", user: user).responseFixture()
        } else if request.url!.path.hasSuffix("/me") { data = try wireFixture(user) }
        else { throw URLError(.notConnectedToInternet) }
        return (data, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
}

private final class VaultRegistry: @unchecked Sendable {
    private let lock = NSLock()
    private var stores: [URL: LockedMemoryCredentials] = [:]
    func store(for origin: URL) -> LockedMemoryCredentials {
        lock.lock()
        defer { lock.unlock() }
        if let existing = stores[origin] { return existing }
        let created = LockedMemoryCredentials()
        stores[origin] = created
        return created
    }
}

private actor PairRedeemTestTransport: HTTPTransport {
    private let initialUser: AuthUser
    private let pairedUser: AuthUser
    private(set) var redeemCalls = 0
    init(initialUser: AuthUser, pairedUser: AuthUser) {
        self.initialUser = initialUser
        self.pairedUser = pairedUser
    }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url!.path
        if path == "/im/v1/auth/pair-redeem" {
            redeemCalls += 1
            let body = (try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())) as? [String: Any]
            let code = body?["code"] as? String ?? ""
            if code == "CRWD-VALID-8888-9999" {
                let data = try TokenPair(access_token: "paired-at", refresh_token: "paired-rt", user: pairedUser).responseFixture()
                return (data, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
            }
            let err = Data(#"{"code":"pairing_code_expired","detail":"pairing code has expired"}"#.utf8)
            return (err, HTTPURLResponse(url: request.url!, statusCode: 410, httpVersion: nil, headerFields: nil)!)
        }
        if path == "/im/v1/auth/logout" {
            return (Data(#"{"ok":true}"#.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        if path.hasSuffix("/refresh") {
            let data = try TokenPair(access_token: "alice-at", refresh_token: "alice-rt", user: initialUser).responseFixture()
            return (data, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        throw URLError(.notConnectedToInternet)
    }
}
