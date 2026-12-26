import XCTest
@testable import NanoIM

final class UsageTelemetryTests: XCTestCase {
    func testActivityRequiresConsentAndOnlyRecordsActualInteractionOncePerMinute() {
        var gate = UsageActivityGate()
        XCTAssertFalse(gate.interaction(at: 120))
        gate.update(enabled: true, generation: "first")
        XCTAssertTrue(gate.interaction(at: 120))
        XCTAssertFalse(gate.interaction(at: 140))
        XCTAssertTrue(gate.interaction(at: 180))
        gate.beginChange(.init(enabled: false, receiver: "stats", policy_version: "1"))
        XCTAssertFalse(gate.interaction(at: 240))
        gate.update(enabled: true, generation: "second", allowResume: true)
        XCTAssertTrue(gate.interaction(at: 240))
    }
    func testRefreshStartedDuringWithdrawalCannotRestoreConsentAfterConfirmation() {
        var gate = UsageActivityGate()
        gate.update(enabled: true, generation: "old")
        gate.beginChange(.init(enabled: false, receiver: "stats", policy_version: "1"))
        let duringWrite = gate.revision
        gate.update(enabled: false, generation: "", allowResume: true)
        gate.update(enabled: true, generation: "old", expectedRevision: duringWrite)
        XCTAssertFalse(gate.interaction(at: 120))
        XCTAssertEqual(gate.generation, "")
    }

    func testPausedStateCannotBeUndoneByStaleConsentRefresh() {
        var gate = UsageActivityGate()
        gate.update(enabled: true, generation: "first")
        let revision = gate.revision
        gate.beginChange(.init(enabled: false, receiver: "stats", policy_version: "1"))
        gate.update(enabled: true, generation: "first", expectedRevision: revision)
        XCTAssertFalse(gate.interaction(at: 120))
        gate.update(enabled: true, generation: "first")
        XCTAssertFalse(gate.interaction(at: 180))
    }
    func testFailedEnableDoesNotBecomeWithdrawalAndAccountResetInvalidatesOldRefresh() {
        var gate = UsageActivityGate()
        gate.beginChange(.init(enabled: true, receiver: "stats", policy_version: "1"))
        XCTAssertEqual(gate.pendingChoice?.enabled, true)
        XCTAssertFalse(gate.enabled)
        gate.beginChange(.init(enabled: false, receiver: "stats", policy_version: "1"))
        let oldRevision = gate.revision
        gate.resetAccount()
        XCTAssertNil(gate.pendingChoice)
        gate.update(enabled: true, generation: "old-account", expectedRevision: oldRevision)
        XCTAssertFalse(gate.enabled)
        gate.update(enabled: true, generation: "new-account")
        XCTAssertTrue(gate.interaction(at: 120))
    }
    func testOwnerCannotConfirmPartialSave() async throws {
        let origin = URL(string: "https://usage.example.test")!
        let transport = UsageAccountTransport()
        let session = Session(baseURL: origin, transport: transport, credentials: LockedMemoryCredentials())
        let client = IMClient(baseURL: origin, session: session)
        _ = try await session.login(username: "owner", password: "password")
        let viewer = await session.currentUser()
        let initial = await client.refreshUsageConsent()
        XCTAssertEqual(initial?.enabled, true)
        XCTAssertEqual(initial?.team_enabled, false)
        let choice = UsageConsentInput(enabled: true, receiver: try XCTUnwrap(initial).receiver, policy_version: "1")
        let writes = await transport.writes
        XCTAssertEqual(writes, 0, "Reading existing personal consent must not opt in the team")
        do {
            _ = try await client.setUsageConsent(choice, for: XCTUnwrap(viewer))
            XCTFail("An owner response with team_enabled=false must not confirm enabling the combined choice")
        } catch {}
        let unconfirmed = await client.refreshUsageConsent()
        XCTAssertEqual(unconfirmed?.pendingChoice, true)
        XCTAssertEqual(unconfirmed?.canSendActivity, false)
        await client.recordUsageInteraction()
        let events = await transport.events
        XCTAssertEqual(events, 0)
        await transport.confirmWrites()
        let confirmed = try await client.setUsageConsent(choice, for: XCTUnwrap(viewer))
        XCTAssertEqual(confirmed.team_enabled, true)
        let count = await transport.writes
        XCTAssertEqual(count, 2, "One PATCH per attempt")
        let off = try await client.setUsageConsent(.init(enabled: false, receiver: confirmed.receiver, policy_version: "1"), for: XCTUnwrap(viewer))
        XCTAssertFalse(off.enabled)
        XCTAssertEqual(off.team_enabled, false)
    }

    func testChoiceChecksAudienceReceiverAndSuspension() throws {
        let choice = UsageConsentInput(enabled: true, receiver: "stats", policy_version: "1")
        func state(_ team: Bool?, paused: Bool? = nil, receiver: String = "stats", available: Bool = true) -> UsageConsent {
            .init(enabled: true, available: available, receiver: receiver, policy_version: "1", retention_days: 90,
                  scope: "current_server_account", generation: "active", suspended: false, team_enabled: team, team_suspended: paused)
        }
        XCTAssertTrue(state(nil).confirms(choice, owner: false))
        XCTAssertFalse(state(nil).confirms(choice, owner: true))
        XCTAssertFalse(state(true, paused: false).confirms(choice, owner: false))
        XCTAssertFalse(state(true, paused: true).confirms(choice, owner: true))
        XCTAssertFalse(state(true, paused: true).canSendActivity)
        XCTAssertFalse(state(nil, available: false).canSendActivity)
        XCTAssertFalse(state(nil, receiver: "other").confirms(choice, owner: false))
        let changed = UsageConsent(enabled: false, available: true, receiver: "other", policy_version: "1",
                                   retention_days: 90, scope: "current_server_account", generation: "",
                                   suspended: false, team_enabled: false, team_suspended: false)
        XCTAssertTrue(changed.confirms(.init(enabled: false, receiver: "stats", policy_version: "1"), owner: true))
    }

