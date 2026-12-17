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

    func testChatListDraftSummaryTrimsWhitespaceAndFallsBackToAttachmentLabels() {
        XCTAssertNil(ChatListView.draftSummary(text: nil, photoCount: 0, fileCount: 0))
        XCTAssertNil(ChatListView.draftSummary(text: "  \n\t ", photoCount: 0, fileCount: 0))
        XCTAssertEqual(ChatListView.draftSummary(text: "  hello\nworld  ", photoCount: 0, fileCount: 0), "hello world")
        XCTAssertEqual(ChatListView.draftSummary(text: "   ", photoCount: 2, fileCount: 0), L("[图片]", "[Image]"))
        XCTAssertEqual(ChatListView.draftSummary(text: "   ", photoCount: 0, fileCount: 1), L("[文件]", "[File]"))
    }

    func testMarkConversationAllReadWorksWhenInactiveAndClearsMainAndUnreadThreads() async throws {
        let (store, stub) = try await seededStore(conversations: ["a", "b"], messages: 0)
        // Select conversation "b" so conversation "a" is inactive (`selectedID != "a"`).
        store.selectedID = "b"
        var unreadConv = try conversation("a")
        unreadConv.unread_count = 3
        unreadConv.main_unread_count = 1
        unreadConv.unread_thread_count = 1
        store.conversations = store.conversations.map { $0.id == "a" ? unreadConv : $0 }

        var clearedConv = unreadConv
        clearedConv.unread_count = 0
        clearedConv.main_unread_count = 0
        clearedConv.unread_thread_count = 0
        await stub.setDetail(try wireFixture(clearedConv))

        let mainSummaryJSON = """
        {"items":[{"type":"message","message":{"id":"m-main-tail","conversation_id":"a","sender_user_id":"u_peer","sender_type":"user","delivery_status":"completed","permission_requests":[],"sender":{"type":"user","id":"u_peer","display_name":"Peer"},"content":"latest","attachments":[],"created_at":"2026-12-16T01:00:00Z"}}],"next_before_message_id":null}
        """
        await stub.setMessages(Data(mainSummaryJSON.utf8))

        let unreadThreadsJSON = """
        {"unread_threads":[{"root_message_id":"root-1","unread_count":2,"root_created_at":"2026-12-16T00:00:00Z","latest_reply_at":"2026-12-16T01:05:00Z"}]}
        """
        await stub.setUnreadThreads(Data(unreadThreadsJSON.utf8))

        let threadPageJSON = """
        {"root":{"id":"root-1","conversation_id":"a","sender_user_id":"u_peer","sender_type":"user","delivery_status":"completed","permission_requests":[],"sender":{"type":"user","id":"u_peer","display_name":"Peer"},"content":"root","attachments":[],"created_at":"2026-12-16T00:00:00Z"},"following":true,"items":[{"type":"message","message":{"id":"m-thread-tail","conversation_id":"a","sender_user_id":"u_peer","sender_type":"user","delivery_status":"completed","permission_requests":[],"sender":{"type":"user","id":"u_peer","display_name":"Peer"},"content":"reply","attachments":[],"created_at":"2026-12-16T01:05:00Z"}}],"next_before":null}
        """
        await stub.setThreadPage(Data(threadPageJSON.utf8), root: "root-1")

        await store.markConversationAllRead("a")

        let payloads = await stub.readPayloads()
        XCTAssertEqual(payloads, ["m-main-tail", "m-thread-tail"])
        let updated = try XCTUnwrap(store.conversations.first { $0.id == "a" })
        XCTAssertEqual(updated.unread_count, 0)
        XCTAssertEqual(updated.unread_thread_count, 0)

        store.resetProjection()
        try await store.repository?.close()
    }

    func testConversationUpdatedPatchesListInspectedConversationAndRepositoryInPlace() async throws {
        let (store, _) = try await seededStore(conversations: ["a", "b"], messages: 0)
        store.selectedID = "a"
        store.inspectedConversation = store.conversations.first { $0.id == "a" }

        let originalBTitle = store.conversations.first { $0.id == "b" }?.title
        let renameFrame = #"{"op":"event","event_type":"conversation.updated","conversation_id":"a","data":{"conversation_id":"a","title":"Renamed Group"}}"#
        let resyncFrame = #"{"op":"resync_required","reason":"cursor_ahead_of_event_store"}"#
        _ = try IMNativeValidator.shared.userFrame(renameFrame, outgoing: false)
        _ = try IMNativeValidator.shared.userFrame(resyncFrame, outgoing: false)

        await store.consume(try JSONDecoder().decode(UserEvent.self, from: Data(renameFrame.utf8)))
        // Give the fire-and-forget persistConversation Task a brief turn to write to SQLite.
        try await Task.sleep(nanoseconds: 50_000_000)

        XCTAssertEqual(store.conversations.first { $0.id == "a" }?.title, "Renamed Group")
        XCTAssertEqual(store.inspectedConversation?.title, "Renamed Group")
        XCTAssertEqual(store.conversations.first { $0.id == "b" }?.title, originalBTitle)
        XCTAssertFalse(store.checkingAccess.contains("a"))
        let stored = try await store.repository?.conversations()
        XCTAssertEqual(stored?.first { $0.id == "a" }?.title, "Renamed Group")

        store.resetProjection()
        try await store.repository?.close()
    }
}
