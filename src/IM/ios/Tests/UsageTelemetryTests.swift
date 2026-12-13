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
        gate.pause()
        XCTAssertFalse(gate.interaction(at: 240))
        gate.update(enabled: true, generation: "second", allowResume: true)
        XCTAssertTrue(gate.interaction(at: 240))
    }
    func testPausedStateCannotBeUndoneByStaleConsentRefresh() {
        var gate = UsageActivityGate()
        gate.update(enabled: true, generation: "first")
        let revision = gate.revision
        gate.pause()
        gate.update(enabled: true, generation: "first", expectedRevision: revision)
        XCTAssertFalse(gate.interaction(at: 120))
        gate.update(enabled: true, generation: "first")
        XCTAssertFalse(gate.interaction(at: 180))
    }
    func testFailedEnableDoesNotBecomeWithdrawalAndAccountResetInvalidatesOldRefresh() {
        var gate = UsageActivityGate()
        gate.beginChange(enabled: true)
        XCTAssertFalse(gate.suspended)
        XCTAssertFalse(gate.enabled)
        gate.pause()
        let oldRevision = gate.revision
        gate.resetAccount()
        XCTAssertFalse(gate.suspended)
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
        XCTAssertEqual(pending?.suspended, true)
        _ = try await session.login(username: "bob", password: "password")
        let second = await client.refreshUsageConsent()
        XCTAssertEqual(second?.enabled, true)
        XCTAssertEqual(second?.suspended, false)
    }
}

private actor UsageAccountTransport: HTTPTransport {
    private var userID = "alice"
    private var confirm = false
    private(set) var writes = 0
    func confirmWrites() { confirm = true }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let data: Data
        if request.url!.path == "/im/v1/auth/login" {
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
