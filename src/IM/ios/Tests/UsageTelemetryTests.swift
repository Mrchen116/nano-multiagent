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
    func testSwitchingAccountsDoesNotInheritPendingWithdrawal() async throws {
        let origin = URL(string: "https://usage.example.test")!
        let transport = UsageAccountTransport()
        let session = Session(baseURL: origin, transport: transport, credentials: LockedMemoryCredentials())
        let client = IMClient(baseURL: origin, session: session)
        _ = try await session.login(username: "alice", password: "password")
        let first = await client.refreshUsageConsent()
        XCTAssertEqual(first?.enabled, true)
        do { _ = try await client.setUsageConsent(.init(enabled: false, receiver: first!.receiver, policy_version: "1")); XCTFail("Controlled off failure") } catch {}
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
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let data: Data
        if request.url!.path == "/im/v1/auth/login" {
            let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: String]
            userID = body["username"]!
            let user = AuthUser(id: userID, username: userID, display_name: userID, owner_id: userID, locale: "en", membership_status: "active", is_company_admin: false, default_entry_node_id: nil, owned_node_ids: [], created_at: "2026-01-01")
            data = try TokenPair(access_token: "access-" + userID, refresh_token: "refresh-" + userID, user: user).responseFixture()
        } else if request.httpMethod == "PATCH" {
            throw URLError(.notConnectedToInternet)
        } else {
            data = try JSONSerialization.data(withJSONObject: ["enabled": true, "available": true, "receiver": "https://stats.example.test/im/v1/usage/ingest", "policy_version": "1", "retention_days": 90, "scope": "current_server_account", "generation": userID, "suspended": false])
        }
        return (data, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type":"application/json"])!)
    }
}
