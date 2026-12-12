import XCTest
@testable import NanoIM

/// Business-action recovery belongs to the action, not a successful background list read.
extension ChatLocalFirstTests {
    func testRemotePreferenceOnlyChangesTargetRowAndSuppressesOrdinaryReminder() async throws {
        let (store, _) = try await seededStore(conversations: ["a", "b"], messages: 0)
        let preference = #"{"op":"event","event_type":"conversation.preference_updated","data":{"conversation_id":"a","is_pinned":true,"is_muted":true}}"#
        await store.consume(try JSONDecoder().decode(UserEvent.self, from: Data(preference.utf8)))
        let target = try XCTUnwrap(store.conversations.first { $0.id == "a" })
        let other = try XCTUnwrap(store.conversations.first { $0.id == "b" })
        XCTAssertTrue(target.is_pinned && target.is_muted)
        XCTAssertFalse(other.is_pinned || other.is_muted)
        let ordinary = #"{"op":"event","event_type":"message.completed","event_id":5,"data":{"conversation_id":"a","message_id":"m"},"notification_hint":{"eligible":true,"dedupe_key":"message:m","is_muted":false,"mentions_viewer":false,"target_route":"/chat/a"}}"#
        await store.consume(try JSONDecoder().decode(UserEvent.self, from: Data(ordinary.utf8)))
        XCTAssertNil(store.banner)
        store.resetProjection()
        try await store.repository?.close()
    }

    func testSuccessfulPreferenceRetryConsumesItsFailureWithoutClearingAnotherBusinessError() async throws {
        for key in ["is_pinned", "is_muted"] {
            let (store, stub) = try await seededStore(conversations: ["a"], messages: 0)
            let row = try wireFixture(try conversation("a"))
            await stub.setDetail(nil, status: 503)
            await store.updateConversationPreference("a", key: key, value: true)
            XCTAssertNotNil(store.listError)
            await stub.setDetail(row)
            await store.retryListError()
            XCTAssertNil(store.listError, "The notice must retry and consume this preference's own failure")

            await stub.setDetail(nil, status: 503)
            await store.updateConversationPreference("a", key: key, value: true)
            let otherKey = key == "is_pinned" ? "is_muted" : "is_pinned"
            await stub.setDetail(row)
            await store.updateConversationPreference("a", key: otherKey, value: true)
            XCTAssertNotNil(store.listError, "A successful Mute is not recovery of a failed Pin, or vice versa")
            await store.updateConversationPreference("a", key: key, value: true)
            XCTAssertNil(store.listError)

            await stub.hold("/im/v1/conversations/a", body: row)
            let inFlight = Task { await store.updateConversationPreference("a", key: key, value: false) }
            await stub.waitUntilHeld()
            store.listError = "unrelated local draft could not be saved"
            await stub.release()
            await inFlight.value
            XCTAssertEqual(store.listError, "unrelated local draft could not be saved", "An older action completing must not consume another operation's failure")
            store.resetProjection()
            try await store.repository?.close()
        }
    }
}
