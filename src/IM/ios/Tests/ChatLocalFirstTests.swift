import XCTest
import Observation
import GRDB
@testable import NanoIM

/// The store on top of a real partition: local first paint, "network failure is not a sign-out",
/// and the targeted access check that replaced clearing the whole timeline.
@MainActor
final class ChatLocalFirstTests: XCTestCase {
    private var root: URL!
    private let origin = URL(string: "https://im.example.test")!
    private let user = AuthUser(id: "user", username: "user", display_name: "User", owner_id: "user", locale: "en",
                                membership_status: "active", is_company_admin: false, owned_node_ids: [], created_at: "now")

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws {
        if let root, FileManager.default.fileExists(atPath: root.path) { try FileManager.default.removeItem(at: root) }
    }

    func testOfflineColdStartPaintsStoredContentAndKeepsItOnFailure() async throws {
        let (store, stub) = try await seededStore(conversations: ["a", "b"], messages: 2)
        store.resetProjection()
        // The next launch has no process state; only the partition is available.
        await store.loadSeed()
        XCTAssertEqual(store.inbox.conversations.map(\.id).sorted(), ["a", "b"])
        XCTAssertEqual(store.inbox.listPhase, .loaded, "content comes from the store, not from a request")
        XCTAssertEqual(store.connection, .localOnly)
        XCTAssertFalse(store.connectionText.isEmpty, "an offline launch must say so")

        await stub.failList(URLError(.notConnectedToInternet))
        await store.conversationUpdates.loadConversations()
        XCTAssertEqual(store.inbox.conversations.count, 2, "a failed request keeps the local content")
        XCTAssertEqual(store.inbox.listPhase, .loaded, "and must not fall back to a full-screen loader")
        XCTAssertNil(store.inbox.listError, "a correction failure does not reuse business-operation errors")
        XCTAssertNotNil(store.transport.continuity.readFailures[.list])
        store.stop()
    }

    func testDeletedThreadRejectsInFlightReadAndConversationDenialClearsOtherWindows() async throws {
        let (store, stub) = try await seededStore(conversations: ["a"], messages: 0)
        let repo = try XCTUnwrap(store.repository)
        let context = try await repo.writeContext()
        var reply = try message(1, conversation: "a")
        for root in ["m0", "other"] {
            reply.thread_root_message_id = root
            try await repo.saveThreadWindow("a", rootID: root, root: try message(0, conversation: "a"), replies: [reply], cleanupRevision: 0, write: context)
        }
        reply.thread_root_message_id = "m0"
        let body = try JSONSerialization.data(withJSONObject: [
            "root": JSONSerialization.jsonObject(with: wireFixture(try message(0, conversation: "a"))),
            "items": [JSONSerialization.jsonObject(with: wireFixture(TimelineItem(type: "message", message: reply)))],
            "following": true, "next_before": NSNull(),
        ])
        await stub.hold("/im/v1/conversations/a/threads/m0", body: body)
        let delayed = Task { try await store.threads.readThreadPage(conversationID: "a", rootID: "m0") }
        try await stub.waitUntilHeld()
        await stub.setDetail(nil, status: 404)
        do { _ = try await store.threads.readThreadPage(conversationID: "a", rootID: "m0"); XCTFail("deleted root was accepted") }
        catch let error as APIError { XCTAssertTrue(error.isThreadUnavailable) }
        await stub.release()
        do { _ = try await delayed.value; XCTFail("delayed response restored the deleted thread") }
        catch is CancellationError {}
        let deleted = await store.threads.cachedThreadWindow(conversationID: "a", rootID: "m0")
        let other = await store.threads.cachedThreadWindow(conversationID: "a", rootID: "other")
        XCTAssertNil(deleted)
        XCTAssertNil(store.threads.inMemoryThreadWindow(conversationID: "a", rootID: "m0"))
        XCTAssertEqual(other?.replies.map(\.id), ["m1"])

        await stub.setDetail(nil, status: 403)
        do { _ = try await store.threads.readThreadPage(conversationID: "a", rootID: "other"); XCTFail("room denial was accepted") }
        catch let error as APIError { XCTAssertTrue(error.isThreadUnavailable) }
        XCTAssertTrue(store.access.revokedChats.contains("a"))
        XCTAssertNil(store.threads.inMemoryThreadWindow(conversationID: "a", rootID: "other"))
        let denied = try await repo.cachedThreadWindow("a", rootID: "other")
        XCTAssertNil(denied)
    }

