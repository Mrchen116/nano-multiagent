import XCTest
@testable import NanoIM

/// Business-action recovery belongs to the action, not a successful background list read.
extension ChatLocalFirstTests {
    func testRemotePreferenceOnlyChangesTargetRowAndSuppressesOrdinaryReminder() async throws {
        let (store, _) = try await seededStore(conversations: ["a", "b"], messages: 0)
        let preference = #"{"op":"event","event_type":"conversation.preference_updated","data":{"conversation_id":"a","is_pinned":true,"is_muted":true}}"#
        await store.consume(try JSONDecoder().decode(UserEvent.self, from: Data(preference.utf8)))
        let target = try XCTUnwrap(store.inbox.conversations.first { $0.id == "a" })
        let other = try XCTUnwrap(store.inbox.conversations.first { $0.id == "b" })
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
            await store.conversationUpdates.updateConversationPreference("a", key: key, value: true)
            XCTAssertNotNil(store.inbox.listError)
            await stub.setDetail(row)
            await store.conversationUpdates.retryListError()
            XCTAssertNil(store.inbox.listError, "The notice must retry and consume this preference's own failure")

            await stub.setDetail(nil, status: 503)
            await store.conversationUpdates.updateConversationPreference("a", key: key, value: true)
            let otherKey = key == "is_pinned" ? "is_muted" : "is_pinned"
            await stub.setDetail(row)
            await store.conversationUpdates.updateConversationPreference("a", key: otherKey, value: true)
            XCTAssertNotNil(store.inbox.listError, "A successful Mute is not recovery of a failed Pin, or vice versa")
            await store.conversationUpdates.updateConversationPreference("a", key: key, value: true)
            XCTAssertNil(store.inbox.listError)

            await stub.hold("/im/v1/conversations/a", body: row)
            let inFlight = Task { await store.conversationUpdates.updateConversationPreference("a", key: key, value: false) }
            try await stub.waitUntilHeld()
            store.inbox.listError = "unrelated local draft could not be saved"
            await stub.release()
            await inFlight.value
            XCTAssertEqual(store.inbox.listError, "unrelated local draft could not be saved", "An older action completing must not consume another operation's failure")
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
        store.inbox.projectList(store.inbox.conversations.map { $0.id == "a" ? unreadConv : $0 })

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

        await store.readStatus.markConversationAllRead("a")

        let payloads = await stub.readPayloads()
        XCTAssertEqual(payloads, ["m-main-tail", "m-thread-tail"])
        let updated = try XCTUnwrap(store.inbox.conversations.first { $0.id == "a" })
        XCTAssertEqual(updated.unread_count, 0)
        XCTAssertEqual(updated.unread_thread_count, 0)

        store.resetProjection()
        try await store.repository?.close()
    }

