import XCTest
@testable import NanoIM

extension ChatLocalFirstTests {
    func testRemoteTeamEventsRefreshTheCompleteSharedProjection() async throws {
        let (store, stub) = try await seededStore(conversations: [], messages: 0)
        let original = await store.client.session.currentUser()
        var user = try XCTUnwrap(original)
        user.team_role = "owner"
        for (event, count, pending) in [
            ("team.join_requests_changed", 1, 1),
            ("team.settings_changed", 1, 1),
            ("contacts.changed", 2, 0),
        ] {
            user.team = IMTeamProjection(name: "Remote Crew", active_member_count: count,
                                         invite_enabled: false, public_application_enabled: false,
                                         pending_request_count: pending)
            await stub.setUser(try wireFixture(user))
            let data = try JSONSerialization.data(withJSONObject: ["op": "event", "event_type": event, "data": [:]])
            await store.consume(try JSONDecoder().decode(UserEvent.self, from: data))
            let updated = await store.client.session.currentUser()
            XCTAssertEqual(updated?.team, user.team)
            XCTAssertFalse(updated?.team?.isSimplified(soloMode: true) ?? true)
        }
        store.stop()
        try await store.repository?.close()
    }
}