    func testInMemoryThreadCacheSanitizesRetainedCursorAndInvalidatesOnResetOrDiscard() async throws {
        let (store, stub) = try await seededStore(conversations: ["a"], messages: 0)
        let rootMsg = try message(0, conversation: "a")
        var richReply = try message(1, conversation: "a")
        richReply.thread_root_message_id = "m0"
        richReply.interactive = MessageInteractive(
            format: "openui",
            catalog_version: "nano-iui-1",
            source: #"root = Card([Title("PA 怎么管理设置", "md")])"#
        )
        richReply.task_cards = [TaskCardRef(graph_id: "g1", node_id: "n1")]
        let fullBody = try JSONSerialization.data(withJSONObject: [
            "root": JSONSerialization.jsonObject(with: wireFixture(rootMsg)),
            "items": [JSONSerialization.jsonObject(with: wireFixture(TimelineItem(type: "message", message: richReply)))],
            "following": true, "next_before": NSNull(),
        ])
        await stub.setDetail(fullBody)
        _ = try await store.threads.readThreadPage(conversationID: "a", rootID: "m0")

        // Synchronous memory hit returns sanitized display structure without raw interactive source.
        let memHit = try XCTUnwrap(store.threads.inMemoryThreadWindow(conversationID: "a", rootID: "m0"))
        XCTAssertEqual(memHit.replies.map(\.id), ["m1"])
        XCTAssertEqual(memHit.replies.first?.interactive_summary?.title, "PA 怎么管理设置")
        XCTAssertEqual(memHit.replies.first?.task_cards, [TaskCardRef(graph_id: "g1", node_id: "n1")])
        XCTAssertNil(memHit.replies.first?.toDisplayMessage().interactive)

        // A short retained-cursor refresh (`fromCursor != nil` with < 15 items) must not overwrite cached window.
        let shortBody = try JSONSerialization.data(withJSONObject: [
            "root": JSONSerialization.jsonObject(with: wireFixture(rootMsg)),
            "items": [],
            "following": true, "next_before": NSNull(),
        ])
        await stub.setDetail(shortBody)
        _ = try await store.threads.readThreadPage(conversationID: "a", rootID: "m0", fromCursor: "c1")
        XCTAssertEqual(store.threads.inMemoryThreadWindow(conversationID: "a", rootID: "m0")?.replies.map(\.id), ["m1"])

        // Discard event removes the discarded reply from memory cache immediately.
        let discardEvent = try JSONDecoder().decode(UserEvent.self, from: Data("""
            {"op":"event","event_id":99,"event_type":"message.discarded","data":{"conversation_id":"a","message_id":"m1"}}
            """.utf8))
        await store.consume(discardEvent)
        XCTAssertEqual(store.threads.inMemoryThreadWindow(conversationID: "a", rootID: "m0")?.replies.count, 0)

        // Logout / resetProjection wipes all in-memory thread windows.
        store.resetProjection()
        XCTAssertNil(store.threads.inMemoryThreadWindow(conversationID: "a", rootID: "m0"))
        store.stop()
    }

    func testInMemoryThreadCacheRejectsStaleWriteAndEnforces16WindowLRU() async throws {
        let (store, stub) = try await seededStore(conversations: ["a"], messages: 0)
        let repo = try XCTUnwrap(store.repository)

        // 1. Stale write fence: if SQLite advances snapshot_seq while readThreadPage is in flight,
        // saveThreadWindow throws staleWrite -> CancellationError and in-memory LRU must NOT be populated.
        let root0 = try message(0, conversation: "a")
        var reply0 = try message(1, conversation: "a")
        reply0.thread_root_message_id = "m0"
        let page0 = try JSONSerialization.data(withJSONObject: [
            "root": JSONSerialization.jsonObject(with: wireFixture(root0)),
            "items": [JSONSerialization.jsonObject(with: wireFixture(TimelineItem(type: "message", message: reply0)))],
            "following": true, "next_before": NSNull(),
        ])
        await stub.hold("/im/v1/conversations/a/threads/m0", body: page0)
        let inFlight = Task { try await store.threads.readThreadPage(conversationID: "a", rootID: "m0") }
        try await stub.waitUntilHeld()
        let ctx = try await repo.writeContext()
        _ = try await repo.applySnapshot([try conversation("a")], maxEventID: 10, snapshotSeq: ctx.snapshotSeq + 1, write: ctx)
        await stub.release()
        do {
            _ = try await inFlight.value
            XCTFail("Expected staleWrite to reject in-flight readThreadPage with CancellationError")
        } catch is CancellationError {}
        XCTAssertNil(store.threads.inMemoryThreadWindow(conversationID: "a", rootID: "m0"),
                     "Rejected staleWrite must not leak into in-memory thread LRU")

        // 2. Bounded 16-window in-memory LRU evicts the oldest window when the 17th thread is cached.
        for idx in 1...17 {
            let r = try message(idx * 10, conversation: "a")
            var rep = try message(idx * 10 + 1, conversation: "a")
            rep.thread_root_message_id = r.id
            let body = try JSONSerialization.data(withJSONObject: [
                "root": JSONSerialization.jsonObject(with: wireFixture(r)),
                "items": [JSONSerialization.jsonObject(with: wireFixture(TimelineItem(type: "message", message: rep)))],
                "following": true, "next_before": NSNull(),
            ])
            await stub.setDetail(body)
            _ = try await store.threads.readThreadPage(conversationID: "a", rootID: r.id)
        }
        XCTAssertNil(store.threads.inMemoryThreadWindow(conversationID: "a", rootID: "m10"),
                     "Oldest 1st window must be evicted once 17th window enters the 16-entry LRU")
        XCTAssertNotNil(store.threads.inMemoryThreadWindow(conversationID: "a", rootID: "m20"))
        XCTAssertNotNil(store.threads.inMemoryThreadWindow(conversationID: "a", rootID: "m170"))
        store.stop()
    }

    func testFirstSnapshotIsTheOnlyAuthorityForAbsence() async throws {
        let (store, stub) = try await seededStore(conversations: ["a", "b"], messages: 0)
        // A `/conversations` page that omits `b` says nothing about access to `b`.
        // A real list response is `{"items": [...]}`; encode the row instead of inventing a page type.
        let row = try JSONSerialization.jsonObject(with: wireFixture(try conversation("a")))
        await stub.setList(try JSONSerialization.data(withJSONObject: ["items": [row]]))
        await store.conversationUpdates.loadConversations()
        XCTAssertEqual(store.inbox.conversations.map(\.id).sorted(), ["a", "b"])
        XCTAssertTrue(store.access.revokedChats.isEmpty)
    }

    func testColdStartNeverResendsAPendingAttempt() async throws {
        let (store, stub) = try await seededStore(conversations: ["a"], messages: 0)
        try await seedPending(store)
        await store.recoverPending()
        let posts = await stub.postPaths()
        XCTAssertTrue(posts.isEmpty, "a restored attempt is only looked up, never re-POSTed")
        XCTAssertNotNil(store.errors["a"], "the attempt stays unconfirmed and visible")
        XCTAssertNotNil(store.outbox.pending["a"])
        XCTAssertEqual(store.outbox.pendingCount, 1)
    }