    func testMarkConversationAllReadZerosCachedTimelineThreadUnreadAndRetriesOnFailure() async throws {
        let (store, stub) = try await seededStore(conversations: ["a"], messages: 0)
        var unreadConv = try conversation("a")
        unreadConv.unread_count = 2
        unreadConv.main_unread_count = 0
        unreadConv.unread_thread_count = 1
        store.inbox.projectList([unreadConv])

        let rootMsgJSON = """
        {"id":"root-1","conversation_id":"a","sender_user_id":"u_peer","sender_type":"user","delivery_status":"completed","permission_requests":[],"sender":{"type":"user","id":"u_peer","display_name":"Peer"},"content":"root","attachments":[],"created_at":"2026-12-16T00:00:00Z","thread":{"root_message_id":"root-1","reply_count":2,"unread_count":2,"latest_at":"2026-12-16T01:05:00Z","latest_preview":"reply","participants":[]}}
        """
        let rootMsg = try JSONDecoder().decode(ChatMessage.self, from: Data(rootMsgJSON.utf8))
        store.history.replaceWindow([TimelineItem(type: "message", message: rootMsg)], in: "a")

        let unreadThreadsJSON = """
        {"unread_threads":[{"root_message_id":"root-1","unread_count":2,"root_created_at":"2026-12-16T00:00:00Z","latest_reply_at":"2026-12-16T01:05:00Z"}]}
        """
        await stub.setUnreadThreads(Data(unreadThreadsJSON.utf8))
        let threadPageJSON = """
        {"root":\(rootMsgJSON),"following":true,"items":[{"type":"message","message":{"id":"m-thread-tail","conversation_id":"a","sender_user_id":"u_peer","sender_type":"user","delivery_status":"completed","permission_requests":[],"sender":{"type":"user","id":"u_peer","display_name":"Peer"},"content":"reply","attachments":[],"created_at":"2026-12-16T01:05:00Z"}}],"next_before":null}
        """
        await stub.setThreadPage(Data(threadPageJSON.utf8), root: "root-1")

        // First attempt fails on POST /read -> surfaces error in `listError`.
        await stub.setDetail(nil, status: 503)
        await store.readStatus.markConversationAllRead("a")
        XCTAssertNotNil(store.inbox.listError)
        XCTAssertEqual(store.history.timelines["a"]?.first?.message?.thread?.unread_count, 2)

        // Retry succeeds -> clears `listError` and zeros cached timeline root `thread?.unread_count`.
        var clearedConv = unreadConv
        clearedConv.unread_count = 0
        clearedConv.unread_thread_count = 0
        await stub.setDetail(try wireFixture(clearedConv))
        await store.conversationUpdates.retryListError()
        XCTAssertNil(store.inbox.listError)
        XCTAssertEqual(store.history.timelines["a"]?.first?.message?.thread?.unread_count, 0)

        store.resetProjection()
        try await store.repository?.close()
    }