    func testOnlyActiveViewerCanSaveAndNonOwnersOnlySaveTheirOwnChoice() async throws {
        let origin = URL(string: "https://usage.example.test")!
        let transport = UsageAccountTransport()
        await transport.confirmWrites()
        let session = Session(baseURL: origin, transport: transport, credentials: LockedMemoryCredentials())
        let client = IMClient(baseURL: origin, session: session)
        let choice = UsageConsentInput(enabled: true, receiver: "https://stats.example.test/im/v1/usage/ingest", policy_version: "1")
        var previous: AuthUser?
        for role in ["admin", "member", "restricted"] {
            _ = try await session.login(username: role, password: "password")
            let viewer = await session.currentUser()
            if let previous {
                do { _ = try await client.setUsageConsent(choice, for: previous); XCTFail("Stale account") }
                catch is CancellationError {}
            }
            guard role != "restricted" else {
                do { _ = try await client.setUsageConsent(choice, for: XCTUnwrap(viewer)); XCTFail("Restricted account") }
                catch is CancellationError {}
                continue
            }
            let saved = try await client.setUsageConsent(choice, for: XCTUnwrap(viewer))
            XCTAssertNil(saved.team_enabled)
            XCTAssertEqual(viewer?.canManageTeam, role == "admin")
            previous = viewer
        }
        let count = await transport.writes
        XCTAssertEqual(count, 2)
    }

    func testSwitchingAccountsDoesNotInheritPendingWithdrawal() async throws {
        let origin = URL(string: "https://usage.example.test")!
        let transport = UsageAccountTransport()
        let session = Session(baseURL: origin, transport: transport, credentials: LockedMemoryCredentials())
        let client = IMClient(baseURL: origin, session: session)
        _ = try await session.login(username: "alice", password: "password")
        let viewer = await session.currentUser()
        let first = await client.refreshUsageConsent()
        XCTAssertEqual(first?.enabled, true)
        do { _ = try await client.setUsageConsent(.init(enabled: false, receiver: first!.receiver, policy_version: "1"), for: XCTUnwrap(viewer)); XCTFail("Controlled off failure") } catch {}
        let pending = await client.refreshUsageConsent()
        XCTAssertEqual(pending?.pendingChoice, false)
        _ = try await session.login(username: "bob", password: "password")
        let second = await client.refreshUsageConsent()
        XCTAssertEqual(second?.enabled, true)
        XCTAssertEqual(second?.suspended, false)
    }

    func testSummaryAvailableDecodesOptionalFlagSafely() throws {
        let withTrue = try JSONDecoder().decode(
            UsageConsent.self,
            from: Data(#"{"enabled":false,"available":false,"receiver":"","policy_version":"1","retention_days":90,"scope":"current_server_account","generation":"","suspended":false,"summary_available":true}"#.utf8)
        )
        XCTAssertTrue(withTrue.summaryAvailable)

        let withFalse = try JSONDecoder().decode(
            UsageConsent.self,
            from: Data(#"{"enabled":false,"available":false,"receiver":"","policy_version":"1","retention_days":90,"scope":"current_server_account","generation":"","suspended":false,"summary_available":false}"#.utf8)
        )
        XCTAssertFalse(withFalse.summaryAvailable)

        let legacyOmitted = try JSONDecoder().decode(
            UsageConsent.self,
            from: Data(#"{"enabled":false,"available":false,"receiver":"","policy_version":"1","retention_days":90,"scope":"current_server_account","generation":"","suspended":false}"#.utf8)
        )
        XCTAssertFalse(legacyOmitted.summaryAvailable)
    }
}

private actor UsageAccountTransport: HTTPTransport {
    private var userID = "alice"
    private var confirm = false
    private(set) var events = 0
    private(set) var writes = 0
    func confirmWrites() { confirm = true }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let data: Data
        if request.url!.path == "/im/v1/usage/activity" {
            events += 1
            data = Data(#"{"status":"ok"}"#.utf8)
        } else if request.url!.path == "/im/v1/auth/login" {
            let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: String]
            userID = body["username"]!
            let user = AuthUser(id: userID, username: userID, display_name: userID, owner_id: userID, locale: "en", membership_status: userID == "restricted" ? "suspended" : "active", is_company_admin: false, default_entry_node_id: nil, owned_node_ids: [], created_at: "2026-01-01", team_role: ["owner", "admin"].contains(userID) ? userID : "member")
            data = try TokenPair(access_token: "access-" + userID, refresh_token: "refresh-" + userID, user: user).responseFixture()
        } else {
            XCTAssertEqual(request.value(forHTTPHeaderField: "Accept"), "application/json; usage=2")
            var response: [String: Any] = ["enabled": true, "available": true, "receiver": "https://stats.example.test/im/v1/usage/ingest", "policy_version": "1", "retention_days": 90, "scope": "current_server_account", "generation": userID, "suspended": false]
            if userID == "owner" { response["team_enabled"] = false; response["team_suspended"] = false }
            if request.httpMethod == "PATCH" {
                let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
                writes += 1
                XCTAssertNil(body["scope"])
                if confirm {
                    response["enabled"] = body["enabled"]
                    if userID == "owner" { response["team_enabled"] = body["enabled"] }
                } else if body["enabled"] as? Bool == false {
                    throw URLError(.notConnectedToInternet)
                }
            }
            data = try JSONSerialization.data(withJSONObject: response)
        }
        return (data, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type":"application/json"])!)
    }
}