    func testMembershipRenameRechecksWithoutClearingTheTimeline() async throws {
        let (store, stub) = try await seededStore(conversations: ["chat"], messages: 3)
        await stub.setDetail(try wireFixture(try conversation("chat", title: "Original")))
        await store.openConversation("chat")
        XCTAssertEqual(store.inbox.inspectedConversation?.title, "Original", "Exercise the detail projection used by the open conversation view")
        XCTAssertEqual(store.history.timelines["chat"]?.count, 3)
        // A read acknowledgement can carry metadata captured before the rename.
        await stub.hold("/im/v1/conversations/chat/read", body: try wireFixture(try conversation("chat", title: "Original")))
        let read = Task { await store.readStatus.markRead("chat", messageID: "m3") }
        try await stub.waitUntilHeld()
        await stub.setDetail(try wireFixture(try conversation("chat", title: "Renamed")))

        await store.consume(try membershipEvent("chat"))
        XCTAssertEqual(store.history.timelines["chat"]?.map(\.id), ["m1", "m2", "m3"], "a rename must not empty the timeline")
        XCTAssertEqual(store.inbox.conversations.first?.title, "Renamed")
        XCTAssertEqual(store.inbox.inspectedConversation?.title, "Renamed", "The visible detail must not override the updated list with its stale title")
        XCTAssertTrue(store.access.revokedChats.isEmpty)

        let reads = await stub.messageReadCount()
        XCTAssertEqual(reads, 1, "opening the conversation was the only message read")
        let repository = try XCTUnwrap(store.repository)
        let actual = try await repository.timeline("chat").items.count
        XCTAssertEqual(actual, 3, "the rows were kept, not re-fetched")

        await stub.release()
        await read.value
        XCTAssertEqual(store.inbox.inspectedConversation?.title, "Renamed", "A late read acknowledgement must not roll back the authoritative visible detail")
        let fixture = try DatabaseQueue(path: repository.location.databaseURL.path)
        let boundary = try await fixture.read { db in
            try String.fetchOne(db, sql: "SELECT last_read_message_id FROM read_state WHERE conversation_id = ?", arguments: ["chat"])
        }
        XCTAssertEqual(boundary, "m3", "The confirmed read boundary is still recorded")
    }

    func testUnchangedReadAcknowledgementDoesNotInvalidateTheTimelineView() async throws {
        let (store, stub) = try await seededStore(conversations: ["chat"], messages: 1)
        await stub.setDetail(try wireFixture(try conversation("chat")))
        await store.openConversation("chat")
        let value = try XCTUnwrap(store.inbox.conversations.first)
        await stub.hold("/im/v1/conversations/chat/read", body: try wireFixture(value))
        let read = Task { await store.readStatus.markRead("chat", messageID: "m1") }
        try await stub.waitUntilHeld()
        withObservationTracking {
            _ = store.inbox.conversations
            _ = store.inbox.inspectedConversation
        } onChange: {
            XCTFail("An unchanged acknowledgement must not invalidate the visible conversation metadata")
        }

        await stub.release()
        await read.value

        let repository = try XCTUnwrap(store.repository)
        let fixture = try DatabaseQueue(path: repository.location.databaseURL.path)
        let boundary = try await fixture.read { db in
            try String.fetchOne(db, sql: "SELECT last_read_message_id FROM read_state WHERE conversation_id = ?", arguments: ["chat"])
        }
        XCTAssertEqual(boundary, "m1")
    }

    func testMembershipRemovalRevokesAndWritesATombstone() async throws {
        let (store, stub) = try await seededStore(conversations: ["chat"], messages: 2)
        try await seedPending(store, conversation: "chat", key: "k")
        await store.loadChat("chat")
        await stub.setDetail(nil, status: 403)

        await store.consume(try membershipEvent("chat"))
        XCTAssertTrue(store.access.revokedChats.contains("chat"))
        XCTAssertNil(store.history.timelines["chat"])
        XCTAssertNil(store.outbox.pending["chat"])
        XCTAssertFalse(store.inbox.conversations.contains { $0.id == "chat" })

        let repository = try XCTUnwrap(store.repository)
        let actual = try await repository.conversations().isEmpty
        XCTAssertTrue(actual)
        let actual2 = try await repository.revokedConversations()
        XCTAssertEqual(actual2, ["chat"])
        let actual3 = try await repository.pendingCount()
        XCTAssertEqual(actual3, 0)
    }

    func testMembershipCheckFailureDecidesNothing() async throws {
        let (store, stub) = try await seededStore(conversations: ["chat"], messages: 1)
        await stub.failDetail(URLError(.timedOut))

        await store.consume(try membershipEvent("chat"))
        XCTAssertFalse(store.access.revokedChats.contains("chat"), "a transport failure is not a revocation")
        XCTAssertEqual(store.connection, .localOnly, "a read failure cannot change real-time transport health")
        XCTAssertNotNil(store.transport.continuity.readFailures[.access("chat")])
        let repository = try XCTUnwrap(store.repository)
        let actual = try await repository.conversations().map(\.id)
        XCTAssertEqual(actual, ["chat"])
        let actual2 = try await repository.revokedConversations().isEmpty
        XCTAssertTrue(actual2)
    }