    func testConversationUpdatedPatchesListInspectedConversationAndRepositoryInPlace() async throws {
        let (store, _) = try await seededStore(conversations: ["a", "b"], messages: 0)
        store.selectedID = "a"
        store.inbox.showDetail(store.inbox.conversations.first { $0.id == "a" })

        let originalBTitle = store.inbox.conversations.first { $0.id == "b" }?.title
        let renameFrame = #"{"op":"event","event_type":"conversation.updated","conversation_id":"a","data":{"conversation_id":"a","title":"Renamed Group"}}"#
        let resyncFrame = #"{"op":"resync_required","reason":"cursor_ahead_of_event_store"}"#
        _ = try IMNativeValidator.shared.userFrame(renameFrame, outgoing: false)
        _ = try IMNativeValidator.shared.userFrame(resyncFrame, outgoing: false)

        await store.consume(try JSONDecoder().decode(UserEvent.self, from: Data(renameFrame.utf8)))
        // Give the fire-and-forget persistConversation Task a brief turn to write to SQLite.
        try await Task.sleep(nanoseconds: 50_000_000)

        XCTAssertEqual(store.inbox.conversations.first { $0.id == "a" }?.title, "Renamed Group")
        XCTAssertEqual(store.inbox.inspectedConversation?.title, "Renamed Group")
        XCTAssertEqual(store.inbox.conversations.first { $0.id == "b" }?.title, originalBTitle)
        XCTAssertFalse(store.access.checkingAccess.contains("a"))
        let stored = try await store.repository?.conversations()
        XCTAssertEqual(stored?.first { $0.id == "a" }?.title, "Renamed Group")

        store.resetProjection()
        try await store.repository?.close()
    }
    func testReadOnlyConversationClearsMainAndThreadDraftsIncludingSQLiteAndThreadAssetsSurvive() async throws {
        let (store, _) = try await seededStore(conversations: ["a"], messages: 0)
        store.setDraft("a", "unsent main draft")
        let peer = ActorRef(type: "user", id: "u_peer", display_name: "Peer")
        store.setReply("a", ChatReply(message_id: "m1", sender: peer, content: "hi", attachments: []))
        store.composer.setThreadDraft(conversationID: "a", rootMessageID: "r1", text: "unsent thread draft")
        let photoID = store.media.addThreadDraftPhoto(conversationID: "a", rootMessageID: "r1", data: Data([0xFF, 0xD8, 0xFF]), fileName: "p.jpg", contentType: "image/jpeg")
        XCTAssertNotNil(photoID)
        let scopeKey = ChatStore.threadScopeKey(conversationID: "a", rootMessageID: "r1")
        store.uploads.threadReplies[scopeKey] = ChatReply(message_id: "m2", sender: peer, content: "q", attachments: [])
        await store.flushDrafts()

        // Persisted in SQLite before read-only transition.
        let persistedBefore = try await store.repository?.bootstrapSeed().drafts["a"]
        XCTAssertEqual(persistedBefore, "unsent main draft")

        // Transition to read-only clears both main & thread drafts and flushes empty string to erase SQLite.
        store.clearReadOnlyDrafts(for: "a")
        await store.flushDrafts()
        XCTAssertEqual(store.composer.drafts["a"], "")
        XCTAssertNil(store.composer.replies["a"])
        XCTAssertEqual(store.composer.threadDraft(conversationID: "a", rootMessageID: "r1"), "")
        XCTAssertNil(store.uploads.threadDraftPhotos[scopeKey])
        XCTAssertNil(store.uploads.threadReplies[scopeKey])
        let persistedAfter = try await store.repository?.bootstrapSeed().drafts["a"]
        XCTAssertNil(persistedAfter, "SQLite draft row must be erased so cold restart does not resurrect it")

        // Uploads remain usable even when `pending["a"]` has a failed/optimistic message.
        store.outbox.pending["a"] = PendingSend(content: "failed msg", attachments: [], requestBody: nil, reply: nil, threadRootMessageID: nil, createdAt: "2026-12-16T00:00:00Z")
        await store.media.addUpload("a", data: nil, name: "doc.pdf", type: "application/pdf", error: "read error")
        XCTAssertEqual(store.uploads.uploadDrafts["a"]?.count, 1)
        let uploadID = try XCTUnwrap(store.uploads.uploadDrafts["a"]?.first?.id)
        store.media.removeUpload("a", uploadID: uploadID)
        XCTAssertTrue((store.uploads.uploadDrafts["a"] ?? []).isEmpty)

        // resetProjection clears openThreadRoot and thread draft assets.
        store.openThreadRoot = "r1"
        _ = store.media.addThreadDraftPhoto(conversationID: "a", rootMessageID: "r1", data: Data([0x01]), fileName: "x.jpg", contentType: "image/jpeg")
        store.resetProjection()
        XCTAssertNil(store.openThreadRoot)
        XCTAssertTrue(store.uploads.threadDraftPhotos.isEmpty)
        try await store.repository?.close()
    }

    func testRealtimeDissolutionViaVerifyAccessClearsReadOnlyDraftsAndSQLite() async throws {
        let (store, stub) = try await seededStore(conversations: ["a"], messages: 0)
        store.setDraft("a", "draft before dissolve")
        store.composer.setThreadDraft(conversationID: "a", rootMessageID: "r1", text: "thread before dissolve")
        await store.flushDrafts()
        let draftBefore = try await store.repository?.bootstrapSeed().drafts["a"]
        XCTAssertEqual(draftBefore, "draft before dissolve")

        var dissolved = try conversation("a")
        dissolved.can_write = false
        dissolved.dissolved_at = "2026-12-16T02:00:00Z"
        await stub.setDetail(try wireFixture(dissolved))

        let eventJSON = #"{"op":"event","event_type":"conversation.deleted","data":{"conversation_id":"a"}}"#
        await store.consume(try JSONDecoder().decode(UserEvent.self, from: Data(eventJSON.utf8)))
        await store.flushDrafts()

        XCTAssertEqual(store.composer.drafts["a"], "")
        XCTAssertEqual(store.composer.threadDraft(conversationID: "a", rootMessageID: "r1"), "")
        let draftAfter = try await store.repository?.bootstrapSeed().drafts["a"]
        XCTAssertNil(draftAfter)
        store.resetProjection()
        try await store.repository?.close()
    }
}