    func testMissingInterceptReportsPathAndDisarmsLateRequest() async throws {
        let stub = StubTransport(pair: Data())
        await stub.hold("/im/v1/conversations", body: Data("held".utf8))
        do {
            try await stub.waitUntilHeld(timeout: 0.01)
            XCTFail("No request was sent")
        } catch let error as StubTransport.MissingRequest {
            XCTAssertEqual(error.result, .timedOut)
            XCTAssertTrue(error.stage.contains("/im/v1/conversations"))
        }
        let request = URLRequest(url: origin.appendingPathComponent("im/v1/conversations"))
        let (data, _) = try await stub.data(for: request)
        XCTAssertEqual(data, Data(#"{"items":[]}"#.utf8))
    }

    // Each race needs its own partition, including the durable purge fence.
    func testLateListCannotUndoNewerSnapshotRevocation() async throws {
        try await assertLateResponseAfterRevocation("/im/v1/conversations")
    }

    func testLateDetailCannotUndoNewerSnapshotRevocation() async throws {
        try await assertLateResponseAfterRevocation("/im/v1/conversations/chat")
    }

    private func assertLateResponseAfterRevocation(_ path: String) async throws {
        let (store, stub) = try await seededStore(conversations: ["chat"], messages: 1)
        let row = try wireFixture(try conversation("chat", title: "Old"))
        let body = path.hasSuffix("/chat") ? row : Data("{\"items\":[\(String(decoding: row, as: UTF8.self))]}".utf8)
        await stub.hold(path, body: body)
        let request = Task {
            if path.hasSuffix("/chat") { await store.conversationUpdates.inspectConversation("chat") }
            else { await store.conversationUpdates.loadConversations() }
        }
        try await stub.waitUntilHeld()
        let repository = try XCTUnwrap(store.repository)
        let context = try await repository.writeContext()
        _ = try await repository.applySnapshot([], maxEventID: 20, snapshotSeq: context.snapshotSeq + 1, write: context)
        await store.loadSeed()
        await stub.release()
        await request.value
        XCTAssertTrue(store.inbox.conversations.isEmpty, "late \(path) must not repaint revoked content")
        XCTAssertNil(store.inbox.inspectedConversation)
        let revoked = try await repository.revokedConversations()
        XCTAssertTrue(revoked.contains("chat"))
        store.resetProjection()
        await store.loadSeed()
        XCTAssertTrue(store.inbox.conversations.isEmpty, "offline restart cannot revive the row")
        try await repository.purge()
    }

    func testLatePageCannotFallBackToMemoryAfterPartitionCloses() async throws {
        let (store, stub) = try await seededStore(conversations: ["chat"], messages: 0)
        let row = try wireFixture(TimelineItem(type: "message", message: try message(1, conversation: "chat")))
        await stub.hold("/im/v1/conversations/chat/messages", body: Data("{\"next_before_message_id\":null,\"items\":[\(String(decoding: row, as: UTF8.self))]}".utf8))
        let request = Task { await store.loadChat("chat") }
        try await stub.waitUntilHeld()
        let repository = try XCTUnwrap(store.repository)
        try await repository.purge()
        await stub.release()
        await request.value
        XCTAssertTrue(store.history.timelines["chat"]?.isEmpty ?? true, "failed durable write is not permission to paint raw network data")
    }

    func testDiscardSurvivesProjectionResetAndRepositoryReopen() async throws {
        let (store, _) = try await seededStore(conversations: ["chat"], messages: 2)
        await store.consume(try JSONDecoder().decode(UserEvent.self, from: Data("""
            {"op":"event","event_id":10,"event_type":"message.discarded","data":{"conversation_id":"chat","message_id":"m2"}}
            """.utf8)))
        store.stop()
        store.resetProjection()
        let repository = try XCTUnwrap(store.repository)
        let reopened = try ChatRepository.open(repository.partition, location: repository.location)
        let ids = try await reopened.timeline("chat").items.map(\.id)
        XCTAssertEqual(ids, ["m1"], "discard must delete the durable row in the cursor transaction")
    }

    func testCachedChatEntryPaintsBeforeDetailResponse() async throws {
        let (store, stub) = try await seededStore(conversations: ["chat"], messages: 2)
        await stub.hold("/im/v1/conversations/chat", body: try wireFixture(try conversation("chat")))
        let entry = Task { await store.openConversation("chat") }
        try await stub.waitUntilHeld()
        XCTAssertEqual(store.history.timelines["chat"]?.map(\.id), ["m1", "m2"], "detail timeouts must not gate local history")
        await stub.release()
        await entry.value
    }

    func testMembershipFailureCanRetryWithoutReconnect() async throws {
        let (store, stub) = try await seededStore(conversations: ["chat"], messages: 1)
        await stub.setDetail(nil, status: 503)
        await store.consume(try membershipEvent("chat"))
        XCTAssertTrue(store.access.checkingAccess.contains("chat"))
        await stub.setDetail(try wireFixture(try conversation("chat")))
        await store.conversationUpdates.retryAccess("chat")
        XCTAssertFalse(store.access.checkingAccess.contains("chat"))
        XCTAssertEqual(store.history.timelines["chat"]?.map(\.id), ["m1"])
        store.stop()
    }

    func testMembershipFailureAutomaticallyRecoversFromFullSyncWithoutReconnect() async throws {
        let (store, stub) = try await seededStore(conversations: ["chat"], messages: 1)
        store.selectedID = "chat"
        store.connection = .offline(attempt: 2, nextRetryAt: nil)
        let transportSince = store.transport.continuity.transportSince
        await stub.failMessages(URLError(.timedOut))
        await store.loadChat("chat")
        await stub.setDetail(nil, status: 503)
        let row = try JSONSerialization.jsonObject(with: wireFixture(try conversation("chat")))
        await stub.hold("/im/v1/sync", body: try JSONSerialization.data(withJSONObject: ["items": [row], "max_event_id": 20]))
        await store.consume(try membershipEvent("chat"))
        try await stub.waitUntilHeld()
        XCTAssertTrue(store.access.checkingAccess.contains("chat"))
        let recovered = expectation(description: "the full-sync result releases the access placeholder")
        let pageRestored = expectation(description: "the selected local page is projected again")
        withObservationTracking { _ = store.access.checkingAccess } onChange: { recovered.fulfill() }
        withObservationTracking { _ = store.history.timelines["chat"] } onChange: { pageRestored.fulfill() }
        await stub.release()
        await fulfillment(of: [recovered, pageRestored], timeout: 3)
        XCTAssertFalse(store.access.checkingAccess.contains("chat"))
        XCTAssertEqual(store.history.timelines["chat"]?.map(\.id), ["m1"])
        let reads = await stub.messageReadCount()
        XCTAssertEqual(reads, 1, "only the deliberately failed timeline correction read history")
        XCTAssertEqual(store.connection, .offline(attempt: 2, nextRetryAt: nil), "access recovery cannot heal the real-time transport")
        XCTAssertEqual(store.transport.continuity.transportSince, transportSince)
        XCTAssertNil(store.transport.continuity.readFailures[.access("chat")])
        XCTAssertNotNil(store.transport.continuity.readFailures[.timeline("chat")], "full sync did not correct the failed timeline read")
        store.stop()
    }

    func testFullSyncDoesNotPublishOnlineBeforeASocketTicketReturns() async throws {
        let (store, stub) = try await makeStore()
        let row = try JSONSerialization.jsonObject(with: wireFixture(try conversation("chat")))
        await stub.setSync(try JSONSerialization.data(withJSONObject: ["items": [row], "max_event_id": 20]))
        // Invalid ticket body ensures releasing the canceled task cannot open a real socket.
        await stub.hold("/im/v1/auth/ws-ticket", body: Data("{}".utf8))
        let run = Task { await store.run() }
        try await stub.waitUntilHeld()
        XCTAssertNotEqual(store.connection, .online, "HTTP success does not prove real-time recovery")
        XCTAssertEqual(store.inbox.conversations.map(\.id), ["chat"])
        run.cancel(); store.stop()
        await stub.release()
        await run.value
    }

    func testFullSyncClearsACardLedgerLeftBehindAnExistingRevocation() async throws {
        let (store, stub) = try await seededStore(conversations: ["chat"], messages: 0)
        let repository = try XCTUnwrap(store.repository)
        let context = try await repository.writeContext()
        try await repository.revoke("chat", reason: .snapshotAbsent, write: context)

        // Simulate termination after SQLite committed but before the separate card ledger was removed.
        let session = store.client.session
        let revision = await session.revision()
        let through = "2026-11-01T10:00:00.000Z"
        _ = try await session.noteDraftSaved("chat", updatedAt: through, userID: user.id, revision: revision)
        try await session.updateDraftDiscard("chat", through: through, userID: user.id, revision: revision)
        await stub.setSync(Data(#"{"items":[],"max_event_id":20}"#.utf8))
        await stub.hold("/im/v1/auth/ws-ticket", body: Data("{}".utf8))

        let run = Task { await store.run() }
        try await stub.waitUntilHeld()
        let ids = try await session.draftLedgerConversationIDs(userID: user.id, revision: revision)
        XCTAssertTrue(ids.isEmpty)
        XCTAssertTrue(store.interactionDrafts.watermarks.isEmpty)
        run.cancel(); store.stop()
        await stub.release()
        await run.value
    }

    func testSnapshotCleanupFailureBlocksOldContentAndRetriesEveryConfirmedRevocation() async throws {
        let (store, stub) = try await seededStore(conversations: ["a", "b"], messages: 1)
        let repository = try XCTUnwrap(store.repository)
        let fixture = try DatabaseQueue(path: repository.location.databaseURL.path)
        try await fixture.write { db in
            try db.execute(sql: "CREATE TRIGGER fail_cleanup BEFORE DELETE ON conversations BEGIN SELECT RAISE(ABORT, 'isolated snapshot cleanup failure'); END")
        }
        await stub.setSync(Data(#"{"items":[],"max_event_id":9}"#.utf8))
        let degraded = expectation(description: "the real full-sync entry blocks failed cleanup")
        withObservationTracking { _ = store.storageDegradedReason } onChange: { degraded.fulfill() }
        let run = Task { await store.run() }
        await fulfillment(of: [degraded], timeout: 3)
        run.cancel()
        await run.value
        XCTAssertTrue(store.inbox.conversations.isEmpty, "known revoked content is hidden even though local cleanup failed")
        XCTAssertNil(store.repository)
        XCTAssertNotNil(store.storageDegradedReason)
        try await fixture.write { db in try db.execute(sql: "DROP TRIGGER fail_cleanup") }
        try fixture.close()
        await store.retryStorage()
        let retried = try XCTUnwrap(store.repository)
        let rows = try await retried.conversations()
        let revoked = try await retried.revokedConversations()
        XCTAssertTrue(rows.isEmpty)
        XCTAssertTrue(store.inbox.conversations.isEmpty)
        XCTAssertEqual(Set(revoked), ["a", "b"], "the first failure cannot lose later intents from the same authority result")
    }

    func testOlderPendingReloadCannotClearANewWriterThatFinishedAfterItsSnapshot() async throws {
        let (store, stub) = try await seededStore(conversations: ["a"], messages: 0)
        let gate = ChatReadGate()
        let reload = Task {
            await store.reloadPending { repository in
                let snapshot = try await repository.pendingAttempts()
                await gate.enter()
                return snapshot
            }
        }
        await gate.waitUntilEntered()
        let repository = try XCTUnwrap(store.repository)
        let request = SendAttempt(conversationID: "a", sourceMessageID: nil,
                                  draft: PendingSend(key: "new", content: "new writer", attachments: [], requestBody: Data("{}".utf8)))
        let context = try await repository.writeContext()
        try await repository.upsertPending(request, write: context)
        store.outbox.pending["a"] = request.draft
        await gate.release()
        await reload.value
        XCTAssertEqual(store.outbox.pending["a"]?.key, "new", "an empty earlier snapshot cannot erase the later writer")
        let posts = await stub.postPaths()
        XCTAssertTrue(posts.isEmpty)
    }

    func testOlderPendingReloadCannotRestoreAnAttemptThatWasJustResolved() async throws {
        let (store, _) = try await seededStore(conversations: ["a"], messages: 0)
        try await seedPending(store)
        await store.reloadPending()
        let gate = ChatReadGate()
        let reload = Task {
            await store.reloadPending { repository in
                let snapshot = try await repository.pendingAttempts()
                await gate.enter()
                return snapshot
            }
        }
        await gate.waitUntilEntered()
        let repository = try XCTUnwrap(store.repository)
        let attempt = SendAttempt(conversationID: "a", sourceMessageID: nil, draft: try XCTUnwrap(store.outbox.pending["a"]))
        let context = try await repository.writeContext()
        try await repository.removePending(attempt, write: context)
        store.outbox.pending["a"] = nil
        await gate.release()
        await reload.value
        XCTAssertNil(store.outbox.pending["a"], "a late projection read cannot undo resolution")
    }

    func testOverlappingDraftFlushesKeepTheNewerConversationSnapshot() async throws {
        let (store, _) = try await seededStore(conversations: ["a", "b"], messages: 0)
        store.setDraft("a", "a0")
        store.setDraft("b", "b0")
        let gate = ChatReadGate()
        let older = Task {
            await store.flushDrafts { repository, id, body, reply in
                if id == "a" { await gate.enter() }
                try await repository.setDraft(id, body: body, reply: reply)
            }
        }
        await gate.waitUntilEntered()
        store.setDraft("b", "b1")
        let newerStarted = expectation(description: "newer flush entered the owner")
        let newer = Task {
            newerStarted.fulfill()
            await store.flushDrafts()
        }
        await fulfillment(of: [newerStarted], timeout: 3)
        await gate.release()
        await older.value; await newer.value
        let repository = try XCTUnwrap(store.repository)
        let saved = try await repository.draft("b")
        XCTAssertEqual(saved, "b1", "an earlier multi-conversation flush cannot overwrite a newer flush")
        try await repository.close()
    }

    func testSendWaitsForOlderMultiConversationFlushBeforeMovingDraftToPending() async throws {
        let (store, stub) = try await seededStore(conversations: ["a", "b"], messages: 0)
        store.setDraft("a", "a0"); store.setDraft("b", "b0")
        let gate = ChatReadGate()
        let flushing = Task {
            await store.flushDrafts { repository, id, body, reply in
                if id == "a" { await gate.enter() }
                try await repository.setDraft(id, body: body, reply: reply)
            }
        }
        await gate.waitUntilEntered()
        let prematurePost = expectation(description: "send must wait for the held draft writer")
        prematurePost.isInverted = true
        await stub.observePost { prematurePost.fulfill() }
        await stub.failMessages(URLError(.notConnectedToInternet))
        let sending = Task { await store.send("b") }
        await fulfillment(of: [prematurePost], timeout: 1)
        await stub.observePost(nil)
        await gate.release()
        await flushing.value; await sending.value
        let repository = try XCTUnwrap(store.repository)
        let pending = try await repository.pendingAttempts()
        let draft = try await repository.draft("b")
        XCTAssertEqual(pending.count, 1)
        XCTAssertEqual(pending.first?.draft.content, "b0")
        XCTAssertNil(draft, "the older flush cannot recreate a draft already moved into a frozen pending request")
        try await repository.close()
    }

    func testFailedDraftClearRemainsQueuedAndDoesNotReappearFromRetrySeed() async throws {
        let (store, _) = try await seededStore(conversations: ["a"], messages: 0)
        let repository = try XCTUnwrap(store.repository)
        try await repository.setDraft("a", body: "previous saved draft")
        await store.loadSeed()
        let fixture = try DatabaseQueue(path: repository.location.databaseURL.path)
        try await fixture.write { db in
            try db.execute(sql: "CREATE TRIGGER fail_draft BEFORE DELETE ON drafts BEGIN SELECT RAISE(ABORT, 'isolated draft write failure'); END")
        }
        store.setDraft("a", "")
        await store.flushDrafts()
        XCTAssertNotNil(store.storageDegradedReason, "a failed flush is not a working local cache")
        XCTAssertEqual(store.composer.drafts["a"], "", "the user's cleared text stays authoritative in memory")
        try await fixture.write { db in try db.execute(sql: "DROP TRIGGER fail_draft") }
        try fixture.close()
        await store.retryStorage()
        let retried = try XCTUnwrap(store.repository)
        let saved = try await retried.draft("a")
        XCTAssertNil(saved, "retry must persist the retained clear instead of restoring the older seed")
        XCTAssertEqual(store.composer.drafts["a"], "")
        XCTAssertNil(store.storageDegradedReason)
        try await retried.close()
    }

    func testSuccessfulEmptyPageFinishesFirstLoadInsteadOfSpinningForever() async throws {
        let (store, stub) = try await seededStore(conversations: ["a"], messages: 0)
        XCTAssertEqual(store.timelinePhase("a"), .loadingFirst)
        await stub.hold("/im/v1/conversations/a/messages", body: Data(#"{"items":[],"next_before_message_id":null}"#.utf8))
        let loading = Task { await store.loadChat("a") }
        try await stub.waitUntilHeld()
        XCTAssertEqual(store.timelinePhase("a"), .loadingFirst)
        await stub.release()
        await loading.value
        XCTAssertEqual(store.timelinePhase("a"), .empty, "the view must show No messages yet, not Loading conversation")
        XCTAssertTrue(store.history.timelines["a"]?.isEmpty ?? true)
        XCTAssertNil(store.errors["a"])
        let repository = try XCTUnwrap(store.repository)
        store.resetProjection()
        await store.loadSeed()
        XCTAssertEqual(store.timelinePhase("a"), .loadingFirst, "a new process has not received an empty result")
        await stub.failMessages(URLError(.notConnectedToInternet))
        await store.loadChat("a")
        XCTAssertEqual(store.timelinePhase("a"), .needsConnection, "offline with no rows cannot claim an empty chat")
        try await repository.close()
    }

    func testPartialPageWithoutTrimmingShowsNetworkBoundaryAfterStoreReset() async throws {
        let (store, stub) = try await seededStore(conversations: ["a"], messages: 0)
        let items = try (1...2).map { TimelineItem(type: "message", message: try message($0, conversation: "a")) }
        await stub.setMessages(try wireFixture(MessagePage(items: items, next_before_message_id: "m1")))
        await store.loadChat("a")
        XCTAssertEqual(store.history.timelines["a"]?.count, 2)
        XCTAssertEqual(store.history.before["a"], "m1")
        store.resetProjection()
        await store.loadSeed()
        await stub.failMessages(URLError(.notConnectedToInternet))
        await store.loadChat("a")
        XCTAssertNil(store.history.before["a"], "the offline hint must not depend on a volatile network cursor")
        XCTAssertTrue(store.history.olderNeedsNetwork.contains("a"))
        XCTAssertEqual(store.history.timelines["a"]?.count, 2)
        try await store.repository?.close()
    }

    // MARK: - Helpers

    func seededStore(conversations: [String], messages: Int) async throws -> (ChatStore, StubTransport) {
        let (store, stub) = try await makeStore()
        await seed(store, conversations: conversations, messages: messages)
        return (store, stub)
    }

    func makeStore() async throws -> (ChatStore, StubTransport) {
        let base = try XCTUnwrap(root)
        let partition = ChatPartition(origin: origin, userID: user.id)
        let pair = TokenPair(access_token: "access", refresh_token: "refresh", user: user)
        let transport = StubTransport(pair: try pair.responseFixture())
        let session = Session(baseURL: origin, transport: transport, credentials: DiscardingCredentials(),
                              sendAttempts: SendAttemptStore(directory: base.appendingPathComponent("legacy")))
        _ = try await session.login(username: "user", password: "test")
        let client = IMClient(baseURL: origin, session: session)
        let controller = ChatStorageController(client: client, opener: { partition, location in
            try ChatRepository.open(partition, location: location, legacyAttemptRoot: base.appendingPathComponent("legacy"))
        }) { _ in ChatStorageLocation.directory(base.appendingPathComponent("partition", isDirectory: true)) }
        await controller.activate(partition)
        let store = ChatStore(client: client, user: user, controller: controller)
        return (store, transport)
    }

    func seed(_ store: ChatStore, conversations: [String], messages: Int) async {
        guard let repository = store.repository else { return }
        guard var context = try? await repository.writeContext() else { return }
        _ = try? await repository.applySnapshot(conversations.map { try? conversation($0) }.compactMap { $0 },
                                                maxEventID: 4, snapshotSeq: context.snapshotSeq + 1, write: context)
        guard let fresh = try? await repository.writeContext() else { return }
        context = fresh
        for id in conversations where messages > 0 {
            let items = try? (1...messages).map { TimelineItem(type: "message", message: try message($0, conversation: id)) }
            if let items { _ = try? await repository.applyPage(id, items: items, write: context) }
        }
        await store.loadSeed()
    }

    private func seedPending(_ store: ChatStore, conversation: String = "a", key: String = "k") async throws {
        let repository = try XCTUnwrap(store.repository)
        let context = try await repository.writeContext()
        try await repository.upsertPending(SendAttempt(conversationID: conversation, sourceMessageID: nil,
                                                       draft: PendingSend(key: key, content: "unsent", attachments: [],
                                                                          requestBody: Data("{}".utf8))),
                                           write: context)
    }

    private func membershipEvent(_ id: String) throws -> UserEvent {
        try JSONDecoder().decode(UserEvent.self, from: Data("""
            {"op":"event","event_type":"conversation.membership_changed","data":{"conversation_id":"\(id)"}}
            """.utf8))
    }

    func conversation(_ id: String, title: String? = nil) throws -> Conversation {
        try JSONDecoder().decode(Conversation.self, from: Data("""
            {"id":"\(id)","title":"\(title ?? id)","participants":[],"participant_ids":["user"],"type":"group",
             "owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}
            """.utf8))
    }

    func message(_ n: Int, conversation: String) throws -> ChatMessage {
        try JSONDecoder().decode(ChatMessage.self, from: Data("""
            {"id":"m\(n)","conversation_id":"\(conversation)","sender":{"type":"user","id":"user"},
             "sender_user_id":"user","sender_type":"user","content":"message \(n)","attachments":[],
             "delivery_status":"completed","created_at":"2026-11-01T00:00:0\(n)Z"}
            """.utf8))
    }
}

actor ChatReadGate {
    private var entered = false
    private var released = false
    private var reader: CheckedContinuation<Void, Never>?
    private var observer: CheckedContinuation<Void, Never>?
    func enter() async {
        entered = true
        observer?.resume(); observer = nil
        if !released { await withCheckedContinuation { reader = $0 } }
    }
    func waitUntilEntered() async {
        if !entered { await withCheckedContinuation { observer = $0 } }
    }
    func release() {
        released = true
        reader?.resume(); reader = nil
    }
}

actor StubTransport: HTTPTransport {
    private let pair: Data
    private var userData: Data?
    private var listData = Data(#"{"items":[]}"#.utf8)
    private var syncData = Data(#"{"items":[],"max_event_id":0}"#.utf8)
    private var detailData: Data?
    private var detailStatus = 200
    private var detailFailure: URLError?
    private var listFailure: URLError?
    private var postRequests: [URLRequest] = []
    private var postObserver: (@Sendable () -> Void)?
    private(set) var identityReads = 0
    private var messageReads = 0
    private var messageData = Data(#"{"items":[],"next_before_message_id":null}"#.utf8)
    private var messagePages: [String: Data] = [:]
    private var messageFailure: URLError?
    private var unreadThreadsData = Data(#"{"unread_threads":[]}"#.utf8)
    private var threadPages: [String: Data] = [:]
    private var readPayloadsData: [String] = []
    private var heldPath: String?
    private var heldBefore: String?
    private var heldBody = Data()
    private var heldStatus = 200
    private var held: CheckedContinuation<Void, Never>?
    private var arrival: XCTestExpectation?

    func hold(_ path: String, body: Data, before: String? = nil, status: Int = 200) {
        heldPath = path; heldBody = body; heldBefore = before; heldStatus = status
        arrival = XCTestExpectation(description: "request intercepted at " + path)
    }
    func waitUntilHeld(timeout: TimeInterval = 10) async throws {
        let signal = try XCTUnwrap(arrival)
        let result = await XCTWaiter.fulfillment(of: [signal], timeout: timeout)
        guard result == .completed else {
            // Disarm a late request so it cannot suspend after the test has failed.
            heldPath = nil
            release()
            throw MissingRequest(stage: signal.description, result: result)
        }
    }
    struct MissingRequest: Error {
        let stage: String
        let result: XCTWaiter.Result
    }
    func release() { held?.resume(); held = nil }

    init(pair: Data) { self.pair = pair }

    func setUser(_ data: Data) { userData = data }
    func setList(_ data: Data) { listData = data }
    func setSync(_ data: Data) { syncData = data }
    func setDetail(_ data: Data?, status: Int = 200) { detailData = data; detailStatus = status }
    func failDetail(_ error: URLError?) { detailFailure = error }
    func failList(_ error: URLError?) { listFailure = error }
    func setMessages(_ data: Data) { messageData = data }
    func setMessages(_ data: Data, before: String) { messagePages[before] = data }
    func setUnreadThreads(_ data: Data) { unreadThreadsData = data }
    func setThreadPage(_ data: Data, root: String) { threadPages[root] = data }
    func readPayloads() -> [String] { readPayloadsData }
    func failMessages(_ error: URLError?) { messageFailure = error }
    func observePost(_ observer: (@Sendable () -> Void)?) { postObserver = observer }
    func postPaths() -> [String] { postRequests.map { $0.url?.path ?? "" } }
    func messageReadCount() -> Int { messageReads }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = request.url!
        if url.path == "/im/v1/auth/me" { identityReads += 1 }
        if url.path == "/im/v1/auth/me", let userData { return (userData, response(url, 200)) }
        let queryBefore = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "before_message_id" }?.value
        if heldPath == url.path, heldBefore == nil || heldBefore == queryBefore {
            let body = heldBody, status = heldStatus
            heldPath = nil
            arrival?.fulfill()
            await withCheckedContinuation { held = $0 }
            return (body, response(url, status))
        }
        if url.path == "/im/v1/auth/me" {
            return (try wireFixture(JSONDecoder().decode(TokenPair.self, from: pair).user), response(url, 200))
        }
        if url.path == "/im/v1/auth/ws-ticket" { return (Data(#"{"ticket":"test-ticket","expires_in":60}"#.utf8), response(url, 200)) }
        if url.path.contains("/auth/") { return (pair, response(url, 200)) }
        if url.path == "/im/v1/sync" { return (syncData, response(url, 200)) }
        if url.path.hasSuffix("/messages") {
            if request.httpMethod == "GET" { messageReads += 1 }
            else { postRequests.append(request); postObserver?() }
            if let messageFailure { throw messageFailure }
            let before = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "before_message_id" }?.value
            return (before.flatMap { messagePages[$0] } ?? messageData, response(url, 200))
        }
        if url.path.contains("/message-attempts/") {
            return (Data(#"{"detail":"not found"}"#.utf8), response(url, 404))
        }
        if url.path == "/im/v1/conversations" {
            if let listFailure { throw listFailure }
            return (listData, response(url, 200))
        }
        if url.path.hasSuffix("/unread-threads") {
            return (unreadThreadsData, response(url, 200))
        }
        if let threadsRange = url.path.range(of: "/threads/") {
            let root = String(url.path[threadsRange.upperBound...])
            if let data = threadPages[root] {
                return (data, response(url, 200))
            }
        }
        if url.path.hasSuffix("/read"), request.httpMethod == "POST" {
            postRequests.append(request)
            if let body = request.httpBody,
               let decoded = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
               let lastRead = decoded["last_read_message_id"] as? String {
                readPayloadsData.append(lastRead)
            }
            if let detailData, detailStatus == 200 { return (detailData, response(url, 200)) }
        }
        if url.path.hasPrefix("/im/v1/conversations/") {
            if let detailFailure { throw detailFailure }
            if let detailData, detailStatus == 200 { return (detailData, response(url, 200)) }
            return (Data(#"{"detail":"not found"}"#.utf8), response(url, detailStatus))
        }
        if request.httpMethod == "POST" { postRequests.append(request) }
        return (Data(#"{"detail":"unexpected"}"#.utf8), response(url, 404))
    }

    private func response(_ url: URL, _ status: Int) -> HTTPURLResponse {
        HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: [:])!
    }
}
